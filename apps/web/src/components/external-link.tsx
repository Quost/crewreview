import type { ReactNode } from "react";
import { inDesktopApp } from "../api.ts";
import { useT } from "../i18n.ts";

/**
 * Opens a page on another site. In a browser it opens a new tab. In the desktop app a new window does nothing
 * (WebKitGTK), so the click navigates this window instead: the app's navigation handler sees an outside address,
 * opens it in the system browser and keeps this page where it is.
 */
export function ExternalLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  const t = useT();
  return (
    <a
      href={href}
      className={`ext-link${className ? ` ${className}` : ""}`}
      target="_blank"
      rel="noreferrer noopener"
      onClick={(e) => {
        if (!inDesktopApp() || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        if (!/^https?:\/\//i.test(href)) return;
        e.preventDefault();
        window.location.assign(href);
      }}
    >
      {children}
      <svg className="ext-icon" viewBox="0 0 16 16" width="0.8em" height="0.8em" aria-hidden="true" focusable="false">
        <path d="M9 2h5v5M14 2 7.5 8.5M12 9.5V13a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className="sr"> ({t.t("web.link.external")})</span>
    </a>
  );
}
