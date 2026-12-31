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

import java.util.List;
import java.util.regex.Pattern;

import org.junit.jupiter.api.Test;

/**
 * Unit tests for the text patterns in {@link CircleRequest}, which every text
 * field of an event and a circle, and the searches, share.
 *
 * @author mcawful
 */
class CircleRequestTest {
	/**
	 * Tests, for every character there is, that {@link CircleRequest#TRIMMED}
	 * accepts text with it at the start, in the middle, at the end and alone just
	 * when Java's own {@code \S} and {@code .} do and it isn't a NUL, and that
	 * {@link CircleRequest#NO_NUL} refuses only the NUL.
	 */
	@Test
	void testOnlyTheNulIsRefusedBeyondWhitespace() {
		var whitespaceRule = Pattern.compile("^\\S(.*\\S)?$");
		var trimmed = Pattern.compile(CircleRequest.TRIMMED);
		var noNul = Pattern.compile(CircleRequest.NO_NUL);
		for (var codePoint = 0; codePoint <= Character.MAX_CODE_POINT; codePoint++) {
			var c = Character.toString(codePoint);
			for (var text : List.of(c, c + "a", "a" + c, "a" + c + "a"))
				if (trimmed.matcher(text).matches() != (codePoint != 0 && whitespaceRule.matcher(text).matches())
						|| noNul.matcher(text).matches() != (codePoint != 0))
					assertThat(text).as("U+%04X", codePoint).isNull();
		}
		assertThat("").matches(noNul).doesNotMatch(trimmed);
		// Classes that aren't the same set in JavaScript, where clients use the
		// patterns.
		for (var pattern : List.of(CircleRequest.TRIMMED, CircleRequest.NO_NUL))
			assertThat(pattern).doesNotContain(".", "\\s", "\\S", "\\w", "\\W", "\\b", "\\R", "\\p");
	}

	/**
	 * Tests that exactly U+202A to U+202E are removed, and that the isolates, marks
	 * and right-to-left letters stay.
	 */
	@Test
	void testOnlyTheOverridesAndEmbeddingsAreRemoved() {
		assertThat(new CircleRequest("a\u202Ab\u202Bc\u202Cd\u202De\u202Ef").name()).isEqualTo("abcdef");
		var kept = "\u2066a\u2067b\u2068c\u2069d\u200Ee\u200F \u05D0\u05D1";
		assertThat(new CircleRequest(kept).name()).isEqualTo(kept);
		assertThat(new CircleRequest(null).name()).isNull();
	}

	/**
	 * Tests that whitespace a removal uncovers goes too, and that text with nothing
	 * to remove is left as it is, so the pattern still refuses it.
	 */
	@Test
	void testWhitespaceIsStrippedOnlyWhereSomethingWasRemoved() {
		assertThat(new CircleRequest("\u202E Crew \u202C").name()).isEqualTo("Crew");
		assertThat(new CircleRequest("\u202E\u202C").name()).isEmpty();
		assertThat(new CircleRequest(" Crew ").name()).isEqualTo(" Crew ");
	}
}
