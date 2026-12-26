// These names belong to the daemon. Generic file operations, merge plans
// and Seatbelt share this minimum set; only explicit flows access each file.
export const managedDocuments = Object.freeze([
  "soul.md",
  "memory.md",
  "experience.md",
  "runlog.md",
]);
// Only static, repository-owned names enter the Seatbelt regex.
export const documentPattern = managedDocuments
  .map((name) => name.replaceAll(".", "\\."))
  .join("|");

// Both trial text and mobile presentations must reject control-plane references.
// Keep per-surface restrictions separate: e.g. trials can propose MEMORY.md.
const controls = ["soulmd", "rulesjson", "autonomytier", "capabilityjson", "l3gate"];
export function mentionsProtected(value: string, extra: readonly string[]) {
  const compact = value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
  return (
    controls.some((word) => compact.includes(word)) || extra.some((word) => compact.includes(word))
  );
}
