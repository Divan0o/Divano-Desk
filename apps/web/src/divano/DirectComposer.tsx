/* oxlint-disable t3code/no-untranslated-copy -- Sine desktop Chinese chat. */
import { ArrowUp, Brain, ChevronDown, UsersRound, UserRoundPlus } from "lucide-react";
import { displayModel, useDefaults } from "./connections";
import { useCatalog } from "./Roster";
import {
  type Chair,
  names,
  maxBody,
  planInput,
  type Member,
} from "@t3tools/client-runtime/divano/team";
import { type Writing, splitText } from "@t3tools/client-runtime/divano/compose";
import { type Assistant } from "@t3tools/client-runtime/divano/profiles";
import { copyThinking, effortControl, levelName } from "@t3tools/client-runtime/divano/effort";
import { HintButton } from "./HintButton";
import styles from "./team.module.css";
import a from "./avatar.module.css";

const providers: readonly Member[] = ["codex", "antigravity", "api"];
const keyOf = (member: Member, model: string) => member + ":" + model;

export function DirectComposer({
  person,
  choice,
  value,
  change,
  preview,
  disabled,
  problem,
  clearProblem,
  group,
  manage,
}: {
  person: Assistant;
  choice: Chair;
  value: Writing;
  change: (next: Writing) => void;
  preview: () => void;
  disabled: boolean;
  problem: string;
  clearProblem: () => void;
  group?: (next: Writing) => void;
  manage?: () => void;
}) {
  const catalog = useCatalog();
  const preferences = useDefaults();
  const model = catalog(choice.member).entries.find((m) => m.slug === choice.model);
  const effort = effortControl(model, choice.effort);
  const label = model?.name || displayModel(choice.model) || "选择模型";
  function edit(next: Partial<Writing>) {
    clearProblem();
    change({ ...value, ...(choice.model ? { choice } : {}), ...next });
  }
  function choose(key: string) {
    for (const member of providers) {
      const item = catalog(member).entries.find((m) => keyOf(member, m.slug) === key);
      if (!item) continue;
      const preset = member === "api" ? undefined : preferences[member];
      const pref =
        person.member === member && person.model === item.slug
          ? person
          : preset?.model === item.slug
            ? preset
            : undefined;
      edit({ choice: { member, model: item.slug, ...copyThinking(pref ?? {}) } });
      break;
    }
  }
  const ready = !!value.text.trim() && !disabled;
  return (
    <div className={styles.writing}>
      <div
        className={styles.composer}
        data-direct-composer={person.id}
        data-composer={choice.member}
        data-invalid={!!problem}
      >
        <textarea
          rows={2}
          maxLength={maxBody}
          data-desk-input
          className={styles.messageInput}
          value={value.text}
          disabled={disabled}
          onChange={(e) => edit({ text: e.target.value })}
          onKeyDown={(e) => {
            if (
              e.key !== "Enter" ||
              e.nativeEvent.isComposing ||
              e.nativeEvent.keyCode === 229 ||
              e.shiftKey ||
              e.altKey
            )
              return;
            e.preventDefault();
            if (ready) preview();
          }}
          aria-label="消息"
          placeholder={"给" + person.name + "发消息…"}
        />
        {group && planInput(value.text) === "split" && (
          <button className={styles.textLink} onClick={() => group(splitText(value))}>
            分到两个输入框
          </button>
        )}
        <div className={a.controls}>
          <label className={a.select} data-select-model={choice.member} data-missing={!model}>
            <span>
              {!model && choice.model ? "不可用 · " : ""}
              {choice.member !== "api" && model ? names[choice.member] + " · " : ""}
              {label}
            </span>
            <ChevronDown size={16} />
            <select
              aria-label="切换模型"
              value={keyOf(choice.member, choice.model)}
              disabled={disabled}
              onChange={(e) => choose(e.target.value)}
            >
              {!model && (
                <option disabled value={keyOf(choice.member, choice.model)}>
                  {label}
                  {choice.model ? " · 不可用" : ""}
                </option>
              )}
              {providers.map((id) => {
                const { entries } = catalog(id);
                if (!entries.length) return null;
                return (
                  <optgroup key={id} label={names[id]}>
                    {entries.map((m) => (
                      <option key={m.slug} value={keyOf(id, m.slug)}>
                        {m.name || displayModel(m.slug)}
                      </option>
                    ))}
                  </optgroup>
                );
              })}
            </select>
          </label>
          {(effort.choices.length > 0 || !effort.available) && (
            <label className={a.select} data-missing={!effort.available}>
              <Brain size={17} />
              <span>{effort.label}</span>
              <ChevronDown size={15} />
              <select
                aria-label="思考强度"
                disabled={disabled}
                value={choice.effort ?? ""}
                onChange={(e) =>
                  edit({
                    choice: {
                      member: choice.member,
                      model: choice.model,
                      ...(e.target.value ? { effort: e.target.value } : {}),
                    },
                  })
                }
              >
                <option value="">{effort.defaultLabel}</option>
                {!effort.available && (
                  <option value={choice.effort} disabled>
                    档位不可用
                  </option>
                )}
                {effort.choices.map((x) => (
                  <option key={x.id} value={x.id}>
                    {levelName(x.id, x.label)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {group && (
            <HintButton
              className={a.people}
              data-mode="both"
              aria-label="多人协作"
              hint="多人协作，分别写任务"
              disabled={disabled}
              onClick={() => group({ ...value, mode: "both", selected: ["antigravity", "codex"] })}
            >
              <UsersRound size={18} />
              <span>多人</span>
            </HintButton>
          )}
          {manage && (
            <HintButton
              className={a.people}
              aria-label="添加助手"
              hint="添加或管理助手"
              disabled={disabled}
              onClick={manage}
            >
              <UserRoundPlus size={18} />
            </HintButton>
          )}
          <HintButton
            data-preview
            className={styles.nextButton}
            aria-label="预览发送"
            hint="预览发送  ↵"
            onClick={preview}
            disabled={!ready}
          >
            <ArrowUp size={23} strokeWidth={2.3} />
          </HintButton>
        </div>
      </div>
      {problem && (
        <p className={styles.error} role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}
