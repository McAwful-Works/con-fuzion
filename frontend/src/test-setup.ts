import '@testing-library/jest-dom/vitest';

// jsdom can't scroll, and says so on every navigation (the shell's `ScrollRestoration`). Scrolling
// is covered end to end (e2e/tests/scroll.spec.mjs).
// A few test files run without a window.
if (typeof window !== 'undefined') window.scrollTo = () => {};
