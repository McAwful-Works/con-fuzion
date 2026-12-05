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
package app.confuzion.backend.model.record;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.ZoneId;

import org.junit.jupiter.api.Test;

/**
 * Unit tests for {@link IanaTimeZone.Validator}.
 *
 * @author mcawful
 */
class IanaTimeZoneTest {
	/**
	 * The validator under test. It keeps no state.
	 */
	private final IanaTimeZone.Validator validator = new IanaTimeZone.Validator();

	/**
	 * Tests that the JDK's {@code SystemV} IDs are refused, every one of them, and
	 * every other ID the JDK lists is taken, including one newer than some devices'
	 * time-zone data (#228).
	 */
	@Test
	void testRefusesOnlyTheSystemVIds() {
		var refused = ZoneId.getAvailableZoneIds().stream().filter(id -> !validator.isValid(id, null)).sorted()
				.toList();

		assertThat(refused).isNotEmpty().allMatch(id -> id.startsWith("SystemV/")).contains("SystemV/EST5",
				"SystemV/PST8PDT");
		assertThat(ZoneId.getAvailableZoneIds()).filteredOn(id -> id.startsWith("SystemV/")).hasSameSizeAs(refused);
		assertThat(validator.isValid("America/Coyhaique", null)).isTrue();
		assertThat(validator.isValid("UTC", null)).isTrue();
		assertThat(validator.isValid(null, null)).isTrue();
	}

	/**
	 * Tests that an ID the JDK doesn't know, or doesn't spell that way, is refused.
	 */
	@Test
	void testRefusesUnknownIds() {
		assertThat(validator.isValid("Mars/Olympus_Mons", null)).isFalse();
		assertThat(validator.isValid("systemv/est5", null)).isFalse();
		assertThat(validator.isValid("america/chicago", null)).isFalse();
	}
}
