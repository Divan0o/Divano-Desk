/* oxlint-disable t3code/no-untranslated-copy -- Local Chinese agent and model controls. */
import { useState } from "react";
import {
  Check,
  ChevronDown,
  Crown,
  Pencil,
  Plus,
  Trash2,
  UserRound,
  UserRoundPlus,
} from "lucide-react";
import { Dialog, DialogPopup, DialogTitle } from "../components/ui/dialog";
import { useAssistants, writeAssistants, createAssistant } from "./assistantStore";
import { type Assistant, copyAssistants, validModelId } from "./profiles";
import { iconFor, Mark } from "./products";
import { useDesk } from "./session";
import { members, names, type Member, type Chair } from "./team";
import { HintButton } from "./HintButton";
import styles from "./team.module.css";

function useCatalog() {
  const { providers } = useDesk();
  return (member: Member) => {
    const provider = providers.find((p) => p.instanceId === member);
    const entries = provider?.models.filter((m) => !m.isCustom && validModelId(m.slug)) ?? [];
    const first = entries.find((m) => m.isDefault) ?? entries[0];
    return { entries, first: first?.slug ?? "" };
  };
}

function ModelForm({ value, change }: { value: Chair; change: (choice: Chair) => void }) {
  const catalog = useCatalog();
  const { entries } = catalog(value.member);
  const known = entries.some((item) => item.slug === value.model);
  return (
    <>
      <div className={styles.providerPick} role="group" aria-label="选择账号">
        {members.map((id) => (
          <button
            key={id}
            aria-pressed={value.member === id}
            onClick={() => {
              if (value.member !== id) change({ member: id, model: catalog(id).first });
            }}
          >
            <Mark kind={iconFor(id)} bare />
            {names[id]}
          </button>
        ))}
      </div>
      <label className={styles.field}>
        模型
        <select
          aria-label="模型"
          value={value.model}
          onChange={(e) => change({ member: value.member, model: e.target.value })}
        >
          {!known && (
            <option value={value.model} disabled>
              {value.model ? "已不可用 · " + value.model : "请选择可用模型"}
            </option>
          )}
          {entries.map((model) => (
            <option key={model.slug} value={model.slug}>
              {model.name}
            </option>
          ))}
        </select>
      </label>
      {entries.length === 0 && (
        <p className={styles.warning}>没有读到模型，请在连接设置中检查 {names[value.member]}。</p>
      )}
    </>
  );
}

export function ChairPicker({
  choice,
  save,
  disabled = false,
}: {
  choice: Chair | undefined;
  save: (choice: Chair | undefined) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Chair | undefined>(choice);
  const catalog = useCatalog();
  const selected = draft ?? { member: "codex", model: catalog("codex").first };
  return (
    <>
      <HintButton
        disabled={disabled}
        className={styles.plain}
        hint={choice ? "主持模型 · " + choice.model : "可选主持"}
        data-chair-picker
        onClick={() => {
          setDraft(choice);
          setOpen(true);
        }}
      >
        {choice ? <Mark kind={iconFor(choice.member)} bare /> : <Crown size={18} />}
        <span>主持 · {choice ? names[choice.member] : "我"}</span>
        <ChevronDown size={15} />
      </HintButton>
      {open && (
        <Dialog
          open
          onOpenChange={(next) => {
            if (!next) setOpen(false);
          }}
        >
          <DialogPopup className="max-w-lg">
            <div className={styles.panel}>
              <div className={styles.formPanel} data-team-panel="chair">
                <DialogTitle>选择主持</DialogTitle>
                <button
                  className={styles.manual}
                  aria-pressed={!draft}
                  onClick={() => setDraft(undefined)}
                >
                  <UserRound size={19} />
                  我直接分配{!draft && <Check size={17} />}
                </button>
                <button
                  className={styles.manual}
                  aria-pressed={!!draft}
                  onClick={() => setDraft(selected)}
                >
                  <Crown size={19} />
                  请助手拆分或汇总{!!draft && <Check size={17} />}
                </button>
                {draft && <ModelForm value={draft} change={setDraft} />}
                <p>主持只给建议。由你指定收件人，逐轮确认。</p>
                <div className={styles.modalFooter}>
                  <button className={styles.plain} onClick={() => setOpen(false)}>
                    取消
                  </button>
                  <button
                    className={styles.primary}
                    disabled={
                      !!draft && !catalog(draft.member).entries.some((m) => m.slug === draft.model)
                    }
                    onClick={() => {
                      save(draft);
                      setOpen(false);
                    }}
                  >
                    应用
                  </button>
                </div>
              </div>
            </div>
          </DialogPopup>
        </Dialog>
      )}
    </>
  );
}

export function AssistantLibrary({
  agents,
  join,
  close,
}: {
  agents: readonly Assistant[];
  join: (agent: Assistant) => void;
  close: () => void;
}) {
  const { items, snapshot, invalid } = useAssistants();
  const [edit, setEdit] = useState<{ agent: Assistant; before: string; initial: Assistant } | null>(
    null,
  );
  const [error, setError] = useState("");
  const [term, setTerm] = useState("");
  const catalog = useCatalog();
  const existing = edit && items.some((item) => item.id === edit.agent.id);
  function begin(agent?: Assistant) {
    const initial = agent ?? { ...createAssistant(), model: catalog("antigravity").first };
    setEdit({ agent: initial, initial, before: snapshot });
    setError("");
  }
  function cancel() {
    if (!edit) return close();
    if (edit.agent !== edit.initial && !window.confirm("放弃未保存的助手修改？")) return;
    setEdit(null);
    setError("");
  }
  function attach(agent: Assistant) {
    try {
      copyAssistants([...agents, agent]);
      join(agent);
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : "未能加入助手。");
    }
  }
  function save(add: boolean) {
    if (!edit) return;
    try {
      const { agent } = edit;
      const next = writeAssistants(edit.before, [agent, ...items.filter((a) => a.id !== agent.id)]);
      setEdit(null);
      setError("");
      setTerm("");
      if (add) attach(next[0]!);
    } catch (e) {
      setError(e instanceof Error ? e.message : "无法保存助手。");
    }
  }
  function remove(agent: Assistant) {
    if (!window.confirm("删除助手「" + agent.name + "」？\n现有对话和团队中的快照会保留。")) return;
    try {
      writeAssistants(
        snapshot,
        items.filter((item) => item.id !== agent.id),
      );
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "无法删除助手。");
    }
  }
  const shown = items.filter((a) =>
    (a.name + " " + names[a.member] + " " + a.model)
      .toLowerCase()
      .includes(term.trim().toLowerCase()),
  );
  const valid =
    edit &&
    !!edit.agent.name.trim() &&
    catalog(edit.agent.member).entries.some((m) => m.slug === edit.agent.model);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
    >
      <DialogPopup className="max-w-xl">
        <div className={styles.panel}>
          <div data-team-panel="assistants" className={styles.formPanel}>
            <DialogTitle>{edit ? (existing ? "编辑助手" : "新建助手") : "我的助手"}</DialogTitle>
            {edit ? (
              <>
                <label className={styles.field}>
                  助手名称
                  <input
                    maxLength={30}
                    aria-label="助手名称"
                    value={edit.agent.name}
                    placeholder="例如，前端开发"
                    onChange={(e) =>
                      setEdit({ ...edit, agent: { ...edit.agent, name: e.target.value } })
                    }
                  />
                </label>
                <ModelForm
                  value={edit.agent}
                  change={(value) => setEdit({ ...edit, agent: { ...edit.agent, ...value } })}
                />
                <label className={styles.field}>
                  职责
                  <textarea
                    rows={3}
                    aria-label="助手职责"
                    value={edit.agent.duty}
                    placeholder="写下这位助手的工作范围和交付要求"
                    maxLength={4000}
                    onChange={(e) =>
                      setEdit({ ...edit, agent: { ...edit.agent, duty: e.target.value } })
                    }
                  />
                </label>
                <p>
                  {existing
                    ? "修改用于之后加入的对话。现有会话和团队保持原分工。"
                    : "同一账号可创建多位助手，各自使用独立会话。"}
                </p>
              </>
            ) : (
              <>
                <p>助手可共用账号。加入后，勾选本轮要发给谁。</p>
                {invalid ? (
                  <p role="alert" className={styles.error}>
                    本机助手记录不可读，已停止写入。
                  </p>
                ) : (
                  <>
                    {items.length > 3 && (
                      <input
                        aria-label="搜索助手"
                        value={term}
                        placeholder="搜索名字或模型"
                        onChange={(e) => setTerm(e.target.value)}
                      />
                    )}
                    <div className={styles.profileList}>
                      {shown.map((agent) => {
                        const added = agents.some((a) => a.id === agent.id);
                        return (
                          <div key={agent.id}>
                            <Mark kind={iconFor(agent.member)} small />
                            <span>
                              <strong>{agent.name}</strong>
                              <span>
                                {names[agent.member]} · {agent.model}
                              </span>
                              {agent.duty && (
                                <span aria-description={agent.duty}>{agent.duty}</span>
                              )}
                            </span>
                            <HintButton
                              hint="编辑"
                              aria-label={"编辑 " + agent.name}
                              onClick={() => begin(agent)}
                            >
                              <Pencil size={16} />
                            </HintButton>
                            <HintButton
                              hint="删除"
                              aria-label={"删除 " + agent.name}
                              onClick={() => remove(agent)}
                            >
                              <Trash2 size={16} />
                            </HintButton>
                            <button
                              disabled={added}
                              className={styles.pill}
                              onClick={() => attach(agent)}
                              aria-label={(added ? "已加入 " : "加入 ") + agent.name}
                            >
                              {added ? "已加入" : "加入"}
                            </button>
                          </div>
                        );
                      })}
                      {!shown.length && (
                        <div className={styles.empty}>
                          <UserRoundPlus size={30} />
                          {term ? "没有找到这位助手" : "新建一位常用助手"}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </>
            )}
            {error && (
              <p role="alert" className={styles.error}>
                {error}
              </p>
            )}
            <div className={styles.modalFooter}>
              <button className={styles.plain} onClick={cancel}>
                {edit ? "取消" : "完成"}
              </button>
              {edit ? (
                <>
                  <button
                    className={existing ? styles.primary : styles.plain}
                    disabled={!valid}
                    onClick={() => save(false)}
                  >
                    保存
                  </button>
                  {!existing && (
                    <button className={styles.primary} disabled={!valid} onClick={() => save(true)}>
                      保存并加入
                    </button>
                  )}
                </>
              ) : (
                <button className={styles.primary} disabled={invalid} onClick={() => begin()}>
                  <Plus size={17} />
                  新建助手
                </button>
              )}
            </div>
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
