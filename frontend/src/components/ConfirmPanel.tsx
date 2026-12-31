import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ErrorState } from './ErrorState';
import { passFocusOn, whileSaving } from './focus';

interface Props {
  title: ReactNode;
  children: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  /** The safe button's text. Say what it keeps when "Cancel" would be confusing. */
  cancelLabel?: string;
  pending?: boolean;
  error?: unknown;
}

/**
 * An inline confirmation for a consequential action. Focus lands on the safe button, Escape
 * cancels, and the text says what will happen before anything does. Hide the button that opens it rather
 * than remove it: it gets the focus back when the panel closes.
 */
export function ConfirmPanel({
  title,
  children,
  confirmLabel,
  onConfirm,
  onCancel,
  cancelLabel = 'Cancel',
  pending = false,
  error,
}: Props) {
  const titleId = useId();
  const textId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // Read before the page changes: hiding the opener takes the focus off it, though not in jsdom.
  const [opener] = useState(() => document.activeElement);
  useLayoutEffect(() => {
    // Focus the safe button, and give focus back to whatever opened the panel when it closes.
    const panel = panelRef.current!;
    cancelRef.current?.focus();
    return () => passFocusOn(panel, () => opener);
  }, [opener]);

  return (
    <div
      ref={panelRef}
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={textId}
      onKeyDown={(e) => e.key === 'Escape' && !pending && onCancel()}
      className="border-line bg-surface-raised rounded-card space-y-3 border p-4"
    >
      <h3 id={titleId} className="font-semibold">
        {title}
      </h3>
      <div id={textId} className="space-y-2 text-sm">
        {children}
      </div>
      {error !== undefined && error !== null && <ErrorState error={error} />}
      <div className="flex flex-col gap-2 sm:flex-row">
        <button
          type="button"
          ref={cancelRef}
          className="btn btn-secondary"
          {...whileSaving(pending, onCancel)}
        >
          {cancelLabel}
        </button>
        <button type="button" className="btn btn-primary" {...whileSaving(pending, onConfirm)}>
          {confirmLabel}
        </button>
      </div>
    </div>
  );
}
