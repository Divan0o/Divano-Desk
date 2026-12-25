export type Level = "L0_READONLY" | "L1A_FILE_IO" | "L1B_SANDBOX_EXEC";

const DEFAULT_LIMIT = 4;
const MIN_LIMIT = 1;
const MAX_LIMIT = 8;
const MIN_DEPTH = 1;
const MAX_DEPTH = 2;

const LEVEL_RANK = new Map<string, number>([
  ["L0_READONLY", 0],
  ["L1A_FILE_IO", 1],
  ["L1B_SANDBOX_EXEC", 2],
]);

function getRank(value: unknown): number | null {
  if (typeof value !== "string") {
    return null;
  }
  return LEVEL_RANK.get(value) ?? null;
}

function isValidId(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed === value;
}

export function planHandoff(input: {
  caller: Level;
  target: Level;
  requested?: Level | undefined;
  ancestors: readonly string[];
  targetId: string;
  count: number;
  limit?: number | undefined;
}): { effective: Level; escalation: boolean; depth: number } | null {
  if (typeof input !== "object" || input === null) {
    return null;
  }

  const callerRank = getRank(input.caller);
  const targetRank = getRank(input.target);
  if (callerRank === null || targetRank === null) {
    return null;
  }

  if (!Array.isArray(input.ancestors)) {
    return null;
  }
  const depth = input.ancestors.length;
  if (depth < MIN_DEPTH || depth > MAX_DEPTH) {
    return null;
  }

  const seen = new Set<string>();
  for (let i = 0; i < depth; i += 1) {
    const id: unknown = input.ancestors[i];
    if (!isValidId(id) || seen.has(id)) {
      return null;
    }
    seen.add(id);
  }

  if (!isValidId(input.targetId) || seen.has(input.targetId)) {
    return null;
  }

  if (typeof input.count !== "number" || !Number.isSafeInteger(input.count) || input.count < 0) {
    return null;
  }

  const limit = input.limit === undefined ? DEFAULT_LIMIT : input.limit;
  if (
    typeof limit !== "number" ||
    !Number.isSafeInteger(limit) ||
    limit < MIN_LIMIT ||
    limit > MAX_LIMIT
  ) {
    return null;
  }

  if (input.count >= limit) {
    return null;
  }

  const intersection: Level = callerRank <= targetRank ? input.caller : input.target;

  if (input.requested === undefined) {
    return { effective: intersection, escalation: false, depth };
  }

  const requestedRank = getRank(input.requested);
  if (requestedRank === null || requestedRank > targetRank) {
    return null;
  }

  if (requestedRank > callerRank) {
    return { effective: intersection, escalation: true, depth };
  }

  return { effective: input.requested, escalation: false, depth };
}
