import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/**
 * A modal dialog: named by its title, focus moves in (to the element marked data-autofocus, else the first control),
 * Tab stays inside, Esc calls onClose, and focus goes back to where it was when it closes.
 */
export function Dialog({ title, onClose, children, actions }: { title: string; onClose: () => void; children: ReactNode; actions: ReactNode }) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const first = box.current?.querySelector<HTMLElement>("[data-autofocus]") ?? box.current?.querySelector<HTMLElement>(FOCUSABLE) ?? box.current;
    first?.focus();
    return () => before?.focus?.();
  }, []);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close.current();
      return;
    }
    if (e.key !== "Tab" || !box.current) return;
    const items = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    if (!items.length) return e.preventDefault();
    const [a, z] = [items[0]!, items[items.length - 1]!];
    if (e.shiftKey && (document.activeElement === a || !box.current.contains(document.activeElement))) (e.preventDefault(), z.focus());
    else if (!e.shiftKey && (document.activeElement === z || !box.current.contains(document.activeElement))) (e.preventDefault(), a.focus());
  };
  return createPortal(
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close.current()}>
      <div ref={box} className="dialog" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} tabIndex={-1} onKeyDown={onKeyDown}>
        <h2 id={`${id}-title`}>{title}</h2>
        <div className="dialog-body">{children}</div>
        <div className="row dialog-actions">{actions}</div>
      </div>
    </div>,
    document.body,
  );
}

/** Asks before something that can't be undone: what will happen, the action, and a way out (focused first). */
export function ConfirmDialog({ title, children, confirm, keep, danger, onConfirm, onCancel }: { title: string; children: ReactNode; confirm: string; keep: string; danger?: boolean; onConfirm: () => void; onCancel: () => void }) {
  return (
    <Dialog
      title={title}
      onClose={onCancel}
      actions={
        <>
          <button type="button" className={`btn ${danger ? "danger" : "primary"}`} onClick={onConfirm}>
            {confirm}
          </button>
          <button type="button" className="btn ghost" onClick={onCancel} data-autofocus>
            {keep}
          </button>
        </>
      }
    >
      <p>{children}</p>
    </Dialog>
  );
}
