<?php

namespace Tests\Feature;

use App\Models\AuditLog;
use App\Models\Customer;
use App\Models\Product;
use App\Models\Review;
use App\Models\ReviewPhoto;
use App\Models\RewardTransaction;
use App\Services\Settings;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Storage;
use Illuminate\Testing\TestResponse;
use Tests\Feature\Concerns\PlacesOrders;
use Tests\Support\TestImages;
use Tests\TestCase;

/** Phase 24: customers edit their reviews (stars, title, text, photos to add) in My account → My reviews. */
class EditReviewTest extends TestCase
{
    use PlacesOrders, RefreshDatabase;

    private Product $product;

    private array $admin;

    protected function setUp(): void
    {
        parent::setUp();
        Mail::fake();
        Storage::fake('local');
        $this->product = $this->product(['sku' => 'MUG-01', 'name' => 'Clay mug', 'rating_average' => '0.00', 'review_count' => 0]);
        $this->admin = $this->adminHeaders();
    }

    private function settings(array $values): void
    {
        app(Settings::class)->put($values);
    }

    /** A signed-in customer's Authorization header (and their id). */
    private function customer(array $attributes = []): array
    {
        return $this->signIn(Customer::factory()->create(['first_name' => 'Nadia', 'last_name' => 'Rahman', ...$attributes]));
    }

    private function signIn(Customer $customer): array
    {
        $this->app['auth']->forgetGuards();
        $token = $this->postJson('/api/v1/auth/login', ['email' => $customer->email, 'password' => 'Password123'])->assertOk()->json('data.tokens.access_token');

        return ['Authorization' => "Bearer {$token}", 'customer_id' => $customer->id];
    }

    private function as(array $customer, string $method, string $uri, array $body = [], array $headers = []): TestResponse
    {
        $this->app['auth']->forgetGuards();

        return $this->json($method, $uri, $body, ['Authorization' => $customer['Authorization'], ...$headers]);
    }

    /** PATCH me/reviews/{id} as JSON. */
    private function edit(array $customer, int $id, array $body, array $headers = []): TestResponse
    {
        return $this->as($customer, 'PATCH', "/api/v1/me/reviews/{$id}", $body, $headers);
    }

    /** PATCH me/reviews/{id} as multipart with these photos. */
    private function editWithPhotos(array $customer, int $id, array $photos, array $body = []): TestResponse
    {
        $this->app['auth']->forgetGuards();

        return $this->patch("/api/v1/me/reviews/{$id}", [...$body, 'photos' => $photos],
            ['Authorization' => $customer['Authorization'], 'Accept' => 'application/json']);
    }

    private static function png(string $name = 'a.png', int $width = 40, int $height = 30): UploadedFile
    {
        return UploadedFile::fake()->createWithContent($name, TestImages::png($width, $height));
    }

    private function review(array $customer, array $attributes = []): Review
    {
        $review = Review::factory()->create(['product_id' => $this->product->id, 'customer_id' => $customer['customer_id'], 'author_name' => 'Nadia R.',
            'rating' => 5, 'title' => 'Great', 'comment' => 'A really great mug.', 'created_at' => now()->subDays(3), ...$attributes]);
        $this->product->refreshReviewStats();

        return $review;
    }

    /** A review with $count PNG photos written through the API, then approved by staff. */
    private function reviewWithPhotos(array $customer, int $count = 2): Review
    {
        $this->settings(['review_photos_enabled' => true]);
        $this->app['auth']->forgetGuards();
        $id = $this->post("/api/v1/products/{$this->product->id}/reviews", [
            'rating' => 4, 'title' => 'Nice', 'comment' => 'Works well for me.',
            'photos' => array_map(fn ($i) => self::png("p{$i}.png"), range(1, $count)),
        ], ['Authorization' => $customer['Authorization'], 'Accept' => 'application/json'])->assertCreated()->json('data.id');
        $this->asAdmin($this->admin, 'PATCH', "/api/admin/v1/reviews/{$id}", ['status' => 'approved'])->assertOk();

        return Review::with('photos')->findOrFail($id);
    }

    private function stats(): array
    {
        $product = $this->product->fresh();

        return [$product->rating_average, $product->review_count];
    }

    private function assertNoNewFiles(array $before): void
    {
        $this->assertSame($before, Storage::disk('local')->allFiles());
    }

    public function test_editing_with_approval_required_makes_it_pending_audited_and_out_of_the_rating(): void
    {
        $this->settings(['reviews_require_approval' => true]);
        $customer = Customer::factory()->create(['first_name' => 'Nadia', 'last_name' => 'Rahman', 'email' => 'nadia@example.com']);
        $me = $this->signIn($customer);
        $review = $this->review($me, ['verified_purchase' => true]); // no order: recomputed to false on the edit
        Review::factory()->create(['product_id' => $this->product->id, 'rating' => 3]);
        $this->product->refreshReviewStats();
        $this->assertSame(['4.00', 2], $this->stats());

        $this->travel(5)->minutes();
        $response = $this->edit($me, $review->id, ['rating' => 2, 'title' => '<b>Changed</b> my mind', 'comment' => 'It <i>chipped</i> after a month.'])->assertOk()
            ->assertJsonPath('data.id', $review->id)
            ->assertJsonPath('data.status', 'pending')
            ->assertJsonPath('data.rating', 2)
            ->assertJsonPath('data.title', 'Changed my mind')
            ->assertJsonPath('data.comment', 'It chipped after a month.')
            ->assertJsonPath('data.verified_purchase', false)
            ->assertJsonPath('data.edited_at', now()->toIso8601ZuluString())
            ->assertJsonPath('data.created_at', $review->created_at->toIso8601ZuluString());
        $this->assertSame(['id', 'status', 'rating', 'title', 'comment', 'created_at', 'edited_at', 'verified_purchase', 'product', 'photos'], array_keys($response->json('data')));

        $fresh = $review->fresh();
        $this->assertSame('pending', $fresh->status);
        $this->assertNotNull($fresh->edited_at);
        // The approved 5 stars no longer count: only the other review does.
        $this->assertSame(['3.00', 1], $this->stats());
        $this->getJson("/api/v1/products/{$this->product->id}")->assertJsonCount(1, 'data.reviews')->assertJsonPath('data.review_count', 1);

        $entry = AuditLog::where('action', 'review.edited_by_customer')->sole();
        $this->assertNull($entry->admin_id);
        $this->assertSame('review', $entry->subject_type);
        $this->assertSame($review->id, $entry->subject_id);
        $this->assertSame("Review #{$review->id} on product MUG-01 edited by its author.", $entry->summary);
        $this->assertEquals([ // (the JSON column keeps its own key order)
            'before' => ['rating' => 5, 'title' => 'Great', 'comment' => 'A really great mug.', 'status' => 'approved', 'photos' => 0, 'customer_email' => 'nadia@example.com'],
            'after' => ['rating' => 2, 'title' => 'Changed my mind', 'comment' => 'It chipped after a month.', 'status' => 'pending', 'photos' => 0],
        ], $entry->changes);
        $this->assertSame(0, AuditLog::where('action', 'review.pending')->count()); // one entry for the edit
    }

    public function test_with_approval_off_it_stays_approved_and_the_rating_follows_the_new_stars(): void
    {
        $this->settings(['reviews_require_approval' => false]);
        $me = $this->customer();
        $review = $this->review($me);
        $this->assertSame(['5.00', 1], $this->stats());

        // Only the stars: the title and the text stay.
        $this->edit($me, $review->id, ['rating' => 3])->assertOk()
            ->assertJsonPath('data.status', 'approved')->assertJsonPath('data.rating', 3)
            ->assertJsonPath('data.title', 'Great')->assertJsonPath('data.comment', 'A really great mug.');
        $this->assertSame(['3.00', 1], $this->stats());
        $this->getJson("/api/v1/products/{$this->product->id}")->assertJsonPath('data.reviews.0.rating', 3)
            ->assertJsonPath('data.reviews.0.edited_at', $review->fresh()->edited_at->toIso8601ZuluString());

        // title: null clears it.
        $this->edit($me, $review->id, ['title' => null])->assertOk()->assertJsonPath('data.title', null)->assertJsonPath('data.status', 'approved');
        $this->assertSame(2, AuditLog::where('action', 'review.edited_by_customer')->count());
    }

    public function test_an_unchanged_save_changes_nothing(): void
    {
        $this->settings(['reviews_require_approval' => true]);
        $me = $this->customer();
        $review = $this->review($me);
        $updatedAt = $review->fresh()->updated_at;

        $this->travel(5)->minutes();
        // The same values (HTML is removed first, so "<b>Great</b>" is "Great").
        $this->edit($me, $review->id, ['rating' => 5, 'title' => '<b>Great</b>', 'comment' => '  A really great mug.  '])->assertOk()
            ->assertJsonPath('data.status', 'approved')->assertJsonPath('data.edited_at', null);
        $this->edit($me, $review->id, ['rating' => '5'])->assertOk()->assertJsonPath('data.edited_at', null);

        $fresh = $review->fresh();
        $this->assertSame('approved', $fresh->status);
        $this->assertNull($fresh->edited_at);
        $this->assertEquals($updatedAt, $fresh->updated_at);
        $this->assertSame(0, AuditLog::where('action', 'review.edited_by_customer')->count());
        $this->assertSame(['5.00', 1], $this->stats());
    }

    public function test_a_rejected_review_waits_for_approval_again_after_an_edit(): void
    {
        $this->settings(['reviews_require_approval' => false]);
        $me = $this->customer();
        $review = $this->review($me, ['status' => 'rejected']);

        $this->edit($me, $review->id, ['comment' => 'Better words this time, promise.'])->assertOk()->assertJsonPath('data.status', 'pending');
        $this->assertSame(['0.00', 0], $this->stats());
        $this->assertSame('rejected', AuditLog::where('action', 'review.edited_by_customer')->sole()->changes['before']['status']);
    }

    public function test_a_pending_review_is_published_by_an_edit_only_when_nothing_waits_for_staff(): void
    {
        $this->settings(['reviews_require_approval' => false]);
        $me = $this->customer();
        // Pending without photos (written while approval was required): the edit follows today's rule.
        $plain = $this->review($me, ['status' => 'pending', 'rating' => 4]);
        $this->edit($me, $plain->id, ['comment' => 'Still a very nice mug.'])->assertOk()->assertJsonPath('data.status', 'approved');
        $this->assertSame(['4.00', 1], $this->stats());

        // Pending with photos staff haven't checked yet: it keeps waiting (photos always wait for staff).
        $other = $this->customer();
        $this->settings(['review_photos_enabled' => true]);
        $this->app['auth']->forgetGuards();
        $id = $this->post("/api/v1/products/{$this->product->id}/reviews", ['rating' => 1, 'comment' => 'See the photo please.', 'photos' => [self::png()]],
            ['Authorization' => $other['Authorization'], 'Accept' => 'application/json'])->assertCreated()->assertJsonPath('data.status', 'pending')->json('data.id');
        $this->edit($other, $id, ['comment' => 'See the photo, it is cracked.'])->assertOk()->assertJsonPath('data.status', 'pending');
        $this->assertSame(['4.00', 1], $this->stats());
    }

    public function test_adding_photos_makes_it_pending_even_with_approval_off(): void
    {
        $this->settings(['reviews_require_approval' => false]);
        $me = $this->customer();
        $review = $this->reviewWithPhotos($me, 1);
        $this->assertSame(['4.00', 1], $this->stats());
        $first = $review->photos[0];

        $response = $this->editWithPhotos($me, $review->id, [self::png('b.png', 30, 40), UploadedFile::fake()->createWithContent('c.webp', TestImages::webp())])->assertOk()
            ->assertJsonPath('data.status', 'pending')
            ->assertJsonCount(3, 'data.photos')
            ->assertJsonPath('data.photos.0.id', $first->id)
            ->assertJsonPath('data.photos.1.width', 30)->assertJsonPath('data.photos.1.position', 1)
            ->assertJsonPath('data.photos.2.position', 2);
        $this->assertNotNull($response->json('data.edited_at'));
        $this->assertSame(['0.00', 0], $this->stats());

        $photos = $review->photos()->get();
        $this->assertSame([0, 1, 2], $photos->pluck('position')->all());
        foreach ($photos as $photo) {
            Storage::disk('local')->assertExists($photo->path);
            $this->assertStringStartsWith("review-photos/{$review->id}/", $photo->path);
        }
        $entry = AuditLog::where('action', 'review.edited_by_customer')->sole();
        $this->assertSame([1, 3], [$entry->changes['before']['photos'], $entry->changes['after']['photos']]);
        $this->assertSame('Nice', $entry->changes['after']['title']); // text unchanged
    }

    public function test_photos_and_text_in_one_multipart_edit(): void
    {
        $me = $this->customer();
        $review = $this->reviewWithPhotos($me, 1);

        $this->editWithPhotos($me, $review->id, [self::png('b.png')], ['rating' => '2', 'title' => '', 'comment' => 'It cracked, see the new photo.'])->assertOk()
            ->assertJsonPath('data.rating', 2)->assertJsonPath('data.title', null)->assertJsonPath('data.comment', 'It cracked, see the new photo.')
            ->assertJsonPath('data.status', 'pending')->assertJsonCount(2, 'data.photos');
    }

    public function test_a_review_holds_at_most_three_photos_in_total(): void
    {
        $me = $this->customer();
        $review = $this->reviewWithPhotos($me, 2);
        $files = Storage::disk('local')->allFiles();

        // 2 + 2: refused, and nothing changes (the text neither).
        $this->editWithPhotos($me, $review->id, [self::png('c.png'), self::png('d.png')], ['comment' => 'A new text that must not be saved.'])->assertUnprocessable()
            ->assertJsonPath('errors', ['photos' => ['A review can have at most 3 photos; this one has 2, so you can add 1 more.']]);
        $this->assertNoNewFiles($files);
        $this->assertSame(['Works well for me.', 'approved', null], [$review->fresh()->comment, $review->fresh()->status, $review->fresh()->edited_at]);
        $this->assertSame(2, ReviewPhoto::count());

        // Hidden photos count too.
        $this->asAdmin($this->admin, 'PATCH', "/api/admin/v1/reviews/{$review->id}/photos/{$review->photos[1]->id}", ['hidden' => true])->assertOk();
        $this->editWithPhotos($me, $review->id, [self::png('c.png'), self::png('d.png')])->assertUnprocessable()->assertJsonValidationErrors('photos');

        // 2 + 1 is fine; then it is full.
        $this->editWithPhotos($me, $review->id, [self::png('c.png')])->assertOk()->assertJsonCount(3, 'data.photos');
        $this->editWithPhotos($me, $review->id, [self::png('d.png')])->assertUnprocessable()
            ->assertJsonPath('errors', ['photos' => ['A review can have at most 3 photos; this one already has 3.']]);
        // More than 3 new ones: the create message.
        $this->editWithPhotos($me, $review->id, [self::png(), self::png(), self::png(), self::png()])->assertUnprocessable()
            ->assertJsonPath('errors.photos', ['Add at most 3 photos.']);

        // In Bangla.
        $other = $this->customer();
        $second = $this->reviewWithPhotos($other, 2);
        $this->app['auth']->forgetGuards();
        $this->patch("/api/v1/me/reviews/{$second->id}", ['photos' => [self::png(), self::png()]],
            ['Authorization' => $other['Authorization'], 'Accept' => 'application/json', 'Accept-Language' => 'bn'])->assertUnprocessable()
            ->assertJsonPath('errors.photos.0', fn ($message) => str_contains($message, 'সর্বোচ্চ') && str_contains($message, 'আর'));
    }

    public function test_adding_photos_needs_the_photo_setting(): void
    {
        $me = $this->customer();
        $review = $this->review($me);

        $this->editWithPhotos($me, $review->id, [self::png()], ['comment' => 'A new text that must not be saved.'])->assertUnprocessable()
            ->assertExactJson([
                'message' => 'Photos can\'t be added to reviews.',
                'code' => 'photos_disabled',
                'errors' => ['photos' => ['Photos can\'t be added to reviews.']],
            ]);
        $this->assertSame([], Storage::disk('local')->allFiles());
        $this->assertSame('A really great mug.', $review->fresh()->comment);
    }

    public function test_a_bad_file_refuses_the_whole_edit(): void
    {
        $me = $this->customer();
        $review = $this->reviewWithPhotos($me, 1);
        $files = Storage::disk('local')->allFiles();

        $this->editWithPhotos($me, $review->id, [self::png('b.png'), UploadedFile::fake()->createWithContent('notes.jpg', 'Just some text, not a photo.')],
            ['rating' => 1, 'comment' => 'A new text that must not be saved.'])->assertUnprocessable()
            ->assertJsonPath('errors', ['photos.1' => ['Only JPEG, PNG or WebP photos can be added.']]);

        $fresh = $review->fresh();
        $this->assertSame([4, 'Works well for me.', 'approved', null], [$fresh->rating, $fresh->comment, $fresh->status, $fresh->edited_at]);
        $this->assertSame(1, ReviewPhoto::count());
        $this->assertNoNewFiles($files);
        $this->assertSame(0, AuditLog::where('action', 'review.edited_by_customer')->count());
    }

    public function test_a_failed_save_deletes_the_files_already_written(): void
    {
        $me = $this->customer();
        $review = $this->reviewWithPhotos($me, 1);
        $files = Storage::disk('local')->allFiles();
        ReviewPhoto::creating(function (ReviewPhoto $photo) {
            if ($photo->position === 2) {
                throw new \RuntimeException('Database went away.');
            }
        });

        $this->withoutExceptionHandling();
        try {
            $this->editWithPhotos($me, $review->id, [self::png('b.png'), self::png('c.png')], ['comment' => 'A new text that must not be saved.']);
            $this->fail('The edit should have failed.');
        } catch (\RuntimeException $e) {
            $this->assertSame('Database went away.', $e->getMessage());
        }
        $this->assertNoNewFiles($files);
        $this->assertSame(['Works well for me.', null], [$review->fresh()->comment, $review->fresh()->edited_at]);
        $this->assertSame(1, ReviewPhoto::count());
    }

    public function test_only_the_author_can_edit(): void
    {
        $me = $this->customer();
        $other = $this->customer();
        $review = $this->review($me);

        $this->edit($other, $review->id, ['rating' => 1])->assertNotFound()->assertExactJson(['message' => 'Review not found.']);
        $this->edit($me, 999999, ['rating' => 1])->assertNotFound();
        // An imported review (nobody's) too.
        $imported = Review::factory()->create(['product_id' => $this->product->id]);
        $this->edit($me, $imported->id, ['rating' => 1])->assertNotFound();
        $this->asAdmin($this->admin, 'PATCH', "/api/v1/me/reviews/{$review->id}", ['rating' => 1])->assertForbidden();
        $this->app['auth']->forgetGuards();
        $this->patchJson("/api/v1/me/reviews/{$review->id}", ['rating' => 1])->assertUnauthorized();

        $this->assertSame(5, $review->fresh()->rating);
        $this->assertSame(0, AuditLog::where('action', 'review.edited_by_customer')->count());
    }

    public function test_the_review_bonus_is_never_given_twice(): void
    {
        $this->asAdmin($this->admin, 'PATCH', '/api/admin/v1/settings', ['rewards' => ['enabled' => true, 'review_bonus' => 20]])->assertOk();
        $this->settings(['reviews_require_approval' => true]);
        $customer = Customer::factory()->create();
        $me = $this->signIn($customer);
        $id = $this->as($me, 'POST', "/api/v1/products/{$this->product->id}/reviews", ['rating' => 5, 'comment' => 'Lovely mug, thank you.'])->assertCreated()->json('data.id');
        $this->asAdmin($this->admin, 'PATCH', "/api/admin/v1/reviews/{$id}", ['status' => 'approved'])->assertOk();
        $this->assertSame(20, $customer->fresh()->reward_points);

        $this->edit($me, $id, ['comment' => 'Lovely mug, still using it.'])->assertOk()->assertJsonPath('data.status', 'pending');
        $this->assertSame(20, $customer->fresh()->reward_points); // nothing taken away
        $this->asAdmin($this->admin, 'PATCH', "/api/admin/v1/reviews/{$id}", ['status' => 'approved'])->assertOk();

        $this->settings(['reviews_require_approval' => false]);
        $this->edit($me, $id, ['rating' => 4])->assertOk()->assertJsonPath('data.status', 'approved');

        $this->assertSame(20, $customer->fresh()->reward_points);
        $this->assertSame(1, RewardTransaction::where('customer_id', $customer->id)->where('type', 'review')->count());
    }

    public function test_edited_at_is_in_every_shape_and_staff_can_filter_edited_reviews(): void
    {
        $this->settings(['reviews_require_approval' => false]);
        $me = $this->customer();
        $edited = $this->review($me);
        $untouched = $this->review($this->customer(), ['created_at' => now()->subDay()]);
        $this->travel(10)->minutes();
        $this->edit($me, $edited->id, ['comment' => 'Edited words about this mug.'])->assertOk();
        $at = $edited->fresh()->edited_at->toIso8601ZuluString();

        $public = collect($this->getJson("/api/v1/products/{$this->product->id}")->assertOk()->json('data.reviews'))->keyBy('id');
        $this->assertSame($at, $public[$edited->id]['edited_at']);
        $this->assertNull($public[$untouched->id]['edited_at']);

        $this->as($me, 'GET', '/api/v1/me/reviews')->assertJsonPath('data.0.edited_at', $at);
        $this->as($me, 'GET', '/api/v1/me/export')->assertJsonPath('reviews.0.edited_at', $at);

        $this->asAdmin($this->admin, 'GET', '/api/admin/v1/reviews?edited=1')->assertOk()->assertJsonPath('meta.total', 1)
            ->assertJsonPath('data.0.id', $edited->id)->assertJsonPath('data.0.edited_at', $at);
        $this->asAdmin($this->admin, 'GET', '/api/admin/v1/reviews?edited=0')->assertJsonPath('meta.total', 2);
        $this->asAdmin($this->admin, 'GET', '/api/admin/v1/reviews')->assertJsonPath('meta.total', 2);
        $this->asAdmin($this->admin, 'GET', '/api/admin/v1/reviews?edited=maybe')->assertJsonValidationErrors('edited');

        // Moderation moves updated_at, never edited_at.
        $this->travel(10)->minutes();
        $this->asAdmin($this->admin, 'PATCH', "/api/admin/v1/reviews/{$untouched->id}", ['status' => 'rejected'])->assertOk()->assertJsonPath('data.edited_at', null);
        $this->asAdmin($this->admin, 'PATCH', "/api/admin/v1/reviews/{$edited->id}", ['status' => 'rejected'])->assertOk()->assertJsonPath('data.edited_at', $at);
    }

    public function test_validation_matches_writing_a_review(): void
    {
        $me = $this->customer();
        $review = $this->review($me);

        $this->edit($me, $review->id, [])->assertUnprocessable()
            ->assertJsonPath('errors', ['review' => ['Change the stars, the title or the text, or add a photo.']]);
        $this->edit($me, $review->id, ['rating' => 6])->assertUnprocessable()->assertJsonPath('errors.rating', ['Choose a rating from 1 to 5 stars.']);
        $this->edit($me, $review->id, ['rating' => null])->assertUnprocessable()->assertJsonPath('errors.rating', ['Choose a rating from 1 to 5 stars.']);
        $this->edit($me, $review->id, ['rating' => 'five'])->assertUnprocessable()->assertJsonValidationErrors('rating');
        $this->edit($me, $review->id, ['comment' => '<p>Too short</p>'])->assertUnprocessable()->assertJsonPath('errors.comment', ['The review must be at least 10 characters.']);
        $this->edit($me, $review->id, ['comment' => '<p></p>'])->assertUnprocessable()->assertJsonPath('errors.comment', ['Write a few words about the product.']);
        $this->edit($me, $review->id, ['comment' => str_repeat('a', 2001)])->assertUnprocessable()->assertJsonPath('errors.comment', ['The review can be at most 2,000 characters.']);
        $this->edit($me, $review->id, ['title' => str_repeat('t', 121)])->assertUnprocessable()->assertJsonPath('errors.title', ['The title can be at most 120 characters.']);
        // HTML counts after it is removed: 120 characters of text inside tags is fine.
        $this->edit($me, $review->id, ['title' => '<b>'.str_repeat('t', 120).'</b>'])->assertOk()->assertJsonPath('data.title', str_repeat('t', 120));
        // In Bangla.
        $this->edit($me, $review->id, [], ['Accept-Language' => 'bn'])->assertUnprocessable()
            ->assertJsonPath('errors.review', ['স্টার, শিরোনাম বা লেখা পরিবর্তন করুন, অথবা একটি ছবি যোগ করুন।']);

        $this->assertSame(['A really great mug.', 5], [$review->fresh()->comment, $review->fresh()->rating]);
    }

    public function test_edits_count_with_writing_reviews(): void
    {
        config(['buynest.reviews_per_hour' => 2]);
        $me = $this->customer();
        $review = $this->review($me);

        $this->edit($me, $review->id, ['rating' => 4])->assertOk();
        $this->edit($me, $review->id, ['rating' => 3])->assertOk();
        $this->edit($me, $review->id, ['rating' => 2])->assertTooManyRequests();
        $this->assertSame(3, $review->fresh()->rating);
    }
}
