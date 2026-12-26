import { invalid, need, protocolUUID, text, unsafe } from "./guards.ts";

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
  "soulmd",
  "rulesjson",
  "autonomytier",
  "capabilityjson",
  "l3gate",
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
  const compact = clean.normalize("NFKD").replace(/[^\p{L}\p{N}]/gu, "");
  need(
    !locked.some((word) => compact.includes(word)) && !instructions.some((re) => re.test(clean)),
    unsafe,
  );
  return raw;
}

// Copy own enumerable data properties once into a null-proto record to block prototypes/accessors/TOCTOU.
function strictObject(input: unknown, keys: ReadonlySet<string>): Record<string, unknown> {
  need(typeof input === "object" && input !== null && !Array.isArray(input), invalid);
  const proto = Object.getPrototypeOf(input);
  need(proto === Object.prototype || proto === null, invalid);
  const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const k of Reflect.ownKeys(input)) {
    need(typeof k === "string" && keys.has(k), invalid);
    const d = Object.getOwnPropertyDescriptor(input, k);
    need(d !== undefined && "value" in d && d.enumerable, invalid);
    out[k] = d.value;
  }
  return out;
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
  const hasDraft = Object.hasOwn(o, "draft");
  const hasJob = Object.hasOwn(o, "jobId");
  const hasRoutine = Object.hasOwn(o, "routineId");
  need(hasDraft !== hasJob && hasRoutine === (target === "prompt_template"), invalid);
  const out: TrialInput = {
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
  else out.draft = harnessText(o.draft, 4096);
  if (hasRoutine) out.routineId = uuid(o.routineId);
  return out;
}

export function decodeEvo(input: unknown): { botId: string; generation: number; enabled: boolean } {
  const o = strictObject(input, EVO_KEYS);
  return { ...owner(o), enabled: bool(o.enabled) };
}
