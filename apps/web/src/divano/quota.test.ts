import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  quotaSummary,
  quotaMaxAge,
  type QuotaProvider,
} from "@t3tools/client-runtime/divano/quota";

const checkedAt = "2026-12-19T03:00:00Z";
const now = Date.parse(checkedAt);
const session: ServerProviderUsageWindow = {
  id: "primary",
  kind: "session",
  label: "Session",
  windowDurationMins: 300,
  usedPercent: 20,
  resetsAt: "2026-12-19T06:30:00Z",
};

function provider(id: QuotaProvider, windows: ServerProviderUsageWindow[]): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(id),
    driver: ProviderDriverKind.make(id),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    models: [],
    slashCommands: [],
    skills: [],
    checkedAt,
    usageLimits: { checkedAt, windows },
  };
}

describe("Desk subscription quota", () => {
  it("keeps model families separate and does not count a duplicate bucket twice", () => {
    const gemini = { ...session, id: "gemini-5h" };
    const account = provider("antigravity", [
      { ...session, id: "3p-5h", label: "Claude and GPT session", usedPercent: 99.9 },
      gemini,
      { ...gemini, usedPercent: 100 },
      { ...gemini, id: "gemini-weekly", kind: "weekly", windowDurationMins: 10080, usedPercent: 0 },
    ]);
    expect(quotaSummary("antigravity", account, true, true, now).groups).toMatchObject([
      {
        id: "gemini",
        name: "Gemini",
        windows: [
          { period: "5 小时", value: "0%" },
          { period: "每周", value: "100%" },
        ],
      },
      { id: "thirdParty", name: "Claude / GPT", windows: [{ period: "5 小时", value: "<1%" }] },
    ]);
  });

  it("does not turn an expired allowance or a separate credit cap into a plan balance", () => {
    const account = provider("codex", [
      { ...session, resetsAt: checkedAt },
      { ...session, id: "secondary", kind: "weekly", windowDurationMins: 10080 },
      { ...session, id: "individual", kind: "monthly", usedPercent: 100 },
    ]);
    const result = quotaSummary("codex", account, true, true, now);
    expect(result.groups[0]?.id).toBe("account");
    expect(result.groups[0]?.windows).toMatchObject([
      { period: "5 小时", value: "待刷新" },
      { period: "每周", value: "80%" },
      { period: "月度点数", value: "0%" },
    ]);
  });

  it("hides the previous balance on revocation, disconnect, sign-out, failure, or a stale snapshot", () => {
    const account = provider("codex", [session]);
    const failed = {
      ...account,
      usageLimits: {
        checkedAt,
        windows: [session],
        unavailable: { reason: "probeFailed" as const, message: "user@example.invalid" },
      },
    };
    const snapshots = [
      quotaSummary("codex", account, false, true, now),
      quotaSummary("codex", account, true, false, now),
      quotaSummary("codex", { ...account, auth: { status: "unauthenticated" } }, true, true, now),
      quotaSummary("codex", failed, true, true, now),
      quotaSummary("codex", account, true, true, now + quotaMaxAge),
      quotaSummary(
        "codex",
        { ...account, instanceId: ProviderInstanceId.make("custom") },
        true,
        true,
        now,
      ),
    ];
    expect(snapshots.map((item) => item.status)).toEqual([
      "已关闭",
      "已断开",
      "未登录",
      "读取失败",
      "待刷新",
      "未连接",
    ]);
    expect(snapshots.every((item) => item.groups.length === 0)).toBe(true);
  });
});
