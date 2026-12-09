import { describe, expect, test } from "bun:test";
import { downloadsDir, freeName, safeFileName, xdgDownloadDir } from "../src/save-download.ts";

describe("downloadsDir", () => {
  const home = "/home/ana";
  test("uses XDG_DOWNLOAD_DIR on Linux, with $HOME filled in", () => {
    expect(downloadsDir({ platform: "linux", home, userDirs: 'XDG_DESKTOP_DIR="$HOME/Desktop"\nXDG_DOWNLOAD_DIR="$HOME/Descargas"\n' })).toBe("/home/ana/Descargas");
    expect(downloadsDir({ platform: "linux", home, userDirs: 'XDG_DOWNLOAD_DIR="/data/dl"' })).toBe("/data/dl");
  });
  test("falls back to ~/Downloads without a usable line", () => {
    expect(downloadsDir({ platform: "linux", home })).toBe("/home/ana/Downloads");
    expect(downloadsDir({ platform: "linux", home, userDirs: "# nothing\n" })).toBe("/home/ana/Downloads");
    expect(downloadsDir({ platform: "linux", home, userDirs: 'XDG_DOWNLOAD_DIR="$HOME"' })).toBe("/home/ana/Downloads");
    expect(downloadsDir({ platform: "linux", home, userDirs: 'XDG_DOWNLOAD_DIR="relative/dir"' })).toBe("/home/ana/Downloads");
  });
  test("ignores XDG on macOS and Windows", () => {
    expect(downloadsDir({ platform: "darwin", home: "/Users/ana", userDirs: 'XDG_DOWNLOAD_DIR="/x"' })).toBe("/Users/ana/Downloads");
    expect(downloadsDir({ platform: "win32", home: "C:\\Users\\ana" })).toContain("Downloads");
  });
  test("xdgDownloadDir ignores commented lines", () => {
    expect(xdgDownloadDir('#XDG_DOWNLOAD_DIR="/nope"', "/h")).toBeUndefined();
  });
});

describe("freeName", () => {
  test("keeps a free name", () => expect(freeName("r.md", () => false)).toBe("r.md"));
  test("adds (2), (3) before the extension", () => {
    const taken = new Set(["r.md", "r (2).md"]);
    expect(freeName("r.md", (c) => taken.has(c))).toBe("r (3).md");
  });
  test("works without an extension", () => expect(freeName("r", (c) => c === "r")).toBe("r (2)"));
});

describe("safeFileName", () => {
  test("keeps only a name", () => {
    expect(safeFileName("../../etc/passwd")).toBe("-..-etc-passwd");
    expect(safeFileName("a/b.md")).toBe("a-b.md");
    expect(safeFileName("")).toBe("crewreview-report.md");
  });
});
