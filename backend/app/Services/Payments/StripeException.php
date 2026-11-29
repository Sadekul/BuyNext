<?php

namespace App\Services\Payments;

use RuntimeException;

/**
 * Stripe couldn't be reached, or refused a request. The message is safe to
 * show to staff or shoppers: it never contains the secret key.
 * Phase 27: getCode() is Stripe's HTTP status when it answered (404: no such
 * session), 0 when it couldn't be reached.
 */
class StripeException extends RuntimeException {}
