<?php

namespace App\Support;

use Illuminate\Http\Response;
use Symfony\Component\HttpFoundation\StreamedResponse;

/**
 * CSV downloads. A cell starting with = + - @ (or a tab / carriage return)
 * could run as a formula when opened in a spreadsheet ("CSV injection"), so it
 * gets a ' in front. Plain numbers such as -5.00 are left alone: they can't be
 * formulas, and a refund total must stay a number.
 */
final class Csv
{
    /** Phase 14: $bom puts a UTF-8 byte order mark first, so Excel reads Bangla (and other non-Latin) text. */
    public static function download(string $filename, array $header, iterable $rows, bool $bom = false): Response
    {
        $stream = fopen('php://temp', 'r+');
        self::write($stream, $header, $rows, $bom);
        rewind($stream);
        $body = stream_get_contents($stream);
        fclose($stream);

        return response($body, 200, self::headers($filename));
    }

    /**
     * Phase 28 (R22): the same file, sent while it is written. $rows is read
     * only then, so a lazy collection (query->lazyById()) keeps one chunk of
     * rows in memory instead of the whole table.
     */
    public static function stream(string $filename, array $header, iterable $rows, bool $bom = false): StreamedResponse
    {
        return new StreamedResponse(function () use ($header, $rows, $bom) {
            $out = fopen('php://output', 'w');
            self::write($out, $header, $rows, $bom);
            fclose($out);
        }, 200, self::headers($filename));
    }

    public static function safeCell(mixed $value): string
    {
        $value = (string) $value;
        if (preg_match('/^-?\d+(\.\d+)?$/', $value)) {
            return $value;
        }

        return preg_match('/^[=+\-@\t\r]/', $value) ? "'".$value : $value;
    }

    /** @param resource $stream */
    private static function write($stream, array $header, iterable $rows, bool $bom): void
    {
        if ($bom) {
            fwrite($stream, "\xEF\xBB\xBF");
        }
        fputcsv($stream, $header, escape: '');
        foreach ($rows as $row) {
            fputcsv($stream, array_map(self::safeCell(...), $row), escape: '');
        }
    }

    private static function headers(string $filename): array
    {
        return [
            'Content-Type' => 'text/csv; charset=UTF-8',
            'Content-Disposition' => "attachment; filename=\"{$filename}\"",
        ];
    }
}
