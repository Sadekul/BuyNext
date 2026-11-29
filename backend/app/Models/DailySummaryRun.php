<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

/**
 * Phase 25: the daily sales email for one day (App\Services\DailySummary,
 * php artisan buynest:reports:daily-summary). One row per report_date.
 */
class DailySummaryRun extends Model
{
    public const STATUSES = ['sending', 'sent', 'failed'];

    protected $guarded = ['id'];

    protected function casts(): array
    {
        return ['report_date' => 'date:Y-m-d', 'recipients' => 'integer'];
    }

    /** { report_date, status, recipients, trigger, error, sent_at } (sent_at: when a sent email went out, else null) */
    public function toItem(): array
    {
        return [
            'report_date' => $this->report_date?->toDateString(),
            'status' => $this->status,
            'recipients' => $this->recipients,
            'trigger' => $this->trigger,
            'error' => $this->error,
            'sent_at' => $this->status === 'sent' ? $this->updated_at?->toIso8601ZuluString() : null,
        ];
    }
}
