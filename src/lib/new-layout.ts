"use client";

import { useSyncExternalStore } from "react";

/**
 * "Try the new layout": a per-browser switch between today's screens and the
 * redesign (captures and the paste box on one home). Off by default; nothing
 * on the server knows about it.
 */

export const NEW_LAYOUT_KEY = "xkg-new-layout";
const EVENT = "xkg-layout-changed";

function read(): boolean {
  try { return localStorage.getItem(NEW_LAYOUT_KEY) === "1"; } catch { return false; }
}

export function setNewLayout(on: boolean): void {
  try { on ? localStorage.setItem(NEW_LAYOUT_KEY, "1") : localStorage.removeItem(NEW_LAYOUT_KEY); } catch { /* private mode: stays off */ }
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

/** True when this browser chose the new layout; false on the server and before hydration. */
export function useNewLayout(): boolean {
  return useSyncExternalStore(subscribe, read, () => false);
}
