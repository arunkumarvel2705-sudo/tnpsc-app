// core/mock — a finished full mock -> its report; the event log -> mock history. (Agent: mock-report)
// Contract is fixed; implement the bodies. Tests: AT-U6 (report side) and the rules below.
//
// A mock is one paper sat under exam conditions: every question of the paper, options A–E, a 3-hour
// timer, no answers revealed until submission. Its answers are AnswerGiven events with mode "mock" and
// the mock's id as sessionId, recorded together at submission (the shell does this).
//
// Report rules (per mock session; latest answer per question within the session):
//   marks       : TNPSC Group 4 scoring, MARKS_PER_QUESTION per correct answer, no negative marking.
//                 Correctness is scoring.outcome against the CURRENT key (an ALL key is correct for marks).
//   unscored    : questions TNPSC deleted; excluded from maxMarks (maxMarks = scorable questions * 1.5).
//   unanswered  : questions in the paper with no answer in the session (E counts as answered).
//   parts       : "tamil" section -> "Part A: Tamil"; gs_apt questions whose unitId starts "ccse4.apt"
//                 -> "Part B: Aptitude"; other gs_apt -> "Part B: General Studies". Order: A, GS, Apt.
//   byUnit      : every unitId present among the paper's questions, in bundle.units order, unknown last.
//   confidence  : counts of correct / wrong for each of sure, guess, none (effectiveConfidence; E = none),
//                 using scoring.learningOutcome: an ALL-keyed question earns marks but is no evidence of
//                 knowing, so it is left out of this table and of misconceptionIds (matches the engine).
//   misconceptionIds : wrong while sure, by question id.
//   timeUsedMs  : passed in by the caller (submission time minus start, capped at MOCK_SECONDS).
// History: one entry per mock session in the log, newest first, with marks recomputed under the
// current key (so a key revision updates old mocks too).
// Papers: a bundle holds every paper of one exam path (newest first). A mock is always one paper, and
// every count above is against that paper's questions only (paperQuestionIds). Answer events carry no
// paper id (the event format is fixed), so history derives each session's paper from the paperId of
// the questions it answered (mockPaperId).
// Hidden questions: a question that needs a figure (content.isServable false) is not served, so it is not
// part of the mock at all: total, maxMarks, parts and units count served questions only, and `hidden`
// says how many were left out so the report can say so. Old mocks are rescored the same way.
import { isServable } from "./content";
import { answersOf } from "./events";
import { effectiveConfidence, latestAnswers, learningOutcome, outcome } from "./scoring";
import type { AnswerGiven, ContentBundle, LearningEvent, Question } from "./types";

export const MOCK_SECONDS = 3 * 60 * 60;
export const MARKS_PER_QUESTION = 1.5;

// Mini mocks: a short timed set drawn from every paper (core/minimock picks it), sat and scored like a full
// mock. The event format is fixed, so a mini mock is known by its session id, "mini-<size>-<uuid>": that
// keeps it out of full-mock history and tells its report how many questions were served.
export const MINI_SIZES = [20, 50] as const;
/** The real exam's pace: 3 hours for 200 questions. */
export const SECONDS_PER_QUESTION = MOCK_SECONDS / 200;

export function miniSessionId(size: number, uuid: string): string {
  return `mini-${size}-${uuid}`;
}

/** Questions served in a mini mock, from its session id; null for a full mock. */
export function miniSize(sessionId: string): number | null {
  const m = /^mini-(\d+)-/.exec(sessionId);
  return m ? Number(m[1]) : null;
}

/** Time allowed for a mock session: 3 hours for a paper, the real pace for a mini mock. */
export function mockSeconds(sessionId: string): number {
  const n = miniSize(sessionId);
  return n === null ? MOCK_SECONDS : n * SECONDS_PER_QUESTION;
}

export interface PartScore {
  id: "A" | "GS" | "APT";
  label: string;
  total: number; // scorable questions in this part
  answered: number;
  correct: number;
  marks: number;
  maxMarks: number;
}

export interface MockReport {
  sessionId: string;
  paperId: string; // "" for a mini mock
  mini: boolean;
  questionIds: string[]; // served, in order; for an old mini mock opened from history, the answered ones
  submittedAt: string; // `at` of the latest answer in the session
  total: number; // questions served in the mock (the paper less hidden ones)
  hidden: number; // questions of the paper left out because they need a figure the app cannot show yet
  answered: number;
  unanswered: number;
  correct: number;
  wrong: number;
  unscored: number;
  marks: number;
  maxMarks: number;
  parts: PartScore[];
  byUnit: { unitId: string; name: string; total: number; answered: number; correct: number }[];
  confidence: Record<"sure" | "guess" | "none", { correct: number; wrong: number }>;
  misconceptionIds: string[];
  timeUsedMs: number;
  timeLimitMs: number;
}

/** Questions of one paper a mock serves, in bundle (paper) order: hidden (figure) questions are left out. */
export function paperQuestionIds(bundle: ContentBundle, paperId: string): string[] {
  return bundle.questions.filter((q) => q.paperId === paperId && isServable(q)).map((q) => q.id);
}

/** Questions of one paper left out of its mock because they need a figure. */
export function hiddenQuestionCount(bundle: ContentBundle, paperId: string): number {
  return bundle.questions.filter((q) => q.paperId === paperId && !isServable(q)).length;
}

/**
 * The paper a mock session sat, from the questions it answered. A mock serves one paper, so they all
 * agree; if they ever disagree (a hand-edited log, a question moved between papers by a content fix) the
 * paper with the most answered questions wins, ties going to the paper listed first in the bundle (the
 * newer one). Answers to questions no longer in the bundle are ignored; with none left, papers[0].
 */
export function mockPaperId(answers: AnswerGiven[], bundle: ContentBundle): string {
  const byId = new Map(bundle.questions.map((q) => [q.id, q]));
  const counts = new Map<string, number>();
  for (const qid of new Set(answers.map((a) => a.questionId))) {
    const q = byId.get(qid);
    if (q) counts.set(q.paperId, (counts.get(q.paperId) ?? 0) + 1);
  }
  const order = new Map(bundle.papers.map((p, i) => [p.id, i]));
  const ranked = [...counts.entries()].sort(([a, na], [b, nb]) => {
    if (na !== nb) return nb - na;
    const ia = order.get(a) ?? Infinity;
    const ib = order.get(b) ?? Infinity;
    return ia !== ib ? ia - ib : a < b ? -1 : a > b ? 1 : 0;
  });
  return ranked[0]?.[0] ?? bundle.papers[0]?.id ?? "";
}

/**
 * The report for one mock session. A mini mock's served questions are not in the log (unanswered ones leave
 * no event), so the shell passes them right after submission; opened later from history, the report uses
 * the answered questions and the size in the session id, so totals stay right and parts count answered ones.
 */
export function mockReport(
  log: LearningEvent[],
  bundle: ContentBundle,
  sessionId: string,
  paperId: string,
  timeUsedMs: number,
  questionIds?: string[],
): MockReport {
  const mine = answersOf(log).filter((e) => e.mode === "mock" && e.sessionId === sessionId);
  return reportFrom(mine, bundle, sessionId, paperId, timeUsedMs, questionIds);
}

const PART_LABELS: Record<PartScore["id"], string> = {
  A: "Part A: Tamil",
  GS: "Part B: General Studies",
  APT: "Part B: Aptitude",
};
const PART_ORDER: PartScore["id"][] = ["A", "GS", "APT"];

export function partOf(q: Question): PartScore["id"] {
  if (q.section === "tamil") return "A";
  return q.unitId?.startsWith("ccse4.apt") ? "APT" : "GS";
}

/** The report from one session's mock answers (already filtered to that session and mode "mock"). */
function reportFrom(
  mine: AnswerGiven[], bundle: ContentBundle, sessionId: string, paperId: string, timeUsedMs: number, questionIds?: string[],
): MockReport {
  const byId = new Map<string, Question>(bundle.questions.map((q) => [q.id, q]));
  const latest = latestAnswers(mine);
  const size = miniSize(sessionId);
  const served =
    size === null
      ? paperQuestionIds(bundle, paperId)
      : questionIds ?? bundle.questions.filter((q) => latest.has(q.id)).map((q) => q.id);
  const paper = served.map((id) => byId.get(id)).filter((q): q is Question => q !== undefined);

  let submittedAt = "";
  for (const e of mine) if (e.at > submittedAt) submittedAt = e.at;

  const parts = new Map<PartScore["id"], PartScore>();
  const units = new Map<string, { total: number; answered: number; correct: number }>();
  const confidence: MockReport["confidence"] = {
    sure: { correct: 0, wrong: 0 },
    guess: { correct: 0, wrong: 0 },
    none: { correct: 0, wrong: 0 },
  };
  const misconceptionIds: string[] = [];
  let answered = 0;
  let correct = 0;
  let wrong = 0;
  let unscored = 0;

  for (const q of paper) {
    const a = latest.get(q.id);
    if (a) answered++;
    const pid = partOf(q);
    const part = parts.get(pid) ?? { id: pid, label: PART_LABELS[pid], total: 0, answered: 0, correct: 0, marks: 0, maxMarks: 0 };
    parts.set(pid, part);
    const unit = q.unitId ? units.get(q.unitId) ?? { total: 0, answered: 0, correct: 0 } : null;
    if (q.unitId && unit) units.set(q.unitId, unit);

    if (q.status === "deleted") {
      unscored++;
      continue;
    }
    part.total++;
    if (unit) unit.total++;
    if (!a) continue;
    part.answered++;
    if (unit) unit.answered++;
    const o = outcome(q, a.chosen);
    const conf = effectiveConfidence(a.chosen, a.confidence);
    if (o === "correct") {
      correct++;
      part.correct++;
      if (unit) unit.correct++;
    } else {
      wrong++;
    }
    const evidence = learningOutcome(q, a.chosen);
    if (evidence === "correct") confidence[conf].correct++;
    else if (evidence === "wrong") {
      confidence[conf].wrong++;
      if (conf === "sure") misconceptionIds.push(q.id);
    }
  }

  for (const p of parts.values()) {
    p.marks = p.correct * MARKS_PER_QUESTION;
    p.maxMarks = p.total * MARKS_PER_QUESTION;
  }
  const unitOrder = new Map(bundle.units.map((u, i) => [u.id, i]));
  const unitName = new Map(bundle.units.map((u) => [u.id, u.nameEn]));
  const byUnit = [...units.entries()]
    .sort(([a], [b]) => {
      const ia = unitOrder.get(a) ?? Infinity;
      const ib = unitOrder.get(b) ?? Infinity;
      return ia !== ib ? ia - ib : a < b ? -1 : a > b ? 1 : 0;
    })
    .map(([unitId, u]) => ({ unitId, name: unitName.get(unitId) ?? unitId, total: u.total, answered: u.answered, correct: u.correct }));

  // A mini mock opened from history knows only its answered questions; its size counts the rest.
  const total = size === null ? paper.length : Math.max(size, paper.length);
  const scorable = total - unscored;
  const limitMs = mockSeconds(sessionId) * 1000;
  return {
    sessionId,
    paperId: size === null ? paperId : "",
    mini: size !== null,
    questionIds: paper.map((q) => q.id),
    submittedAt,
    total,
    hidden: size === null ? hiddenQuestionCount(bundle, paperId) : 0,
    answered,
    unanswered: total - answered,
    correct,
    wrong,
    unscored,
    marks: correct * MARKS_PER_QUESTION,
    maxMarks: scorable * MARKS_PER_QUESTION,
    parts: PART_ORDER.flatMap((id) => (parts.has(id) ? [parts.get(id) as PartScore] : [])),
    byUnit,
    confidence,
    misconceptionIds,
    timeUsedMs: Math.max(0, Math.min(timeUsedMs, limitMs)),
    timeLimitMs: limitMs,
  };
}

export interface MockHistoryEntry {
  sessionId: string;
  paperId: string; // derived from the questions answered (mockPaperId)
  submittedAt: string;
  answered: number;
  marks: number;
  maxMarks: number;
}

/** Mock sessions in the log, grouped; `mini` picks mini mocks or full mocks. */
function mockSessions(log: LearningEvent[], mini: boolean): Map<string, AnswerGiven[]> {
  const sessions = new Map<string, AnswerGiven[]>();
  for (const e of answersOf(log)) {
    if (e.mode !== "mock" || (miniSize(e.sessionId) !== null) !== mini) continue;
    const list = sessions.get(e.sessionId);
    if (list) list.push(e);
    else sessions.set(e.sessionId, [e]);
  }
  return sessions;
}

const newestFirst = (a: { submittedAt: string; sessionId: string }, b: { submittedAt: string; sessionId: string }) =>
  a.submittedAt !== b.submittedAt ? (a.submittedAt < b.submittedAt ? 1 : -1) : a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0;

/** Full mocks only: mini mocks have their own history (miniMockHistory). */
export function mockHistory(log: LearningEvent[], bundle: ContentBundle): MockHistoryEntry[] {
  return [...mockSessions(log, false).entries()]
    .map(([sessionId, mine]) => {
      const paperId = mockPaperId(mine, bundle);
      const r = reportFrom(mine, bundle, sessionId, paperId, 0);
      return { sessionId, paperId, submittedAt: r.submittedAt, answered: r.answered, marks: r.marks, maxMarks: r.maxMarks };
    })
    .sort(newestFirst);
}

export interface MiniHistoryEntry {
  sessionId: string;
  size: number; // questions served
  submittedAt: string;
  answered: number;
  correct: number;
  marks: number;
  maxMarks: number;
}

/** Mini mocks in the log, newest first, rescored under the current key like full mocks. */
export function miniMockHistory(log: LearningEvent[], bundle: ContentBundle): MiniHistoryEntry[] {
  return [...mockSessions(log, true).entries()]
    .map(([sessionId, mine]) => {
      const r = reportFrom(mine, bundle, sessionId, "", 0);
      return { sessionId, size: r.total, submittedAt: r.submittedAt, answered: r.answered, correct: r.correct, marks: r.marks, maxMarks: r.maxMarks };
    })
    .sort(newestFirst);
}

/** One row of the "which paper?" choice on the mock card. */
export interface MockPaperChoice {
  paperId: string;
  title: string;
  questions: number; // questions the mock serves (deleted ones included: they are still on the sheet; hidden ones not)
  last: MockHistoryEntry | null; // the latest mock of this paper, if any
}

/** Every paper in the bundle, newest first (bundle order), each with its question count and last mock. */
export function mockPaperChoices(bundle: ContentBundle, history: MockHistoryEntry[]): MockPaperChoice[] {
  const last = new Map<string, MockHistoryEntry>();
  for (const h of history) if (!last.has(h.paperId) || h.submittedAt > (last.get(h.paperId) as MockHistoryEntry).submittedAt) last.set(h.paperId, h);
  return bundle.papers.map((p) => ({
    paperId: p.id,
    title: p.title,
    questions: paperQuestionIds(bundle, p.id).length,
    last: last.get(p.id) ?? null,
  }));
}
