import { expect, test } from "bun:test";
import { headCovered, makeMarker, type HostReview } from "../src/index.ts";

const head = "e12c59a1";
const mark = (h = head) => `### Crewreview\n${makeMarker({ kind: "review", ref: h, version: "t" })}`;
const base = { head, me: "quost", canApprove: true };
const review = (author: string, state: HostReview["state"], h = head): HostReview => ({ author, state, body: mark(h) });

test("nothing from a crew on this head: not covered", () => {
  expect(headCovered({ ...base, posted: [] })).toBe(false);
  expect(headCovered({ ...base, posted: [review("gustavo", "commented", "old")] })).toBe(false);
  expect(headCovered({ ...base, posted: [{ author: "gustavo", state: "commented", body: "looks good" }] })).toBe(false);
});

test("my own review covers the head", () => {
  expect(headCovered({ ...base, posted: [review("Quost", "commented")] })).toBe(true);
});

test("a teammate's comment-only review leaves the head to me when I can approve", () => {
  expect(headCovered({ ...base, posted: [review("gustavo", "commented")] })).toBe(false);
});

test("a teammate's review that approved or requested changes covers the head", () => {
  expect(headCovered({ ...base, posted: [review("gustavo", "approved")] })).toBe(true);
  expect(headCovered({ ...base, posted: [review("gustavo", "changes_requested")] })).toBe(true);
});

test("when I can't approve, a teammate's review covers the head", () => {
  expect(headCovered({ ...base, canApprove: false, posted: [review("gustavo", "commented")] })).toBe(true);
});
