import { mkdir, open, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";

/** The line `XDG_DOWNLOAD_DIR="$HOME/Descargas"` of `~/.config/user-dirs.dirs`, with `$HOME` filled in. */
export function xdgDownloadDir(userDirs: string, home: string): string | undefined {
  const m = /^\s*XDG_DOWNLOAD_DIR\s*=\s*"([^"\n]+)"\s*$/m.exec(userDirs);
  if (!m) return undefined;
  const raw = m[1]!;
  const dir = raw === "$HOME" || raw === "$HOME/" ? home : raw.startsWith("$HOME/") ? posix.join(home, raw.slice(6)) : raw;
  // The file is the user's own, but a relative or home-less answer isn't a place to write to.
  return dir.startsWith("/") && dir !== "/" && dir !== home ? dir : undefined;
}

/** Where saved files go: the XDG Downloads folder on Linux, else ~/Downloads (macOS, Windows, and Linux without one). */
export function downloadsDir(o: { platform: string; home: string; userDirs?: string }): string {
  if (o.platform === "linux" && o.userDirs !== undefined) {
    const x = xdgDownloadDir(o.userDirs, o.home);
    if (x) return x;
  }
  // Joined the way the platform writes paths, not the way the machine running this does.
  return (o.platform === "win32" ? win32 : posix).join(o.home, "Downloads");
}

/** `name`, or `name (2)`, `name (3)`… before the extension, for the first one `taken` doesn't know. */
export function freeName(name: string, taken: (candidate: string) => boolean): string {
  if (!taken(name)) return name;
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let n = 2; ; n++) {
    const candidate = `${stem} (${n})${ext}`;
    if (!taken(candidate)) return candidate;
  }
}

/** A file name that is only a name: no folders, no control characters, not hidden. */
export function safeFileName(name: string): string {
  const clean = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").replace(/^\.+/, "").trim().slice(0, 120);
  return clean || "crewreview-report.md";
}

/** Write `text` into the Downloads folder without overwriting anything. Resolves to the absolute path. */
export async function saveToDownloads(name: string, text: string, env: Record<string, string | undefined> = process.env, platform = process.platform): Promise<string> {
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  const userDirs = platform === "linux" ? await readFile(join(env.XDG_CONFIG_HOME ?? join(home, ".config"), "user-dirs.dirs"), "utf8").catch(() => undefined) : undefined;
  const dir = downloadsDir({ platform, home, userDirs });
  await mkdir(dir, { recursive: true });
  const base = safeFileName(name);
  // "wx" fails if the file exists, so two saves at once can't take the same name.
  const tried = new Set<string>();
  for (let i = 0; i < 1000; i++) {
    const name = freeName(base, (c) => tried.has(c));
    try {
      const fh = await open(join(dir, name), "wx", 0o600);
      try {
        await fh.writeFile(text);
      } finally {
        await fh.close();
      }
      return join(dir, name);
    } catch (e: any) {
      if (e?.code !== "EEXIST") throw e;
      tried.add(name);
    }
  }
  throw new Error("no free file name");
}
