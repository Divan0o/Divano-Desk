import * as Schema from "effect/Schema";
import { Rpc, RpcGroup } from "effect/rpc";

// Deliberately separate from the general server and remote RPC catalog.
const settings = {
  name: Schema.String,
  slug: Schema.String,
  model: Schema.String,
  provider: Schema.Literal("codex"),
  files: Schema.Boolean,
};
const result = Schema.Struct({
  ok: Schema.Boolean,
  issue: Schema.optional(Schema.String),
  id: Schema.optional(Schema.String),
});
const optionalText = Schema.NullOr(Schema.String);
export const BotSnapshot = Schema.Struct({
  bots: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      slug: Schema.String,
      model: Schema.String,
      provider: Schema.String,
      generation: Schema.Number,
      tier: Schema.String,
    }),
  ),
  jobs: Schema.Array(
    Schema.Struct({
      prompt: Schema.String,
      id: Schema.String,
      name: Schema.String,
      model: Schema.String,
      status: Schema.String,
      reply: optionalText,
      issue: optionalText,
      actionId: optionalText,
      attempt: Schema.NullOr(Schema.Number),
      execution: optionalText,
      receipt: optionalText,
    }),
  ),
  tickets: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      jobId: Schema.String,
      token: Schema.String,
      title: Schema.String,
      rationale: Schema.String,
      card: optionalText,
      expires: Schema.Number,
      prompt: Schema.String,
      model: Schema.String,
      name: Schema.String,
    }),
  ),
});
export const SineBotRpcGroup = RpcGroup.make(
  Rpc.make("bots.create", { payload: Schema.Struct(settings), success: result }),
  Rpc.make("bots.update", {
    payload: Schema.Struct({ ...settings, id: Schema.String, generation: Schema.Int }),
    success: result,
  }),
  Rpc.make("jobs.dispatch", {
    payload: Schema.Struct({
      botId: Schema.String,
      prompt: Schema.String,
      key: Schema.String,
      depth: Schema.Int,
    }),
    success: result,
  }),
  Rpc.make("jobs.cancel", { payload: Schema.Struct({ jobId: Schema.String }), success: result }),
  Rpc.make("jobs.verifyUnknownAction", {
    payload: Schema.Struct({
      jobId: Schema.String,
      actionId: Schema.String,
      attempt: Schema.Int,
      choice: Schema.Literals(["completed", "resend", "abort"]),
    }),
    success: result,
  }),
  Rpc.make("approvals.decide", {
    payload: Schema.Struct({
      ticketId: Schema.String,
      token: Schema.String,
      decision: Schema.Literals(["approve", "reject"]),
    }),
    success: result,
  }),
  Rpc.make("jobs.getTrackSnapshot", {
    payload: Schema.Struct({}),
    success: Schema.NullOr(BotSnapshot),
  }),
  Rpc.make("jobs.watch", { payload: Schema.Struct({}), success: Schema.Boolean, stream: true }),
);
