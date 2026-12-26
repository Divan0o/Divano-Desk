import { NodeChildProcess, NodeFS, NodePath } from "./platform.ts";
import type { ServerProvider } from "@t3tools/contracts";
import { isTrialJob } from "./domain.ts";
import type { Binding, Job, Provider, Receipt, Worker } from "./domain.ts";
import { accountStamp, connectionStamp, hash, need, unavailable } from "./guards.ts";

// One explicitly approved, single-turn text request. Never start a shell, consume
// launch arguments from a job, or inherit tools / hooks from the user's profile.
export function stageText(binary: string, j: Job): Worker {
  need(["low", "medium", "high", "xhigh"].includes(j.thinking_level), unavailable);
  const args = [
    "exec",
    "--ignore-user-config",
    "--ignore-rules",
    "--ephemeral",
    "--no-subagents",
    "--skip-git-repo-check",
    "--sandbox",
    "read-only",
    "--json",
    "--model",
    j.model_id,
    "-c",
    'model_provider="openai"',
    "-c",
    "model_reasoning_effort=" + JSON.stringify(j.thinking_level),
    "-c",
    "sandbox_workspace_write.network_access=false",
    "-c",
    "mcp_servers={}",
    "-c",
    'web_search="disabled"',
    "-c",
    "project_doc_max_bytes=0",
    ...[
      "computer_use",
      "browser_use",
      "browser_use_external",
      "image_generation",
      "js_repl",
      "code_mode",
      "request_permissions_tool",
      "external_agent_memory_import",
      "shell_tool",
      "unified_exec",
      "hooks",
      "plugins",
      "apps",
      "multi_agent",
      "shell_snapshot",
    ].flatMap((flag) => ["--disable", flag]),
    "-",
  ];
  const child = NodeChildProcess.spawn(binary, args, {
    cwd: j.workspace_path,
    stdio: ["pipe", "pipe", "ignore"],
    shell: false,
    detached: true,
    env: { HOME: process.env.HOME, PATH: process.env.PATH, LANG: process.env.LANG, NO_COLOR: "1" },
  });
  let sent = false,
    released = false;
  let output = "";
  let timeout: AbortSignal | undefined;
  const release = () => {
    timeout?.removeEventListener("abort", release);
    if (released) return;
    released = true;
    if (child.pid) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        /* The staged process group is gone. */
      }
    }
  };
  // An exited leader may still have descendants holding the output pipe.
  child.once("exit", release);
  const done = new Promise<Receipt | undefined>((resolve) => {
    child.once("error", () => resolve(undefined));
    child.stdin.once("error", () => {
      release();
      resolve(undefined);
    });
    child.stdout.once("error", () => {
      release();
      resolve(undefined);
    });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (part: string) => {
      if (output.length + part.length > 512_000) {
        release();
        resolve(undefined);
        return;
      }
      output += part;
    });
    child.once("close", (code) => {
      if (code !== 0 || !sent) return resolve(undefined);
      try {
        let id = "",
          reply = "",
          began = false,
          completed = false;
        for (const line of output.trim().split("\n")) {
          const event = JSON.parse(line);
          // Accept exactly one text-only thread. A trailing reply cannot
          // turn an ambiguous, tool-bearing or terminal stream into success.
          if (
            completed ||
            (event.item && !["reasoning", "agent_message"].includes(event.item.type))
          )
            return resolve(undefined);
          if (event.type === "thread.started") {
            if (id || typeof event.thread_id !== "string" || !event.thread_id)
              return resolve(undefined);
            id = event.thread_id;
          } else if (!id) return resolve(undefined);
          else if (event.type === "turn.started") {
            if (began || reply) return resolve(undefined);
            began = true;
          } else if (["item.started", "item.updated", "item.completed"].includes(event.type)) {
            if (!event.item) return resolve(undefined);
            if (event.type === "item.completed" && event.item.type === "agent_message")
              reply = event.item.text;
          } else if (event.type === "turn.completed") completed = true;
          else return resolve(undefined);
        }
        resolve(
          completed && id && typeof reply === "string" && reply
            ? { id, reply, outcome: "success" }
            : undefined,
        );
      } catch {
        resolve(undefined);
      }
    });
  });
  return {
    release,
    send: async (a) => {
      need(
        !sent &&
          !released &&
          a.status === "executing" &&
          (isTrialJob(j)
            ? a.action_kind === "harness.model" &&
              j.depth === 1 &&
              JSON.parse(j.scope_json).effective === "L0_READONLY" &&
              JSON.parse(a.payload_json).input === j.objective_digest
            : a.action_kind === "provider.send" && !!a.ticket_id) &&
          !child.killed &&
          child.exitCode === null &&
          a.job_id === j.job_id &&
          hash(j.input_prompt) === j.objective_digest,
        unavailable,
      );
      sent = true;
      timeout = AbortSignal.timeout(300_000);
      timeout.addEventListener("abort", release, { once: true });
      child.stdin.end(j.input_prompt, "utf8");
      return done;
    },
  };
}

export class TextProvider implements Provider {
  readonly home: string;
  private readonly binary: string;
  providers: readonly ServerProvider[] = [];
  constructor(home: string, binary: string) {
    this.home = home;
    this.binary = binary;
  }
  binding(provider: string, model: string): Binding | undefined {
    const p = this.providers.find(
      (item) => item.instanceId === provider && item.driver === provider,
    );
    if (
      provider !== "codex" ||
      !p ||
      !p.models.some((m) => m.slug === model && !m.isCustom) ||
      !NodePath.isAbsolute(this.binary)
    )
      return;
    const account = accountStamp(p),
      connection = connectionStamp(this.home, p);
    if (!account || !connection) return;
    try {
      const path = NodeFS.realpathSync(this.binary),
        st = NodeFS.statSync(path, { bigint: true });
      if (!st.isFile() || !(st.mode & 0o111n)) return;
      return {
        provider_id: provider,
        model_id: model,
        account_stamp: account,
        connection_stamp: hash([connection, path, st.dev, st.ino, st.ctimeNs].join("|")),
      };
    } catch {
      return;
    }
  }
  prepare(j: Job) {
    return stageText(this.binary, j);
  }
}
