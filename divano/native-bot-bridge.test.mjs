import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeTest from "node:test";
import { desktopPacket } from "./macos/host.mjs";
import { openBots, handleBot } from "./macos/native/bots.mjs";

NodeTest.test(
  "desktop binds each approval to the live ticket without exposing decision tokens",
  async () => {
    const events = [],
      calls = [];
    let ticket = {
      id: NodeCrypto.randomUUID(),
      token: NodeCrypto.randomUUID(),
      jobId: NodeCrypto.randomUUID(),
    };
    let notify, received;
    const refresh = async () => {
      const next = Promise.withResolvers();
      received = next.resolve;
      notify();
      await next.promise;
    };
    const c = {
      extra: new Set(),
      emit: (event, value) => {
        events.push({ event, value });
        received?.();
      },
      rpc: {
        supportsBots: true,
        subscribe(method, _, cb) {
          NodeAssert.equal(method, "jobs.watch");
          notify = cb;
          return () => {};
        },
        async request(method, payload) {
          if (method === "jobs.getTrackSnapshot") return { tickets: ticket ? [ticket] : [] };
          calls.push({ method, payload });
          const id = ticket.jobId;
          ticket = null;
          return { ok: true, id };
        },
      },
    };
    openBots(c);
    await refresh();
    const stale = events.at(-1).value.tickets[0];
    const approve = (record) =>
      handleBot(c, {
        requestId: NodeCrypto.randomUUID(),
        method: "approvals.decide",
        decision: "approve",
        ticketId: record.id,
        ref: record.ref,
      });
    NodeAssert.ok(!JSON.stringify(events).includes(ticket.token));
    const token = NodeCrypto.randomUUID();
    ticket = { ...ticket, token };
    await refresh();
    await approve(stale);
    NodeAssert.equal(calls.length, 0);
    const current = events.findLast((e) => e.event === "botInbox").value.tickets[0];
    await approve(current);
    await approve(current);
    NodeAssert.deepEqual(calls, [
      { method: "approvals.decide", payload: { ticketId: current.id, token, decision: "approve" } },
    ]);
    NodeAssert.ok(!JSON.stringify(events).includes(token));
  },
);
NodeTest.test(
  "bot packets repair display text only and raw failures are never forwarded",
  async () => {
    const raw = "\ud800";
    for (const event of ["botInbox", "botResult"]) {
      NodeAssert.equal(
        JSON.parse(desktopPacket({ type: "desktop", event, text: raw })).text,
        "\ufffd",
      );
    }
    NodeAssert.equal(JSON.parse(desktopPacket({ op: "bot", prompt: raw })).prompt, raw);
    const events = [];
    const c = {
      extra: new Set(),
      emit: (event, value) => events.push({ event, value }),
      rpc: {
        supportsBots: true,
        subscribe: () => () => {},
        request: async () => {
          throw new Error("/Users/private https://example.invalid token=secret");
        },
      },
    };
    openBots(c);
    await handleBot(c, { method: "refresh", requestId: NodeCrypto.randomUUID() });
    NodeAssert.doesNotMatch(JSON.stringify(events), /Users|https|token|secret/);
    NodeAssert.match(events[0].value.issue, /本机/);
  },
);
