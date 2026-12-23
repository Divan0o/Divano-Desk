import { businessError } from "./businessIssue.ts";

// Only a recognized Unicode emoji sequence can contain a joiner in a label.
// Keep the original glyphs for display and reject disguised or bidi names.
export function labelKey(name: string) {
  const plain = name.includes("\u200d") ? name.replace(/\p{RGI_Emoji_ZWJ_Sequence}/gv, "") : name;
  if (/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(plain)) return "";
  return name.trim().normalize("NFKC").toLowerCase();
}

export function profileText(name: string, duty: string) {
  if (typeof name !== "string" || name.length > 30 || !labelKey(name) || /[@＠]/u.test(name))
    throw businessError("INVALID_ASSISTANT_NAME");
  if (typeof duty !== "string" || duty.length > 4000 || duty.includes("\0"))
    throw businessError("ASSISTANT_DUTY_TOO_LONG");
  return { name: name.trim(), duty: duty.trim() };
}
