import { need, safeIssue, localError, uuid } from "./store.mjs";
import { isUUID } from "./proposal.mjs";

const messages = {
  0: "任务内容或授权已变化，请重新核对。",
  1: "审批已处理、过期或撤销，请刷新收件箱。",
  2: "无法核实原账号、连接或模型，任务已暂停。",
  3: "任务包含无效字符或敏感内容，已停止处理。",
  4: "无法核实原会话、工作区或执行记录，任务已暂停。",
  unavailable: "无法连接任务库，请核对本机服务。",
};
const failed = "操作未确认，请刷新核对。没有自动重发。";
const connections = new WeakMap();
class Inbox {
  tickets = new Map();
  sequence = 0;
  constructor(c) {
    this.c = c;
  }
  async read() {
    const sequence = ++this.sequence;
    const snapshot = await this.c.rpc.request("jobs.getTrackSnapshot");
    if (this.c.closed || sequence !== this.sequence) return;
    need(snapshot, messages.unavailable);
    const next = new Map();
    const tickets = snapshot.tickets.map(({ token, ...ticket }) => {
      need(isUUID(ticket.id) && isUUID(token));
      const old = this.tickets.get(ticket.id);
      const ref = old?.token === token ? old.ref : uuid();
      next.set(ticket.id, { ref, token });
      return { ...ticket, ref };
    });
    this.tickets = next;
    this.c.emit("botInbox", { ...snapshot, tickets });
  }
  lost(error) {
    this.sequence++;
    this.tickets.clear();
    this.c.emit("botInbox", { issue: safeIssue(error) });
  }
  async act(a) {
    let payload;
    switch (a.method) {
      case "bots.create":
      case "bots.update":
        payload = {
          name: a.name,
          slug: a.slug,
          provider: a.provider,
          model: a.model,
          files: a.files,
        };
        if (a.method === "bots.update")
          Object.assign(payload, { id: a.botId, generation: a.generation });
        break;
      case "jobs.dispatch":
        need(isUUID(a.key) && isUUID(a.botId));
        payload = { botId: a.botId, prompt: a.prompt, key: a.key, depth: 0 };
        break;
      case "jobs.cancel":
        payload = { jobId: a.jobId };
        break;
      case "jobs.verifyUnknownAction":
        payload = { jobId: a.jobId, actionId: a.actionId, attempt: a.attempt, choice: a.choice };
        break;
      case "approvals.decide": {
        const ticket = this.tickets.get(a.ticketId);
        need(ticket && ticket.ref === a.ref, messages[1]);
        payload = { ticketId: a.ticketId, token: ticket.token, decision: a.decision };
        break;
      }
      case "refresh":
        return;
      default:
        throw localError(messages[0]);
    }
    const result = await this.c.rpc.request(a.method, payload);
    need(
      result?.ok === true,
      Object.hasOwn(messages, result?.issue) ? messages[result.issue] : failed,
    );
    return result.id;
  }
}
export function openBots(c) {
  if (!c.rpc.supportsBots || connections.has(c)) return;
  const inbox = new Inbox(c);
  connections.set(c, inbox);
  c.extra.add(
    c.rpc.subscribe(
      "jobs.watch",
      {},
      () => {
        void inbox.read().catch((error) => inbox.lost(error));
      },
      () => inbox.lost(localError(messages.unavailable)),
    ),
  );
}
export async function handleBot(c, a) {
  const inbox = connections.get(c);
  if (!isUUID(a.requestId)) return;
  let id, issue;
  try {
    need(inbox && !c.waitingForHello, messages.unavailable);
    id = await inbox.act(a);
  } catch (error) {
    issue = safeIssue(error);
  }
  try {
    await inbox?.read();
  } catch (error) {
    inbox?.lost(error);
  }
  c.emit("botResult", { requestId: a.requestId, id, issue });
}
