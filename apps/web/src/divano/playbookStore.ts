import { useSyncExternalStore } from "react";
import { randomUUID } from "../lib/utils";
import { templateCopy, type Playbook } from "@t3tools/client-runtime/divano/playbooks";
import { recordId, teamRecords } from "@t3tools/client-runtime/divano/migration";

export type SavedTeam = { id: string; revision: string; updated: number; book: Playbook };
const change = "divano:playbooks-changed";
function read(id: string): SavedTeam | undefined {
  if (!recordId(id)) return undefined;
  try {
    const item = teamRecords.read(localStorage, id);
    if (!item) return undefined;
    const raw = item.value as SavedTeam;
    if (raw?.id !== id || !recordId(raw.revision) || !Number.isSafeInteger(raw.updated))
      return undefined;
    return {
      id,
      revision: raw.revision,
      updated: raw.updated,
      book: templateCopy(raw.book, item.legacy),
    };
  } catch {
    return undefined;
  }
}
let memo: SavedTeam[] | undefined;
function snapshot() {
  return (memo ??= teamRecords
    .ids(localStorage)
    .flatMap((id) => read(id) ?? [])
    .sort((a, b) => b.updated - a.updated));
}
function notify() {
  memo = undefined;
  window.dispatchEvent(new Event(change));
}
window.addEventListener("storage", (event) => {
  if (event.key === null || teamRecords.matches(event.key)) notify();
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
    teamRecords.save(localStorage, id, record);
  } catch {
    throw new Error("本机存储空间不足，团队未保存。");
  }
  notify();
  return record;
}
export function removePlaybook(previous: SavedTeam) {
  assertRevision(previous);
  try {
    teamRecords.remove(localStorage, previous.id);
  } catch {
    throw new Error("无法更新本机存储，团队未删除。");
  }
  notify();
}
