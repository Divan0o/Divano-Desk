// Both processes use the native rules. Neither shares an open SQLite connection.
export { assertSafeStoreFile, localError, need, safeIssue } from "./store.mjs";
export { sensitive } from "./archive.mjs";
export { validateLabelText } from "./contacts.mjs";
export { connectionStamp, accountStamp } from "./catalog.mjs";

// Keep existing RPC numbers stable. Only this allowlist may turn an issue
// into a user-visible message, on either side of the desktop bridge.
export const botIssues = Object.freeze([
  "任务内容或授权已变化，请重新核对。",
  "审批已处理、过期或撤销，请刷新收件箱。",
  "无法核实原账号、连接或模型，任务已暂停。",
  "任务包含无效字符或敏感内容，已停止处理。",
  "无法核实原会话、工作区或执行记录，任务已暂停。",
  "例程提示词或关联技能不符合追加条件，未写入。请核对内容和长度。",
  "经验库超过 16 KB，已停用经验复用和写入，仅保留对照报告。",
  "追加后将超过 16 KB，未生成写入提案。",
]);
