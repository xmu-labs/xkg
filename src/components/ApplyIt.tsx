"use client";

import { useEffect, useRef, useState } from "react";
import HandOff from "./HandOff";
import type { HandoffState } from "@/lib/handoff-status";
import { splitCode } from "@/lib/code-names";

export type Fit = "Strong fit" | "Possible fit";

export interface ApplyItWhere {
  fit: Fit;
  repo: string;
  /** `legacy`: an old "After" edit line, shown as Impact until it is rewritten. */
  files: { path: string; why?: string; impact?: string; legacy?: boolean }[];
  also?: { repo: string; fit: string }[];
  /** Where the match came from, e.g. "From file names, not yet checked in your code · map from …". */
  note?: string;
}

export interface ApplyItProps {
  /** The suggested files; null when nothing fits. */
  where: ApplyItWhere | null;
  /** The capture's general advice (`appliedTo`); shown when nothing fits. */
  advice: string | null;
  /** The hand-off button; left out on read-only pages. */
  handoff?: { filename: string; repos: string[]; handoffs?: HandoffState[] };
  /**
   * Fills in Why and Impact for files that lack them: asked for by itself when
   * `auto` (Strong fit), else behind a "Why and how" button. Old "After"
   * lines are always rewritten by themselves. `onRequest` updates `where` and
   * throws on failure.
   */
  explain?: { auto: boolean; onRequest: () => Promise<void> };
  style?: React.CSSProperties;
}

/**
 * The card's `where` from a "Where it applies" result (the capture result's
 * `where`, or the one parsed from a capture file): null when nothing fits or
 * there is none.
 */
export function applyWhere(w: { fit: string; repo: string | null; files: ApplyItWhere["files"]; also?: ApplyItWhere["also"]; note?: string } | null | undefined): ApplyItWhere | null {
  if (!w?.repo || (w.fit !== "Strong fit" && w.fit !== "Possible fit")) return null;
  return { fit: w.fit, repo: w.repo, files: w.files, also: w.also, note: w.note };
}

const NOT_READY_TRIES = 6;
const NOT_READY_WAIT_MS = 1500;

/**
 * Asks the server for Why and Impact on a capture's files and returns them
 * merged into `files`; throws when it fails.
 */
export async function explainFiles<F extends { path: string; why?: string; impact?: string; legacy?: boolean }>(name: string, files: F[]): Promise<F[]> {
  let res: Response;
  // 409: a new capture's match is still being saved, a second or two after the result shows.
  for (let attempt = 1; ; attempt++) {
    res = await fetch("/api/captures/explain", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (res.status !== 409 || attempt >= NOT_READY_TRIES) break;
    await new Promise((resolve) => setTimeout(resolve, NOT_READY_WAIT_MS));
  }
  if (!res.ok) throw new Error(`explain ${res.status}`);
  const data = (await res.json()) as { files?: { path: string; why: string; impact: string }[] };
  return files.map((f) => {
    const line = data.files?.find((x) => x.path === f.path);
    return line ? { ...f, why: line.why, impact: line.impact, legacy: false } : f;
  });
}

const FIT_TONE: Record<Fit, string> = { "Strong fit": "strong", "Possible fit": "possible" };

/** Text with code names (`backticked`, or bare file names and paths) shown as code chips. */
function withCode(text: string) {
  return splitCode(text).map((part, i) => (part.code ? <code key={i} className="code-chip">{part.text}</code> : part.text));
}

/** Always this line: the stored note ("from file names, not yet checked … · map from …") reads as noise on the card. */
const NOTE = "Matched by file names. Your coding agent checks the code.";

/**
 * Where and how a capture applies: the fit and the files in the user's code,
 * or the capture's general advice when nothing fits. Renders nothing when
 * there is neither.
 */
export default function ApplyIt({ where, advice, handoff, explain, style }: ApplyItProps) {
  if (!where && !advice) return null;
  const tone = where ? FIT_TONE[where.fit] : null;
  return (
    <div
      data-testid="apply-it"
      data-reveal
      className="apply-it rounded-2xl p-4 stack-3"
      data-tone={tone ?? undefined}
      style={style}
    >
      <p className="eyebrow" style={{ color: "var(--gold)" }}>Apply it</p>
      {where ? (
        <>
          <p className="text-sm leading-relaxed flex flex-wrap items-center gap-x-2 gap-y-1">
            <span data-testid="fit" className="fit-pill">{where.fit}</span>
            <span className="min-w-0" style={{ color: "var(--fg-muted)" }}>in {where.repo}</span>
          </p>
          <ApplyFiles where={where} explain={explain} />
          {handoff && <HandOff {...handoff} />}
          <p className="text-xs leading-relaxed" style={{ color: "var(--fg-muted)" }}>{NOTE}</p>
        </>
      ) : (
        <p className="text-sm leading-relaxed" style={{ color: "var(--fg-muted)" }}>{advice}</p>
      )}
    </div>
  );
}

/**
 * The suggested files with Why and Impact, the "Why and how" ask, and the
 * repos it also fits. Shared by the Apply it card and the new layout's trail.
 */
export function ApplyFiles({ where, explain }: { where: ApplyItWhere; explain?: ApplyItProps["explain"] }) {
  const needs = Boolean(explain && where.files.some((f) => !f.impact || f.legacy));
  // Old "After" lines were already paid for once: rewrite them without a tap.
  const stale = Boolean(where.files.some((f) => f.legacy));
  const [state, setState] = useState<"idle" | "loading" | "failed">("idle");
  // After one answer, files still without Impact get the button even on a Strong fit.
  const [answered, setAnswered] = useState(false);
  const asked = useRef(false);
  const run = () => {
    if (!explain) return;
    setState("loading");
    explain.onRequest().then(
      () => {
        setAnswered(true);
        setState("idle");
      },
      () => setState("failed"),
    );
  };
  const latest = useRef(run);
  useEffect(() => {
    latest.current = run;
  });
  const auto = needs && (explain?.auto || stale);
  useEffect(() => {
    if (auto && !asked.current) {
      asked.current = true;
      latest.current();
    }
  }, [auto]);

  return (
    <>
    <ul className="stack-3">
      {where.files.map((f) => (
        <li key={f.path} className="stack-1 text-sm leading-relaxed" style={{ color: "var(--fg-muted)" }}>
          <code className="code-chip inline-block max-w-full self-start break-all">{f.path}</code>
          {f.why && <p>{f.impact ? <><b className="font-medium" style={{ color: "var(--fg)" }}>Why:</b> </> : null}{withCode(f.why)}</p>}
          {f.impact && <p><b className="font-medium" style={{ color: "var(--fg)" }}>Impact:</b> {withCode(f.impact)}</p>}
        </li>
      ))}
    </ul>
    {needs && state === "loading" && (
      <p role="status" className="text-sm" style={{ color: "var(--fg-muted)" }}>Writing why and impact…</p>
    )}
    {needs && state === "failed" && (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p role="alert" className="text-sm" style={{ color: "var(--danger)" }}>Couldn&apos;t explain these files.</p>
        <button type="button" onClick={run} className="min-h-11 text-sm font-medium" style={{ color: "var(--gold)" }}>
          Try again
        </button>
      </div>
    )}
    {needs && state === "idle" && (!(explain?.auto || stale) || answered) && (
      <button type="button" onClick={run} className="inline-flex items-center min-h-11 px-4 rounded-full text-sm font-medium"
        style={{ color: "var(--gold)", border: "1px solid var(--gold-low)" }}>
        Why and how
      </button>
    )}
    {where.also && where.also.length > 0 && (
      <p className="text-sm leading-relaxed" style={{ color: "var(--fg-muted)" }}>
        Also fits: {where.also.map((a) => `${a.repo} (${a.fit})`).join(", ")}
      </p>
    )}
    </>
  );
}
