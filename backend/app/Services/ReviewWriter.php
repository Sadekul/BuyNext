<?php

namespace App\Services;

use App\Models\Order;
use App\Models\Review;
use App\Models\ReviewPhoto;
use App\Support\ImageSniffer;
use App\Support\Locale;
use Closure;
use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Http\Request;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Validation\ValidationException;
use InvalidArgumentException;
use RuntimeException;
use Throwable;

/**
 * Phase 24: what writing a review (POST products/{id}/reviews) and editing one
 * (PATCH me/reviews/{id}) share, in one place so the two can't drift apart:
 * the photo setting, plain text, the rules and their messages, checking and
 * cleaning photos (phase 22), saving the photo files inside the transaction
 * (and deleting them again when it fails), and "verified purchase".
 */
class ReviewWriter
{
    public function __construct(private Settings $settings, private ReviewPhotoProcessor $processor) {}

    /**
     * Checks the request and returns the review's fields (photos excluded: see photos()).
     *
     * - Photos while Settings → Catalog → review_photos_enabled is off: a 422 with code photos_disabled.
     * - HTML is removed before the lengths are checked (plain text only).
     * - $editing: every field is optional, and only the fields that were sent are returned
     *   (title: null clears it).
     *
     * @return array{rating?: int, title?: ?string, comment?: string}
     */
    public function validate(Request $request, bool $editing = false): array
    {
        if ($this->photosSent($request) && ! $this->settings->get('review_photos_enabled')) {
            throw new HttpResponseException(response()->json([
                'message' => __('Photos can\'t be added to reviews.'),
                'code' => 'photos_disabled',
                'errors' => ['photos' => [__('Photos can\'t be added to reviews.')]],
            ], 422));
        }

        $clean = [];
        if (! $editing || $request->has('title')) {
            $clean['title'] = Reviews::plainText(is_string($request->input('title')) ? $request->input('title') : null);
        }
        if (! $editing || $request->has('comment')) {
            $clean['comment'] = is_string($request->input('comment')) ? (Reviews::plainText($request->input('comment')) ?? '') : $request->input('comment');
        }
        $request->merge($clean);

        $required = $editing ? ['sometimes', 'required'] : ['required'];
        $data = $request->validate([
            'rating' => [...$required, 'integer', 'min:1', 'max:5'],
            'title' => ['nullable', 'string', 'max:120'],
            'comment' => [...$required, 'string', 'min:10', 'max:2000'],
            // Phase 22 (only reachable while the setting is on). On an edit: the photos to add.
            'photos' => ['sometimes', 'array', 'max:'.Review::MAX_PHOTOS],
            'photos.*' => ['file', 'max:'.ReviewPhoto::MAX_KILOBYTES],
        ], [
            'rating.required' => __('Choose a rating from 1 to 5 stars.'),
            'rating.integer' => __('Choose a rating from 1 to 5 stars.'),
            'rating.min' => __('Choose a rating from 1 to 5 stars.'),
            'rating.max' => __('Choose a rating from 1 to 5 stars.'),
            'title.max' => __('The title can be at most 120 characters.'),
            'comment.required' => __('Write a few words about the product.'),
            'comment.min' => __('The review must be at least 10 characters.'),
            'comment.max' => __('The review can be at most 2,000 characters.'),
            'photos.array' => __('Only JPEG, PNG or WebP photos can be added.'),
            'photos.max' => __('Add at most 3 photos.'),
            'photos.*.file' => __('Only JPEG, PNG or WebP photos can be added.'),
            'photos.*.uploaded' => __('Each photo can be at most 5 MB.'),
            'photos.*.max' => __('Each photo can be at most 5 MB.'),
        ]);
        unset($data['photos']);
        if (array_key_exists('rating', $data)) {
            $data['rating'] = (int) $data['rating'];
        }
        if (! $editing) {
            $data['title'] ??= null;
        }

        return $data;
    }

    public function photosSent(Request $request): bool
    {
        return $request->files->has('photos') || $request->has('photos');
    }

    /**
     * The uploaded photos (after validate()).
     *
     * @return list<UploadedFile>
     */
    public function photos(Request $request): array
    {
        return array_values($request->file('photos') ?? []);
    }

    /**
     * Phase 24: a review holds at most Review::MAX_PHOTOS photos in total (existing ones of any
     * status, hidden ones included, plus the new ones). A 422 on photos otherwise.
     */
    public function checkRoom(int $existing, int $adding): void
    {
        if ($adding === 0 || $existing + $adding <= Review::MAX_PHOTOS) {
            return;
        }
        $left = max(0, Review::MAX_PHOTOS - $existing);
        $numbers = ['max' => Locale::digits(Review::MAX_PHOTOS), 'count' => Locale::digits($existing), 'left' => Locale::digits($left)];
        throw ValidationException::withMessages(['photos' => $left > 0
            ? __('A review can have at most :max photos; this one has :count, so you can add :left more.', $numbers)
            : __('A review can have at most :max photos; this one already has :count.', $numbers)]);
    }

    /**
     * Phase 22: sniffs (the type comes from the bytes) and cleans every photo; any problem is a 422
     * for that file (photos.{i}) before anything is saved.
     *
     * @param  list<UploadedFile>  $files
     * @return list<array{bytes: string, ext: string, width: int, height: int}>
     */
    public function cleanPhotos(array $files): array
    {
        $errors = [];
        $clean = [];
        foreach ($files as $index => $file) {
            $problem = null;
            $type = ImageSniffer::detect($file->getRealPath(), $problem);
            if ($type === null) {
                $errors["photos.{$index}"] = match ($problem) {
                    ImageSniffer::WRONG_TYPE => __('Only JPEG, PNG or WebP photos can be added.'),
                    ImageSniffer::TOO_LARGE => __('Each photo can be at most 6000 × 6000 pixels.'),
                    default => __('This photo couldn\'t be read.'),
                };

                continue;
            }
            try {
                $clean[$index] = $this->processor->process($file->getRealPath(), $type);
            } catch (InvalidArgumentException) {
                $errors["photos.{$index}"] = __('This photo couldn\'t be read.');
            }
        }
        if ($errors) {
            throw ValidationException::withMessages($errors);
        }

        return array_values($clean);
    }

    /** The status a new review gets (phase 22 Q2: a photo can show anything, so a review with photos always waits for staff). */
    public function newStatus(bool $withPhotos): string
    {
        return $withPhotos || $this->settings->get('reviews_require_approval') ? 'pending' : 'approved';
    }

    public function approvalRequired(): bool
    {
        return (bool) $this->settings->get('reviews_require_approval');
    }

    /** Bought it in an order that isn't cancelled. */
    public static function verifiedPurchase(int $customerId, int $productId): bool
    {
        return Order::where('customer_id', $customerId)->where('status', '!=', 'cancelled')
            ->whereHas('items', fn ($q) => $q->where('product_id', $productId))->exists();
    }

    /**
     * Runs $work in a DB transaction. $work gets a function that saves cleaned photos on a review
     * (from position $from on); when anything fails, the files written so far are deleted again
     * (nothing was saved, so nothing is kept).
     *
     * @template T
     *
     * @param  Closure(Closure(Review, list<array{bytes: string, ext: string, width: int, height: int}>, int): void): T  $work
     * @return T
     */
    public function transaction(Closure $work): mixed
    {
        $written = [];
        $store = function (Review $review, array $photos, int $from = 0) use (&$written): void {
            foreach ($photos as $offset => $photo) {
                $name = bin2hex(random_bytes(16)).'.'.$photo['ext'];
                $path = "review-photos/{$review->id}/{$name}";
                if (! Storage::disk('local')->put($path, $photo['bytes'])) {
                    throw new RuntimeException('The photo could not be saved.');
                }
                $written[] = $path;
                $review->photos()->create([
                    'name' => $name,
                    'path' => $path,
                    'width' => $photo['width'],
                    'height' => $photo['height'],
                    'size_bytes' => strlen($photo['bytes']),
                    'position' => $from + $offset,
                ]);
            }
        };

        try {
            return DB::transaction(fn () => $work($store));
        } catch (Throwable $e) {
            if ($written) {
                Storage::disk('local')->delete($written);
            }
            throw $e;
        }
    }
}
