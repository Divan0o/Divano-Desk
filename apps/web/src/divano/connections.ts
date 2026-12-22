/* oxlint-disable t3code/no-untranslated-copy -- Local Chinese Mac workspace. */
import { useSyncExternalStore } from "react";
import { copyThinking } from "@t3tools/client-runtime/divano/effort";
import { validModelId } from "@t3tools/client-runtime/divano/profiles";
import type { Builtin, Chair } from "@t3tools/client-runtime/divano/team";

export { presets } from "@t3tools/client-runtime/divano/presets";

export type ApiProfile = {
  id: string;
  name: string;
  base: string;
  model: string;
  protocol: string;
  thinking: string;
  tools: boolean;
  vision: boolean;
};
export type ApiTurn = {
  id: string;
  threadId: string;
  profile: string;
  chair: boolean;
  effort?: string | undefined;
  body: string;
  history: { user: string; assistant: string }[];
};
type NativeResult = {
  error?: string;
  profiles?: ApiProfile[];
  reply?: string;
  approved?: boolean;
  ticket?: string;
  cancelled?: boolean;
};
type Handler = { postMessage: (item: unknown) => Promise<NativeResult> };
function channel() {
  return (window as Window & { webkit?: { messageHandlers?: { deskIntegrations?: Handler } } })
    .webkit?.messageHandlers?.deskIntegrations;
}
export function hasNativeBridge() {
  return !!channel();
}
export async function nativeRequest(action: string, payload: unknown = {}) {
  const handler = channel();
  if (!handler) throw new Error("请在 Sine Mac 应用内使用。");
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- WKScriptMessageHandlerWithReply only takes a message body.
  const value = await handler.postMessage({ action, payload });
  if (value.error) throw new Error(value.error);
  return value;
}

let profiles: ApiProfile[] = [];
const listeners = new Set<() => void>();
const notify = () => {
  for (const callback of listeners) callback();
};
const subscribe = (callback: () => void) => {
  listeners.add(callback);
  return () => {
    listeners.delete(callback);
  };
};
export const readProfiles = () => profiles;
export const useApiProfiles = () => useSyncExternalStore(subscribe, readProfiles);

let revision = 0;
export async function manageProfiles(action = "list", payload: unknown = {}) {
  const request = ++revision;
  const result = await nativeRequest(action, payload);
  if (request === revision && result.profiles) {
    profiles = result.profiles;
    notify();
  }
  return result;
}

export function apiEntry(profile: ApiProfile) {
  const values =
    profile.thinking === "openai"
      ? ["low", "medium", "high", "xhigh"]
      : profile.thinking === "deepseek"
        ? ["none", "low", "high", "max"]
        : profile.thinking === "qwen"
          ? ["disabled", "enabled"]
          : profile.thinking === "anthropic"
            ? ["low", "medium", "high", "max"]
            : [];
  return {
    slug: profile.id + "/" + profile.model,
    name: profile.name + " · " + profile.model,
    isDefault: false,
    profile,
    capabilities: {
      optionDescriptors: values.length
        ? [
            {
              type: "select" as const,
              id: "reasoningEffort",
              label: "思考强度",
              role: "reasoning" as const,
              options: values.map((id) => ({ id, label: id })),
            },
          ]
        : [],
    },
  };
}
export function displayModel(value: string) {
  return value.replace(/^[a-f0-9-]{36}\//u, "");
}

const defaultsKey = (id: Builtin) => "divano:setting:" + id;
window.addEventListener("storage", (event) => {
  if (event.key === null || event.key.startsWith("divano:setting:")) notify();
});
function readSetting(id: Builtin) {
  try {
    return localStorage.getItem(defaultsKey(id)) ?? "";
  } catch {
    return "";
  }
}
function parseSetting(id: Builtin, raw: string): Chair | undefined {
  if (!raw) return;
  try {
    const value = JSON.parse(raw) as Chair;
    if (value.member === id && validModelId(value.model))
      return { member: id, model: value.model, ...copyThinking(value) };
  } catch {
    return;
  }
}
export function useDefaults() {
  const one = useSyncExternalStore(subscribe, () => readSetting("codex"));
  const two = useSyncExternalStore(subscribe, () => readSetting("antigravity"));
  return { codex: parseSetting("codex", one), antigravity: parseSetting("antigravity", two) };
}
export function setDefault(id: Builtin, choice?: Chair) {
  if (choice)
    localStorage.setItem(
      defaultsKey(id),
      JSON.stringify({ member: id, model: choice.model, ...copyThinking(choice) }),
    );
  else localStorage.removeItem(defaultsKey(id));
  notify();
}
