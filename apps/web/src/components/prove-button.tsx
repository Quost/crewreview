import { useEffect, useState } from "react";
import { api } from "../api.ts";
import { useT } from "../i18n.ts";
import { Pill } from "./pill.tsx";

/**
 * Proves an agent's locks with a real run: the button starts the proof, "proving…" shows while it runs (the list
 * updates when it ends), or the failed result. Where reviews need the proof (ACP and custom agents) it is offered until
 * it passes; with `any`, any agent not proven yet can be (the harnesses table), since a built-in one is trusted but not
 * yet shown to hold its lock.
 */
export function ProveButton({ h, any, write }: { h: { id: string; review?: string; proving?: boolean; capabilities?: { write: boolean }; conformance?: { readOnly?: string; writeScope?: string; at?: string } }; any?: boolean; write?: boolean }) {
  const t = useT();
  const [asked, setAsked] = useState(false);
  // The click shows "proving" at once; the list takes over from there and says when it ended.
  useEffect(() => {
    if (h.proving) setAsked(false);
  }, [h.proving]);
  useEffect(() => setAsked(false), [h.conformance?.at]);
  if (write) {
    // The write test, once the read-only one is recorded: a harness that failed it (or never ran it) can try again.
    if (!h.capabilities?.write || !h.conformance?.readOnly || h.conformance.writeScope === "pass") return null;
    if (h.proving || asked) return <Pill tone="live">{t.t("web.setup.proving")}</Pill>;
  } else {
    if (h.proving || asked) return <Pill tone="live">{t.t("web.setup.proving")}</Pill>;
    if (h.review === "failed-conformance") return <Pill tone="bad">{t.t("web.setup.proofFailed")}</Pill>;
    if (h.review !== "needs-conformance" && !(any && !h.conformance?.readOnly)) return null;
  }
  return (
    <button
      className="btn ghost sm"
      title={t.t("web.setup.proveHint")}
      onClick={() => {
        setAsked(true);
        api.post(`/api/harnesses/${h.id}/prove`).catch(() => setAsked(false));
      }}
    >
      {t.t(write ? "web.setup.proveWrite" : "web.setup.prove")}
    </button>
  );
}
