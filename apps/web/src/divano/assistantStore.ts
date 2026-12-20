import { useSyncExternalStore } from "react";
import { randomUUID } from "../lib/utils";
import { copyAssistants, type Assistant } from "./profiles";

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
  if (event.key === null || event.key === key || event.key === fallback) publish();
});
window.addEventListener(changed, publish);
function read() {
  try {
    return localStorage.getItem(key) ?? localStorage.getItem(fallback) ?? "[]";
  } catch {
    return "";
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
  const clean = copyAssistants(next);
  try {
    localStorage.setItem(key, JSON.stringify(clean));
  } catch {
    throw new Error("无法保存助手，请检查本机存储空间。");
  }
  window.dispatchEvent(new Event(changed));
  return clean;
}
export function createAssistant(): Assistant {
  return { id: randomUUID(), member: "antigravity", name: "", model: "", duty: "" };
}
