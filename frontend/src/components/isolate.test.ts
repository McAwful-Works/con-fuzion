import { describe, expect, it } from 'vitest';
import { contain, isolate } from './isolate';

describe('a person’s text in a plain string', () => {
  it.each([
    ['left to right', 'Ada'],
    ['right to left', '\u05E2\u05D3\u05D4'],
    // The end of the isolate ends these, so they can stay.
    ['an unclosed override', 'Ada\u202E'],
    ['a stray end of an override', 'Ada\u202C\u202E'],
    ['marks and balanced isolates', '\u200E\u2067\u05D0\u2069\u200F'],
    ['line breaks', 'one\ntwo\r\nthree'],
  ])('goes between isolate characters as it is: %s', (_what, text) => {
    expect(isolate(text)).toBe(`\u2068${text}\u2069`);
  });

  it.each([
    ['a closer that would end ours early', 'a\u2069\u202Eb', 'a\u202Eb'],
    ['one closer too many', '\u2066a\u2069\u2069b', '\u2066a\u2069b'],
    [
      'openers that would swallow ours',
      '\u2066a\u2067b\u2068c',
      '\u2066a\u2067b\u2068c\u2069\u2069\u2069',
    ],
    ['a closer before its opener', '\u2069\u2067a', '\u2067a\u2069'],
    ['characters that end a paragraph', 'a\u2029b\u0085c\u001Cd\u001Ee', 'a b c d e'],
  ])('can’t get out: %s', (_what, text, contained) => {
    expect(contain(text)).toBe(contained);
    expect(isolate(text)).toBe(`\u2068${contained}\u2069`);
  });
});
