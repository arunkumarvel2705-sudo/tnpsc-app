// core/minimock — pick a mini mock: a short timed set from every paper, in the real paper's proportions.
// Pure: the caller passes the seed. Sat and scored by the full-mock runner and report (core/mock).
import { pickSet, questionStatus } from "./builder";
import { isServable } from "./content";
import { partOf, type PartScore } from "./mock";
import type { AnswerGiven, ContentBundle, Question } from "./types";

/** Questions per part on the real Group 4 paper: Part A Tamil 100, Part B General Studies 75, Aptitude 25. */
export const PAPER_BLUEPRINT: Record<PartScore["id"], number> = { A: 100, GS: 75, APT: 25 };
const PART_ORDER: PartScore["id"][] = ["A", "GS", "APT"];

/**
 * How many questions each part gets in a mini mock of `size`: the blueprint scaled down, rounded by largest
 * remainder (ties to the part listed first), so the parts always add up to `size`. 20 -> 10/8/2, 50 -> 25/19/6.
 */
export function partQuotas(size: number): Record<PartScore["id"], number> {
  const total = PART_ORDER.reduce((s, p) => s + PAPER_BLUEPRINT[p], 0);
  const exact = PART_ORDER.map((p) => ({ p, x: (size * PAPER_BLUEPRINT[p]) / total }));
  const q = Object.fromEntries(exact.map(({ p, x }) => [p, Math.floor(x)])) as Record<PartScore["id"], number>;
  let left = size - PART_ORDER.reduce((s, p) => s + q[p], 0);
  for (const { p } of [...exact].sort((a, b) => (b.x % 1) - (a.x % 1))) {
    if (left <= 0) break;
    q[p]++;
    left--;
  }
  return q;
}

/**
 * The mini mock's questions in sitting order: Part A, then General Studies, then Aptitude, like the paper.
 * Within a part, questions never answered come first (shuffled), then answered ones (shuffled) if a part runs
 * short. Only servable, non-deleted questions. Comprehension passages keep their questions together.
 * A part with too few questions gives what it has, so the set can come out smaller than `size`.
 */
export function pickMiniMock(bundle: ContentBundle, answers: AnswerGiven[], size: number, seed: string): string[] {
  const latest = new Map<string, AnswerGiven>();
  for (const a of answers) latest.set(a.questionId, a);
  const quotas = partQuotas(size);
  const out: string[] = [];
  for (const part of PART_ORDER) {
    const pool = bundle.questions.filter((q) => isServable(q) && q.status === "active" && partOf(q) === part);
    const fresh: Question[] = [];
    const seen: Question[] = [];
    for (const q of pool) (questionStatus(q, latest.get(q.id)).isNew ? fresh : seen).push(q);
    const first = pickSet(fresh, quotas[part], `${seed}:${part}:new`);
    out.push(...first, ...pickSet(seen, quotas[part] - first.length, `${seed}:${part}:seen`));
  }
  return out;
}
