/**
 * MIT License
 * <p>
 * Copyright (c) 2024 McAwful-Works
 * <p>
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
 * documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
 * rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
 * permit persons to whom the Software is furnished to do so, subject to the following conditions:
 * <p>
 * The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
 * Software.
 * <p>
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
 * WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
 * COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
 * OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */
package app.confuzion.backend.controller;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.util.concurrent.Callable;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * A transaction that has done some work and not committed, so a test can run
 * requests against the locks it holds and then let it commit. Closing it
 * commits too, so a failed assertion can't leave the locks behind.
 *
 * @author mcawful
 */
final class HeldTransaction implements AutoCloseable {
	/**
	 * How long a test waits for anything here.
	 */
	private static final long TIMEOUT_SECONDS = 20;

	/**
	 * The {@link JdbcTemplate}, to see who is waiting.
	 */
	private final JdbcTemplate jdbcTemplate;

	/**
	 * Runs the transaction and the requests.
	 */
	private final ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor();

	/**
	 * Lets the transaction commit.
	 */
	private final CountDownLatch release = new CountDownLatch(1);

	/**
	 * The transaction.
	 */
	private final Future<?> transaction;

	/**
	 * Runs some work in a transaction, and returns once it's done and the
	 * transaction waits to commit.
	 *
	 * @param transactionManager the {@link PlatformTransactionManager}
	 * @param jdbcTemplate       the {@link JdbcTemplate}
	 * @param work               the work
	 * @throws Exception when the work fails
	 */
	HeldTransaction(PlatformTransactionManager transactionManager, JdbcTemplate jdbcTemplate, Runnable work)
			throws Exception {
		this.jdbcTemplate = jdbcTemplate;
		var done = new CompletableFuture<Void>();
		transaction = executor.submit(() -> {
			try {
				new TransactionTemplate(transactionManager).executeWithoutResult(tx -> {
					work.run();
					done.complete(null);
					await();
				});
			} catch (RuntimeException e) {
				done.completeExceptionally(e);
				throw e;
			}
		});
		done.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
	}

	/**
	 * Starts a request and waits until this many database sessions in all are
	 * waiting for an {@code app_user} row.
	 *
	 * @param <T>     the result
	 * @param request the request
	 * @param waiters the number of waiters
	 * @return the request's result, once it has one
	 * @throws Exception when the request doesn't wait
	 */
	<T> Future<T> startWaiting(Callable<T> request, int waiters) throws Exception {
		return startWaiting(request, waiters, "app_user");
	}

	/**
	 * Starts a request and waits until this many database sessions in all are
	 * waiting for a row of a table.
	 *
	 * @param <T>     the result
	 * @param request the request
	 * @param waiters the number of waiters
	 * @param table   the table, as the waiting statement names it after
	 *                {@code FROM}
	 * @return the request's result, once it has one
	 * @throws Exception when the request doesn't wait
	 */
	<T> Future<T> startWaiting(Callable<T> request, int waiters, String table) throws Exception {
		var future = executor.submit(request);
		var deadline = Instant.now().plusSeconds(TIMEOUT_SECONDS);
		while (jdbcTemplate.queryForObject("""
				SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()
					AND wait_event_type = 'Lock' AND query LIKE ?""", Long.class,
				"%FROM " + table + " WHERE%") < waiters) {
			assertThat(future).as("a request that should wait for the lock").isNotDone();
			assertThat(Instant.now()).as("lock waiters").isBefore(deadline);
			Thread.sleep(10);
		}
		return future;
	}

	/**
	 * Commits the transaction, and returns the result of a request that waited.
	 *
	 * @param <T>    the result
	 * @param waiter the request
	 * @return its result
	 * @throws Exception when either fails
	 */
	<T> T commitThen(Future<T> waiter) throws Exception {
		release.countDown();
		transaction.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
		return waiter.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
	}

	/**
	 * Waits for the release.
	 */
	private void await() {
		try {
			release.await(TIMEOUT_SECONDS * 2, TimeUnit.SECONDS);
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
		}
	}

	/**
	 * Commits the transaction, if it hasn't, and waits for everything started here.
	 */
	@Override
	public void close() {
		release.countDown();
		executor.close();
	}
}
