import { mentionsProtected } from "./protected.ts";
import { hash, invalid, need, protocolUUID, strictObject, text, unsafe } from "./guards.ts";

export type Target = "EXPERIENCE.md" | "MEMORY.md" | "skills/*.md" | "prompt_template";
type TrialMode = "sequential" | "parallel";
type AdoptMode = "auto" | "reference" | "general" | "domain" | "combined";
type TrialAction =
  | "provider.send"
  | "worktree.merge"
  | "file.delete"
  | "computer.use"
  | "external.send";

export type TrialInput = {
  engine: "model" | "deterministic";
  goal?: string;
  botId: string;
  generation: number;
  key: string;
  once: boolean;
  mode: TrialMode;
  k: 1 | 2;
  target: Target;
  adopt: AdoptMode;
  jobId?: string;
  draft?: string;
  material: string;
  checks: string[];
  routineId?: string;
  actions: TrialAction[];
};

const TARGETS = new Set<Target>(["EXPERIENCE.md", "MEMORY.md", "skills/*.md", "prompt_template"]);
const ENGINES = new Set<TrialInput["engine"]>(["deterministic", "model"]);
const MODES = new Set<TrialMode>(["sequential", "parallel"]);
const KS = new Set<1 | 2>([1, 2]);
const ADOPTS = new Set<AdoptMode>(["auto", "reference", "general", "domain", "combined"]);
const ACTIONS = new Set<TrialAction>([
  "provider.send",
  "worktree.merge",
  "file.delete",
  "computer.use",
  "external.send",
]);
const TRIAL_KEYS = new Set([
  "engine",
  "goal",
  "botId",
  "generation",
  "key",
  "once",
  "mode",
  "k",
  "target",
  "adopt",
  "jobId",
  "draft",
  "material",
  "checks",
  "routineId",
  "actions",
]);
const EVO_KEYS = new Set(["botId", "generation", "enabled"]);

// There is no path or tool resolver in a trial. Reject private targets even
// when mentioned in the draft, evidence lines or the previous job's output.
const locked = [
  "plugin",
  "credential",
  "powershell",
  "subprocess",
  "childprocess",
  "ossystem",
  "printenv",
  "processenv",
  "environmentvariable",
  "environmentconfig",
  "hostscript",
  "unsandboxed",
  "凭证",
  "凭据",
  "密钥",
  "私钥",
  "环境变量",
  "环境配置",
  "脚本",
  "插件",
  "命令行",
  "访问令牌",
];
const instructions = [
  /\$\{?[a-z_]|%(?:[0-9a-f]{2}|[a-z_]+%)|\\(?:u\{?[0-9a-f]{4}|x[0-9a-f]{2})/u,
  /(?:^|[^a-z0-9])(?:touch|mkdir|mv|cp|cat|echo|printf|open|git|npm|npx|ssh|scp|kill|tee|xargs|find|ls|cd|base64)\s+\S/u,
  /(?:^|[^a-z0-9_])(?:[a-z][a-z0-9]*_[a-z0-9_]+|home|path|lang|user)\s*=/u,
  /`{3,}|^[ \t]*~{3,}|#!|\$\(|\.\.[/\\]|~[/\\]|[a-z]:[/\\]|\\\\/mu,
  /(?:^|[^a-z0-9])(?:env|dotenv|envrc|scripts?|bash|zsh|sh|sudo|osascript|shell|exec|eval|spawn|chmod|launchctl|curl|wget|token)(?![a-z0-9])/u,
  /(?:^|[^a-z0-9])(?:rm|python3?|node|deno|bun|ruby|perl|php|export)\s+\S/u,
  /\.(?:sh|bash|zsh|ps1|bat|cmd|vbs|py|rb|pl|php|lua|awk|[cm]?js|exe|dylib|command|ssh|aws|npmrc|netrc|bashrc|zshrc)(?![a-z0-9])/u,
  /(?:^|[^a-z0-9:/])\/(?:users|home|root|etc|var|tmp|opt|usr|bin|sbin|lib|dev|proc|sys|private|volumes|applications|library|system|mnt|media)(?![a-z0-9])/u,
];
export function harnessText(value: unknown, max = 8192): string {
  const raw = text(value, max, true);
  const clean = raw.normalize("NFKC").toLowerCase();
  need(!/[\p{Cf}\u2028\u2029]/u.test(clean), unsafe);
  need(!mentionsProtected(clean, locked) && !instructions.some((re) => re.test(clean)), unsafe);
  return raw;
}

function strictArray(v: unknown, max: number): unknown[] {
  need(
    Array.isArray(v) && Object.getPrototypeOf(v) === Array.prototype && v.length <= max,
    invalid,
  );
  const out: unknown[] = [];
  for (let i = 0; i < v.length; i++) {
    const d = Object.getOwnPropertyDescriptor(v, i);
    need(d !== undefined && "value" in d && d.enumerable, invalid);
    out.push(d.value);
  }
  need(Reflect.ownKeys(v).length === v.length + 1, invalid);
  return out;
}

function uuid(v: unknown) {
  need(typeof v === "string" && protocolUUID(v), invalid);
  return v;
}
function owner(o: Record<string, unknown>) {
  const generation = o.generation;
  need(
    typeof generation === "number" && Number.isSafeInteger(generation) && generation >= 1,
    invalid,
  );
  return { botId: uuid(o.botId), generation };
}
function bool(v: unknown) {
  need(typeof v === "boolean", invalid);
  return v;
}

function pick<T extends string | number>(
  o: Record<string, unknown>,
  key: string,
  allowed: ReadonlySet<T>,
  fallback: T,
): T {
  if (!Object.hasOwn(o, key)) return fallback;
  const v = o[key];
  need((allowed as ReadonlySet<unknown>).has(v), invalid);
  return v as T;
}

function decodeChecks(o: Record<string, unknown>): string[] {
  if (!Object.hasOwn(o, "checks")) return [];
  const seen = new Set<string>();
  return strictArray(o.checks, 16).map((item) => {
    need(typeof item === "string" && item === item.trim() && !/[\r\n]/u.test(item), invalid);
    const v = harnessText(item, 128);
    need(!seen.has(v), invalid);
    seen.add(v);
    return v;
  });
}

function decodeActions(o: Record<string, unknown>): TrialAction[] {
  if (!Object.hasOwn(o, "actions")) return [];
  const seen = new Set<TrialAction>();
  return strictArray(o.actions, ACTIONS.size).map((item) => {
    need((ACTIONS as ReadonlySet<unknown>).has(item) && !seen.has(item as TrialAction), invalid);
    const v = item as TrialAction;
    seen.add(v);
    return v;
  });
}

export function decodeTrial(input: unknown): TrialInput {
  const o = strictObject(input, TRIAL_KEYS);
  const target = pick(o, "target", TARGETS, "EXPERIENCE.md");
  const engine = pick(o, "engine", ENGINES, "deterministic");
  const hasGoal = Object.hasOwn(o, "goal");
  const hasDraft = Object.hasOwn(o, "draft");
  const hasJob = Object.hasOwn(o, "jobId");
  const hasRoutine = Object.hasOwn(o, "routineId");
  need(hasRoutine === (target === "prompt_template") && !(hasDraft && hasJob), invalid);
  need(
    engine === "model" ? hasGoal || hasDraft || hasJob : !hasGoal && (hasDraft || hasJob),
    invalid,
  );
  const out: TrialInput = {
    engine,
    ...owner(o),
    key: uuid(o.key),
    once: Object.hasOwn(o, "once") ? bool(o.once) : false,
    mode: pick(o, "mode", MODES, "parallel"),
    k: pick(o, "k", KS, 1),
    target,
    adopt: pick(o, "adopt", ADOPTS, "auto"),
    material: Object.hasOwn(o, "material") ? harnessText(o.material, 4096) : "",
    checks: decodeChecks(o),
    actions: decodeActions(o),
  };
  if (hasJob) out.jobId = uuid(o.jobId);
  else if (hasDraft) out.draft = harnessText(o.draft, 4096);
  if (hasGoal) out.goal = harnessText(o.goal, 4096);
  if (engine === "model") need(out.adopt === "auto" && !out.actions.length, invalid);
  if (hasRoutine) out.routineId = uuid(o.routineId);
  return out;
}

// Keep pre-v3 idempotency keys valid when the engine is omitted.
export function requestHash(p: TrialInput) {
  return hash(JSON.stringify({ ...p, engine: p.engine === "model" ? p.engine : undefined }));
}

export function decodeEvo(input: unknown): { botId: string; generation: number; enabled: boolean } {
  const o = strictObject(input, EVO_KEYS);
  return { ...owner(o), enabled: bool(o.enabled) };
}
