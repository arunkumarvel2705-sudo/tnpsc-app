import { describe, expect, it } from "vitest";
import { partOf } from "./mock";
import { partQuotas, pickMiniMock } from "./minimock";
import type { AnswerGiven, ContentBundle, Question } from "./types";

// Invented placeholder questions only: 30 Tamil, 30 GS, 10 Aptitude across two papers.
const q = (id: string, unitId: string, extra: Partial<Question> = {}): Question => ({
  id, paperId: id.startsWith("x") ? "p_2024" : "p_2025", n: Number(id.replace(/\D/g, "")), section: unitId.includes(".ta.") ? "tamil" : "gs_apt",
  unitId, topicId: `${unitId}.t`, accepted: ["A"], keyStatus: "final", status: "active",
  source: { exam: "syn", year: 2025, paper: "p", qNo: 1, pdfRef: "x.pdf", page: 1 }, ...extra,
});
const range = (prefix: string, n: number, unitId: string) => Array.from({ length: n }, (_, i) => q(`${prefix}${i + 1}`, unitId));
const bundle = (extra: Question[] = []): ContentBundle => ({
  version: "t", builtAt: "x",
  papers: [{ id: "p_2025", title: "P", date: "2025-01-01", sections: [] }, { id: "p_2024", title: "P", date: "2024-01-01", sections: [] }],
  units: [],
  questions: [...range("t", 30, "ccse4.ta.u1"), ...range("g", 30, "ccse4.gs.u4"), ...range("a", 10, "ccse4.apt.u1"), ...extra],
});
const seen = (id: string): AnswerGiven => ({
  type: "answer", eventId: `e-${id}`, deviceId: "d", at: "2026-11-01T10:00:00Z", schemaVersion: 1, sessionId: "s",
  questionId: id, chosen: "A", confidence: "sure", timeMs: 1, mode: "practice", contentVersion: "t",
});

describe("partQuotas", () => {
  it("scales the 100/75/25 paper and always adds up", () => {
    expect(partQuotas(20)).toEqual({ A: 10, GS: 8, APT: 2 });
    expect(partQuotas(50)).toEqual({ A: 25, GS: 19, APT: 6 });
    expect(partQuotas(200)).toEqual({ A: 100, GS: 75, APT: 25 });
    for (let n = 1; n <= 60; n++) {
      const x = partQuotas(n);
      expect(x.A + x.GS + x.APT).toBe(n);
    }
  });
});

describe("pickMiniMock", () => {
  const partsOf = (b: ContentBundle, ids: string[]) => {
    const byId = new Map(b.questions.map((x) => [x.id, x]));
    return ids.map((id) => partOf(byId.get(id)!));
  };

  it("serves the quota per part, in paper order: Tamil, then GS, then Aptitude", () => {
    const b = bundle();
    const ids = pickMiniMock(b, [], 20, "s1");
    expect(ids).toHaveLength(20);
    expect(new Set(ids).size).toBe(20);
    expect(partsOf(b, ids)).toEqual([...Array(10).fill("A"), ...Array(8).fill("GS"), ...Array(2).fill("APT")]);
  });

  it("is repeatable for a seed", () => {
    expect(pickMiniMock(bundle(), [], 20, "s1")).toEqual(pickMiniMock(bundle(), [], 20, "s1"));
    expect(pickMiniMock(bundle(), [], 20, "s1")).not.toEqual(pickMiniMock(bundle(), [], 20, "s2"));
  });

  it("serves questions never answered first, topping up with answered ones only when a part runs short", () => {
    const answered = [...range("g", 25, "x").map((x) => seen(x.id)), ...range("a", 9, "x").map((x) => seen(x.id))];
    const ids = pickMiniMock(bundle(), answered, 50, "s1"); // GS: 5 new of 19; Aptitude: 1 new of 6
    for (const id of ["g26", "g27", "g28", "g29", "g30", "a10"]) expect(ids).toContain(id);
    const gs = ids.filter((id) => id.startsWith("g"));
    expect(gs.slice(0, 5).sort()).toEqual(["g26", "g27", "g28", "g29", "g30"]); // new ones lead the part
    expect(gs).toHaveLength(19);
    expect(ids.filter((id) => id.startsWith("t")).every((id) => Number(id.slice(1)) <= 30)).toBe(true);
  });

  it("never serves figure or deleted questions, and gives what a short part has", () => {
    const b = bundle([q("a99", "ccse4.apt.u1", { figure: true }), q("a98", "ccse4.apt.u1", { status: "deleted" })]);
    const ids = pickMiniMock(b, [], 200, "s1");
    expect(ids).not.toContain("a99");
    expect(ids).not.toContain("a98");
    expect(ids).toHaveLength(30 + 30 + 10); // every part ran short of 100/75/25
  });
});
