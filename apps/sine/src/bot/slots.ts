import * as Cron from "effect/Cron";
import { need } from "./guards.ts";

const MAX_EXPR_LEN = 256;
const MAX_ZONE_LEN = 64;
const MAX_DATE_MS = 8_640_000_000_000_000;
const MINUTE_MS = 60_000;
const NUM_RE = /^\d+$/;
const ZONE_RE = /^[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+$/;
const FIELDS: readonly (readonly [number, number])[] = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 6],
];

function checkNum(token: string, min: number, max: number): number {
  need(NUM_RE.test(token), "Cron 字段必须为纯数字");
  const n = Number(token);
  need(Number.isSafeInteger(n) && n >= min && n <= max, "Cron 字段数值超出范围");
  return n;
}

function checkField(field: string, min: number, max: number): void {
  need(field.length > 0, "Cron 字段不能为空");
  for (const item of field.split(",")) {
    const parts = item.split("/");
    need(parts.length <= 2, "Cron 步长格式无效");
    const [base, step] = parts;
    if (step !== undefined) checkNum(step, 1, max);
    if (base === "*") continue;
    const bounds = base!.split("-");
    need(bounds.length <= 2, "Cron 范围格式无效");
    const start = checkNum(bounds[0]!, min, max);
    if (bounds.length === 2) need(start <= checkNum(bounds[1]!, min, max), "Cron 范围起止顺序无效");
  }
}

export function schedule(expr: string, zone: string): Cron.Cron {
  need(
    typeof expr === "string" && expr.length > 0 && expr.length <= MAX_EXPR_LEN,
    "Cron 表达式长度无效",
  );
  let validZone = false;
  if (
    typeof zone === "string" &&
    zone.length <= MAX_ZONE_LEN &&
    (zone === "UTC" || ZONE_RE.test(zone))
  ) {
    try {
      validZone =
        new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone === zone;
    } catch {
      validZone = false;
    }
  }
  need(validZone, "时区必须是有效的规范 IANA 时区");
  const fields = expr.split(" ");
  need(fields.length === 5, "Cron 表达式必须为五段且不含秒");
  fields.forEach((f, i) => checkField(f, FIELDS[i]![0], FIELDS[i]![1]));
  let cron: Cron.Cron | undefined;
  try {
    cron = Cron.parseUnsafe(expr, zone);
  } catch {
    need(false, "调度时间无效。");
  }
  need(cron !== undefined, "Cron 表达式解析失败");
  return cron;
}

export function nextSlot(cron: Cron.Cron, now: number) {
  let next = NaN;
  try {
    next = Cron.next(cron, now).getTime();
  } catch {
    need(false, "调度时间无效。");
  }
  need(Number.isSafeInteger(next) && next > now, "无法计算触发时间");
  return next;
}
export function slots(
  cron: Cron.Cron,
  due: number,
  now: number,
  policy: "skip" | "coalesce" | "run_once",
): { next: number; fire: number | null } {
  need(cron !== null && typeof cron === "object", "Cron 对象无效");
  need(
    Number.isSafeInteger(due) &&
      Math.abs(due) < MAX_DATE_MS &&
      Number.isSafeInteger(now) &&
      Math.abs(now) < MAX_DATE_MS,
    "时间戳必须是有效的安全整数",
  );
  need(policy === "skip" || policy === "coalesce" || policy === "run_once", "调度策略无效");
  if (now < due) return { next: due, fire: null };
  const next = nextSlot(cron, now);
  let latest = NaN;
  try {
    latest = Cron.prev(cron, now + 1).getTime();
  } catch {
    need(false, "调度时间无效。");
  }
  need(Number.isSafeInteger(latest) && latest <= now, "无法计算触发时间");
  if (latest < due) return { next, fire: null };
  if (policy === "run_once") return { next, fire: due };
  if (policy === "coalesce") return { next, fire: latest };
  return { next, fire: now - latest < MINUTE_MS ? latest : null };
}
