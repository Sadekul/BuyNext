<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/*
 * Phase 25: one row per day the daily sales email was sent for (or tried).
 * report_date is unique: two scheduler runs at the same moment can't both
 * send the same day's email (the second insert fails and that run stops).
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('daily_summary_runs', function (Blueprint $table) {
            $table->id();
            $table->date('report_date')->unique();          // the day the figures are for (store time zone)
            $table->string('status', 10)->default('sending'); // sending | sent | failed
            $table->unsignedInteger('recipients')->default(0); // how many people it went to
            $table->string('error', 500)->nullable();           // the message only, never a stack trace
            $table->string('trigger', 10)->default('schedule'); // schedule | manual
            $table->timestamps();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('daily_summary_runs');
    }
};
