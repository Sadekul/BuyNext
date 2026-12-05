<?php

namespace Tests\Feature;

use App\Models\Admin;
use App\Models\AdminNotification;
use App\Models\AuditLog;
use App\Models\Customer;
use App\Models\OneTimeCode;
use App\Services\TwoFactor;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Mail;
use Tests\Feature\Concerns\PlacesOrders;
use Tests\Feature\Concerns\ReadsCodes;
use Tests\TestCase;

/** Phase 30 (backend): R62 sign-up takeover, R63 two-step guessing, R69 one-time code guessing, R57 test pins, /dev/sms switch (R53). */
class Phase30SecurityTest extends TestCase
{
    use PlacesOrders, ReadsCodes, RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        Mail::fake();
        // The sign-in limiters are not what these tests are about.
        config(['buynest.auth_per_minute' => 100000, 'buynest.auth_per_email_per_minute' => 100000]);
    }

    private function verify(string $code, array $extra = [], string $email = 'nadia@example.com')
    {
        return $this->postJson('/api/v1/auth/verify-email', ['email' => $email, 'code' => $code, ...$extra]);
    }

    private function wrongCode(string $right): string
    {
        return str_pad((string) (((int) $right + 1) % 1000000), 6, '0', STR_PAD_LEFT);
    }

    /*
     * R62
     */

    public function test_a_second_sign_up_cannot_take_over_the_first_ones_code_or_password(): void
    {
        $this->signUp(['password' => 'VictimPass1', 'password_confirmation' => 'VictimPass1'])->assertCreated();
        $victimCode = $this->lastCodeFor('nadia@example.com');
        $this->travel(61)->seconds();

        // The attacker signs up again with their own password.
        $this->signUp(['password' => 'AttackerPass2', 'password_confirmation' => 'AttackerPass2'])->assertCreated();
        $this->assertNotNull(Customer::sole()->signup_replaced_at);
        $this->assertSame(1, OneTimeCode::where('email', 'nadia@example.com')->count(), 'every older live code is gone');

        // The victim's old code no longer works at all.
        $this->verify($victimCode, ['password' => 'VictimPass1'])->assertUnprocessable();
        $this->assertNull(Customer::sole()->email_verified_at);

        // The new code goes to the inbox owner. With the victim's password it is refused as "changed" and the account stays unconfirmed.
        $newCode = $this->lastCodeFor('nadia@example.com');
        $this->verify($newCode, ['password' => 'VictimPass1'])
            ->assertUnprocessable()
            ->assertJsonValidationErrors(['password' => 'This sign-up was changed after you started. Sign up again.']);
        $this->assertNull(Customer::sole()->email_verified_at);

        // A replaced sign-up needs the password in the request.
        $this->verify($newCode)->assertUnprocessable()
            ->assertJsonValidationErrors(['password' => 'Enter the password you chose when signing up.']);
        $this->assertNull(Customer::sole()->email_verified_at, 'a refused password does not use up the code');

        // With the password that was written last, the inbox owner confirms.
        $this->verify($newCode, ['password' => 'AttackerPass2'])->assertOk()->assertJsonPath('data.customer.email_verified', true);
        $this->assertNull(Customer::sole()->signup_replaced_at, 'confirming clears the mark');
    }

    public function test_the_victim_signing_up_after_the_attacker_confirms_with_their_own_password(): void
    {
        $this->signUp(['password' => 'AttackerPass2', 'password_confirmation' => 'AttackerPass2'])->assertCreated();
        $this->travel(61)->seconds();
        $this->signUp(['password' => 'VictimPass1', 'password_confirmation' => 'VictimPass1'])->assertCreated();

        $code = $this->lastCodeFor('nadia@example.com');
        $this->verify($code, ['password' => 'VictimPass1'])->assertOk();
        $this->postJson('/api/v1/auth/login', ['email' => 'nadia@example.com', 'password' => 'VictimPass1'])->assertOk();
        $this->postJson('/api/v1/auth/login', ['email' => 'nadia@example.com', 'password' => 'AttackerPass2'])->assertUnprocessable();
    }

    public function test_signing_up_again_within_the_resend_wait_is_refused_and_changes_nothing(): void
    {
        $this->signUp(['first_name' => 'Nadia'])->assertCreated();
        $code = $this->lastCodeFor('nadia@example.com');

        $response = $this->signUp(['first_name' => 'Mallory', 'password' => 'AttackerPass2', 'password_confirmation' => 'AttackerPass2'])
            ->assertUnprocessable()->assertJsonValidationErrors('email');
        $this->assertStringContainsString('Wait', $response->json('errors.email.0'));

        $this->assertSame('Nadia', Customer::sole()->first_name);
        $this->assertNull(Customer::sole()->signup_replaced_at);
        $this->verify($code)->assertOk(); // the first sign-up still confirms, with or without a password
    }

    public function test_a_fresh_sign_up_confirms_without_a_password_and_a_wrong_password_is_refused(): void
    {
        $this->signUp()->assertCreated();
        $code = $this->lastCodeFor('nadia@example.com');
        $this->verify($code, ['password' => 'NotMyPassword9'])->assertUnprocessable()->assertJsonValidationErrors('password');
        $this->verify($code)->assertOk();
    }

    /*
     * R63
     */

    private function twoFactorAdmin(): array
    {
        $admin = Admin::factory()->create(['email' => 'owner@example.com']);
        $this->travelTo(now()->startOfMinute());
        $headers = $this->signInAdmin($admin);
        $this->asAdmin($headers, 'POST', '/api/admin/v1/me/two-factor')->assertOk();
        $recovery = $this->asAdmin($headers, 'POST', '/api/admin/v1/me/two-factor/confirm', ['code' => $this->totp($admin)])->assertOk()->json('data.recovery_codes');
        $this->travel(30)->seconds();

        return [$admin, $recovery];
    }

    private function totp(Admin $admin): string
    {
        return TwoFactor::codeAt(TwoFactor::base32Decode($admin->fresh()->two_factor_secret), TwoFactor::stepAt(now()->getTimestamp()));
    }

    private function challenge(Admin $admin): string
    {
        $this->app['auth']->forgetGuards();

        return $this->postJson('/api/admin/v1/auth/login', ['email' => $admin->email, 'password' => 'AdminPass123'])->assertOk()->json('data.challenge');
    }

    private function step(string $challenge, array $body)
    {
        $this->app['auth']->forgetGuards();

        return $this->postJson('/api/admin/v1/auth/two-factor', ['challenge' => $challenge, ...$body]);
    }

    public function test_ten_wrong_two_step_codes_across_challenges_lock_the_account_for_an_hour(): void
    {
        [$admin, $recovery] = $this->twoFactorAdmin();

        for ($i = 1; $i <= 10; $i++) {
            $this->step($this->challenge($admin), ['code' => '000000'])->assertUnprocessable();
        }
        $this->assertSame(1, AdminNotification::where('title', 'Many wrong sign-in codes for '.$admin->name)->count());
        $this->assertSame(1, AuditLog::where('action', 'admin.two_factor_locked')->count());

        // Locked: a right code and a recovery code are both refused.
        $response = $this->step($this->challenge($admin), ['code' => $this->totp($admin)])->assertUnprocessable();
        $this->assertStringContainsString('Too many wrong codes. Try again in', $response->json('errors.code.0'));
        $this->step($this->challenge($admin), ['recovery_code' => $recovery[0]])->assertUnprocessable()->assertJsonValidationErrors('recovery_code');
        $this->assertSame(1, AdminNotification::where('title', 'like', 'Many wrong sign-in codes%')->count(), 'one notification per lock');
        $this->assertSame(1, AuditLog::where('action', 'admin.two_factor_locked')->count());

        $this->travel(61)->minutes();
        $this->step($this->challenge($admin), ['code' => $this->totp($admin)])->assertOk()->assertJsonStructure(['data' => ['tokens']]);
    }

    public function test_nine_wrong_two_step_codes_do_not_lock(): void
    {
        [$admin] = $this->twoFactorAdmin();
        for ($i = 1; $i <= 9; $i++) {
            $this->step($this->challenge($admin), ['code' => '000000'])->assertUnprocessable();
        }
        $this->step($this->challenge($admin), ['code' => $this->totp($admin)])->assertOk();
        $this->assertSame(0, AdminNotification::count());
    }

    /*
     * R69
     */

    public function test_twenty_wrong_reset_codes_stop_new_codes_and_refuse_right_ones_for_six_hours(): void
    {
        Customer::factory()->create(['email' => 'ava@example.com']);
        $reset = fn (string $code) => $this->postJson('/api/v1/auth/reset-password', [
            'email' => 'ava@example.com', 'code' => $code, 'password' => 'BrandNew99', 'password_confirmation' => 'BrandNew99',
        ]);

        // 20 wrong guesses spread over several codes (5 per code).
        for ($round = 0; $round < 4; $round++) {
            $this->postJson('/api/v1/auth/forgot-password', ['email' => 'ava@example.com'])->assertOk();
            $right = $this->lastCodeFor('ava@example.com', OneTimeCode::RESET_PASSWORD);
            for ($i = 0; $i < 5; $i++) {
                $reset($this->wrongCode($right))->assertUnprocessable();
            }
            $this->travel(61)->seconds();
        }

        // A new code is not sent (the answer is the usual one), and the right code is refused.
        Mail::fake();
        $this->postJson('/api/v1/auth/forgot-password', ['email' => 'ava@example.com'])->assertOk();
        $this->postJson('/api/v1/auth/resend-code', ['email' => 'ava@example.com', 'purpose' => 'reset_password'])->assertOk();
        Mail::assertNothingSent();
        $reset($right)->assertUnprocessable();

        $this->travel(6)->hours();
        $this->travel(1)->minutes();
        $this->postJson('/api/v1/auth/forgot-password', ['email' => 'ava@example.com'])->assertOk();
        $fresh = $this->lastCodeFor('ava@example.com', OneTimeCode::RESET_PASSWORD);
        $reset($fresh)->assertOk();
    }

    public function test_wrong_codes_for_one_email_do_not_lock_another_email(): void
    {
        Customer::factory()->create(['email' => 'ava@example.com']);
        Customer::factory()->create(['email' => 'ben@example.com']);
        for ($round = 0; $round < 4; $round++) {
            $this->postJson('/api/v1/auth/forgot-password', ['email' => 'ava@example.com'])->assertOk();
            $right = $this->lastCodeFor('ava@example.com', OneTimeCode::RESET_PASSWORD);
            for ($i = 0; $i < 5; $i++) {
                $this->postJson('/api/v1/auth/reset-password', ['email' => 'ava@example.com', 'code' => $this->wrongCode($right), 'password' => 'BrandNew99', 'password_confirmation' => 'BrandNew99']);
            }
            $this->travel(61)->seconds();
        }
        $this->postJson('/api/v1/auth/forgot-password', ['email' => 'ben@example.com'])->assertOk();
        $code = $this->lastCodeFor('ben@example.com', OneTimeCode::RESET_PASSWORD);
        $this->postJson('/api/v1/auth/reset-password', ['email' => 'ben@example.com', 'code' => $code, 'password' => 'BrandNew99', 'password_confirmation' => 'BrandNew99'])->assertOk();
    }

    /*
     * R57
     */

    public function test_the_test_run_is_pinned_away_from_the_local_env_file(): void
    {
        $this->assertSame('testing', app()->environment());
        $this->assertSame('USD', config('buynest.store.currency'));
        $this->assertSame('buynest_test', config('database.connections.mysql.database'));
        $this->assertSame('buynest_test', DB::connection()->getDatabaseName());
        foreach (['SSLCOMMERZ_STORE_ID', 'SSLCOMMERZ_STORE_PASSWORD', 'PAYPAL_CLIENT_ID', 'PAYPAL_CLIENT_SECRET', 'PAYPAL_WEBHOOK_ID', 'STRIPE_SECRET_KEY',
            'STEADFAST_API_KEY', 'STEADFAST_SECRET_KEY', 'PATHAO_CLIENT_ID', 'PATHAO_CLIENT_SECRET', 'SMS_SSL_WIRELESS_API_TOKEN', 'SMS_SSL_WIRELESS_SID',
            'SMS_BULKSMSBD_API_KEY', 'SMS_BULKSMSBD_SENDER_ID'] as $key) {
            $this->assertSame('', (string) env($key), "{$key} must be empty in tests");
        }
        $this->assertNull(config('buynest.sslcommerz.store_id'));
        $this->assertNull(config('buynest.paypal.client_id'));
        $this->assertNull(config('buynest.sms.ssl_wireless.api_token'));
        $this->assertSame('log', config('buynest.sms.driver'));
    }

    public function test_a_request_nobody_faked_fails_instead_of_leaving_the_computer(): void
    {
        $this->expectException(\RuntimeException::class);
        Http::get('https://example.com/should-never-be-called');
    }

    /*
     * R53: /dev/sms is behind the same switch as /dev/mailbox.
     */

    public function test_the_dev_sms_inbox_works_while_the_dev_mailbox_switch_is_on(): void
    {
        $this->assertTrue((bool) config('buynest.dev_mailbox'), 'phpunit.xml pins DEV_MAILBOX=true');
        $this->get('/dev/sms')->assertOk();
        $this->getJson('/dev/sms/latest?to=01712345678')->assertNotFound(); // no text to that number (a JSON 404 from the controller)
    }

    public function test_the_dev_sms_inbox_does_not_exist_when_the_dev_mailbox_switch_is_off(): void
    {
        $_ENV['DEV_MAILBOX'] = 'false';
        putenv('DEV_MAILBOX=false');
        try {
            $this->refreshApplication(); // routes are registered at boot, so boot again with the switch off
            $this->assertFalse((bool) config('buynest.dev_mailbox'));
            $this->get('/dev/sms')->assertNotFound();
            $this->getJson('/dev/sms/latest?to=01712345678')->assertNotFound();
            $this->assertNull(app('router')->getRoutes()->getByName('dev.sms'));
        } finally {
            $_ENV['DEV_MAILBOX'] = 'true';
            putenv('DEV_MAILBOX=true');
        }
    }
}
