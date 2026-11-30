"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import SettingsDrawer, { type Me } from "@/components/SettingsDrawer";
import PolicyNotice from "@/components/PolicyNotice";
import BudgetBanner from "@/components/BudgetBanner";
import HandOff from "@/components/HandOff";
import UseItWhenBackfill from "@/components/UseItWhenBackfill";
import ModelHint from "@/components/ModelHint";
import type { CaptureUsage } from "@/lib/capture-stats";
import { flagNotes, useSourceCheck } from "./source-check";
import { useNewVersion } from "./version-check";
import type { CaptureRow } from "@/lib/captures";
import type { CaptureProgress } from "@/lib/capture-progress";
import type { WeekStats } from "@/lib/ledger";
import type { WhereCard } from "@/lib/where";
import { rowStatus, type RowTone } from "@/lib/row-status";
import { CAPTURE_FAILED, CAPTURE_STREAM_TYPE, errorLink, readCaptureResponse, type CaptureStage, type ErrorLink } from "@/lib/capture-stream";
import { SPEND_CHANGED_EVENT } from "@/lib/spend-format";
import { TRY_AGAIN, captureHref, post, shortDate } from "@/app/knowledge/ui";

/**
 * The home: your captures are the page and the paste box is a bar at the
 * bottom. Each row says how far the
 * capture got; Archive and Delete sit in its ⋯ menu. A fresh capture shows
 * on top with Hand off and Open.
 *
 *   paste ──> POST /api/capture ──> Just captured card ──> list refreshes
 *   GET /api/captures (rows + progress) ──> tabs: All · Applied · Archived
 */

type Row = CaptureRow & { progress?: CaptureProgress };
type Tab = "all" | "applied" | "archived";

interface Captured {
  capture: { inferredTitle: string; coreIdea: string; inferredType: string };
  filename: string;
  where?: WhereCard;
  handoff?: { repo: string; since?: string };
  /** The model and its token counts; older servers don't send it. */
  usage?: CaptureUsage;
}

const TYPE_LABELS: Record<string, string> = {
  article: "Article", blog: "Blog", research: "Research", transcript: "Transcript", notes: "Notes", post: "Post", book: "Book",
};
const typeLabel = (type: string) => TYPE_LABELS[type] ?? type.replace(/[-_]+/g, " ").replace(/^./, (c) => c.toUpperCase());

const STAGE_LABELS: Record<CaptureStage, string> = {
  reading: "Reading…",
  extracting: "Extracting…",
  saving: "Saving…",
};

const TONE_COLOR: Record<RowTone, string> = { done: "var(--fit-strong)", waiting: "var(--fit-possible)", muted: "var(--fg-muted)" };
const LINE = "1px solid var(--gold-faint)";

const TABS: readonly Tab[] = ["all", "applied", "archived"];
/** The tab in the address (?tab=applied), so a link or Back lands on it; "All" otherwise. */
function tabFromAddress(): Tab {
  const t = new URLSearchParams(window.location.search).get("tab");
  return TABS.includes(t as Tab) ? (t as Tab) : "all";
}

const isApplied = (r: Row) => r.status === "applied" || r.progress?.step === "applied";

export default function NewHome() {
  const [me, setMe] = useState<Me | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [weeks, setWeeks] = useState<WeekStats[] | null>(null);
  const [tab, setTab] = useState<Tab>("all");
  const [content, setContent] = useState("");
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  const [stage, setStage] = useState<CaptureStage | null>(null);
  const [error, setError] = useState("");
  const [errorAction, setErrorAction] = useState<ErrorLink | null>(null);
  const [just, setJust] = useState<Captured | null>(null);
  const checks = useSourceCheck();
  const newVersion = useNewVersion();

  /** Applies a GET /api/captures answer: rows, a sign-in redirect, or the error. */
  async function applyList(res: Response) {
    if (res.status === 401) return window.location.assign("/login");
    const data = (await res.json()) as { captures?: Row[]; error?: string };
    if (!res.ok || !data.captures) throw new Error(data.error ?? TRY_AGAIN);
    setRows(data.captures);
    setLoadError("");
    setTab((t) => (t === "all" ? tabFromAddress() : t));
  }
  const listFailed = (err: unknown) => setLoadError(err instanceof Error ? err.message : TRY_AGAIN);
  const loadList = () => fetch("/api/captures").then(applyList).catch(listFailed);

  useEffect(() => {
    void fetch("/api/captures").then(applyList).catch(listFailed);
    void fetch("/api/me").then(async (res) => (res.ok ? setMe((await res.json()) as Me) : undefined)).catch(() => { /* no name in the menu */ });
    void fetch("/api/apply-stats")
      .then(async (res) => (res.ok ? setWeeks(((await res.json()) as { weeks: WeekStats[] }).weeks) : undefined))
      .catch(() => { /* the applies line stays hidden */ });
  }, []);

  async function capture() {
    if (!content.trim() || status === "loading") return;
    setStatus("loading");
    setStage(null);
    setError("");
    setErrorAction(null);
    try {
      const res = await fetch("/api/capture", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: CAPTURE_STREAM_TYPE },
        body: JSON.stringify({ content }),
      });
      if (res.status === 401) return window.location.assign("/login");
      const data = await readCaptureResponse<Captured>(res, setStage);
      setJust(data);
      setContent("");
      setStatus("idle");
      pickTab("all");
      void loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : CAPTURE_FAILED);
      setErrorAction(errorLink(err));
      setStatus("error");
    }
    // A capture spends with the user's key whether or not it succeeds.
    window.dispatchEvent(new Event(SPEND_CHANGED_EVENT));
  }

  const counts = useMemo(() => {
    const all = rows ?? [];
    return {
      all: all.filter((r) => r.status !== "archived").length,
      applied: all.filter(isApplied).length,
      archived: all.filter((r) => r.status === "archived").length,
    };
  }, [rows]);

  const shown = useMemo(() => (rows ?? []).filter((r) => {
    if (just && r.filename === just.filename) return false;
    if (tab === "archived") return r.status === "archived";
    if (tab === "applied") return isApplied(r);
    return r.status !== "archived";
  }), [rows, tab, just]);

  function moved(filename: string, to: "archived" | null) {
    setRows((list) => (list ?? []).flatMap((r) => (r.filename !== filename ? [r] : to ? [{ ...r, status: to }] : [])));
  }

  function pickTab(t: Tab) {
    setTab(t);
    window.history.replaceState(window.history.state, "", t === "all" ? "/" : `/?tab=${t}`);
  }

  /** Captures with a source-check note, so a screen reader hears that notes arrived. */
  const noted = useMemo(
    () => (rows ?? []).filter((r) => r.status === "inbox" && flagNotes(checks[r.filename]).length > 0).length,
    [rows, checks],
  );

  const thisWeek = weeks?.[0];
  const tabs: Array<{ id: Tab; label: string }> = [
    { id: "all", label: rows ? `All ${counts.all}` : "All" },
    { id: "applied", label: rows ? `Applied ${counts.applied}` : "Applied" },
    { id: "archived", label: "Archived" },
  ];

  return (
    <>
    {newVersion && (
      <div className="fixed top-0 left-0 right-0 z-50 flex items-center justify-between gap-3 px-4 py-2.5 text-sm"
        style={{ background: "var(--bg)", borderBottom: LINE }}>
        <span style={{ color: "var(--fg-muted)" }}>A new version is available.</span>
        <button onClick={() => window.location.reload()} className="text-sm font-medium shrink-0" style={{ color: "var(--gold)" }}>
          Refresh now
        </button>
      </div>
    )}
    <div className="min-h-dvh flex flex-col max-w-xl mx-auto wrap-anywhere" data-layout="new" style={newVersion ? { paddingTop: "2.75rem" } : undefined}>
      <header className="px-4 pt-6 pb-2 stack-3.5">
        <div className="flex items-center gap-2.5">
          <h1 className="wordmark text-[22px]" style={{ color: "var(--fg)" }}>xkg</h1>
          {thisWeek && (
            <span className="text-sm" style={{ color: "var(--fg-muted)" }}>{thisWeek.applied} applied this week</span>
          )}
          <div className="ml-auto shrink-0">
            <SettingsDrawer me={me} onMe={setMe} newVersionAvailable={newVersion} />
          </div>
        </div>
        <div role="tablist" aria-label="Captures" className="flex gap-1.5">
          {tabs.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => pickTab(t.id)}
              className="min-h-9 px-3.5 rounded-full text-sm font-medium"
              style={tab === t.id
                ? { background: "var(--gold-faint)", color: "var(--fg)", border: "1px solid var(--gold-low)" }
                : { color: "var(--fg-muted)", border: "1px solid transparent" }}
            >
              {t.label}
            </button>
          ))}
        </div>
      </header>

      <main className="flex-1 px-4 pt-1 pb-4 stack-3">
        <PolicyNotice />
        <BudgetBanner user={me?.githubUsername} provider={me?.llmProvider} />
        <UseItWhenBackfill />

        {/* Keyed: a second capture gets a fresh Hand off (its repo and rows), not the first one's. */}
        {just && tab === "all" && <JustCaptured key={just.filename} captured={just} me={me} onMe={setMe} />}

        {loadError && <p role="alert" className="text-sm" style={{ color: "var(--danger)" }}>{loadError}</p>}
        {!rows && !loadError && <p className="text-sm" style={{ color: "var(--fg-muted)" }}>Loading…</p>}
        {rows && shown.length === 0 && !(just && tab === "all") && (
          <p className="text-sm leading-relaxed py-6" style={{ color: "var(--fg-muted)" }}>
            {tab === "all"
              ? "Nothing saved yet. Paste a link, a doc or notes below, and xkg saves what's worth keeping."
              : tab === "applied" ? "Nothing applied yet. Your coding agent marks a capture applied when it uses it." : "No archived captures."}
          </p>
        )}
        <p role="status" className="sr-only">{noted > 0 ? `Source check: ${noted} ${noted === 1 ? "capture has" : "captures have"} a note.` : ""}</p>
        <ul data-testid="capture-list" className="flex flex-col">
          {shown.map((r, i) => (
            <CaptureRowItem key={r.filename} row={r} last={i === shown.length - 1} onMoved={moved}
              notes={r.status === "inbox" ? flagNotes(checks[r.filename]) : []} />
          ))}
        </ul>
      </main>

      <div className="sticky bottom-0 z-10 px-4 pt-2.5" style={{ borderTop: LINE, background: "var(--bg)", paddingBottom: "calc(1rem + env(safe-area-inset-bottom))" }}>
        <div data-composer className="composer rounded-2xl flex items-end gap-2 py-1.5 pr-1.5 pl-3.5">
          <textarea
            aria-label="Content to capture"
            placeholder="Paste a link, a doc or notes…"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") void capture(); }}
            rows={content.includes("\n") || content.length > 60 ? 4 : 1}
            className="flex-1 min-w-0 resize-none bg-transparent py-2 text-base leading-normal focus:outline-hidden"
          />
          <button
            onClick={() => void capture()}
            disabled={!content.trim() || status === "loading"}
            aria-busy={status === "loading"}
            className="btn-primary shrink-0 min-h-11 w-32 px-3 rounded-xl font-semibold text-[15px] disabled:cursor-not-allowed"
          >
            {/* Fixed width: the label changes, the button doesn't move. Only the switch into loading animates. */}
            {status === "loading"
              ? <span data-label="loading" key="loading" aria-live="polite">{STAGE_LABELS[stage ?? "extracting"]}</span>
              : <span data-label="idle" key="idle">Capture</span>}
          </button>
        </div>
        {status === "error" && (
          <p role="alert" className="text-xs pt-2" style={{ color: "var(--danger)" }}>
            {error}
            {errorAction && <>{" "}<a href={errorAction.url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">{errorAction.label}</a></>}
          </p>
        )}
      </div>
    </div>
    </>
  );
}

function StatusLine({ progress }: { progress: CaptureProgress | undefined }) {
  const s = rowStatus(progress ?? null);
  if (!s) return null;
  const color = TONE_COLOR[s.tone];
  const detail = s.commit && s.detail?.includes(s.commit)
    ? <>{s.detail.split(s.commit)[0]}<code className="font-mono" style={{ color: "var(--fg)" }}>{s.commit}</code>{s.detail.split(s.commit)[1]}</>
    : s.detail;
  return (
    <p data-testid="row-status" className="flex items-baseline gap-2 text-[13px] leading-snug" style={{ color: "var(--fg-muted)" }}>
      <span aria-hidden="true" className="shrink-0 w-2 h-2 rounded-full self-center" style={{ background: color }} />
      <span className="min-w-0"><span className="font-medium" style={{ color }}>{s.label}</span>{detail && <> · {detail}</>}</span>
    </p>
  );
}

function CaptureRowItem({ row, last, notes, onMoved }: {
  row: Row;
  last: boolean;
  notes: string[];
  onMoved: (filename: string, to: "archived" | null) => void;
}) {
  const [menu, setMenu] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const menuRef = useRef<HTMLDivElement>(null);
  const title = row.summary || row.slug;

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !menuRef.current?.contains(e.target as Node)) setMenu(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [menu]);

  async function act(action: "archive" | "delete") {
    setBusy(true);
    setError("");
    setMenu(false);
    try {
      await post("/api/captures/" + action, { filename: row.filename });
      onMoved(row.filename, action === "archive" ? "archived" : null);
    } catch (err) {
      setError(err instanceof Error ? err.message : TRY_AGAIN);
      setBusy(false);
      setConfirming(false);
    }
  }

  return (
    <li className="py-3.5 stack-2 min-w-0" style={last ? undefined : { borderBottom: LINE }}>
      <div className="flex items-center gap-2 min-h-9">
        <span className="text-[13px]" style={{ color: "var(--fg-muted)" }}>
          {row.type ? `${typeLabel(row.type)} · ` : ""}{shortDate(row.date)}
        </span>
        {row.status === "inbox" && (
          <div ref={menuRef} className="ml-auto relative">
            <button
              type="button"
              aria-label={`More actions for ${title}`}
              aria-haspopup="menu"
              aria-expanded={menu}
              onClick={() => setMenu((m) => !m)}
              disabled={busy}
              className="w-9 h-9 grid place-items-center rounded-xl"
              style={{ color: "var(--fg-muted)" }}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" />
              </svg>
            </button>
            {menu && (
              <div role="menu" className="absolute right-0 top-10 z-20 min-w-40 rounded-xl p-1 flex flex-col"
                style={{ background: "var(--card-bg)", border: "1px solid var(--gold-low)", boxShadow: "var(--drawer-shadow)" }}>
                <button role="menuitem" type="button" onClick={() => void act("archive")}
                  className="text-left min-h-11 px-3 rounded-lg text-sm font-medium" style={{ color: "var(--fg)" }}>Archive</button>
                <button role="menuitem" type="button" onClick={() => { setMenu(false); setConfirming(true); }}
                  className="text-left min-h-11 px-3 rounded-lg text-sm font-medium" style={{ color: "var(--danger)" }}>Delete</button>
              </div>
            )}
          </div>
        )}
      </div>
      <Link href={captureHref(row.filename)} className="block text-base font-medium leading-snug" style={{ color: "var(--fg)" }}>
        {title}
      </Link>
      <StatusLine progress={row.progress} />
      {notes.map((n) => <p key={n} className="text-xs leading-relaxed" style={{ color: "var(--fg-muted)" }}>{n}</p>)}
      {confirming && (
        <div className="flex gap-2 pt-1">
          <button onClick={() => void act("delete")} disabled={busy} aria-busy={busy}
            className="btn-primary flex-1 py-2 rounded-xl font-medium text-sm">Delete for good</button>
          <button onClick={() => setConfirming(false)} disabled={busy}
            className="btn-secondary flex-1 py-2 rounded-xl font-medium text-sm">Keep it</button>
        </div>
      )}
      {error && <p role="alert" className="text-xs leading-relaxed" style={{ color: "var(--danger)" }}>{error}</p>}
    </li>
  );
}

function JustCaptured({ captured, me, onMe }: { captured: Captured; me: Me | null; onMe: (me: Me) => void }) {
  const { capture, filename, where } = captured;
  const fit = where?.repo ? where : null;
  const file = fit?.files[0];
  return (
    <article data-testid="just-captured" data-reveal className="rounded-2xl p-4 stack-3 min-w-0"
      style={{ background: "var(--card-bg)", border: "1px solid var(--gold-mid)" }}>
      <p role="status" className="flex items-center gap-2 text-[13px]" style={{ color: "var(--fg-muted)" }}>
        <svg className="saved-pop" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--fit-strong)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M20 6 9 17l-5-5" />
        </svg>
        Just captured{capture.inferredType ? ` · ${typeLabel(capture.inferredType)}` : ""}
      </p>
      <h2 className="text-[19px] font-semibold leading-snug" style={{ color: "var(--fg)" }}>{capture.inferredTitle}</h2>
      <p className="text-[15px] leading-relaxed" style={{ color: "var(--fg)" }}>{capture.coreIdea}</p>
      {fit && (
        <div className="pt-3 stack-2" style={{ borderTop: LINE }}>
          <p className="flex items-center gap-2 text-[13px]" style={{ color: "var(--fg-muted)" }}>
            <span aria-hidden="true" className="w-2 h-2 rounded-full shrink-0" style={{ background: fit.fit === "Strong fit" ? "var(--fit-strong)" : "var(--fit-possible)" }} />
            <span className="min-w-0"><span className="font-medium" style={{ color: fit.fit === "Strong fit" ? "var(--fit-strong)" : "var(--fit-possible)" }}>{fit.fit}</span> · in {fit.repo}</span>
          </p>
          {file && (
            <p className="text-sm leading-relaxed" style={{ color: "var(--fg-muted)" }}>
              <code className="font-mono text-xs px-1.5 py-0.5 rounded-lg" style={{ background: "var(--gold-faint)", color: "var(--fg)" }}>{file.path}</code>
              {file.why && <> {file.why}</>}
            </p>
          )}
          <HandOff
            filename={`inbox/${filename}`}
            repos={[fit.repo!, ...fit.also.map((a) => a.repo)]}
            handoffs={captured.handoff ? [{ repo: captured.handoff.repo, status: "pending", since: captured.handoff.since ?? "" }] : []}
          />
        </div>
      )}
      {/* A faster model, only after a slow capture */}
      {captured.usage && me && <ModelHint usage={captured.usage} me={me} onMe={onMe} />}
      <Link href={captureHref(filename)} className="btn-secondary min-h-11 rounded-xl text-sm font-medium grid place-items-center">
        Open
      </Link>
    </article>
  );
}
