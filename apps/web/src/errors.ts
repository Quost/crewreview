import type { Translator } from "@crewreview/i18n";
import { ApiError, unreachable } from "./api.ts";

/** What went wrong, in one sentence: the daemon can't be reached, what it answered, or a generic line. */
export function errorText(t: Translator, err: unknown): string {
  if (unreachable(err)) return t.t("web.setup.unreachable");
  const why =
    err instanceof ApiError
      ? typeof err.body?.message === "string" && err.body.message
        ? err.body.message
        : err.message
      : err instanceof Error
        ? err.message
        : typeof err === "string"
          ? err
          : "";
  return why ? t.t("web.error.detail", { error: why }) : t.t("web.error.unknown");
}
