<?php

namespace App\Cache;

use Closure;
use Illuminate\Cache\DatabaseStore;
use Illuminate\Database\QueryException;

/**
 * Phase 27 (R26): the database cache store, with its writes retried when
 * MySQL picks them as a deadlock victim.
 *
 * Request counting (Laravel's RateLimiter on the "database" cache) starts a
 * new count with `insert ignore into cache` for the key and its ":timer".
 * When two requests from one visitor start the same count at the same
 * moment, InnoDB can deadlock on that unique key and rolls one statement
 * back (SQLSTATE 40001, error 1213); before, that request failed with a 500
 * (once on a guest's "Place order"). The statement did nothing, so trying it
 * again is safe: up to ATTEMPTS tries, with a short random wait in between.
 *
 * Only a deadlock is retried (every other database error fails as before),
 * and only outside an open transaction: a deadlock rolls the whole
 * transaction back, so the caller's transaction must fail instead.
 *
 * Registered as the "database" cache driver in AppServiceProvider (the
 * store production uses: a shared cache without Redis).
 */
class RetryingDatabaseStore extends DatabaseStore
{
    /** Tries per write, the first one included. */
    public const ATTEMPTS = 3;

    /** The random wait before a new try, in milliseconds (times the try number). */
    private const WAIT_MS = [5, 25];

    public function add($key, $value, $seconds)
    {
        return $this->retryingDeadlocks(fn () => parent::add($key, $value, $seconds));
    }

    public function putMany(array $values, $seconds)
    {
        return $this->retryingDeadlocks(fn () => parent::putMany($values, $seconds));
    }

    protected function incrementOrDecrement($key, $value, Closure $callback)
    {
        return $this->retryingDeadlocks(fn () => parent::incrementOrDecrement($key, $value, $callback));
    }

    /** Runs $write; a deadlock outside a transaction is tried again (ATTEMPTS in all). */
    private function retryingDeadlocks(Closure $write): mixed
    {
        $insideTransaction = $this->getConnection()->transactionLevel() > 0;
        for ($try = 1; ; $try++) {
            try {
                return $write();
            } catch (QueryException $e) {
                if ($insideTransaction || $try >= self::ATTEMPTS || ! self::isDeadlock($e)) {
                    throw $e;
                }
                usleep(random_int(...self::WAIT_MS) * 1000 * $try);
            }
        }
    }

    /** SQLSTATE 40001 (serialization failure) or MySQL's 1213 (deadlock found). */
    public static function isDeadlock(QueryException $e): bool
    {
        return (string) $e->getCode() === '40001' || (int) ($e->errorInfo[1] ?? 0) === 1213;
    }
}
