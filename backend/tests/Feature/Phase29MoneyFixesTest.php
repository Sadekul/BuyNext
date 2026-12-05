<?php

namespace Tests\Feature;

use App\Models\Admin;
use App\Models\AdminNotification;
use App\Models\Category;
use App\Models\Customer;
use App\Models\GiftCard;
use App\Models\Invoice;
use App\Models\Order;
use App\Models\Product;
use App\Models\ProductVariant;
use App\Models\RewardTransaction;
use App\Services\GiftCards;
use App\Services\PackingSlips;
use App\Services\Settings;
use App\Support\Currency;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Client\Request;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Mail;
use Illuminate\Testing\TestResponse;
use Tests\Feature\Concerns\BangladeshAddresses;
use Tests\Feature\Concerns\PlacesOrders;
use Tests\TestCase;

/**
 * Phase 29, builder A (docs/backend/PHASE29_CONTRACT.md): the money and
 * data-loss bugs of the 2026-12-04 review in the API (R41, R42, R43, R44,
 * R49, R64). Each test failed before its fix. SSLCommerz is a stand-in
 * (Http::fake + preventStrayRequests).
 */
class Phase29MoneyFixesTest extends TestCase
{
    use BangladeshAddresses, PlacesOrders, RefreshDatabase;

    private ?array $headers = null;

    private string $tranId = '';

    /** What the stand-in says SSLCommerz took, and its risk level. */
    private string $paid = '0.00';

    private string $risk = '0';

    protected function setUp(): void
    {
        parent::setUp();
        Mail::fake();
        Http::preventStrayRequests();
        config(['buynest.storefront_url' => 'https://shop.example.com']);
        Http::fake(function (Request $request) {
            $path = (string) parse_url($request->url(), PHP_URL_PATH);
            parse_str((string) parse_url($request->url(), PHP_URL_QUERY), $query);

            return match (true) {
                $path === '/gwprocess/v4/api.php' => Http::response(['status' => 'SUCCESS', 'sessionkey' => 'S1', 'GatewayPageURL' => 'https://sandbox.sslcommerz.com/pay/1']),
                $path === '/validator/api/validationserverAPI.php' => Http::response(['status' => 'VALID', 'tran_id' => $this->tranId,
                    'val_id' => $query['val_id'], 'amount' => $this->paid, 'currency' => 'BDT', 'currency_type' => 'BDT', 'bank_tran_id' => 'BANK-1',
                    'card_type' => 'BKASH-BKash', 'risk_level' => $this->risk, 'risk_title' => $this->risk === '1' ? 'Risky' : 'Safe']),
                $path === '/validator/api/merchantTransIDvalidationAPI.php' && isset($query['refund_amount']) => Http::response(['APIConnect' => 'DONE',
                    'status' => 'success', 'refund_ref_id' => 'RF-1']),
                $path === '/validator/api/merchantTransIDvalidationAPI.php' => Http::response(['APIConnect' => 'DONE', 'no_of_trans_found' => 0, 'element' => []]),
                default => Http::response(['error' => 'not faked'], 599),
            };
        });
    }

    private function admin(string $method, string $uri, array $body = []): TestResponse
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

    /** A taka store with SSLCommerz, zone rates, and the advance delivery charge on. */
    private function bdtStore(string $codFee = '20.00'): void
    {
        config([
            'buynest.store.currency' => 'BDT',
            'buynest.sslcommerz.store_id' => 'buynesttest',
            'buynest.sslcommerz.store_password' => 'test-store-password',
            'buynest.sslcommerz.api_url' => 'https://sslcommerz.test',
        ]);
        app(Settings::class)->put(['free_shipping_threshold' => '100000.00', 'enabled_payment_methods' => ['cod', 'sslcommerz'],
            'cod_advance' => 'delivery_charge', 'cod_fee' => $codFee]);
        $this->zoneRates();
    }

    /** SSLCommerz reports the advance (the shopper's return trip). */
    private function payAdvance(string $number, string $amount, string $risk = '0'): TestResponse
    {
        [$this->tranId, $this->paid, $this->risk] = ["{$number}-1", $amount, $risk];

        return $this->postJson('/api/v1/payments/sslcommerz/return', ['result' => 'success', 'tran_id' => $this->tranId, 'val_id' => 'VAL-1']);
    }

    /*
     * R41: approving a risky COD advance records the advance, not the whole order.
     * Lamp ৳1,000 + delivery ৳100 (Savar) + COD fee ৳20 = ৳1,120; the advance is ৳120 and ৳1,000 is left to collect.
     */

    private function riskyAdvanceOrder(): Order
    {
        $this->bdtStore();
        $lamp = $this->product(['price' => '1000.00', 'stock_quantity' => 10, 'name' => 'Desk Lamp', 'weight' => 1500]);
        $number = $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1]], [
            'payment_method' => 'cod', 'phone' => '01712 345678', 'shipping_address' => $this->bdAddress($this->savar()),
        ])->assertCreated()->assertJsonPath('data.cod.advance_amount', '120.00')->assertJsonPath('data.cod.cod_due', '1000.00')->json('data.number');
        $this->payAdvance($number, '120.00', risk: '1')->assertJsonPath('data.result', 'review');

        $order = Order::where('number', $number)->first();
        $this->assertSame(['review', '0.00', 0], [$order->payment_status, $order->advance_paid, Invoice::where('order_id', $order->id)->count()]);

        return $order;
    }

    private function assertAdvanceApproved(Order $order): void
    {
        $order->refresh();
        $this->assertSame(['processing', 'partially_paid', '120.00', '1000.00'], [$order->status, $order->payment_status, $order->advance_paid, $order->cod_due]);
        $invoice = Invoice::where('order_id', $order->id)->sole();
        $this->assertSame(['advance', '120.00'], [$invoice->kind, $invoice->amount]);
        $this->assertNotNull($invoice->admin_id, 'the staff member who approved it is the actor');
        $this->assertStringContainsString('approved after the risk check', $invoice->note);
        $this->assertStringContainsString('approved after the risk check', $order->history()->reorder()->latest('id')->value('note'));
    }

    public function test_r41_the_hold_tells_staff_the_invoice_records_the_advance(): void
    {
        $order = $this->riskyAdvanceOrder();
        $this->assertStringContainsString('create the invoice to record the advance', $order->history()->reorder()->latest('id')->value('note'));
        $this->assertStringContainsString('create the invoice to record the advance', AdminNotification::where('type', 'payment_problem')->sole()->body);
    }

    public function test_r41_approving_with_the_invoice_records_the_advance_and_the_courier_still_collects_the_rest(): void
    {
        $order = $this->riskyAdvanceOrder();
        $this->admin('POST', "/api/admin/v1/orders/{$order->number}/invoices", [])->assertCreated()->assertJsonPath('data.amount', '120.00');
        $this->assertAdvanceApproved($order);

        // The packing slip and the courier booking ask for the rest, not ৳0.
        $this->assertSame(100000, $order->refresh()->codDueCents());
        $this->assertStringContainsString('1,000.00', app(PackingSlips::class)->slip($order->refresh())['cod_amount']);
        $this->admin('GET', "/api/admin/v1/orders/{$order->number}/courier-booking")->assertOk()->assertJsonPath('data.cod_amount', '1000.00');
        $this->admin('GET', "/api/admin/v1/orders/{$order->number}")->assertOk()->assertJsonPath('data.cod.cod_due', '1000.00')
            ->assertJsonPath('data.cod.advance_paid', '120.00');

        // A refund sends the advance back through SSLCommerz.
        $this->admin('POST', "/api/admin/v1/orders/{$order->number}/credit-memos", ['items' => [], 'shipping_refund' => '120.00', 'adjustment' => '0'])
            ->assertCreated()->assertJsonPath('data.refund_reference', 'RF-1');
        Http::assertSent(fn (Request $request) => str_contains($request->url(), 'refund_amount=120.00'));
        $this->assertSame('120.00', $order->refresh()->advance_refunded);
    }

    public function test_r41_mark_paid_and_bulk_invoice_record_the_advance_too(): void
    {
        $order = $this->riskyAdvanceOrder();
        $this->admin('PATCH', "/api/admin/v1/orders/{$order->number}", ['payment_status' => 'paid'])->assertOk()
            ->assertJsonPath('data.payment_status', 'partially_paid');
        $this->assertAdvanceApproved($order);

        $second = $this->riskyAdvanceOrder();
        $this->admin('POST', '/api/admin/v1/orders/bulk', ['action' => 'invoice', 'numbers' => [$second->number]])->assertOk()
            ->assertJsonPath('data.done', [$second->number]);
        $this->assertAdvanceApproved($second);
    }

    public function test_r41_a_risky_full_online_payment_is_still_approved_as_the_full_invoice(): void
    {
        $this->bdtStore();
        $lamp = $this->product(['price' => '1000.00', 'stock_quantity' => 10]);
        $number = $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1]], [
            'payment_method' => 'sslcommerz', 'phone' => '01712 345678', 'shipping_address' => $this->bdAddress($this->savar()),
        ])->assertCreated()->json('data.number');
        $this->payAdvance($number, '1100.00', risk: '1')->assertJsonPath('data.result', 'review');
        $this->assertStringContainsString('check it, then create the invoice, or cancel', Order::where('number', $number)->first()->history()->reorder()->latest('id')->value('note'));

        $this->admin('POST', "/api/admin/v1/orders/{$number}/invoices", [])->assertCreated()->assertJsonPath('data.amount', '1100.00');
        $order = Order::where('number', $number)->first();
        $this->assertSame(['paid', null], [$order->payment_status, Invoice::where('order_id', $order->id)->sole()->kind]);
    }

    /*
     * R43: a COD order whose advance covers everything left to collect becomes paid.
     */

    public function test_r43_an_advance_that_leaves_nothing_to_collect_makes_the_order_paid(): void
    {
        // Goods ৳1,000 + delivery ৳60 (Dhanmondi), no fee; a gift card pays ৳1,020; the advance is ৳40.
        $this->bdtStore('0.00');
        app(Settings::class)->put(['rewards_enabled' => true, 'rewards_earn_rate' => '0.01']);
        $lamp = $this->product(['price' => '1000.00', 'stock_quantity' => 10, 'name' => 'Desk Lamp']);
        [$card, $code] = app(GiftCards::class)->create(102000, []);
        $ava = Customer::factory()->create(['email' => 'ava@example.com']);

        $number = $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1]], [
            'email' => 'ava@example.com', 'payment_method' => 'cod', 'phone' => '01712 345678', 'shipping_address' => $this->bdAddress($this->dhanmondi()),
            'gift_card_code' => $code,
        ], $this->customerHeaders($ava))->assertCreated()
            ->assertJsonPath('data.cod', ['fee' => '0.00', 'advance_amount' => '40.00', 'advance_paid' => '0.00', 'cod_due' => '0.00'])->json('data.number');
        $this->payAdvance($number, '40.00')->assertJsonPath('data.result', 'paid');

        $order = Order::where('number', $number)->first();
        $this->assertSame(['processing', 'paid', '40.00', '0.00'], [$order->status, $order->payment_status, $order->advance_paid, $order->cod_due]);
        $this->assertSame(10, $order->reward_points_earned, '1,000 × 0.01');
        $this->assertSame(10, $ava->refresh()->reward_points);
        $this->assertSame(1, RewardTransaction::where('type', 'earn')->count());
        $this->admin('GET', '/api/admin/v1/orders?payment_status=paid')->assertOk()->assertJsonPath('data.0.number', $number);

        // Paid again (a repeated report, a staff invoice) changes nothing: points are earned once.
        $this->admin('POST', "/api/admin/v1/orders/{$number}/invoices", [])->assertUnprocessable();
        $this->assertSame(1, RewardTransaction::where('type', 'earn')->count());

        // Everything the customer paid can be refunded: the gift card part to the card, the advance through SSLCommerz.
        $this->admin('GET', "/api/admin/v1/orders/{$number}/refundable")->assertOk()->assertJsonPath('data.max_total', '1060.00')
            ->assertJsonPath('data.gift_card_refundable', '1020.00');
        $item = $order->items()->sole();
        $this->admin('POST', "/api/admin/v1/orders/{$number}/credit-memos", ['items' => [['order_item_id' => $item->id, 'quantity' => 1]],
            'shipping_refund' => '60.00', 'adjustment' => '0'])
            ->assertCreated()->assertJsonPath('data.total', '1060.00')->assertJsonPath('data.gift_card_refund', '1020.00')->assertJsonPath('data.refund_reference', 'RF-1');
        Http::assertSent(fn (Request $request) => str_contains($request->url(), 'refund_amount=40.00'));
        $order->refresh();
        $this->assertSame(['closed', 'refunded', '40.00'], [$order->status, $order->payment_status, $order->advance_refunded]);
        $this->assertSame('1020.00', $card->refresh()->balance);
    }

    public function test_r43_a_gift_card_bought_in_such_an_order_is_issued(): void
    {
        // Lamp ৳1,000 + a ৳50 gift card + delivery ৳60 = ৳1,110; a card pays ৳1,060 (never the gift card line); the advance ৳50 leaves nothing.
        $this->bdtStore('0.00');
        $lamp = $this->product(['price' => '1000.00', 'stock_quantity' => 10]);
        $giftProduct = $this->product(['name' => 'BuyNest Gift Card', 'type' => 'gift_card', 'price' => '0.00', 'stock_quantity' => 0,
            'gift_card_amounts' => ['50.00'], 'gift_card_min_amount' => '10.00', 'gift_card_max_amount' => '500.00']);
        [, $code] = app(GiftCards::class)->create(106000, []);
        $number = $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1],
            ['product_id' => $giftProduct->id, 'quantity' => 1, 'gift_card' => ['amount' => '50.00', 'recipient_name' => 'Sam', 'recipient_email' => 'sam@example.com']]], [
                'payment_method' => 'cod', 'phone' => '01712 345678', 'shipping_address' => $this->bdAddress($this->dhanmondi()), 'gift_card_code' => $code,
            ])->assertCreated()->assertJsonPath('data.cod.advance_amount', '50.00')->assertJsonPath('data.cod.cod_due', '0.00')->json('data.number');
        $this->payAdvance($number, '50.00')->assertJsonPath('data.result', 'paid');

        $order = Order::where('number', $number)->first();
        $this->assertSame('paid', $order->payment_status);
        $issued = GiftCard::whereIn('purchaser_order_item_id', $order->items()->pluck('id'))->sole();
        $this->assertSame(['50.00', 'BDT', 'sam@example.com'], [$issued->balance, $issued->currency, $issued->recipient_email]);
    }

    public function test_r43_an_advance_order_with_cash_left_to_collect_stays_partly_paid(): void
    {
        $this->bdtStore();
        $lamp = $this->product(['price' => '1000.00', 'stock_quantity' => 10]);
        $number = $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1]], [
            'payment_method' => 'cod', 'phone' => '01712 345678', 'shipping_address' => $this->bdAddress($this->savar()),
        ])->assertCreated()->json('data.number');
        $this->payAdvance($number, '120.00')->assertJsonPath('data.result', 'paid');

        $order = Order::where('number', $number)->first();
        $this->assertSame(['partially_paid', '120.00', '1000.00'], [$order->payment_status, $order->advance_paid, $order->cod_due]);
        $this->assertSame(1, Invoice::where('order_id', $order->id)->count());
    }

    /*
     * R42: after the switch to taka, money going back onto a spent gift card lands in taka.
     */

    /** A USD order of $20.00 paid entirely by a $20.00 card; returns [order, card, code]. */
    private function dollarOrderPaidByCard(): array
    {
        app(Settings::class)->put(['free_shipping_threshold' => '10.00']);
        $lamp = $this->product(['name' => 'Lamp', 'price' => '20.00', 'stock_quantity' => 5]);
        [$card, $code] = app(GiftCards::class)->create(2000, []);
        $number = $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1]], ['payment_method' => 'cod', 'gift_card_code' => $code])
            ->assertCreated()->assertJsonPath('data.currency', 'USD')->assertJsonPath('data.payment_status', 'paid')->json('data.number');
        $this->assertSame('0.00', $card->refresh()->balance);

        return [Order::where('number', $number)->first(), $card, $code];
    }

    public function test_r42_the_switch_converts_spent_cards_too(): void
    {
        [, $card] = $this->dollarOrderPaidByCard();
        config(['buynest.store.currency' => 'BDT']);
        $this->artisan('buynest:currency:convert', ['currency' => 'BDT', '--rate' => '110'])->assertSuccessful();

        $card->refresh();
        $this->assertSame(['0.00', '2200.00', 'BDT'], [$card->balance, $card->initial_balance, $card->currency]);
        $this->assertSame('Currency changed: 0.00 USD → 0.00 BDT (rate 110).', $card->transactions()->latest('id')->value('note'));
    }

    public function test_r42_a_refund_after_the_switch_lands_in_taka_and_the_card_pays_again(): void
    {
        [$order, $card, $code] = $this->dollarOrderPaidByCard();
        config(['buynest.store.currency' => 'BDT']);
        $this->artisan('buynest:currency:convert', ['currency' => 'BDT', '--rate' => '110'])->assertSuccessful();

        $this->admin('POST', "/api/admin/v1/orders/{$order->number}/credit-memos", ['items' => [], 'shipping_refund' => '0', 'adjustment' => '20.00'])
            ->assertCreated()->assertJsonPath('data.gift_card_refund', '20.00');
        $card->refresh();
        $this->assertSame(['2200.00', 'BDT'], [$card->balance, $card->currency]);

        // The card pays for a new taka order (the lamp is ৳2,200 now; shipping is free above ৳1,100).
        $lamp = Product::where('name', 'Lamp')->sole();
        $this->assertSame('2200.00', $lamp->price);
        $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1]], ['payment_method' => 'cod', 'gift_card_code' => $code])
            ->assertCreated()->assertJsonPath('data.currency', 'BDT')->assertJsonPath('data.totals.gift_card', '2200.00');
        $this->assertSame('0.00', $card->refresh()->balance);
    }

    /** The store switched to BDT at 110 by an older release: the spent card was left in USD. */
    private function cardLeftInDollars(): array
    {
        [$order, $card] = $this->dollarOrderPaidByCard();
        DB::table('currency_conversions')->insert(['from_currency' => 'USD', 'to_currency' => 'BDT', 'rate' => '110', 'rounding' => '1.00',
            'actor' => 'cli', 'counts' => '{}', 'created_at' => now()]);
        config(['buynest.store.currency' => 'BDT']);
        $this->assertSame('USD', $card->refresh()->currency);

        return [$order, $card];
    }

    public function test_r42_a_card_left_in_dollars_is_converted_on_refund(): void
    {
        [$order, $card] = $this->cardLeftInDollars();
        $this->admin('POST', "/api/admin/v1/orders/{$order->number}/credit-memos", ['items' => [], 'shipping_refund' => '0', 'adjustment' => '20.00'])
            ->assertCreated();

        $card->refresh();
        $this->assertSame(['2200.00', '2200.00', 'BDT'], [$card->balance, $card->initial_balance, $card->currency]);
        $notes = $card->transactions()->reorder()->orderBy('id')->pluck('note')->all();
        $this->assertContains('Currency changed: 0.00 USD → 0.00 BDT (rate 110).', $notes);
        $this->assertStringContainsString('$20.00 USD → ৳2,200.00 BDT (rate 110)', end($notes));
    }

    public function test_r42_a_card_left_in_dollars_is_converted_on_cancel_and_on_a_staff_credit(): void
    {
        // Cancel: a COD order paid partly by a card (USD), the card left in USD by an older switch.
        $lamp = $this->product(['price' => '20.00', 'stock_quantity' => 5]);
        [$card, $code] = app(GiftCards::class)->create(1000, []);
        $number = $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1]], ['payment_method' => 'cod', 'gift_card_code' => $code])
            ->assertCreated()->json('data.number');
        DB::table('currency_conversions')->insert(['from_currency' => 'USD', 'to_currency' => 'BDT', 'rate' => '110', 'rounding' => '1.00',
            'actor' => 'cli', 'counts' => '{}', 'created_at' => now()]);
        config(['buynest.store.currency' => 'BDT']);
        $this->admin('PATCH', "/api/admin/v1/orders/{$number}", ['status' => 'cancelled'])->assertOk();
        $card->refresh();
        $this->assertSame(['1100.00', 'BDT'], [$card->balance, $card->currency]);

        // A staff credit on another spent dollar card: converted first, then the taka amount is added.
        [$spent] = app(GiftCards::class)->create(500, []);
        $spent->forceFill(['currency' => 'USD', 'balance' => '0.00'])->save();
        $this->admin('POST', "/api/admin/v1/gift-cards/{$spent->id}/adjust", ['amount' => '300', 'note' => 'Goodwill'])->assertOk()
            ->assertJsonPath('data.balance', '300.00')->assertJsonPath('data.currency', 'BDT')->assertJsonPath('data.initial_balance', '550.00');
    }

    public function test_r42_without_a_recorded_rate_nothing_goes_onto_a_dollar_card(): void
    {
        [$order, $card] = $this->dollarOrderPaidByCard();
        config(['buynest.store.currency' => 'BDT']); // switched without the conversion command: no rate recorded

        $message = $this->admin('POST', "/api/admin/v1/orders/{$order->number}/credit-memos", ['items' => [], 'shipping_refund' => '0', 'adjustment' => '20.00'])
            ->assertUnprocessable()->json('errors.refund.0');
        $this->assertStringContainsString('no exchange rate was recorded', $message);
        $this->assertSame(['0.00', 'USD'], [$card->refresh()->balance, $card->currency]);
        $this->assertSame(0, Http::recorded()->count(), 'no provider was called');

        $this->admin('POST', "/api/admin/v1/gift-cards/{$card->id}/adjust", ['amount' => '10', 'note' => 'Goodwill'])
            ->assertUnprocessable()->assertJsonValidationErrors('amount');
        $this->assertSame('0.00', $card->refresh()->balance);
    }

    public function test_switch_rate_helper(): void
    {
        $this->assertSame(1234, Currency::convertAtSwitchRate(1234, 'USD', 'USD'));
        $this->assertNull(Currency::convertAtSwitchRate(1000, 'USD', 'BDT'));
        DB::table('currency_conversions')->insert(['from_currency' => 'USD', 'to_currency' => 'BDT', 'rate' => '110', 'rounding' => '1.00',
            'actor' => 'cli', 'counts' => '{}', 'created_at' => now()]);
        $this->assertSame(220000, Currency::convertAtSwitchRate(2000, 'USD', 'BDT'));
        $this->assertSame(2000, Currency::convertAtSwitchRate(220000, 'BDT', 'USD'), 'the other way round divides by the rate');
        $this->assertSame(1, Currency::convertAtSwitchRate(55, 'BDT', 'USD'), '0.5 cent rounds half up');
    }

    /*
     * R44: orders placed in dollars but paid after the switch.
     */

    private function recordSwitch(): void
    {
        DB::table('currency_conversions')->insert(['from_currency' => 'USD', 'to_currency' => 'BDT', 'rate' => '110', 'rounding' => '1.00',
            'actor' => 'cli', 'counts' => '{}', 'created_at' => now()]);
        config(['buynest.store.currency' => 'BDT']);
    }

    private function dollarGiftCardOrder(): string
    {
        $giftProduct = $this->product(['name' => 'BuyNest Gift Card', 'type' => 'gift_card', 'price' => '0.00', 'stock_quantity' => 0,
            'gift_card_amounts' => ['50.00'], 'gift_card_min_amount' => '10.00', 'gift_card_max_amount' => '500.00']);

        return $this->placeOrder([['product_id' => $giftProduct->id, 'quantity' => 1, 'gift_card' => ['amount' => '50.00', 'recipient_name' => 'Sam',
            'recipient_email' => 'sam@example.com']]], ['payment_method' => 'cod'])->assertCreated()->assertJsonPath('data.currency', 'USD')->json('data.number');
    }

    public function test_r44_a_dollar_gift_card_line_paid_after_the_switch_is_issued_in_taka(): void
    {
        $number = $this->dollarGiftCardOrder();
        $this->recordSwitch();
        $this->admin('POST', "/api/admin/v1/orders/{$number}/invoices", [])->assertCreated();

        $card = GiftCard::whereNotNull('purchaser_order_item_id')->sole();
        $this->assertSame(['5500.00', '5500.00', 'BDT'], [$card->balance, $card->initial_balance, $card->currency]);
    }

    public function test_r44_without_a_rate_no_card_is_made_and_staff_are_told(): void
    {
        $number = $this->dollarGiftCardOrder();
        config(['buynest.store.currency' => 'BDT']);
        $this->admin('POST', "/api/admin/v1/orders/{$number}/invoices", [])->assertCreated();

        $this->assertSame(0, GiftCard::whereNotNull('purchaser_order_item_id')->count());
        $this->assertSame("Couldn't issue gift card for order {$number}: no exchange rate", AdminNotification::where('type', 'payment_problem')->sole()->title);
    }

    public function test_r44_points_for_a_dollar_order_paid_after_the_switch_match_the_taka_amount(): void
    {
        app(Settings::class)->put(['rewards_enabled' => true, 'rewards_earn_rate' => '0.01', 'free_shipping_threshold' => '1.00']);
        $lamp = $this->product(['price' => '20.00', 'stock_quantity' => 5]);
        $ava = Customer::factory()->create(['email' => 'ava@example.com']);
        $dollar = $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1]], ['email' => 'ava@example.com'], $this->customerHeaders($ava))
            ->assertCreated()->json('data.number');

        // Same currency: unchanged (20 × 0.01 = 0 points; the rate is per taka after the switch).
        $this->recordSwitch();
        $this->admin('POST', "/api/admin/v1/orders/{$dollar}/invoices", [])->assertCreated();
        $this->assertSame(22, Order::where('number', $dollar)->value('reward_points_earned'), '$20 = ৳2,200 × 0.01');

        $lamp->update(['price' => '2200.00']);
        $taka = $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1]], ['email' => 'ava@example.com'], $this->customerHeaders($ava))
            ->assertCreated()->assertJsonPath('data.currency', 'BDT')->json('data.number');
        $this->admin('POST', "/api/admin/v1/orders/{$taka}/invoices", [])->assertCreated();
        $this->assertSame(22, Order::where('number', $taka)->value('reward_points_earned'));
    }

    public function test_r44_without_a_rate_no_points_are_guessed(): void
    {
        app(Settings::class)->put(['rewards_enabled' => true, 'rewards_earn_rate' => '0.01', 'free_shipping_threshold' => '1.00']);
        $lamp = $this->product(['price' => '20.00', 'stock_quantity' => 5]);
        $ava = Customer::factory()->create(['email' => 'ava@example.com']);
        $number = $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1]], ['email' => 'ava@example.com'], $this->customerHeaders($ava))
            ->assertCreated()->json('data.number');
        config(['buynest.store.currency' => 'BDT']);
        $this->admin('POST', "/api/admin/v1/orders/{$number}/invoices", [])->assertCreated();
        $this->assertSame([0, 0], [Order::where('number', $number)->value('reward_points_earned'), $ava->refresh()->reward_points]);
    }

    public function test_r44_same_currency_orders_are_unchanged(): void
    {
        app(Settings::class)->put(['rewards_enabled' => true, 'rewards_earn_rate' => '1.00']);
        $number = $this->dollarGiftCardOrder();
        $this->admin('POST', "/api/admin/v1/orders/{$number}/invoices", [])->assertCreated();
        $card = GiftCard::whereNotNull('purchaser_order_item_id')->sole();
        $this->assertSame(['50.00', 'USD'], [$card->balance, $card->currency]);
    }

    /*
     * R49: importing a product CSV keeps today's stock unless asked.
     */

    private function import(string $csv, array $options = []): TestResponse
    {
        $this->headers ??= $this->adminHeaders();
        $this->app['auth']->forgetGuards();

        return $this->post('/api/admin/v1/products/import', ['file' => UploadedFile::fake()->createWithContent('products.csv', $csv), ...$options],
            [...$this->headers, 'Accept' => 'application/json']);
    }

    private function export(): string
    {
        $this->headers ??= $this->adminHeaders();
        $this->app['auth']->forgetGuards();

        return $this->get('/api/admin/v1/products/export.csv', $this->headers)->assertOk()->streamedContent();
    }

    public function test_r49_an_old_export_does_not_put_back_sold_stock(): void
    {
        $mug = $this->product(['sku' => 'MUG-1', 'name' => 'Mug', 'stock_quantity' => 20]);
        $csv = $this->export();
        $mug->decrement('stock_quantity', 5); // sold during the day

        $change = [['row' => 2, 'sku' => 'MUG-1', 'name' => 'Mug', 'from' => 15, 'to' => 20]];
        $this->import($csv)->assertOk()->assertJsonPath('data.update_stock', false)->assertJsonPath('data.stock_changes', $change)
            ->assertJsonPath('data.unchanged', 1)->assertJsonPath('data.updated', 0);
        $this->import($csv, ['dry_run' => '0'])->assertOk()->assertJsonPath('data.stock_changes', $change)->assertJsonPath('data.unchanged', 1);
        $this->assertSame(15, $mug->fresh()->stock_quantity);

        // Asked for: the file's stock is applied.
        $this->import($csv, ['dry_run' => '0', 'update_stock' => '1'])->assertOk()->assertJsonPath('data.update_stock', true)
            ->assertJsonPath('data.stock_changes', $change)->assertJsonPath('data.updated', 1);
        $this->assertSame(20, $mug->fresh()->stock_quantity);

        $this->import($csv, ['update_stock' => 'maybe'])->assertUnprocessable()->assertJsonValidationErrors('update_stock');
    }

    public function test_r49_new_products_take_the_stock_cell(): void
    {
        $this->product(['sku' => 'MUG-1', 'name' => 'Mug', 'stock_quantity' => 3, 'category_id' => Category::factory()->create(['slug' => 'home'])->id]);
        $csv = "sku,name,category_slug,price,stock_quantity\nNEW-1,New Thing,home,10.00,7\nMUG-1,Mug,,,9\n";
        $this->import($csv, ['dry_run' => '0'])->assertOk()->assertJsonPath('data.created', 1)->assertJsonPath('data.unchanged', 1)
            ->assertJsonPath('data.stock_changes', [['row' => 3, 'sku' => 'MUG-1', 'name' => 'Mug', 'from' => 3, 'to' => 9]]);
        $this->assertSame([7, 3], [Product::where('sku', 'NEW-1')->value('stock_quantity'), Product::where('sku', 'MUG-1')->value('stock_quantity')]);
    }

    public function test_r49_a_variant_product_with_another_stock_cell_imports_when_stock_is_ignored(): void
    {
        $shirt = $this->product(['sku' => 'SHIRT-1', 'name' => 'Shirt', 'stock_quantity' => 0, 'has_variants' => true, 'price' => '10.00']);
        ProductVariant::create(['product_id' => $shirt->id, 'sku' => 'SHIRT-1-S', 'option_value_ids' => [], 'option_key' => 's', 'price' => null,
            'stock_quantity' => 4, 'is_active' => true]);
        $shirt->syncVariantStock();
        $csv = "sku,name,price,stock_quantity\nSHIRT-1,Shirt Renamed,10.00,50\n";

        $this->import($csv, ['dry_run' => '0'])->assertOk()->assertJsonPath('data.errors', [])->assertJsonPath('data.updated', 1)
            ->assertJsonPath('data.stock_changes.0.from', 4)->assertJsonPath('data.stock_changes.0.to', 50);
        $this->assertSame(['Shirt Renamed', 4], [$shirt->fresh()->name, $shirt->fresh()->stock_quantity]);

        $this->import($csv, ['update_stock' => 'true'])->assertOk()->assertJsonPath('data.errors.0.column', 'stock_quantity');
    }

    /*
     * R64: "change order status" alone can't record payments or shipments.
     */

    public function test_r64_change_status_alone_cannot_record_payments_or_shipments(): void
    {
        $lamp = $this->product(['price' => '20.00', 'stock_quantity' => 10]);
        $number = $this->placeOrder([['product_id' => $lamp->id, 'quantity' => 1]])->assertCreated()->json('data.number');
        $statusOnly = $this->signInAdmin(Admin::factory()->role(['orders.view', 'orders.edit'])->create());

        $this->asAdmin($statusOnly, 'PATCH', "/api/admin/v1/orders/{$number}", ['payment_status' => 'paid'])->assertForbidden()
            ->assertExactJson(['message' => 'Your role doesn\'t allow this.', 'code' => 'permission_denied', 'permission' => 'invoices.create']);
        $this->asAdmin($statusOnly, 'PATCH', "/api/admin/v1/orders/{$number}", ['status' => 'shipped'])->assertForbidden()
            ->assertJsonPath('code', 'permission_denied')->assertJsonPath('permission', 'shipments.create');
        $this->assertSame([0, 'processing'], [Invoice::count(), Order::where('number', $number)->value('status')]);

        // Sales staff (all three permissions) still can; then cash on a delivered order needs invoices.create too.
        $sales = $this->signInAdmin(Admin::factory()->role('Sales staff')->create());
        $this->asAdmin($sales, 'PATCH', "/api/admin/v1/orders/{$number}", ['status' => 'shipped'])->assertOk()->assertJsonPath('data.status', 'shipped');
        $this->asAdmin($statusOnly, 'PATCH', "/api/admin/v1/orders/{$number}", ['status' => 'delivered', 'collected_amount' => '20.00'])->assertForbidden()
            ->assertJsonPath('permission', 'invoices.create');
        $this->assertSame('shipped', Order::where('number', $number)->value('status'));
        // Plain status changes and notes still work with orders.edit alone.
        $this->asAdmin($statusOnly, 'PATCH', "/api/admin/v1/orders/{$number}", ['status' => 'delivered'])->assertOk()->assertJsonPath('data.status', 'delivered');
        $this->asAdmin($sales, 'PATCH', "/api/admin/v1/orders/{$number}", ['payment_status' => 'paid'])->assertOk()->assertJsonPath('data.payment_status', 'paid');
    }
}
