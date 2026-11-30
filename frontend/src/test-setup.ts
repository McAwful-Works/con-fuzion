import '@testing-library/jest-dom/vitest';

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
