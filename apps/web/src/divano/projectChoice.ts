import type { ScopedProjectRef } from "@t3tools/contracts";

// An active room form can use the existing T3 folder picker without opening a
// blank one-on-one thread. Other callers keep the palette's normal navigation.
const eventName = "divano:project-picked";
export function offerProjectToRoom(project: ScopedProjectRef) {
  if (!document.querySelector("[data-new-team], [data-desk-board]")) return false;
  return !window.dispatchEvent(new CustomEvent(eventName, { cancelable: true, detail: project }));
}
export function listenForRoomProject(environmentId: string | null, select: (id: string) => void) {
  function apply(event: Event) {
    const { detail } = event as CustomEvent<ScopedProjectRef>;
    if (!environmentId || detail?.environmentId !== environmentId || !detail?.projectId) return;
    event.preventDefault();
    select(detail.projectId);
  }
  window.addEventListener(eventName, apply);
  return () => window.removeEventListener(eventName, apply);
}
