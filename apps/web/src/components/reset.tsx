import { useT } from "../i18n.ts";
import { Dialog } from "./dialog.tsx";

/** One line of a reset: what it is called, what it is now, what it becomes. */
export interface ResetRow {
  label: string;
  from: string;
  to: string;
}

/** Asks before a reset fills a form with the recommended defaults, and lists exactly what would change. */
export function ResetDialog({ title, rows, onConfirm, onCancel }: { title: string; rows: ResetRow[]; onConfirm: () => void; onCancel: () => void }) {
  const t = useT();
  return (
    <Dialog
      title={title}
      onClose={onCancel}
      actions={
        rows.length ? (
          <>
            <button type="button" className="btn primary" onClick={onConfirm}>
              {t.t("web.reset.confirm")}
            </button>
            <button type="button" className="btn ghost" onClick={onCancel} data-autofocus>
              {t.t("web.reset.cancel")}
            </button>
          </>
        ) : (
          <button type="button" className="btn ghost" onClick={onCancel} data-autofocus>
            {t.t("web.reset.close")}
          </button>
        )
      }
    >
      {rows.length ? (
        <>
          <p>{t.t("web.reset.intro")}</p>
          <ul className="reset-list">
            {rows.map((r, i) => (
              <li key={`${r.label}-${i}`}>{t.t("web.reset.change", { name: r.label, from: r.from, to: r.to })}</li>
            ))}
          </ul>
        </>
      ) : (
        <p>{t.t("web.reset.none")}</p>
      )}
    </Dialog>
  );
}

/** The button that starts a reset. `what` names the part being reset, for a screen reader. */
export function ResetButton({ onClick, what }: { onClick: () => void; what: string }) {
  const t = useT();
  return (
    <button type="button" className="btn ghost sm" onClick={onClick} aria-label={t.t("web.reset.what", { what })}>
      {t.t("web.reset.button")}
    </button>
  );
}
