import { describe, expect, test } from "nsh/test";
import { type Brief, briefItems, briefLabel, briefStart, briefUnread } from "./briefing";

const L = (en: string) => en;
const ev = (id: string, ts: string, brief?: Brief) => ({ id, ts, kind: "notice", text: id, from: "lead@x", ...(brief ? { brief } : {}) });
const items = briefItems([ev("c", "3", { tag: "asked" }), ev("a", "1", { tag: "decide" }), ev("x", "2"), ev("b", "2", { tag: "flag", reason: "risk", why: "w" })]);

describe("briefing", () => {
  test("only briefed events, oldest first", () => expect(items.map((e) => e.id)).toEqual(["a", "b", "c"]));
  test("resumes at the first unread, else at the cursor", () => {
    expect(briefStart(items, { through: "1", ids: [] })).toBe(1);
    expect(briefUnread(items, { through: "1", ids: [] }).length).toBe(2);
    expect(briefStart(items, { through: "9", ids: [] }, "b")).toBe(1);
    expect(briefStart(items, { through: "9", ids: [] })).toBe(2);
  });
  test("labels", () => {
    expect(briefLabel({ tag: "asked" }, L)).toBe("You asked");
    expect(briefLabel({ tag: "decide" }, L)).toBe("Your call");
    expect(briefLabel({ tag: "flag", reason: "milestone" }, L)).toBe("Milestone");
  });
});
