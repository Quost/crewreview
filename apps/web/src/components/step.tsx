import type { ReactNode } from "react";
import { useT } from "../i18n.ts";
import { Card } from "./card.tsx";
import { Badge } from "./pill.tsx";

/**
 * One numbered step of a guided page (Setup, Account): a check mark once it is done. With `badge`, it also says "Done"
 * or "To do" in words while `done` is known.
 */
export function Step({ n, title, done, badge, children, actions }: { n: number; title: string; done?: boolean; badge?: boolean; children: ReactNode; actions?: ReactNode }) {
  const t = useT();
  return (
    <Card
      className="step"
      title={
        <>
          <span className={`step-n ${done ? "done" : ""}`} aria-hidden="true">
            {done ? "✓" : n}
          </span>
          {title}
          {badge && done !== undefined && <Badge tone={done ? "ok" : "warn"}>{done ? t.t("web.setup.done") : t.t("web.setup.todo")}</Badge>}
        </>
      }
      actions={actions}
    >
      {children}
    </Card>
  );
}
