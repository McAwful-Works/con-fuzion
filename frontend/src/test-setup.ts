import '@testing-library/jest-dom/vitest';

// jsdom can't scroll, and says so on every navigation (the shell's `ScrollRestoration`). Scrolling
// is covered end to end (e2e/tests/scroll.spec.mjs).
// A few test files run without a window.
if (typeof window !== 'undefined') window.scrollTo = () => {};

// jsdom has no modal dialogs. In a browser they also keep the focus and make the page behind inert.
// A test file in the Node environment has no DOM at all.
if (typeof HTMLDialogElement !== 'undefined') {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    if (!this.open) return;
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
}

// jsdom lays nothing out, so there is nothing to observe. Browser tests cover what follows a size.
if (typeof window !== 'undefined') {
  window.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

// Tests see the phone layout unless they stub `matchMedia` themselves. From 31.1 jsdom has one, which
// reports a 1024px window: the desktop layout.
if (typeof window !== 'undefined') {
  Object.defineProperty(window, 'matchMedia', {
    value: undefined,
    configurable: true,
    writable: true,
  });
}
