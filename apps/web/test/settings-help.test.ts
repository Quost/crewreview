import { expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";

const root = new URL("../../../", import.meta.url);
const page = readFileSync(new URL("apps/web/src/components/settings-card.tsx", root), "utf8");
const locales = readdirSync(new URL("packages/i18n/locales/", root)).filter((f) => f.endsWith(".json"));

test("every field of the settings form has a help text in every language", () => {
  const fields = [...page.matchAll(/\{ key: "([^"]+)", kind: [^}]*?help: t\.t\("web\.settings\.help\.(\w+)"\)/g)];
  const keys = [...page.matchAll(/\{ key: "([^"]+)", kind:/g)].map((m) => m[1]);
  expect(keys.length).toBeGreaterThan(15);
  // Each `{ key, kind, label }` line names its help, so none is left without one.
  expect(fields.map((m) => m[1])).toEqual(keys);
  expect(new Set(fields.map((m) => m[2])).size).toBe(keys.length);
  for (const file of locales) {
    const strings = JSON.parse(readFileSync(new URL(`packages/i18n/locales/${file}`, root), "utf8")) as Record<string, string>;
    for (const [, , name] of fields) {
      expect(strings[`web.settings.help.${name}`]?.trim().length, `${file}: ${name}`).toBeGreaterThan(20);
    }
  }
});
