// Only an explicit request on this turn advertises a catalog. Never infer it from
// history, assistant duties, attached files or quoted handoff material.
const request =
  /交互卡片|方案选择卡|参数表单|动态表单|可勾选(?:的)?(?:任务|清单)|任务清单卡|interactive card/iu;

export function requestsCard(input, id) {
  if (!["direct", "both", "split"].includes(input.mode)) return false;
  if (request.test(input.text)) return true;
  return input.mode === "split" && request.test(input.assignments?.[id] ?? "");
}

export const cardBrief = [
  "请按本轮需求给出一张 Sine 交互卡片。先用短句概括选项或参数以便纯文本阅读，末尾只附一个如下格式的 a2ui 代码块（A2UI 1.0）。",
  "```a2ui",
  '{"version":"1.0","createSurface":{"surfaceId":"reply","catalogId":"sine.cards.v1","components":[{"id":"root","component":"Choice","title":"选择方案","items":["方案一","方案二"]}]}}',
  "```",
  '仅替换根组件的标题、类型、内容。Choice 单选 2 到 6 项，Tasks 多选 1 到 12 项，都用 items 字符串数组。Form 用 fields 代替 items，例如 [{"label":"名称","type":"text"},{"label":"数量","type":"number","required":false},{"label":"颜色","type":"select","options":["红","绿"]}]。',
  "表单 1 到 8 项，默认必填，select 提供 2 到 8 项。标题最多 80 字，选项单行最多 120 字，字段名最多 48 字，互不重复。不要增加属性、操作、链接、脚本、凭据或隐私字段。只提供建议，不执行。",
].join("\n");
