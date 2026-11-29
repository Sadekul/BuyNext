<?php

namespace Tests\Feature;

use App\Mail\DailySummaryMail;
use App\Models\Admin;
use App\Models\AdminNotification;
use App\Models\AuditLog;
use App\Models\CourierPayout;
use App\Models\CreditMemo;
use App\Models\DailySummaryRun;
use App\Models\Invoice;
use App\Models\Order;
use App\Models\OrderReturn;
use App\Models\Product;
use App\Models\Shipment;
use App\Services\DailySummary;
use App\Services\Settings;
use Carbon\CarbonImmutable;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Mail;
use RuntimeException;
use Tests\Feature\Concerns\PlacesOrders;
use Tests\TestCase;

/**
 * Phase 25: the daily sales email (docs/backend/PHASE25_CONTRACT.md): off by
 * default, the same figures as the reports, the store time zone, once a day
 * (time check + a unique row per day, catch-up the same day), who gets it,
 * failures, the admin endpoints, and the email itself.
 */
class DailySummaryTest extends TestCase
{
    use PlacesOrders, RefreshDatabase;

    private const COMMAND = 'buynest:reports:daily-summary';

    private ?array $headers = null;

    protected function setUp(): void
    {
        parent::setUp();
        Mail::fake();
        Http::preventStrayRequests();
        config(['buynest.store.currency' => 'BDT']);
    }

    private function admin(string $method, string $uri, array $body = [])
    {
        $this->headers ??= $this->adminHeaders();

        return $this->asAdmin($this->headers, $method, $uri, $body);
    }

    private function settings(array $values): void
    {
        app(Settings::class)->put($values);
    }

    /** Switched on (stored directly, as a saved form would) for these admins. */
    private function enable(array $admins, string $time = '08:00'): void
    {
        $this->settings(['daily_summary_enabled' => true, 'daily_summary_time' => $time,
            'daily_summary_admin_ids' => array_map(fn (Admin $admin) => $admin->id, $admins)]);
    }

    private function reader(array $attributes = []): Admin
    {
        return Admin::factory()->role(['reports.view'])->create($attributes);
    }

    private function at(string $utc): void
    {
        $this->travelTo(CarbonImmutable::parse($utc, 'UTC'));
        $this->headers = null; // sign in again at the new time
    }

    private function order(array $attributes = []): Order
    {
        return Order::factory()->create(['currency' => 'BDT', 'placed_at' => '2026-11-28 10:00:00', ...$attributes])->fresh();
    }

    private function invoice(Order $order, string $amount, string $at, array $attributes = []): Invoice
    {
        $invoice = Invoice::create(['order_id' => $order->id, 'amount' => $amount, 'note' => 'Paid.', 'customer_notified' => false, ...$attributes]);
        $invoice->forceFill(['number' => Invoice::numberFor($invoice->id), 'created_at' => $at])->save();

        return $invoice;
    }

    private function memo(Order $order, string $total, string $at): void
    {
        $memo = CreditMemo::create(['order_id' => $order->id, 'subtotal' => $total, 'shipping_refund' => '0.00', 'adjustment' => '0.00', 'total' => $total,
            'restocked' => false, 'customer_notified' => false]);
        $memo->forceFill(['created_at' => $at])->save();
    }

    private function shipment(Order $order, string $carrier, string $status, array $attributes = []): Shipment
    {
        $shipment = Shipment::create(['order_id' => $order->id, 'carrier' => $carrier, 'tracking_number' => null, 'customer_notified' => false]);
        $shipment->forceFill(['number' => Shipment::numberFor($shipment->id), 'delivery_status' => $status, 'created_at' => '2026-11-27 10:00:00',
            'status_updated_at' => '2026-11-28 10:00:00', ...$attributes])->save();

        return $shipment;
    }

    private function summary(string $date = '2026-11-28'): array
    {
        return app(DailySummary::class)->build(CarbonImmutable::parse($date));
    }

    // ---- off by default ----

    public function test_it_is_off_by_default_and_the_command_sends_nothing(): void
    {
        $this->at('2026-11-29 09:00:00');
        $this->settings(['daily_summary_admin_ids' => [$this->reader()->id]]); // someone chosen, but never switched on

        $this->artisan(self::COMMAND)->expectsOutputToContain('off')->assertSuccessful();
        $this->artisan(self::COMMAND, ['--date' => '2026-11-28'])->assertSuccessful();
        Mail::assertNothingSent();
        $this->assertSame(0, DailySummaryRun::count());
        $this->assertSame(0, AdminNotification::count());

        $this->admin('GET', '/api/admin/v1/daily-summary')->assertOk()
            ->assertJsonPath('data.enabled', false)->assertJsonPath('data.time', '08:00')->assertJsonPath('data.timezone', 'UTC')
            ->assertJsonPath('data.recent_runs', [])->assertJsonPath('data.next_send', null);
    }

    // ---- the figures ----

    public function test_the_figures_equal_the_reports_for_the_same_day(): void
    {
        $this->at('2026-11-29 09:00:00');
        $this->settings(['store_timezone' => 'Asia/Dhaka']);
        // 28 November in Dhaka runs from 27 Nov 18:00 to 28 Nov 17:59:59 UTC.
        $cod = $this->order(['payment_method' => 'cod', 'grand_total' => '1060.00', 'placed_at' => '2026-11-27 19:00:00']);
        $card = $this->order(['payment_method' => 'card', 'payment_provider' => 'stripe', 'payment_reference' => 'pi_1', 'grand_total' => '500.00']);
        $this->order(['payment_method' => 'cod', 'grand_total' => '999.00', 'placed_at' => '2026-11-28 18:30:00']); // 29 Nov in Dhaka
        $this->order(['payment_method' => 'cod', 'grand_total' => '700.00', 'placed_at' => '2026-11-24 10:00:00']); // in the last 7 days
        $this->order(['status' => 'cancelled', 'grand_total' => '400.00']);
        $usd = $this->order(['payment_method' => 'card', 'currency' => 'USD', 'grand_total' => '20.00']);
        $this->memo($card, '100.00', '2026-11-28 11:00:00');
        $this->invoice($card, '500.00', '2026-11-28 10:05:00');
        $this->invoice($usd, '20.00', '2026-11-28 10:05:00');
        // A COD parcel: the courier collected the cash yesterday, and paid part of it on.
        $this->shipment($cod, 'steadfast', 'delivered', ['courier_fee_cents' => 6000]);
        $this->invoice($cod, '1060.00', '2026-11-28 12:00:00', ['kind' => 'cod_collection', 'collected_via' => 'steadfast']);
        CourierPayout::create(['carrier' => 'steadfast', 'amount' => '600.00', 'currency' => 'BDT', 'received_on' => '2026-11-28', 'admin_id' => Admin::factory()->create()->id]);
        // One parcel out with cash still to collect.
        $out = $this->order(['payment_method' => 'cod', 'status' => 'shipped', 'cod_due' => '640.00', 'grand_total' => '640.00', 'placed_at' => '2026-11-20 10:00:00']);
        $this->shipment($out, 'pathao', 'in_transit');

        $summary = $this->summary();
        $sales = $this->admin('GET', '/api/admin/v1/reports/sales?from=2026-11-28&to=2026-11-28')->assertOk()->json('data');
        $week = $this->admin('GET', '/api/admin/v1/reports/sales?from=2026-11-22&to=2026-11-28')->assertOk()->json('data.totals');
        $payments = $this->admin('GET', '/api/admin/v1/reports/payments?from=2026-11-28&to=2026-11-28')->assertOk()->json('data');
        $cash = $this->admin('GET', '/api/admin/v1/reports/cod?from=2026-11-28&to=2026-11-28')->assertOk()->json('data');

        $this->assertSame(['date' => '2026-11-28', 'date_label' => 'Saturday, 28 November 2026', 'timezone' => 'Asia/Dhaka', 'currency' => 'BDT'],
            array_intersect_key($summary, array_flip(['date', 'date_label', 'timezone', 'currency'])));
        $this->assertSame(['orders' => 2, 'units' => 0, 'gross' => '1560.00', 'refunds' => '100.00', 'net' => '1460.00', 'average_order' => '730.00'],
            $summary['sales']);
        foreach ($summary['sales'] as $field => $value) {
            $this->assertSame($sales['totals'][$field], $value, "sales {$field}");
        }
        $this->assertSame(['from' => '2026-11-22', 'to' => '2026-11-28', 'orders' => $week['orders'], 'net' => $week['net']], $summary['last_7_days']);
        $this->assertSame(3, $summary['last_7_days']['orders']);
        $this->assertSame(array_map(fn ($row) => [$row['label'], $row['orders'], $row['net']], $sales['by_payment_method']),
            array_map(fn ($row) => [$row['label'], $row['orders'], $row['net']], $summary['by_payment_method']));
        $this->assertSame($payments['totals'], $summary['money_in']);
        $this->assertSame('1060.00', $summary['money_in']['cod_cash']);
        $this->assertSame('100.00', $summary['money_in']['refunds']);
        $this->assertSame(array_map(fn ($row) => [$row['label'], $row['owed'], $row['fees_reported'], $row['note']], $cash['balances']),
            array_map(fn ($row) => [$row['label'], $row['owed'], $row['fees_reported'], $row['note']], $summary['couriers']));
        $this->assertSame([['Steadfast', '400.00']], array_map(fn ($row) => [$row['label'], $row['owed']], $summary['couriers'])); // 1060 − 60 fee − 600 paid
        $this->assertSame($cash['outstanding'], $summary['cod_outstanding']);
        $this->assertSame(['orders' => 1, 'amount' => '640.00'], $summary['cod_outstanding']);
        // Phase 12: the dollar order is listed on its own, never added to the taka totals.
        $this->assertSame([['currency' => 'USD', 'orders' => 1, 'gross' => '20.00', 'refunds' => '0.00', 'net' => '20.00']], $summary['other_currencies']);
        $this->assertSame($sales['other_currencies'], $summary['other_currencies']);

        // The preview answers the same summary.
        $this->assertSame($summary, $this->admin('GET', '/api/admin/v1/daily-summary/preview?date=2026-11-28')->assertOk()->json('data.summary'));

        $email = app(DailySummary::class)->render($summary);
        $this->assertSame('BuyNest daily summary: Saturday 28 November: 2 orders, ৳1,460.00', $email['subject']);
        $html = $email['html'];
        $positions = array_map(fn ($text) => strpos($html, $text), ['>Yesterday<', '>Last 7 days<', '>Money in<', '>Cash with couriers<', '>Needs attention today<']);
        $this->assertNotContains(false, $positions);
        $this->assertSame($positions, array_values(collect($positions)->sort()->all()), 'sections in order');
        $this->assertStringContainsString('Steadfast still owes you', $html);
        $this->assertStringContainsString('Cash on delivery still to collect: 1 parcel, ৳640.00.', $html);
        $this->assertStringContainsString('Other currencies (not in the totals above)', $html);
        $this->assertStringContainsString('Figures for Saturday, 28 November 2026 in Asia/Dhaka.', $html);
        $this->assertStringContainsString('Change who gets it in', $email['text']);
        $this->assertStringContainsString('/admin/reports/daily-email', $email['text']);
    }

    public function test_a_day_without_orders_and_the_attention_counts(): void
    {
        $this->at('2026-11-29 09:00:00');
        $email = app(DailySummary::class)->render($this->summary());
        $this->assertSame('BuyNest daily summary: Saturday 28 November: no orders', $email['subject']);
        $this->assertStringContainsString('No orders yesterday.', $email['html']);
        $this->assertStringContainsString('No courier has collected cash for you yet.', $email['html']);
        $this->assertStringContainsString('Nothing waiting.', $email['html']);
        // Phone confirmation is off: that line doesn't apply (null), the rest are 0.
        $this->assertSame(['to_confirm' => null, 'to_ship' => 0, 'returns_requested' => 0, 'reviews_pending' => 0, 'low_stock' => 0, 'out_of_stock' => 0],
            $this->summary()['attention']);

        // Things waiting: only the non-zero lines, each a link to its admin list.
        $this->settings(['cod_require_confirmation' => true, 'low_stock_threshold' => 5]);
        $this->order(['payment_method' => 'cod', 'confirmation_status' => 'pending', 'placed_at' => '2026-11-29 08:00:00']);
        $shipped = $this->order(['status' => 'processing', 'placed_at' => '2026-11-29 08:00:00']);
        $this->shipment($shipped, 'steadfast', 'booked');
        OrderReturn::create(['order_id' => $shipped->id, 'status' => 'requested', 'reason' => 'Damaged']);
        Product::factory()->create(['stock_quantity' => 0]);
        Product::factory()->create(['stock_quantity' => 3]);
        $attention = $this->summary()['attention'];
        $this->assertSame(['to_confirm' => 1, 'to_ship' => 1, 'returns_requested' => 1, 'reviews_pending' => 0, 'low_stock' => 1, 'out_of_stock' => 1],
            $attention);
        $html = app(DailySummary::class)->render($this->summary())['html'];
        $this->assertStringContainsString('/admin/to-confirm">1 cash on delivery order to confirm by phone</a>', $html);
        $this->assertStringContainsString('/admin/orders?status=processing">1 order to ship</a>', $html);
        $this->assertStringContainsString('/admin/returns">1 return request waiting for a decision</a>', $html);
        $this->assertStringContainsString('1 product out of stock', $html);
        $this->assertStringNotContainsString('review', strip_tags(explode('Needs attention today', $html)[1]));
        $this->assertStringNotContainsString('Nothing waiting.', $html);
    }

    // ---- when it is sent ----

    public function test_the_store_time_zone_decides_yesterday_and_the_send_time(): void
    {
        $reader = $this->reader(['email' => 'reports@buynest.test']);
        $this->settings(['store_timezone' => 'Asia/Dhaka']);
        $this->enable([$reader]);
        $this->order(['placed_at' => '2026-11-27 19:00:00', 'grand_total' => '250.00']); // 01:00 on 28 Nov in Dhaka

        // 20:00 UTC on the 28th is already 02:00 on the 29th in Dhaka: too early.
        $this->at('2026-11-28 20:00:00');
        $this->artisan(self::COMMAND)->expectsOutputToContain('Not yet')->assertSuccessful();
        $this->at('2026-11-29 01:59:00'); // 07:59 in Dhaka
        $this->artisan(self::COMMAND)->assertSuccessful();
        Mail::assertNothingSent();
        $this->assertSame(0, DailySummaryRun::count());

        $this->at('2026-11-29 02:00:00'); // 08:00 in Dhaka
        $this->artisan(self::COMMAND)->expectsOutputToContain('Sent the daily summary for 2026-11-28 to 1 person.')->assertSuccessful();
        Mail::assertSent(DailySummaryMail::class, fn (DailySummaryMail $mail) => $mail->hasTo('reports@buynest.test')
            && $mail->mailSubject === 'BuyNest daily summary: Saturday 28 November: 1 order, ৳250.00');
        $run = DailySummaryRun::sole();
        $this->assertSame(['2026-11-28', 'sent', 1, 'schedule', null], [$run->report_date->toDateString(), $run->status, $run->recipients, $run->trigger, $run->error]);
    }

    public function test_once_a_day_with_a_catch_up_later_the_same_day(): void
    {
        $this->enable([$this->reader()]);
        $next = fn () => $this->admin('GET', '/api/admin/v1/daily-summary')->assertOk()->json('data.next_send');

        $this->at('2026-11-29 07:00:00');
        $this->assertSame(['report_date' => '2026-11-28', 'at' => '2026-11-29T08:00:00Z'], $next());

        // The computer was off at 08:00: at 15:02 it is back, and the email goes at the next five-minute run.
        $this->at('2026-11-29 15:02:00');
        $this->assertSame(['report_date' => '2026-11-28', 'at' => '2026-11-29T15:05:00Z'], $next());
        $this->artisan(self::COMMAND)->assertSuccessful();
        Mail::assertSentCount(1);
        $this->assertSame(['report_date' => '2026-11-29', 'at' => '2026-11-30T08:00:00Z'], $next());

        // Later runs the same day send nothing more.
        $this->at('2026-11-29 23:55:00');
        $this->artisan(self::COMMAND)->expectsOutputToContain('already sent')->assertSuccessful();
        Mail::assertSentCount(1);

        // The next day: only that day's email (never an older day), after its time.
        $this->at('2026-11-30 07:55:00');
        $this->artisan(self::COMMAND)->assertSuccessful();
        Mail::assertSentCount(1);
        $this->at('2026-11-30 08:00:00');
        $this->artisan(self::COMMAND)->assertSuccessful();
        Mail::assertSentCount(2);
        $this->assertSame(['2026-11-29', '2026-11-28'], DailySummaryRun::orderByDesc('report_date')->get()->map(fn ($run) => $run->report_date->toDateString())->all());

        $runs = $this->admin('GET', '/api/admin/v1/daily-summary')->assertOk()->json('data.recent_runs');
        $this->assertSame(['report_date' => '2026-11-29', 'status' => 'sent', 'recipients' => 1, 'trigger' => 'schedule', 'error' => null,
            'sent_at' => '2026-11-30T08:00:00Z'], $runs[0]);
        $this->assertCount(2, $runs);
    }

    public function test_a_run_that_finds_the_row_already_there_stops_quietly(): void
    {
        $this->at('2026-11-29 09:00:00');
        $this->enable([$this->reader()]);
        // Another run inserts the day's row between this run's check and its insert (the unique key catches it).
        DailySummaryRun::creating(function (DailySummaryRun $run) {
            DB::table('daily_summary_runs')->insert(['report_date' => $run->report_date->toDateString(), 'status' => 'sending', 'recipients' => 0,
                'trigger' => 'schedule', 'created_at' => now(), 'updated_at' => now()]);
        });

        $this->artisan(self::COMMAND)->expectsOutputToContain('Another run')->assertSuccessful();
        Mail::assertNothingSent();
        $this->assertSame(1, DailySummaryRun::count());
        $this->assertSame(0, AdminNotification::count());
    }

    // ---- who gets it ----

    public function test_only_active_staff_with_the_reports_permission_get_it_each_their_own_copy(): void
    {
        $this->at('2026-11-29 09:00:00');
        $owner = Admin::factory()->create(['email' => 'owner@buynest.test']);
        $reader = $this->reader(['email' => 'reader@buynest.test']);
        $off = $this->reader(['email' => 'off@buynest.test']);
        $off->forceFill(['is_active' => false])->save();
        $sales = Admin::factory()->role(['orders.view'])->create(['email' => 'sales@buynest.test']);
        $this->enable([$owner, $reader, $off, $sales]);

        $this->artisan(self::COMMAND)->expectsOutputToContain('to 2 people')->assertSuccessful();
        Mail::assertSentCount(2);
        foreach (['owner@buynest.test', 'reader@buynest.test'] as $email) {
            Mail::assertSent(DailySummaryMail::class, fn (DailySummaryMail $mail) => $mail->hasTo($email) && count($mail->to) === 1
                && $mail->cc === [] && $mail->bcc === []);
        }
        Mail::assertNotSent(DailySummaryMail::class, fn (DailySummaryMail $mail) => $mail->hasTo('off@buynest.test') || $mail->hasTo('sales@buynest.test'));
        $this->assertSame(2, DailySummaryRun::sole()->recipients);

        // GET lists only the eligible ones (by name) and the saved ones still eligible.
        $data = $this->admin('GET', '/api/admin/v1/daily-summary')->assertOk()->json('data');
        $this->assertEqualsCanonicalizing([$owner->id, $reader->id], $data['recipient_ids']);
        $this->assertNotContains('off@buynest.test', array_column($data['eligible'], 'email'));
        $this->assertNotContains('sales@buynest.test', array_column($data['eligible'], 'email'));
        $names = array_column($data['eligible'], 'name');
        $this->assertSame($names, collect($names)->sort()->values()->all());
        $this->assertSame(['id', 'name', 'email'], array_keys($data['eligible'][0]));
    }

    public function test_nobody_left_to_send_it_to_fails_with_a_notification(): void
    {
        $this->at('2026-11-29 09:00:00');
        $gone = $this->reader();
        $this->enable([$gone]);
        $gone->forceFill(['is_active' => false])->save();

        $this->artisan(self::COMMAND)->assertFailed();
        Mail::assertNothingSent();
        $run = DailySummaryRun::sole();
        $this->assertSame(['failed', 0, DailySummary::NOBODY], [$run->status, $run->recipients, $run->error]);
        $notification = AdminNotification::sole();
        $this->assertSame(['daily_summary_failed', 'critical', 'reports.view', 'daily_summary:2026-11-28', '/reports/daily-email'],
            [$notification->type, $notification->severity, $notification->permission, $notification->subject_key, $notification->link]);

        // A failed day isn't tried again on its own.
        $this->at('2026-11-29 10:00:00');
        $this->artisan(self::COMMAND)->assertSuccessful();
        $this->assertSame(1, AdminNotification::count());
        $this->assertSame('failed', DailySummaryRun::sole()->status);
    }

    public function test_a_mail_failure_is_recorded_with_its_message_only(): void
    {
        $this->at('2026-11-29 09:00:00');
        $this->enable([$this->reader()]);
        Mail::shouldReceive('to')->andThrow(new RuntimeException('Connection could not be established with host "smtp.example.test:587"'));

        $this->artisan(self::COMMAND)->expectsOutputToContain('was not sent')->assertFailed();
        $run = DailySummaryRun::sole();
        $this->assertSame('failed', $run->status);
        $this->assertSame('Connection could not be established with host "smtp.example.test:587"', $run->error);
        $this->assertStringNotContainsString('#0', $run->error);
        $this->assertStringNotContainsString('.php', $run->error);
        $this->assertSame('Connection could not be established with host "smtp.example.test:587"', AdminNotification::where('type', 'daily_summary_failed')->sole()->body);
    }

    public function test_a_chosen_date_is_sent_by_hand_and_force_sends_again(): void
    {
        $this->at('2026-11-29 09:00:00');
        $this->enable([$this->reader()]);
        $this->artisan(self::COMMAND)->assertSuccessful();
        Mail::assertSentCount(1);

        // --date alone never resends a sent day; with --force it does.
        $this->artisan(self::COMMAND, ['--date' => '2026-11-28'])->expectsOutputToContain('--force')->assertSuccessful();
        Mail::assertSentCount(1);
        $this->artisan(self::COMMAND, ['--date' => '2026-11-28', '--force' => true])->assertSuccessful();
        Mail::assertSentCount(2);
        $this->assertSame(['sent', 'manual'], [DailySummaryRun::sole()->status, DailySummaryRun::sole()->trigger]);

        // An older day, a failed day again, and bad dates.
        $this->artisan(self::COMMAND, ['--date' => '2026-11-20'])->assertSuccessful();
        Mail::assertSentCount(3);
        DailySummaryRun::whereDate('report_date', '2026-11-20')->update(['status' => 'failed', 'error' => 'Mail server down']);
        $this->artisan(self::COMMAND, ['--date' => '2026-11-20'])->assertSuccessful();
        Mail::assertSentCount(4);
        $this->assertSame('sent', DailySummaryRun::whereDate('report_date', '2026-11-20')->sole()->status);
        foreach (['2026-11-30', '2019-12-31', '28-11-2026', '2026-02-30'] as $bad) {
            $this->artisan(self::COMMAND, ['--date' => $bad])->assertExitCode(2);
        }
        Mail::assertSentCount(4);
    }

    // ---- the admin endpoints ----

    public function test_saving_the_settings_and_its_rules(): void
    {
        $this->at('2026-11-29 07:00:00');
        $reader = $this->reader();
        $noPermission = Admin::factory()->role(['orders.view'])->create();
        $put = fn (array $body) => $this->admin('PUT', '/api/admin/v1/daily-summary', $body);

        $put(['enabled' => true, 'time' => '08:00', 'recipient_ids' => []])->assertUnprocessable()
            ->assertExactJson(['message' => 'Choose at least one person to send it to.', 'errors' => ['recipient_ids' => ['Choose at least one person to send it to.']]]);
        $put(['enabled' => true])->assertUnprocessable()->assertJsonPath('errors.recipient_ids.0', 'Choose at least one person to send it to.');
        foreach (['8:00', '24:00', '07:60', 'noon', ''] as $time) {
            $put(['time' => $time])->assertUnprocessable()->assertJsonValidationErrors('time');
        }
        $put(['time' => '7:5'])->assertJsonPath('errors.time.0', 'Enter the time as HH:MM, 24-hour (such as 08:00).');
        $put(['recipient_ids' => [999999]])->assertUnprocessable()->assertJsonPath('errors.recipient_ids.0', fn ($m) => str_contains($m, 'View and download reports'));
        $put(['recipient_ids' => [$noPermission->id]])->assertUnprocessable()->assertJsonValidationErrors('recipient_ids');
        $put(['recipient_ids' => range(1, 21)])->assertUnprocessable()->assertJsonPath('errors.recipient_ids.0', 'Choose at most 20 people.');
        $put(['recipient_ids' => 'everyone'])->assertUnprocessable()->assertJsonValidationErrors('recipient_ids');
        $put(['enabled' => 'maybe'])->assertUnprocessable()->assertJsonValidationErrors('enabled');
        $this->assertSame(0, AuditLog::where('action', 'daily_summary.updated')->count());

        $data = $put(['enabled' => true, 'time' => '07:30', 'recipient_ids' => [$reader->id]])->assertOk()->json('data');
        $this->assertSame(['enabled', 'time', 'timezone', 'recipient_ids', 'eligible', 'recent_runs', 'next_send'], array_keys($data));
        $this->assertSame([true, '07:30', 'UTC', [$reader->id]], [$data['enabled'], $data['time'], $data['timezone'], $data['recipient_ids']]);
        $this->assertSame(['report_date' => '2026-11-28', 'at' => '2026-11-29T07:30:00Z'], $data['next_send']);
        $audit = AuditLog::where('action', 'daily_summary.updated')->sole();
        $this->assertEquals(['before' => ['enabled' => false, 'time' => '08:00', 'recipient_ids' => []],
            'after' => ['enabled' => true, 'time' => '07:30', 'recipient_ids' => [$reader->id]]], $audit->changes);
        $this->assertSame('settings', $audit->subject_type);

        // Partial saves, and switching off keeps who gets it.
        $put(['enabled' => false])->assertOk()->assertJsonPath('data.enabled', false)->assertJsonPath('data.recipient_ids', [$reader->id])
            ->assertJsonPath('data.next_send', null);
        $this->assertSame(2, AuditLog::where('action', 'daily_summary.updated')->count());
        $put(['enabled' => false])->assertOk();
        $this->assertSame(2, AuditLog::where('action', 'daily_summary.updated')->count(), 'nothing changed: no audit row');
    }

    public function test_permissions(): void
    {
        $this->at('2026-11-29 09:00:00');
        $viewer = $this->signInAdmin($this->reader());
        $editor = $this->signInAdmin(Admin::factory()->role(['settings.view', 'settings.edit'])->create());
        $nobody = $this->signInAdmin(Admin::factory()->role(['orders.view'])->create());

        $this->asAdmin($viewer, 'GET', '/api/admin/v1/daily-summary')->assertOk();
        $this->asAdmin($viewer, 'GET', '/api/admin/v1/daily-summary/preview')->assertOk();
        $this->asAdmin($viewer, 'POST', '/api/admin/v1/daily-summary/test')->assertOk();
        $this->asAdmin($viewer, 'PUT', '/api/admin/v1/daily-summary', ['enabled' => false])->assertForbidden();

        $this->asAdmin($editor, 'PUT', '/api/admin/v1/daily-summary', ['time' => '09:00'])->assertOk();
        $this->asAdmin($editor, 'GET', '/api/admin/v1/daily-summary')->assertForbidden();
        $this->asAdmin($editor, 'GET', '/api/admin/v1/daily-summary/preview')->assertForbidden();
        $this->asAdmin($editor, 'POST', '/api/admin/v1/daily-summary/test')->assertForbidden();

        foreach ([['GET', ''], ['PUT', ''], ['GET', '/preview'], ['POST', '/test']] as [$method, $path]) {
            $this->asAdmin($nobody, $method, "/api/admin/v1/daily-summary{$path}")->assertForbidden();
            $this->app['auth']->forgetGuards();
            $this->json($method, "/api/admin/v1/daily-summary{$path}")->assertUnauthorized();
        }
        Mail::assertSentCount(1);
    }

    public function test_the_preview_and_its_date_rules(): void
    {
        $this->at('2026-11-29 09:00:00');
        $preview = $this->admin('GET', '/api/admin/v1/daily-summary/preview')->assertOk();
        $this->assertSame(['subject', 'html', 'summary'], array_keys($preview->json('data')));
        $preview->assertJsonPath('data.summary.date', '2026-11-28')->assertJsonPath('data.subject', 'BuyNest daily summary: Saturday 28 November: no orders');
        $this->assertStringContainsString('<!doctype html>', $preview->json('data.html'));
        $this->admin('GET', '/api/admin/v1/daily-summary/preview?date=2026-11-29')->assertOk()->assertJsonPath('data.summary.date', '2026-11-29'); // today: so far
        $this->admin('GET', '/api/admin/v1/daily-summary/preview?date=2020-01-01')->assertOk();

        $this->admin('GET', '/api/admin/v1/daily-summary/preview?date=2026-11-30')->assertUnprocessable()
            ->assertJsonPath('errors.date.0', 'The date can\'t be in the future.');
        $this->admin('GET', '/api/admin/v1/daily-summary/preview?date=2019-12-31')->assertUnprocessable()
            ->assertJsonPath('errors.date.0', 'The date can\'t be before 2020.');
        $this->admin('GET', '/api/admin/v1/daily-summary/preview?date=28-11-2026')->assertUnprocessable()
            ->assertJsonPath('errors.date.0', 'Enter the date as YYYY-MM-DD.');

        // "Yesterday" and "today" follow the store time zone: 20:00 UTC is already the 30th in Dhaka.
        $this->settings(['store_timezone' => 'Asia/Dhaka']);
        $this->at('2026-11-29 20:00:00');
        $this->admin('GET', '/api/admin/v1/daily-summary/preview')->assertOk()->assertJsonPath('data.summary.date', '2026-11-29');
        $this->admin('GET', '/api/admin/v1/daily-summary/preview?date=2026-11-30')->assertOk();
    }

    public function test_a_test_email_goes_only_to_the_signed_in_admin_and_is_limited(): void
    {
        $this->at('2026-11-29 09:00:00');
        $me = Admin::factory()->create(['email' => 'me@buynest.test']);
        $this->enable([$this->reader(['email' => 'reader@buynest.test'])]);
        $headers = $this->signInAdmin($me);

        $this->asAdmin($headers, 'POST', '/api/admin/v1/daily-summary/test', ['date' => '2026-11-27'])->assertOk()
            ->assertJsonPath('data', ['sent_to' => 'me@buynest.test']);
        Mail::assertSent(DailySummaryMail::class, fn (DailySummaryMail $mail) => $mail->hasTo('me@buynest.test') && count($mail->to) === 1
            && $mail->mailSubject === '[Test] BuyNest daily summary: Friday 27 November: no orders');
        Mail::assertNotSent(DailySummaryMail::class, fn (DailySummaryMail $mail) => $mail->hasTo('reader@buynest.test'));
        $this->assertSame(0, DailySummaryRun::count(), 'a test send leaves no run row');
        $this->asAdmin($headers, 'POST', '/api/admin/v1/daily-summary/test', ['date' => '2030-01-01'])->assertUnprocessable();

        for ($i = 2; $i <= 5; $i++) {
            $this->asAdmin($headers, 'POST', '/api/admin/v1/daily-summary/test')->assertOk();
        }
        $this->asAdmin($headers, 'POST', '/api/admin/v1/daily-summary/test')->assertStatus(429)
            ->assertExactJson(['message' => 'You can send 5 test emails an hour. Try again in 60 minutes.']);
        Mail::assertSentCount(5);
        // Another admin has their own allowance.
        $this->asAdmin($this->signInAdmin($this->reader()), 'POST', '/api/admin/v1/daily-summary/test')->assertOk();
        $this->at('2026-11-29 10:01:00');
        $this->asAdmin($this->signInAdmin($me), 'POST', '/api/admin/v1/daily-summary/test')->assertOk();
    }

    public function test_names_in_the_email_are_escaped(): void
    {
        $this->at('2026-11-29 09:00:00');
        $this->settings(['store_name' => '<b>Nest</b> & Co']);
        Product::factory()->create(['name' => '<img src=x onerror=alert(1)>', 'stock_quantity' => 0]);
        $this->order(['payment_method' => 'cod', 'grand_total' => '100.00']);

        $email = app(DailySummary::class)->render($this->summary());
        $this->assertStringNotContainsString('<b>Nest</b>', $email['html']);
        $this->assertStringContainsString('&lt;b&gt;Nest&lt;/b&gt; &amp; Co', $email['html']);
        $this->assertStringNotContainsString('<img', $email['html']);
        $this->assertStringNotContainsString('onerror', $email['html']);
        $this->assertSame('<b>Nest</b> & Co daily summary: Saturday 28 November: 1 order, ৳100.00', $email['subject']); // plain text, not HTML
    }
}
