import { describe, expect, it } from "vitest";
import { buildLog } from "./events";
import { MARKS_PER_QUESTION, MOCK_SECONDS, hiddenQuestionCount, miniMockHistory, miniSessionId, miniSize, mockSeconds, mockHistory, mockPaperChoices, mockPaperId, mockReport, paperQuestionIds } from "./mock";
import type { AnswerGiven, Confidence, ContentBundle, ErrorTagged, LearningEvent, Option, Question } from "./types";

// Synthetic paper, no real exam text. 10 questions:
//   t1..t4 Tamil (units ta.u1, ta.u2), g1..g3 GS (gs.u1, gs.u2), a1..a3 Aptitude (apt.u1).
//   t4 is deleted; g3 is keyed ALL. Every other key is "A".
function q(id: string, n: number, section: Question["section"], unitId: string, extra: Partial<Question> = {}): Question {
  return {
    id, n, section, unitId, topicId: `${unitId}.k_x`, accepted: ["A"], keyStatus: "final", status: "active",
    paperId: "p1", source: { exam: "syn", year: 2025, paper: "p1", qNo: n, pdfRef: "x.pdf", page: 1 },
    ...extra,
  };
}

function bundle(overrides: Record<string, Partial<Question>> = {}): ContentBundle {
  const qs: Question[] = [
    q("t1", 1, "tamil", "ccse4.ta.u1"),
    q("t2", 2, "tamil", "ccse4.ta.u1"),
    q("t3", 3, "tamil", "ccse4.ta.u2"),
    q("t4", 4, "tamil", "ccse4.ta.u2", { status: "deleted" }),
    q("g1", 5, "gs_apt", "ccse4.gs.u2"),
    q("g2", 6, "gs_apt", "ccse4.gs.u1"),
    q("g3", 7, "gs_apt", "ccse4.gs.u1", { accepted: "ALL" }),
    q("a1", 8, "gs_apt", "ccse4.apt.u1"),
    q("a2", 9, "gs_apt", "ccse4.apt.u1"),
    q("a3", 10, "gs_apt", "ccse4.apt.u1"),
  ].map((x) => ({ ...x, ...(overrides[x.id] ?? {}) }));
  return {
    version: "syn-1", builtAt: "2026-01-01T00:00:00Z",
    papers: [{ id: "p1", title: "Synthetic", date: "2025-01-01", sections: [] }],
    // Deliberately not alphabetical: byUnit must follow this order.
    units: [
      { id: "ccse4.gs.u1", nameEn: "Science", nameTa: null, questions: 2 },
      { id: "ccse4.gs.u2", nameEn: "Geography", nameTa: null, questions: 1 },
      { id: "ccse4.apt.u1", nameEn: "Aptitude", nameTa: null, questions: 3 },
      { id: "ccse4.ta.u1", nameEn: "Grammar", nameTa: null, questions: 2 },
      { id: "ccse4.ta.u2", nameEn: "Vocabulary", nameTa: null, questions: 2 },
    ],
    questions: qs,
  };
}

let seq = 0;
function ans(questionId: string, chosen: Option, confidence: Confidence, opts: Partial<AnswerGiven> = {}): AnswerGiven {
  seq++;
  return {
    type: "answer", eventId: `e${String(seq).padStart(4, "0")}`, deviceId: "d", at: "2026-03-01T10:00:00.000Z", schemaVersion: 1,
    sessionId: "m1", questionId, chosen, confidence, timeMs: 1000, mode: "mock", contentVersion: "syn-1", ...opts,
  };
}

/** A typical mock m1: 8 of 10 answered. */
function mockOne(): AnswerGiven[] {
  return [
    ans("t1", "A", "sure"), // correct, sure
    ans("t2", "B", "sure"), // wrong, sure -> misconception
    ans("t3", "E", "guess"), // E: answered, wrong, confidence none
    ans("t4", "A", "sure"), // deleted: unscored
    ans("g1", "A", "guess"), // correct, guess
    ans("g3", "E", "none"), // ALL key: correct for marks
    ans("a1", "C", "guess"), // wrong, guess
    ans("a2", "A", "none"), // correct, no idea
    // g2, a3 unanswered
  ];
}

describe("mockReport", () => {
  it("scores 1.5 per correct with no negative marks, and leaves deleted questions out of maxMarks", () => {
    const r = mockReport(mockOne(), bundle(), "m1", "p1", 3_600_000);
    expect(MARKS_PER_QUESTION).toBe(1.5);
    expect(r.total).toBe(10);
    expect(r.unscored).toBe(1);
    expect(r.maxMarks).toBe(9 * 1.5);
    expect(r.correct).toBe(4); // t1, g1, g3 (ALL), a2
    expect(r.wrong).toBe(3); // t2, t3 (E), a1
    expect(r.marks).toBe(6); // 4 * 1.5, wrong answers cost nothing
    expect(r.answered).toBe(8); // E counts as answered; the deleted t4 was answered too
    expect(r.unanswered).toBe(2);
    expect(r.submittedAt).toBe("2026-03-01T10:00:00.000Z");
    expect(r.timeUsedMs).toBe(3_600_000);
    expect(r.sessionId).toBe("m1");
    expect(r.paperId).toBe("p1");
  });

  it("caps timeUsedMs at the 3-hour limit and passes 0 through", () => {
    expect(mockReport(mockOne(), bundle(), "m1", "p1", MOCK_SECONDS * 1000 + 5).timeUsedMs).toBe(MOCK_SECONDS * 1000);
    expect(mockReport(mockOne(), bundle(), "m1", "p1", 0).timeUsedMs).toBe(0);
  });

  it("counts an ALL-keyed question correct whatever was chosen, E included", () => {
    const r = mockReport([ans("g3", "D", "sure")], bundle(), "m1", "p1", 0);
    expect(r.correct).toBe(1);
    expect(r.marks).toBe(1.5);
    expect(r.misconceptionIds).toEqual([]);
  });

  it("treats E as answered and wrong, with confidence none", () => {
    const r = mockReport([ans("t1", "E", "sure")], bundle(), "m1", "p1", 0);
    expect(r.answered).toBe(1);
    expect(r.wrong).toBe(1);
    expect(r.confidence.none).toEqual({ correct: 0, wrong: 1 });
    expect(r.confidence.sure).toEqual({ correct: 0, wrong: 0 });
    expect(r.misconceptionIds).toEqual([]);
  });

  it("uses the latest answer per question within the session", () => {
    const log = [
      ans("t1", "B", "sure", { at: "2026-03-01T10:00:00.000Z" }),
      ans("t1", "A", "guess", { at: "2026-03-01T10:05:00.000Z" }),
      ans("t2", "A", "sure", { at: "2026-03-01T10:06:00.000Z" }),
      ans("t2", "C", "sure", { at: "2026-03-01T10:01:00.000Z" }), // earlier, loses
    ];
    const r = mockReport(log, bundle(), "m1", "p1", 0);
    expect(r.answered).toBe(2);
    expect(r.correct).toBe(2);
    expect(r.wrong).toBe(0);
    expect(r.confidence.guess.correct).toBe(1);
    expect(r.confidence.sure.correct).toBe(1);
    expect(r.submittedAt).toBe("2026-03-01T10:06:00.000Z");
  });

  it("counts only this session's mock answers", () => {
    const log: LearningEvent[] = [
      ans("t1", "A", "sure"),
      ans("t2", "A", "sure", { mode: "practice" }), // same session id, not a mock answer
      ans("t3", "A", "sure", { sessionId: "m2" }), // another mock
      ans("g1", "A", "sure", { sessionId: "p9", mode: "practice" }),
      ans("t1", "B", "sure", { sessionId: "m2", at: "2026-03-02T10:00:00.000Z" }), // later, other mock: ignored
      { type: "errorTag", eventId: "x1", deviceId: "d", at: "2026-03-01T11:00:00.000Z", schemaVersion: 1, sessionId: "m1",
        answerEventId: "e0001", questionId: "t1", reason: "careless" } satisfies ErrorTagged,
    ];
    const r = mockReport(log, bundle(), "m1", "p1", 0);
    expect(r.answered).toBe(1);
    expect(r.correct).toBe(1);
    expect(r.unanswered).toBe(9);
  });

  it("splits parts into Tamil, General Studies and Aptitude, in that order", () => {
    const r = mockReport(mockOne(), bundle(), "m1", "p1", 0);
    expect(r.parts.map((p) => [p.id, p.label])).toEqual([
      ["A", "Part A: Tamil"],
      ["GS", "Part B: General Studies"],
      ["APT", "Part B: Aptitude"],
    ]);
    const [a, gs, apt] = r.parts;
    expect(a).toMatchObject({ total: 3, answered: 3, correct: 1, marks: 1.5, maxMarks: 4.5 }); // t4 deleted
    expect(gs).toMatchObject({ total: 3, answered: 2, correct: 2, marks: 3, maxMarks: 4.5 });
    expect(apt).toMatchObject({ total: 3, answered: 2, correct: 1, marks: 1.5, maxMarks: 4.5 });
    expect(r.parts.reduce((s, p) => s + p.marks, 0)).toBe(r.marks);
    expect(r.parts.reduce((s, p) => s + p.maxMarks, 0)).toBe(r.maxMarks);
  });

  it("lists units in bundle.units order with names, unknown units last", () => {
    const b = bundle({ a3: { unitId: "ccse4.zz.u9" } });
    const r = mockReport(mockOne(), b, "m1", "p1", 0);
    expect(r.byUnit.map(({ answered: _a, ...u }) => u)).toEqual([
      { unitId: "ccse4.gs.u1", name: "Science", total: 2, correct: 1 },
      { unitId: "ccse4.gs.u2", name: "Geography", total: 1, correct: 1 },
      { unitId: "ccse4.apt.u1", name: "Aptitude", total: 2, correct: 1 },
      { unitId: "ccse4.ta.u1", name: "Grammar", total: 2, correct: 1 },
      { unitId: "ccse4.ta.u2", name: "Vocabulary", total: 1, correct: 0 }, // t4 deleted
      { unitId: "ccse4.zz.u9", name: "ccse4.zz.u9", total: 1, correct: 0 },
    ]);
    // answered counts only questions with an answer in the session (review fix: unattempted is not wrong)
    for (const u of r.byUnit) expect(u.answered).toBeLessThanOrEqual(u.total);
    const unanswered = mockReport([], b, "m1", "p1", 0);
    expect(unanswered.byUnit.every((u) => u.answered === 0)).toBe(true);
  });

  it("fills the confidence table and lists misconceptions in paper order", () => {
    const log = [...mockOne(), ans("a3", "D", "sure")];
    const r = mockReport(log, bundle(), "m1", "p1", 0);
    expect(r.confidence).toEqual({
      sure: { correct: 1, wrong: 2 }, // t1 | t2, a3
      guess: { correct: 1, wrong: 1 }, // g1 | a1
      none: { correct: 1, wrong: 1 }, // a2 | t3 (E); g3 (E on an ALL key) earns marks but is no evidence (review fix)
    });
    expect(r.misconceptionIds).toEqual(["t2", "a3"]);
  });

  it("an empty session is a zero report, not an error", () => {
    const r = mockReport([], bundle(), "nope", "p1", 0);
    expect(r).toMatchObject({ answered: 0, unanswered: 10, correct: 0, wrong: 0, marks: 0, maxMarks: 13.5, submittedAt: "" });
  });

  it("replays to a deep-equal report from the same log in any order (AT-C2)", () => {
    const log = mockOne();
    const once = mockReport(buildLog(log), bundle(), "m1", "p1", 1234);
    const again = mockReport(buildLog([...log].reverse()), bundle(), "m1", "p1", 1234);
    expect(again).toEqual(once);
    expect(mockReport(log, bundle(), "m1", "p1", 1234)).toEqual(once);
  });
});

describe("mockHistory", () => {
  const older = () => mockOne().map((e) => ({ ...e, eventId: `old-${e.eventId}`, sessionId: "m-old", at: "2026-02-01T09:00:00.000Z" }));
  const newer = () => [
    ans("t2", "A", "sure", { sessionId: "m-new", at: "2026-03-05T09:00:00.000Z" }),
    ans("g1", "B", "sure", { sessionId: "m-new", at: "2026-03-05T09:00:00.000Z" }),
  ];

  it("has one entry per mock session, newest first, ignoring practice", () => {
    const log = buildLog(older(), newer(), [ans("t1", "A", "sure", { sessionId: "p1", mode: "practice", at: "2026-04-01T00:00:00.000Z" })]);
    expect(mockHistory(log, bundle())).toEqual([
      { sessionId: "m-new", paperId: "p1", submittedAt: "2026-03-05T09:00:00.000Z", answered: 2, marks: 1.5, maxMarks: 13.5 },
      { sessionId: "m-old", paperId: "p1", submittedAt: "2026-02-01T09:00:00.000Z", answered: 8, marks: 6, maxMarks: 13.5 },
    ]);
  });

  it("is empty with no mocks", () => {
    expect(mockHistory([ans("t1", "A", "sure", { mode: "practice" })], bundle())).toEqual([]);
  });

  it("matches mockReport for each entry", () => {
    const log = buildLog(older(), newer());
    for (const h of mockHistory(log, bundle())) {
      const r = mockReport(log, bundle(), h.sessionId, "p1", 0);
      expect(h).toEqual({ sessionId: r.sessionId, paperId: r.paperId, submittedAt: r.submittedAt, answered: r.answered, marks: r.marks, maxMarks: r.maxMarks });
    }
  });

  it("re-scores old mocks under the current key (AT-C3 spirit)", () => {
    const log = buildLog(older());
    expect(mockHistory(log, bundle())[0].marks).toBe(6);
    // Key revised: t2's answer becomes B (the old mock chose B), a1 becomes ALL, and g1 is deleted.
    const revised = bundle({ t2: { accepted: ["B"] }, a1: { accepted: "ALL" }, g1: { status: "deleted" } });
    const [h] = mockHistory(log, revised);
    // correct: t1, t2, g3, a1, a2 = 5 (g1 no longer scored); deleted t4 and g1 leave maxMarks.
    expect(h.marks).toBe(7.5);
    expect(h.maxMarks).toBe(8 * 1.5);
    const r = mockReport(log, revised, "m-old", "p1", 0);
    expect(r.misconceptionIds).toEqual([]);
    expect(r.unscored).toBe(2);
  });

  it("replays deep-equal (AT-C2)", () => {
    const a = mockHistory(buildLog(older(), newer()), bundle());
    const b = mockHistory(buildLog(newer(), older().reverse()), bundle());
    expect(b).toEqual(a);
  });
});

// Two papers in one bundle, newest first: p2 (new, 4 questions, invented) before p1 (the 10 above).
function twoPapers(): ContentBundle {
  const b = bundle();
  const p2 = [
    q("n1", 1, "tamil", "ccse4.ta.u1", { paperId: "p2" }),
    q("n2", 2, "gs_apt", "ccse4.gs.u1", { paperId: "p2" }),
    q("n3", 3, "gs_apt", "ccse4.gs.u1", { paperId: "p2", accepted: "ALL" }),
    q("n4", 4, "gs_apt", "ccse4.apt.u1", { paperId: "p2" }),
  ];
  return {
    ...b,
    papers: [{ id: "p2", title: "Synthetic new", date: "2026-01-01", sections: [] }, ...b.papers],
    questions: [...p2, ...b.questions],
  };
}

describe("multi-paper bundles", () => {
  it("paperQuestionIds returns only that paper's questions, in bundle order", () => {
    const b = twoPapers();
    expect(paperQuestionIds(b, "p2")).toEqual(["n1", "n2", "n3", "n4"]);
    expect(paperQuestionIds(b, "p1")).toEqual(["t1", "t2", "t3", "t4", "g1", "g2", "g3", "a1", "a2", "a3"]);
    expect(paperQuestionIds(b, "zz")).toEqual([]);
  });

  it("mockReport counts and scores against the chosen paper only", () => {
    const b = twoPapers();
    const r = mockReport([ans("n1", "A", "sure"), ans("n3", "C", "guess"), ans("n4", "B", "sure")], b, "m1", "p2", 0);
    expect(r).toMatchObject({ total: 4, answered: 3, unanswered: 1, correct: 2, wrong: 1, marks: 3, maxMarks: 6, misconceptionIds: ["n4"] });
    // The other paper's report is untouched by these answers and keeps its own size.
    expect(mockReport(mockOne(), b, "m1", "p1", 0)).toEqual(mockReport(mockOne(), bundle(), "m1", "p1", 0));
  });

  it("mockPaperId takes the paper of the questions answered, the most common one if they disagree", () => {
    const b = twoPapers();
    expect(mockPaperId([ans("n1", "A", "sure"), ans("n2", "A", "sure")], b)).toBe("p2");
    expect(mockPaperId(mockOne(), b)).toBe("p1");
    expect(mockPaperId([ans("n1", "A", "sure"), ans("t1", "A", "sure"), ans("t2", "A", "sure")], b)).toBe("p1");
    // a question answered twice counts once
    expect(mockPaperId([ans("n1", "A", "sure"), ans("n1", "B", "sure"), ans("t1", "A", "sure")], b)).toBe("p2");
  });

  it("mockPaperId breaks ties by bundle order (newest first) and falls back to papers[0]", () => {
    const b = twoPapers();
    expect(mockPaperId([ans("t1", "A", "sure"), ans("n1", "A", "sure")], b)).toBe("p2");
    expect(mockPaperId([ans("gone", "A", "sure")], b)).toBe("p2");
    expect(mockPaperId([], { ...b, papers: [] })).toBe("");
  });

  it("mockHistory gives each session its own paper and scores it against that paper", () => {
    const b = twoPapers();
    const log = buildLog(
      mockOne().map((e) => ({ ...e, eventId: `a-${e.eventId}`, sessionId: "m-p1", at: "2026-02-01T09:00:00.000Z" })),
      [ans("n1", "A", "sure", { sessionId: "m-p2", at: "2026-03-01T09:00:00.000Z" }), ans("n2", "B", "guess", { sessionId: "m-p2", at: "2026-03-01T09:00:00.000Z" })],
    );
    expect(mockHistory(log, b)).toEqual([
      { sessionId: "m-p2", paperId: "p2", submittedAt: "2026-03-01T09:00:00.000Z", answered: 2, marks: 1.5, maxMarks: 6 },
      { sessionId: "m-p1", paperId: "p1", submittedAt: "2026-02-01T09:00:00.000Z", answered: 8, marks: 6, maxMarks: 13.5 },
    ]);
  });

  it("mockPaperChoices lists papers newest first with their size and latest mock", () => {
    const b = twoPapers();
    const h = (sessionId: string, paperId: string, submittedAt: string, marks: number) => ({ sessionId, paperId, submittedAt, answered: 1, marks, maxMarks: 6 });
    const history = [h("x3", "p2", "2026-03-03T00:00:00.000Z", 4.5), h("x2", "p2", "2026-03-02T00:00:00.000Z", 3), h("x1", "zz", "2026-03-01T00:00:00.000Z", 0)];
    expect(mockPaperChoices(b, history)).toEqual([
      { paperId: "p2", title: "Synthetic new", questions: 4, last: history[0] },
      { paperId: "p1", title: "Synthetic", questions: 10, last: null },
    ]);
    // order of the history list does not matter
    expect(mockPaperChoices(b, [...history].reverse())[0].last).toEqual(history[0]);
  });
});

describe("questions that need a figure are left out of the mock", () => {
  // a3 needs a diagram: not served, so the paper's mock has 9 questions, one of them (t4) deleted.
  const hiddenA3 = () => bundle({ a3: { figure: true } });

  it("paperQuestionIds skips them; hiddenQuestionCount counts them", () => {
    expect(paperQuestionIds(hiddenA3(), "p1")).toEqual(["t1", "t2", "t3", "t4", "g1", "g2", "g3", "a1", "a2"]);
    expect(hiddenQuestionCount(hiddenA3(), "p1")).toBe(1);
    expect(hiddenQuestionCount(bundle(), "p1")).toBe(0);
  });

  it("the report scores served questions only: maxMarks is 1.5 x served scorable questions", () => {
    const r = mockReport(mockOne(), hiddenA3(), "m1", "p1", 0);
    expect(r).toMatchObject({ total: 9, hidden: 1, unscored: 1, answered: 8, unanswered: 1, correct: 4, marks: 6, maxMarks: 8 * 1.5 });
    expect(r.parts.find((p) => p.id === "APT")).toMatchObject({ total: 2, maxMarks: 3 });
    expect(r.byUnit.find((u) => u.unitId === "ccse4.apt.u1")?.total).toBe(2);
    expect(mockReport(mockOne(), bundle(), "m1", "p1", 0).hidden).toBe(0);
  });

  it("an old mock that answered a now-hidden question is rescored without it", () => {
    const old = [...mockOne(), ans("a3", "A", "sure")];
    const r = mockReport(old, hiddenA3(), "m1", "p1", 0);
    expect(r).toMatchObject({ total: 9, answered: 8, correct: 4, marks: 6, maxMarks: 12 });
    expect(mockHistory(buildLog(old), hiddenA3())[0]).toMatchObject({ answered: 8, marks: 6, maxMarks: 12 });
  });

  it("the paper choice shows the served count", () => {
    expect(mockPaperChoices(hiddenA3(), [])[0].questions).toBe(9);
  });
});

describe("mini mocks", () => {
  const MINI = miniSessionId(5, "u1"); // "mini-5-u1"
  // A mini mock of 5 served questions across parts: t1, t2, g1, g2, a1. g2 left unanswered.
  const served = ["t1", "t2", "g1", "g2", "a1"];
  const miniLog = () => [
    ans("t1", "A", "sure", { sessionId: MINI }),
    ans("t2", "B", "sure", { sessionId: MINI }), // sure but wrong
    ans("g1", "A", "guess", { sessionId: MINI }),
    ans("a1", "C", "guess", { sessionId: MINI }),
  ];

  it("reads the size from the session id and gives the exam's pace", () => {
    expect(MINI).toBe("mini-5-u1");
    expect(miniSize(MINI)).toBe(5);
    expect(miniSize("m1")).toBeNull();
    expect(miniSize("1b2c-mini-5-x")).toBeNull();
    expect(mockSeconds("m1")).toBe(MOCK_SECONDS);
    expect(mockSeconds(miniSessionId(20, "x"))).toBe(20 * 54);
    expect(mockSeconds(miniSessionId(50, "x"))).toBe(45 * 60);
  });

  it("scores against the served questions right after submission", () => {
    const r = mockReport(miniLog(), bundle(), MINI, "", 10 * 60_000, served);
    expect(r.mini).toBe(true);
    expect(r.paperId).toBe("");
    expect(r.questionIds).toEqual(served);
    expect(r.total).toBe(5);
    expect(r.hidden).toBe(0);
    expect([r.answered, r.unanswered, r.correct, r.wrong]).toEqual([4, 1, 2, 2]);
    expect(r.maxMarks).toBe(5 * 1.5);
    expect(r.misconceptionIds).toEqual(["t2"]);
    expect(r.parts.map((p) => [p.id, p.total, p.answered])).toEqual([["A", 2, 2], ["GS", 2, 1], ["APT", 1, 1]]);
    expect(r.timeLimitMs).toBe(5 * 54_000);
    expect(r.timeUsedMs).toBe(5 * 54_000); // capped at the mini mock's own limit, not 3 hours
  });

  it("opened from history, keeps the totals from the session id though unanswered questions left no event", () => {
    const r = mockReport(miniLog(), bundle(), MINI, "", 0);
    expect(r.questionIds).toEqual(["t1", "t2", "g1", "a1"]);
    expect([r.total, r.answered, r.unanswered, r.correct]).toEqual([5, 4, 1, 2]);
    expect(r.maxMarks).toBe(5 * 1.5);
  });

  it("keeps mini mocks out of full-mock history and lists them on their own", () => {
    const log = [...mockOne(), ...miniLog().map((e) => ({ ...e, at: "2026-03-02T10:00:00.000Z" }))];
    expect(mockHistory(log, bundle()).map((h) => h.sessionId)).toEqual(["m1"]);
    expect(miniMockHistory(log, bundle())).toEqual([
      { sessionId: MINI, size: 5, submittedAt: "2026-03-02T10:00:00.000Z", answered: 4, correct: 2, marks: 3, maxMarks: 7.5 },
    ]);
    expect(miniMockHistory(mockOne(), bundle())).toEqual([]);
  });

  it("a full mock's report is unchanged by the new fields", () => {
    const r = mockReport(mockOne(), bundle(), "m1", "p1", 3_600_000);
    expect(r.mini).toBe(false);
    expect(r.questionIds).toEqual(paperQuestionIds(bundle(), "p1"));
    expect(r.timeLimitMs).toBe(MOCK_SECONDS * 1000);
  });
});
