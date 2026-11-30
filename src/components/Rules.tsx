"use client";

import { useState } from "react";
import { CARD_STYLE, TRY_AGAIN, post } from "@/app/knowledge/ui";

/** Rules for your AI: turns the captures with a tag into rules in RULES.md, which briefings include. */
export default function Rules({ tags }: { tags: string[] }) {
  const [picked, setTag] = useState(tags[0]!);
  // The picked tag goes away when its last capture is deleted.
  const tag = tags.includes(picked) ? picked : tags[0]!;
  const [busy, setBusy] = useState(false);
  const [rules, setRules] = useState<{ topic: string; rules: string[] } | null>(null);
  const [error, setError] = useState("");

  async function make() {
    setBusy(true);
    setError("");
    setRules(null);
    try {
      setRules(await post<{ topic: string; rules: string[] }>("/api/rules", { tag }));
    } catch (err) {
      setError(err instanceof Error ? err.message : TRY_AGAIN);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section id="rules" className="rounded-2xl p-4 stack-2.5 min-w-0" style={CARD_STYLE}>
      <p className="eyebrow" style={{ color: "var(--gold)" }}>Rules for your AI</p>
      <p className="text-sm leading-relaxed" style={{ color: "var(--fg-muted)" }}>
        Turn what you saved under a tag into short rules. They go in RULES.md, and your AI gets them at the start of each session.
      </p>
      <select
        aria-label="Tag"
        value={tag}
        onChange={(e) => { setTag(e.target.value); setRules(null); }}
        className="field w-full min-w-0 rounded-xl px-3 py-2.5 text-base focus:outline-hidden"
      >
        {tags.map((t) => <option key={t} value={t}>{t}</option>)}
      </select>
      <button onClick={() => void make()} disabled={busy} aria-busy={busy}
        className="btn-secondary w-full py-2.5 rounded-xl font-medium text-sm">
        {busy ? "Making rules…" : "Make rules"}
      </button>
      {rules && (rules.rules.length > 0 ? (
        <ol className="stack-2 list-decimal pl-5">
          {rules.rules.map((r, i) => <li key={i} className="text-sm leading-relaxed" style={{ color: "var(--fg)" }}>{r}</li>)}
        </ol>
      ) : (
        <p className="text-sm" style={{ color: "var(--fg-muted)" }}>No captures with that tag to learn from.</p>
      ))}
      {error && <p role="alert" className="text-xs leading-relaxed" style={{ color: "var(--danger)" }}>{error}</p>}
    </section>
  );
}
