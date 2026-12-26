import { NodeCrypto, NodeFS, NodePath } from "./platform.ts";
import { need, sensitive, validateLabelText } from "../../../../divano/macos/native/botShared.mjs";
export {
  need,
  localError,
  safeIssue,
  assertSafeStoreFile,
  connectionStamp,
  accountStamp,
} from "../../../../divano/macos/native/botShared.mjs";

export {
  protocolUUID,
  recordId,
} from "../../../../packages/client-runtime/src/divano/migration.ts";

export const hash = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");
export const invalid = "任务内容或授权已变化，请重新核对。";
export const unsafe = "任务包含无效字符或敏感内容，已停止处理。";
export const stale = "审批已处理、过期或撤销，请刷新收件箱。";
export const unavailable = "无法核实原账号、连接或模型，任务已暂停。";
export const badFolder = "隔离目录或文件不安全，操作已停止。";
export const badCheckpoint = "无法核实原会话、工作区或执行记录，任务已暂停。";

export function text(value: unknown, max = 4096, multiline = false): string {
  need(
    typeof value === "string" &&
      value.length <= max &&
      value.trim().length > 0 &&
      value.isWellFormed(),
    unsafe,
  );
  need(
    !sensitive(value) && !/(?:[a-z]+:\/\/|(?:^|\s)\/(?:[\w.-]+\/)+|\btoken\s*[:=])/iu.test(value),
    unsafe,
  );
  for (const line of multiline ? value.split("\n") : [value]) {
    need(!line || !validateLabelText(line, { max, name: "任务内容" }), unsafe);
  }
  return value;
}
export function directory(parent: string, ...parts: string[]) {
  need(
    NodePath.isAbsolute(parent) &&
      NodeFS.realpathSync.native(parent) === parent &&
      NodeFS.lstatSync(parent).isDirectory(),
    badFolder,
  );
  let path = parent;
  for (const part of parts) {
    need(/^[A-Za-z0-9_-]+$/u.test(part), badFolder);
    path = NodePath.join(path, part);
    if (!NodeFS.lstatSync(path, { throwIfNoEntry: false })) NodeFS.mkdirSync(path, { mode: 0o700 });
    const st = NodeFS.lstatSync(path);
    need(
      st.isDirectory() &&
        st.uid === process.getuid?.() &&
        NodeFS.realpathSync.native(path) === path,
      badFolder,
    );
    if ((st.mode & 0o7777) !== 0o700) NodeFS.chmodSync(path, 0o700);
  }
  return path;
}
