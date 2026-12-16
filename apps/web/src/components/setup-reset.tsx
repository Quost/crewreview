import { useState } from "react";
import { api } from "../api.ts";
import { useAction } from "../data/action.ts";
import { useResource } from "../data/resource.ts";
import { useT } from "../i18n.ts";
import { Card } from "./card.tsx";
import { ConfirmDialog } from "./dialog.tsx";
import { ErrorState, Skeleton } from "./states.tsx";

type Scope = "review" | "all";
interface PlanView {
  plan: { changes: { key: string; from: unknown; to: unknown }[] };
}

const said = (v: unknown) => (v === null || v === undefined ? "-" : Array.isArray(v) ? v.join(", ") : String(v));

/** What a reset of this scope would change, shown before it writes anything; a copy is kept and can be put back. */
function Confirm({ scope, onClose }: { scope: Scope; onClose: () => void }) {
  const t = useT();
  const [key] = useState(() => `reset-plan-${scope}-${Date.now()}`);
  const plan = useResource<PlanView>(key, () => api.post<PlanView>("/api/reset", { scope }));
  const apply = useAction(
    async () => {
      await api.post("/api/reset", { scope, confirm: true });
    },
    { success: t.t("web.setupReset.done"), invalidate: ["/api/settings", "/api/lenses", "/api/skills", "/api/reset"] },
  );
  const changes = plan.data?.plan.changes;
  return (
    <ConfirmDialog
      title={t.t(`web.setupReset.title.${scope}`)}
      confirm={t.t("web.setupReset.apply")}
      keep={t.t("web.lenses.keep")}
      danger={scope === "all"}
      onConfirm={async () => {
        if (!changes?.length) return onClose();
        if ((await apply.run()) !== undefined) onClose();
      }}
      onCancel={onClose}
    >
      {plan.error !== undefined && !changes ? (
        <ErrorState error={plan.error} onRetry={() => void plan.reload()} />
      ) : !changes ? (
        <Skeleton lines={3} />
      ) : changes.length === 0 ? (
        <p>{t.t("web.reset.none")}</p>
      ) : (
        <>
          <p>{t.t("web.lenses.resetBody")}</p>
          <ul className="reset-list">
            {changes.map((c) => (
              <li key={c.key}>{c.key.startsWith("lens:") ? t.t("web.lenses.resetRemoves", { id: c.key.slice(5) }) : t.t("web.reset.change", { name: c.key, from: said(c.from), to: said(c.to) })}</li>
            ))}
          </ul>
        </>
      )}
    </ConfirmDialog>
  );
}

/** "Back to the recommended setup" for the review settings or everything, and putting the last copy back. */
export function SetupReset() {
  const t = useT();
  const [asking, setAsking] = useState<Scope | undefined>();
  const backup = useResource<{ backup: string | null }>("/api/reset/backup");
  const undo = useAction(
    async () => {
      await api.post("/api/reset/undo");
    },
    { success: t.t("web.setupReset.undone"), invalidate: ["/api/settings", "/api/lenses", "/api/skills", "/api/reset"] },
  );
  return (
    <Card title={t.t("web.setupReset.card")}>
      <p className="muted small">{t.t("web.setupReset.intro")}</p>
      <div className="row">
        <button type="button" onClick={() => setAsking("review")}>
          {t.t("web.setupReset.review")}
        </button>
        <button type="button" className="danger" onClick={() => setAsking("all")}>
          {t.t("web.setupReset.all")}
        </button>
        {backup.data?.backup && (
          <button type="button" disabled={undo.busy || !!undo.blocked} title={undo.blocked} onClick={() => void undo.run()}>
            {t.t("web.setupReset.undo")}
          </button>
        )}
      </div>
      {backup.data?.backup && <p className="muted small mono">{t.t("web.setupReset.lastCopy", { path: backup.data.backup })}</p>}
      {asking && <Confirm scope={asking} onClose={() => setAsking(undefined)} />}
    </Card>
  );
}
