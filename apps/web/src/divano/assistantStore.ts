import { useSyncExternalStore } from "react";
import { randomUUID } from "../lib/utils";
import {
  copyAssistants,
  lockedProfiles,
  look,
  type Assistant,
} from "@t3tools/client-runtime/divano/profiles";

const pinKey = "sine:assistant-pins:v1";
const key = "divano:assistants:v2";
const fallback = "divano:assistants:v1";
const changed = "divano:assistants-change";
const listeners = new Set<() => void>();
function publish() {
  for (const notify of listeners) notify();
}
function listen(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}
window.addEventListener("storage", (event) => {
  if (event.key === null || event.key === pinKey || event.key === key || event.key === fallback)
    publish();
});
window.addEventListener(changed, publish);
function read() {
  try {
    return localStorage.getItem(key) ?? localStorage.getItem(fallback) ?? "[]";
  } catch {
    return "";
  }
}
export function currentAssistants() {
  try {
    return copyAssistants(JSON.parse(read()));
  } catch {
    return [];
  }
}
export function useAssistants() {
  const snapshot = useSyncExternalStore(listen, read);
  try {
    return { items: copyAssistants(JSON.parse(snapshot)), snapshot, invalid: false };
  } catch {
    return { items: [], snapshot, invalid: true };
  }
}
export function writeAssistants(snapshot: string, next: Assistant[]) {
  if (read() !== snapshot) throw new Error("其他窗口已修改助手，请重新打开。");
  const clean = lockedProfiles(copyAssistants(JSON.parse(snapshot)), next);
  try {
    localStorage.setItem(key, JSON.stringify(clean));
  } catch {
    throw new Error("无法保存助手，请检查本机存储空间。");
  }
  window.dispatchEvent(new Event(changed));
  return clean;
}
export function createAssistant(): Assistant {
  const id = randomUUID();
  return { id, ...look({ id }), member: "antigravity", name: "", model: "", duty: "" };
}

function pinSnapshot() {
  try {
    return localStorage.getItem(pinKey) ?? "[]";
  } catch {
    return "";
  }
}
function pinValues(serialized: string): { ids: string[]; invalid: boolean } {
  try {
    const parsed: unknown = JSON.parse(serialized);
    if (Array.isArray(parsed) && parsed.every((id) => typeof id === "string")) {
      return { ids: parsed, invalid: false };
    }
  } catch {
    // Keep a malformed or inaccessible pin list intact.
  }
  return { ids: [], invalid: true };
}
export function usePins() {
  const serialized = useSyncExternalStore(listen, pinSnapshot);
  const { ids, invalid } = pinValues(serialized);
  function toggle(id: string, saved: readonly Assistant[]) {
    if (invalid || serialized !== pinSnapshot()) throw new Error("置顶记录已变化，请重新打开。");
    const known = new Set(saved.map((a) => a.id));
    const pins = ids.filter((pin) => known.has(pin) && pin !== id);
    if (known.has(id) && !ids.includes(id)) pins.unshift(id);
    try {
      localStorage.setItem(pinKey, JSON.stringify(pins));
    } catch {
      throw new Error("无法保存置顶，检查本机可用空间。");
    }
    window.dispatchEvent(new Event(changed));
  }
  return { ids, toggle };
}
