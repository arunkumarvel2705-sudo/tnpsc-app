// Practice tab: mini mocks. A short timed set from every paper in the real paper's proportions, sat under
// exam conditions in the full-mock runner. One mock (full or mini) runs at a time.
import { useMemo } from "react";
import { MINI_SIZES, miniMockHistory, SECONDS_PER_QUESTION } from "../../core/mock";
import { partQuotas } from "../../core/minimock";
import type { ContentBundle, LearningEvent } from "../../core/types";
import { remainingMs, type MockDraft } from "../mock";
import { durationText, marksText } from "./mockreport.helpers";

const HISTORY_SHOWN = 5;

export function MiniMockCard({ bundle, log, draft, otherRunning, onStart, onContinue, onOpen }: {
  bundle: ContentBundle;
  log: LearningEvent[];
  draft: MockDraft | null; // a mini mock in progress
  otherRunning: boolean; // a full mock is in progress, so a mini mock cannot start
  onStart: (size: number) => void;
  onContinue: () => void;
  onOpen: (sessionId: string) => void;
}) {
  const history = useMemo(() => miniMockHistory(log, bundle), [log, bundle]);
  const day = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  const minutes = (n: number) => durationText(n * SECONDS_PER_QUESTION * 1000);
  const confirmStart = (n: number) => {
    if (confirm(`Start a ${n}-question mini mock now? You get ${minutes(n)}, and the timer runs even if you close the app.`)) onStart(n);
  };

  return (
    <article className="card">
      <div className="card-head">
        <h3>Mini mock</h3>
        <span className="muted">all papers · exam pace</span>
      </div>
      {draft ? (
        <>
          <p className="muted small">
            In progress: {Object.keys(draft.answers).length} of {draft.questionIds.length} answered,{" "}
            {durationText(remainingMs(draft, Date.now()) + 59999)} left. The clock keeps running.
          </p>
          <button className="primary wide" onClick={onContinue}>Continue mini mock</button>
        </>
      ) : otherRunning ? (
        <p className="muted small">Finish the full mock first.</p>
      ) : (
        <>
          <p className="muted small">
            Questions from every paper, mixed like the real exam, new ones first. No answers shown until you submit.
          </p>
          <div className="mini-starts">
            {MINI_SIZES.map((n, i) => {
              const q = partQuotas(n);
              return (
                <button key={n} className={i === 0 ? "primary" : ""} onClick={() => confirmStart(n)}>
                  <b>{n} questions</b>
                  <span>{minutes(n)}</span>
                  <span className="small">Tamil {q.A} · GS {q.GS} · Apt {q.APT}</span>
                </button>
              );
            })}
          </div>
        </>
      )}
      {history.length > 0 && (
        <ul className="mock-history">
          {history.slice(0, HISTORY_SHOWN).map((h) => (
            <li key={h.sessionId}>
              <button className="link" onClick={() => onOpen(h.sessionId)}>
                {day(h.submittedAt)} · {h.size} questions: {h.correct} right, {marksText(h.marks)} / {marksText(h.maxMarks)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}
