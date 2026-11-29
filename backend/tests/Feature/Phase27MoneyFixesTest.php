<?php

namespace Tests\Feature;

use App\Models\AdminNotification;
use App\Models\Coupon;
use App\Models\Customer;
use App\Models\GiftCard;
use App\Models\Order;
use App\Models\Product;
use App\Models\Shipment;
use App\Services\GiftCards;
use App\Services\Settings;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Mail;
use Tests\Feature\Concerns\BangladeshAddresses;
use Tests\Feature\Concerns\PlacesOrders;
use Tests\TestCase;

/**
 * Phase 27, builder B (docs/backend/PHASE27_CONTRACT.md): the money bugs of
 * the 2026-11-29 review in checkout, payments and refunds (R6, R7, R8, R13,
 * R14). Each test failed before its fix. Every provider is a stand-in
 * (Http::fake + preventStrayRequests).
 */
class Phase27MoneyFixesTest extends TestCase
{
    use BangladeshAddresses, PlacesOrders, RefreshDatabase;

    private ?array $headers = null;

    /** The stand-ins' answers (tests change them). */
    private $stripeSession = null;

    private $stripeGet = null;

    private $paypalCreate = null;

    private $sslSession = null;

    private int $stripeSessions = 0;

    protected function setUp(): void
    {
        parent::setUp();
        Mail::fake();
        Http::preventStrayRequests();
        config(['buynest.storefront_url' => 'https://shop.example.com']);
        Http::fake(function (Request $request) {
            $url = $request->url();
            $path = (string) parse_url($url, PHP_URL_PATH);
            parse_str((string) parse_url($url, PHP_URL_QUERY), $query);

            return match (true) {
                // Stripe.
                str_starts_with($url, 'https://api.stripe.com/v1/checkout/sessions/') && str_ends_with($path, '/expire') => Http::response(['id' => 'cs_x', 'status' => 'expired']),
                str_starts_with($url, 'https://api.stripe.com/v1/checkout/sessions/') => value($this->stripeGet, basename($path))
                    ?? Http::response(['id' => basename($path), 'status' => 'expired', 'payment_status' => 'unpaid']),
                str_starts_with($url, 'https://api.stripe.com/v1/checkout/sessions') => value($this->stripeSession) ?? Http::response([
                    'id' => 'cs_test_'.(++$this->stripeSessions), 'url' => "https://checkout.stripe.com/c/pay/cs_test_{$this->stripeSessions}",
                    'expires_at' => (int) $request['expires_at'],
                ]),
                // PayPal.
                str_starts_with($url, 'https://paypal.test/v1/oauth2/token') => Http::response(['access_token' => 'A21-token', 'token_type' => 'Bearer', 'expires_in' => 32400]),
                str_starts_with($url, 'https://paypal.test/v2/checkout/orders') && $request->method() === 'POST' && $path === '/v2/checkout/orders' => value($this->paypalCreate)
                    ?? Http::response(['id' => 'PPORDER1', 'status' => 'PAYER_ACTION_REQUIRED', 'links' => [
                        ['href' => 'https://www.sandbox.paypal.com/checkoutnow?token=PPORDER1', 'rel' => 'payer-action', 'method' => 'GET'],
                    ]]),
                str_starts_with($url, 'https://paypal.test/') => Http::response(['name' => 'RESOURCE_NOT_FOUND'], 404),
                // SSLCommerz.
                $path === '/gwprocess/v4/api.php' => value($this->sslSession)
                    ?? Http::response(['status' => 'SUCCESS', 'sessionkey' => 'S1', 'GatewayPageURL' => 'https://sandbox.sslcommerz.com/pay/1']),
                $path === '/validator/api/validationserverAPI.php' => Http::response(['status' => 'VALID', 'tran_id' => $query['val_id'] === 'VAL-1' ? $this->tranId : '',
                    'val_id' => $query['val_id'], 'amount' => $this->advance, 'currency' => 'BDT', 'currency_type' => 'BDT', 'bank_tran_id' => 'BANK-1',
                    'card_type' => 'BKASH-BKash', 'risk_level' => '0']),
                $path === '/validator/api/merchantTransIDvalidationAPI.php' && isset($query['refund_amount']) => Http::response(['APIConnect' => 'DONE',
                    'status' => 'success', 'refund_ref_id' => 'RF-1']),
                $path === '/validator/api/merchantTransIDvalidationAPI.php' => Http::response(['APIConnect' => 'DONE', 'no_of_trans_found' => 0, 'element' => []]),
                default => Http::response(['error' => 'not faked'], 599),
            };
        });
    }

    private string $tranId = '';

    private string $advance = '0.00';

    private function admin(string $method, string $uri, array $body = [])
    {
        $this->headers ??= $this->adminHeaders();

        return $this->asAdmin($this->headers, $method, $uri, $body);
    }

    private function customerHeaders(Customer $customer): array
    {
        $this->app['auth']->forgetGuards();

        return ['Authorization' => 'Bearer '.$this->postJson('/api/v1/auth/login', ['email' => $customer->email, 'password' => 'Password123'])
            ->assertOk()->json('data.tokens.access_token')];
    }

    private function bdtStore(): void
    {
        config([
            'buynest.store.currency' => 'BDT',
            'buynest.sslcommerz.store_id' => 'buynesttest',
            'buynest.sslcommerz.store_password' => 'test-store-password',
            'buynest.sslcommerz.api_url' => 'https://sslcommerz.test',
        ]);
        app(Settings::class)->put(['free_shipping_threshold' => '100000.00', 'enabled_payment_methods' => ['cod', 'sslcommerz']]);
        $this->zoneRates();
    }

    /*
     * R6: a refused COD order with a refunded advance can be cancelled, giving the gift card and points back.
     * The review's scenario: lamp ৳1,000 + delivery ৳100 (Savar) + COD fee ৳20 = ৳1,120; 100 points (৳100) and a ৳500 gift card
     * pay first; the advance (delivery + fee, ৳120) is paid through SSLCommerz; ৳400 is left to collect.
     */

    /** @return array{0: Order, 1: GiftCard, 2: Customer, 3: Product} */
    private function advanceOrder(): array
    {
        $this->bdtStore();
        app(Settings::class)->put(['cod_advance' => 'delivery_charge', 'cod_fee' => '20.00',
            'rewards_enabled' => true, 'rewards_point_value' => '1.0000', 'rewards_min_redeem' => 10]);
        $lamp = $this->product(['price' => '1000.00', 'stock_quantity' => 10, 'name' => 'Desk Lamp', 'weight' => 1500]);
        [$card, $code] = app(GiftCards::class)->create(50000, []);
        $ava = Customer::factory()->create(['email' => 'ava@example.com']);
        $ava->forceFill(['reward_points' => 100])->save();

        $number = $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1]], [
            'email' => 'ava@example.com', 'payment_method' => 'cod', 'phone' => '01712 345678', 'shipping_address' => $this->bdAddress($this->savar()),
            'gift_card_code' => $code, 'reward_points' => 100,
        ], $this->customerHeaders($ava))->assertCreated()
            ->assertJsonPath('data.cod', ['fee' => '20.00', 'advance_amount' => '120.00', 'advance_paid' => '0.00', 'cod_due' => '400.00'])
            ->json('data.number');
        $this->tranId = "{$number}-1";
        $this->advance = '120.00';
        $this->postJson('/api/v1/payments/sslcommerz/return', ['result' => 'success', 'tran_id' => $this->tranId, 'val_id' => 'VAL-1'])
            ->assertJsonPath('data.result', 'paid');

        $order = Order::where('number', $number)->first();
        $this->assertSame(['processing', 'partially_paid', '120.00'], [$order->status, $order->payment_status, $order->advance_paid]);
        $this->assertSame(['0.00', 0, 9], [$card->refresh()->balance, $ava->refresh()->reward_points, $lamp->refresh()->stock_quantity]);

        return [$order, $card, $ava, $lamp];
    }

    public function test_r6_refunding_the_advance_then_cancelling_gives_the_gift_card_and_points_back_once(): void
    {
        [$order, $card, $ava, $lamp] = $this->advanceOrder();

        // Cancel before the advance is refunded: refused with a plain message, nothing changes.
        $this->admin('GET', "/api/admin/v1/orders/{$order->number}")->assertOk()->assertJsonPath('data.can_cancel', false);
        $this->admin('PATCH', "/api/admin/v1/orders/{$order->number}", ['status' => 'cancelled'])->assertUnprocessable()
            ->assertJsonPath('errors.status.0', 'Refund the advance first, then cancel the order.');
        $this->assertSame('processing', $order->refresh()->status);

        // The advance goes back where it came from (SSLCommerz), not to the gift card or the points.
        $this->admin('GET', "/api/admin/v1/orders/{$order->number}/refundable")->assertOk()
            ->assertJsonPath('data.max_total', '120.00')->assertJsonPath('data.gift_card_refundable', '0.00')
            ->assertJsonPath('data.reward_points_refundable', '0.00');
        $this->admin('POST', "/api/admin/v1/orders/{$order->number}/credit-memos", ['items' => [], 'shipping_refund' => '120.00', 'adjustment' => '0'])
            ->assertCreated()->assertJsonPath('data.refund_reference', 'RF-1')->assertJsonPath('data.gift_card_refund', '0.00');
        Http::assertSent(fn (Request $request) => str_contains($request->url(), 'refund_amount=120.00'));
        $order->refresh();
        $this->assertSame(['processing', 'refunded', '120.00'], [$order->status, $order->payment_status, $order->advance_refunded],
            'the order is not closed: the gift card, points and stock are still held');
        $this->assertSame(['0.00', 0], [$card->refresh()->balance, $ava->refresh()->reward_points]);

        // Now it can be cancelled: everything the order held comes back.
        $this->admin('GET', "/api/admin/v1/orders/{$order->number}")->assertOk()->assertJsonPath('data.can_cancel', true);
        $this->admin('PATCH', "/api/admin/v1/orders/{$order->number}", ['status' => 'cancelled'])->assertOk()
            ->assertJsonPath('data.status', 'cancelled')->assertJsonPath('data.can_cancel', false);
        $this->assertSame(['500.00', 100, 10], [$card->refresh()->balance, $ava->refresh()->reward_points, $lamp->refresh()->stock_quantity]);

        // Twice changes nothing.
        $this->admin('PATCH', "/api/admin/v1/orders/{$order->number}", ['status' => 'cancelled'])->assertUnprocessable()->assertJsonValidationErrors('status');
        $this->admin('POST', '/api/admin/v1/orders/bulk', ['action' => 'cancel', 'numbers' => [$order->number]])->assertOk()
            ->assertJsonPath('data.skipped.0.reason', 'This order is already cancelled.');
        $this->assertSame(['500.00', 100, 10], [$card->refresh()->balance, $ava->refresh()->reward_points, $lamp->refresh()->stock_quantity]);
    }

    public function test_r6_a_refused_parcel_that_came_back_can_be_cancelled_after_the_advance_refund(): void
    {
        [$order, $card, $ava, $lamp] = $this->advanceOrder();
        $this->admin('PATCH', "/api/admin/v1/orders/{$order->number}", ['status' => 'shipped'])->assertOk();
        $this->admin('POST', "/api/admin/v1/orders/{$order->number}/credit-memos", ['items' => [], 'shipping_refund' => '120.00', 'adjustment' => '0'])
            ->assertCreated();

        // Still on its way: a shipped order can't be cancelled.
        $this->admin('PATCH', "/api/admin/v1/orders/{$order->number}", ['status' => 'cancelled'])->assertUnprocessable()
            ->assertJsonPath('errors.status.0', 'A shipped order can\'t be moved to cancelled. It can go to: delivered.');

        // The courier brings the refused parcel back.
        Shipment::where('order_id', $order->id)->update(['delivery_status' => 'returned']);
        $this->admin('GET', "/api/admin/v1/orders/{$order->number}")->assertOk()->assertJsonPath('data.can_cancel', true);
        $this->admin('PATCH', "/api/admin/v1/orders/{$order->number}", ['status' => 'cancelled'])->assertOk()->assertJsonPath('data.status', 'cancelled');
        $this->assertSame(['500.00', 100, 10], [$card->refresh()->balance, $ava->refresh()->reward_points, $lamp->refresh()->stock_quantity]);
    }

    public function test_r6_orders_with_a_non_advance_invoice_keep_todays_rule(): void
    {
        [$order] = $this->advanceOrder();
        $this->admin('PATCH', "/api/admin/v1/orders/{$order->number}", ['status' => 'shipped'])->assertOk();
        $this->admin('PATCH', "/api/admin/v1/orders/{$order->number}", ['status' => 'delivered', 'collected_amount' => '400.00'])->assertOk();
        $this->admin('GET', "/api/admin/v1/orders/{$order->number}")->assertOk()->assertJsonPath('data.can_cancel', false);

        // A paid card order: refund it instead.
        $paid = $this->placeOrder([['product_id' => $this->product(['price' => '50.00'])->id, 'quantity' => 1]], [
            'payment_method' => 'cod', 'phone' => '01712 345678', 'shipping_address' => $this->bdAddress($this->dhanmondi()),
        ])->assertCreated()->json('data.number');
        $this->admin('POST', "/api/admin/v1/orders/{$paid}/invoices", [])->assertCreated();
        $this->admin('PATCH', "/api/admin/v1/orders/{$paid}", ['status' => 'cancelled'])->assertUnprocessable()
            ->assertJsonPath('errors.status.0', 'This order has been invoiced (paid), so it can\'t be cancelled. Create a refund (credit memo) instead.');
    }

    /*
     * R7: the payment window is set before the provider is called, so the expiry jobs cancel an order whose page never opened.
     */

    public function test_r7_stripe_refusing_the_session_still_gives_the_order_a_window_and_the_sweeper_cancels_it(): void
    {
        config(['buynest.stripe.secret_key' => 'sk_test_fake', 'buynest.stripe.checkout_minutes' => 30]);
        $lamp = $this->product(['price' => '20.00', 'stock_quantity' => 5]);
        $this->stripeSession = fn () => Http::response(['error' => ['type' => 'invalid_request_error', 'message' => 'Amount must be at least $0.50 usd']], 400);

        $number = $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1]], ['payment_method' => 'card'])->assertCreated()
            ->assertJsonPath('data.payment.url', null)->json('data.number');
        $order = Order::where('number', $number)->first();
        $this->assertNotNull($order->payment_expires_at);
        $this->assertTrue($order->payment_expires_at->between(now()->addMinutes(29), now()->addMinutes(31)));
        $this->assertSame(4, $lamp->refresh()->stock_quantity);

        // A card order with a live session is left alone before its window.
        $this->stripeSession = null;
        $live = $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1]], ['payment_method' => 'card'])->assertCreated()
            ->assertJsonPath('data.payment.url', 'https://checkout.stripe.com/c/pay/cs_test_1')->json('data.number');
        $this->travel(10)->minutes();
        $this->artisan('buynest:payments:expire-stripe')->assertSuccessful();
        $this->assertSame(['pending_payment', 'pending_payment'], Order::whereIn('number', [$number, $live])->orderBy('id')->pluck('status')->all());

        // After the window: the order without a session is cancelled without asking Stripe; the other one after asking.
        $this->travel(25)->minutes();
        $this->artisan('buynest:payments:expire-stripe')->expectsOutputToContain('cancelled 2')->assertSuccessful();
        $this->assertSame(['cancelled', 'cancelled'], Order::whereIn('number', [$number, $live])->orderBy('id')->pluck('status')->all());
        $this->assertSame(5, $lamp->refresh()->stock_quantity);
        Http::assertSent(fn (Request $request) => $request->method() === 'GET' && str_ends_with($request->url(), '/checkout/sessions/cs_test_1'));
        Http::assertNotSent(fn (Request $request) => $request->method() === 'GET' && ! str_ends_with($request->url(), '/checkout/sessions/cs_test_1'));

        // Once only.
        $this->artisan('buynest:payments:expire-stripe')->expectsOutputToContain('No expired Stripe payments.')->assertSuccessful();
        $this->assertSame(5, $lamp->refresh()->stock_quantity);
    }

    public function test_r7_a_stripe_session_paid_meanwhile_is_recorded_not_cancelled(): void
    {
        config(['buynest.stripe.secret_key' => 'sk_test_fake', 'buynest.stripe.checkout_minutes' => 30]);
        $lamp = $this->product(['price' => '20.00', 'stock_quantity' => 5]);
        $number = $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1]], ['payment_method' => 'card'])->assertCreated()->json('data.number');
        $this->stripeGet = fn ($id) => Http::response(['id' => $id, 'status' => 'complete', 'payment_status' => 'paid', 'amount_total' => 2499,
            'currency' => 'usd', 'payment_intent' => 'pi_test_1', 'client_reference_id' => $number, 'metadata' => ['order_number' => $number]]);
        $this->travel(31)->minutes();
        $this->artisan('buynest:payments:expire-stripe')->expectsOutputToContain('paid 1')->assertSuccessful();
        $this->assertSame(['processing', 'paid'], [Order::sole()->status, Order::sole()->payment_status]);
    }

    public function test_r7_paypal_refusing_the_order_still_gives_it_a_window_and_it_expires(): void
    {
        config(['buynest.paypal.client_id' => 'id', 'buynest.paypal.client_secret' => 'secret', 'buynest.paypal.mode' => 'sandbox',
            'buynest.paypal.api_url' => 'https://paypal.test']);
        $lamp = $this->product(['price' => '20.00', 'stock_quantity' => 5]);
        $this->paypalCreate = fn () => Http::response(['name' => 'INTERNAL_SERVER_ERROR'], 500);

        $number = $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1]], ['payment_method' => 'paypal'])->assertCreated()
            ->assertJsonPath('data.payment.url', null)->json('data.number');
        $this->assertTrue(Order::sole()->payment_expires_at?->between(now()->addMinutes(179), now()->addMinutes(181)) ?? false);
        $this->assertSame(4, $lamp->refresh()->stock_quantity);

        $this->travel(181)->minutes();
        $this->artisan('buynest:payments:expire-paypal')->expectsOutputToContain('cancelled 1')->assertSuccessful();
        $this->assertSame('cancelled', Order::where('number', $number)->value('status'));
        $this->assertSame(5, $lamp->refresh()->stock_quantity);
    }

    public function test_r7_sslcommerz_refusing_the_session_still_gives_the_order_a_window_and_it_expires(): void
    {
        $this->bdtStore();
        $lamp = $this->product(['price' => '1000.00', 'stock_quantity' => 5]);
        $this->sslSession = fn () => Http::response(['status' => 'FAILED', 'failedreason' => 'Store Credential Error Or Store is De-active']);

        $number = $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1]], [
            'payment_method' => 'sslcommerz', 'phone' => '01712 345678', 'shipping_address' => $this->bdAddress($this->dhanmondi()),
        ])->assertCreated()->assertJsonPath('data.payment.url', null)->json('data.number');
        $this->assertNotNull(Order::sole()->payment_expires_at);
        $this->assertSame(4, $lamp->refresh()->stock_quantity);

        $this->travel(4)->hours();
        $this->artisan('buynest:payments:expire-sslcommerz')->assertSuccessful();
        $this->assertSame('cancelled', Order::where('number', $number)->value('status'));
        $this->assertSame(5, $lamp->refresh()->stock_quantity);
    }

    /*
     * R8: after the currency switch, money going back to a converted gift card is converted with the switch's rate.
     */

    /** A USD order paid $10.00 by a USD card; then the store switches to BDT at 110 (the switch's records, simulated). */
    private function convertedCardOrder(): array
    {
        $lamp = $this->product(['price' => '20.00', 'stock_quantity' => 5]);
        [$card, $code] = app(GiftCards::class)->create(1000, []);
        $number = $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1]], ['payment_method' => 'cod', 'gift_card_code' => $code])
            ->assertCreated()->assertJsonPath('data.currency', 'USD')->json('data.number');
        $this->assertSame('0.00', $card->refresh()->balance);

        DB::table('currency_conversions')->insert(['from_currency' => 'USD', 'to_currency' => 'BDT', 'rate' => '110', 'rounding' => '1.00',
            'actor' => 'cli', 'counts' => '{}', 'created_at' => now()]);
        $card->forceFill(['currency' => 'BDT', 'initial_balance' => '1100.00'])->save();
        config(['buynest.store.currency' => 'BDT']);

        return [Order::where('number', $number)->first(), $card];
    }

    public function test_r8_cancelling_an_old_dollar_order_converts_the_gift_card_amount(): void
    {
        [$order, $card] = $this->convertedCardOrder();
        $this->admin('PATCH', "/api/admin/v1/orders/{$order->number}", ['status' => 'cancelled'])->assertOk();
        $this->assertSame('1100.00', $card->refresh()->balance);
        $this->assertStringContainsString('$10.00 USD → ৳1,100.00 BDT (rate 110)', $card->transactions()->latest('id')->value('note'));
    }

    public function test_r8_refunding_an_old_dollar_order_converts_the_gift_card_amount(): void
    {
        [$order, $card] = $this->convertedCardOrder();
        $this->admin('POST', "/api/admin/v1/orders/{$order->number}/invoices", [])->assertCreated();
        $this->admin('POST', "/api/admin/v1/orders/{$order->number}/credit-memos", ['items' => [], 'shipping_refund' => '0', 'adjustment' => '10.00'])
            ->assertCreated()->assertJsonPath('data.gift_card_refund', '10.00');
        $this->assertSame('1100.00', $card->refresh()->balance);
    }

    public function test_r8_without_a_recorded_rate_nothing_is_guessed(): void
    {
        [$order, $card] = $this->convertedCardOrder();
        DB::table('currency_conversions')->delete();
        $this->admin('POST', "/api/admin/v1/orders/{$order->number}/invoices", [])->assertCreated();
        $this->admin('POST', "/api/admin/v1/orders/{$order->number}/credit-memos", ['items' => [], 'shipping_refund' => '0', 'adjustment' => '10.00'])
            ->assertUnprocessable()->assertJsonValidationErrors('refund');
        $this->assertSame('0.00', $card->refresh()->balance);

        // A cancel (here: a second order, not invoiced) goes through, but the card is left for staff, who are told.
        $second = $this->placeOrderWithCard();
        $this->admin('PATCH', "/api/admin/v1/orders/{$second->number}", ['status' => 'cancelled'])->assertOk();
        $this->assertSame('0.00', $second->giftCard->refresh()->balance);
        $this->assertTrue(AdminNotification::where('type', 'payment_problem')->where('title', 'like', "%{$second->number}%")->exists());
    }

    /** A USD order paid by a card that was converted to BDT, with no currency_conversions row. */
    private function placeOrderWithCard(): Order
    {
        config(['buynest.store.currency' => 'USD']);
        $lamp = $this->product(['price' => '20.00', 'stock_quantity' => 5]);
        [$card, $code] = app(GiftCards::class)->create(1000, []);
        $number = $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1]], ['payment_method' => 'cod', 'gift_card_code' => $code])
            ->assertCreated()->json('data.number');
        $card->forceFill(['currency' => 'BDT'])->save();
        config(['buynest.store.currency' => 'BDT']);

        return Order::where('number', $number)->first();
    }

    public function test_r8_same_currency_is_unchanged(): void
    {
        $lamp = $this->product(['price' => '20.00', 'stock_quantity' => 5]);
        [$card, $code] = app(GiftCards::class)->create(1000, []);
        $number = $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1]], ['payment_method' => 'cod', 'gift_card_code' => $code])
            ->assertCreated()->json('data.number');
        $this->admin('PATCH', "/api/admin/v1/orders/{$number}", ['status' => 'cancelled'])->assertOk();
        $this->assertSame('10.00', $card->refresh()->balance);
        $this->assertSame("Order {$number} cancelled: amount returned.", $card->transactions()->latest('id')->value('note'));
    }

    /*
     * R13: "once per customer" counts the account and the order email together, under the coupon's lock.
     */

    public function test_r13_a_guest_use_then_a_signed_in_use_with_the_same_email_is_refused(): void
    {
        $lamp = $this->product(['price' => '25.00', 'stock_quantity' => 50]);
        Coupon::create(['code' => 'ONCE', 'description' => '$5 off', 'type' => 'fixed', 'value' => '5.00', 'is_active' => true, 'usage_limit_per_customer' => 1]);
        $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1]], ['coupon_code' => 'ONCE', 'email' => 'Ava@Example.com'])->assertCreated();

        $ava = Customer::factory()->create(['email' => 'ava@example.com']);
        $headers = $this->customerHeaders($ava);
        $this->postJson('/api/v1/cart/validate', ['items' => [['product_id' => $lamp->id, 'quantity' => 1]], 'coupon_code' => 'ONCE'], $headers)
            ->assertOk()->assertJsonPath('data.coupon_error', 'You\'ve already used this code.');
        $this->app['auth']->forgetGuards();
        $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1]], ['coupon_code' => 'ONCE', 'email' => null, 'phone' => null], $headers)
            ->assertJsonValidationErrors(['coupon_code' => 'You\'ve already used this code.']);
        $this->assertSame(1, Coupon::where('code', 'ONCE')->value('times_used'));
    }

    public function test_r13_the_per_customer_and_first_order_counts_are_locking_reads_after_the_coupon_lock(): void
    {
        $lamp = $this->product(['price' => '25.00', 'stock_quantity' => 50]);
        Coupon::create(['code' => 'FIRST', 'description' => '$5 off', 'type' => 'fixed', 'value' => '5.00', 'is_active' => true,
            'usage_limit_per_customer' => 1, 'first_order_only' => true]);
        $queries = [];
        DB::listen(function ($query) use (&$queries) {
            $queries[] = strtolower($query->sql);
        });
        $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1]], ['coupon_code' => 'FIRST', 'email' => 'ben@example.com'])->assertCreated();

        $couponLock = collect($queries)->search(fn ($sql) => str_contains($sql, 'from `coupons`') && str_contains($sql, 'for update'));
        $redemptions = collect($queries)->search(fn ($sql) => str_contains($sql, 'from `coupon_redemptions`'));
        $orders = collect($queries)->search(fn ($sql) => str_contains($sql, 'from `orders`') && str_contains($sql, '`status` != ?'));
        $this->assertIsInt($couponLock);
        $this->assertIsInt($redemptions);
        $this->assertIsInt($orders);
        $this->assertGreaterThan($couponLock, $redemptions);
        $this->assertGreaterThan($couponLock, $orders);
        $this->assertStringContainsString('for update', $queries[$redemptions], 'a locking read sees a use committed by a checkout that held the lock first');
        $this->assertStringContainsString('for update', $queries[$orders]);

        // The second checkout (the one that waited for the lock) is refused.
        $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1]], ['coupon_code' => 'FIRST', 'email' => 'ben@example.com'])
            ->assertJsonValidationErrors('coupon_code');
    }

    /*
     * R14: an order the gift card or points pay in full has no COD fee, and the quote agrees.
     */

    public function test_r14_a_cod_cart_fully_paid_by_a_gift_card_has_no_cod_fee(): void
    {
        $this->bdtStore();
        app(Settings::class)->put(['cod_fee' => '20.00']);
        $lamp = $this->product(['price' => '1000.00', 'stock_quantity' => 5]);
        // ৳1,060 without the fee: the card covers it exactly (with the fee it wouldn't).
        [$card, $code] = app(GiftCards::class)->create(106000, []);
        $cart = $this->postJson('/api/v1/cart/validate', ['items' => [['product_id' => $lamp->id, 'quantity' => 1]], 'country' => 'BD',
            'area_id' => $this->dhanmondi()->id, 'district_id' => $this->dhanmondi()->district_id, 'payment_method' => 'cod', 'gift_card_code' => $code])
            ->assertOk()->assertJsonPath('data.totals.cod_fee', '0.00')->assertJsonPath('data.totals.total', '1060.00')
            ->assertJsonPath('data.totals.amount_due', '0.00');

        $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1]], [
            'payment_method' => 'cod', 'phone' => '01712 345678', 'shipping_address' => $this->bdAddress($this->dhanmondi()),
            'gift_card_code' => $code, 'expected_total' => $cart->json('data.totals.total'),
        ])->assertCreated()->assertJsonPath('data.payment_method', 'gift_card')->assertJsonPath('data.totals.total', '1060.00')
            ->assertJsonPath('data.totals.cod_fee', '0.00')->assertJsonPath('data.payment_status', 'paid');
        $this->assertSame('0.00', $card->refresh()->balance);
        $this->assertSame(['0.00', '0.00'], [Order::sole()->cod_fee, Order::sole()->advance_amount]);
    }

    public function test_r14_a_card_that_covers_only_part_keeps_the_cod_fee(): void
    {
        $this->bdtStore();
        app(Settings::class)->put(['cod_fee' => '20.00']);
        $lamp = $this->product(['price' => '1000.00', 'stock_quantity' => 5]);
        [, $code] = app(GiftCards::class)->create(50000, []);
        $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1]], [
            'payment_method' => 'cod', 'phone' => '01712 345678', 'shipping_address' => $this->bdAddress($this->dhanmondi()), 'gift_card_code' => $code,
        ])->assertCreated()->assertJsonPath('data.payment_method', 'cod')->assertJsonPath('data.totals.cod_fee', '20.00')
            ->assertJsonPath('data.totals.total', '1080.00')->assertJsonPath('data.cod.cod_due', '580.00');
    }
}
