import type { ServerProvider, ServerProviderUsageWindow } from "@t3tools/contracts";
import { remainingPercent, sortUsageWindows } from "@t3tools/shared/usageLimits";

export const quotaProviders = ["codex", "antigravity"] as const;
export type QuotaProvider = (typeof quotaProviders)[number];

export const quotaMaxAge = 15 * 60_000;

function period(window: ServerProviderUsageWindow) {
  if (window.id === "individual") return "月度点数";
  const mins = window.windowDurationMins;
  if (mins === 7 * 24 * 60) return "每周";
  if (mins === 30 * 24 * 60) return "每月";
  if (mins && mins % 1440 === 0) return `${mins / 1440} 天`;
  if (mins && mins % 60 === 0) return `${mins / 60} 小时`;
  if (mins) return `${mins} 分钟`;
  return { session: "本周期", weekly: "每周", monthly: "每月", other: "其他" }[window.kind];
}

const familyNames = { account: "", thirdParty: "Claude / GPT", gemini: "Gemini", other: "其他" };
type QuotaFamily = keyof typeof familyNames;

function family(window: ServerProviderUsageWindow): QuotaFamily {
  if (/^3p-/iu.test(window.id) || /^Claude and GPT\b/iu.test(window.label)) return "thirdParty";
  if (/^gemini-/iu.test(window.id) || /^(?:Gemini\b|Session$|Weekly$)/iu.test(window.label))
    return "gemini";
  return "other";
}

function quotaWindow(window: ServerProviderUsageWindow, now: number) {
  const reset = window.resetsAt ? Date.parse(window.resetsAt) : null;
  const expired = reset !== null && (!Number.isFinite(reset) || reset <= now);
  const rounded = remainingPercent(window);
  const remaining = 100 - window.usedPercent;
  const value = expired
    ? "待刷新"
    : rounded === 0 && remaining > 0
      ? "<1%"
      : rounded === 100 && remaining < 100
        ? ">99%"
        : `${rounded}%`;
  return { id: window.id, period: period(window), value, reset, expired, remaining };
}

export type QuotaWindow = ReturnType<typeof quotaWindow>;

export function quotaSummary(
  id: QuotaProvider,
  provider: ServerProvider | undefined,
  enabled: boolean,
  connected: boolean,
  now: number,
) {
  const limits = provider?.usageLimits;
  const checkedAt = limits ? Date.parse(limits.checkedAt) : undefined;
  const empty = (status: string) => ({ status, checkedAt: undefined, groups: [] });
  if (!enabled) return empty("已关闭");
  if (!connected) return empty("已断开");
  if (!provider || provider.driver !== id || provider.instanceId !== id) return empty("未连接");
  if (!provider.enabled) return empty("未启用");
  if (
    provider.auth.status === "unauthenticated" ||
    limits?.unavailable?.message?.startsWith("Sign in ")
  )
    return empty("未登录");
  if (provider.status === "error" || provider.availability === "unavailable")
    return empty("连接异常");
  if (!limits || checkedAt === undefined) return empty("等待读取");
  if (limits.needsUsageAccess) return empty("未授权");
  if (limits.unavailable?.reason === "probeFailed") return empty("读取失败");
  if (limits.unavailable || !limits.windows.length) return empty("暂未提供");
  if (!Number.isFinite(checkedAt) || now - checkedAt >= quotaMaxAge) return empty("待刷新");

  const byId = new Map(limits.windows.map((window) => [window.id, window]));
  const windows = sortUsageWindows(provider.driver, [...byId.values()]);
  const grouped = new Map<QuotaFamily, QuotaWindow[]>();
  for (const window of windows) {
    const name = id === "codex" ? "account" : family(window);
    const items = grouped.get(name) ?? [];
    items.push(quotaWindow(window, Math.max(checkedAt, now)));
    grouped.set(name, items);
  }
  const groups = Array.from(grouped, ([id, windows]) => ({ id, name: familyNames[id], windows }));
  return { status: "", checkedAt, groups };
}
