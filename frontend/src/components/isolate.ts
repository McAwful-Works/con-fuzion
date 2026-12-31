// Text that a person wrote can run right to left, and can hold hidden characters that reorder what
// follows it. These keep it apart from our words: `isolate` for a plain string (an `aria-label`, the
// page title, a sentence built in code), `Bdi` for an element. Text alone in its own element takes
// `dir="auto"` instead.

// The characters that end a paragraph, and with it any isolate. Line feeds are left: a page draws
// them as spaces, or as a line break that the isolate goes on after.
// eslint-disable-next-line no-control-regex
const PARAGRAPH_ENDS = /[\u001C-\u001E\u0085\u2029]/g;
/** The three isolate openers (U+2066 to U+2068) and the closer (U+2069). */
const ISOLATE_MARKS = /[\u2066-\u2069]/g;

/**
 * The text with its own isolates balanced, so that it can't get out of the one around it: a stray
 * closer would end that one early, and an unclosed opener would swallow its end. Overrides need
 * nothing: the end of an isolate ends them.
 */
export function contain(text: string): string {
  let open = 0;
  const balanced = text.replace(PARAGRAPH_ENDS, ' ').replace(ISOLATE_MARKS, (mark) => {
    if (mark !== '\u2069') open += 1;
    else if (open === 0) return '';
    else open -= 1;
    return mark;
  });
  return balanced + '\u2069'.repeat(open);
}

/** A person's text inside a plain string, between isolate characters. */
export const isolate = (text: string): string => `\u2068${contain(text)}\u2069`;
