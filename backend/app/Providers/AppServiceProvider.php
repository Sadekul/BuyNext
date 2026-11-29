<?php

namespace App\Providers;

use App\Cache\RetryingDatabaseStore;
use App\Models\DevMail;
use App\Models\OrderStatusHistory;
use App\Models\Shipment;
use App\Services\CatalogRules;
use App\Services\HtmlSanitizer;
use App\Services\Settings;
use App\Services\Sms\Sms;
use Illuminate\Cache\CacheManager;
use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Http\Request;
use Illuminate\Mail\Events\MessageSent;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\ServiceProvider;

class AppServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        // One Settings per request: it remembers the values it read, so the
        // cache is read once however many prices a page needs.
        $this->app->singleton(Settings::class);
        // The sanitizer's allow-list is built once.
        $this->app->singleton(HtmlSanitizer::class);
        // Phase 7 (part A): the compiled catalog price rules, read once per request.
        $this->app->singleton(CatalogRules::class);
        // Phase 13: Bangla texts of emails and PDFs live in lang/mail/bn.json (store messages in lang/bn.json).
        $this->callAfterResolving('translator', fn ($translator) => $translator->addJsonPath(lang_path('mail')));
        // Phase 27 (R26): the "database" cache store retries a write MySQL rolled back as a deadlock
        // (request counting on the same new key at the same moment), instead of failing the request.
        $this->callAfterResolving('cache', fn (CacheManager $cache) => $cache->extend('database', function ($app, array $config) {
            $store = new RetryingDatabaseStore(
                $app['db']->connection($config['connection'] ?? null),
                $config['table'],
                $this->getPrefix($config),
                $config['lock_table'] ?? 'cache_locks',
                $config['lock_lottery'] ?? [2, 100],
                $config['lock_timeout'] ?? 86400,
                $this->getSerializableClasses($config),
            );

            return $this->repository($store->setLockConnection($app['db']->connection($config['lock_connection'] ?? $config['connection'] ?? null)), $config);
        }));
    }

    public function boot(): void
    {
        // Sign-in, sign-up, and code routes: per visitor, and per email address
        // (so one inbox can't be flooded with codes from many addresses).
        // Phase 26 (R1): a renewal carries a refresh token and no email, so it is limited per
        // token instead: before, every renewal in the world shared the "no email" bucket.
        RateLimiter::for('auth', function (Request $request) {
            $email = mb_strtolower(trim((string) $request->input('email')));
            $refreshToken = (string) $request->input('refresh_token');
            $second = $email === '' && $refreshToken !== ''
                ? 'refresh:'.$request->path().'|'.hash('sha256', $refreshToken)
                : 'email:'.$request->path().'|'.$email;

            return [
                Limit::perMinute(config('buynest.auth_per_minute'))->by('ip:'.$request->ip()),
                Limit::perMinute(config('buynest.auth_per_email_per_minute'))->by($second),
            ];
        });
        // Placing orders: per visitor (the BFF passes the visitor's IP, see TrustBffClientIp).
        // Reviews: 10 per hour per customer (the route requires a customer token).
        RateLimiter::for('reviews', fn (Request $request) => Limit::perHour(config('buynest.reviews_per_hour'))->by('customer:'.($request->user()?->getKey() ?? $request->ip())));
        // Phase 8: Stripe's webhook (per sending address).
        RateLimiter::for('stripe-webhooks', fn (Request $request) => Limit::perMinute(config('buynest.stripe.webhooks_per_minute'))->by('stripe:'.$request->ip()));
        // Phase 10 (part B): PayPal's webhook, and gift card balance checks (per visitor, so codes can't be guessed quickly).
        RateLimiter::for('paypal-webhooks', fn (Request $request) => Limit::perMinute(config('buynest.paypal.webhooks_per_minute'))->by('paypal:'.$request->ip()));
        // Phase 12: SSLCommerz's return trip (the shopper's browser, through the store) and its IPN.
        RateLimiter::for('sslcommerz', fn (Request $request) => Limit::perMinute(config('buynest.sslcommerz.callbacks_per_minute'))->by('sslcommerz:'.$request->ip()));
        // Phase 11: public shared wishlists.
        RateLimiter::for('wishlist-share', fn (Request $request) => Limit::perMinute(60)->by('wishlist:'.$request->ip()));
        RateLimiter::for('gift-card-check', fn (Request $request) => Limit::perMinute(config('buynest.gift_card_checks_per_minute'))->by('gift-card:'.$request->ip()));
        RateLimiter::for('orders', fn (Request $request) => Limit::perMinute(config('buynest.orders_per_minute'))->by('ip:'.$request->ip()));
        RateLimiter::for('api', fn (Request $request) => Limit::perMinute(config('buynest.api_per_minute'))->by(
            $request->user() ? $request->user()->getMorphClass().':'.$request->user()->getKey() : 'ip:'.$request->ip(),
        ));

        // Phase 9 (part A): the admin's second sign-in step (per visitor, and per challenge on top of its 5-try limit);
        // a customer's email-change codes and account deletion (per account, like sign-up codes per email);
        // "Download my data" (3 per hour per account).
        RateLimiter::for('two-factor', fn (Request $request) => [
            Limit::perMinute(config('buynest.auth_per_minute'))->by('ip:'.$request->ip()),
            Limit::perMinute(config('buynest.auth_per_email_per_minute'))->by('challenge:'.hash('sha256', (string) $request->input('challenge'))),
        ]);
        RateLimiter::for('account-codes', fn (Request $request) => [
            Limit::perMinute(config('buynest.auth_per_minute'))->by('ip:'.$request->ip()),
            Limit::perMinute(config('buynest.auth_per_email_per_minute'))->by('account:'.$request->path().'|'.$request->user()?->getKey()),
        ]);
        RateLimiter::for('data-export', fn (Request $request) => Limit::perHour(3)->by('export:'.($request->user()?->getKey() ?? $request->ip())));
        // End of phase 9 part A limits.

        // Phase 20: order texts follow the "notify the customer" choice of each shipment and status step
        // (order_shipped; order_delivered and order_cancelled), in one place for every path that makes them
        // (staff, bulk actions, couriers, the customer). Nothing happens while SMS is off.
        Shipment::created(fn (Shipment $shipment) => app(Sms::class)->shipmentCreated($shipment));
        OrderStatusHistory::created(fn (OrderStatusHistory $row) => app(Sms::class)->historyCreated($row));

        // Local test inbox: keep a copy of every email sent (see DevMailboxController).
        if ($this->app->environment('local') && config('buynest.dev_mailbox')) {
            Event::listen(function (MessageSent $event) {
                $message = $event->message;
                foreach ($message->getTo() as $address) {
                    DevMail::create([
                        'to' => mb_strtolower($address->getAddress()),
                        'subject' => (string) $message->getSubject(),
                        'html' => $message->getHtmlBody(),
                        'text' => $message->getTextBody(),
                        // Phase 7: the List-Unsubscribe header of newsletters, so it can be checked by hand.
                        'headers' => $message->getHeaders()->has('List-Unsubscribe')
                            ? ['List-Unsubscribe' => $message->getHeaders()->get('List-Unsubscribe')->getBodyAsString()] : null,
                    ]);
                }
            });
        }
    }
}
