<?php

namespace Tests\Feature;

use App\Models\Admin;
use App\Models\AuditLog;
use App\Models\Category;
use App\Models\Customer;
use App\Models\NewsletterSubscriber;
use App\Models\Order;
use App\Models\Product;
use App\Models\Shipment;
use App\Services\GiftCards;
use App\Services\Settings;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Mail;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\StreamedResponse;
use Tests\Feature\Concerns\PlacesOrders;
use Tests\TestCase;

/**
 * Phase 28, builder A (docs/backend/PHASE28_CONTRACT.md): the last backend
 * bugs of the 2026-11-29 review: gift card caps of 10,000 (R27), admin date
 * filters on UTC days (R17), CSV exports that load whole tables (R22) and the
 * orders export's delivery status filter (R16). The Pathao status mapping
 * (R21) is tested in CourierBookingTest, next to its stand-in. Each test
 * failed before its fix (R16's passed: the API already filtered, the bug was
 * in the admin and the sign-in service).
 */
class Phase28BackendFixesTest extends TestCase
{
    use PlacesOrders, RefreshDatabase;

    private ?array $headers = null;

    protected function setUp(): void
    {
        parent::setUp();
        Mail::fake();
        Http::preventStrayRequests();
    }

    private function admin(string $method, string $uri, array $body = []): TestResponse
    {
        $this->headers ??= $this->adminHeaders();

        return $this->asAdmin($this->headers, $method, $uri, $body);
    }

    /** The CSV body of a download, streamed or not. */
    private function csv(TestResponse $response): string
    {
        return $response->baseResponse instanceof StreamedResponse ? (string) $response->streamedContent() : (string) $response->getContent();
    }

    private function dhaka(): void
    {
        app(Settings::class)->put(['store_timezone' => 'Asia/Dhaka']);
    }

    /*
     * R27: gift card amounts up to 1,000,000 (the product price cap), so taka amounts fit.
     */

    public function test_gift_card_products_take_amounts_up_to_a_million(): void
    {
        $category = Category::factory()->create();
        $body = ['name' => 'Taka gift card', 'category' => $category->slug, 'price' => 0, 'stock_quantity' => 0, 'type' => 'gift_card', 'weight' => 0];

        $id = $this->admin('POST', '/api/admin/v1/products', [...$body, 'gift_card_amounts' => [1000, 11000], 'gift_card_min_amount' => 500,
            'gift_card_max_amount' => 55000])->assertCreated()->json('data.id');
        $this->getJson("/api/v1/products/{$id}")->assertOk()
            ->assertJsonPath('data.gift_card', ['amounts' => ['1000.00', '11000.00'], 'custom' => ['min' => '500.00', 'max' => '55000.00']]);
        $this->admin('PATCH', "/api/admin/v1/products/{$id}", ['gift_card_amounts' => [1000000], 'gift_card_min_amount' => 1, 'gift_card_max_amount' => 1000000])
            ->assertOk()->assertJsonPath('data.gift_card', ['amounts' => ['1000000.00'], 'custom' => ['min' => '1.00', 'max' => '1000000.00']]);

        $this->admin('PATCH', "/api/admin/v1/products/{$id}", ['gift_card_amounts' => ['1000000.01']])
            ->assertUnprocessable()->assertJsonValidationErrors('gift_card_amounts.0');
        $this->admin('PATCH', "/api/admin/v1/products/{$id}", ['gift_card_min_amount' => 10, 'gift_card_max_amount' => '1000000.01'])
            ->assertUnprocessable()->assertJsonValidationErrors('gift_card_max_amount');
        $this->admin('PATCH', "/api/admin/v1/products/{$id}", ['gift_card_min_amount' => '1000000.01', 'gift_card_max_amount' => '1000000.01'])
            ->assertUnprocessable()->assertJsonValidationErrors('gift_card_min_amount');

        // A shopper's own amount within the product's range (the cart's own cap was 100,000).
        $this->postJson('/api/v1/cart/validate', ['items' => [['product_id' => $id, 'quantity' => 1,
            'gift_card' => ['amount' => '150000.00', 'recipient_name' => 'Sam', 'recipient_email' => 'sam@example.com']]]])
            ->assertOk()->assertJsonPath('data.problems', [])->assertJsonPath('data.totals.total', '150000.00');
    }

    public function test_staff_issue_and_adjust_cards_up_to_a_million(): void
    {
        $id = $this->admin('POST', '/api/admin/v1/gift-cards', ['amount' => '15000'])->assertCreated()
            ->assertJsonPath('data.initial_balance', '15000.00')->json('data.id');
        $this->admin('POST', "/api/admin/v1/gift-cards/{$id}/adjust", ['amount' => '-12000', 'note' => 'Part used in the shop'])->assertOk()
            ->assertJsonPath('data.balance', '3000.00');
        $this->admin('POST', "/api/admin/v1/gift-cards/{$id}/adjust", ['amount' => '1000000', 'note' => 'Corporate top-up'])->assertOk()
            ->assertJsonPath('data.balance', '1003000.00');
        $this->admin('POST', "/api/admin/v1/gift-cards/{$id}/adjust", ['amount' => '-1000000.00', 'note' => 'Top-up undone'])->assertOk()
            ->assertJsonPath('data.balance', '3000.00');
        foreach (['1000000.01', '-1000000.01', '0', '0.00'] as $amount) {
            $this->admin('POST', "/api/admin/v1/gift-cards/{$id}/adjust", ['amount' => $amount, 'note' => 'Too much'])
                ->assertUnprocessable()->assertJsonValidationErrors('amount');
        }

        $this->admin('POST', '/api/admin/v1/gift-cards', ['amount' => '1000000'])->assertCreated()->assertJsonPath('data.initial_balance', '1000000.00');
        $this->admin('POST', '/api/admin/v1/gift-cards', ['amount' => '1000000.01'])->assertUnprocessable()->assertJsonValidationErrors('amount');
    }

    /** A refused adjustment names the card's own currency (it said "$" even for a taka card). */
    public function test_a_refused_adjustment_names_the_cards_currency(): void
    {
        config(['buynest.store.currency' => 'BDT']);
        $id = $this->admin('POST', '/api/admin/v1/gift-cards', ['amount' => '1500'])->assertCreated()->json('data.id');
        $message = $this->admin('POST', "/api/admin/v1/gift-cards/{$id}/adjust", ['amount' => '-2000', 'note' => 'Too much'])
            ->assertUnprocessable()->json('errors.amount.0');

        $this->assertStringContainsString('৳', $message);
        $this->assertStringContainsString('1,500.00', $message);
        $this->assertStringNotContainsString('$', $message);
    }

    /*
     * R17: admin date filters use the store time zone's days. 2026-11-09 21:00 UTC is 2026-11-10 03:00 in Dhaka.
     */

    public function test_shipments_date_filter_uses_the_store_days(): void
    {
        $this->dhaka();
        $order = Order::factory()->create();
        Shipment::forceCreate(['order_id' => $order->id, 'number' => 'SHP-EARLY', 'carrier' => 'other', 'created_at' => '2026-11-09 21:00:00']);

        $this->assertSame(['SHP-EARLY'], array_column($this->admin('GET', '/api/admin/v1/shipments?from=2026-11-10&to=2026-11-10')->assertOk()->json('data'), 'number'));
        $this->admin('GET', '/api/admin/v1/shipments?from=2026-11-09&to=2026-11-09')->assertOk()->assertJsonPath('meta.total', 0);
        $this->admin('GET', '/api/admin/v1/shipments?to=2026-11-09')->assertOk()->assertJsonPath('meta.total', 0);
        $this->admin('GET', '/api/admin/v1/shipments?from=2026-11-11')->assertOk()->assertJsonPath('meta.total', 0);
    }

    public function test_customers_date_filter_and_export_use_the_store_days(): void
    {
        $this->dhaka();
        $customer = Customer::factory()->create(['first_name' => 'Nadia', 'created_at' => '2026-11-09 21:00:00']);
        Customer::factory()->create(['first_name' => 'Late', 'created_at' => '2026-11-10 18:00:00']); // 11 Nov, 00:00 in Dhaka

        $this->assertSame(['Nadia'], array_column($this->admin('GET', '/api/admin/v1/customers?created_from=2026-11-10&created_to=2026-11-10')
            ->assertOk()->json('data'), 'first_name'));
        $this->admin('GET', '/api/admin/v1/customers?created_from=2026-11-09&created_to=2026-11-09')->assertOk()->assertJsonPath('meta.total', 0);

        $lines = array_values(array_filter(explode("\n", $this->csv($this->admin('GET', '/api/admin/v1/customers/export.csv?created_from=2026-11-10&created_to=2026-11-10')
            ->assertOk()))));
        $this->assertCount(2, $lines);
        $this->assertStringStartsWith("{$customer->id},Nadia,", $lines[1]);
    }

    public function test_audit_log_and_gift_card_report_use_the_store_days(): void
    {
        $this->dhaka();
        $entry = AuditLog::forceCreate(['action' => 'product.updated', 'summary' => 'Early in Dhaka', 'created_at' => '2026-11-09 21:00:00']);
        $this->assertContains($entry->id, array_column($this->admin('GET', '/api/admin/v1/audit?from=2026-11-10&to=2026-11-10')->assertOk()->json('data'), 'id'));
        $this->assertNotContains($entry->id, array_column($this->admin('GET', '/api/admin/v1/audit?from=2026-11-09&to=2026-11-09')->assertOk()->json('data'), 'id'));

        Carbon::setTestNow('2026-11-09 21:00:00');
        app(GiftCards::class)->create(150000, [], Admin::factory()->create());
        Carbon::setTestNow('2026-11-10 20:00:00'); // 11 Nov in Dhaka: the default range ends today
        $this->admin('GET', '/api/admin/v1/reports/gift-cards?from=2026-11-10&to=2026-11-10')->assertOk()
            ->assertJsonPath('data.from', '2026-11-10')->assertJsonPath('data.to', '2026-11-10')
            ->assertJsonPath('data.issued_by_staff', ['count' => 1, 'amount' => '1500.00']);
        $this->admin('GET', '/api/admin/v1/reports/gift-cards?from=2026-11-09&to=2026-11-09')->assertOk()
            ->assertJsonPath('data.issued_by_staff.count', 0);
        $this->admin('GET', '/api/admin/v1/reports/gift-cards')->assertOk()
            ->assertJsonPath('data.from', '2026-10-13')->assertJsonPath('data.to', '2026-11-11')->assertJsonPath('data.issued_by_staff.count', 1);
        Carbon::setTestNow();
    }

    /*
     * R22: the order and customer exports stream, reading rows in chunks; the file is unchanged.
     */

    public function test_orders_export_is_streamed_and_byte_identical(): void
    {
        $ava = Customer::factory()->create(['first_name' => 'Ava', 'last_name' => 'Rahman']);
        $address = ['first_name' => 'Ava', 'last_name' => 'Rahman', 'line1' => 'House 4', 'city' => 'Dhaka', 'country' => 'Bangladesh'];
        $first = Order::factory()->create(['email' => 'ava@example.com', 'phone' => '01712345678', 'customer_id' => $ava->id, 'customer_group' => 'general',
            'shipping_address' => $address, 'placed_at' => '2026-11-01 10:00:00', 'currency' => 'BDT', 'coupon_code' => 'NEST10',
            'subtotal' => '1000.00', 'discount_total' => '100.00', 'shipping_total' => '60.00', 'grand_total' => '960.00']);
        $second = Order::factory()->create(['email' => 'guest@example.com', 'phone' => '+15550100100', 'payment_method' => 'stripe',
            'shipping_address' => [...$address, 'first_name' => '=SUM(A1)', 'last_name' => 'Guest', 'city' => 'Sylhet, Zindabazar'],
            'placed_at' => '2026-11-02 11:30:00', 'status' => 'shipped', 'currency' => 'USD']);
        $first->items()->create(['product_id' => null, 'sku' => 'LAMP-1', 'name' => 'Lamp', 'unit_price' => '500.00', 'discount_percent' => '0.00',
            'sale_price' => '500.00', 'quantity' => 2, 'line_total' => '1000.00']);

        $response = $this->admin('GET', '/api/admin/v1/orders/export.csv')->assertOk()->assertHeader('Content-Type', 'text/csv; charset=UTF-8')
            ->assertHeader('Content-Disposition', 'attachment; filename="orders-'.now()->format('Y-m-d').'.csv"');
        $this->assertInstanceOf(StreamedResponse::class, $response->baseResponse);
        $this->assertSame(
            'number,placed_at,status,payment_status,source,customer_name,email,phone,customer_group,items,subtotal,discount,shipping,tax,total,paid,refunded,'
            ."payment_method,shipping_method,coupon_code,ship_to_city,ship_to_country,currency\n"
            ."{$second->number},2026-11-02T11:30:00Z,shipped,unpaid,storefront,\"'=SUM(A1) Guest\",guest@example.com,'+15550100100,,0,50.00,0.00,0.00,0.00,50.00,"
            ."0.00,0.00,stripe,standard,,\"Sylhet, Zindabazar\",Bangladesh,USD\n"
            ."{$first->number},2026-11-01T10:00:00Z,processing,unpaid,storefront,\"Ava Rahman\",ava@example.com,01712345678,general,2,1000.00,100.00,60.00,0.00,960.00,"
            ."0.00,0.00,cod,standard,NEST10,Dhaka,Bangladesh,BDT\n",
            $this->csv($response));
    }

    public function test_customers_export_is_streamed_and_byte_identical(): void
    {
        $ava = Customer::factory()->create(['first_name' => 'Ava', 'last_name' => 'Rahman', 'email' => 'ava@example.com', 'phone' => '01712345678',
            'created_at' => '2026-11-01 10:00:00', 'last_login_at' => '2026-11-05 08:15:00']);
        $ben = Customer::factory()->unverified()->create(['first_name' => '@Ben', 'last_name' => 'Hasan, Jr', 'email' => 'ben@example.com', 'phone' => '=1+1',
            'created_at' => '2026-11-02 10:00:00', 'last_login_at' => null]);
        Order::factory()->create(['customer_id' => $ava->id, 'grand_total' => '960.00']);
        Order::factory()->create(['customer_id' => $ava->id, 'grand_total' => '40.50']);
        Order::factory()->create(['customer_id' => $ava->id, 'grand_total' => '500.00', 'status' => 'cancelled']);

        $response = $this->admin('GET', '/api/admin/v1/customers/export.csv')->assertOk()->assertHeader('Content-Type', 'text/csv; charset=UTF-8')
            ->assertHeader('Content-Disposition', 'attachment; filename="customers-'.now()->format('Y-m-d').'.csv"');
        $this->assertInstanceOf(StreamedResponse::class, $response->baseResponse);
        $group = $ava->fresh()->group?->name;
        $this->assertSame(
            "id,first_name,last_name,email,phone,group,status,email_verified,orders_count,lifetime_spent,last_login_at,created_at\n"
            ."{$ben->id},'@Ben,\"Hasan, Jr\",ben@example.com,'=1+1,{$group},unverified,no,0,0.00,,2026-11-02T10:00:00Z\n"
            ."{$ava->id},Ava,Rahman,ava@example.com,01712345678,{$group},active,yes,3,1000.50,2026-11-05T08:15:00Z,2026-11-01T10:00:00Z\n",
            $this->csv($response));
    }

    public function test_big_exports_read_rows_in_chunks(): void
    {
        $template = Order::factory()->make()->getAttributes();
        $customerTemplate = Customer::factory()->make()->getAttributes();
        foreach (array_chunk(range(1, 3000), 500) as $chunk) {
            DB::table('orders')->insert(array_map(fn ($n) => [...$template, 'email' => "buyer{$n}@example.com", 'number' => 'BX-'.$n,
                'created_at' => now(), 'updated_at' => now()], $chunk));
            DB::table('customers')->insert(array_map(fn ($n) => [...$customerTemplate, 'email' => "buyer{$n}@example.com", 'phone' => '0171'.str_pad((string) $n, 7, '0', STR_PAD_LEFT),
                'created_at' => now(), 'updated_at' => now()], $chunk));
        }
        $this->headers = $this->adminHeaders();

        // Chunked reads: "select ... from `orders` where `id` < ? order by `id` desc limit 500" (the old code: one query, no limit).
        $table = null;
        $selects = 0;
        DB::listen(function ($query) use (&$selects, &$table) {
            if ($table && preg_match("/ from `{$table}` where .*`id` (<|is not null).* limit \\d+$/is", $query->sql)) {
                $selects++;
            }
        });
        foreach (['orders' => '/api/admin/v1/orders/export.csv', 'customers' => '/api/admin/v1/customers/export.csv'] as $table => $uri) {
            $selects = 0;
            gc_collect_cycles();
            $before = memory_get_usage();
            memory_reset_peak_usage();
            $csv = $this->csv($this->admin('GET', $uri)->assertOk());
            $growth = memory_get_peak_usage() - $before;

            $this->assertSame(3001, substr_count($csv, "\n"), $table);
            $this->assertGreaterThanOrEqual(3, $selects, "{$table}: read in chunks (3,000 rows), not one query");
            // Measured: streamed ~6 MB (orders) / ~5 MB (customers); the old code took ~34 MB / ~15 MB.
            $this->assertLessThan(10 * 1024 * 1024, $growth, "{$table}: memory grew by ".round($growth / 1048576, 1).' MB');
        }
    }

    public function test_products_and_newsletter_exports_stream_in_the_list_order(): void
    {
        $category = Category::factory()->create();
        Product::factory()->count(450)->sequence(fn ($sequence) => ['price' => (string) (10 + $sequence->index % 7).'.00'])->create(['category_id' => $category->id]);
        NewsletterSubscriber::create(['email' => 'first@example.com', 'status' => 'subscribed', 'source' => 'footer']);
        NewsletterSubscriber::create(['email' => 'second@example.com', 'status' => 'subscribed', 'source' => 'footer']);
        $this->headers = $this->adminHeaders();

        // Prices repeat: the order is price, then id, across the 200-product pages.
        $response = $this->admin('GET', '/api/admin/v1/products/export.csv?sort=price&direction=asc')->assertOk();
        $this->assertInstanceOf(StreamedResponse::class, $response->baseResponse);
        $skus = array_map(fn ($line) => str_getcsv($line, escape: '')[0], array_slice(array_filter(explode("\n", $this->csv($response))), 1));
        $this->assertSame(Product::orderBy('price')->orderBy('id')->pluck('sku')->all(), $skus);

        $response = $this->admin('GET', '/api/admin/v1/newsletter/subscribers/export.csv')->assertOk();
        $this->assertInstanceOf(StreamedResponse::class, $response->baseResponse);
        $this->assertSame(['email', 'second@example.com', 'first@example.com'],
            array_map(fn ($line) => explode(',', $line)[0], array_values(array_filter(explode("\n", $this->csv($response))))));
    }

    /*
     * R16 (backend check): the orders export keeps the delivery status filter (builder B passes it from the admin).
     */

    public function test_orders_export_respects_the_delivery_status_filter(): void
    {
        $delivered = Order::factory()->create();
        $onHold = Order::factory()->create();
        Order::factory()->create(); // no shipment
        Shipment::forceCreate(['order_id' => $delivered->id, 'carrier' => 'steadfast', 'delivery_status' => 'delivered', 'created_at' => now()]);
        Shipment::forceCreate(['order_id' => $onHold->id, 'carrier' => 'steadfast', 'delivery_status' => 'on_hold', 'created_at' => now()]);

        foreach (['delivered' => $delivered, 'on_hold' => $onHold] as $status => $order) {
            $lines = array_values(array_filter(explode("\n", $this->csv($this->admin('GET', "/api/admin/v1/orders/export.csv?delivery_status={$status}")->assertOk()))));
            $this->assertCount(2, $lines, $status);
            $this->assertStringStartsWith("{$order->number},", $lines[1]);
        }
        $this->assertCount(4, array_filter(explode("\n", $this->csv($this->admin('GET', '/api/admin/v1/orders/export.csv')->assertOk()))));
        $this->admin('GET', '/api/admin/v1/orders/export.csv?delivery_status=lost')->assertUnprocessable()->assertJsonValidationErrors('delivery_status');
    }
}
