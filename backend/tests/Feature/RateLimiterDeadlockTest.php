<?php

namespace Tests\Feature;

use App\Cache\RetryingDatabaseStore;
use Illuminate\Cache\RateLimiter;
use Illuminate\Database\QueryException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use PDOException;
use Tests\TestCase;

/**
 * Phase 27 (R26): request counting on the database cache. Two first requests
 * for one count at the same moment can deadlock in MySQL; the store tries the
 * write again instead of failing the request. Other errors still fail.
 *
 * The limiter here really uses the database store, on a connection of its own
 * (outside the test's transaction, like a real request); its rows are removed
 * afterwards. The deadlock is simulated: the chosen statement throws the error
 * MySQL gives (SQLSTATE 40001, 1213) before it runs.
 */
class RateLimiterDeadlockTest extends TestCase
{
    use RefreshDatabase;

    private const CONNECTION = 'cache_deadlock_test';

    private string $prefix;

    /** Statements that were about to run and matched the fault, and how many more of them fail. */
    private int $tries = 0;

    private int $failures = 0;

    private ?string $failOn = null;

    private string $sqlState = '40001';

    protected function setUp(): void
    {
        parent::setUp();
        $this->prefix = 'r26_'.bin2hex(random_bytes(4)).'_';
        config([
            'database.connections.'.self::CONNECTION => config('database.connections.'.config('database.default')),
            'cache.stores.database.connection' => self::CONNECTION,
            'cache.stores.database.lock_connection' => self::CONNECTION,
            'cache.stores.database.prefix' => $this->prefix,
        ]);
        Cache::forgetDriver('database');
        $store = Cache::store('database');
        // The limiter the routes use (its named limits stay) now counts in the database.
        (fn () => $this->cache = $store)->call(app(RateLimiter::class));

        DB::connection(self::CONNECTION)->beforeExecuting(function (string $sql, array $bindings) {
            if ($this->failOn === null || stripos($sql, $this->failOn) === false) {
                return;
            }
            $this->tries++;
            if ($this->failures > 0) {
                $this->failures--;
                $message = $this->sqlState === '40001'
                    ? 'SQLSTATE[40001]: Serialization failure: 1213 Deadlock found when trying to get lock; try restarting transaction'
                    : "SQLSTATE[{$this->sqlState}]: Base table or view not found: 1146 Table 'cache' doesn't exist";
                $pdo = new class($message, $this->sqlState) extends PDOException
                {
                    public function __construct(string $message, string $state)
                    {
                        parent::__construct($message);
                        $this->code = $state;
                        $this->errorInfo = [$state, $state === '40001' ? 1213 : 1146, 'simulated'];
                    }
                };

                throw new QueryException(self::CONNECTION, $sql, $bindings, $pdo);
            }
        });
    }

    protected function tearDown(): void
    {
        DB::connection(self::CONNECTION)->table('cache')->where('key', 'like', $this->prefix.'%')->delete();
        DB::purge(self::CONNECTION);
        parent::tearDown();
    }

    private function failNext(string $statement, int $times, string $sqlState = '40001'): void
    {
        [$this->failOn, $this->failures, $this->sqlState, $this->tries] = [$statement, $times, $sqlState, 0];
    }

    public function test_the_database_cache_driver_is_the_retrying_store(): void
    {
        $this->assertInstanceOf(RetryingDatabaseStore::class, Cache::store('database')->getStore());
    }

    public function test_a_deadlock_while_starting_a_count_is_tried_again(): void
    {
        $limit = (int) config('buynest.api_per_minute');
        $this->failNext('insert ignore', 1);

        $this->getJson('/api/v1/categories')->assertOk()->assertHeader('X-RateLimit-Remaining', (string) ($limit - 1));
        $this->assertSame(0, $this->failures);
        $this->assertGreaterThanOrEqual(3, $this->tries); // the failed one, its retry, and the counter's own insert
        $this->getJson('/api/v1/categories')->assertOk()->assertHeader('X-RateLimit-Remaining', (string) ($limit - 2));
    }

    public function test_a_deadlock_while_counting_is_tried_again(): void
    {
        $this->getJson('/api/v1/categories')->assertOk();
        $this->failNext('for update', 1);

        $this->getJson('/api/v1/categories')->assertOk()->assertHeader('X-RateLimit-Remaining', (string) (config('buynest.api_per_minute') - 2));
        $this->assertSame(2, $this->tries);
    }

    public function test_a_deadlock_that_keeps_happening_still_fails_after_three_tries(): void
    {
        $this->failNext('insert ignore', 10);
        $this->withoutExceptionHandling();

        try {
            $this->getJson('/api/v1/categories');
            $this->fail('The request should have failed.');
        } catch (QueryException $e) {
            $this->assertTrue(RetryingDatabaseStore::isDeadlock($e));
        }
        $this->assertSame(RetryingDatabaseStore::ATTEMPTS, $this->tries);
    }

    public function test_other_database_errors_are_not_retried(): void
    {
        $this->failNext('insert ignore', 1, '42S02');

        $this->getJson('/api/v1/categories')->assertServerError();
        $this->assertSame(1, $this->tries);
    }

    public function test_a_deadlock_inside_a_transaction_is_not_retried(): void
    {
        // MySQL rolled the whole transaction back: its owner must see the error.
        $connection = DB::connection(self::CONNECTION);
        $connection->beginTransaction();
        $this->failNext('insert ignore', 1);
        try {
            Cache::store('database')->add('key', 'value', 60);
            $this->fail('The deadlock should have been thrown.');
        } catch (QueryException $e) {
            $this->assertTrue(RetryingDatabaseStore::isDeadlock($e));
        } finally {
            $connection->rollBack();
        }
        $this->assertSame(1, $this->tries);
    }
}
