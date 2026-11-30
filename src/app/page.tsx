"use client";

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import SettingsDrawer, { type Me } from "@/components/SettingsDrawer";
import BrandMark from "@/components/BrandMark";
import Backdrop from "@/components/Backdrop";
import PolicyNotice from "@/components/PolicyNotice";
import BudgetBanner from "@/components/BudgetBanner";
import ApplyIt, { applyWhere, explainFiles } from "@/components/ApplyIt";
import type { WhereCard } from "@/lib/where";
import { CAPTURE_FAILED, CAPTURE_STREAM_TYPE, errorLink, readCaptureResponse, type CaptureStage, type ErrorLink } from "@/lib/capture-stream";
import type { CaptureUsage } from "@/lib/capture-stats";
import ModelHint from "@/components/ModelHint";
import { SPEND_CHANGED_EVENT } from "@/lib/spend-format";
import { useNewLayout } from "@/lib/new-layout";
import NewHome from "@/components/home/NewHome";

interface CaptureResult {
  capture: {
    inferredTitle: string;
    coreIdea: string;
    takeaways: string[];
    quotes: string[];
    tags: string[];
    appliedTo: string | null;
    inferredType: string;
  };
  filename: string;
  /** The capture on GitHub; older servers don't send it. */
  fileUrl?: string;
  /** Where the capture applies in the user's code; absent when matching was skipped. */
  where?: WhereCard;
  /** Set when a Strong fit was queued for the next coding session in this repo. */
  handoff?: { repo: string; since?: string };
  /** The model and its token counts; older servers don't send it. */
  usage?: CaptureUsage;
}

const TYPE_LABELS: Record<string, string> = {
  article: "Article",
  blog: "Blog",
  research: "Research",
  transcript: "Transcript",
  notes: "Notes",
  post: "Post",
  book: "Book",
};

/** What the button says while a capture runs, by the stage the server last reported. */
const STAGE_LABELS: Record<CaptureStage, string> = {
  reading: "Reading the page…",
  extracting: "Extracting insights…",
  saving: "Saving to GitHub…",
};

/** A field inside the composer: borderless, the composer card draws the edge. */
const COMPOSER_FIELD = "w-full bg-transparent px-4 py-3 text-base focus:outline-hidden";

/** Known types get their label; a type the model invented reads as words. */
function typeLabel(type: string): string {
  return TYPE_LABELS[type] ?? type.replace(/[-_]+/g, " ").replace(/^./, (c) => c.toUpperCase());
}

const CARD_STYLE: React.CSSProperties = {
  background: "var(--card-bg)",
  border: "1px solid var(--gold-faint)",
};

/** Stagger slot for a result card's entrance (see [data-reveal] in globals.css). */
const reveal = (i: number) => ({ "--i": i }) as React.CSSProperties;

/** Today's home, or the new one when this browser chose "Try the new layout". */
export default function Home() {
  return useNewLayout() ? <NewHome /> : <CapturePage />;
}

function CapturePage() {
  const [content, setContent] = useState("");
  const [title, setTitle] = useState("");
  const [status, setStatus] = useState<"idle" | "loading" | "done" | "error">("idle");
  const [result, setResult] = useState<CaptureResult | null>(null);
  const [error, setError] = useState("");
  const [errorAction, setErrorAction] = useState<ErrorLink | null>(null);
  const [stage, setStage] = useState<CaptureStage | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [newVersionAvailable, setNewVersionAvailable] = useState(false);
  const initialBuildId = useRef<string | null>(null);
  const [me, setMe] = useState<Me | null>(null);

  useEffect(() => {
    async function checkVersion() {
      try {
        const res = await fetch("/api/version");
        if (!res.ok) return;
        const data = await res.json() as { buildId: string };
        if (!initialBuildId.current) {
          initialBuildId.current = data.buildId;
        } else if (data.buildId !== initialBuildId.current && data.buildId !== "unknown") {
          setNewVersionAvailable(true);
        }
      } catch { /* silently ignore network errors */ }
    }

    void checkVersion();
    const interval = setInterval(() => void checkVersion(), 60_000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    void fetch("/api/me")
      .then(async (res) => {
        if (!res.ok) return;
        setMe(await res.json() as Me);
      })
      .catch(() => { /* ignore */ });
  }, []);

  // Seconds since the capture started, so a long extraction still shows life.
  useEffect(() => {
    if (status !== "loading") return;
    const started = Date.now();
    const tick = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(tick);
  }, [status]);

  async function handleSubmit() {
    if (!content.trim()) return;
    setStatus("loading");
    setStage(null);
    setElapsed(0);
    setResult(null);
    setError("");
    setErrorAction(null);
    const started = Date.now();

    try {
      const res = await fetch("/api/capture", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: CAPTURE_STREAM_TYPE },
        body: JSON.stringify({ content, title: title.trim() || undefined }),
      });
      if (res.status === 401) {
        window.location.href = "/login";
        return;
      }
      const data = await readCaptureResponse<CaptureResult>(res, setStage);
      setResult(data);
      setStatus("done");
      setContent("");
      setTitle("");
    } catch (err) {
      setError(err instanceof Error ? err.message : CAPTURE_FAILED);
      setErrorAction(errorLink(err));
      setStatus("error");
    }
    // A capture spends with the user's key whether or not it succeeds.
    window.dispatchEvent(new Event(SPEND_CHANGED_EVENT));
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      void handleSubmit();
    }
  }

  function handleReset() {
    setStatus("idle");
    setResult(null);
    setError("");
    setErrorAction(null);
  }

  return (
    <>
    <Backdrop strength="quiet" />
    {newVersionAvailable && (
      <div className="fixed top-0 left-0 right-0 z-50 flex items-center justify-between gap-3 px-4 py-2.5 text-sm"
        style={{ background: "var(--bg)", borderBottom: "1px solid var(--gold-faint)" }}>
        <span style={{ color: "var(--fg-muted)" }}>A new version is available.</span>
        <button
          onClick={() => window.location.reload()}
          className="text-sm font-medium shrink-0"
          style={{ color: "var(--gold)" }}
        >
          Refresh now
        </button>
      </div>
    )}
    <main className="min-h-dvh flex flex-col items-center px-4 py-8 max-w-xl mx-auto" style={newVersionAvailable ? { paddingTop: "3rem" } : undefined}>

      {/* Header */}
      <div className="w-full mb-10">
        <div className="flex items-center gap-3 mb-1 overflow-visible">
          <BrandMark size={56} />
          <h1 className="wordmark text-2xl" style={{ color: "var(--fg)" }}>xkg</h1>
          <div className="ml-auto shrink-0">
            <SettingsDrawer me={me} onMe={setMe} newVersionAvailable={newVersionAvailable} />
          </div>
        </div>
        <p className="text-[15px] leading-snug mt-3" style={{ color: "var(--fg-muted)" }}>
          Learn it once. Your AI applies it.
        </p>
      </div>

      <PolicyNotice />
      <BudgetBanner user={me?.githubUsername} provider={me?.llmProvider} />

      {/* Capture form */}
      {status !== "done" && (
        <div className="w-full stack-2.5">
          <div data-composer className="composer rounded-2xl overflow-hidden">
          <input
            type="text"
            aria-label="Title"
            placeholder="Title (optional)"
            enterKeyHint="next"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className={COMPOSER_FIELD + " font-medium"}
          />
          <div className="h-px mx-4" style={{ background: "var(--gold-faint)" }} aria-hidden="true" />

          <textarea
            aria-label="Content to capture"
            placeholder="Paste anything: a link, a doc, a transcript, or notes…"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            onKeyDown={handleKeyDown}
            rows={9}
            className={COMPOSER_FIELD + " resize-none leading-relaxed"}
          />
          </div>

          <div className="capture-bar">
          <button
            onClick={() => void handleSubmit()}
            disabled={!content.trim() || status === "loading"}
            aria-busy={status === "loading"}
            className="btn-primary w-full py-3.5 rounded-2xl font-semibold text-[15px] disabled:cursor-not-allowed"
          >
            {status === "loading" ? (
              <span data-label="loading" key="loading" className="flex items-center justify-center gap-2">
                <span className="inline-block w-3.5 h-3.5 border-2 rounded-full animate-spin"
                  style={{ borderColor: "var(--spinner-track)", borderTopColor: "var(--fg)" }} />
                <span aria-live="polite">{STAGE_LABELS[stage ?? "extracting"]}</span>
                {elapsed >= 3 && <span className="tabular-nums opacity-60">{elapsed}s</span>}
              </span>
            ) : (
              <span data-label="idle" key="idle">Capture</span>
            )}
          </button>
          </div>

          {status === "error" && (
            <p role="alert" className="text-xs text-center pt-1" style={{ color: "var(--danger)" }}>
              {error}
              {errorAction && (
                <>
                  {" "}
                  <a href={errorAction.url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
                    {errorAction.label}
                  </a>
                </>
              )}
            </p>
          )}
        </div>
      )}

      {/* Result */}
      {status === "done" && result && (
        <div className="w-full min-w-0 stack-3 wrap-anywhere">

          {/* Saved */}
          <div data-testid="saved" data-reveal style={{ background: "var(--gold-faint)", border: "1px solid var(--gold-low)", ...reveal(0) }}
            className="flex items-center gap-3 rounded-2xl px-4 py-3"
            role="status">
            <span className="saved-pop items-center justify-center w-6 h-6 rounded-full shrink-0"
              style={{ display: "inline-flex", background: "var(--btn)", color: "var(--btn-fg)" }} aria-hidden="true">
              <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none"
                stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                <path d="M20 6 9 17l-5-5" />
              </svg>
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold" style={{ color: "var(--fg)" }}>Added to your knowledge</p>
              <p className="text-xs" style={{ color: "var(--fg-muted)" }}>Your AI can use it now</p>
            </div>
            <Link href="/knowledge" className="ml-auto shrink-0 text-sm font-medium py-2" style={{ color: "var(--fg)" }}>
              See all <span aria-hidden="true">→</span>
            </Link>
          </div>

          {/* Title */}
          <div data-reveal style={reveal(1)} className="stack-1.5 min-w-0 pb-1">
            {result.capture.inferredType && (
              <span className="eyebrow" style={{ color: "var(--gold)" }}>
                {typeLabel(result.capture.inferredType)}
              </span>
            )}
            <h2 className="text-lg font-semibold leading-snug" style={{ color: "var(--fg)" }}>
              {result.capture.inferredTitle}
            </h2>
          </div>

          {/* Tags */}
          {result.capture.tags.length > 0 && (
            <div data-reveal style={reveal(2)} className="flex flex-wrap gap-1.5">
              {result.capture.tags.map((tag) => (
                <span
                  key={tag}
                  className="text-[11px] px-2.5 py-1 rounded-full font-medium"
                  style={{ background: "var(--gold-faint)", color: "var(--gold)", border: "1px solid var(--gold-low)" }}
                >
                  {tag}
                </span>
              ))}
            </div>
          )}

          {/* Core idea */}
          <div data-reveal className="rounded-2xl p-4" style={{ ...CARD_STYLE, ...reveal(3) }}>
            <p className="eyebrow mb-2" style={{ color: "var(--gold)" }}>Core idea</p>
            <p className="text-sm leading-relaxed" style={{ color: "var(--fg)" }}>{result.capture.coreIdea}</p>
          </div>

          {/* Where and how it applies */}
          <ApplyIt
            where={applyWhere(result.where)}
            advice={result.capture.appliedTo}
            handoff={result.where?.repo ? {
              filename: `inbox/${result.filename}`,
              repos: [result.where.repo, ...result.where.also.map((a) => a.repo)],
              handoffs: result.handoff ? [{ repo: result.handoff.repo, status: "pending", since: result.handoff.since ?? "" }] : [],
            } : undefined}
            explain={result.where?.repo ? {
              auto: result.where.fit === "Strong fit",
              onRequest: async () => {
                const { filename, where } = result;
                if (!where) return;
                const files = await explainFiles(filename, where.files);
                setResult((r) => (r && r.filename === filename && r.where ? { ...r, where: { ...r.where, files } } : r));
              },
            } : undefined}
            style={reveal(4)}
          />

          {/* Takeaways */}
          <div data-reveal className="rounded-2xl p-4" style={{ ...CARD_STYLE, ...reveal(5) }}>
            <p className="eyebrow mb-3" style={{ color: "var(--gold)" }}>Takeaways</p>
            <ul className="stack-2.5">
              {result.capture.takeaways.map((t, i) => (
                <li key={i} className="flex gap-2.5 text-sm leading-relaxed">
                  <span className="mt-0.5 shrink-0 select-none" style={{ color: "var(--gold)" }}>–</span>
                  <span style={{ color: "var(--fg-muted)" }}>{t}</span>
                </li>
              ))}
            </ul>
          </div>

          {/* A faster model, only after a slow capture */}
          {result.usage && me && <ModelHint key={result.filename} usage={result.usage} me={me} onMe={setMe} />}

          {/* Filename */}
          <p className="text-[10px] text-center pt-1 font-mono" style={{ color: "var(--fg-muted)" }}>
            {result.fileUrl ? (
              <a href={result.fileUrl} target="_blank" rel="noopener noreferrer"
                className="underline underline-offset-2">{result.filename}</a>
            ) : result.filename}
          </p>

          {/* Next step */}
          <p className="text-sm text-center leading-relaxed" style={{ color: "var(--fg-muted)" }}>
            Try it: ask your AI <em style={{ color: "var(--fg)" }}>&ldquo;brief me on what I saved today&rdquo;</em>
          </p>

          {/* Reset */}
          <button
            onClick={handleReset}
            className="btn-secondary w-full py-3.5 rounded-2xl font-medium text-sm"
          >
            Capture another
          </button>
        </div>
      )}

    </main>
    </>
  );
}
