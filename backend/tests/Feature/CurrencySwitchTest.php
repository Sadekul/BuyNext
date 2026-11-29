<?php

namespace Tests\Feature;

use App\Models\Customer;
use App\Models\Order;
use App\Services\RewardPoints;
use App\Services\Settings;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Tests\Feature\Concerns\PlacesOrders;
use Tests\TestCase;

/**
 * Phase 27: what the switch to taka (buynest:currency:convert) must keep
 * true. R3: reward points give the same cashback and keep their value.
 * R15: every money setting is converted, not only the shipping prices.
 * (Prices, coupons, rates and gift cards: StoreCurrencyTest.)
 */
class CurrencySwitchTest extends TestCase
{
    use PlacesOrders, RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        Mail::fake();
    }

    private function settings(): Settings
    {
        $settings = app(Settings::class);
        $settings->flush();

        return $settings;
    }

    private function convert(array $options = []): mixed
    {
        config(['buynest.store.currency' => 'BDT']);

        return $this->artisan('buynest:currency:convert', ['currency' => 'BDT', '--rate' => '110', ...$options]);
    }

    // ---- R3: reward points ----------------------------------------------------------------

    public function test_reward_points_give_the_same_cashback_after_the_switch(): void
    {
        // The defaults: 1 point per 1.00 spent, a point worth 0.01 → 1% back.
        app(Settings::class)->put(['rewards_enabled' => true]);
        $ava = Customer::factory()->create(['email' => 'ava@example.com', 'reward_points' => 500]); // worth $5.00

        $this->convert(['--dry-run' => true])
            ->expectsOutputToContain('rewards_earn_rate: 1.00 → 0.009091')
            ->expectsOutputToContain('rewards_point_value: 0.0100 → 1.1000')
            ->expectsOutputToContain('Reward points give back 1.00% of the money spent before and 1.00% after.')
            ->assertSuccessful();
        $this->assertSame('1.00', $this->settings()->get('rewards_earn_rate'));

        $this->convert()->assertSuccessful();
        $settings = $this->settings();
        $this->assertSame(['0.009091', '1.1000'], [$settings->get('rewards_earn_rate'), $settings->get('rewards_point_value')]);
        $rewards = app(RewardPoints::class);
        $this->assertSame(55_000, $rewards->valueCents(500)); // the balance kept its value: $5.00 × 110 = ৳550.00
        $this->getJson('/api/v1/store')->assertOk()->assertJsonPath('data.rewards.earn_rate', '0.009091')
            ->assertJsonPath('data.rewards.point_value', '1.1000');

        // A ৳11,000 order (was $100: 100 points worth $1) earns points worth ৳110, not ৳12,100.
        $tv = $this->product(['name' => 'TV', 'price' => '11000.00', 'stock_quantity' => 5]);
        $token = $this->postJson('/api/v1/auth/login', ['email' => $ava->email, 'password' => 'Password123'])->assertOk()->json('data.tokens.access_token');
        $this->app['auth']->forgetGuards();
        $number = $this->placeOrder([['product_id' => $tv->id, 'quantity' => 1]], ['email' => $ava->email], ['Authorization' => "Bearer {$token}"])
            ->assertCreated()->json('data.number');
        $this->asAdmin($this->adminHeaders(), 'POST', "/api/admin/v1/orders/{$number}/invoices", ['notify_customer' => false])->assertCreated();
        $earned = (int) Order::where('number', $number)->value('reward_points_earned');
        $this->assertSame(100, $earned);
        $this->assertEqualsWithDelta(11_000, $rewards->valueCents($earned), 110); // ৳110.00 ± 1%
        $this->assertSame(600, (int) $ava->fresh()->reward_points);
    }

    public function test_the_earn_rate_keeps_up_to_six_decimals(): void
    {
        $admin = $this->adminHeaders();
        $this->asAdmin($admin, 'PATCH', '/api/admin/v1/settings', ['rewards' => ['earn_rate' => '0.009091']])->assertOk()
            ->assertJsonPath('data.rewards.earn_rate', '0.009091');
        $this->asAdmin($admin, 'GET', '/api/admin/v1/settings')->assertOk()->assertJsonPath('data.rewards.earn_rate', '0.009091');
        $this->asAdmin($admin, 'PATCH', '/api/admin/v1/settings', ['rewards' => ['earn_rate' => 1.5]])->assertOk()
            ->assertJsonPath('data.rewards.earn_rate', '1.50'); // two decimals at least, as before
        $this->asAdmin($admin, 'PATCH', '/api/admin/v1/settings', ['rewards' => ['earn_rate' => '0.0000001']])->assertUnprocessable()
            ->assertJsonValidationErrors('rewards.earn_rate');

        // floor(spend × rate) in whole numbers: ৳109.99 × 0.009091 = 0.9999 → 0 points; ৳110.00 → 1 point.
        app(Settings::class)->put(['rewards_earn_rate' => '0.009091']);
        $rewards = app(RewardPoints::class);
        $this->assertSame([0, 1, 100, 1000], [$rewards->pointsEarnedBy(10_999), $rewards->pointsEarnedBy(11_000),
            $rewards->pointsEarnedBy(1_100_000), $rewards->pointsEarnedBy(11_000_000)]);
        // The largest rate and a very large spend don't overflow.
        app(Settings::class)->put(['rewards_earn_rate' => '1000.00']);
        $this->assertSame(100_000_000_000, $rewards->pointsEarnedBy(10_000_000_000));
    }

    public function test_an_earn_rate_of_zero_stays_zero_and_a_tiny_one_stays_on(): void
    {
        app(Settings::class)->put(['rewards_earn_rate' => '0.00']);
        $this->convert()->assertSuccessful();
        $this->assertSame('0.00', $this->settings()->get('rewards_earn_rate'));

        // The smallest rate (0.000001) divided by 110 would round to 0: it stays the smallest rate, so earning stays on.
        DB::table('currency_conversions')->delete();
        app(Settings::class)->put(['rewards_earn_rate' => '0.000001']);
        config(['buynest.store.currency' => 'EUR']);
        $this->artisan('buynest:currency:convert', ['currency' => 'EUR', '--rate' => '110', '--from' => 'BDT'])->assertSuccessful();
        $this->assertSame('0.000001', $this->settings()->get('rewards_earn_rate'));
    }

    // ---- R15: the other money settings ------------------------------------------------------

    public function test_cash_on_delivery_and_welcome_coupon_amounts_are_converted(): void
    {
        app(Settings::class)->put([
            'cod_fee' => '1.00', 'cod_max_order_total' => '500.00',
            'welcome_coupon_type' => 'fixed', 'welcome_coupon_value' => '5.00', 'welcome_coupon_min_subtotal' => '25.00',
        ]);

        $this->convert(['--dry-run' => true])
            ->expectsOutputToContain('cod_fee: 1.00 → 110.00')
            ->expectsOutputToContain('cod_max_order_total: 500.00 → 55000.00')
            ->expectsOutputToContain('welcome_coupon_value: 5.00 → 550.00')
            ->expectsOutputToContain('welcome_coupon_min_subtotal: 25.00 → 2750.00')
            ->assertSuccessful();
        $settings = $this->settings();
        $this->assertSame(['1.00', '500.00', '5.00', '25.00'], [$settings->get('cod_fee'), $settings->get('cod_max_order_total'),
            $settings->get('welcome_coupon_value'), $settings->get('welcome_coupon_min_subtotal')]);

        $this->convert(['--round' => '10'])->assertSuccessful();
        $settings = $this->settings();
        $this->assertSame(['110.00', '55000.00', '550.00', '2750.00'], [$settings->get('cod_fee'), $settings->get('cod_max_order_total'),
            $settings->get('welcome_coupon_value'), $settings->get('welcome_coupon_min_subtotal')]);
        $this->getJson('/api/v1/store')->assertOk()->assertJsonPath('data.cod.fee', '110.00')
            ->assertJsonPath('data.welcome_offer', null); // still off: only the amounts changed
    }

    public function test_a_percent_welcome_coupon_and_empty_limits_stay_as_they_are(): void
    {
        // The defaults: no COD limit, no fee, a 10% welcome coupon without a minimum.
        $this->convert()->assertSuccessful();
        $settings = $this->settings();
        $this->assertSame(['0.00', null, 'percent', '10', null], [$settings->get('cod_fee'), $settings->get('cod_max_order_total'),
            $settings->get('welcome_coupon_type'), $settings->get('welcome_coupon_value'), $settings->get('welcome_coupon_min_subtotal')]);
    }
}
