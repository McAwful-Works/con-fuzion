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
package app.confuzion.backend;

import java.time.Instant;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Runs two operations so that they overlap in a known order: the first has done
 * its work but not committed when the second starts, and commits once the
 * second waits for it, or has finished without waiting. Writes that JPA defers
 * to the commit happen only then. It doesn't assert that the second waited, so
 * a test of a lock asserts what the race leaves behind.
 *
 * @param jdbc        the {@link JdbcTemplate}, to see who waits for whom
 * @param transaction the {@link TransactionTemplate} that holds the first
 *                    operation open
 * @author mcawful
 */
public record Race(JdbcTemplate jdbc, TransactionTemplate transaction) {
	/**
	 * How long a race may take before the test counts it as hung.
	 */
	private static final long TIMEOUT_SECONDS = 60;

	/**
	 * Runs the race. The first operation must succeed.
	 *
	 * @param first  the operation whose transaction is held open
	 * @param second the operation that starts meanwhile, in its own transaction
	 * @return what the second operation threw, or {@code null} when it succeeded
	 * @throws Exception when the first operation fails or the race hangs
	 */
	public Throwable run(Runnable first, Runnable second) throws Exception {
		var worked = new CountDownLatch(1);
		var release = new CountDownLatch(1);
		var firstPid = new int[1];
		try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
			var firstDone = executor.submit(() -> transaction.executeWithoutResult(tx -> {
				firstPid[0] = jdbc.queryForObject("SELECT pg_backend_pid()", Integer.class);
				first.run();
				worked.countDown();
				await(release);
			}));
			try {
				var deadline = Instant.now().plusSeconds(TIMEOUT_SECONDS);
				while (!worked.await(10, TimeUnit.MILLISECONDS)) {
					if (firstDone.isDone())
						firstDone.get();
					if (Instant.now().isAfter(deadline))
						throw new IllegalStateException("The first operation didn't finish its work");
				}
				var secondDone = executor.submit(second);
				while (!secondDone.isDone() && !isWaitedFor(firstPid[0])) {
					if (Instant.now().isAfter(deadline))
						throw new IllegalStateException("The second operation neither waited nor finished");
					Thread.sleep(10);
				}
				release.countDown();
				firstDone.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
				try {
					secondDone.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
					return null;
				} catch (ExecutionException e) {
					return e.getCause();
				}
			} finally {
				// Interrupts whatever is stuck, so a failure can't hang the suite.
				executor.shutdownNow();
			}
		}
	}

	/**
	 * Returns whether a database session holds a lock that another waits for.
	 *
	 * @param pid the session's process ID
	 * @return {@code true} when another session waits for it
	 */
	private boolean isWaitedFor(int pid) {
		return jdbc.queryForObject("SELECT count(*) FROM pg_stat_activity WHERE ? = ANY(pg_blocking_pids(pid))",
				Long.class, pid) > 0;
	}

	/**
	 * Waits for a latch.
	 *
	 * @param latch the latch
	 */
	private static void await(CountDownLatch latch) {
		try {
			if (!latch.await(2 * TIMEOUT_SECONDS, TimeUnit.SECONDS))
				throw new IllegalStateException("Timed out");
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			throw new IllegalStateException(e);
		}
	}
}
