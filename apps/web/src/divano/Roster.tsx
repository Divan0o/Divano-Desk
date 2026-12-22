/* oxlint-disable t3code/no-untranslated-copy -- Local Chinese agent and model controls. */
import { useState } from "react";
import { usePrimaryEnvironmentId } from "../state/environments";
import { deleteNotes } from "./memoryStore";
import {
  Check,
  Cable,
  ChevronRight,
  MonitorCog,
  ChevronDown,
  Crown,
  Pin,
  PinOff,
  Pencil,
  Plus,
  Trash2,
  UserRound,
  UserRoundPlus,
} from "lucide-react";
import { Dialog, DialogPopup, DialogTitle } from "../components/ui/dialog";
import { usePins, useAssistants, writeAssistants, createAssistant } from "./assistantStore";
import { look, PortraitPicker } from "./Avatar";
import {
  type Assistant,
  copyAssistants,
  validModelId,
} from "@t3tools/client-runtime/divano/profiles";
import { iconFor, Mark } from "./products";
import { useDesk } from "./session";
import {
  apiEntry,
  displayModel,
  nativeRequest,
  setDefault,
  useApiProfiles,
  useDefaults,
} from "./connections";
import { Connections } from "./ApiConnections";
import { levelName, effortControl } from "@t3tools/client-runtime/divano/effort";
import {
  channels,
  members,
  names,
  type Builtin,
  type Member,
  type Chair,
} from "@t3tools/client-runtime/divano/team";
import { HintButton } from "./HintButton";
import styles from "./team.module.css";

export function useCatalog() {
  const { providers } = useDesk();
  const api = useApiProfiles();
  return (member: Member) => {
    const provider = providers.find((p) => p.instanceId === member);
    const entries =
      member === "api"
        ? api.map(apiEntry)
        : (provider?.models.filter((m) => !m.isCustom && validModelId(m.slug)) ?? []);
    const first = entries.find((m) => m.isDefault) ?? entries[0];
    return { entries, first: first?.slug ?? "" };
  };
}

function ModelForm({
  value,
  change,
  fixed = false,
}: {
  value: Chair;
  change: (choice: Chair) => void;
  fixed?: boolean;
}) {
  const catalog = useCatalog();
  const { entries } = catalog(value.member);
  const model = entries.find((item) => item.slug === value.model);
  const known = !!model;
  const { choices, available, defaultLabel } = effortControl(model, value.effort);
  return (
    <>
      {!fixed && (
        <div className={styles.providerPick} role="group" aria-label="选择账号">
          {channels.map((id) => (
            <button
              key={id}
              aria-pressed={value.member === id}
              onClick={() => {
                if (value.member !== id) change({ member: id, model: catalog(id).first });
              }}
            >
              {names[id]}
            </button>
          ))}
        </div>
      )}
      <div className={styles.modelFields}>
        <label className={styles.field}>
          模型
          <select
            aria-label="模型"
            value={value.model}
            onChange={(e) => change({ member: value.member, model: e.target.value })}
          >
            {!known && (
              <option value={value.model} disabled>
                {value.model ? "已不可用 · " + displayModel(value.model) : "请选择可用模型"}
              </option>
            )}
            {entries.map((model) => (
              <option key={model.slug} value={model.slug}>
                {model.name}
              </option>
            ))}
          </select>
        </label>
        <label className={styles.field}>
          思考强度
          <select
            aria-label="思考强度"
            value={value.effort ?? ""}
            disabled={!choices.length && available}
            onChange={(e) =>
              change({
                member: value.member,
                model: value.model,
                ...(e.target.value ? { effort: e.target.value } : {}),
              })
            }
          >
            <option value="">{choices.length ? defaultLabel : "跟随模型"}</option>
            {!available && (
              <option value={value.effort} disabled>
                请重新选择
              </option>
            )}
            {choices.map((c) => (
              <option key={c.id} value={c.id}>
                {levelName(c.id, c.label)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {!available && (
        <p role="alert" className={styles.warning}>
          这个模型已不提供原来的档位，请重新选择。
        </p>
      )}
      {entries.length === 0 && (
        <p className={styles.warning}>
          {value.member === "api"
            ? "在「我的助手 → API 连接」中添加模型。"
            : "请在连接设置中检查 " + names[value.member] + "。"}
        </p>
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
        hint={
          choice
            ? "主持模型 · " +
              displayModel(choice.model) +
              (choice.effort ? " · " + levelName(choice.effort) : "")
            : "可选主持"
        }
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
                      !!draft &&
                      !catalog(draft.member).entries.some(
                        (m) => m.slug === draft.model && effortControl(m, draft.effort).available,
                      )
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
  direct = false,
  agents,
  join,
  close,
}: {
  direct?: boolean;
  agents: readonly Assistant[];
  join: (agent: Assistant) => void;
  close: () => void;
}) {
  const { items, snapshot, invalid } = useAssistants();
  const env = usePrimaryEnvironmentId();
  const pins = usePins();
  const [edit, setEdit] = useState<{ agent: Assistant; before: string; initial: Assistant } | null>(
    null,
  );
  const [error, setError] = useState("");
  const [term, setTerm] = useState("");
  const catalog = useCatalog();
  const defaults = useDefaults();
  const [subpage, setSubpage] = useState<Builtin | "api" | "tools" | null>(null);
  const [preference, prefer] = useState<Chair | undefined>();
  function back() {
    setSubpage(null);
    prefer(undefined);
    setError("");
  }
  const existing = edit && items.some((item) => item.id === edit.agent.id);
  function begin(agent?: Assistant) {
    const initial = agent ?? { ...createAssistant(), model: catalog("antigravity").first };
    setEdit({ agent: initial, initial, before: snapshot });
    setError("");
  }
  function cancel() {
    if (subpage) return back();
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
    if (!env) return setError("请等本机工作台连接后再删除。");
    if (
      !window.confirm(
        "删除助手「" + agent.name + "」和它在本工作台的记忆？\n现有对话和团队中的快照会保留。",
      )
    )
      return;
    try {
      writeAssistants(
        snapshot,
        items.filter((item) => item.id !== agent.id),
      );
      deleteNotes(env, agent.id);
      if (pins.ids.includes(agent.id)) pins.toggle(agent.id, items);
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
    catalog(edit.agent.member).entries.some(
      (m) => m.slug === edit.agent.model && effortControl(m, edit.agent.effort).available,
    );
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
            <DialogTitle>
              {subpage === "api"
                ? "API 连接"
                : subpage === "tools"
                  ? "电脑与工具"
                  : subpage
                    ? names[subpage] + " 默认助手"
                    : edit
                      ? existing
                        ? "编辑助手"
                        : "新建助手"
                      : "我的助手"}
            </DialogTitle>
            {subpage === "api" ? (
              <Connections back={back} />
            ) : subpage === "tools" ? (
              <Tools back={back} />
            ) : subpage && preference ? (
              <>
                <ModelForm fixed value={preference} change={prefer} />
                <p>新对话使用所选模型。进行中的对话保留原模型，同一模型下的新消息使用所选强度。</p>
                <div className={styles.modalFooter}>
                  <button className={styles.plain} onClick={back}>
                    取消
                  </button>
                  <button
                    className={styles.plain}
                    onClick={() => {
                      setDefault(subpage);
                      back();
                    }}
                  >
                    恢复默认
                  </button>
                  <button
                    className={styles.primary}
                    disabled={
                      !catalog(subpage).entries.some(
                        (m) =>
                          m.slug === preference.model &&
                          effortControl(m, preference.effort).available,
                      )
                    }
                    onClick={() => {
                      setDefault(subpage, preference);
                      back();
                    }}
                  >
                    保存
                  </button>
                </div>
              </>
            ) : (
              <>
                {edit ? (
                  <>
                    <PortraitPicker
                      value={look(edit.agent)}
                      locked={!!existing}
                      change={(portrait) =>
                        setEdit({ ...edit, agent: { ...edit.agent, ...portrait } })
                      }
                    />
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
                      change={(value) =>
                        setEdit({ ...edit, agent: { ...edit.agent, effort: undefined, ...value } })
                      }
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
                    <div className={styles.connections}>
                      {members.map((id) => (
                        <button
                          key={id}
                          aria-label={"设置 " + names[id]}
                          onClick={() => {
                            setSubpage(id);
                            prefer(defaults[id] ?? { member: id, model: catalog(id).first });
                          }}
                        >
                          <Mark kind={iconFor(id)} bare />
                          <span>
                            <b>{names[id]}</b>
                            <span>
                              {defaults[id]?.model || "默认模型"}
                              {defaults[id]?.effort ? " · " + levelName(defaults[id]!.effort!) : ""}
                            </span>
                          </span>
                          <ChevronRight size={16} />
                        </button>
                      ))}
                      <button onClick={() => setSubpage("api")}>
                        <Cable size={19} />
                        <span>
                          <b>API 连接</b>
                        </span>
                        <ChevronRight size={16} />
                      </button>
                      <button onClick={() => setSubpage("tools")}>
                        <MonitorCog size={19} />
                        <span>
                          <b>电脑与工具</b>
                        </span>
                        <ChevronRight size={16} />
                      </button>
                    </div>
                    <div className={styles.assistantHeading}>常用助手</div>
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
                            const pinned = pins.ids.includes(agent.id);
                            return (
                              <div key={agent.id}>
                                <Mark kind={iconFor(agent.member)} face={look(agent)} small />
                                <span>
                                  <strong>{agent.name}</strong>
                                  <span>
                                    {names[agent.member]} · {displayModel(agent.model)}
                                    {agent.effort && " · " + levelName(agent.effort)}
                                  </span>
                                  {agent.duty && (
                                    <span aria-description={agent.duty}>{agent.duty}</span>
                                  )}
                                </span>
                                <HintButton
                                  hint={pinned ? "取消置顶" : "置顶"}
                                  aria-label={(pinned ? "取消置顶 " : "置顶 ") + agent.name}
                                  aria-pressed={pinned}
                                  onClick={() => {
                                    try {
                                      pins.toggle(agent.id, items);
                                      setError("");
                                    } catch (e) {
                                      setError(e instanceof Error ? e.message : "置顶失败。");
                                    }
                                  }}
                                >
                                  {pinned ? <PinOff size={16} /> : <Pin size={16} />}
                                </HintButton>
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
                                  aria-label={
                                    (direct ? "单聊 " : added ? "已加入 " : "加入 ") + agent.name
                                  }
                                >
                                  {direct ? "单聊" : added ? "已加入" : "加入"}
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
                        <button
                          className={styles.primary}
                          disabled={!valid}
                          onClick={() => save(true)}
                        >
                          {direct ? "保存并单聊" : "保存并加入"}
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
              </>
            )}
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}

function Tools({ back }: { back: () => void }) {
  const [error, setError] = useState("");
  return (
    <>
      <p>
        默认逐次询问。你可以在「电脑」开启完整电脑操作，让所有获准的助手连续操作普通应用。助手通道仍可能要求审批。
      </p>
      <button
        className={styles.manual}
        onClick={() => {
          void nativeRequest("computerSettings").catch(() =>
            setError("请从 Mac 应用内打开电脑设置。"),
          );
        }}
      >
        <MonitorCog size={20} />
        电脑操作与权限
        <ChevronRight size={18} />
      </button>
      {error && <p className={styles.error}>{error}</p>}
      <p>
        读取的文字或截图会发给对应服务商。开启前请关闭敏感页面。在 Sine 按 ⌥⌘.
        可暂停并撤销完整权限。
      </p>
      <p>手机号和验证码请用顶部「安全表单」⇧⌘F。由你核对并直接填入，助手拿不到表单原文。</p>
      <div className={styles.modalFooter}>
        <button className={styles.plain} onClick={back}>
          返回
        </button>
      </div>
    </>
  );
}
