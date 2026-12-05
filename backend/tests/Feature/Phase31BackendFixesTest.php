<?php

namespace Tests\Feature;

use App\Mail\GiftCardReceivedMail;
use App\Models\Admin;
use App\Models\Coupon;
use App\Models\CreditMemo;
use App\Models\Customer;
use App\Models\GiftCard;
use App\Models\Invoice;
use App\Models\Order;
use App\Models\Page;
use App\Models\Shipment;
use App\Models\SmsMessage;
use App\Services\Couriers\Couriers;
use App\Services\Couriers\StatusResult;
use App\Services\DocumentPdfs;
use App\Services\HtmlSanitizer;
use App\Services\OrderDocuments;
use App\Services\PackingSlips;
use App\Services\Settings;
use App\Services\Sms\Sms;
use App\Support\Locale;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Mail;
use Illuminate\Validation\ValidationException;
use Symfony\Component\HttpFoundation\StreamedResponse;
use Tests\Feature\Concerns\PlacesOrders;
use Tests\TestCase;

/** Phase 31 (backend): R37, R45, R46, R47, R50, R51, R65, R66, R67, R68. */
class Phase31BackendFixesTest extends TestCase
{
    use PlacesOrders, RefreshDatabase;

    private ?array $headers = null;

    private function admin(string $method, string $uri, array $body = [])
    {
        $this->headers ??= $this->adminHeaders();

        return $this->asAdmin($this->headers, $method, $uri, $body);
    }

    /*
     * R37
     */

    private function customerTokens(): array
    {
        Customer::factory()->create(['email' => 'ava@example.com']);

        return $this->postJson('/api/v1/auth/login', ['email' => 'ava@example.com', 'password' => 'Password123'])->json('data.tokens');
    }

    public function test_a_refresh_token_swapped_ten_seconds_ago_works_once_more_with_its_own_pair(): void
    {
        $tokens = $this->customerTokens();
        $first = $this->postJson('/api/v1/auth/refresh', ['refresh_token' => $tokens['refresh_token']])->assertOk()->json('data.tokens');
        $this->travel(10)->seconds();

        $second = $this->postJson('/api/v1/auth/refresh', ['refresh_token' => $tokens['refresh_token']])->assertOk()->json('data.tokens');
        $this->assertNotSame($first['refresh_token'], $second['refresh_token']);

        // Both tabs' new pairs work.
        $this->getJson('/api/v1/me', ['Authorization' => 'Bearer '.$first['access_token']])->assertOk();
        $this->app['auth']->forgetGuards();
        $this->getJson('/api/v1/me', ['Authorization' => 'Bearer '.$second['access_token']])->assertOk();

        // A third use is refused.
        $this->postJson('/api/v1/auth/refresh', ['refresh_token' => $tokens['refresh_token']])->assertUnauthorized();
    }

    public function test_a_refresh_token_swapped_thirty_one_seconds_ago_is_refused(): void
    {
        $tokens = $this->customerTokens();
        $this->postJson('/api/v1/auth/refresh', ['refresh_token' => $tokens['refresh_token']])->assertOk();
        $this->travel(31)->seconds();

        $this->postJson('/api/v1/auth/refresh', ['refresh_token' => $tokens['refresh_token']])->assertUnauthorized();
    }

    public function test_the_grace_use_works_for_admin_pairs_too(): void
    {
        Admin::factory()->create(['email' => 'boss@buynest.test', 'password' => 'AdminPass123']);
        $tokens = $this->postJson('/api/admin/v1/auth/login', ['email' => 'boss@buynest.test', 'password' => 'AdminPass123'])->assertOk()->json('data.tokens');

        $this->postJson('/api/admin/v1/auth/refresh', ['refresh_token' => $tokens['refresh_token']])->assertOk();
        $this->postJson('/api/admin/v1/auth/refresh', ['refresh_token' => $tokens['refresh_token']])->assertOk();
        $this->postJson('/api/admin/v1/auth/refresh', ['refresh_token' => $tokens['refresh_token']])->assertUnauthorized();
    }

    /*
     * R45
     */

    public function test_cancelling_does_not_restock_units_an_earlier_refund_already_restocked(): void
    {
        Mail::fake();
        $tea = $this->product(['price' => '3.00', 'stock_quantity' => 10]);
        $mug = $this->product(['price' => '7.00', 'stock_quantity' => 10]);
        $number = $this->placeOrder([['product_id' => $tea->id, 'quantity' => 3], ['product_id' => $mug->id, 'quantity' => 1]])->assertCreated()->json('data.number');
        $order = Order::where('number', $number)->sole();
        $this->assertSame([7, 9], [$tea->refresh()->stock_quantity, $mug->refresh()->stock_quantity]);

        // An earlier refund with "Restock" put 2 teas back (and a refund without it, 1 mug, put nothing back).
        $teaItem = $order->items->firstWhere('product_id', $tea->id);
        $mugItem = $order->items->firstWhere('product_id', $mug->id);
        $tea->increment('stock_quantity', 2);
        $restocking = CreditMemo::create(['order_id' => $order->id, 'subtotal' => '6.00', 'shipping_refund' => '0.00', 'adjustment' => '0.00', 'total' => '6.00', 'restocked' => true]);
        $restocking->items()->create(['order_item_id' => $teaItem->id, 'quantity' => 2, 'amount' => '6.00']);
        $plain = CreditMemo::create(['order_id' => $order->id, 'subtotal' => '7.00', 'shipping_refund' => '0.00', 'adjustment' => '0.00', 'total' => '7.00', 'restocked' => false]);
        $plain->items()->create(['order_item_id' => $mugItem->id, 'quantity' => 1, 'amount' => '7.00']);

        app(OrderDocuments::class)->cancel($order->refresh(), null, null, false);

        $this->assertSame(10, $tea->refresh()->stock_quantity, 'the 2 restocked teas are not counted twice');
        $this->assertSame(10, $mug->refresh()->stock_quantity, 'a refund without Restock still gets its unit back on cancel');
    }

    /*
     * R46
     */

    private function takaStore(): void
    {
        config(['buynest.store.currency' => 'BDT']);
    }

    public function test_the_minimum_spend_message_uses_the_store_currency_not_a_dollar_sign(): void
    {
        $this->takaStore();
        $lamp = $this->product(['price' => '100.00', 'stock_quantity' => 10]);
        Coupon::create(['code' => 'BIG', 'description' => 'x', 'type' => 'fixed', 'value' => '5.00', 'is_active' => true, 'min_subtotal' => '250.00']);

        $error = $this->postJson('/api/v1/cart/validate', [
            'items' => [['product_id' => $lamp->id, 'quantity' => 1]], 'coupon_code' => 'BIG', 'shipping_method' => 'standard',
        ])->json('data.coupon_error');

        $this->assertSame('Spend ৳150.00 more to use this code.', $error);
    }

    public function test_staff_money_messages_use_the_store_currency(): void
    {
        $this->takaStore();
        $this->admin('POST', '/api/admin/v1/coupons', ['code' => 'ZERO', 'type' => 'fixed', 'value' => '0'])->assertUnprocessable()
            ->assertJsonPath('errors.value.0', 'A fixed discount must be more than ৳0.00.');
        $this->admin('POST', '/api/admin/v1/catalog-rules', ['name' => 'Z', 'action' => 'fixed', 'amount' => '0', 'applies_to' => 'all'])->assertUnprocessable()
            ->assertJsonPath('errors.amount.0', 'A fixed discount must be more than ৳0.00.');
    }

    public function test_refund_errors_use_the_orders_currency(): void
    {
        Mail::fake();
        $this->takaStore();
        $tea = $this->product(['price' => '300.00', 'stock_quantity' => 10]);
        $number = $this->placeOrder([['product_id' => $tea->id, 'quantity' => 1]])->assertCreated()->json('data.number');
        $this->admin('POST', "/api/admin/v1/orders/{$number}/invoices")->assertCreated();
        $item = Order::where('number', $number)->sole()->items->first();
        $body = ['items' => [['order_item_id' => $item->id, 'quantity' => 1]], 'shipping_refund' => '0.00', 'adjustment' => '0.00', 'restock' => false];

        $this->admin('POST', "/api/admin/v1/orders/{$number}/credit-memos", [...$body, 'shipping_refund' => '999999.00'])->assertUnprocessable();
        $this->assertStringContainsString('৳', $this->admin('POST', "/api/admin/v1/orders/{$number}/credit-memos", [...$body, 'shipping_refund' => '999999.00'])->json('errors.shipping_refund.0'));
        $this->assertStringNotContainsString('$', $this->admin('POST', "/api/admin/v1/orders/{$number}/credit-memos", [...$body, 'adjustment' => '5000.00'])->assertUnprocessable()->json('errors.total.0'));
        $this->assertSame('The refund total must be more than ৳0.00.', $this->admin('POST', "/api/admin/v1/orders/{$number}/credit-memos", ['items' => [], 'shipping_refund' => '0.00', 'adjustment' => '0.00'])->json('errors.total.0'));
    }

    /*
     * R47
     */

    public function test_a_cart_too_large_for_the_order_columns_is_a_clear_422_never_a_500(): void
    {
        Mail::fake();
        $card = $this->product(['name' => 'Gift Card', 'type' => 'gift_card', 'price' => '0.00', 'stock_quantity' => 0, 'weight' => 0,
            'gift_card_amounts' => ['1000000.00'], 'gift_card_min_amount' => '1.00', 'gift_card_max_amount' => '1000000.00']);
        $line = fn (int $quantity) => ['product_id' => $card->id, 'quantity' => $quantity,
            'gift_card' => ['amount' => '1000000.00', 'recipient_name' => 'Ben', 'recipient_email' => 'ben@example.com']];
        $message = 'This order is too large: one order can be at most $99,999,999.99.';

        // 100 x 1,000,000 = 100,000,000: over the limit, in the price check and at checkout.
        $this->postJson('/api/v1/cart/validate', ['items' => [$line(100)], 'shipping_method' => 'standard'])
            ->assertUnprocessable()->assertJsonPath('message', $message)->assertJsonPath('errors.cart.0', $message);
        $this->placeOrder([$line(100)], ['payment_method' => 'cod'])
            ->assertUnprocessable()->assertJsonPath('message', $message)->assertJsonPath('errors.cart.0', $message);
        $this->assertSame(0, Order::count());

        // A big regular line too: 1,000,000 x 999.
        $rock = $this->product(['price' => '1000000.00', 'stock_quantity' => 1000]);
        $this->postJson('/api/v1/cart/validate', ['items' => [['product_id' => $rock->id, 'quantity' => 999]]])->assertUnprocessable()->assertJsonPath('errors.cart.0', $message);

        // 99 x 1,000,000 still fits.
        $this->postJson('/api/v1/cart/validate', ['items' => [$line(99)], 'shipping_method' => 'standard'])->assertOk();
    }

    /*
     * R50
     */

    public function test_a_role_with_only_delete_products_can_bulk_delete_but_not_bulk_edit(): void
    {
        $product = $this->product();
        $deleter = $this->signInAdmin(Admin::factory()->role(['products.view', 'products.delete'])->create());
        $bulk = fn (array $body) => $this->asAdmin($deleter, 'POST', '/api/admin/v1/products/bulk', $body);

        $bulk(['ids' => [$product->id], 'action' => 'disable'])->assertForbidden()->assertJsonPath('permission', 'products.edit');
        $this->assertSame('active', $product->refresh()->status);
        $bulk(['ids' => [$product->id], 'action' => 'delete'])->assertOk()->assertJsonPath('data.updated', 1);
        $this->assertSoftDeleted($product);

        // A role with neither is stopped at the route.
        $viewer = $this->signInAdmin(Admin::factory()->role(['products.view'])->create());
        $this->asAdmin($viewer, 'POST', '/api/admin/v1/products/bulk', ['ids' => [1], 'action' => 'delete'])->assertForbidden();
    }

    /*
     * R51
     */

    public function test_the_delivery_status_filter_looks_at_the_newest_parcel_only(): void
    {
        $rebooked = Order::factory()->create(); // first parcel cancelled, second delivered
        $stillCancelled = Order::factory()->create();
        Shipment::forceCreate(['order_id' => $rebooked->id, 'carrier' => 'steadfast', 'delivery_status' => 'cancelled', 'created_at' => now()]);
        Shipment::forceCreate(['order_id' => $rebooked->id, 'carrier' => 'steadfast', 'delivery_status' => 'delivered', 'created_at' => now()]);
        Shipment::forceCreate(['order_id' => $stillCancelled->id, 'carrier' => 'steadfast', 'delivery_status' => 'cancelled', 'created_at' => now()]);

        $numbers = fn (string $status) => collect($this->admin('GET', "/api/admin/v1/orders?delivery_status={$status}")->assertOk()->json('data'))->pluck('number')->all();
        $this->assertSame([$stillCancelled->number], $numbers('cancelled'));
        $this->assertSame([$rebooked->number], $numbers('delivered'));

        // The CSV export agrees.
        $csv = $this->admin('GET', '/api/admin/v1/orders/export.csv?delivery_status=cancelled')->assertOk();
        $body = $csv->baseResponse instanceof StreamedResponse ? $csv->streamedContent() : $csv->getContent();
        $this->assertCount(2, array_filter(explode("\n", $body)));
        $this->assertStringContainsString($stillCancelled->number, $body);
        $this->assertStringNotContainsString($rebooked->number, $body);
    }

    /*
     * R65: 19:30 UTC on 30 November is 01:30 on 1 December in Dhaka.
     */

    public function test_documents_show_the_stores_calendar_day_not_the_utc_day(): void
    {
        app(Settings::class)->put(['store_timezone' => 'Asia/Dhaka']);
        $order = Order::factory()->create(['placed_at' => '2026-11-30 19:30:00']);
        $invoice = Invoice::forceCreate(['order_id' => $order->id, 'amount' => '10.00', 'created_at' => '2026-11-30 19:30:00']);
        $memo = CreditMemo::forceCreate(['order_id' => $order->id, 'subtotal' => '5.00', 'shipping_refund' => '0.00', 'adjustment' => '0.00', 'total' => '5.00',
            'created_at' => '2026-11-30 19:30:00']);

        $data = app(DocumentPdfs::class)->invoiceData($invoice->refresh());
        $this->assertSame('Dec 1, 2026', $data['invoice']['date']);
        $this->assertSame('Dec 1, 2026', $data['credit_memos'][0]['date']);
        $this->assertSame('Dec 1, 2026', app(DocumentPdfs::class)->creditMemoData($memo->refresh())['memo']['date']);
        $this->assertSame('Dec 1, 2026', app(PackingSlips::class)->slip($order->refresh())['date']);

        // Bangla and the shared date helper too.
        $this->assertSame('1 December 2026', Locale::date($order->placed_at, 'en'));
        $this->assertStringContainsString('১', Locale::date($order->placed_at, 'bn'));
        $this->assertStringNotContainsString('৩০', Locale::date($order->placed_at, 'bn'));
        // A plain date has no time to move.
        $this->assertSame('30 November 2026', Locale::date('2026-11-30', 'en'));
    }

    public function test_the_gift_card_email_uses_the_stores_day_too(): void
    {
        app(Settings::class)->put(['store_timezone' => 'Asia/Dhaka']);
        $card = (new GiftCard)->forceFill(['expires_at' => '2026-11-30 19:30:00', 'initial_balance' => '25.00']);
        $values = (new \ReflectionMethod(GiftCardReceivedMail::class, 'templateValues'))->invoke(new GiftCardReceivedMail($card, 'ABCD1234EFGH5678'));
        $this->assertStringContainsString('December 1, 2026', $values['expires']);

        // The return window: ReturnsTest::test_the_closed_window_names_the_stores_day.
    }

    public function test_sms_sent_today_counts_the_stores_day(): void
    {
        app(Settings::class)->put(['store_timezone' => 'Asia/Dhaka']);
        $this->travelTo(Carbon::parse('2026-11-30 19:30:00', 'UTC'));
        $row = fn (string $key, string $at) => SmsMessage::forceCreate(['dedupe_key' => $key, 'to' => '+8801712345678', 'body' => 'x', 'locale' => 'en', 'segments' => 1,
            'encoding' => 'gsm', 'provider' => 'log', 'status' => 'sent', 'created_at' => $at, 'updated_at' => $at]);
        $row('a', '2026-11-30 17:00:00'); // 23:00 on 30 November in Dhaka: yesterday
        $row('b', '2026-11-30 18:30:00'); // 00:30 on 1 December in Dhaka: today

        $this->assertSame(1, app(Sms::class)->stats()['sent_today']);
    }

    /*
     * R66: a Bangla letter is 3 bytes, so 40,000 letters are about 120 KB.
     */

    public function test_long_bangla_texts_are_refused_with_the_size_never_cut_off_silently(): void
    {
        $tooLong = '<p>'.str_repeat('ক', 40000).'</p>';
        $message = 'This text is too long (121 KB, at most 100 KB).';

        // Pages: the body and the Bangla version.
        $this->admin('POST', '/api/admin/v1/pages', ['slug' => 'policy', 'title' => 'Policy', 'body' => $tooLong])
            ->assertUnprocessable()->assertJsonPath('errors.body.0', $message);
        $this->admin('POST', '/api/admin/v1/pages', ['slug' => 'policy', 'title' => 'Policy', 'body' => '<p>Short</p>', 'translations' => ['bn' => ['body' => $tooLong]]])
            ->assertUnprocessable()->assertJsonValidationErrors(['translations.bn.body' => $message]);
        $this->assertSame(0, Page::where('slug', 'policy')->count());

        // Email templates and newsletter campaigns.
        $this->admin('PUT', '/api/admin/v1/email-templates/email_verification', ['subject' => 'Hi', 'body' => $tooLong])
            ->assertUnprocessable()->assertJsonPath('errors.body.0', $message);
        $this->admin('POST', '/api/admin/v1/newsletter/campaigns', ['subject' => 'News', 'body' => $tooLong])
            ->assertUnprocessable()->assertJsonPath('errors.body.0', $message);

        // The sanitizer itself never cuts: it refuses.
        $this->expectException(ValidationException::class);
        app(HtmlSanitizer::class)->clean($tooLong);
    }

    public function test_a_30000_letter_bangla_page_saves_whole(): void
    {
        $text = str_repeat('ক', 30000);
        $this->admin('POST', '/api/admin/v1/pages', ['slug' => 'policy', 'title' => 'Policy', 'body' => "<p>{$text}</p>",
            'translations' => ['bn' => ['body' => "<p>{$text}</p>"]]])->assertCreated();

        $page = Page::where('slug', 'policy')->sole();
        $this->assertSame(30000, mb_strlen(strip_tags($page->body)));
        $this->assertSame(30000, mb_strlen(strip_tags($page->translations()->where('locale', 'bn')->sole()->body ?? '')));
    }

    /*
     * R67
     */

    public function test_a_courier_fee_update_without_a_status_change_is_saved(): void
    {
        $order = Order::factory()->create();
        $shipment = Shipment::forceCreate(['order_id' => $order->id, 'carrier' => 'pathao', 'delivery_status' => 'in_transit', 'courier_status' => 'Pickup',
            'courier_fee_cents' => 6000, 'collected_cents' => null, 'created_at' => now()]);
        $events = $shipment->events()->count();

        // Pathao's "order.paid" with a new fee: the gateway's "keep the status" result carries the fee.
        $changed = app(Couriers::class)->apply($shipment, new StatusResult(null, 'in_transit', feeCents: 7000), 'webhook');

        $this->assertFalse($changed, 'nothing new for the timeline');
        $this->assertSame(7000, $shipment->refresh()->courier_fee_cents);
        $this->assertSame($events, $shipment->events()->count());

        // The same fee again changes nothing; a collected amount is saved the same way.
        app(Couriers::class)->apply($shipment, new StatusResult(null, 'in_transit', collectedCents: 150000, feeCents: 7000), 'webhook');
        $this->assertSame([7000, 150000], [$shipment->refresh()->courier_fee_cents, $shipment->collected_cents]);
    }
}
