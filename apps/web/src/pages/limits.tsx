import { useState } from "react";
import type { HarnessInfo, Limits } from "../api.ts";
import { Card, SectionHead } from "../components/card.tsx";
import { ExternalLink } from "../components/external-link.tsx";
import { Pill } from "../components/pill.tsx";
import { ProveButton } from "../components/prove-button.tsx";
import { UnprovenSwitch } from "../components/unproven.tsx";
import { GlobalStyle } from "../components/review-style.tsx";
import { SettingsCard, type ResetSignal } from "../components/settings-card.tsx";
import { SetupReset } from "../components/setup-reset.tsx";
import { ErrorState, Skeleton } from "../components/states.tsx";
import { useResource } from "../data/resource.ts";
import { useT } from "../i18n.ts";

function Check({ value }: { value?: string }) {
  const t = useT();
  if (value === "pass") return <Pill tone="ok">{t.t("doctor.verified")}</Pill>;
  if (value === "fail") return <Pill tone="bad">{t.t("doctor.failedCheck")}</Pill>;
  return <Pill>{t.t("doctor.untested")}</Pill>;
}

export function LimitsPage() {
  const t = useT();
  const agents = useResource<HarnessInfo[]>("/api/harnesses");
  const harnesses = agents.data;
  const limits = useResource<Limits>("/api/limits").data;
  // "Reset everything to recommended" on the settings below: each form fills its draft when this changes.
  const [resetAll, setResetAll] = useState<ResetSignal | undefined>();
  const u = limits?.usageToday;
  return (
    <>
      <SectionHead title={t.t("web.nav.limits")} />
      {u && (
        <div className="stats">
          <div className="stat">
            <span className="muted small">{t.t("web.limits.reviewsToday")}</span>
            <strong>{u.reviews}</strong>
          </div>
          <div className="stat">
            <span className="muted small">{t.t("web.limits.tokensToday")}</span>
            <strong>{(u.inputTokens + u.outputTokens).toLocaleString(t.locale)}</strong>
          </div>
          <div className="stat">
            <span className="muted small">{t.t("web.limits.costToday")}</span>
            <strong>US$ {u.costUsd.toFixed(2)}</strong>
          </div>
          {limits?.quota && (
            <div className="stat">
              <span className="muted small">{t.t("web.limits.runsToday")}</span>
              <strong>
                {limits.quota.runsToday}
                {limits.limits.dailyRuns ? <span className="muted small"> / {limits.limits.dailyRuns}</span> : null}
              </strong>
            </div>
          )}
        </div>
      )}
      <Card title={t.t("doctor.harnesses")}>
        {agents.error !== undefined && !harnesses ? (
          <ErrorState error={agents.error} onRetry={() => void agents.reload()} />
        ) : !harnesses ? (
          <Skeleton rows={4} />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t.t("doctor.col.harness")}</th>
                  <th>{t.t("doctor.col.version")}</th>
                  <th>{t.t("doctor.col.readOnly")}</th>
                  <th>{t.t("doctor.col.write")}</th>
                  <th>{t.t("doctor.col.cost")}</th>
                  <th>{t.t("doctor.col.login")}</th>
                </tr>
              </thead>
              <tbody>
                {harnesses.map((h) => (
                  <tr key={h.id}>
                    <td>
                      <strong>{h.name}</strong> <span className="muted small mono">{h.id}</span>
                    </td>
                    <td className="mono small">{h.installed ? (h.version ?? "?").replace(/\s*\(.*\)$/, "") : t.t("doctor.notInstalled")}</td>
                    <td>
                      {h.installed && (h.capabilities.readOnly === "enforced" ? <Check value={h.conformance?.readOnly} /> : <Pill tone="bad">{t.t("doctor.no")}</Pill>)} {h.installed && <ProveButton h={h} any />} {h.installed && <UnprovenSwitch h={h} />}
                    </td>
                    <td>{h.installed && (h.capabilities.write ? <><Check value={h.conformance?.writeScope} /> <ProveButton h={h} write /></> : <Pill>{t.t("doctor.no")}</Pill>)}</td>
                    <td>{h.capabilities.costReport ? t.t("doctor.yes") : t.t("doctor.no")}</td>
                    <td>
                      {h.pausedUntil && (
                        <Pill tone="warn">{t.t("web.limits.pausedUntil", { when: new Date(h.pausedUntil).toLocaleString(t.locale, { weekday: "short", hour: "2-digit", minute: "2-digit" }) })}</Pill>
                      )}{" "}
                      {h.installed && h.signIn?.state === "yes" && (
                        <Pill tone="ok">{h.signIn.expiresAt ? t.t("doctor.until", { date: new Date(h.signIn.expiresAt).toLocaleDateString(t.locale, { month: "short", day: "numeric" }) }) : t.t("doctor.yes")}</Pill>
                      )}
                      {h.installed && h.signIn?.state === "no" && (
                        <span title={h.loginCommand}>
                          <Pill tone="bad">{t.t("doctor.no")}</Pill> {h.loginCommand && <code className="small">{h.loginCommand}</code>}
                        </span>
                      )}
                      {!h.installed && (h.installCommand || h.signupUrl) && (
                        <span className="small">
                          {h.installCommand && <code className="small mono">{h.installCommand}</code>}{" "}
                          {h.signupUrl && (
                            <ExternalLink href={h.signupUrl}>{t.t("web.limits.getHarness")}</ExternalLink>
                          )}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="muted small">{t.t("web.limits.proveHint")}</p>
      </Card>
      <GlobalStyle resetAll={resetAll} />
      <SettingsCard resetAll={resetAll} onResetAll={(defaults) => setResetAll((r) => ({ n: (r?.n ?? 0) + 1, defaults }))} />
      <SetupReset />
    </>
  );
}
