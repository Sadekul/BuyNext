<?php

namespace App\Console\Commands;

use App\Services\Payments\StripePayments;
use Illuminate\Console\Command;

/**
 * Phase 27 (R7): cancels unpaid card orders whose Stripe payment window has
 * passed (scheduled every 5 minutes). Stripe's "session expired" webhook
 * usually comes first; this catches orders whose payment page could never
 * be opened, and missed webhooks. Stripe is asked first when the order has
 * a payment page, so a payment completed meanwhile is recorded instead.
 */
class ExpireStripePayments extends Command
{
    protected $signature = 'buynest:payments:expire-stripe';

    protected $description = 'Cancel unpaid Stripe card orders whose payment window has passed (after checking with Stripe)';

    public function handle(StripePayments $payments): int
    {
        $counts = $payments->expireStale();
        $this->info($counts === [] ? 'No expired Stripe payments.'
            : 'Expired Stripe payments: '.collect($counts)->map(fn ($n, $outcome) => "{$outcome} {$n}")->implode(', ').'.');

        return self::SUCCESS;
    }
}
