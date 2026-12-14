import { useEffect, useId, useRef, useState } from "react";
import { useT } from "./i18n.ts";
import { Dialog } from "./components/dialog.tsx";
import { Pill } from "./components/pill.tsx";

/** What a form tells the guard: whether it has unsaved changes, what to call it, and how to save or drop them. */
export interface GuardOptions {
  /** What the dialog calls this form ("Settings", "Team"…). */
  label: string;
  /** Saves the draft. Resolves false when it could not (the user stays). */
  save: () => Promise<boolean>;
  /** Puts the draft back to what is saved. */
  discard: () => void;
}

interface Entry extends GuardOptions {
  dirty: boolean;
}

/** Every form on screen, by id. Forms come and go with their page, so an entry lives as long as its component. */
const entries = new Map<string, () => Entry>();

const unsaved = (): Entry[] => [...entries.values()].map((get) => get()).filter((e) => e.dirty);

/**
 * Guards a form's draft. While `dirty`, closing or reloading the tab asks the browser to confirm (beforeunload), and
 * going to another page of the dashboard asks with a dialog (see useRouteGuard). A form that saves on every change has
 * nothing to guard and doesn't call this.
 */
export function useUnsavedGuard(dirty: boolean, options: GuardOptions): void {
  const id = useId();
  const latest = useRef<Entry>({ ...options, dirty });
  latest.current = { ...options, dirty };
  useEffect(() => {
    entries.set(id, () => latest.current);
    return () => void entries.delete(id);
  }, [id]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      // Older browsers need a value; the text is never shown.
      e.returnValue = "";
    };
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  }, [dirty]);
}

/** The small "unsaved changes" mark that goes next to a form's Save button. Always rendered, so a screen reader hears it appear. */
export function UnsavedBadge({ dirty }: { dirty: boolean }) {
  const t = useT();
  return <span role="status">{dirty && <Pill tone="warn">{t.t("web.unsaved.badge")}</Pill>}</span>;
}

/**
 * The app's route change (the address hash). Call `go` with the page being left for; when a form has unsaved changes
 * it returns false and the dialog this hook returns takes over.
 */
export function useRouteGuard(navigate: (hash: string) => void) {
  const [pending, setPending] = useState<{ hash: string; labels: string[] } | undefined>();
  const [failed, setFailed] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  // Set just before leaving on purpose, so the hash change that follows isn't asked about again.
  const allow = useRef(false);

  /** True when the change may go on. Otherwise the address is put back and the dialog opens. */
  const check = (oldURL: string, newHash: string): boolean => {
    if (allow.current) {
      allow.current = false;
      return true;
    }
    const open = unsaved();
    if (!open.length) return true;
    // A hash change can't be cancelled, so the address goes back without adding a history entry.
    history.replaceState(null, "", oldURL);
    setFailed(undefined);
    setPending({ hash: newHash, labels: open.map((e) => e.label) });
    return false;
  };

  const leave = () => {
    const to = pending?.hash;
    setPending(undefined);
    if (to === undefined) return;
    allow.current = true;
    navigate(to);
  };

  const dialog = pending && (
    <UnsavedDialog
      labels={pending.labels}
      busy={busy}
      failed={failed}
      onStay={() => setPending(undefined)}
      onDiscard={() => {
        for (const e of unsaved()) e.discard();
        leave();
      }}
      onSave={async () => {
        setBusy(true);
        setFailed(undefined);
        try {
          for (const e of unsaved()) {
            if (!(await e.save().catch(() => false))) return setFailed(e.label);
          }
          leave();
        } finally {
          setBusy(false);
        }
      }}
    />
  );
  return { check, dialog };
}

function UnsavedDialog({ labels, busy, failed, onStay, onDiscard, onSave }: { labels: string[]; busy: boolean; failed?: string; onStay: () => void; onDiscard: () => void; onSave: () => void }) {
  const t = useT();
  return (
    <Dialog
      title={t.t("web.unsaved.title")}
      onClose={onStay}
      actions={
        <>
          <button type="button" className="btn primary" onClick={onSave} disabled={busy}>
            {t.t("web.unsaved.save")}
          </button>
          <button type="button" className="btn ghost danger" onClick={onDiscard} disabled={busy}>
            {t.t("web.unsaved.discard")}
          </button>
          <button type="button" className="btn ghost" onClick={onStay} data-autofocus>
            {t.t("web.unsaved.stay")}
          </button>
        </>
      }
    >
      <p>{t.t("web.unsaved.body")}</p>
      <ul>
        {labels.map((l, i) => (
          <li key={`${l}-${i}`}>{l}</li>
        ))}
      </ul>
      {failed && <p className="notice bad">{t.t("web.unsaved.failed", { name: failed })}</p>}
    </Dialog>
  );
}
