import { useSyncExternalStore } from "react";
import { toasts, type Toast } from "../data/toasts.ts";
import { useT } from "../i18n.ts";

/**
 * Where toasts show, at the bottom of the window, newest last. Errors are announced at once (role=alert) and stay until
 * dismissed; the rest are polite (role=status) and leave by themselves, held while the pointer or focus is on them.
 * Both live regions are always in the page, so a screen reader hears what lands in them.
 */
export function Toaster() {
  const t = useT();
  const list = useSyncExternalStore(toasts.subscribe, toasts.items);
  const item = (x: Toast) => (
    <div
      key={x.id}
      className={`toast ${x.tone}`}
      onMouseEnter={() => toasts.pause(x.id)}
      onMouseLeave={() => toasts.resume(x.id)}
      onFocus={() => toasts.pause(x.id)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && toasts.resume(x.id)}
    >
      <p>{x.text}</p>
      {x.action && (
        <button type="button" className="btn sm" onClick={() => toasts.act(x.id)}>
          {x.action.label}
        </button>
      )}
      <button type="button" className="btn ghost sm toast-close" aria-label={t.t("web.dismiss")} title={t.t("web.dismiss")} onClick={() => toasts.dismiss(x.id)}>
        <span aria-hidden="true">×</span>
      </button>
    </div>
  );
  return (
    <section className="toaster" aria-label={t.t("web.toasts")}>
      <div role="alert">{list.filter((x) => x.tone === "bad").map(item)}</div>
      <div role="status" aria-live="polite">
        {list.filter((x) => x.tone !== "bad").map(item)}
      </div>
    </section>
  );
}
