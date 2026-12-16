import { useState } from "react";
import { api } from "../api.ts";
import { useAction } from "../data/action.ts";
import { useResource } from "../data/resource.ts";
import { useT } from "../i18n.ts";
import { ConfirmDialog } from "./dialog.tsx";
import { Pill } from "./pill.tsx";

/**
 * Lets the person run an agent that hasn't passed the read-only proof, after a warning they confirm. Shown only where
 * the proof is missing or failed; an agent with no read-only lock never gets it. Once allowed, the agent carries a
 * red mark and a way to take it back.
 */
export function UnprovenSwitch({ h }: { h: { id: string; name: string; review?: string; unproven?: boolean } }) {
  const t = useT();
  const settings = useResource<{ values: Record<string, unknown> }>("/api/settings");
  const [asking, setAsking] = useState(false);
  const list = (settings.data?.values["harness.unproven"] as string[] | undefined) ?? [];
  const save = useAction(
    async (next: string[]) => {
      await api.patch("/api/settings", { values: { "harness.unproven": next } });
    },
    { invalidate: ["/api/settings", "/api/harnesses"] },
  );
  if (h.review !== "needs-conformance" && h.review !== "failed-conformance") return null;
  if (h.unproven) {
    return (
      <>
        <Pill tone="bad" title={t.t("web.unproven.markHint")}>
          {t.t("web.unproven.mark")}
        </Pill>{" "}
        <button type="button" className="btn ghost sm" disabled={save.busy || !!save.blocked} onClick={() => void save.run(list.filter((x) => x !== h.id))}>
          {t.t("web.unproven.revoke")}
        </button>
      </>
    );
  }
  return (
    <>
      <button type="button" className="btn ghost sm danger" disabled={save.busy || !!save.blocked || !settings.data} onClick={() => setAsking(true)}>
        {t.t("web.unproven.allow")}
      </button>
      {asking && (
        <ConfirmDialog
          title={t.t("web.unproven.title", { name: h.name })}
          confirm={t.t("web.unproven.confirm")}
          keep={t.t("web.unproven.keep")}
          danger
          onConfirm={() => {
            setAsking(false);
            void save.run([...list, h.id]);
          }}
          onCancel={() => setAsking(false)}
        >
          <p>
            <strong>{t.t(h.review === "failed-conformance" ? "web.unproven.failed" : "web.unproven.missing", { name: h.name })}</strong>
          </p>
          <p>{t.t("web.unproven.risk")}</p>
          <p>{t.t("web.unproven.limits")}</p>
        </ConfirmDialog>
      )}
    </>
  );
}
