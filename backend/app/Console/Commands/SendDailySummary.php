<?php

namespace App\Console\Commands;

use App\Services\DailySummary;
use App\Services\Reports;
use Illuminate\Console\Command;

/**
 * Phase 25: the daily sales email (docs/backend/PHASE25_CONTRACT.md).
 *
 * Scheduled every five minutes while Reports → Daily email is on. Without
 * --date it sends yesterday's figures (store time zone) once the chosen time
 * has come, unless that day was already sent or tried. --date sends a chosen
 * day by hand (never a day already sent, unless --force is added too: for
 * the owner after fixing the mail settings).
 */
class SendDailySummary extends Command
{
    protected $signature = 'buynest:reports:daily-summary {--date= : A day (YYYY-MM-DD, store time zone) to send by hand} {--force : With --date: send it even if it was sent already}';

    protected $description = 'Email yesterday\'s sales summary to the chosen staff (once a day)';

    public function handle(DailySummary $summary, Reports $reports): int
    {
        $date = $this->option('date');
        if ($date === null || $date === '') {
            return $this->report($summary->runScheduled());
        }

        $valid = is_string($date) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $date) && checkdate((int) substr($date, 5, 2), (int) substr($date, 8, 2), (int) substr($date, 0, 4));
        if (! $valid || $date < '2020-01-01' || $date > $reports->today()->toDateString()) {
            $this->error('Give --date as YYYY-MM-DD: a day from 2020 to today (store time zone).');

            return self::INVALID;
        }

        return $this->report($summary->runManual($reports->day($date), (bool) $this->option('force')));
    }

    /** @param  array{ok: bool, message: string}  $result */
    private function report(array $result): int
    {
        $result['ok'] ? $this->info($result['message']) : $this->error($result['message']);

        return $result['ok'] ? self::SUCCESS : self::FAILURE;
    }
}
