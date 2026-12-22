/* oxlint-disable t3code/no-untranslated-copy -- Sine local memory editor. */
import { useState } from "react";
import { ArrowUpRight, Bookmark, BookMarked, Pencil, Plus, Trash2 } from "lucide-react";
import { Dialog, DialogPopup, DialogTitle } from "../components/ui/dialog";
import { usePrimaryEnvironmentId } from "../state/environments";
import { randomUUID } from "../lib/utils";
import { HintButton } from "./HintButton";
import { primaryBotId, look } from "@t3tools/client-runtime/divano/profiles";
import { names, members, roomTitle, type Chair } from "@t3tools/client-runtime/divano/team";
import { Avatar } from "./Avatar";
import { useAssistants } from "./assistantStore";
import { useCatalog } from "./Roster";
import { useDefaults, displayModel, useApiProfiles } from "./connections";
import { useDesk } from "./session";
import { useRooms } from "./rooms";
import { requestReveal } from "./reveal";
import {
  memoryKey,
  maxNotes,
  noteLimit,
  type Note,
  type Source,
  type Shelf,
} from "@t3tools/client-runtime/divano/memory";
import { useShelf, destination, storeNotes } from "./memoryStore";
import styles from "./team.module.css";
import a from "./memory.module.css";

export type MemoryFocus = { id: string; choice: Chair; draft?: { text: string; source: Source } };
type Edit = { shelf: Shelf; value: string; previous?: Note; source?: Source | undefined };
export function MemoryButton({ open }: { open: () => void }) {
  return (
    <HintButton hint="助手记忆" aria-label="助手记忆" onClick={open}>
      <BookMarked size={19} />
      <span className={styles.wideText}>记忆</span>
    </HintButton>
  );
}
export function MemoryLibrary({
  focus,
  close,
}: {
  focus?: MemoryFocus | undefined;
  close: () => void;
}) {
  const env = usePrimaryEnvironmentId();
  const saved = useAssistants();
  const defaults = useDefaults();
  const catalog = useCatalog();
  const api = useApiProfiles();
  const { go } = useDesk();
  const rooms = useRooms();
  const [id, choose] = useState(focus?.id ?? primaryBotId);
  const primary = {
    id: primaryBotId,
    name: "小弦",
    face: "fern" as const,
    ...(defaults.codex ?? { member: "codex" as const, model: catalog("codex").first }),
  };
  const list = [
    primary,
    ...saved.items,
    ...members.map((member) => ({
      id: member,
      member,
      name: names[member],
      model: defaults[member]?.model ?? catalog(member).first,
      face: member === "codex" ? ("fern" as const) : ("tide" as const),
    })),
  ];
  const person = list.find((x) => x.id === id);
  const choice = focus?.id === id ? focus.choice : person;
  const profile =
    choice?.member === "api" ? api.find((p) => p.id + "/" + p.model === choice.model) : undefined;
  const route =
    choice?.model && (choice.member !== "api" || profile)
      ? destination(choice.member, choice.model)
      : null;
  const label = choice?.model
    ? (profile?.name ?? names[choice.member]) + " · " + displayModel(choice.model)
    : "待选择模型";
  const shelf = useShelf(env ? memoryKey(env, id) : "");
  const [edit, setEdit] = useState<Edit | null>(() =>
    focus?.draft && shelf ? { shelf, value: focus.draft.text, source: focus.draft.source } : null,
  );
  const [error, setError] = useState("");
  const [savedNotice, notice] = useState("");
  const dirty = edit && edit.value !== (edit.previous?.text ?? focus?.draft?.text ?? "");
  function cancel() {
    if (!dirty || window.confirm("放弃本次修改？")) close();
  }
  function change(previous: Shelf, notes: readonly Note[], message: string) {
    if (!env || !person || previous.key !== memoryKey(env, id)) {
      setError("本机助手已变化，请重新打开。");
      return;
    }
    try {
      storeNotes(previous, notes);
      setEdit(null);
      setError("");
      notice(message);
    } catch (e) {
      setError(e instanceof Error ? e.message : "未能更新助手记忆。");
    }
  }
  // Editing an existing note after a switch cannot approve a new recipient.
  const defaultRoute = edit?.previous && edit.previous.route !== route ? null : route;
  function save() {
    if (!edit) return;
    const note: Note = {
      id: edit.previous?.id ?? randomUUID(),
      text: edit.value.trim(),
      time: Date.now(),
      route: defaultRoute,
      source: edit.source,
    };
    change(
      edit.shelf,
      [note, ...edit.shelf.notes.filter((n) => n.id !== note.id)],
      "已保存到" + person?.name + "的记忆",
    );
  }
  function remove(note: Note) {
    if (!shelf || !window.confirm("删除这条本机记忆？以后不会再带入，已发送的消息仍留在原会话。"))
      return;
    change(
      shelf,
      shelf.notes.filter((n) => n.id !== note.id),
      "已删除",
    );
  }
  const disabled = !person || !env || !shelf;
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) cancel();
      }}
    >
      <DialogPopup className="max-w-xl" initialFocus={false}>
        <div className={styles.panel} data-memory-library lang="zh-CN">
          <div className={styles.formPanel}>
            <DialogTitle>
              {edit ? (edit.previous ? "编辑记忆" : "保存为记忆") : "助手记忆"}
            </DialogTitle>
            <div className={a.owner}>
              {person && <Avatar face={look(person)} size={42} />}
              <div>
                <select
                  aria-label="记忆所属助手"
                  value={id}
                  disabled={!!edit}
                  onChange={(e) => {
                    choose(e.target.value);
                    setError("");
                    notice("");
                  }}
                >
                  {!person && <option value={id}>助手已移除</option>}
                  {list.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {members.some((x) => p.id === x) ? " · 群聊默认助手" : ""}
                    </option>
                  ))}
                </select>
                <span>{label}</span>
              </div>
            </div>
            {disabled ? (
              <p role="alert" className={styles.error}>
                助手或记忆暂不可用，未做任何更改。
              </p>
            ) : edit ? (
              <>
                <label className={styles.field}>
                  {edit.source ? "保留这段回复中的要点" : "想让这位助手记住什么？"}
                  <textarea
                    aria-label="记忆内容"
                    rows={6}
                    value={edit.value}
                    placeholder="例如，交付时列出验证步骤和未测试的部分。"
                    onChange={(e) => {
                      setEdit({ ...edit, value: e.target.value });
                      setError("");
                    }}
                  />
                </label>
                <div className={a.helper} data-limit={edit.value.length > noteLimit}>
                  {edit.value.length} / {noteLimit} 字
                </div>
                <p>
                  {defaultRoute
                    ? "保存后，同一助手使用上方模型时会默认带入。"
                    : "仅保存到本机，下次带给模型前需要你确认。"}
                  发送前可取消勾选。请勿保存密码、密钥或验证码。
                </p>
              </>
            ) : (
              <>
                <div className={a.noteList}>
                  {shelf.notes.map((note, i) => {
                    const source = note.source;
                    const room =
                      source &&
                      rooms.find(
                        (r) =>
                          r.environmentId === env &&
                          r.id === source.room &&
                          r.entries.some((e) =>
                            e.packets.some((p) => p.messageId === source.message),
                          ),
                      );
                    return (
                      <article className={a.note} key={note.id}>
                        <div className={a.noteTop}>
                          <span>
                            {note.route && note.route === route ? "默认带入" : "发送前需确认"}
                          </span>
                          <time>{new Date(note.time).toLocaleDateString("zh-CN")}</time>
                          <HintButton
                            aria-label={"编辑第 " + (i + 1) + " 条记忆"}
                            hint="编辑"
                            onClick={() => {
                              notice("");
                              setError("");
                              setEdit({ shelf, previous: note, source, value: note.text });
                            }}
                          >
                            <Pencil size={16} />
                          </HintButton>
                          <HintButton
                            aria-label={"删除第 " + (i + 1) + " 条记忆"}
                            hint="删除"
                            onClick={() => remove(note)}
                          >
                            <Trash2 size={16} />
                          </HintButton>
                        </div>
                        <p>{note.text}</p>
                        {room && source && (
                          <button
                            className={a.link}
                            aria-label={"查看出处 " + roomTitle(room)}
                            onClick={() => {
                              close();
                              window.requestAnimationFrame(() => {
                                requestReveal({ roomId: room.id, messageId: source.message });
                                go("team-" + room.id);
                              });
                            }}
                          >
                            <ArrowUpRight size={15} />
                            出处 · {roomTitle(room)}
                          </button>
                        )}
                      </article>
                    );
                  })}
                  {!shelf.notes.length && (
                    <div className={a.blank}>
                      <Bookmark size={29} />
                      <strong>还没有记忆</strong>只会保存你选中的内容
                    </div>
                  )}
                </div>
                <p>
                  记忆保存在这台 Mac
                  上，随勾选的任务发给对应模型。换模型时重新确认。删除不会撤回已发送的内容。
                </p>
              </>
            )}
            {error && (
              <p role="alert" className={styles.error}>
                {error}
              </p>
            )}
            <div className={styles.modalFooter}>
              <span role="status">
                {edit ? "" : savedNotice || (shelf?.notes.length ?? 0) + " / " + maxNotes + " 条"}
              </span>
              {edit ? (
                <>
                  <button
                    className={styles.plain}
                    onClick={() => {
                      if (focus?.draft) return cancel();
                      if (!dirty || window.confirm("放弃本次修改？")) {
                        setEdit(null);
                        setError("");
                      }
                    }}
                  >
                    取消
                  </button>
                  <button
                    className={styles.primary}
                    disabled={disabled || !edit.value.trim() || edit.value.length > noteLimit}
                    onClick={(e) => {
                      if (e.isTrusted) save();
                    }}
                  >
                    保存记忆
                  </button>
                </>
              ) : (
                <>
                  <button className={styles.plain} onClick={close}>
                    完成
                  </button>
                  <button
                    className={styles.primary}
                    disabled={disabled || shelf.notes.length >= maxNotes}
                    onClick={() => {
                      if (shelf) {
                        setEdit({ shelf, value: "" });
                        setError("");
                        notice("");
                      }
                    }}
                  >
                    <Plus size={17} />
                    新增记忆
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
