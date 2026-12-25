import { freshRoom } from "./proposal.mjs";
import { uuid, digest, need, localError } from "./store.mjs";
import { portrait } from "./timeline.mjs";
import { peers, titles, providerOf, connectionStamp } from "./catalog.mjs";

// Fixed native action only. Even a matching shell command is never a grant.
export const operation = "installation-metadata-security-v1";
export function installationIntent(text) {
  const m =
    /^(?:请|帮我|麻烦|能否|可以|想|请你|\s)*(?:检查|查看|核对|查询|看)(?:一下|下|一下子)?\s*(?:本机|本地|已安装的)?\s*(Antigravity|Codex)(?:\s*CLI)?\s*(?:的)?(?:安装(?:状态|情况|信息)?|版本(?:号|和签名)?|签名(?:和版本)?)(?:吗|吧)?[？?。！! ]*$/iu.exec(
      text.trim(),
    );
  return m?.[1].toLowerCase();
}
function scope(c, room, data) {
  c.checkProject(room);
  const person = room.agents[0],
    account = connectionStamp(c.home, providerOf(c.cfg, data.target));
  // An API profile represents an endpoint, not a verified account. A rotated
  // key can therefore never inherit an installation-check grant.
  const identity =
    data.member === "api" ? "" : connectionStamp(c.home, providerOf(c.cfg, data.member));
  const id =
    account &&
    identity &&
    digest(
      JSON.stringify([
        operation,
        room.environmentId,
        room.projectId,
        room.workspace,
        person.id,
        person.name,
        person.duty,
        data.member,
        data.target,
        account,
        identity,
      ]),
    );
  return {
    id,
    assistant: person.name,
    owner: person.id,
    member: data.member,
    target: data.target,
    project: room.projectName,
    path: room.scratch ? "临时工作区" : room.workspace,
    operation,
  };
}
export function startCheck(c, a, project) {
  need(peers.includes(a.target) && [...peers, "api"].includes(a.route?.member));
  let room = a.id ? c.store.room(a.id) : freshRoom(c, { ...a, mode: "check" }, project);
  need(room?.direct && !room.archived && !room.imported);
  const person = room.agents[0],
    now = Date.now();
  const meta = {
    member: a.route.member,
    target: a.target,
  };
  const grant = scope(c, room, meta);
  const saved = grant.id && c.store.get("grant:" + grant.id);
  const user = { id: uuid(), role: "user", body: a.text, localOnly: true, time: now };
  const row = {
    id: uuid(),
    role: "assistant",
    time: now + 1,
    owner: person.id,
    name: person.name,
    ...portrait(person),
    state: "waiting",
    localOnly: true,
    body: "我会核对版本和签名，不会运行目标程序或修改文件。",
    localCheck: {
      ...meta,
      scope: grant.id,
      token: uuid(),
      label: titles[a.target],
      project: grant.project,
      path: grant.path,
    },
  };
  if (room.provisional) {
    room.goal = a.text.trim() || "安装检查";
    delete room.provisional;
  }
  room = c.store.save({ ...room, local: [...(room.local ?? []), user, row] });
  const draft = c.store.get("draft:" + (a.id || ""));
  if (draft?.text === a.text) c.store.removeItem("draft:" + (a.id || ""));
  c.select(room.id);
  c.emit("sent", { id: room.id, nonce: a.nonce, origin: a.id || "", text: a.text });
  if (saved)
    acceptCheck(c, {
      id: room.id,
      message: row.id,
      token: row.localCheck.token,
      decision: "stored",
    });
  c.publish();
}
export function acceptCheck(c, a) {
  const room = c.store.room(a.id);
  need(room?.direct && !room.archived && a.id === c.selected);
  const row = room.local.find((r) => r.id === a.message);
  const card = row?.localCheck;
  need(
    card && card.token === a.token && ["stored", "once", "always", "reject"].includes(a.decision),
  );
  if (a.decision === "reject") {
    delete row.localCheck;
    row.state = "cancelled";
    row.body = "已取消安装检查。";
    row.time = Date.now();
    c.store.save(room);
    c.publish();
    return;
  }
  const grant = scope(c, room, card);
  if (grant.id !== card.scope) {
    card.scope = grant.id;
    card.token = uuid();
    c.store.save(room);
    c.publish();
    throw localError("连接已变化，请重新确认安装检查。");
  }
  if (a.decision === "always" || a.decision === "stored")
    need(grant.id, "无法识别当前账户，请选择仅这次。");
  if (a.decision === "stored") need(c.store.get("grant:" + grant.id)?.operation === operation);
  const token = uuid();
  c.store.transact(() => {
    if (a.decision === "always") c.store.set("grant:" + grant.id, { ...grant, time: Date.now() });
    delete row.localCheck;
    row.state = "running";
    row.body = "正在核对安装信息…";
    row.localToken = token;
    c.store.save(room);
  });
  c.reads.set(token, {
    id: a.id,
    message: a.message,
    target: card.target,
    until: Date.now() + 30_000,
  });
  const version = providerOf(c.cfg, card.target)?.version;
  const recorded = typeof version === "string" && /^[\w.+ -]{1,64}$/u.test(version) ? version : "";
  c.emit("inspect", { token, target: card.target, recorded, operation });
  c.publish();
}
export function finishCheck(c, a) {
  const ref = c.reads.get(a.token);
  need(ref && ref.target === a.target);
  c.reads.delete(a.token);
  const room = c.store.room(ref.id);
  const row = room.local.find((r) => r.id === ref.message && r.localToken === a.token);
  need(row);
  row.body = a.ok && ref.until >= Date.now() ? a.result : "没有读到有效的安装信息，请重试。";
  row.state = a.ok && ref.until >= Date.now() ? "completed" : "failed";
  row.time = Date.now();
  delete row.localToken;
  c.store.save(room);
  c.publish();
}
