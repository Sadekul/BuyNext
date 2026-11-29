<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;

/**
 * Phase 26 (review R20): the SMS log kept the one-tap confirmation link in
 * full ({store}/c/{token}), so staff who may only view orders, and every
 * backup, had working confirm/cancel links. New texts are stored masked
 * (App\Services\Sms\Sms::maskConfirmLinks); this masks the rows written
 * before: only the "/c/<token>" part, keeping the token's last 4 characters
 * ("/c/••••••abcd"). Nothing else in a text changes, and running it twice
 * changes nothing more. There is no way back (the tokens aren't kept).
 */
return new class extends Migration
{
    public function up(): void
    {
        $masked = 0;
        DB::table('sms_messages')->where('body', 'like', '%/c/%')->orderBy('id')->select(['id', 'body'])
            ->chunkById(500, function ($rows) use (&$masked) {
                foreach ($rows as $row) {
                    $body = self::mask((string) $row->body);
                    if ($body !== $row->body) {
                        $masked += DB::table('sms_messages')->where('id', $row->id)->update(['body' => $body]);
                    }
                }
            });

        if (app()->runningInConsole() && ! app()->runningUnitTests()) {
            echo "  SMS texts with a confirmation link masked: {$masked}\n";
        }
    }

    public function down(): void
    {
        // The links can't be put back: only their hashes were ever kept on the orders.
    }

    /** "…/c/AbC…wxyz" → "…/c/••••••wxyz" (a token: 20+ letters and digits after "/c/"). */
    public static function mask(string $body): string
    {
        return (string) preg_replace_callback('#/c/([A-Za-z0-9]{20,})#', fn (array $m) => '/c/••••••'.substr($m[1], -4), $body);
    }
};
