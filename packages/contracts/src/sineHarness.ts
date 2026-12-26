// Pure wire constants. The sandboxed daemon, RPC schemas and signed desktop
// bridge must agree without loading a provider, SQLite or the RPC runtime.
export const probeRoles = Object.freeze(["reference", "general", "domain"] as const);
export const trialVariants = Object.freeze([...probeRoles, "combined"] as const);
export const modelPhases = Object.freeze(["propose", ...probeRoles, "compose", "reflect"] as const);
export const turnStates = Object.freeze([
  "confirmed_success",
  "confirmed_failed",
  "outcome_unknown",
  "not_sent",
  "cancelled",
] as const);
export const trialRounds = Object.freeze([1, 2] as const);
export const trialWrites = Object.freeze({
  "EXPERIENCE.md": "experience.append",
  "MEMORY.md": "memory.append",
  "skills/*.md": "skill.draft",
  prompt_template: "routine.prompt",
} as const);
export const trialTargets = Object.freeze(Object.keys(trialWrites) as (keyof typeof trialWrites)[]);
export const trialLimits = Object.freeze({
  input: 4096,
  checks: 16,
  check: 128,
  strategy: 480,
  lesson: 400,
  output: 8192,
  summary: 1200,
  rationale: 2400,
  consent: 32768,
  workersPerRound: probeRoles.length + 1,
  // Reflect is optional and runs only after the final round.
  callsPerRound: modelPhases.length - 1,
});
export function isProbe(phase: string): phase is (typeof probeRoles)[number] {
  return probeRoles.some((role) => role === phase);
}
