<?php

namespace App\Support;

use App\Services\Pricing;
use Illuminate\Support\Facades\DB;

/**
 * Phase 12: the store currency (BUYNEST_CURRENCY, a deployment setting) and
 * how money is written for people ("৳1,250.00", "$59.97").
 *
 * Prices in the database have no currency of their own: they are in the
 * store currency. Each order keeps the currency it was placed in
 * (orders.currency), so its documents stay right after a switch.
 */
final class Currency
{
    /** The store currency's code ("USD", "BDT"). */
    public static function store(): string
    {
        $code = strtoupper(trim((string) config('buynest.store.currency', 'USD')));

        return preg_match('/^[A-Z]{3}$/', $code) ? $code : 'USD';
    }

    /** { code, symbol, decimals } of $code (the store currency by default). */
    public static function info(?string $code = null): array
    {
        $code = strtoupper(trim((string) ($code ?: self::store())));
        $known = config("buynest.currencies.{$code}");

        return [
            'code' => $code,
            'symbol' => is_array($known) ? (string) $known['symbol'] : $code.' ',
            'decimals' => is_array($known) ? (int) ($known['decimals'] ?? 2) : 2,
        ];
    }

    /** The symbol as written before an amount ("৳", "$", or "XYZ " for an unknown code). */
    public static function symbol(?string $code = null): string
    {
        return self::info($code)['symbol'];
    }

    /** The public shape: { code, symbol, decimals } with the symbol trimmed. */
    public static function api(?string $code = null): array
    {
        $info = self::info($code);

        return ['code' => $info['code'], 'symbol' => trim($info['symbol']), 'decimals' => $info['decimals']];
    }

    /**
     * An API money string (or number) as a person reads it: "1250" → "৳1,250.00",
     * "-5" → "-৳5.00", null / not a number → "". $code: the order's currency
     * (the store currency by default).
     *
     * Phase 13: $locale "bn" writes Bangla digits when the store setting
     * bangla_digits is on ("৳১,২৫০.০০"; same symbol place and grouping as
     * English). null = English digits, so staff notes and audit text stay as
     * they were; emails and PDFs pass their language.
     */
    public static function format(string|int|float|null $amount, ?string $code = null, ?string $locale = null): string
    {
        if ($amount === null || $amount === '' || ! is_numeric($amount)) {
            return '';
        }

        return self::formatCents(Pricing::toCents((string) $amount), $code, $locale);
    }

    /** Cents as a person reads them (see format()). */
    public static function formatCents(int $cents, ?string $code = null, ?string $locale = null): string
    {
        $info = self::info($code);
        $text = ($cents < 0 ? '-' : '').$info['symbol'].number_format(abs($cents) / 100, $info['decimals']);

        return $locale === null ? $text : Locale::digits($text, $locale);
    }

    /**
     * Phase 29 (R42, R44): the rate the currency switch recorded between
     * $from and $to (currency_conversions, the latest one): [rate as stored,
     * inverse?, how the rate is written in notes ("110", or "1/110" when only
     * the other way round was recorded)], or null when the switch recorded
     * none. ["1", false, "1"] for the same currency.
     *
     * @return array{0: string, 1: bool, 2: string}|null
     */
    public static function switchRate(string $from, string $to): ?array
    {
        $from = strtoupper($from);
        $to = strtoupper($to);
        if ($from === $to) {
            return ['1', false, '1'];
        }
        $rate = DB::table('currency_conversions')->where('from_currency', $from)->where('to_currency', $to)->latest('id')->value('rate');
        if ($rate !== null && (float) $rate > 0) {
            return [(string) $rate, false, self::rateText((string) $rate)];
        }
        $inverse = DB::table('currency_conversions')->where('from_currency', $to)->where('to_currency', $from)->latest('id')->value('rate');
        if ($inverse !== null && (float) $inverse > 0) {
            return [(string) $inverse, true, '1/'.self::rateText((string) $inverse)];
        }

        return null;
    }

    /**
     * Phase 29 (R42, R44): $cents of $from in $to at the rate the currency
     * switch recorded, rounded to the cent (halves up); the same amount for
     * the same currency; null when the switch recorded no rate between them.
     */
    public static function convertAtSwitchRate(int $cents, string $from, string $to): ?int
    {
        $rate = self::switchRate($from, $to);
        if ($rate === null) {
            return null;
        }
        [$value, $inverse] = $rate;
        if (strtoupper($from) === strtoupper($to)) {
            return $cents;
        }

        return (int) round($inverse ? $cents / (float) $value : $cents * (float) $value, 0, PHP_ROUND_HALF_UP);
    }

    /** "110.00000000" → "110", "0.00909091" stays. */
    public static function rateText(string $rate): string
    {
        return str_contains($rate, '.') ? rtrim(rtrim($rate, '0'), '.') : $rate;
    }

    /** Does PayPal accept $code (the store currency by default)? */
    public static function paypalAccepts(?string $code = null): bool
    {
        return in_array(strtoupper((string) ($code ?: self::store())), (array) config('buynest.paypal.currencies', []), true);
    }

    /** Does the SSLCommerz integration charge in $code (BDT only in phase 12)? */
    public static function sslcommerzAccepts(?string $code = null): bool
    {
        return in_array(strtoupper((string) ($code ?: self::store())), (array) config('buynest.sslcommerz.currencies', ['BDT']), true);
    }

    /** Payment methods that can't be used in the store currency (PayPal in taka, SSLCommerz outside taka). */
    public static function unavailableMethods(): array
    {
        return array_values(array_filter([
            self::paypalAccepts() ? null : 'paypal',
            self::sslcommerzAccepts() ? null : 'sslcommerz',
        ]));
    }
}
