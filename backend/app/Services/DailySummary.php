<?php

namespace App\Services;

use App\Mail\DailySummaryMail;
use App\Models\Admin;
use App\Models\DailySummaryRun;
use App\Models\Order;
use App\Models\OrderReturn;
use App\Models\Product;
use App\Models\Review;
use App\Support\Currency;
use Carbon\CarbonImmutable;
use Illuminate\Database\Eloquent\Collection;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Traits\Localizable;
use Throwable;

/**
 * Phase 25: the daily sales email (docs/backend/PHASE25_CONTRACT.md).
 *
 * Every figure comes from the phase 21 reports (Reports::sales(),
 * CashReports::payments() and cod()) for the same single day, so the email
 * always equals Reports → Sales / Money in / Cash on delivery for that day.
 * The "needs attention" counts use the same queries as the admin's own
 * screens (dashboard to-do, Orders → To confirm).
 *
 * Sending once a day safely: the scheduler runs the command every five
 * minutes; nothing happens before the chosen time (store time zone), and
 * then yesterday's email is sent only if no daily_summary_runs row exists for
 * it. The row is inserted first (report_date is unique), so two runs at the
 * same moment can't both send it. A day that was missed (the computer was
 * off) is sent when the computer is back, the same day; older days never.
 */
class DailySummary
{
    use Localizable;

    /** Most people one email can go to (each gets their own copy). */
    public const MAX_RECIPIENTS = 20;

    public const NOBODY = 'Nobody to send it to (no active staff account with the reports permission is chosen).';

    public function __construct(private Reports $reports, private CashReports $cash, private Settings $settings,
        private AdminNotifications $notifications) {}

    /*
     * Settings.
     */

    public function enabled(): bool
    {
        return (bool) $this->settings->get('daily_summary_enabled', false);
    }

    /** "08:00" (a stored value that isn't HH:MM falls back to 08:00). */
    public function time(): string
    {
        $time = $this->settings->get('daily_summary_time');

        return is_string($time) && preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $time) ? $time : '08:00';
    }

    /** @return list<int> the admin ids saved (some may no longer be able to receive it) */
    public function savedRecipientIds(): array
    {
        $ids = $this->settings->get('daily_summary_admin_ids', []);

        return is_array($ids) ? array_values(array_unique(array_map('intval', $ids))) : [];
    }

    /** Active staff accounts with reports.view, by name: the only ones that can receive it. */
    public function eligible(): Collection
    {
        return Admin::with('role')->where('is_active', true)->orderBy('name')->orderBy('id')->get()
            ->filter(fn (Admin $admin) => $admin->hasPermission('reports.view'))->values();
    }

    /** The saved recipients who can still receive it (checked again at sending time). */
    public function recipients(): Collection
    {
        $ids = $this->savedRecipientIds();

        return $this->eligible()->filter(fn (Admin $admin) => in_array($admin->id, $ids, true))->values();
    }

    /** GET /api/admin/v1/daily-summary's data. */
    public function adminPayload(): array
    {
        $eligible = $this->eligible();
        $saved = $this->savedRecipientIds();

        return [
            'enabled' => $this->enabled(),
            'time' => $this->time(),
            'timezone' => $this->reports->timezone(),
            // Only the ones that can still receive it (someone who lost the permission is dropped on the next save).
            'recipient_ids' => $eligible->pluck('id')->filter(fn (int $id) => in_array($id, $saved, true))->values()->all(),
            'eligible' => $eligible->map(fn (Admin $admin) => ['id' => $admin->id, 'name' => $admin->name, 'email' => $admin->email])->all(),
            'recent_runs' => DailySummaryRun::orderByDesc('report_date')->limit(14)->get()->map->toItem()->all(),
            'next_send' => $this->nextSend(),
        ];
    }

    /**
     * { report_date, at (UTC, ISO 8601) } of the next email, or null while it is off. When today's time has
     * passed and yesterday's email hasn't been tried yet, it goes out at the scheduler's next five-minute run.
     */
    public function nextSend(?CarbonImmutable $now = null): ?array
    {
        if (! $this->enabled()) {
            return null;
        }
        $now = ($now ?? CarbonImmutable::now())->setTimezone($this->reports->timezone());
        $sendAt = $this->sendTimeOn($now);
        $yesterday = $now->startOfDay()->subDay()->toDateString();

        if (! DailySummaryRun::whereDate('report_date', $yesterday)->exists()) {
            $at = $now < $sendAt ? $sendAt : self::nextFiveMinutes($now);

            return ['report_date' => $yesterday, 'at' => $at->utc()->toIso8601ZuluString()];
        }

        return ['report_date' => $now->toDateString(), 'at' => $this->sendTimeOn($now->addDay())->utc()->toIso8601ZuluString()];
    }

    /** The send time on $day's date, in the store time zone. */
    private function sendTimeOn(CarbonImmutable $day): CarbonImmutable
    {
        [$hour, $minute] = array_map('intval', explode(':', $this->time()));

        return CarbonImmutable::create($day->year, $day->month, $day->day, $hour, $minute, 0, $this->reports->timezone());
    }

    private static function nextFiveMinutes(CarbonImmutable $now): CarbonImmutable
    {
        $utc = $now->utc()->startOfMinute();

        return $utc->addMinutes(5 - $utc->minute % 5);
    }

    /*
     * The figures.
     */

    /** The summary for $day (a day in the store time zone); see the contract for the shape. Money: "0.00" strings. */
    public function build(CarbonImmutable $day): array
    {
        $day = $this->reports->day($day->toDateString());
        $sales = $this->reports->sales($day, $day, 'day');
        $from7 = $day->subDays(6);
        $week = $this->reports->sales($from7, $day, 'day')['totals'];
        $payments = $this->cash->payments($day, $day, 'day');
        $cod = $this->cash->cod($day, $day);

        return [
            'date' => $day->toDateString(),
            'date_label' => $day->format('l, j F Y'),
            'timezone' => $this->reports->timezone(),
            'currency' => $sales['currency'],
            'store_name' => (string) $this->settings->get('store_name'),
            'sales' => array_intersect_key($sales['totals'], array_flip(['orders', 'units', 'gross', 'refunds', 'net', 'average_order'])),
            'last_7_days' => ['from' => $from7->toDateString(), 'to' => $day->toDateString(), 'orders' => $week['orders'], 'net' => $week['net']],
            'by_payment_method' => array_values(array_map(fn (array $row) => ['method' => $row['method'], 'label' => $row['label'],
                'orders' => $row['orders'], 'net' => $row['net']],
                array_filter($sales['by_payment_method'], fn (array $row) => $row['orders'] > 0 || Pricing::toCents($row['net']) > 0))),
            'money_in' => $payments['totals'],
            'couriers' => array_map(fn (array $row) => ['carrier' => $row['carrier'], 'label' => $row['label'], 'owed' => $row['owed'],
                'fees_reported' => $row['fees_reported'], 'note' => $row['note'], 'last_payout_on' => $row['last_payout_on']], $cod['balances']),
            'cod_outstanding' => $cod['outstanding'],
            'attention' => $this->attention(),
            'other_currencies' => $sales['other_currencies'],
            'links' => $this->links(),
        ];
    }

    /**
     * What waits for staff now (the same queries as the admin's screens). A count is null when the store doesn't use
     * that part (switched off) and nothing is waiting in it.
     */
    private function attention(): array
    {
        $threshold = (int) $this->settings->get('low_stock_threshold');
        $unlessUnused = fn (bool $used, int $count) => $used || $count > 0 ? $count : null;

        return [
            // Orders → To confirm (OrderConfirmationController::index).
            'to_confirm' => $unlessUnused((bool) $this->settings->get('cod_require_confirmation'),
                Order::where('payment_method', 'cod')->whereIn('confirmation_status', ['pending', 'unreachable'])
                    ->whereIn('status', ['pending_payment', 'processing'])->count()),
            // The dashboard's "Orders to ship" (OverviewController): processing, no shipment yet.
            'to_ship' => Order::where('status', 'processing')->doesntHave('shipments')->count(),
            'returns_requested' => $unlessUnused((bool) $this->settings->get('returns_enabled'), OrderReturn::where('status', 'requested')->count()),
            'reviews_pending' => $unlessUnused($this->settings->get('reviews_require_approval') || $this->settings->get('review_photos_enabled'),
                Review::where('status', 'pending')->count()),
            // The dashboard's product counts (OverviewController): low = 1 to threshold − 1, out = 0.
            'low_stock' => Product::whereBetween('stock_quantity', [1, $threshold - 1])->count(),
            'out_of_stock' => Product::where('stock_quantity', 0)->count(),
        ];
    }

    private function links(): array
    {
        $admin = config('buynest.storefront_url').'/admin';

        return [
            'reports' => "{$admin}/reports",
            'to_confirm' => "{$admin}/to-confirm",
            'to_ship' => "{$admin}/orders?status=processing",
            'returns' => "{$admin}/returns",
            'reviews' => "{$admin}/reviews?status=pending",
            'low_stock' => "{$admin}/reports",
            'settings' => "{$admin}/reports/daily-email",
        ];
    }

    /*
     * The email.
     */

    /** { subject, html (whole document), text } (always English: the admin is English only). */
    public function render(array $summary): array
    {
        return $this->withLocale('en', function () use ($summary) {
            $orders = (int) $summary['sales']['orders'];
            $day = CarbonImmutable::parse($summary['date']);
            $subject = "{$summary['store_name']} daily summary: {$day->format('l j F')}: "
                .($orders === 0 ? 'no orders' : self::plural($orders, 'order').', '.$this->money($summary['sales']['net'], $summary['currency']));

            return app(EmailTemplates::class)->wrap(trim(preg_replace('/\s+/u', ' ', $subject)), $this->body($summary),
                ['preheader' => "Figures for {$summary['date_label']}."]);
        });
    }

    private function body(array $s): string
    {
        $c = $s['currency'];
        $m = fn (?string $amount) => e($this->money($amount, $c));
        $html = '<h2>Your daily summary</h2>'
            .'<p style="color:#44403c">'.e($s['date_label']).' ('.e($s['timezone']).')</p>';

        // Yesterday.
        $html .= self::heading('Yesterday');
        if ((int) $s['sales']['orders'] === 0) {
            $html .= '<p>No orders yesterday.</p>';
        }
        $html .= self::table([
            ['Orders', e(number_format($s['sales']['orders']))],
            ['Net sales', $m($s['sales']['net'])],
            ['Average order', $m($s['sales']['average_order'])],
            ['Refunds', $m($s['sales']['refunds'])],
        ]);
        if ($s['by_payment_method']) {
            $html .= '<p style="margin:0 0 8px;font-weight:bold">By payment method</p>'
                .self::table(array_map(fn (array $row) => [e($row['label']).' ('.e(self::plural($row['orders'], 'order')).')', $m($row['net'])],
                    $s['by_payment_method']));
        }

        // Last 7 days.
        $from = CarbonImmutable::parse($s['last_7_days']['from'])->format('j M');
        $to = CarbonImmutable::parse($s['last_7_days']['to'])->format('j M');
        $html .= self::heading('Last 7 days')
            .self::table([
                ['Dates', e("{$from} to {$to}")],
                ['Orders', e(number_format($s['last_7_days']['orders']))],
                ['Net sales', $m($s['last_7_days']['net'])],
            ]);

        // Money in.
        $html .= self::heading('Money in')
            .self::table([
                ['Online payments', $m($s['money_in']['online'])],
                ['Cash on delivery collected', $m($s['money_in']['cod_cash'])],
                ['Other (gift cards, reward points, recorded by staff)', $m($s['money_in']['other'])],
                ['Refunds paid out', $m($s['money_in']['refunds'])],
            ]);

        // Cash with couriers.
        $html .= self::heading('Cash with couriers');
        if ($s['couriers']) {
            $html .= self::table(array_map(fn (array $row) => [
                e($row['label']).' still owes you'.($row['fees_reported'] ? '' : ' <span style="color:#57534e">(fees not reported)</span>')
                    .match ($row['note']) {
                        'paid_more_than_recorded' => '<br><span style="color:#57534e">It paid more than the cash recorded for it.</span>',
                        'fees_more_than_collected' => '<br><span style="color:#57534e">Its fees are more than the cash it collected: you owe it the rest.</span>',
                        default => '',
                    },
                $m($row['owed']),
            ], $s['couriers']));
        } else {
            $html .= '<p>No courier has collected cash for you yet.</p>';
        }
        $parcels = (int) $s['cod_outstanding']['orders'];
        $html .= '<p>Cash on delivery still to collect: '.e(self::plural($parcels, 'parcel')).', '.$m($s['cod_outstanding']['amount']).'.</p>';

        // Other currencies (orders placed before a currency switch: never added to the totals above).
        if ($s['other_currencies']) {
            $html .= '<p style="margin:0 0 8px;font-weight:bold">Other currencies (not in the totals above)</p>'
                .self::table(array_map(fn (array $row) => [e($row['currency']).' ('.e(self::plural($row['orders'], 'order')).')',
                    e($this->money($row['net'], $row['currency']))], $s['other_currencies']));
        }

        // Needs attention today.
        $a = $s['attention'];
        $l = $s['links'];
        $lines = array_filter([
            [$a['to_confirm'], 'cash on delivery order', 'to confirm by phone', $l['to_confirm']],
            [$a['to_ship'], 'order', 'to ship', $l['to_ship']],
            [$a['returns_requested'], 'return request', 'waiting for a decision', $l['returns']],
            [$a['reviews_pending'], 'review', 'waiting for approval', $l['reviews']],
            [$a['out_of_stock'], 'product', 'out of stock', $l['low_stock']],
            [$a['low_stock'], 'product', 'low on stock', $l['low_stock']],
        ], fn (array $line) => (int) $line[0] > 0);
        $html .= self::heading('Needs attention today');
        $html .= $lines
            ? '<ul>'.implode('', array_map(fn (array $line) => '<li><a href="'.e($line[3]).'">'.e(self::plural((int) $line[0], $line[1]).' '.$line[2]).'</a></li>',
                $lines)).'</ul>'
            : '<p>Nothing waiting.</p>';

        // Footer.
        $html .= '<p style="margin:24px 0 0;font-size:13px;color:#57534e">Figures for '.e($s['date_label']).' in '.e($s['timezone']).'. '
            .'You get this email because the store owner chose your staff account to receive the daily summary. '
            .'Change who gets it in <a href="'.e($l['settings']).'">Reports → Daily email</a>.</p>';

        return $html;
    }

    private static function heading(string $text): string
    {
        return '<h3 style="margin:24px 0 8px;font-size:17px">'.e($text).'</h3>';
    }

    /** A two-column table; the cells are already escaped HTML. */
    private static function table(array $rows): string
    {
        return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px">'
            .implode('', array_map(fn (array $row) => '<tr><td style="padding:4px 8px 4px 0;border-bottom:1px solid #e7e5e4">'.$row[0].'</td>'
                .'<td style="padding:4px 0;border-bottom:1px solid #e7e5e4;text-align:right;white-space:nowrap">'.$row[1].'</td></tr>', $rows))
            .'</table>';
    }

    private static function plural(int $count, string $word): string
    {
        return number_format($count).' '.($count === 1 ? $word : ($word === 'person' ? 'people' : $word.'s'));
    }

    private function money(?string $amount, string $currency): string
    {
        return $amount === null ? '—' : Currency::format($amount, $currency);
    }

    /*
     * Sending.
     */

    /**
     * The scheduled run (no date): yesterday's email once the time has come, unless that day was already tried.
     * Returns { ok, message }: what happened, for the command's output.
     */
    public function runScheduled(?CarbonImmutable $now = null): array
    {
        if (! $this->enabled()) {
            return ['ok' => true, 'message' => 'The daily email is off (Reports → Daily email).'];
        }
        $now = ($now ?? CarbonImmutable::now())->setTimezone($this->reports->timezone());
        if ($now < $this->sendTimeOn($now)) {
            return ['ok' => true, 'message' => "Not yet: the daily email goes out at {$this->time()} ({$this->reports->timezone()})."];
        }
        $day = $now->startOfDay()->subDay();
        if (DailySummaryRun::whereDate('report_date', $day->toDateString())->exists()) {
            return ['ok' => true, 'message' => "The email for {$day->toDateString()} was already sent (or tried)."];
        }

        try {
            $run = DailySummaryRun::create(['report_date' => $day->toDateString(), 'status' => 'sending', 'trigger' => 'schedule']);
        } catch (UniqueConstraintViolationException) {
            return ['ok' => true, 'message' => "Another run is sending the email for {$day->toDateString()}."];
        }

        return $this->deliver($run, $day);
    }

    /** A day chosen by hand (--date): sent unless it was sent already; $force sends it again anyway. */
    public function runManual(CarbonImmutable $day, bool $force): array
    {
        if (! $this->enabled()) {
            return ['ok' => true, 'message' => 'The daily email is off (Reports → Daily email).'];
        }
        $date = $day->toDateString();
        $run = DailySummaryRun::whereDate('report_date', $date)->first();
        if ($run && $run->status !== 'failed' && ! $force) {
            return ['ok' => true, 'message' => "The email for {$date} was already sent (or is being sent). Add --force to send it again."];
        }
        if ($run) {
            $run->forceFill(['status' => 'sending', 'error' => null, 'recipients' => 0, 'trigger' => 'manual'])->save();
        } else {
            try {
                $run = DailySummaryRun::create(['report_date' => $date, 'status' => 'sending', 'trigger' => 'manual']);
            } catch (UniqueConstraintViolationException) {
                return ['ok' => true, 'message' => "Another run is sending the email for {$date}."];
            }
        }

        return $this->deliver($run, $this->reports->day($date));
    }

    /** Sends $day's email to each recipient (one email each, so addresses aren't shared) and records the result. */
    private function deliver(DailySummaryRun $run, CarbonImmutable $day): array
    {
        $date = $day->toDateString();
        $sent = 0;
        try {
            $recipients = $this->recipients();
            if ($recipients->isEmpty()) {
                return $this->failed($run, self::NOBODY, 0);
            }
            $email = $this->render($this->build($day));
            foreach ($recipients as $admin) {
                Mail::to($admin->email)->send(new DailySummaryMail($email['subject'], $email['html'], $email['text']));
                $sent++;
            }
        } catch (Throwable $e) {
            report($e);

            return $this->failed($run, $e->getMessage() ?: get_class($e), $sent);
        }
        $run->forceFill(['status' => 'sent', 'recipients' => $sent, 'error' => null])->save();

        return ['ok' => true, 'message' => "Sent the daily summary for {$date} to ".self::plural($sent, 'person').'.'];
    }

    private function failed(DailySummaryRun $run, string $error, int $sent): array
    {
        $error = mb_substr(trim(preg_replace('/\s+/u', ' ', $error)), 0, 500);
        $date = $run->report_date->toDateString();
        $run->forceFill(['status' => 'failed', 'recipients' => $sent, 'error' => $error])->save();
        try {
            $this->notifications->notify('daily_summary_failed', "daily_summary:{$date}", "Daily summary email for {$date} not sent",
                $error, '/reports/daily-email');
        } catch (Throwable $notifyError) {
            report($notifyError);
        }

        return ['ok' => false, 'message' => "The daily summary for {$date} was not sent: {$error}"];
    }
}
