<?php

namespace App\Rules;

use Closure;
use Illuminate\Contracts\Validation\ValidationRule;

/**
 * Phase 31 (R66): a text no longer than $max BYTES. The HTML sanitizer cuts at a byte limit, and a Bangla letter is
 * 3 bytes, so counting characters (the "max" rule) let long Bangla texts through to be cut silently. The message
 * names the size in KB (1 KB = 1,000 bytes, like the limit itself: 100,000 bytes = 100 KB).
 */
class MaxBytes implements ValidationRule
{
    public function __construct(private int $max) {}

    public function validate(string $attribute, mixed $value, Closure $fail): void
    {
        if (is_string($value) && strlen($value) > $this->max) {
            $fail(self::message(strlen($value), $this->max));
        }
    }

    public static function message(int $bytes, int $max): string
    {
        return __('This text is too long (:size KB, at most :max KB).', ['size' => (int) ceil($bytes / 1000), 'max' => (int) floor($max / 1000)]);
    }
}
