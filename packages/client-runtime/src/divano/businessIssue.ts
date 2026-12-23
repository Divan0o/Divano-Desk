const memoryMessages = {
  INVALID_MEMORY_OWNER: "请先选择本机助手。",
  MEMORY_MODEL_REQUIRED: "请先选择模型。",
  MEMORY_CONNECTION_CHANGED: "API 连接已变化，请重新核对。",
  TOO_MANY_MEMORIES: "每位助手最多保存 32 条记忆。",
  INCOMPLETE_MEMORY: "这份记忆不完整。",
  INVALID_MEMORY_TEXT: "每条记忆请填写 1 至 2,000 字。",
  MEMORY_UNREADABLE: "无法读取本机记忆，未带入任何内容。",
  STALE_MEMORY: "记忆已更新，请重新查看。",
  MEMORY_WRITE_FAILED: "无法保存记忆，请检查本机空间。",
  STALE_MEMORY_PLAN: "模型或记忆已变化，请重新预览。",
  INVALID_MEMORY_SELECTION: "请重新选择带入的记忆。",
  STALE_MEMORY_RECIPIENT: "接收助手或模型已变化，请重新预览。",
  MEMORY_MESSAGE_TOO_LONG: "每条消息含记忆最多 24,000 字，请减少选择。",
} as const;

// Only the existing memory notices may also arrive as untagged legacy errors.
export const legacyMemoryNotices = Object.freeze(Object.values(memoryMessages));

const messages = {
  ...memoryMessages,
  INVALID_EFFORT: "请重新选择思考强度。",
  INVALID_ASSISTANT_NAME: "助手名称需为 1 至 30 字，不能含点名符号或换行。",
  ASSISTANT_DUTY_TOO_LONG: "助手职责最多 4,000 字。",
  ASSISTANT_APPEARANCE_FIXED: "助手创建后，颜色和波形已固定。",
  PRIMARY_IDENTITY_FIXED: "不能替换小弦的身份。",
  INVALID_ASSISTANT_LIST: "助手列表不完整。",
  INVALID_ASSISTANT: "请核对助手的编号、产品和模型。",
  DUPLICATE_ASSISTANT_NAME: "助手名称重复，请换一个名称。",
  SPLIT_FIELDS_REQUIRED: "请把两份任务分别填入对应的输入框。",
  UNKNOWN_RECIPIENT: "没有识别出这位助手，请核对点名。",
  PLAN_SPLIT_REQUIRED: "检测到两份任务，请先分到两个输入框。",
  PLAN_AMBIGUOUS: "请把不同的任务分开写。",
  MENTION_MISMATCH: "点名与所选助手不一致，请核对收件人。",
  INVALID_MODE: "请重新选择助手。",
  INVALID_RECIPIENTS: "请从本对话的成员中重新选择收件人。",
  INVALID_MODEL: "请先选择可用的模型。",
  EMPTY_MESSAGE: "请先填写消息。",
  EMPTY_TASK: "请为每位已选助手填写任务后再发送。",
  MESSAGE_TOO_LONG: "每条消息含职责在内最多 24,000 字，请精简后再发送。",
  CHAIR_REQUIRED: "请先选择主持助手和模型。",
  CHAIR_MATERIAL_TOO_LONG: "请检查材料，含主持要求在内最多 24,000 字。",
  OUTLINE_GOAL_REQUIRED: "请先写下需要拆分的目标。",
  CHAIR_READONLY_ROOM: "历史或归档对话不能发起主持请求。",
  NO_REPLIES_TO_DIGEST: "本轮还没有可汇总的完整回复。",
  INVALID_PLAYBOOK:
    "请填写团队名称和验收标准，至少设置一位助手的职责或加入一位常用助手。流程用 1 至 12 行，每行最多 160 字。",
  INVALID_WORKER: "请选择 Antigravity 或 Codex。",
  PLAYBOOK_TOO_LARGE: "团队文件超过 128 KB，请缩短分工说明后再导出。",
  INVALID_PLAYBOOK_FILE: "无法读取团队，请使用本工作台导出的 .divanoteam 文件。",
  INVALID_ROOM_EXPORT: "这份群聊记录不完整，请在原窗口重新导出。",
  UNCONFIRMED_DELIVERY_EXPORT: "还有消息未确认送达，请先在原群聊核实，避免重复派单。",
  ROOM_EXPORT_TOO_LARGE: "这个群聊超过 4 MB，请留在原窗口查看。",
  FOREIGN_ENVIRONMENT_IMPORT: "此群聊来自另一个工作台，请连接原来的本机服务。",
  DUPLICATE_ROOM_IMPORT: "这个群聊已在本机，未覆盖任何内容。请从最近的群聊打开。",
  THREAD_CONFLICT_IMPORT: "开发会话已绑定到其他群聊，未导入。",
} as const;

// Other clients still use Error.message, which can include the assistant name.
// Only a known error's original code may cross the native notification boundary.
type Issue = keyof typeof messages;
const codes = new WeakMap<Error, Issue>();

export function businessError(code: Issue, detail?: string): Error {
  const err = new Error(detail ?? messages[code]);
  codes.set(err, code);
  return err;
}

export function isBusinessError(error: unknown, code: Issue) {
  return error instanceof Error && codes.get(error) === code;
}

export function businessNotice(error: Error) {
  const code = codes.get(error);
  return code === undefined ? undefined : messages[code];
}
