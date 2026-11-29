<?php

namespace App\Http\Controllers\Api\Admin;

use App\Http\Controllers\Controller;
use App\Mail\DailySummaryMail;
use App\Services\Audit;
use App\Services\DailySummary;
use App\Services\Reports;
use App\Services\Settings;
use Carbon\CarbonImmutable;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Validation\ValidationException;

/**
 * Phase 25: Reports → Daily email (docs/backend/PHASE25_CONTRACT.md §1 → Admin API).
 * Seeing it, the preview and a test to yourself: reports.view; changing it: settings.edit.
 */
class DailySummaryController extends Controller
{
    /** Test emails per admin per hour. */
    private const TESTS_PER_HOUR = 5;

    public function __construct(private DailySummary $summary, private Reports $reports) {}

    /** GET /api/admin/v1/daily-summary → { data: { enabled, time, timezone, recipient_ids, eligible, recent_runs, next_send } } */
    public function show(): JsonResponse
    {
        return response()->json(['data' => $this->summary->adminPayload()]);
    }

    /** PUT /api/admin/v1/daily-summary { enabled?, time?, recipient_ids? } (partial) → same as GET */
    public function update(Request $request, Settings $settings, Audit $audit): JsonResponse
    {
        $data = $request->validate([
            'enabled' => ['sometimes', 'required', 'boolean'],
            'time' => ['sometimes', 'required', 'string', 'regex:/^([01]\d|2[0-3]):[0-5]\d$/'],
            'recipient_ids' => ['sometimes', 'present', 'array', 'max:'.DailySummary::MAX_RECIPIENTS],
            'recipient_ids.*' => ['integer', 'distinct'],
        ], [
            'enabled.required' => 'Say whether the daily email is on.',
            'enabled.boolean' => 'Say whether the daily email is on.',
            'time.required' => 'Enter the time to send it, such as 08:00.',
            'time.string' => 'Enter the time as HH:MM, 24-hour (such as 08:00).',
            'time.regex' => 'Enter the time as HH:MM, 24-hour (such as 08:00).',
            'recipient_ids.present' => 'Choose who gets it.',
            'recipient_ids.array' => 'Choose who gets it from the list.',
            'recipient_ids.max' => 'Choose at most '.DailySummary::MAX_RECIPIENTS.' people.',
            'recipient_ids.*.integer' => 'Choose who gets it from the list.',
            'recipient_ids.*.distinct' => 'Each person can be chosen only once.',
        ]);

        $values = [];
        if (array_key_exists('enabled', $data)) {
            $values['daily_summary_enabled'] = filter_var($data['enabled'], FILTER_VALIDATE_BOOLEAN);
        }
        if (array_key_exists('time', $data)) {
            $values['daily_summary_time'] = $data['time'];
        }
        if (array_key_exists('recipient_ids', $data)) {
            $ids = array_values(array_map('intval', $data['recipient_ids']));
            $eligible = $this->summary->eligible()->pluck('id')->all();
            if (array_diff($ids, $eligible)) {
                throw ValidationException::withMessages(['recipient_ids' => 'Only active staff accounts with the "View and download reports" '
                    .'permission can get it. Reload the page and choose again.']);
            }
            $values['daily_summary_admin_ids'] = $ids;
        }
        $enabled = $values['daily_summary_enabled'] ?? $this->summary->enabled();
        $recipients = $values['daily_summary_admin_ids'] ?? $this->summary->recipients()->pluck('id')->all();
        if ($enabled && $recipients === []) {
            throw ValidationException::withMessages(['recipient_ids' => 'Choose at least one person to send it to.']);
        }

        DB::transaction(function () use ($values, $settings, $audit) {
            $before = $this->auditFields();
            $settings->put($values);
            if ($diff = Audit::diff($before, $this->auditFields())) {
                $audit->record('daily_summary.updated', 'Daily email changed: '.implode(', ', array_keys($diff['after'])).'.', 'settings', null, $diff);
            }
        });

        return response()->json(['data' => $this->summary->adminPayload()]);
    }

    /** GET /api/admin/v1/daily-summary/preview?date=YYYY-MM-DD (default yesterday) → { data: { subject, html, summary } } */
    public function preview(Request $request): JsonResponse
    {
        $summary = $this->summary->build($this->day($request));
        $email = $this->summary->render($summary);

        return response()->json(['data' => ['subject' => $email['subject'], 'html' => $email['html'], 'summary' => $summary]]);
    }

    /** POST /api/admin/v1/daily-summary/test { date? } → { data: { sent_to } }: the preview to the signed-in admin only; 5 an hour. */
    public function test(Request $request): JsonResponse
    {
        $day = $this->day($request);
        $admin = $request->user();
        $key = 'daily-summary-test:'.$admin->id;
        if (RateLimiter::tooManyAttempts($key, self::TESTS_PER_HOUR)) {
            $minutes = max(1, (int) ceil(RateLimiter::availableIn($key) / 60));

            return response()->json(['message' => 'You can send '.self::TESTS_PER_HOUR.' test emails an hour. Try again in '
                .$minutes.' '.($minutes === 1 ? 'minute' : 'minutes').'.'], 429);
        }
        RateLimiter::hit($key, 3600);

        $email = $this->summary->render($this->summary->build($day));
        Mail::to($admin->email)->send(new DailySummaryMail('[Test] '.$email['subject'], $email['html'], $email['text']));

        return response()->json(['message' => "Test email sent to {$admin->email}.", 'data' => ['sent_to' => $admin->email]]);
    }

    /** The day asked for (?date / date, YYYY-MM-DD, from 2020 to today in the store time zone), or yesterday. */
    private function day(Request $request): CarbonImmutable
    {
        $today = $this->reports->today()->toDateString();
        $data = $request->validate([
            'date' => ['sometimes', 'nullable', 'date_format:Y-m-d', 'after_or_equal:2020-01-01', 'before_or_equal:'.$today],
        ], [
            'date.date_format' => 'Enter the date as YYYY-MM-DD.',
            'date.after_or_equal' => 'The date can\'t be before 2020.',
            'date.before_or_equal' => 'The date can\'t be in the future.',
        ]);

        return filled($data['date'] ?? null) ? $this->reports->day($data['date']) : $this->reports->today()->subDay();
    }

    /** What the audit log compares. */
    private function auditFields(): array
    {
        return [
            'enabled' => $this->summary->enabled(),
            'time' => $this->summary->time(),
            'recipient_ids' => $this->summary->savedRecipientIds(),
        ];
    }
}
