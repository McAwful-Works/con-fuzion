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

import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.media.Schema.RequiredMode;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

/**
 * Resolves an open report (D-015).
 *
 * @param resolution     whether the moderator acted on it
 * @param resolutionNote what was done, for other moderators, or {@code null}
 * @author mcawful
 */
public record ResolveReportRequest(@Schema(requiredMode = RequiredMode.REQUIRED) @NotNull Resolution resolution,
		@Schema(nullable = true, maxLength = 1000, description = "Optional. What was done, as plain text, for other moderators. Never sent to the reporter.") @Size(max = 1000) @Pattern(regexp = CircleRequest.NO_NUL) String resolutionNote) {
	/**
	 * How a report is closed.
	 *
	 * @author mcawful
	 */
	public enum Resolution {
		/**
		 * A moderator acted on it.
		 */
		ACTIONED,

		/**
		 * Closed without action.
		 */
		DISMISSED
	}
}
