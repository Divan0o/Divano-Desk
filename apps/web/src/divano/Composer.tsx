/* oxlint-disable t3code/no-untranslated-copy -- Personal Chinese chat composer. */
import { useState, type KeyboardEvent } from "react";
import { ArrowUp, Check, Columns2, Crown, Save, UserRoundPlus, UsersRound } from "lucide-react";
import { Mark, iconFor } from "./products";
import {
  isChair,
  planInput,
  maxBody,
  members,
  names,
  type Chair,
} from "@t3tools/client-runtime/divano/team";
import type { Assistant } from "@t3tools/client-runtime/divano/profiles";
import {
  emptyDraft,
  hasWriting,
  people,
  selection,
  splitText,
  taskOf,
  withTask,
  type Mode,
  type Writing,
} from "@t3tools/client-runtime/divano/compose";
import { HintButton } from "./HintButton";
import styles from "./team.module.css";

const modes = ["codex", "antigravity", "both", "split"] as const;
const captions = { ...names, both: "两位", split: "分开写" };
const draftId = (key: string) => "divano:draft:v2:" + key;
function readDraft(key: string, initial: Writing) {
  try {
    const stored: Writing = JSON.parse(sessionStorage.getItem(draftId(key)) ?? "null");
    if (
      stored &&
      (stored.choice === undefined || isChair(stored.choice)) &&
      (stored.team === undefined || stored.team === true) &&
      (stored.mode === "api" ? !!stored.selected?.length : modes.includes(stored.mode)) &&
      (!stored.selected ||
        (Array.isArray(stored.selected) &&
          stored.selected.every((id) => typeof id === "string"))) &&
      [
        stored.text,
        stored.codex,
        stored.antigravity,
        stored.common,
        ...Object.values(stored.assignments ?? {}),
      ].every((s) => typeof s === "string" && s.length <= maxBody)
    )
      return stored;
  } catch {
    /* A local draft is never sent on restore. */
  }
  return initial;
}

export function useWriting(key: string, initial: Writing = emptyDraft()) {
  const [writing, setWriting] = useState(() => readDraft(key, initial));
  function change(next: Writing) {
    setWriting(next);
    try {
      if (!hasWriting(next)) sessionStorage.removeItem(draftId(key));
      else sessionStorage.setItem(draftId(key), JSON.stringify(next));
    } catch {
      /* Preserve this window's input if storage is full. */
    }
  }
  return { writing, change };
}

export function Composer({
  value,
  change,
  preview,
  disabled,
  saveTeam,
  problem,
  clearProblem,
  agents = [],
  manage,
  chair,
  outline,
  digest,
}: {
  value: Writing;
  change: (value: Writing) => void;
  preview: () => void;
  disabled: boolean;
  saveTeam: (value: Writing) => void;
  problem: string;
  clearProblem: () => void;
  agents?: readonly Assistant[] | undefined;
  manage: () => void;
  chair?: Chair | undefined;
  outline: () => void;
  digest?: (() => void) | undefined;
}) {
  const roster = people(agents);
  const ids = selection(value);
  const split = value.mode === "split";
  const custom =
    agents.length > 0 ||
    ids.length === 0 ||
    ids.some((id) => id !== "codex" && id !== "antigravity") ||
    (split || value.mode === "both" ? ids.length !== 2 : ids.length !== 1 || value.mode !== ids[0]);
  const canSplit = !split && !agents.length && planInput(value.text) === "split";
  const picked = roster.filter((a) => ids.includes(a.id));
  const canPreview =
    picked.length > 0 &&
    ids.length === picked.length &&
    (split ? picked.every((p) => taskOf(value, p.id).trim()) : !!value.text.trim());
  function edit(next: Partial<Writing>) {
    clearProblem();
    change({ ...value, ...next });
  }
  function choose(mode: Mode) {
    if (mode === "split" && canSplit && !value.antigravity && !value.codex) {
      edit(splitText(value));
      return;
    }
    edit({ mode, selected: mode === "both" || mode === "split" ? [...members] : [mode] });
  }
  function toggle(id: string) {
    const selected = ids.includes(id) ? ids.filter((key) => key !== id) : [...ids, id];
    edit({
      selected,
      mode: split
        ? "split"
        : selected.length === 1
          ? roster.find((p) => p.id === selected[0])!.member
          : "both",
    });
  }
  function keydown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      e.key !== "Enter" ||
      e.nativeEvent.isComposing ||
      e.nativeEvent.keyCode === 229 ||
      e.shiftKey ||
      e.altKey
    )
      return;
    if (split && !e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    if (!disabled && canPreview) preview();
  }
  let placeholder = "请选择助手…";
  if (picked.length === 1) placeholder = "给 " + picked[0]!.name + " 发消息…";
  else if (picked.length > 1) placeholder = "给 " + picked.length + " 位助手发消息…";
  return (
    <div className={styles.writing}>
      <div
        className={styles.composer}
        data-composer={value.mode}
        data-invalid={!!problem}
        data-multi={custom}
      >
        {split ? (
          <>
            <input
              className={styles.common}
              placeholder="共同目标（可选，所选助手都能看到）"
              aria-label="共同目标"
              value={value.common}
              maxLength={4000}
              disabled={disabled}
              onChange={(e) => edit({ common: e.target.value })}
            />
            <div className={styles.twins} data-one={picked.length === 1}>
              {picked.map(({ id, member, name, face }) => (
                <label key={id}>
                  <span>
                    <Mark kind={iconFor(member)} face={face} bare />
                    {name}
                  </span>
                  <textarea
                    rows={3}
                    value={taskOf(value, id)}
                    disabled={disabled}
                    maxLength={maxBody}
                    onChange={(e) => edit(withTask(value, id, e.target.value))}
                    aria-label={"给 " + name}
                    placeholder={"只发给 " + name + " 的任务"}
                    onKeyDown={keydown}
                  />
                </label>
              ))}
              {!picked.length && <p>请在下方勾选收件人。</p>}
            </div>
          </>
        ) : (
          <textarea
            rows={2}
            maxLength={maxBody}
            data-desk-input
            className={styles.messageInput}
            value={value.text}
            disabled={disabled}
            onChange={(e) => edit({ text: e.target.value })}
            onKeyDown={keydown}
            aria-label="消息"
            placeholder={placeholder}
          />
        )}
        {canSplit && (
          <button
            className={styles.textLink}
            onClick={() => {
              if (
                (!value.antigravity && !value.codex) ||
                window.confirm("用这两份任务替换分工草稿？")
              )
                edit(splitText(value));
            }}
          >
            分到两个输入框
          </button>
        )}
        {custom && (
          <div className={styles.multiSelect} role="group" aria-label="本轮收件人">
            {roster.map(({ id, name, member, model, face }) => (
              <HintButton
                key={id}
                data-worker={id}
                hint={model ? names[member] + " · " + model : name}
                aria-pressed={ids.includes(id)}
                disabled={disabled}
                onClick={() => toggle(id)}
              >
                <Mark kind={iconFor(member)} face={face} bare />
                <span>{name}</span>
                {ids.includes(id) && <Check size={15} />}
              </HintButton>
            ))}
          </div>
        )}
        <div className={styles.controls}>
          <div role="group" aria-label="选择助手" className={styles.chooser}>
            {custom ? (
              <>
                <button
                  disabled={disabled}
                  onClick={() =>
                    edit({
                      mode: split ? "split" : "both",
                      selected: picked.length === roster.length ? [] : roster.map((p) => p.id),
                    })
                  }
                >
                  {picked.length === roster.length ? "全不选" : "全选"}
                </button>
                <button
                  data-mode="both"
                  aria-pressed={!split}
                  disabled={disabled}
                  onClick={() =>
                    edit({ mode: picked.length === 1 ? picked[0]!.member : "both", selected: ids })
                  }
                >
                  同一条
                </button>
                <button
                  data-mode="split"
                  aria-pressed={split}
                  disabled={disabled}
                  onClick={() => edit({ mode: "split", selected: ids })}
                >
                  <Columns2 size={17} />
                  分开写
                </button>
              </>
            ) : (
              modes.map((mode) => (
                <button
                  key={mode}
                  data-mode={mode}
                  aria-pressed={value.mode === mode}
                  disabled={disabled}
                  onClick={() => choose(mode)}
                >
                  {mode === "both" ? (
                    <UsersRound size={17} />
                  ) : mode === "split" ? (
                    <Columns2 size={17} />
                  ) : (
                    <Mark kind={iconFor(mode)} bare />
                  )}
                  {captions[mode]}
                </button>
              ))
            )}
            <HintButton
              hint="添加或管理助手"
              aria-label="添加助手"
              disabled={disabled}
              onClick={manage}
            >
              <UserRoundPlus size={19} />
            </HintButton>
          </div>
          <HintButton
            className={styles.nextButton}
            disabled={disabled || !canPreview}
            data-preview
            aria-label="预览发送"
            hint={split ? "预览发送  ⌘↵" : "预览发送  ↵"}
            onClick={preview}
          >
            <ArrowUp size={23} strokeWidth={2.3} />
          </HintButton>
        </div>
      </div>
      {problem && (
        <p role="alert" className={styles.error}>
          {problem}
        </p>
      )}
      {(split || chair) && (
        <div className={styles.underInput}>
          {chair && (
            <>
              <HintButton
                onClick={outline}
                disabled={disabled || !(split ? value.common : value.text).trim()}
                hint={"只把目标发给 " + names[chair.member]}
              >
                <Crown size={16} />
                拆分任务
              </HintButton>
              {digest && (
                <button onClick={digest} disabled={disabled}>
                  主持汇总
                </button>
              )}
              <span aria-description={chair.model}>{chair.model}</span>
            </>
          )}
          {split && (
            <button disabled={disabled || !canPreview} onClick={() => saveTeam(value)}>
              <Save size={16} />
              保存分工
            </button>
          )}
        </div>
      )}
    </div>
  );
}
