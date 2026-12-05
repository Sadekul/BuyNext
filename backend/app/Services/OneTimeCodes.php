<?php

namespace App\Services;

use App\Mail\OneTimeCodeMail;
use App\Models\Customer;
use App\Models\OneTimeCode;
use App\Support\Locale;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;

/**
 * Emailed 6-digit codes: sign-up verification, password reset, and (phase 9)
 * the new address of an email change.
 *
 * - Only an HMAC of the code is stored (keyed with APP_KEY), never the code.
 * - A new code replaces any earlier unused one for the same email and purpose.
 * - Each code expires (10 minutes), allows 5 wrong guesses, and works once.
 * - Sending is limited to one code per minute per email and purpose.
 * - Phase 30 (R69): 20 wrong codes per email and purpose within 24 hours stop new codes and refuse every code for 6 hours.
 */
class OneTimeCodes
{
    /**
     * Emails a new code unless one was sent less than a minute ago.
     * Returns the seconds until another code may be sent.
     * $setPassword (phase 6): a reset code worded as "Set your password", for
     * accounts staff created and password resets staff send.
     */
    public const MAX_WRONG_PER_DAY = 20;

    public const WRONG_WINDOW_HOURS = 24;

    public const LOCK_HOURS = 6;

    public function send(string $email, string $purpose, string $firstName, bool $setPassword = false): int
    {
        $email = self::normalize($email);
        if ($this->isLocked($email, $purpose)) {
            // Nothing is sent; the answer looks like any other "a code was just sent".
            return config('buynest.codes.resend_cooldown_seconds');
        }
        $wait = $this->secondsUntilResend($email, $purpose);
        if ($wait > 0) {
            return $wait;
        }

        $code = str_pad((string) random_int(0, 10 ** config('buynest.codes.length') - 1), config('buynest.codes.length'), '0', STR_PAD_LEFT);

        DB::transaction(function () use ($email, $purpose, $code) {
            OneTimeCode::where('email', $email)->where('purpose', $purpose)->delete();
            OneTimeCode::create([
                'email' => $email,
                'purpose' => $purpose,
                'code_hash' => $this->hash($email, $purpose, $code),
                'expires_at' => now()->addMinutes(config('buynest.codes.ttl_minutes')),
            ]);
        });

        // Phase 13: codes the shopper asks for come in the language they are using (the request's); a code staff send
        // (set_password, from the admin, which is English) uses the customer's saved language, else the store default.
        $locale = $setPassword
            ? (Locale::forCustomer(Customer::where('email', $email)->first()) ?? Locale::storeDefault())
            : null;
        Mail::to($email)->send(new OneTimeCodeMail($code, $purpose, $firstName, $setPassword, $email, $locale));

        return config('buynest.codes.resend_cooldown_seconds');
    }

    /**
     * Checks a code. On success the code is used up and 'ok' is returned;
     * otherwise 'invalid' (wrong, expired, or unknown) or 'locked' (too many wrong guesses).
     */
    public function verify(string $email, string $purpose, string $code): string
    {
        $email = self::normalize($email);
        if ($this->isLocked($email, $purpose)) {
            return 'invalid'; // the same answer as an unknown or expired code
        }

        return DB::transaction(function () use ($email, $purpose, $code) {
            // lockForUpdate: two guesses at the same moment can't both slip under the attempt limit.
            $record = OneTimeCode::where('email', $email)->where('purpose', $purpose)
                ->whereNull('consumed_at')->latest('id')->lockForUpdate()->first();

            if (! $record || $record->expires_at->isPast()) {
                return 'invalid';
            }
            if ($record->attempts >= config('buynest.codes.max_attempts')) {
                return 'locked';
            }
            if (! hash_equals($record->code_hash, $this->hash($email, $purpose, $code))) {
                $record->increment('attempts');
                $this->countWrong($email, $purpose);

                return $record->attempts >= config('buynest.codes.max_attempts') ? 'locked' : 'invalid';
            }

            $record->update(['consumed_at' => now()]);

            return 'ok';
        });
    }

    private function wrongKey(string $email, string $purpose): string
    {
        return 'codes:wrong:'.hash('sha256', "{$purpose}|{$email}");
    }

    private function lockKey(string $email, string $purpose): string
    {
        return 'codes:lock:'.hash('sha256', "{$purpose}|{$email}");
    }

    /** True while this email and purpose are locked after too many wrong codes. */
    public function isLocked(string $email, string $purpose): bool
    {
        $until = Cache::get($this->lockKey(self::normalize($email), $purpose));

        return is_int($until) && $until > now()->getTimestamp();
    }

    /** Counts a wrong code (24 hour window); the 20th starts the lock. Runs inside verify()'s transaction, so it only touches the cache. */
    private function countWrong(string $email, string $purpose): void
    {
        $key = $this->wrongKey($email, $purpose);
        $now = now()->getTimestamp();
        $window = self::WRONG_WINDOW_HOURS * 3600;
        $times = array_values(array_filter((array) Cache::get($key, []), fn ($t) => is_int($t) && $t > $now - $window));
        $times[] = $now;
        Cache::put($key, $times, $window);

        if (count($times) >= self::MAX_WRONG_PER_DAY) {
            Cache::put($this->lockKey($email, $purpose), $now + self::LOCK_HOURS * 3600, self::LOCK_HOURS * 3600);
            Cache::forget($key);
        }
    }

    public function secondsUntilResend(string $email, string $purpose): int
    {
        $last = OneTimeCode::where('email', self::normalize($email))->where('purpose', $purpose)->latest('id')->value('created_at');
        if (! $last) {
            return 0;
        }
        $elapsed = now()->getTimestamp() - $last->getTimestamp();

        return max(0, config('buynest.codes.resend_cooldown_seconds') - $elapsed);
    }

    public static function normalize(string $email): string
    {
        return mb_strtolower(trim($email));
    }

    private function hash(string $email, string $purpose, string $code): string
    {
        return hash_hmac('sha256', "{$purpose}|{$email}|{$code}", config('app.key'));
    }
}
