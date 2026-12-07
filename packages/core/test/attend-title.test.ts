import { describe, expect, test } from "bun:test";
import { acceptTitle, claimWithoutChange, parseAttendOutput, titleReferences, type AttendItem } from "../src/index.ts";

const current = "feat(usage): LiveView exception telemetry with scope and dedupe (WEMOB-1605)";
const item = { key: "ci:abc", kind: "ci", author: "", text: "", createdAt: "", fromCrew: false } as AttendItem;

describe("acceptTitle", () => {
  test("accepts a new title that keeps the ticket key, and trims it", () => {
    const r = acceptTitle(current, "  feat(usage): exception telemetry for LiveView with scope and dedupe (WEMOB-1605)\t");
    expect(r).toEqual({ ok: true, title: "feat(usage): exception telemetry for LiveView with scope and dedupe (WEMOB-1605)" });
  });

  test("a change of case alone is a change", () => {
    expect(acceptTitle("feat: Add search", "feat: add search")).toEqual({ ok: true, title: "feat: add search" });
  });

  test("refuses empty, multi-line and control characters", () => {
    expect(acceptTitle(current, "   ")).toEqual({ ok: false, reason: "empty" });
    expect(acceptTitle(current, "feat: a\nWEMOB-1605")).toEqual({ ok: false, reason: "multiline" });
    expect(acceptTitle(current, "feat: a\u0007 (WEMOB-1605)")).toEqual({ ok: false, reason: "control" });
    expect(acceptTitle(current, "feat: a\u202e (WEMOB-1605)")).toEqual({ ok: false, reason: "control" });
  });

  test("length is 1 to 256 characters", () => {
    const long = `feat: ${"x".repeat(251)}`;
    expect(long.length).toBe(257);
    expect(acceptTitle("old", long)).toEqual({ ok: false, reason: "length" });
    expect(acceptTitle("old", long.slice(1))).toMatchObject({ ok: true });
  });

  test("refuses the same title, compared after trimming", () => {
    expect(acceptTitle(current, `${current} `)).toEqual({ ok: false, reason: "same" });
  });

  test("keeps every ticket key and #123 reference of the current title", () => {
    expect(acceptTitle(current, "feat(usage): exception telemetry")).toEqual({ ok: false, reason: "refs", missing: ["WEMOB-1605"] });
    expect(acceptTitle("fix: crash (ABC-1, DEF-22) #12 #13", "fix: crash (ABC-1) #12")).toEqual({ ok: false, reason: "refs", missing: ["DEF-22", "#13"] });
    expect(acceptTitle("fix: crash (ABC-1) #12", "fix: crash again (ABC-1) #12 #99")).toMatchObject({ ok: true });
    // A longer key or number is another reference, not the same one.
    expect(acceptTitle("fix: crash ABC-1", "fix: crash XABC-1")).toMatchObject({ ok: false, reason: "refs" });
    expect(acceptTitle("fix: crash #12", "fix: crash #123")).toMatchObject({ ok: false, reason: "refs" });
  });

  test("a title with no references can change freely", () => {
    expect(acceptTitle("Add search", "feat: add search")).toMatchObject({ ok: true });
  });

  test("titleReferences lists each reference once", () => {
    expect(titleReferences("feat: a (WEMOB-1605) WEMOB-1605 #4 #4 utf-8")).toEqual(["WEMOB-1605", "#4"]);
  });
});

describe("the title in the attendant's answer", () => {
  test("is read as written, only when it is text", () => {
    expect(parseAttendOutput({ items: [], title: " feat: a " }, [])!.title).toBe(" feat: a ");
    expect(parseAttendOutput({ items: [], title: "  " }, [])!.title).toBeUndefined();
    expect(parseAttendOutput({ items: [], title: 7 }, [])!.title).toBeUndefined();
    expect(parseAttendOutput({ items: [] }, [])).not.toHaveProperty("title");
  });

  test("is cut before it can be huge", () => {
    expect(parseAttendOutput({ items: [], title: "x".repeat(5000) }, [])!.title).toHaveLength(1000);
  });

  test("goes with the decisions", () => {
    const out = parseAttendOutput({ items: [{ key: "ci:abc", action: "fixed", reply: "Lowercased the subject." }], title: "feat: a", summary: "s" }, [item])!;
    expect(out.decisions[0]!.action).toBe("fixed");
    expect(out.title).toBe("feat: a");
  });
});

describe("a title change is a change", () => {
  test("a summary with a new title is not a claim without a change", () => {
    const r = { summary: "Lowercased the subject", changed: [], decisions: [] };
    expect(claimWithoutChange(r)).toBe(true);
    expect(claimWithoutChange({ ...r, titled: true })).toBe(false);
  });
});
