"use client";

import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { PROVIDERS, type LlmProvider as Provider } from "@/lib/providers";
import { speedRow } from "@/lib/model-speed";
import CodeRepos from "./CodeRepos";
import AiSpend from "./AiSpend";
import { money, type SpendSummary } from "@/lib/spend-format";
import { setNewLayout, useNewLayout } from "@/lib/new-layout";
import { ALWAYS_ON_APPS, ALWAYS_ON_LINE } from "@/lib/always-on-line";

/** Dispatch on window to open the drawer on Settings. */
export const OPEN_SETTINGS_EVENT = "xkg:open-settings";

export interface Me {
  githubUsername: string;
  displayName: string;
  avatarUrl: string;
  hasCustomAvatar: boolean;
  hasMcpKey: boolean;
  hasPin: boolean;
  /** Provider of the saved LLM key; absent on older servers. */
  llmProvider?: Provider;
  /** Last four characters of the saved key. */
  llmKeyHint?: string | null;
  llmModel?: string | null;
  llmEffort?: Effort | null;
  defaultModel?: string;
  /** "model/effort" the faster-model hint was kept for. */
  modelNudgeDismissedFor?: string | null;
  /** Whether this server can ask TypeSafe's Jev where a capture applies; absent on older servers. */
  jevAvailable?: boolean;
  /** Whether Jev decides where a capture applies (false: the user's model only). */
  jevMatching?: boolean;
  /** `owner/name` of the GitHub repo that holds the captures; null before onboarding. */
  knowledgeRepo?: string | null;
  version: string;
}

type Effort = "low" | "medium" | "high";
const OTHER_MODEL = "__other__";

function isCustomModel(me: Me | null | undefined): boolean {
  const saved = me?.llmModel;
  if (!saved || !me?.llmProvider) return false;
  return !(PROVIDERS[me.llmProvider].models as readonly string[]).includes(saved);
}

const MATCHER_OPTIONS: ReadonlyArray<{ value: boolean; label: string }> = [
  { value: true, label: "Jev (TypeSafe)" },
  { value: false, label: "Your model" },
];

const EFFORT_OPTIONS: ReadonlyArray<{ value: Effort | null; label: string }> = [
  { value: null, label: "Auto" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
];

type Theme = "light" | "dark";

const MENU_PAGES: ReadonlyArray<{ href: string; label: string; hint?: string }> = [
  { href: "/", label: "Capture" },
  { href: "/knowledge", label: "Your knowledge", hint: "Everything you captured" },
];

/** Matches --motion-sheet-out: the panel unmounts once its slide-out ends. */
const SHEET_OUT_MS = 200;

const INPUT_CLASS =
  "field w-full rounded-xl px-3 py-2.5 text-base focus:outline-hidden";
const CARD_STYLE: React.CSSProperties = {
  background: "var(--card-bg)",
  border: "1px solid var(--gold-faint)",
};

function readTheme(): Theme {
  try {
    const stored = localStorage.getItem("xkg-theme") ?? localStorage.getItem("xmu-theme") ?? localStorage.getItem("mnemos-theme");
    if (stored === "dark" || stored === "light") return stored;
  } catch { /* private mode */ }
  if (typeof document !== "undefined" && document.documentElement.getAttribute("data-theme") === "light") {
    return "light";
  }
  return "dark";
}

function applyTheme(theme: Theme) {
  document.documentElement.setAttribute("data-theme", theme);
  try { localStorage.setItem("xkg-theme", theme); } catch { /* ignore */ }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", theme === "dark" ? "#11131A" : "#F2F1F6");
}

function mcpCommand(key: string): string {
  return `npx -y @xmu-labs/xkg@latest serve-mcp --key ${key}`;
}

function compressAvatar(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const size = 192;
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        URL.revokeObjectURL(url);
        reject(new Error("Could not process image."));
        return;
      }
      const side = Math.min(img.width, img.height);
      const sx = (img.width - side) / 2;
      const sy = (img.height - side) / 2;
      ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL("image/jpeg", 0.82));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read image."));
    };
    img.src = url;
  });
}

function SectionLabel({ children }: { children: string }) {
  return (
    <p className="eyebrow px-1 mb-2" style={{ color: "var(--gold)" }}>
      {children}
    </p>
  );
}

/**
 * The avatar photo, or `fallback` when there is none or it fails to load. A
 * fast 404 can fire before hydration, when React isn't listening yet, so the
 * ref also checks for an image that already finished with no pixels.
 */
/** Tracks prefers-reduced-motion, so the panel can fade instead of slide. */
const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
function useReducedMotion(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia(REDUCED_MOTION);
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    () => window.matchMedia(REDUCED_MOTION).matches,
    () => false,
  );
}

function AvatarImage({ src, size, fallback }: { src?: string; size: number; fallback: React.ReactNode }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const checkLoaded = useCallback((img: HTMLImageElement | null) => {
    if (img?.complete && img.naturalWidth === 0) setFailedSrc(img.getAttribute("src"));
  }, []);
  if (!src || failedSrc === src) return <>{fallback}</>;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img ref={checkLoaded} src={src} alt="" width={size} height={size} onError={() => setFailedSrc(src)}
      className="w-full h-full object-cover" />
  );
}

export default function SettingsDrawer({
  me,
  onMe,
  newVersionAvailable,
}: {
  me: Me | null;
  onMe: (me: Me) => void;
  newVersionAvailable: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [visible, setVisible] = useState(false);
  // The panel opens on the menu; Settings is one level in.
  const [view, setView] = useState<"menu" | "settings">("menu");
  const pathname = usePathname();
  const router = useRouter();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [theme, setTheme] = useState<Theme>(() =>
    typeof document === "undefined" ? "dark" : readTheme(),
  );
  const newLayout = useNewLayout();
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const openedFromPop = useRef(false);
  // Set while a close is under way, so the popstate that close() itself
  // triggers with history.back() doesn't run the teardown a second time.
  const closing = useRef(false);

  const [displayName, setDisplayName] = useState("");
  const [profileStatus, setProfileStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [profileError, setProfileError] = useState("");

  const [mcpKey, setMcpKey] = useState<string | null>(null);
  const [keyStatus, setKeyStatus] = useState<"idle" | "loading" | "error">("idle");
  const [keyError, setKeyError] = useState("");
  const [copied, setCopied] = useState(false);

  const [currentPin, setCurrentPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [pinStatus, setPinStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [pinError, setPinError] = useState("");

  const [llmProvider, setLlmProvider] = useState<Provider>("anthropic");
  const [llmKey, setLlmKey] = useState("");
  const [llmModel, setLlmModel] = useState("");
  const [llmEffort, setLlmEffort] = useState<Effort | null>(null);
  const [jevMatching, setJevMatching] = useState(true);
  const [llmStatus, setLlmStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [llmError, setLlmError] = useState("");
  // True when the saved model isn't in the list, or the user picked "Other model…".
  const [customModel, setCustomModel] = useState(false);
  const providerSelectId = useId();
  const keyInputId = useId();
  const modelSelectId = useId();
  const modelInputId = useId();

  const [signingOut, setSigningOut] = useState(false);

  const deleteInputId = useId();
  const nameInputId = useId();
  const pinPanelId = useId();
  const [pinOpen, setPinOpen] = useState(false);
  const reduceMotion = useReducedMotion();
  const [urlCopied, setUrlCopied] = useState(false);
  const [lineCopied, setLineCopied] = useState(false);
  // The deployment this page came from, so previews hand out their own URL.
  // The panel only renders in the browser, so window is always there when it's read.
  const connectorUrl = typeof window === "undefined" ? "https://xkg.xmu.sh/api/mcp" : `${window.location.origin}/api/mcp`;
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [deleteStatus, setDeleteStatus] = useState<"idle" | "deleting" | "error">("idle");
  const [deleteError, setDeleteError] = useState("");

  const cleanup = useCallback(() => {
    setMcpKey(null);
    setKeyError("");
    setKeyStatus("idle");
    setCopied(false);
    setCurrentPin("");
    setNewPin("");
    setConfirmPin("");
    setPinError("");
    setPinStatus("idle");
    setPinOpen(false);
    setProfileError("");
    setProfileStatus("idle");
    setLlmKey("");
    setLlmError("");
    setLlmStatus("idle");
    setDeleteOpen(false);
    setDeleteConfirm("");
    setDeleteStatus("idle");
    setDeleteError("");
    if (fileRef.current) fileRef.current.value = "";
  }, []);

  const close = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    cleanup();
    setVisible(false);
    window.setTimeout(() => setOpen(false), SHEET_OUT_MS);
    triggerRef.current?.focus();
    if (openedFromPop.current && window.history.state?.xkgDrawer) {
      openedFromPop.current = false;
      window.history.back();
    }
  }, [cleanup]);

  // The profile the form was last filled from; null until one has loaded.
  const filledFrom = useRef<Me | null>(null);

  const fillForm = useCallback((from: Me | null) => {
    filledFrom.current = from;
    setDisplayName(from?.displayName ?? "");
    setLlmProvider(from?.llmProvider ?? "anthropic");
    setLlmModel(from?.llmModel ?? "");
    setCustomModel(isCustomModel(from));
    setLlmEffort(from?.llmEffort ?? null);
    setJevMatching(from?.jevMatching ?? true);
  }, []);

  // Opened before /api/me answered: fill the form once the profile arrives,
  // instead of keeping the empty defaults (which read as Anthropic).
  useEffect(() => {
    if (open && me && !filledFrom.current) fillForm(me);
  }, [open, me, fillForm]);

  const openDrawer = useCallback(() => {
    fillForm(me);
    closing.current = false;
    setView("menu");
    setOpen(true);
    requestAnimationFrame(() => setVisible(true));
    openedFromPop.current = true;
    window.history.pushState({ xkgDrawer: true }, "");
  }, [me, fillForm]);

  // Other parts of the page (the budget banner) can open Settings directly.
  useEffect(() => {
    function onOpenSettings() {
      if (!open) openDrawer();
      setView("settings");
    }
    window.addEventListener(OPEN_SETTINGS_EVENT, onOpenSettings);
    return () => window.removeEventListener(OPEN_SETTINGS_EVENT, onOpenSettings);
  }, [open, openDrawer]);

  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
      if (e.key !== "Tab" || !panelRef.current) return;
      const focusable = panelRef.current.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }

    function onPop() {
      openedFromPop.current = false;
      if (closing.current) return;
      closing.current = true;
      cleanup();
      setVisible(false);
      window.setTimeout(() => setOpen(false), SHEET_OUT_MS);
    }

    window.addEventListener("keydown", onKey);
    window.addEventListener("popstate", onPop);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("popstate", onPop);
    };
  }, [open, close, cleanup]);

  // Focus the panel's first control on open and on every switch between menu and Settings.
  useEffect(() => {
    if (open) closeRef.current?.focus();
  }, [open, view]);

  /**
   * Goes to another page from the menu. The menu added a history entry when it
   * opened; replacing it keeps Back stepping through pages, not menus.
   */
  function go(e: React.MouseEvent<HTMLAnchorElement>, href: string) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    if (href === pathname) {
      close();
      return;
    }
    openedFromPop.current = false;
    closing.current = true;
    cleanup();
    if (window.history.state?.xkgDrawer) router.replace(href);
    else router.push(href);
  }

  /** Opens Settings scrolled to one section (the new layout's menu links there). */
  function openSettingsAt(id: string) {
    setView("settings");
    requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: "start" }));
  }

  /** The home swaps its whole screen, so the menu closes first and the layout changes once it's gone. */
  function chooseLayout(on: boolean) {
    if (on === newLayout) return;
    close();
    window.setTimeout(() => setNewLayout(on), SHEET_OUT_MS);
  }

  function chooseTheme(next: Theme) {
    setTheme(next);
    applyTheme(next);
  }

  async function saveName() {
    setProfileStatus("saving");
    setProfileError("");
    try {
      const res = await fetch("/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      onMe(await res.json() as Me);
      setProfileStatus("saved");
      window.setTimeout(() => setProfileStatus("idle"), 1500);
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : "Could not save name");
      setProfileStatus("error");
    }
  }

  const providerChanged = Boolean(me?.llmProvider) && llmProvider !== me?.llmProvider;
  const llmDirty =
    providerChanged ||
    llmKey.trim() !== "" ||
    llmModel.trim() !== (me?.llmModel ?? "") ||
    llmEffort !== (me?.llmEffort ?? null) ||
    (Boolean(me?.jevAvailable) && jevMatching !== (me?.jevMatching ?? true));
  // Keys don't carry across providers, so a switch can't be saved without one.
  const llmReady = llmDirty && (!providerChanged || llmKey.trim() !== "");
  // Each provider's default is first in its list; the server's is authoritative for the saved one.
  const fastest = speedRow(llmProvider);
  const providerDefault = providerChanged || !me?.defaultModel ? PROVIDERS[llmProvider].models[0] : me.defaultModel;

  // Native adapters and OpenRouter take an effort setting; the other
  // OpenAI-compatible providers leave reasoning to each model.
  const effortApplies = !PROVIDERS[llmProvider].baseUrl || llmProvider === "openrouter";

  function chooseProvider(next: Provider) {
    setLlmProvider(next);
    // A model ID belongs to one provider: start the new one on its default.
    setLlmModel(next === me?.llmProvider ? me?.llmModel ?? "" : "");
    setCustomModel(next === me?.llmProvider && isCustomModel(me));
  }

  async function saveLlm() {
    setLlmStatus("saving");
    setLlmError("");
    try {
      const res = await fetch("/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(providerChanged ? { llmProvider } : {}),
          ...(llmKey.trim() ? { llmApiKey: llmKey.trim() } : {}),
          llmModel: llmModel.trim() || null,
          llmEffort,
          ...(me?.jevAvailable ? { jevMatching } : {}),
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      onMe(await res.json() as Me);
      setLlmKey("");
      setLlmStatus("saved");
      window.setTimeout(() => setLlmStatus("idle"), 1500);
    } catch (err) {
      setLlmError(err instanceof Error ? err.message : "Could not save model");
      setLlmStatus("error");
    }
  }

  async function onPickAvatar(file: File | undefined) {
    if (!file) return;
    setProfileStatus("saving");
    setProfileError("");
    try {
      const avatarData = await compressAvatar(file);
      const res = await fetch("/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ avatarData }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      onMe(await res.json() as Me);
      setProfileStatus("saved");
      window.setTimeout(() => setProfileStatus("idle"), 1500);
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : "Could not save photo");
      setProfileStatus("error");
    }
  }

  async function resetAvatar() {
    setProfileStatus("saving");
    setProfileError("");
    try {
      const res = await fetch("/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ avatarData: null }),
      });
      if (!res.ok) throw new Error("Could not reset photo");
      onMe(await res.json() as Me);
      setProfileStatus("idle");
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : "Could not reset photo");
      setProfileStatus("error");
    }
  }

  async function handleGenerateKey() {
    if (!window.confirm("Generate a new MCP key? Any existing key will immediately stop working.")) return;
    setKeyStatus("loading");
    setKeyError("");
    try {
      const res = await fetch("/api/rotate-key", { method: "POST" });
      if (res.status === 401) {
        window.location.href = "/login";
        return;
      }
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      const data = await res.json() as { apiKey: string };
      setMcpKey(data.apiKey);
      setKeyStatus("idle");
    } catch (err) {
      setKeyError(err instanceof Error ? err.message : "Failed to generate key");
      setKeyStatus("error");
    }
  }

  async function copyConnectorUrl() {
    try {
      await navigator.clipboard.writeText(connectorUrl);
      setUrlCopied(true);
      window.setTimeout(() => setUrlCopied(false), 1500);
    } catch { /* clipboard unavailable */ }
  }

  async function copyAlwaysOnLine() {
    try {
      await navigator.clipboard.writeText(ALWAYS_ON_LINE);
      setLineCopied(true);
      window.setTimeout(() => setLineCopied(false), 1500);
    } catch { /* clipboard unavailable */ }
  }

  async function handleCopy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard unavailable */ }
  }

  async function handleChangePin() {
    if (newPin !== confirmPin) {
      setPinStatus("error");
      setPinError("New PIN and confirmation do not match.");
      return;
    }
    setPinStatus("saving");
    setPinError("");
    try {
      const res = await fetch("/api/pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPin, newPin }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      setCurrentPin("");
      setNewPin("");
      setConfirmPin("");
      setPinStatus("saved");
      window.setTimeout(() => setPinStatus("idle"), 1500);
    } catch (err) {
      setPinError(err instanceof Error ? err.message : "Could not change PIN");
      setPinStatus("error");
    }
  }

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      window.location.href = "/login";
    }
  }

  async function handleDeleteAccount() {
    setDeleteStatus("deleting");
    setDeleteError("");
    try {
      const res = await fetch("/api/account", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: deleteConfirm }),
      });
      if (res.status === 401) {
        window.location.href = "/login";
        return;
      }
      const data = await res.json().catch(() => ({})) as { error?: string; githubRevoked?: boolean };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      // If GitHub couldn't confirm the revocation, the sign-in page tells them to do it there.
      window.location.href = data.githubRevoked ? "/login?deleted=1" : "/login?deleted=1&revoke=1";
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Could not delete account");
      setDeleteStatus("error");
    }
  }

  const avatar = me?.avatarUrl;
  const deleteConfirmed =
    Boolean(me) && deleteConfirm.trim().toLowerCase() === me?.githubUsername.toLowerCase();

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={openDrawer}
        aria-label="Menu"
        aria-haspopup="dialog"
        aria-expanded={open}
        className="relative shrink-0 flex items-center justify-center rounded-xl"
        style={{ width: 44, height: 44, border: "1px solid var(--gold-faint)", color: "var(--fg)" }}
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M4 7h16M4 12h16M4 17h16" />
        </svg>
      </button>

      {open && (
        <div className="fixed inset-0 z-80" role="presentation">
          <div
            className="absolute inset-0"
            onClick={close}
            aria-hidden="true"
            style={{
              background: "var(--scrim)",
              opacity: visible ? 1 : 0,
              transition: visible
                ? "opacity var(--motion-sheet-in) var(--ease-sheet)"
                : "opacity var(--motion-sheet-out) var(--ease-sheet)",
            }}
          />
          <aside
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            className="absolute top-0 right-0 h-full flex flex-col"
            style={{
              width: "min(100%, 22rem)",
              background: "var(--bg)",
              boxShadow: "var(--drawer-shadow)",
              paddingTop: "env(safe-area-inset-top)",
              paddingBottom: "env(safe-area-inset-bottom)",
              ...(reduceMotion
                ? { opacity: visible ? 1 : 0, transition: "opacity var(--motion-sheet-out) ease" }
                : {
                    transform: visible ? "translateX(0)" : "translateX(100%)",
                    transition: visible
                      ? "transform var(--motion-sheet-in) var(--ease-sheet)"
                      : "transform var(--motion-sheet-out) var(--ease-sheet)",
                  }),
            }}
          >
            <header className="flex items-center justify-between px-5 h-14 shrink-0"
              style={{ borderBottom: "1px solid var(--gold-faint)" }}>
              <div className="flex items-center gap-1 min-w-0">
                {view === "settings" && (
                  <button
                    ref={closeRef}
                    type="button"
                    onClick={() => setView("menu")}
                    aria-label="Back to menu"
                    className="p-2 -ml-2 rounded-lg"
                    style={{ color: "var(--fg-muted)" }}
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none"
                      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M15 18l-6-6 6-6" />
                    </svg>
                  </button>
                )}
                <h2 id={titleId} className="text-base font-semibold" style={{ color: "var(--fg)" }}>
                  {view === "menu" ? "Menu" : "Settings"}
                </h2>
              </div>
              <button
                ref={view === "menu" ? closeRef : undefined}
                type="button"
                onClick={close}
                aria-label="Close menu"
                className="p-2 -mr-2 rounded-lg"
                style={{ color: "var(--fg-muted)" }}
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none"
                  stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M18 6 6 18M6 6l12 12" />
                </svg>
              </button>
            </header>

            {view === "menu" ? (
            <nav aria-label="Main" className="flex-1 overflow-y-auto overscroll-contain px-3 py-4 flex flex-col">
              <button type="button" onClick={() => setView("settings")}
                className="flex items-center gap-3 px-2 pb-4 mb-2 text-left"
                style={{ borderBottom: "1px solid var(--gold-faint)" }}>
                <span className="rounded-full overflow-hidden shrink-0"
                  style={{ width: 44, height: 44, border: "1px solid var(--gold-low)", background: "var(--card-bg)" }}>
                  <AvatarImage src={avatar} size={44} fallback={
                    <span className="flex items-center justify-center w-full h-full" style={{ color: "var(--fg-muted)" }}>
                      <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none"
                        stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <circle cx="12" cy="8" r="4" />
                        <path d="M4 20c1.5-4 5-6 8-6s6.5 2 8 6" />
                      </svg>
                    </span>
                  } />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold truncate" style={{ color: "var(--fg)" }}>{me?.displayName ?? ""}</span>
                  <span className="block text-xs truncate" style={{ color: "var(--fg-muted)" }}>{me ? `@${me.githubUsername}` : ""}</span>
                </span>
              </button>
              {newLayout ? (
                <NewMenuLinks pathname={pathname} go={go} openSettingsAt={openSettingsAt} />
              ) : (
                <ul className="stack-1">
                  {MENU_PAGES.map((p) => (
                    <li key={p.href}>
                      <Link
                        href={p.href}
                        onClick={(e) => go(e, p.href)}
                        aria-current={pathname === p.href ? "page" : undefined}
                        className="flex flex-col justify-center min-h-12 px-3 py-2 rounded-xl"
                        style={{ color: "var(--fg)", background: pathname === p.href ? "var(--gold-faint)" : undefined }}
                      >
                        <span className="text-[15px] font-medium">{p.label}</span>
                        {p.hint && <span className="text-xs" style={{ color: "var(--fg-muted)" }}>{p.hint}</span>}
                      </Link>
                    </li>
                  ))}
                  <li>
                    <button type="button" onClick={() => setView("settings")}
                      className="w-full flex items-center min-h-12 px-3 py-2 rounded-xl text-left text-[15px] font-medium"
                      style={{ color: "var(--fg)" }}>
                      Settings
                    </button>
                  </li>
                </ul>
              )}
              {me?.knowledgeRepo && (
                <p className="mt-auto pt-6 px-3 text-xs leading-relaxed wrap-anywhere" style={{ color: "var(--fg-muted)" }}>
                  Stored in your GitHub repo<br />
                  {newLayout ? (
                    <a href={`https://github.com/${me.knowledgeRepo}`} target="_blank" rel="noopener noreferrer"
                      className="underline underline-offset-2" style={{ color: "var(--fg)" }}>{me.knowledgeRepo} ↗</a>
                  ) : (
                    <span style={{ color: "var(--fg)" }}>{me.knowledgeRepo}</span>
                  )}
                </p>
              )}
            </nav>
            ) : (
            <div className="flex-1 overflow-y-auto overscroll-contain px-5 py-5 stack-8">
              {/* 1. Account */}
              <section id="settings-top">
                <SectionLabel>Account</SectionLabel>
                <div className="rounded-2xl p-4 stack-4" style={CARD_STYLE}>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => fileRef.current?.click()}
                      aria-label="Change photo"
                      className="relative rounded-full overflow-hidden shrink-0"
                      style={{ width: 56, height: 56, border: "1px solid var(--gold-low)" }}
                    >
                      <AvatarImage src={avatar} size={56} fallback={
                        <span className="flex items-center justify-center w-full h-full text-xs" style={{ color: "var(--fg-muted)" }}>
                          Photo
                        </span>
                      } />
                    </button>
                    <div className="min-w-0">
                      <p className="text-sm font-medium truncate" style={{ color: "var(--fg)" }}>
                        {me?.displayName ?? "—"}
                      </p>
                      <p className="text-xs truncate" style={{ color: "var(--fg-muted)" }}>
                        @{me?.githubUsername ?? ""}
                      </p>
                      <div className="flex gap-3 mt-1">
                        <button type="button" onClick={() => fileRef.current?.click()}
                          className="text-xs font-medium" style={{ color: "var(--gold)" }}>
                          Add photo
                        </button>
                        {me?.hasCustomAvatar && (
                          <button type="button" onClick={() => void resetAvatar()}
                            className="text-xs" style={{ color: "var(--fg-muted)" }}>
                            Use GitHub
                          </button>
                        )}
                      </div>
                    </div>
                    <input
                      ref={fileRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp,image/heic"
                      className="hidden"
                      onChange={(e) => void onPickAvatar(e.target.files?.[0])}
                    />
                  </div>
                  <div>
                    <label htmlFor={nameInputId} className="block eyebrow mb-1.5"
                      style={{ color: "var(--fg-muted)" }}>
                      Name
                    </label>
                    <input
                      id={nameInputId}
                      type="text"
                      value={displayName}
                      maxLength={40}
                      onChange={(e) => setDisplayName(e.target.value)}
                      className={INPUT_CLASS}
                    />
                    {(profileStatus !== "idle" || (displayName.trim() && displayName.trim() !== me?.displayName)) && (
                    <button
                      type="button"
                      onClick={() => void saveName()}
                      disabled={profileStatus === "saving" || !displayName.trim() || displayName.trim() === me?.displayName}
                      className="mt-2 text-sm font-medium rounded-xl px-3 py-2 disabled:opacity-30"
                      style={{ background: "var(--btn)", color: "var(--btn-fg)" }}
                    >
                      {profileStatus === "saving" ? "Saving…" : profileStatus === "saved" ? "Saved" : "Save name"}
                    </button>
                    )}
                    {profileStatus === "error" && (
                      <p className="text-xs mt-2" style={{ color: "var(--danger)" }}>{profileError}</p>
                    )}
                  </div>
                  {me?.knowledgeRepo && (
                    <div>
                      <p className="text-xs mb-1" style={{ color: "var(--fg-muted)" }}>Captures are saved in</p>
                      <a
                        href={`https://github.com/${me.knowledgeRepo}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-sm font-medium break-all"
                        style={{ color: "var(--gold)" }}
                      >
                        {me.knowledgeRepo} <span aria-hidden="true">↗</span>
                      </a>
                    </div>
                  )}
                </div>
              </section>

              {/* 2. Credentials */}
              <section id="settings-connect" className="scroll-mt-4">
                <SectionLabel>Credentials</SectionLabel>
                <div className="rounded-2xl p-4 stack-5" style={CARD_STYLE}>
                  <div>
                    <p className="card-title mb-1" style={{ color: "var(--fg)" }}>Connect with your AI worker</p>
                    <p className="text-xs leading-relaxed mb-3" style={{ color: "var(--fg-muted)" }}>
                      Connect Claude, ChatGPT or any MCP tool. On the web, add a custom connector with this URL and sign in with GitHub:
                    </p>
                    <div className="flex items-center gap-2 mb-3">
                      <code className="text-xs flex-1 min-w-0 p-2 rounded-lg break-all" style={{ background: "var(--input-bg)", color: "var(--fg-muted)" }}>
                        {connectorUrl}
                      </code>
                      <button
                        type="button"
                        onClick={() => void copyConnectorUrl()}
                        className="btn-secondary shrink-0 text-sm font-medium rounded-xl px-3 py-2"
                      >
                        {urlCopied ? "Copied" : "Copy URL"}
                      </button>
                    </div>
                    <details className="mb-3">
                      <summary className="text-xs font-medium mb-1 cursor-pointer" style={{ color: "var(--fg)" }}>Optional: brief me in every chat</summary>
                      <p className="text-xs leading-relaxed mb-2" style={{ color: "var(--fg-muted)" }}>
                        xkg already asks your AI to brief you when a chat starts. To make it every chat, paste this line once into the app&apos;s standing instructions:
                      </p>
                      <div className="flex items-start gap-2 mb-2">
                        <p className="text-xs flex-1 min-w-0 p-2 rounded-lg" style={{ background: "var(--input-bg)", color: "var(--fg-muted)" }}>
                          {ALWAYS_ON_LINE}
                        </p>
                        <button
                          type="button"
                          onClick={() => void copyAlwaysOnLine()}
                          className="btn-secondary shrink-0 text-sm font-medium rounded-xl px-3 py-2"
                        >
                          {lineCopied ? "Copied" : "Copy line"}
                        </button>
                      </div>
                      <ul className="text-xs leading-relaxed" style={{ color: "var(--fg-muted)" }}>
                        {ALWAYS_ON_APPS.map((a) => (
                          <li key={a.app}><span style={{ color: "var(--fg)" }}>{a.app}:</span> {a.where}</li>
                        ))}
                      </ul>
                    </details>
                    <p className="text-xs leading-relaxed mb-3" style={{ color: "var(--fg-muted)" }}>
                      In a terminal, run <code>npx -y @xmu-labs/xkg@latest init</code>. It signs you in through the
                      browser and sets up every coding agent on that computer. To set up a tool by hand, use a key.
                      A new key replaces the old one and signs out every computer.
                    </p>
                    {!mcpKey ? (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleGenerateKey()}
                          disabled={keyStatus === "loading"}
                          className="text-sm font-medium rounded-xl px-3 py-2 transition-opacity disabled:opacity-40"
                          style={{ background: "transparent", border: "1px solid var(--gold-mid)", color: "var(--fg)" }}
                        >
                          {keyStatus === "loading" ? "Generating…" : "Generate MCP key"}
                        </button>
                        {keyStatus === "error" && (
                          <p className="text-xs mt-2" style={{ color: "var(--danger)" }}>{keyError}</p>
                        )}
                      </>
                    ) : (
                      <div className="stack-3">
                        <div>
                          <p className="eyebrow mb-1" style={{ color: "var(--gold)" }}>
                            Your new API key
                          </p>
                          <code className="text-xs block p-2 rounded-lg break-all" style={{ background: "var(--input-bg)", color: "var(--fg-muted)" }}>
                            {mcpKey}
                          </code>
                          <p className="text-[10px] mt-1" style={{ color: "var(--fg-muted)" }}>
                            Save this — it will not be shown again. Closing settings discards it.
                          </p>
                        </div>
                        <div>
                          <p className="eyebrow mb-1" style={{ color: "var(--gold)" }}>
                            Add to your worker
                          </p>
                          <code className="text-xs block p-2 rounded-lg break-all" style={{ background: "var(--input-bg)", color: "var(--fg-muted)" }}>
                            {mcpCommand(mcpKey)}
                          </code>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleCopy(mcpCommand(mcpKey))}
                          className="text-sm font-medium rounded-xl px-3 py-2"
                          style={{ background: "transparent", border: "1px solid var(--gold-mid)", color: "var(--fg)" }}
                        >
                          {copied ? "Copied" : "Copy command"}
                        </button>
                      </div>
                    )}
                  </div>

                  <div style={{ borderTop: "1px solid var(--gold-faint)", paddingTop: 16 }}>
                    <button
                      type="button"
                      onClick={() => setPinOpen((o) => !o)}
                      aria-expanded={pinOpen}
                      aria-controls={pinPanelId}
                      className="w-full flex items-center justify-between text-left"
                    >
                      <span className="card-title" style={{ color: "var(--fg)" }}>Change PIN</span>
                      <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none"
                        stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
                        style={{ color: "var(--fg-muted)", transform: pinOpen ? "rotate(90deg)" : "none", transition: "transform var(--motion-quick) var(--ease-out)" }}>
                        <path d="m9 6 6 6-6 6" />
                      </svg>
                    </button>
                    {pinOpen && (
                    <div id={pinPanelId} className="fade-in">
                    <p className="text-xs mt-1 mb-3" style={{ color: "var(--fg-muted)" }}>
                      Quick unlock on this device. Minimum 6 characters.
                    </p>
                    <div className="stack-2">
                      <input type="password" autoComplete="current-password" placeholder="Current PIN"
                        value={currentPin} onChange={(e) => setCurrentPin(e.target.value)}
                        className={INPUT_CLASS} />
                      <input type="password" autoComplete="new-password" placeholder="New PIN"
                        value={newPin} onChange={(e) => setNewPin(e.target.value)}
                        className={INPUT_CLASS} />
                      <input type="password" autoComplete="new-password" placeholder="Confirm new PIN"
                        value={confirmPin} onChange={(e) => setConfirmPin(e.target.value)}
                        className={INPUT_CLASS} />
                    </div>
                    {(pinStatus !== "idle" || (currentPin && newPin && confirmPin)) && (
                    <button
                      type="button"
                      onClick={() => void handleChangePin()}
                      disabled={pinStatus === "saving" || !currentPin || !newPin || !confirmPin}
                      className="mt-2 text-sm font-medium rounded-xl px-3 py-2 disabled:opacity-30"
                      style={{ background: "transparent", border: "1px solid var(--gold-mid)", color: "var(--fg)" }}
                    >
                      {pinStatus === "saving" ? "Updating…" : pinStatus === "saved" ? "PIN updated" : "Update PIN"}
                    </button>
                    )}
                    {pinStatus === "error" && (
                      <p className="text-xs mt-2" style={{ color: "var(--danger)" }}>{pinError}</p>
                    )}
                    </div>
                    )}
                  </div>
                </div>
              </section>

              {/* 3. AI model */}
              {me?.llmProvider && (
              <section id="settings-ai-model" className="scroll-mt-4">
                <SectionLabel>AI model</SectionLabel>
                <div className="rounded-2xl p-4 stack-5" style={CARD_STYLE}>
                  <div>
                    <label htmlFor={providerSelectId} className="card-title block mb-2" style={{ color: "var(--fg)" }}>
                      Provider
                    </label>
                    <select
                      id={providerSelectId}
                      value={llmProvider}
                      onChange={(e) => chooseProvider(e.target.value as Provider)}
                      className={INPUT_CLASS}
                    >
                      {(Object.keys(PROVIDERS) as Provider[]).map((p) => (
                        <option key={p} value={p}>{PROVIDERS[p].label}</option>
                      ))}
                    </select>
                    <p className="text-xs leading-relaxed mt-1.5" style={{ color: "var(--fg-muted)" }}>
                      {llmProvider === "openrouter"
                        ? "One key, hundreds of models."
                        : "You pay your provider directly."}
                    </p>
                  </div>

                  <div>
                    <div className="flex items-baseline justify-between gap-3 mb-2">
                      <label htmlFor={keyInputId} className="card-title" style={{ color: "var(--fg)" }}>
                        API key
                      </label>
                      <a
                        href={PROVIDERS[llmProvider].keysUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs font-medium shrink-0"
                        style={{ color: "var(--gold)" }}
                      >
                        Get a key ↗
                      </a>
                    </div>
                    <input
                      id={keyInputId}
                      type="password"
                      value={llmKey}
                      placeholder={!providerChanged && me.llmKeyHint ? `•••• ${me.llmKeyHint}` : PROVIDERS[llmProvider].placeholder}
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      onChange={(e) => setLlmKey(e.target.value)}
                      className={INPUT_CLASS}
                    />
                    <p className="text-xs leading-relaxed mt-1.5" style={{ color: "var(--fg-muted)" }}>
                      {providerChanged
                        ? `Paste your ${PROVIDERS[llmProvider].label} key to switch.`
                        : me.llmKeyHint
                          ? "Saved and encrypted. Paste a new key to replace it."
                          : "Paste a new key to replace the saved one."}
                    </p>
                  </div>

                  <div>
                    <label htmlFor={modelSelectId} className="card-title block mb-2" style={{ color: "var(--fg)" }}>
                      Model
                    </label>
                    <select
                      id={modelSelectId}
                      value={customModel ? OTHER_MODEL : llmModel}
                      onChange={(e) => {
                        const value = e.target.value;
                        if (value === OTHER_MODEL) {
                          setCustomModel(true);
                          setLlmModel("");
                        } else {
                          setCustomModel(false);
                          setLlmModel(value);
                        }
                      }}
                      className={INPUT_CLASS}
                    >
                      <option value="">Recommended</option>
                      {PROVIDERS[llmProvider].models
                        .filter((m) => m !== providerDefault)
                        .map((m) => <option key={m} value={m}>{m}</option>)}
                      <option value={OTHER_MODEL}>Other model…</option>
                    </select>
                    {customModel && (
                      <>
                        <label htmlFor={modelInputId} className="sr-only">Model ID</label>
                        <input
                          id={modelInputId}
                          type="text"
                          value={llmModel}
                          placeholder={`e.g. ${PROVIDERS[llmProvider].models.at(-1)}`}
                          maxLength={100}
                          autoComplete="off"
                          autoCapitalize="none"
                          spellCheck={false}
                          onChange={(e) => setLlmModel(e.target.value)}
                          className={`${INPUT_CLASS} mt-2`}
                        />
                      </>
                    )}
                    <p className="text-xs leading-relaxed mt-1.5" style={{ color: "var(--fg-muted)" }}>
                      {customModel ? (
                        <>Any model ID your key can reach.</>
                      ) : llmModel ? (
                        <>Runs every capture on this model.</>
                      ) : (
                        <>Fast and low-cost: <span className="font-medium break-all" style={{ color: "var(--fg)" }}>{providerDefault}</span></>
                      )}
                    </p>
                    <p className="text-xs leading-relaxed mt-1" style={{ color: "var(--fg-muted)" }}>
                      {fastest ? (
                        <>Captures are fastest on <span className="break-all">{fastest.fastModel}</span>: about {Math.max(1, Math.round(fastest.fastMeanMs / 1000))} s on our test set. Other models can take 20 seconds or more.</>
                      ) : (
                        <>Captures are fastest on a small model. Others can take 20 seconds or more.</>
                      )}
                    </p>
                    <p className="text-xs leading-relaxed mt-1" style={{ color: "var(--fg-muted)" }}>
                      xkg uses this model for everything it does with your key, including your coding agent&apos;s briefings.
                    </p>
                  </div>

                  <div>
                    <p className="card-title mb-2" style={{ color: "var(--fg)" }}>Reasoning effort</p>
                    <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Reasoning effort">
                      {EFFORT_OPTIONS.map(({ value, label }) => {
                        const active = llmEffort === value;
                        return (
                          <button
                            key={label}
                            type="button"
                            onClick={() => setLlmEffort(value)}
                            aria-pressed={active}
                            disabled={!effortApplies}
                            className="rounded-xl px-1 py-2 text-[13px] font-medium disabled:opacity-40"
                            style={{
                              background: active ? "var(--gold)" : "transparent",
                              color: active ? "var(--btn-fg)" : "var(--fg)",
                              border: `1px solid ${active ? "var(--gold)" : "var(--gold-mid)"}`,
                            }}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                    <p className="text-xs leading-relaxed mt-1.5" style={{ color: "var(--fg-muted)" }}>
                      {effortApplies
                        ? "More thinking, sharper insights. Slower, and costs more."
                        : `${PROVIDERS[llmProvider].label} models set their own reasoning.`}
                    </p>
                  </div>

                  {me.jevAvailable && (
                  <div>
                    <p className="card-title mb-2" style={{ color: "var(--fg)" }}>Where it applies</p>
                    <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Where it applies">
                      {MATCHER_OPTIONS.map(({ value, label }) => {
                        const active = jevMatching === value;
                        return (
                          <button
                            key={label}
                            type="button"
                            onClick={() => setJevMatching(value)}
                            aria-pressed={active}
                            className="rounded-xl px-1 py-2 text-[13px] font-medium"
                            style={{
                              background: active ? "var(--gold)" : "transparent",
                              color: active ? "var(--btn-fg)" : "var(--fg)",
                              border: `1px solid ${active ? "var(--gold)" : "var(--gold-mid)"}`,
                            }}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                    <p className="text-xs leading-relaxed mt-1.5" style={{ color: "var(--fg-muted)" }}>
                      {jevMatching
                        ? "TypeSafe's Jev picks the files, on xkg's key, at no cost to you. It gets the capture's title, idea and takeaways and your code map (file names, signatures, first comment lines), never code."
                        : "Your model picks the files, with your key. Nothing goes to TypeSafe."}
                    </p>
                  </div>
                  )}

                  <AiSpend inputClass={INPUT_CLASS} />

                  {(llmStatus !== "idle" || llmDirty) && (
                  <div>
                    <button
                      type="button"
                      onClick={() => void saveLlm()}
                      disabled={llmStatus === "saving" || !llmReady}
                      className="w-full text-sm font-medium rounded-xl px-3 py-2.5 disabled:opacity-30"
                      style={{ background: "var(--btn)", color: "var(--btn-fg)" }}
                    >
                      {llmStatus === "saving" ? (llmKey.trim() ? "Checking key…" : "Saving…") : llmStatus === "saved" ? "Saved" : "Save AI settings"}
                    </button>
                    {llmStatus === "error" && (
                      <p role="alert" className="text-xs leading-relaxed mt-1.5" style={{ color: "var(--danger)" }}>{llmError}</p>
                    )}
                  </div>
                  )}
                </div>
              </section>
              )}

              {/* Code repos */}
              <div id="settings-code-repos" className="scroll-mt-4">
                <CodeRepos cardStyle={CARD_STYLE} inputClass={INPUT_CLASS} />
              </div>

              {/* 4. System */}
              <section>
                <SectionLabel>System</SectionLabel>
                <div className="rounded-2xl p-4 stack-4" style={CARD_STYLE}>
                  <div>
                    <p className="card-title mb-2" style={{ color: "var(--fg)" }}>Theme</p>
                    <div className="grid grid-cols-2 gap-2">
                      {(["light", "dark"] as const).map((value) => {
                        const active = theme === value;
                        return (
                          <button
                            key={value}
                            type="button"
                            onClick={() => chooseTheme(value)}
                            aria-pressed={active}
                            className="rounded-xl py-2 text-sm font-medium capitalize"
                            style={{
                              background: active ? "var(--gold)" : "transparent",
                              color: active ? "var(--btn-fg)" : "var(--fg)",
                              border: `1px solid ${active ? "var(--gold)" : "var(--gold-mid)"}`,
                            }}
                          >
                            {value}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div>
                    <p className="card-title mb-2" style={{ color: "var(--fg)" }}>Layout</p>
                    <div className="grid grid-cols-2 gap-2" role="group" aria-label="Layout">
                      {([[false, "Current"], [true, "New"]] as const).map(([value, label]) => {
                        const active = newLayout === value;
                        return (
                          <button
                            key={label}
                            type="button"
                            onClick={() => chooseLayout(value)}
                            aria-pressed={active}
                            className="rounded-xl py-2 text-sm font-medium"
                            style={{
                              background: active ? "var(--gold)" : "transparent",
                              color: active ? "var(--btn-fg)" : "var(--fg)",
                              border: `1px solid ${active ? "var(--gold)" : "var(--gold-mid)"}`,
                            }}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                    <p className="text-xs leading-relaxed mt-1.5" style={{ color: "var(--fg-muted)" }}>
                      Try the new layout: your captures and the paste box on one screen. Saved in this browser only.
                    </p>
                  </div>
                  <div style={{ borderTop: "1px solid var(--gold-faint)", paddingTop: 16 }}>
                    <p className="card-title" style={{ color: "var(--fg)" }}>Version</p>
                    <p className="text-xs mt-0.5 tabular-nums" style={{ color: "var(--fg-muted)" }}>
                      {me?.version ?? "—"}
                    </p>
                    {newVersionAvailable ? (
                      <button
                        type="button"
                        onClick={() => window.location.reload()}
                        className="mt-2 text-sm font-medium rounded-xl px-3 py-2"
                        style={{ background: "var(--btn)", color: "var(--btn-fg)" }}
                      >
                        Update to latest
                      </button>
                    ) : (
                      <p className="text-xs mt-2" style={{ color: "var(--fg-muted)" }}>
                        You are on the latest version.
                      </p>
                    )}
                  </div>
                </div>
              </section>

              {/* 5. Session */}
              <section>
                <SectionLabel>Session</SectionLabel>
                <div className="rounded-2xl p-4" style={CARD_STYLE}>
                  <button
                    type="button"
                    onClick={() => void handleSignOut()}
                    disabled={signingOut}
                    className="w-full text-sm font-medium rounded-xl py-2.5"
                    style={{ color: "var(--danger)", border: "1px solid color-mix(in srgb, var(--danger) 35%, transparent)" }}
                  >
                    {signingOut ? "Signing out…" : "Sign out"}
                  </button>
                </div>
              </section>

              {/* 6. Delete account */}
              <section>
                <SectionLabel>Delete account</SectionLabel>
                <div className="rounded-2xl p-4" style={CARD_STYLE}>
                  <p className="text-xs leading-relaxed" style={{ color: "var(--fg-muted)" }}>
                    Deletes your xkg account, keys and settings, and revokes xkg&apos;s access to GitHub.
                    Your captures stay in your GitHub repository.
                  </p>
                  {!deleteOpen ? (
                    <button
                      type="button"
                      onClick={() => setDeleteOpen(true)}
                      className="mt-3 w-full text-sm font-medium rounded-xl py-2.5"
                      style={{ color: "var(--danger)", border: "1px solid color-mix(in srgb, var(--danger) 35%, transparent)" }}
                    >
                      Delete account…
                    </button>
                  ) : (
                    <div className="mt-3 stack-2">
                      <label htmlFor={deleteInputId} className="block text-xs" style={{ color: "var(--fg)" }}>
                        Type <strong>{me?.githubUsername}</strong> to confirm. This can&apos;t be undone.
                      </label>
                      <input
                        id={deleteInputId}
                        type="text"
                        autoComplete="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        value={deleteConfirm}
                        onChange={(e) => setDeleteConfirm(e.target.value)}
                        className={INPUT_CLASS}
                      />
                      <button
                        type="button"
                        onClick={() => void handleDeleteAccount()}
                        disabled={deleteStatus === "deleting" || !deleteConfirmed}
                        className="w-full text-sm font-medium rounded-xl py-2.5 disabled:opacity-30"
                        style={{ background: "var(--danger)", color: "var(--bg)" }}
                      >
                        {deleteStatus === "deleting" ? "Deleting…" : "Delete my account"}
                      </button>
                      {deleteStatus === "error" && (
                        <p className="text-xs" style={{ color: "var(--danger)" }}>{deleteError}</p>
                      )}
                    </div>
                  )}
                </div>
              </section>

              <p className="text-xs text-center" style={{ color: "var(--fg-muted)" }}>
                <Link href="/privacy" className="underline underline-offset-2">Privacy</Link>
                <span aria-hidden="true"> · </span>
                <Link href="/terms" className="underline underline-offset-2">Terms</Link>
              </p>
            </div>
            )}
          </aside>
        </div>
      )}
    </>
  );
}

const MENU_ROW = "flex items-center gap-3 min-h-12 px-3 py-2 rounded-xl text-left text-[15px] font-medium w-full";
const ICONS: Record<string, string> = {
  knowledge: "M4 13h4l2 3h4l2-3h4M4 13l2-8h12l2 8v6H4z",
  rules: "M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01",
  connect: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  repos: "M8 8l-4 4 4 4M16 8l4 4-4 4",
  spend: "M12 3v18M17 7H9.5a2.5 2.5 0 0 0 0 5h5a2.5 2.5 0 0 1 0 5H7",
  settings: "M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1",
};
function Icon({ name }: { name: string }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0" style={{ color: "var(--fg-muted)" }}>
      {name === "settings" && <circle cx="12" cy="12" r="3" />}
      <path d={ICONS[name]} />
    </svg>
  );
}

/**
 * The new layout's menu: one home (Your knowledge), Rules for your AI, then
 * what used to sit deep in Settings, under "Your AI": connecting it, code
 * repos and spend. Counts load when the menu opens and stay hidden on failure.
 */
function NewMenuLinks({ pathname, go, openSettingsAt }: {
  pathname: string | null;
  go: (e: React.MouseEvent<HTMLAnchorElement>, href: string) => void;
  openSettingsAt: (id: string) => void;
}) {
  const [repos, setRepos] = useState<number | null>(null);
  const [spend, setSpend] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void fetch("/api/code-repos")
      .then(async (res) => (res.ok ? ((await res.json()) as { repos?: unknown[] }) : null))
      .then((d) => { if (live && Array.isArray(d?.repos)) setRepos(d.repos.length); })
      .catch(() => undefined);
    void fetch("/api/spend")
      .then(async (res) => (res.ok ? ((await res.json()) as { month?: SpendSummary }) : null))
      .then((d) => { if (live && d?.month && d.month.calls > 0 && d.month.unpricedCalls < d.month.calls) setSpend(`${money(d.month.costUsd)} this month`); })
      .catch(() => undefined);
    return () => { live = false; };
  }, []);

  const page = (href: string, icon: string, label: string) => (
    <li>
      <Link href={href} onClick={(e) => go(e, href)} aria-current={pathname === href ? "page" : undefined}
        className={MENU_ROW} style={{ color: "var(--fg)", background: pathname === href ? "var(--gold-faint)" : undefined }}>
        <Icon name={icon} />{label}
      </Link>
    </li>
  );
  const setting = (id: string, icon: string, label: string, value: string | null) => (
    <li>
      <button type="button" onClick={() => openSettingsAt(id)} className={MENU_ROW} style={{ color: "var(--fg)" }}>
        <Icon name={icon} /><span className="min-w-0">{label}</span>
        {value && <span className="ml-auto shrink-0 text-[13px] font-normal tabular-nums" style={{ color: "var(--fg-muted)" }}>{value}</span>}
      </button>
    </li>
  );

  return (
    <div className="stack-5">
      <ul className="stack-1">
        {page("/", "knowledge", "Your knowledge")}
        {page("/rules", "rules", "Rules for your AI")}
      </ul>
      <div className="stack-1">
        <p className="eyebrow px-3" style={{ color: "var(--fg-muted)" }}>Your AI</p>
        <ul className="stack-1">
          {setting("settings-connect", "connect", "Connect your AI", null)}
          {setting("settings-code-repos", "repos", "Code repos", repos === null ? null : String(repos))}
          {setting("settings-ai-model", "spend", "AI spend", spend)}
        </ul>
      </div>
      <ul>{setting("settings-top", "settings", "Settings", null)}</ul>
    </div>
  );
}
