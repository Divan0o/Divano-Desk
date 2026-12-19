import { useSyncExternalStore } from "react";
import { randomUUID } from "../lib/utils";
import { templateCopy, type Playbook } from "./playbooks";

export type SavedTeam = { id: string; revision: string; updated: number; book: Playbook };
const prefix = "divano:playbook:v1:";
const change = "divano:playbooks-changed";
const uid = /^[a-f0-9-]{36}$/u;
function read(id: string): SavedTeam | undefined {
  if (!uid.test(id)) return undefined;
  try {
    const raw: SavedTeam = JSON.parse(localStorage.getItem(prefix + id) ?? "null");
    if (
      raw?.id !== id ||
      typeof raw.revision !== "string" ||
      !uid.test(raw.revision) ||
      !Number.isSafeInteger(raw.updated)
    )
      return undefined;
    return { id, revision: raw.revision, updated: raw.updated, book: templateCopy(raw.book) };
  } catch {
    return undefined;
  }
}
let memo: SavedTeam[] | undefined;
function snapshot() {
  return (memo ??= Object.keys(localStorage)
    .filter((k) => k.startsWith(prefix))
    .flatMap((k) => read(k.slice(prefix.length)) ?? [])
    .sort((a, b) => b.updated - a.updated));
}
function notify() {
  memo = undefined;
  window.dispatchEvent(new Event(change));
}
window.addEventListener("storage", (event) => {
  if (event.key === null || event.key.startsWith(prefix)) notify();
});
function subscribe(cb: () => void) {
  window.addEventListener(change, cb);
  return () => window.removeEventListener(change, cb);
}
export function usePlaybooks() {
  return useSyncExternalStore(subscribe, snapshot);
}

function assertRevision(previous?: SavedTeam) {
  if (previous && read(previous.id)?.revision !== previous.revision) {
    notify();
    throw new Error("这支团队已在另一窗口修改或删除。请重新打开，也可另存为新团队。");
  }
}
export function savePlaybook(draft: Playbook, previous?: SavedTeam) {
  const book = templateCopy(draft);
  assertRevision(previous);
  const id = previous?.id ?? randomUUID();
  if (snapshot().some((item) => item.id !== id && item.book.name === book.name))
    throw new Error("已保存同名团队，请改名或编辑原团队。");
  const record = { id, revision: randomUUID(), updated: Date.now(), book };
  try {
    localStorage.setItem(prefix + id, JSON.stringify(record));
  } catch {
    throw new Error("本机存储空间不足，团队未保存。");
  }
  notify();
  return record;
}
export function removePlaybook(previous: SavedTeam) {
  assertRevision(previous);
  localStorage.removeItem(prefix + previous.id);
  notify();
}
