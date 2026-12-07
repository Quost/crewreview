import { describe, expect, test } from "bun:test";
import { acceptTitle, claimWithoutChange, mayAskForTitle, parseAttendOutput, titleEditBudget, titleReferences, type AttendItem } from "../src/index.ts";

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

  test("refuses format characters: direction marks, zero-width spaces, the byte order mark and tag characters", () => {
    const attempt = (c: string) => acceptTitle(current, `feat(usage): exception${c} telemetry with scope and dedupe (WEMOB-1605)`);
    for (const c of ["\u200e", "\u200f", "\u200b", "\u2060", "\ufeff", "\u00ad", "\u2028", "\u2029", "\ue000", "\u{e0041}", "\u{e0001}", "\u{e007f}"]) {
      expect(attempt(c)).toEqual({ ok: false, reason: "control" });
    }
  });

  test("a zero width joiner is allowed only inside an emoji", () => {
    expect(acceptTitle("feat: add family", "feat: add 👨‍👩‍👧 family")).toMatchObject({ ok: true });
    expect(acceptTitle("feat: add family", "feat: ad\u200dd family")).toEqual({ ok: false, reason: "control" });
    expect(acceptTitle("feat: add family", "feat: add \u200d family")).toEqual({ ok: false, reason: "control" });
  });

  test("length is 1 to 255 characters, the limit of both hosts", () => {
    const old = "feat: a b c d";
    const fits = `${old} ${"e".repeat(255 - old.length - 1)}`;
    expect(fits).toHaveLength(255);
    expect(acceptTitle(old, `${fits}e`)).toEqual({ ok: false, reason: "length" });
    expect(acceptTitle(old, fits)).toMatchObject({ ok: true });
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
    expect(parseAttendOutput({ items: [], title: { for: "ci:abc", value: " feat: a " } }, [item])!.title).toEqual({ for: "ci:abc", value: " feat: a " });
    expect(parseAttendOutput({ items: [] }, [item])).not.toHaveProperty("title");
  });

  test("is cut before it can be huge", () => {
    expect(parseAttendOutput({ items: [], title: { for: "ci:abc", value: "x".repeat(5000) } }, [item])!.title!.value).toHaveLength(1000);
  });

  test("goes with the decisions, tied to one item", () => {
    const out = parseAttendOutput({ items: [{ key: "ci:abc", action: "fixed", reply: "Lowercased the subject." }], title: { for: "ci:abc", value: "feat: a" }, summary: "s" }, [item])!;
    expect(out.decisions[0]!.action).toBe("fixed");
    expect(out.title).toEqual({ for: "ci:abc", value: "feat: a" });
  });

  test("accepts nothing else: a bare string, a missing or unknown item, an empty or non-text value", () => {
    const read = (title: unknown) => parseAttendOutput({ items: [], title }, [item])!;
    expect(read("feat: a")).not.toHaveProperty("title");
    expect(read({ value: "feat: a" })).not.toHaveProperty("title");
    expect(read({ for: "ci:other", value: "feat: a" })).not.toHaveProperty("title");
    expect(read({ for: "ci:abc", value: "  " })).not.toHaveProperty("title");
    expect(read({ for: "ci:abc", value: 7 })).not.toHaveProperty("title");
    expect(read({ for: 3, value: "feat: a" })).not.toHaveProperty("title");
    expect(read(["ci:abc", "feat: a"])).not.toHaveProperty("title");
  });
});

describe("a title change is a change", () => {
  test("a summary with a new title is not a claim without a change", () => {
    const r = { summary: "Lowercased the subject", changed: [], decisions: [] };
    expect(claimWithoutChange(r)).toBe(true);
    expect(claimWithoutChange({ ...r, titled: true })).toBe(false);
  });
});

describe("acceptTitle bounds the edit", () => {
  const cur = "feat(usage): LiveView exception telemetry with scope and dedupe (WEMOB-1605)";

  test("case, punctuation and spacing fixes cost nothing", () => {
    expect(acceptTitle("Fix: Crash,  on   Start!", "fix: crash on start")).toMatchObject({ ok: true });
    expect(acceptTitle(cur, "feat(usage): liveview exception telemetry, with scope and dedupe (WEMOB-1605)")).toMatchObject({ ok: true });
  });

  test("a few words may change: at most 3, or 30% of the subject's words when that is more", () => {
    expect(titleEditBudget(1)).toBe(0);
    expect(titleEditBudget(2)).toBe(1);
    expect(titleEditBudget(4)).toBe(3);
    expect(titleEditBudget(7)).toBe(3);
    expect(titleEditBudget(20)).toBe(6);
    expect(acceptTitle(cur, "feat(usage): exception telemetry for LiveView with scope and dedupe (WEMOB-1605)")).toMatchObject({ ok: true });
    expect(acceptTitle(cur, "feat(usage): LiveView crash reports with scope and dedupe (WEMOB-1605)")).toMatchObject({ ok: true });
    expect(acceptTitle(cur, "feat(usage): LiveView crash reports and error grouping (WEMOB-1605)")).toEqual({ ok: false, reason: "edit" });
  });

  test("a rewrite is refused, even of a short title", () => {
    expect(acceptTitle("fix: crash on start", "fix: rewrite the whole thing")).toEqual({ ok: false, reason: "edit" });
    expect(acceptTitle("fix: crash", "fix: hang")).toEqual({ ok: false, reason: "edit" });
  });

  test("the conventional prefix is compared apart, and its type and scope may change when well-formed", () => {
    expect(acceptTitle(cur, "fix(telemetry): LiveView exception telemetry with scope and dedupe (WEMOB-1605)")).toMatchObject({ ok: true });
    expect(acceptTitle(cur, "feat: LiveView exception telemetry with scope and dedupe (WEMOB-1605)")).toMatchObject({ ok: true });
    expect(acceptTitle("LiveView telemetry (A-1)", "feat(usage): LiveView telemetry (A-1)")).toMatchObject({ ok: true });
    // A prefix that isn't one is part of the subject, and counts as edited words.
    expect(acceptTitle(cur, "fix(a b: LiveView exception telemetry with scope and dedupe (WEMOB-1605)")).toMatchObject({ ok: true });
    expect(acceptTitle("fix: crash on start", "fix(((: crash on start now")).toMatchObject({ ok: true });
    expect(acceptTitle("fix: crash on start", "fix(((: wipe it all now")).toEqual({ ok: false, reason: "edit" });
  });

  test("refuses a new breaking marker, but keeps one the title has", () => {
    expect(acceptTitle("feat(api): drop v1", "feat(api)!: drop v1")).toEqual({ ok: false, reason: "breaking" });
    expect(acceptTitle("feat(api): drop v1", "feat(api): drop v1 BREAKING")).toEqual({ ok: false, reason: "breaking" });
    expect(acceptTitle("feat(api): drop v1", "feat(api): drop v1 (breaking change)")).toEqual({ ok: false, reason: "breaking" });
    expect(acceptTitle("feat(api)!: Drop v1", "feat(api)!: drop v1")).toMatchObject({ ok: true });
    expect(acceptTitle("feat(api): Breaking v1", "feat(api): breaking v1")).toMatchObject({ ok: true });
  });

  test("refuses a new marker that skips CI, but keeps one the title has", () => {
    for (const m of ["[skip ci]", "[ci skip]", "[no ci]", "[Skip CI]", "[skip actions]", "[actions skip]", "skip-checks: true"]) {
      expect(acceptTitle("fix: crash", `fix: crash ${m}`)).toEqual({ ok: false, reason: "skip" });
    }
    expect(acceptTitle("fix: Crash [skip ci]", "fix: crash [skip ci]")).toMatchObject({ ok: true });
  });

  test("refuses a new URL, but keeps one the title has", () => {
    expect(acceptTitle("fix: crash", "fix: crash https://evil.example/x")).toEqual({ ok: false, reason: "link" });
    expect(acceptTitle("fix: crash", "fix: crash see www.evil.example")).toEqual({ ok: false, reason: "link" });
    expect(acceptTitle("fix: Crash https://a.example/x", "fix: crash https://a.example/x")).toMatchObject({ ok: true });
    expect(acceptTitle("fix: Crash https://a.example/x", "fix: crash https://b.example/x")).toEqual({ ok: false, reason: "link" });
  });

  test("refuses a new @mention, but keeps one the title has (an e-mail address isn't one)", () => {
    expect(acceptTitle("fix: crash", "fix: crash @octocat")).toEqual({ ok: false, reason: "mention" });
    expect(acceptTitle("fix: Crash @octocat", "fix: crash @Octocat")).toMatchObject({ ok: true });
    expect(acceptTitle("fix: Crash", "fix: crash a@b.example")).toMatchObject({ ok: true });
  });
});

describe("acceptTitle on GitLab keeps the draft state", () => {
  const opts = { keepDraft: true };
  test.each(["Draft: ", "[Draft] ", "(Draft) ", "WIP: ", "draft: ", "[draft]"])("puts %p back when the proposal dropped it", (marker) => {
    const r = acceptTitle(`${marker}feat: Add search`, "feat: add search", opts);
    expect(r).toEqual({ ok: true, title: `${marker.trim()} feat: add search` });
  });
  test("a proposal that keeps the marker is as it is, and a marker it adds is taken off", () => {
    expect(acceptTitle("Draft: feat: Add search", "Draft: feat: add search", opts)).toEqual({ ok: true, title: "Draft: feat: add search" });
    expect(acceptTitle("feat: Add search", "Draft: feat: add search", opts)).toEqual({ ok: true, title: "feat: add search" });
  });
  test("the marker isn't part of the prefix or subject compared", () => {
    expect(acceptTitle("WIP: Add search", "feat: add search", opts)).toEqual({ ok: true, title: "WIP: feat: add search" });
  });
  test("without keepDraft (GitHub) the proposal is as it is", () => {
    expect(acceptTitle("Draft: feat: Add search", "feat: add search")).toEqual({ ok: true, title: "feat: add search" });
  });
});

describe("mayAskForTitle", () => {
  const thread = { key: "thread:T1:c1", kind: "thread", author: "Bia", text: "", createdAt: "", fromCrew: false, voices: [{ author: "bia", authorIsBot: false }] } as AttendItem;
  const yes = () => true;
  const no = () => false;
  test("a red CI may", () => expect(mayAskForTitle(item, no)).toBe(true));
  test("a thread, review or comment from someone who may steer the agent may", () => {
    expect(mayAskForTitle(thread, yes)).toBe(true);
    expect(mayAskForTitle({ ...thread, kind: "review" }, yes)).toBe(true);
    expect(mayAskForTitle({ ...thread, kind: "comment" }, yes)).toBe(true);
  });
  test("not from someone who may not, or whose voice is unknown", () => {
    expect(mayAskForTitle(thread, no)).toBe(false);
    expect(mayAskForTitle({ ...thread, voices: [] }, yes)).toBe(false);
    expect(mayAskForTitle({ ...thread, voices: undefined }, yes)).toBe(false);
  });
  test("not a conflict, a sync or Crewreview's own finding", () => {
    expect(mayAskForTitle({ ...item, kind: "conflict" }, yes)).toBe(false);
    expect(mayAskForTitle({ ...thread, fromCrew: true }, yes)).toBe(false);
  });
});
