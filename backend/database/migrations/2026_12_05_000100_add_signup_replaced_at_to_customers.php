<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/*
 * Phase 30 (R62): a sign-up that was never confirmed can be replaced by a second sign-up for the same
 * email. This marks such an account, so confirming it needs the password chosen at sign-up
 * (nobody can confirm a password the inbox owner never saw).
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('customers', function (Blueprint $table) {
            $table->timestamp('signup_replaced_at')->nullable();
        });
    }

    public function down(): void
    {
        Schema::table('customers', function (Blueprint $table) {
            $table->dropColumn('signup_replaced_at');
        });
    }
};
