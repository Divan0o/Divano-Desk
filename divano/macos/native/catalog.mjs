import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { levelName, effortControl } from "../../../packages/client-runtime/src/divano/effort.ts";
import { validModelId } from "../../../packages/client-runtime/src/divano/profiles.ts";
import { digest, need } from "./store.mjs";

export const peers = ["codex", "antigravity"];
export const titles = { codex: "Codex", antigravity: "Antigravity", api: "API" };
export function accountOK(p) {
  return (
    !!p &&
    peers.includes(p.driver) &&
    p.instanceId === p.driver &&
    p.enabled &&
    p.installed &&
    p.status !== "error" &&
    p.auth.status === "authenticated" &&
    (p.driver !== "codex" || p.auth.type === "chatgpt")
  );
}
export const providerOf = (cfg, id) =>
  cfg.providers.find((p) => p.instanceId === id && p.driver === id);
function accountFields(p) {
  const a = p.auth;
  return [p.instanceId, a.type, a.profileId, a.workspaceId, a.email, a.endpoint];
}
// Stable across a file renewal, but insufficient by itself to grant control.
export function accountStamp(p) {
  if (!accountOK(p) || p.driver !== "codex" || !p.auth.deskAccountTag) return "";
  return digest(JSON.stringify([...accountFields(p), p.auth.deskAccountTag]));
}
function unifiedLoginEnabled() {
  return ["", "1", "true", "on"].includes(
    (process.env.AGY_UNIFIED_LOGIN ?? "").trim().toLowerCase(),
  );
}
function statLocalDir(dir) {
  const st = NodeFS.lstatSync(dir, { bigint: true });
  return st.isDirectory() && NodeFS.realpathSync(dir) === dir ? st : null;
}
function statLocalFile(file, requireNonEmpty) {
  const st = NodeFS.lstatSync(file, { bigint: true });
  return st.isFile() &&
    st.nlink === 1n &&
    (!requireNonEmpty || st.size > 0n) &&
    NodeFS.realpathSync(file) === file
    ? st
    : null;
}
function antigravityConnectionStamp(home, ids) {
  const profileDir = NodePath.join(home, "userdata/providers/antigravity", digest("antigravity"));
  const acpDir = NodePath.join(profileDir, "antigravity-acp");
  const legacyName = "antigravity-oauth-token";
  const unifiedName = legacyName + "-unified";
  const markerName = unifiedName + "-session";
  try {
    const profileStat = statLocalDir(profileDir);
    const acpStat = statLocalDir(acpDir);
    if (!profileStat || !acpStat) return "";
    let token = legacyName;
    if (unifiedLoginEnabled()) {
      const markerPath = NodePath.join(acpDir, markerName);
      let markerStat;
      try {
        markerStat = statLocalFile(markerPath, false);
        if (!markerStat) return "";
      } catch (error) {
        if (error?.code !== "ENOENT") return "";
      }
      if (markerStat) token = unifiedName;
    }
    const tokenPath = NodePath.join(acpDir, token);
    const st = statLocalFile(tokenPath, true);
    if (!st) return "";
    if (token === unifiedName) {
      return digest(
        JSON.stringify([
          ...ids,
          token,
          String(st.ino),
          String(st.ctimeNs),
          String(st.dev),
          String(st.size),
          String(profileStat.dev),
          String(profileStat.ino),
          String(acpStat.dev),
          String(acpStat.ino),
        ]),
      );
    }
    return digest(JSON.stringify([...ids, String(st.ino), String(st.ctimeNs), String(st.dev)]));
  } catch {
    return "";
  }
}
// Identity only. Never open a credential or return account identifiers to the view.
export function connectionStamp(home, p) {
  if (!accountOK(p)) return "";
  const ids = accountFields(p);
  if (p.instanceId === "antigravity") return antigravityConnectionStamp(home, ids);
  const codexDir = NodePath.join(NodeOS.homedir(), ".codex");
  const f = NodePath.join(codexDir, "auth.json");
  try {
    if (!statLocalDir(codexDir)) return "";
    const st = statLocalFile(f, true);
    if (!st) return "";
    return digest(JSON.stringify([...ids, String(st.ino), String(st.ctimeNs), String(st.dev)]));
  } catch (error) {
    if (error?.code === "ENOENT") {
      return p.auth.email || p.auth.profileId ? digest(JSON.stringify(ids)) : "";
    }
    return "";
  }
}
function levels(values) {
  return values.map((v) => ({ id: v.id, name: levelName(v.id, v.label) }));
}
export const apiSlug = (a) => a.id + "/" + a.model;
export function catalog(cfg, profiles) {
  const list = [];
  for (const id of peers) {
    const p = providerOf(cfg, id);
    if (!accountOK(p)) continue;
    for (const m of p.models) {
      if (
        m.isCustom ||
        !validModelId(m.slug) ||
        list.some((k) => k.member === id && k.model === m.slug)
      )
        continue;
      const ctl = effortControl(m);
      list.push({
        id: id + ":" + m.slug,
        member: id,
        model: m.slug,
        name: m.name || m.slug,
        service: titles[id],
        recommended: m.isDefault === true,
        goals: p.slashCommands?.some((command) => command.name === "goal") === true,
        levels: levels(ctl.choices),
        automatic: ctl.defaultLabel,
      });
    }
  }
  for (const a of profiles) {
    const slug = apiSlug(a);
    list.push({
      id: "api:" + slug,
      member: "api",
      model: slug,
      name: a.model,
      service: a.name,
      endpoint: a.base,
      levels: levels(a.levels.map((id) => ({ id }))),
      automatic: "模型默认",
    });
  }
  return list;
}
export function selection(cfg, profiles, choice, available = catalog(cfg, profiles)) {
  const { member, model, effort } = choice;
  const picked = available.find((m) => m.member === member && m.model === model);
  const serviceTitle = Object.hasOwn(titles, member) ? titles[member] : "助手";
  need(picked, serviceTitle + " 尚未连接或模型不可用，请检查设置。");
  need(
    effort === undefined || picked.levels.some((l) => l.id === effort),
    "请重新选择可用的思考强度。",
  );
  if (member === "api") return { picked, profile: profiles.find((a) => apiSlug(a) === model) };
  const p = providerOf(cfg, member);
  const m = p.models.find((m) => m.slug === model && !m.isCustom);
  const control = effortControl(m, effort);
  // ACP keeps a live session's last option when omitted. Send the same model-specific
  // default shown by the picker. Leave Codex and third-party default handling unchanged.
  const options =
    control.options ?? (member === "antigravity" ? control.defaultOptions : undefined);
  return {
    picked,
    wire: { instanceId: member, model, ...(options ? { options } : {}) },
  };
}
export function preferred(all, member, saved) {
  const choices = all.filter((m) => m.member === member);
  const m =
    choices.find((m) => m.model === saved?.model) ??
    choices.find((m) => m.recommended) ??
    choices[0];
  if (!m) return;
  return {
    member: m.member,
    model: m.model,
    ...(m.model === saved?.model && saved.effort ? { effort: saved.effort } : {}),
  };
}
export function quotas(cfg, summary, now = Date.now()) {
  return peers.map((id) => {
    const provider = providerOf(cfg, id);
    const enabled = cfg.settings.providerInstances[id]?.quotaAccess === true;
    const info = summary(id, provider, enabled, true, now);
    // Keep the known cycle names, never old percentages, when data becomes stale.
    if (info.status === "待刷新") {
      const then = Date.parse(provider?.usageLimits?.checkedAt);
      if (Number.isFinite(then)) {
        const last = summary(id, provider, enabled, true, then);
        info.checkedAt = then;
        info.groups = last.groups.map((g) => ({
          id: g.id,
          name: g.name,
          windows: g.windows.map((w) => ({
            id: w.id,
            period: w.period,
            expired: true,
            value: "待刷新",
            reset: w.reset,
          })),
        }));
      }
    }
    return {
      id,
      enabled,
      connected: accountOK(provider),
      name: titles[id],
      version: provider?.version ?? "",
      ...info,
    };
  });
}
export function resolvedModel(value) {
  return {
    member: value.member,
    model: value.model,
    ...(value.effort ? { effort: value.effort } : {}),
  };
}
export function authLink(raw) {
  if (!raw) return;
  try {
    const u = new URL(raw);
    if (
      u.protocol === "https:" &&
      (!u.port || u.port === "443") &&
      !u.username &&
      !u.password &&
      ["auth.openai.com", "accounts.google.com", "chatgpt.com", "auth0.openai.com"].includes(
        u.hostname,
      )
    )
      return u.href;
  } catch {
    /* never follow arbitrary links */
  }
}
