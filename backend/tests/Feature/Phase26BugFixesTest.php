<?php

namespace Tests\Feature;

use App\Mail\OneTimeCodeMail;
use App\Models\Admin;
use App\Models\AdminRole;
use App\Models\AuditLog;
use App\Models\Customer;
use App\Support\Permissions;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Mail;
use Tests\Feature\Concerns\PlacesOrders;
use Tests\Feature\Concerns\ReadsCodes;
use Tests\TestCase;

/**
 * Phase 26 (docs/backend/PHASE26_CONTRACT.md): the serious and security bugs
 * of the 2026-11-29 review. Each test failed before its fix.
 */
class Phase26BugFixesTest extends TestCase
{
    use PlacesOrders, ReadsCodes, RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        Mail::fake();
    }

    /*
     * R1: sign-in renewals have no email, so they all shared one "per email" bucket.
     */

    public function test_r1_junk_renewals_from_many_addresses_do_not_block_a_customers_renewal(): void
    {
        Customer::factory()->create(['email' => 'ava@example.com']);
        $refresh = $this->withServerVariables(['REMOTE_ADDR' => '10.1.0.1'])
            ->postJson('/api/v1/auth/login', ['email' => 'ava@example.com', 'password' => 'Password123'])->assertOk()->json('data.tokens.refresh_token');

        foreach (range(1, 12) as $i) {
            $this->withServerVariables(['REMOTE_ADDR' => "10.9.0.{$i}"])
                ->postJson('/api/v1/auth/refresh', ['refresh_token' => "junk-token-{$i}"])->assertUnauthorized();
        }

        $this->withServerVariables(['REMOTE_ADDR' => '10.1.0.1'])
            ->postJson('/api/v1/auth/refresh', ['refresh_token' => $refresh])->assertOk();
    }

    public function test_r1_junk_renewals_do_not_block_an_admins_renewal(): void
    {
        $admin = Admin::factory()->create(['email' => 'boss@buynest.test']);
        $refresh = $this->withServerVariables(['REMOTE_ADDR' => '10.2.0.1'])
            ->postJson('/api/admin/v1/auth/login', ['email' => $admin->email, 'password' => 'AdminPass123'])->assertOk()->json('data.tokens.refresh_token');

        foreach (range(1, 12) as $i) {
            $this->withServerVariables(['REMOTE_ADDR' => "10.8.0.{$i}"])
                ->postJson('/api/admin/v1/auth/refresh', ['refresh_token' => "junk-token-{$i}"])->assertUnauthorized();
        }

        $this->withServerVariables(['REMOTE_ADDR' => '10.2.0.1'])
            ->postJson('/api/admin/v1/auth/refresh', ['refresh_token' => $refresh])->assertOk();
    }

    public function test_r1_one_refresh_token_is_still_limited_from_many_addresses(): void
    {
        foreach (range(1, 10) as $i) {
            $this->withServerVariables(['REMOTE_ADDR' => "10.7.0.{$i}"])
                ->postJson('/api/v1/auth/refresh', ['refresh_token' => 'the-same-stolen-token'])->assertUnauthorized();
        }
        $this->withServerVariables(['REMOTE_ADDR' => '10.7.0.99'])
            ->postJson('/api/v1/auth/refresh', ['refresh_token' => 'the-same-stolen-token'])->assertTooManyRequests();
        // Another token is its own bucket.
        $this->withServerVariables(['REMOTE_ADDR' => '10.7.0.99'])
            ->postJson('/api/v1/auth/refresh', ['refresh_token' => 'another-token'])->assertUnauthorized();
    }

    public function test_r1_the_per_email_limit_on_sign_in_still_works(): void
    {
        foreach (range(1, 10) as $i) {
            $this->withServerVariables(['REMOTE_ADDR' => "10.6.0.{$i}"])
                ->postJson('/api/v1/auth/login', ['email' => 'ava@example.com', 'password' => 'Wrong123'])->assertUnprocessable();
        }
        $this->withServerVariables(['REMOTE_ADDR' => '10.6.0.99'])
            ->postJson('/api/v1/auth/login', ['email' => 'ava@example.com', 'password' => 'Wrong123'])->assertTooManyRequests();
    }

    /*
     * R2: signing up again overwrote a real, unconfirmed account.
     */

    public function test_r2_sign_up_cannot_take_over_an_account_whose_email_staff_changed(): void
    {
        $customer = Customer::factory()->create(['first_name' => 'Ava', 'email' => 'ava@example.com', 'phone' => '+8801711111111']);
        $this->placeOrder([['product_id' => $this->product()->id, 'quantity' => 1]], [], $this->bearer(
            $this->postJson('/api/v1/auth/login', ['email' => 'ava@example.com', 'password' => 'Password123'])->json('data.tokens.access_token'),
        ))->assertCreated();
        $this->asAdmin($this->adminHeaders(), 'PATCH', "/api/admin/v1/customers/{$customer->id}", ['email' => 'ava.new@example.com'])->assertOk();
        $this->assertNull($customer->fresh()->email_verified_at, 'a new email from staff is unconfirmed');
        Mail::fake(); // forget the mails so far

        $this->signUp(['first_name' => 'Mallory', 'email' => 'ava.new@example.com', 'phone' => '+880 1899-999999',
            'password' => 'Attacker123', 'password_confirmation' => 'Attacker123'])
            ->assertUnprocessable()
            ->assertJsonPath('errors.email.0', 'An account with this email already exists. Sign in, or reset your password.');

        $fresh = $customer->fresh();
        $this->assertSame(['Ava', '+8801711111111'], [$fresh->first_name, $fresh->phone]);
        $this->assertTrue(Hash::check('Password123', $fresh->password));
        $this->assertFalse(Hash::check('Attacker123', $fresh->password));
        Mail::assertNotSent(OneTimeCodeMail::class);

        // The owner signs in with the old password, confirms the new address with the code, and is in.
        $this->postJson('/api/v1/auth/login', ['email' => 'ava.new@example.com', 'password' => 'Password123'])
            ->assertForbidden()->assertJsonPath('code', 'email_unverified');
        $this->postJson('/api/v1/auth/verify-email', ['email' => 'ava.new@example.com', 'code' => $this->lastCodeFor('ava.new@example.com')])->assertOk();
        $this->postJson('/api/v1/auth/login', ['email' => 'ava.new@example.com', 'password' => 'Password123'])->assertOk();
        $this->postJson('/api/v1/auth/login', ['email' => 'ava.new@example.com', 'password' => 'Attacker123'])->assertUnprocessable();
    }

    public function test_r2_sign_up_cannot_take_over_a_staff_created_account_which_sets_its_password_by_code(): void
    {
        $id = $this->asAdmin($this->adminHeaders(), 'POST', '/api/admin/v1/customers', [
            'first_name' => 'Rahim', 'last_name' => 'Uddin', 'email' => 'rahim@example.com', 'phone' => '+8801712345678',
        ])->assertCreated()->json('data.id');
        $setPasswordCode = $this->lastCodeFor('rahim@example.com', 'reset_password');
        $before = Customer::findOrFail($id);

        $this->signUp(['first_name' => 'Mallory', 'email' => 'rahim@example.com', 'password' => 'Attacker123', 'password_confirmation' => 'Attacker123'])
            ->assertUnprocessable()->assertJsonValidationErrors('email');
        $after = $before->fresh();
        $this->assertSame([$before->first_name, $before->phone, $before->password, $before->locale], [$after->first_name, $after->phone, $after->password, $after->locale]);

        // The "set your password" code staff's account creation emailed still works.
        $this->postJson('/api/v1/auth/reset-password', ['email' => 'rahim@example.com', 'code' => $setPasswordCode,
            'password' => 'Rahim2026pw', 'password_confirmation' => 'Rahim2026pw'])->assertOk();
        $this->postJson('/api/v1/auth/login', ['email' => 'rahim@example.com', 'password' => 'Rahim2026pw'])->assertOk();
    }

    public function test_r2_an_abandoned_sign_up_is_still_replaced(): void
    {
        $this->signUp(['first_name' => 'Typo'])->assertCreated();
        $this->travel(61)->seconds();
        $this->signUp(['first_name' => 'Nadia', 'password' => 'NewSecret9', 'password_confirmation' => 'NewSecret9'])->assertCreated();

        $this->assertSame('Nadia', Customer::sole()->first_name);
        $this->assertTrue(Hash::check('NewSecret9', Customer::sole()->password));
    }

    public function test_r2_the_real_account_test_is_shared(): void
    {
        $abandoned = Customer::factory()->unverified()->create();
        $this->assertFalse($abandoned->isRealAccount());
        $this->assertTrue(Customer::factory()->create()->isRealAccount()); // confirmed
        $this->assertTrue(Customer::factory()->unverified()->create(['last_login_at' => now()])->isRealAccount());
        $staffMade = Customer::factory()->unverified()->create();
        $staffMade->forceFill(['created_by_admin_id' => Admin::factory()->create()->id])->save();
        $this->assertTrue($staffMade->isRealAccount());
    }

    /*
     * R4: the Sales staff role couldn't look up products for a phone order.
     */

    public function test_r4_sales_staff_can_read_products_for_a_phone_order_but_not_edit_them(): void
    {
        $product = $this->product(['name' => 'Desk Lamp']);
        $sales = $this->signInAdmin(Admin::factory()->role(AdminRole::where('name', 'Sales staff')->sole()->permissions)->create());

        $this->asAdmin($sales, 'GET', '/api/admin/v1/products?search=Lamp&status=active&per_page=8')->assertOk()
            ->assertJsonPath('data.0.id', $product->id);
        $this->asAdmin($sales, 'GET', "/api/admin/v1/products/{$product->id}")->assertOk()->assertJsonPath('data.id', $product->id);
        $this->asAdmin($sales, 'PATCH', "/api/admin/v1/products/{$product->id}", ['name' => 'Hacked'])
            ->assertForbidden()->assertJsonPath('permission', 'products.edit');
        $this->asAdmin($sales, 'POST', '/api/admin/v1/products', ['name' => 'New'])->assertForbidden();
        $this->asAdmin($sales, 'DELETE', "/api/admin/v1/products/{$product->id}")->assertForbidden();
        $this->assertSame('Desk Lamp', $product->fresh()->name);
    }

    public function test_r4_sales_staff_can_make_every_call_of_the_create_order_page(): void
    {
        $product = $this->product(['name' => 'Desk Lamp', 'stock_quantity' => 5]);
        $customer = Customer::factory()->create(['email' => 'ben@example.com']);
        $sales = $this->signInAdmin(Admin::factory()->role('Sales staff')->create());

        // The customer picker and the chosen customer, the product search and the variant picker.
        $this->asAdmin($sales, 'GET', '/api/admin/v1/customers?search=ben&per_page=8')->assertOk();
        $this->asAdmin($sales, 'GET', "/api/admin/v1/customers/{$customer->id}")->assertOk();
        $this->asAdmin($sales, 'GET', '/api/admin/v1/products?search=Lamp&status=active&per_page=8')->assertOk();
        $this->asAdmin($sales, 'GET', "/api/admin/v1/products/{$product->id}")->assertOk();
        // The Bangladesh address lists (public).
        $this->getJson('/api/v1/places/bd/divisions')->assertOk();
        // Price it, then place it.
        $body = ['customer_id' => $customer->id, 'items' => [['product_id' => $product->id, 'quantity' => 1]],
            'shipping_address' => $this->checkoutBody([])['shipping_address'], 'shipping_method' => 'standard', 'payment_method' => 'cod'];
        $this->asAdmin($sales, 'POST', '/api/admin/v1/orders/quote', $body)->assertOk();
        $number = $this->asAdmin($sales, 'POST', '/api/admin/v1/orders', $body)->assertCreated()->json('data.number');
        $this->asAdmin($sales, 'GET', "/api/admin/v1/orders/{$number}")->assertOk(); // where the page goes next
        // Settings stay closed to the role (the page doesn't ask for them without settings.view).
        $this->asAdmin($sales, 'GET', '/api/admin/v1/settings')->assertForbidden();
    }

    /*
     * R11: staff who manage staff could give themselves (or a new account) more power.
     */

    private function manager(array $permissions = ['admins.manage', 'orders.view', 'orders.edit']): array
    {
        $admin = Admin::factory()->role($permissions)->create();

        return [$admin, $this->signInAdmin($admin)];
    }

    public function test_r11_a_non_owner_cannot_change_their_own_role(): void
    {
        [$me, $headers] = $this->manager();

        $this->asAdmin($headers, 'PATCH', "/api/admin/v1/roles/{$me->role_id}", ['permissions' => ['admins.manage', 'backups.view']])
            ->assertForbidden()
            ->assertJsonPath('message', 'You can\'t change the permissions of your own role. Ask an Owner.')
            ->assertJsonPath('code', 'own_role');
        // Not even its name.
        $this->asAdmin($headers, 'PATCH', "/api/admin/v1/roles/{$me->role_id}", ['name' => 'Super'])->assertForbidden();
        $this->assertSame(['orders.view', 'orders.edit', 'admins.manage'], $me->role->fresh()->permissionKeys());
    }

    public function test_r11_a_non_owner_can_only_grant_permissions_they_have(): void
    {
        [, $headers] = $this->manager();

        $this->asAdmin($headers, 'POST', '/api/admin/v1/roles', ['name' => 'Backup taker', 'permissions' => ['orders.view', 'backups.view', 'settings.edit']])
            ->assertUnprocessable()
            ->assertJsonPath('errors.permissions.0', 'You can only give permissions you have yourself: Change store settings, View, make, and download database backups.');
        $this->assertFalse(AdminRole::where('name', 'Backup taker')->exists());

        // Editing another role: adding one they lack is refused; keeping or removing is fine.
        $other = AdminRole::create(['name' => 'Packers', 'permissions' => ['orders.view', 'reports.view']]);
        $this->asAdmin($headers, 'PATCH', "/api/admin/v1/roles/{$other->id}", ['permissions' => ['orders.view', 'reports.view', 'backups.view']])
            ->assertUnprocessable()->assertJsonValidationErrors('permissions');
        $this->asAdmin($headers, 'PATCH', "/api/admin/v1/roles/{$other->id}", ['permissions' => ['orders.view', 'reports.view', 'orders.edit']])
            ->assertOk()->assertJsonPath('data.permissions', ['orders.view', 'orders.edit', 'reports.view']);
        $this->asAdmin($headers, 'PATCH', "/api/admin/v1/roles/{$other->id}", ['permissions' => ['reports.view']])
            ->assertOk()->assertJsonPath('data.permissions', ['reports.view']);
        $this->asAdmin($headers, 'PATCH', "/api/admin/v1/roles/{$other->id}", ['name' => 'Packing team'])->assertOk();
    }

    public function test_r11_a_non_owner_can_only_give_an_admin_a_role_within_their_permissions(): void
    {
        [, $headers] = $this->manager();
        $strong = AdminRole::create(['name' => 'Strong', 'permissions' => ['orders.view', 'backups.view']]);
        $refused = 'You can only give a role whose permissions you have yourself.';

        $this->asAdmin($headers, 'POST', '/api/admin/v1/admins', ['name' => 'Sock Puppet', 'email' => 'puppet@buynest.test',
            'role_id' => $strong->id, 'password' => 'PuppetPass2026'])
            ->assertUnprocessable()->assertJsonPath('errors.role_id.0', $refused);
        $this->assertFalse(Admin::where('email', 'puppet@buynest.test')->exists());

        $viewer = Admin::factory()->role(['orders.view'])->create();
        $this->asAdmin($headers, 'PATCH', "/api/admin/v1/admins/{$viewer->id}", ['role_id' => $strong->id])
            ->assertUnprocessable()->assertJsonPath('errors.role_id.0', $refused);
        $this->asAdmin($headers, 'PATCH', "/api/admin/v1/admins/{$viewer->id}", ['role_id' => AdminRole::where('name', 'Viewer')->sole()->id])
            ->assertUnprocessable()->assertJsonValidationErrors('role_id');
    }

    public function test_r11_a_non_owner_cannot_reset_the_password_of_a_stronger_admin(): void
    {
        [, $headers] = $this->manager();
        $strong = Admin::factory()->role(['orders.view', 'backups.view'])->create();
        $weak = Admin::factory()->role(['orders.view'])->create();

        $this->asAdmin($headers, 'POST', "/api/admin/v1/admins/{$strong->id}/reset-password", ['password' => 'Takeover2026x'])
            ->assertUnprocessable()
            ->assertJsonPath('errors.admin.0', 'You can only reset the password of an admin whose permissions you have yourself.');
        $this->postJson('/api/admin/v1/auth/login', ['email' => $strong->email, 'password' => 'Takeover2026x'])->assertUnprocessable();
        $this->asAdmin($headers, 'POST', "/api/admin/v1/admins/{$weak->id}/reset-password", ['password' => 'NewWeakPass2026'])->assertOk();
    }

    public function test_r11_a_non_owner_can_still_make_a_smaller_role_and_give_it_to_a_new_admin(): void
    {
        [, $headers] = $this->manager();

        $roleId = $this->asAdmin($headers, 'POST', '/api/admin/v1/roles', ['name' => 'Order readers', 'permissions' => ['orders.view']])
            ->assertCreated()->json('data.id');
        $adminId = $this->asAdmin($headers, 'POST', '/api/admin/v1/admins', ['name' => 'New Hire', 'email' => 'hire@buynest.test',
            'role_id' => $roleId, 'password' => 'NewHirePass2026'])->assertCreated()->json('data.id');
        $this->asAdmin($headers, 'PATCH', "/api/admin/v1/admins/{$adminId}", ['role_id' => $roleId, 'name' => 'New Hire 2'])->assertOk();

        $this->assertTrue(AuditLog::where('action', 'role.created')->where('subject_id', $roleId)->exists());
        $this->assertTrue(AuditLog::where('action', 'admin.created')->where('subject_id', $adminId)->exists());
    }

    public function test_r11_an_owner_keeps_full_control(): void
    {
        $owner = Admin::factory()->create();
        $headers = $this->signInAdmin($owner);
        $manager = Admin::factory()->role(['admins.manage'])->create();

        $roleId = $this->asAdmin($headers, 'POST', '/api/admin/v1/roles', ['name' => 'Everything but owner', 'permissions' => Permissions::all()])
            ->assertCreated()->json('data.id');
        $this->asAdmin($headers, 'PATCH', "/api/admin/v1/roles/{$manager->role_id}", ['permissions' => ['admins.manage', 'backups.view']])->assertOk();
        $this->asAdmin($headers, 'POST', '/api/admin/v1/admins', ['name' => 'Deputy', 'email' => 'deputy@buynest.test',
            'role_id' => $roleId, 'password' => 'DeputyPass2026'])->assertCreated();
        $this->asAdmin($headers, 'POST', "/api/admin/v1/admins/{$manager->id}/reset-password", ['password' => 'ManagerPass2026'])->assertOk();
    }
}
