"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import ApplyIt, { ApplyFiles, applyWhere, explainFiles } from "@/components/ApplyIt";
import HandOff from "@/components/HandOff";
import { useNewLayout } from "@/lib/new-layout";
import { captureTrail, type StepState, type TrailStep } from "@/lib/capture-trail";
import Backdrop from "@/components/Backdrop";
import SettingsDrawer, { type Me } from "@/components/SettingsDrawer";
import type { CaptureDetail } from "@/lib/capture-detail";
import { CARD_STYLE, TRY_AGAIN, captureHref, post, shortDate } from "../ui";

/**
 * One capture, read again: everything its file holds except the raw capture
 * and source text, which "Open in GitHub" covers. Read-only apart from
 * Archive and Delete for inbox captures.
 */

const TYPE_LABELS: Record<string, string> = {
  article: "Article", blog: "Blog", research: "Research", transcript: "Transcript",
  notes: "Notes", post: "Post", book: "Book", url: "Link",
};
const STATUS_LABELS: Record<CaptureDetail["status"], string> = { inbox: "Inbox", applied: "Applied", archived: "Archived" };

function domain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function Card({ label, children, testId }: { label: string; children: React.ReactNode; testId?: string }) {
  return (
    <section data-testid={testId} className="rounded-2xl p-4 stack-2.5 min-w-0" style={CARD_STYLE}>
      <h2 className="eyebrow" style={{ color: "var(--gold)" }}>{label}</h2>
      {children}
    </section>
  );
}

export default function CapturePage() {
  const params = useParams<{ name: string }>();
  let name = params.name ?? "";
  try { name = decodeURIComponent(name); } catch { /* already decoded */ }
  // Keyed by name, so following a link to another capture starts fresh.
  return <CaptureLoader key={name} filename={`${name}.md`} />;
}

function CaptureLoader({ filename }: { filename: string }) {
  const [capture, setCapture] = useState<CaptureDetail | null>(null);
  const [error, setError] = useState("");
  const [me, setMe] = useState<Me | null>(null);

  useEffect(() => {
    void fetch("/api/me")
      .then(async (res) => (res.ok ? setMe((await res.json()) as Me) : undefined))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    void fetch(`/api/captures/read?name=${encodeURIComponent(filename)}`)
      .then(async (res) => {
        if (res.status === 401) return window.location.assign("/login");
        const data = (await res.json().catch(() => ({}))) as { capture?: CaptureDetail; error?: string };
        if (!res.ok || !data.capture) throw new Error(res.status === 400 ? "This capture can't be opened." : data.error ?? TRY_AGAIN);
        setCapture(data.capture);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : TRY_AGAIN));
  }, [filename]);

  const newLayout = useNewLayout();
  // In the new layout the captures list is the home.
  const back = newLayout ? "/" : `/knowledge${capture && capture.status !== "inbox" ? `?tab=${capture.status}` : ""}`;

  return (
    <>
    <Backdrop strength="quiet" />
    <main className="min-h-dvh flex flex-col px-4 py-8 max-w-xl mx-auto stack-4 wrap-anywhere">
      <div className="flex items-center gap-3">
        <Link href={back} className="min-h-11 -my-2 flex items-center text-sm font-medium" style={{ color: "var(--gold)" }}>
          ← Your knowledge
        </Link>
        <div className="ml-auto shrink-0">
          <SettingsDrawer me={me} onMe={setMe} newVersionAvailable={false} />
        </div>
      </div>

      {error && <p role="alert" className="text-sm" style={{ color: "var(--danger)" }}>{error}</p>}
      {!capture && !error && <p className="text-sm" style={{ color: "var(--fg-muted)" }}>Loading…</p>}
      {capture && (newLayout
        ? <TrailView capture={capture} onCapture={setCapture} />
        : <CaptureView capture={capture} onCapture={setCapture} />)}
    </main>
    </>
  );
}

function CaptureView({ capture: c, onCapture }: { capture: CaptureDetail; onCapture: (c: CaptureDetail) => void }) {
  const meta = [c.date && shortDate(c.date), c.type && (TYPE_LABELS[c.type] ?? c.type), STATUS_LABELS[c.status]].filter(Boolean).join(" · ");
  return (
    <div className="w-full min-w-0 stack-3">
      <div className="stack-1.5">
        <h1 className="text-xl font-semibold leading-snug" style={{ color: "var(--fg)" }}>{c.title}</h1>
        <p className="text-sm" style={{ color: "var(--fg-muted)" }}>{meta}</p>
        {c.url && (
          <a href={c.url} target="_blank" rel="noopener noreferrer" className="inline-block text-sm font-medium py-1" style={{ color: "var(--gold)" }}>
            Read the source on {domain(c.url)} ↗
          </a>
        )}
      </div>

      {c.tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {c.tags.map((tag) => (
            <span key={tag} className="text-[11px] px-2.5 py-1 rounded-full font-medium"
              style={{ background: "var(--gold-faint)", color: "var(--gold)", border: "1px solid var(--gold-low)" }}>
              {tag}
            </span>
          ))}
        </div>
      )}

      {c.lowConfidence && (
        <p role="note" className="text-sm leading-relaxed" style={{ color: "var(--danger)" }}>
          The extraction was unsure. Check the source before you act on it.
        </p>
      )}

      {c.coreIdea && (
        <Card label="Core idea">
          <p className="text-sm leading-relaxed" style={{ color: "var(--fg)" }}>{c.coreIdea}</p>
        </Card>
      )}

      {c.useItWhen && (
        <Card label="When it helps">
          <p className="text-sm leading-relaxed" style={{ color: "var(--fg)" }}>{c.useItWhen}</p>
        </Card>
      )}

      <ApplyIt
        where={applyWhere(c.where)}
        advice={c.advice}
        handoff={c.where?.repo && c.status !== "archived" ? {
          filename: `${c.status}/${c.filename}`,
          repos: [c.where.repo, ...(c.where.also ?? []).map((a) => a.repo)],
          handoffs: c.handoffs ?? [],
        } : undefined}
        explain={c.where?.repo ? {
          auto: c.where.fit === "Strong fit",
          onRequest: async () => {
            if (!c.where) return;
            const files = await explainFiles(c.filename, c.where.files);
            onCapture({ ...c, where: { ...c.where, files } });
          },
        } : undefined}
      />

      {c.takeaways.length > 0 && (
        <Card label="Takeaways">
          <ul className="stack-2.5">
            {c.takeaways.map((t, i) => (
              <li key={i} className="flex gap-2.5 text-sm leading-relaxed">
                <span className="mt-0.5 shrink-0 select-none" style={{ color: "var(--gold)" }}>–</span>
                <span style={{ color: "var(--fg-muted)" }}>{t}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {c.applications.length > 0 && (
        <Card label={c.applications.length > 1 ? `Applied ${c.applications.length} times` : "Applied"} testId="applied">
          <ul className="stack-2">
            {c.applications.map((a, i) => (
              <li key={i} className="text-sm leading-relaxed" style={{ color: "var(--fg-muted)" }}>
                <span style={{ color: "var(--fg)" }}>{shortDate(a.date)}</span>
                {a.commit && <> · commit <code className="font-mono text-[12px]">{a.commit.slice(0, 7)}</code></>}
                {a.target && <> · <code className="font-mono text-[12px]">{a.target}</code></>}
                {a.outcome && <> · {a.outcome}</>}
                {a.note && <span className="block">{a.note}</span>}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {c.links.length > 0 && (
        <Card label="Links to memory" testId="links">
          <ul className="stack-1">
            {c.links.map((l) => (
              <li key={l.name}>
                <Link href={captureHref(l.name)} className="block rounded-xl py-2 min-h-11">
                  <span className="block text-sm font-medium leading-snug" style={{ color: "var(--fg)" }}>{l.summary || l.slug.replace(/-/g, " ")}</span>
                  {l.note && <span className="block text-xs leading-relaxed mt-0.5" style={{ color: "var(--fg-muted)" }}>{l.note}</span>}
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {c.evidence.length > 0 && (
        <details className="rounded-2xl p-4 min-w-0" style={CARD_STYLE}>
          <summary className="eyebrow cursor-pointer min-h-6" style={{ color: "var(--gold)" }}>Show evidence</summary>
          <div className="stack-3 pt-3">
            {c.evidence.map((e) => (
              <div key={e.label} className="stack-1.5">
                <p className="text-xs font-medium" style={{ color: "var(--fg)" }}>{e.label}</p>
                {e.quotes.map((q, i) => (
                  <blockquote key={i} className="text-sm pl-3 leading-relaxed"
                    style={{ color: "var(--fg-muted)", borderLeft: "2px solid var(--gold-quote)" }}>
                    {q}
                  </blockquote>
                ))}
              </div>
            ))}
          </div>
        </details>
      )}

      <p className="text-xs text-center pt-1">
        <a href={c.fileUrl} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2" style={{ color: "var(--fg-muted)" }}>
          Open in GitHub
        </a>
      </p>

      {c.status === "inbox" && <Actions filename={c.filename} />}
    </div>
  );
}

const DOT: Record<StepState, React.CSSProperties> = {
  done: { background: "var(--gold)" },
  current: { background: "var(--fit-possible)" },
  todo: { border: "2px solid var(--gold-mid)" },
  skipped: { border: "2px dashed var(--gold-mid)" },
};
const FIT_COLOR: Record<string, string> = { "Strong fit": "var(--fit-strong)", "Possible fit": "var(--fit-possible)" };

/**
 * The new layout's capture page: the capture's trail from learned to applied
 * (Captured, Matched, Handed off, Applied), then the rest of the file folded.
 */
function TrailView({ capture: c, onCapture }: { capture: CaptureDetail; onCapture: (c: CaptureDetail) => void }) {
  const type = c.type && (TYPE_LABELS[c.type] ?? c.type);
  const steps = captureTrail(c);
  return (
    <div className="w-full min-w-0 stack-4">
      <div className="stack-1.5">
        <h1 className="text-[22px] font-semibold leading-tight" style={{ color: "var(--fg)" }}>{c.title}</h1>
        <p className="text-sm" style={{ color: "var(--fg-muted)" }}>
          {[type, c.status === "archived" ? "Archived" : null].filter(Boolean).join(" · ")}
          {c.url && <>{type || c.status === "archived" ? " · " : ""}<a href={c.url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">Read the source on {domain(c.url)} ↗</a></>}
        </p>
        {c.useItWhen && <p className="text-sm leading-relaxed" style={{ color: "var(--fg-muted)" }}>{c.useItWhen}</p>}
      </div>

      {c.lowConfidence && (
        <p role="note" className="text-sm leading-relaxed" style={{ color: "var(--danger)" }}>
          The extraction was unsure. Check the source before you act on it.
        </p>
      )}

      <ol aria-label="Trail" data-testid="trail" className="flex flex-col">
        {steps.map((s, i) => (
          <li key={s.key} data-state={s.state} className="flex gap-3.5 min-w-0">
            <div className="flex flex-col items-center shrink-0" aria-hidden="true">
              <span className="w-3 h-3 rounded-full mt-1 box-border"
                style={s.key === "matched" && s.fit && FIT_COLOR[s.fit] ? { background: FIT_COLOR[s.fit] } : DOT[s.state]} />
              {i < steps.length - 1 && <span className="flex-1 w-0.5" style={{ background: s.state === "todo" ? "var(--gold-faint)" : "var(--gold-mid)" }} />}
            </div>
            <div className={`min-w-0 flex-1 stack-1.5 ${i < steps.length - 1 ? "pb-5" : ""}`}>
              <StepTitle step={s} />
              <StepBody step={s} capture={c} onCapture={onCapture} />
            </div>
          </li>
        ))}
      </ol>

      {c.takeaways.length > 0 && (
        <details className="pt-3 min-w-0" style={{ borderTop: "1px solid var(--gold-faint)" }}>
          <summary className="text-sm font-medium cursor-pointer min-h-11 flex items-center" style={{ color: "var(--fg-muted)" }}>
            {c.takeaways.length === 1 ? "1 takeaway" : `${c.takeaways.length} takeaways`}
          </summary>
          <ul className="stack-2.5 pt-1">
            {c.takeaways.map((t, i) => (
              <li key={i} className="flex gap-2.5 text-sm leading-relaxed">
                <span className="mt-0.5 shrink-0 select-none" style={{ color: "var(--gold)" }}>–</span>
                <span style={{ color: "var(--fg-muted)" }}>{t}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {c.links.length > 0 && (
        <Card label="Links to memory" testId="links">
          <ul className="stack-1">
            {c.links.map((l) => (
              <li key={l.name}>
                <Link href={captureHref(l.name)} className="block rounded-xl py-2 min-h-11">
                  <span className="block text-sm font-medium leading-snug" style={{ color: "var(--fg)" }}>{l.summary || l.slug.replace(/-/g, " ")}</span>
                  {l.note && <span className="block text-xs leading-relaxed mt-0.5" style={{ color: "var(--fg-muted)" }}>{l.note}</span>}
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {c.evidence.length > 0 && (
        <details className="pt-3 min-w-0" style={{ borderTop: "1px solid var(--gold-faint)" }}>
          <summary className="text-sm font-medium cursor-pointer min-h-11 flex items-center" style={{ color: "var(--fg-muted)" }}>Show evidence</summary>
          <div className="stack-3 pt-1">
            {c.evidence.map((e) => (
              <div key={e.label} className="stack-1.5">
                <p className="text-xs font-medium" style={{ color: "var(--fg)" }}>{e.label}</p>
                {e.quotes.map((q, i) => (
                  <blockquote key={i} className="text-sm pl-3 leading-relaxed" style={{ color: "var(--fg-muted)", borderLeft: "2px solid var(--gold-quote)" }}>{q}</blockquote>
                ))}
              </div>
            ))}
          </div>
        </details>
      )}

      <p className="text-xs text-center pt-1">
        <a href={c.fileUrl} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2" style={{ color: "var(--fg-muted)" }}>
          Open in GitHub
        </a>
      </p>

      {c.status === "inbox" && <Actions filename={c.filename} home="/" />}
    </div>
  );
}

function StepTitle({ step: s }: { step: TrailStep }) {
  const muted = s.state === "todo" || s.state === "skipped";
  return (
    <p className="text-[13px] font-semibold" style={{ color: muted ? "var(--fg-muted)" : "var(--fg)" }}>
      {s.title}
      {s.key === "matched" && s.fit && (
        <> · <span style={{ color: FIT_COLOR[s.fit] ?? "var(--fg-muted)" }}>{s.fit}</span>{s.repo && <> in {s.repo}</>}</>
      )}
      {s.key !== "matched" && s.date && shortDate(s.date) && <> · {shortDate(s.date)}</>}
    </p>
  );
}

function StepBody({ step: s, capture: c, onCapture }: { step: TrailStep; capture: CaptureDetail; onCapture: (c: CaptureDetail) => void }) {
  const text = s.text && <p className="text-sm leading-relaxed" style={{ color: "var(--fg-muted)" }}>{s.text}</p>;
  if (s.key === "matched") {
    const where = applyWhere(c.where);
    // Nothing fits in code: the capture's general advice still says how to use it.
    if (!where) return (text || c.advice) ? (
      <div className="stack-1.5">
        {text}
        {c.advice && <p data-testid="advice" className="text-sm leading-relaxed" style={{ color: "var(--fg)" }}>{c.advice}</p>}
      </div>
    ) : null;
    return (
      <div className="stack-3 text-sm">
        <ApplyFiles
          where={where}
          explain={{
            auto: where.fit === "Strong fit",
            onRequest: async () => {
              if (!c.where) return;
              const files = await explainFiles(c.filename, c.where.files);
              onCapture({ ...c, where: { ...c.where, files } });
            },
          }}
        />
      </div>
    );
  }
  if (s.key === "handed" && c.where?.repo && c.status !== "archived") {
    // The repo whose row the trail shows comes first, so the card and the step agree.
    const all = [c.where.repo, ...(c.where.also ?? []).map((a) => a.repo)];
    const shownRepo = s.handoff?.repo;
    const repos = shownRepo ? [shownRepo, ...all.filter((r) => r.toLowerCase() !== shownRepo.toLowerCase())] : all;
    return (
      <div className="stack-1.5">
        {s.state === "skipped" && text}
        <HandOff filename={`${c.status}/${c.filename}`} repos={repos} handoffs={c.handoffs ?? []} />
      </div>
    );
  }
  if (s.key === "applied" && s.applications.length > 0) {
    return (
      <ul className="stack-2">
        {s.applications.map((a, i) => (
          <li key={i} className="text-sm leading-relaxed" style={{ color: "var(--fg-muted)" }}>
            {i > 0 && <span style={{ color: "var(--fg)" }}>{shortDate(a.date)} · </span>}
            {a.commit ? <>commit <code className="font-mono text-[12px]" style={{ color: "var(--fg)" }}>{a.commit}</code></> : "No commit"}
            {a.target && <> · <code className="font-mono text-[12px]">{a.target}</code></>}
            {a.outcome && <> · {a.outcome}</>}
            {a.note && <span className="block">{a.note}</span>}
          </li>
        ))}
      </ul>
    );
  }
  return text || null;
}

function Actions({ filename, home = "/knowledge" }: { filename: string; home?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");

  async function act(action: "archive" | "delete") {
    setBusy(true);
    setError("");
    try {
      await post("/api/captures/" + action, { filename });
      router.push(home);
    } catch (err) {
      setError(err instanceof Error ? err.message : TRY_AGAIN);
      setBusy(false);
      setConfirming(false);
    }
  }

  return (
    <div className="stack-2">
      {confirming ? (
        <div className="flex gap-2">
          <button onClick={() => void act("delete")} disabled={busy} aria-busy={busy}
            className="btn-primary flex-1 py-2.5 rounded-xl font-medium text-sm">Delete for good</button>
          <button onClick={() => setConfirming(false)} disabled={busy}
            className="btn-secondary flex-1 py-2.5 rounded-xl font-medium text-sm">Keep it</button>
        </div>
      ) : (
        <div className="flex gap-2">
          <button onClick={() => void act("archive")} disabled={busy} aria-busy={busy}
            className="btn-secondary flex-1 py-2.5 rounded-xl font-medium text-sm">Archive</button>
          <button onClick={() => setConfirming(true)} disabled={busy}
            className="btn-secondary flex-1 py-2.5 rounded-xl font-medium text-sm">Delete</button>
        </div>
      )}
      {error && <p role="alert" className="text-xs leading-relaxed" style={{ color: "var(--danger)" }}>{error}</p>}
    </div>
  );
}
