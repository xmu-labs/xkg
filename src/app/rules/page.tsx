"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import Backdrop from "@/components/Backdrop";
import SettingsDrawer, { type Me } from "@/components/SettingsDrawer";
import Rules from "@/components/Rules";
import type { CaptureRow } from "@/lib/captures";
import { TRY_AGAIN } from "@/app/knowledge/ui";

/**
 * Rules for your AI on a page of its own, so the new layout's menu can reach
 * it (it also stays at the bottom of Your knowledge). Tags come from the
 * captures list, most used first.
 */
export default function RulesPage() {
  const [me, setMe] = useState<Me | null>(null);
  const [captures, setCaptures] = useState<CaptureRow[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    void fetch("/api/captures")
      .then(async (res) => {
        if (res.status === 401) return window.location.assign("/login");
        const data = (await res.json()) as { captures?: CaptureRow[]; error?: string };
        if (!res.ok || !data.captures) throw new Error(data.error ?? TRY_AGAIN);
        setCaptures(data.captures);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : TRY_AGAIN));
    void fetch("/api/me").then(async (res) => (res.ok ? setMe((await res.json()) as Me) : undefined)).catch(() => undefined);
  }, []);

  const tags = useMemo(() => {
    const n = new Map<string, number>();
    for (const c of captures ?? []) for (const t of c.tags) n.set(t, (n.get(t) ?? 0) + 1);
    return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t]) => t);
  }, [captures]);

  return (
    <>
    <Backdrop strength="quiet" />
    <main className="min-h-dvh flex flex-col px-4 py-8 max-w-xl mx-auto stack-4 wrap-anywhere">
      <div className="flex items-center gap-3">
        <Link href="/" className="min-h-11 -my-2 flex items-center text-sm font-medium" style={{ color: "var(--gold)" }}>
          ← Your knowledge
        </Link>
        <div className="ml-auto shrink-0">
          <SettingsDrawer me={me} onMe={setMe} newVersionAvailable={false} />
        </div>
      </div>
      <h1 className="text-xl font-semibold" style={{ color: "var(--fg)" }}>Rules for your AI</h1>
      {error && <p role="alert" className="text-sm" style={{ color: "var(--danger)" }}>{error}</p>}
      {!captures && !error && <p className="text-sm" style={{ color: "var(--fg-muted)" }}>Loading…</p>}
      {captures && tags.length === 0 && (
        <p className="text-sm leading-relaxed" style={{ color: "var(--fg-muted)" }}>
          Rules are made from captures that share a tag. Once your captures have tags, pick one here.
        </p>
      )}
      {tags.length > 0 && <Rules tags={tags} />}
    </main>
    </>
  );
}
