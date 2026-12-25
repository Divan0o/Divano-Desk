/* oxlint-disable t3code/no-untranslated-copy -- Local Chinese Mac workspace. */
import { businessError } from "./businessIssue.ts";
import type { ProviderOptionDescriptor, SelectProviderOptionDescriptor } from "@t3tools/contracts";

export type Thinking = { effort?: string | undefined };

export const validEffort = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,79}$/u.test(value);

export function copyThinking(value: Thinking) {
  if (value.effort === undefined) return {};
  if (!validEffort(value.effort)) throw businessError("INVALID_EFFORT");
  return { effort: value.effort };
}

type CatalogModel = {
  readonly capabilities?:
    | { readonly optionDescriptors?: readonly ProviderOptionDescriptor[] | undefined }
    | null
    | undefined;
};

const levels: Record<string, string> = {
  none: "关闭",
  minimal: "极低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "超高",
  max: "最高",
  ultra: "极致",
  persistent: "持续",
  auto: "自动",
  enabled: "开启",
  disabled: "关闭",
};
export function levelName(id: string, fallback?: string) {
  const label = levels[id.toLowerCase()];
  return typeof label === "string" ? label : fallback || id;
}

// Derive the wire option id only from the current provider, never from an imported team.
export function effortControl(model: CatalogModel | undefined, effort?: string) {
  const descriptor = model?.capabilities?.optionDescriptors?.find(
    (option): option is SelectProviderOptionDescriptor =>
      option.type === "select" &&
      option.role !== "mode" &&
      (option.role === "reasoning" ||
        ["reasoningEffort", "thinking_level", "thought_level"].includes(option.id)),
  );
  const choices = descriptor?.options.filter((option) => validEffort(option.id)) ?? [];
  const current =
    choices.find((option) => option.isDefault) ??
    choices.find((option) => option.id === descriptor?.currentValue);
  const wire = (choice: (typeof choices)[number] | undefined) =>
    choice && descriptor ? [{ id: descriptor.id, value: choice.id }] : undefined;
  const selected = choices.find((option) => option.id === effort);
  return {
    choices,
    available: effort === undefined || !!selected,
    label: selected ? levelName(selected.id, selected.label) : effort ? "档位不可用" : "默认",
    defaultLabel: current ? "默认 · " + levelName(current.id, current.label) : "模型默认",
    options: wire(selected),
    defaultOptions: wire(current),
  };
}
