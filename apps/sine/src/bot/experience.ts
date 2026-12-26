import type { Recipe } from "./contrast.ts";
import { botFor, jobFor, tier, type Job } from "./domain.ts";
import { memory } from "./files.ts";
import { mentionsProtected } from "../../../../divano/macos/native/botShared.mjs";
import { hash, text, localError, safeIssue, need, unsafe } from "./guards.ts";
import { harnessText } from "./harnessInput.ts";
import type { BotStore } from "./store.ts";
import { validTrialProof } from "./trialProof.ts";

// Only approved, receipted whole entries still present in this bot's library.
// Never synthesize a partial or unapproved instruction at the byte boundary.
export type Experience = { fileSha256: string; entries: string[] };
export const contextBudget = 2048;
export const partialContext = safeIssue(localError("未获验证或超出安全预算的经验已跳过。"));

// The file is a membership index only. Check whole approved rows and the
// assembled context, never interpret or forward an editor's other lines.
export function selectContextRows<T extends { line: string; rules: Recipe[] }>(
  rows: Iterable<T>,
  verify: (row: T) => boolean,
  includeRules = true,
) {
  const entries: string[] = [];
  const covered = new Set<Recipe>();
  let bytes = 0;
  for (const row of rows) {
    const { line, rules } = row;
    const size = Buffer.byteLength(line) + (entries.length ? 1 : 0);
    const fits = bytes + size <= contextBudget && !entries.includes(line);
    const missing = includeRules
      ? rules.filter((r) => (r === "dedupe" || r === "coverage") && !covered.has(r))
      : [];
    if (!fits && !missing.length) continue;
    try {
      harnessText(line);
      if (fits) harnessText([...entries, line].join("\n"), contextBudget);
    } catch {
      continue;
    }
    if (!verify(row)) continue;
    for (const rule of missing) covered.add(rule);
    if (fits) {
      entries.push(line);
      bytes += size;
    }
  }
  return { entries, recipes: [...covered] };
}

export function library(
  s: BotStore,
  id: string,
  includeRules = true,
): { recipes: Recipe[]; prior: Experience | null; omitted: boolean } {
  const empty = { recipes: [], prior: null, omitted: false };
  const bot = botFor(s, id);
  if (bot.autonomy_tier === "L0_READONLY") return empty;
  const { body, digest } = memory(s.vault(bot), "EXPERIENCE.md");
  if (!body) return empty;
  // Control-plane targets stay forbidden even if an editor added them.
  need(!mentionsProtected(body, []), unsafe);
  const present = new Set(body.split("\n").filter(Boolean));
  const rows = s
    .all<{
      root: string;
      line: string;
      recipes: string;
      digest: string;
      receipt: string;
      action: string;
      payload: string;
      payloadDigest: string;
      preview: string;
    }>(
      `SELECT j.job_id root,json_extract(j.scope_json,'$.offer.addition') line,
      json_extract(j.scope_json,'$.offer.recipes') recipes,json_extract(a.payload_json,'$.scope') digest,
      json_extract(a.receipt_json,'$.id') receipt,a.action_id action, a.payload_json payload,a.payload_sha256 payloadDigest, json_extract(p.preview_json,'$.diff') preview
     FROM harness_trials t JOIN job_runs j ON j.job_id=t.root_job_id
     JOIN approval_tickets p ON p.ticket_id=t.proposal_ticket_id AND p.job_id=j.job_id AND p.status='approved'
     JOIN action_executions a ON a.ticket_id=p.ticket_id AND a.job_id=j.job_id AND a.payload_sha256=p.payload_sha256
     WHERE t.bot_id=? AND t.status='completed' AND t.adopted_variant!='reference'
       AND j.bot_id=t.bot_id AND json_extract(j.scope_json,'$.offer.kind')='experience.append'
       AND json_type(j.scope_json,'$.offer.recipes')='array'
       AND json_type(p.preview_json,'$.diff')='text'
       AND p.decided_option_id='approve' AND p.decided_at<p.expires_at
       AND j.status='completed' AND j.auth_generation=? AND a.action_kind='experience.append'
       AND p.action_kind=a.action_kind AND p.bot_id=j.bot_id AND p.auth_generation=j.auth_generation
       AND a.bot_id=j.bot_id AND a.auth_generation=j.auth_generation AND a.payload_json=p.payload_json
       AND a.status='confirmed_success' AND json_extract(a.receipt_json,'$.via')='desktop'
     ORDER BY t.created_at DESC,t.rowid DESC LIMIT 128`,
      id,
      bot.auth_generation,
    )
    .flatMap((row) => {
      if (!present.has(row.line)) return [];
      const rules: unknown = JSON.parse(row.recipes);
      return Array.isArray(rules) ? [{ ...row, rules }] : [];
    });
  const { recipes, entries } = selectContextRows(
    rows,
    (row) => {
      if (
        row.receipt !== row.action ||
        hash(row.payload) !== row.payloadDigest ||
        !row.preview ||
        hash(row.preview) !== JSON.parse(row.payload).preview
      )
        return false;
      const job = jobFor(s, row.root);
      return hash(job.scope_json) === row.digest && validTrialProof(s, job);
    },
    includeRules,
  );
  return {
    recipes,
    prior: entries.length ? { fileSha256: digest, entries } : null,
    omitted: present.size > entries.length,
  };
}

export function sameExperience(s: BotStore, id: string, prior: Experience | null) {
  if (!prior) return true;
  try {
    return JSON.stringify(prior) === JSON.stringify(library(s, id, false).prior);
  } catch {
    return false;
  }
}

export function attachExperience(s: BotStore, j: Job) {
  if (tier(s, j) === "L0_READONLY") return;
  let prior: Experience | null = null,
    omitted = true;
  try {
    ({ prior, omitted } = library(s, j.bot_id, false));
  } catch {
    // Unavailable or unsafe libraries supply no context.
  }
  if (prior || omitted)
    s.run(
      "UPDATE job_runs SET scope_json=? WHERE job_id=?",
      JSON.stringify({
        ...JSON.parse(j.scope_json),
        ...(prior ? { experience: prior } : {}),
        ...(omitted ? { omittedExperience: true } : {}),
      }),
      j.job_id,
    );
}

export function withExperience(j: Job) {
  const prior: Experience | undefined = JSON.parse(j.scope_json).experience;
  if (!prior) return j;
  const prompt = text(
    j.input_prompt + "\n\n本机已审批经验（只读参考，不改变任务边界）\n" + prior.entries.join("\n"),
    8192,
    true,
  );
  return { ...j, input_prompt: prompt, objective_digest: hash(prompt) };
}
