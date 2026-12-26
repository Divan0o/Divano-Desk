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
    let daemon_epoch = NodeCrypto.randomUUID();
    let seq = 1;
    let notify, received;
    const refresh = async () => {
      const next = Promise.withResolvers();
      received = next.resolve;
      notify({ daemon_epoch, cursor_seq: ++seq, events: [{ seq }] });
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
          NodeAssert.equal(method, "jobs.subscribeDelta");
          notify = cb;
          return () => {};
        },
        async request(method, payload) {
          if (method === "jobs.getTrackSnapshot")
            return { daemon_epoch, cursor_seq: seq, data: { tickets: ticket ? [ticket] : [] } };
          calls.push({ method, payload });
          const id = ticket.jobId;
          ticket = null;
          return { ok: true, id };
        },
      },
    };
    await openBots(c);
    const original = events.at(-1).value.tickets[0];
    daemon_epoch = NodeCrypto.randomUUID();
    await handleBot(c, { method: "refresh", requestId: NodeCrypto.randomUUID() });
    const stale = events.findLast((x) => x.event === "botInbox").value.tickets[0];
    NodeAssert.notEqual(stale.ref, original.ref);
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
    for (const event of ["botInbox", "botResult", "trackDelta", "approvalCard"]) {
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

NodeTest.test(
  "replay fills gaps before replacing the original projection, drops old frames and invalidates old refs",
  async () => {
    const calls = [],
      frames = [];
    const jobId = NodeCrypto.randomUUID();
    const threadId = NodeCrypto.randomUUID();
    let ticket = { id: NodeCrypto.randomUUID(), token: NodeCrypto.randomUUID(), jobId };
    let seq = 2,
      epoch = NodeCrypto.randomUUID(),
      notify;
    const c = {
      extra: new Set(),
      emit: (event, value) => {
        if (event === "botInbox") frames.push(value);
      },
      rpc: {
        supportsBots: true,
        subscribe: (method, input, next) => {
          NodeAssert.equal(method, "jobs.subscribeDelta");
          NodeAssert.deepEqual(input, { daemon_epoch: epoch, after_seq: seq });
          notify = next;
          return () => {};
        },
        request: async (method, input) => {
          calls.push(method);
          if (method === "jobs.listEventsSince") {
            NodeAssert.equal(input.after_seq, 2);
            return {
              daemon_epoch: epoch,
              cursor_seq: 5,
              events: [{ seq: 3 }, { seq: 4 }, { seq: 5 }],
            };
          }
          NodeAssert.equal(method, "jobs.getTrackSnapshot");
          return {
            daemon_epoch: epoch,
            cursor_seq: seq,
            data: {
              tickets: ticket ? [ticket] : [],
              jobs: [{ id: jobId, threadId, status: ticket ? "needs_approval" : "completed" }],
            },
          };
        },
      },
    };
    await openBots(c);
    const stale = frames[0].tickets[0];
    const send = (n, extra = {}) =>
      notify({ daemon_epoch: epoch, cursor_seq: n, events: [{ seq: n }], ...extra });
    ticket = null;
    seq = 5;
    await send(5);
    await send(5);
    await send(3);
    NodeAssert.deepEqual(calls, [
      "jobs.getTrackSnapshot",
      "jobs.listEventsSince",
      "jobs.getTrackSnapshot",
    ]);
    NodeAssert.equal(frames.length, 2);
    NodeAssert.deepEqual(frames.at(-1).jobs, [{ id: jobId, threadId, status: "completed" }]);
    NodeAssert.deepEqual(frames.at(-1).tickets, []);
    epoch = NodeCrypto.randomUUID();
    seq = 1;
    await send(seq);
    seq = 1200;
    await send(seq, { resync_required: true, events: [] });
    NodeAssert.equal(frames.length, 4);
    await handleBot(c, {
      method: "approvals.decide",
      ticketId: stale.id,
      ref: stale.ref,
      decision: "approve",
      requestId: NodeCrypto.randomUUID(),
    });
    NodeAssert.ok(!calls.includes("approvals.decide"));
    NodeAssert.ok(frames.slice(1).every((x) => x.tickets.length === 0 && x.jobs.length === 1));
  },
);

NodeTest.test(
  "desktop rejects extra synth controls before RPC, repairs nested display fields and retains private ticket tokens",
  async () => {
    const calls = [],
      events = [],
      botId = NodeCrypto.randomUUID(),
      token = NodeCrypto.randomUUID(),
      id = NodeCrypto.randomUUID(),
      epoch = NodeCrypto.randomUUID();
    const c = {
      extra: new Set(),
      emit: (event, value) =>
        events.push(JSON.parse(desktopPacket({ type: "desktop", event, value }))),
      rpc: {
        supportsBots: true,
        subscribe: () => () => {},
        request: async (method, payload) => {
          if (method === "jobs.getTrackSnapshot")
            return {
              daemon_epoch: epoch,
              cursor_seq: 1,
              data: {
                tickets: [{ id, token }],
                bots: [{ id: botId, name: "\ud800", ui_synth_json: { waveform: "square" } }],
                handoffs: [{ id, fromBot: botId }],
              },
            };
          calls.push({ method, payload });
          return { ok: true, id: botId };
        },
      },
    };
    await openBots(c);
    const send = (extra) =>
      handleBot(c, {
        method: "bots.updateUiSynth",
        requestId: NodeCrypto.randomUUID(),
        botId,
        waveform: "square",
        ...extra,
      });
    for (const key of [
      "armed",
      "auto_trigger_enabled",
      "autonomy_tier",
      "capability_json",
      "budget_json",
      "unknown",
    ]) {
      await send({ [key]: true });
      NodeAssert.ok(events.at(-1).value.issue);
    }
    await send({});
    NodeAssert.deepEqual(calls, [
      { method: "bots.updateUiSynth", payload: { botId, waveform: "square" } },
    ]);
    const projected = events.findLast((e) => e.event === "botInbox").value;
    NodeAssert.equal(projected.bots[0].name, "\ufffd");
    NodeAssert.equal(projected.handoffs[0].fromBot, botId);
    NodeAssert.equal(projected.tickets[0].ref, events[0].value.tickets[0].ref);
    NodeAssert.ok(!JSON.stringify(events).includes(token));
  },
);
