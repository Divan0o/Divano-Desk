/* oxlint-disable t3code/no-untranslated-copy -- Local Chinese team configuration. */
import { useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  Copy,
  Download,
  FolderInput,
  Layers3,
  ListChecks,
  PencilLine,
  Plus,
  Trash2,
  UsersRound,
} from "lucide-react";
import { Button } from "../components/ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { saveRoom } from "./rooms";
import type { Room } from "@t3tools/client-runtime/divano/team";
import { useAssistants } from "./assistantStore";
import { names } from "@t3tools/client-runtime/divano/team";
import { iconFor } from "./products";
import styles from "./team.module.css";
import { displayModel } from "./connections";
import { look } from "./Avatar";
import { Mark } from "./products";
import {
  baseTeam,
  examples,
  exportPlaybook,
  importPlaybook,
  playbookLimit,
  reviewNames,
  templateCopy,
  type Playbook,
  type ReviewMode,
} from "@t3tools/client-runtime/divano/playbooks";
import { removePlaybook, savePlaybook, usePlaybooks, type SavedTeam } from "./playbookStore";

const roles = [
  { id: "antigravity", name: "Antigravity", mark: "agy", label: "职责" },
  { id: "codex", name: "Codex", mark: "codex", label: "职责" },
] as const;

export function TeamEditor({
  initial,
  record,
  close,
  saved,
  fromPlan = false,
}: {
  initial: Playbook;
  record?: SavedTeam;
  close: () => void;
  saved: (item: SavedTeam) => void;
  fromPlan?: boolean;
}) {
  const [book, setBook] = useState(initial);
  const { items } = useAssistants();
  const options = [
    ...(book.agents ?? []),
    ...items.filter((a) => !book.agents?.some((p) => p.id === a.id)),
  ];
  const [steps, setSteps] = useState(initial.steps.join("\n"));
  const [error, setError] = useState("");
  const dirty = book !== initial || steps !== initial.steps.join("\n");
  function cancel() {
    if (!dirty || window.confirm("放弃未保存的团队修改？")) close();
  }
  function save() {
    try {
      const item = savePlaybook(
        { ...book, steps: steps.split(/\r?\n/u).filter((s) => s.trim()) },
        record,
      );
      saved(item);
    } catch (e) {
      setError(e instanceof Error ? e.message : "未能保存团队。");
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <div className={styles.panel}>
          <div
            data-team-panel="playbook"
            className="flex max-h-[min(800px,89dvh)] flex-col gap-4 p-5 sm:p-6"
          >
            <div className="pr-6">
              <DialogTitle>
                {fromPlan ? "分工存为团队" : record ? "编辑团队" : "新建团队"}
              </DialogTitle>
              <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                {fromPlan
                  ? "仅保存下列文字。请删掉项目私密信息和一次性要求，改成可复用的职责。"
                  : "设置要用的职责，或勾选常用助手。其他职责可以留空。"}
              </p>
            </div>
            <div className="min-h-0 space-y-4 overflow-y-auto px-1 py-1 text-base">
              <div className="grid gap-3 sm:grid-cols-[1fr_165px]">
                <label className="grid gap-1.5">
                  团队名称
                  <Input
                    aria-label="团队名称"
                    value={book.name}
                    onChange={(e) => setBook({ ...book, name: e.target.value })}
                    maxLength={48}
                    placeholder="例如，每周产品评审"
                  />
                </label>
                <label className="grid gap-1.5">
                  收尾方式
                  <select
                    aria-label="收尾方式"
                    className="rounded-lg border bg-background px-2 py-1 text-base"
                    value={book.review}
                    onChange={(e) => setBook({ ...book, review: e.target.value as ReviewMode })}
                  >
                    {Object.entries(reviewNames).map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                {roles.map((role) => (
                  <label key={role.id} className="grid gap-1.5">
                    <span className="flex items-center gap-2">
                      <Mark kind={role.mark} small />
                      {role.name}
                      <span className="text-sm text-muted-foreground">{role.label}</span>
                    </span>
                    <Textarea
                      rows={3}
                      aria-label={role.name + " 职责"}
                      value={book[role.id]}
                      maxLength={4000}
                      onChange={(e) => setBook({ ...book, [role.id]: e.target.value })}
                      placeholder="负责什么、交付什么、哪些事不能做"
                    />
                  </label>
                ))}
              </div>
              {options.length > 0 && (
                <fieldset className={styles.bookAgents}>
                  <legend>加入常用助手</legend>
                  {options.map((agent) => {
                    const included = book.agents?.some((item) => item.id === agent.id) ?? false;
                    return (
                      <div key={agent.id}>
                        <label>
                          <input
                            type="checkbox"
                            checked={included}
                            aria-label={"团队成员 " + agent.name}
                            onChange={() => {
                              const next = included
                                ? (book.agents ?? []).filter((a) => a.id !== agent.id)
                                : [...(book.agents ?? []), agent];
                              setBook({ ...book, agents: next });
                            }}
                          />
                          <Mark kind={iconFor(agent.member)} face={look(agent)} bare />
                          {agent.name} · {displayModel(agent.model)}
                        </label>
                        {included && (
                          <Textarea
                            rows={2}
                            aria-label={agent.name + " 职责"}
                            maxLength={4000}
                            value={agent.duty}
                            onChange={(e) =>
                              setBook({
                                ...book,
                                agents: (book.agents ?? []).map((a) =>
                                  a.id === agent.id ? { ...a, duty: e.target.value } : a,
                                ),
                              })
                            }
                          />
                        )}
                      </div>
                    );
                  })}
                </fieldset>
              )}
              <label className="grid gap-1.5">
                流程清单
                <Textarea
                  aria-label="流程清单"
                  rows={4}
                  value={steps}
                  onChange={(e) => setSteps(e.target.value)}
                  maxLength={1932}
                  placeholder="每行一步，最多 12 步"
                />
                <span className="text-sm text-muted-foreground">每行一步，最多 12 步。</span>
              </label>
              <label className="grid gap-1.5">
                验收标准
                <Textarea
                  aria-label="验收标准"
                  rows={2}
                  value={book.acceptance}
                  onChange={(e) => setBook({ ...book, acceptance: e.target.value })}
                  maxLength={1500}
                  placeholder="写清什么证据才算通过"
                />
              </label>
            </div>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2 border-t pt-4">
              <Button variant="ghost-muted" onClick={cancel}>
                取消
              </Button>
              <Button onClick={save}>
                <Check />
                保存团队
              </Button>
            </div>
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}

// Repeated labels are valid (for instance, check a condition before and after a change).
function stepRows(steps: string[]) {
  const seen = new Map<string, number>();
  return steps.map((step) => {
    const occurrence = (seen.get(step) ?? 0) + 1;
    seen.set(step, occurrence);
    return { step, id: String(occurrence) + "-" + step };
  });
}

export function TeamSpec({ book, hideSteps = false }: { book: Playbook; hideSteps?: boolean }) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <h3 className="min-w-0 text-xl font-semibold wrap-anywhere">{book.name}</h3>
        <span className="rounded-full bg-success/10 px-2.5 py-1 text-sm text-success-foreground">
          {reviewNames[book.review]}
        </span>
      </div>
      <div className="space-y-3">
        {roles
          .filter((role) => !!book[role.id])
          .map((role) => (
            <div key={role.id} className="flex items-start gap-2.5">
              <Mark kind={role.mark} small />
              <div className="min-w-0">
                <b className="text-base font-medium">{role.name}</b>
                <p className="mt-0.5 text-base leading-relaxed whitespace-pre-wrap text-muted-foreground wrap-anywhere">
                  {book[role.id]}
                </p>
              </div>
            </div>
          ))}
      </div>
      {book.agents?.map((agent) => (
        <div key={agent.id} className="flex items-start gap-2.5">
          <Mark small kind={iconFor(agent.member)} face={look(agent)} />
          <div className="min-w-0 wrap-anywhere">
            <b>{agent.name}</b> · {names[agent.member]} · {displayModel(agent.model)}
            <p className="mt-1 text-muted-foreground">{agent.duty}</p>
          </div>
        </div>
      ))}
      {!hideSteps && (
        <div className="border-t pt-3">
          <h4 className="flex items-center gap-1.5 text-base font-semibold">
            <ListChecks className="size-4" />
            流程清单
          </h4>
          <ol className="mt-2 space-y-1.5 text-base text-muted-foreground">
            {stepRows(book.steps).map(({ step, id }, i) => (
              <li key={id} className="flex items-start gap-2 wrap-anywhere">
                <span className="shrink-0 font-mono text-sm/5 text-success-foreground">
                  {String(i + 1).padStart(2, "0")}
                </span>
                {step}
              </li>
            ))}
          </ol>
        </div>
      )}
      <div className="rounded-xl bg-muted/55 px-3.5 py-3 text-base leading-relaxed">
        <b className="font-semibold">验收标准</b>
        <p className="mt-1 whitespace-pre-wrap text-muted-foreground wrap-anywhere">
          {book.acceptance}
        </p>
      </div>
    </div>
  );
}

export function PlaybookLibrary({
  close,
  pick,
}: {
  close: () => void;
  pick: (book: Playbook) => void;
}) {
  const teams = usePlaybooks();
  const picker = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState(teams[0]?.id ?? "sample0");
  const [editor, setEditor] = useState<{ initial: Playbook; record?: SavedTeam } | null>(null);
  const [message, setMessage] = useState("");
  const rows = [...teams, ...examples.map((book, i) => ({ id: "sample" + i, book }))];
  const current = rows.find((t) => t.id === selected) ?? rows[0]!;
  const record = teams.find((t) => t.id === current.id);
  const { book } = current;
  async function restore(file: File) {
    if (file.size > playbookLimit) {
      setMessage("请选择不超过 128 KB 的团队文件。");
      return;
    }
    try {
      const value = importPlaybook(await file.text());
      setMessage("");
      setEditor({ initial: value });
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "未能打开团队文件。");
    }
  }
  function backup() {
    if (
      !window.confirm(
        "导出团队「" +
          book.name +
          "」？文件包含你填写的职责、步骤和验收标准，请留意其中的私密信息。",
      )
    )
      return;
    const url = URL.createObjectURL(
      new Blob([exportPlaybook(book)], { type: "application/octet-stream" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "Team-" + current.id.slice(0, 8) + ".divanoteam";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  function remove() {
    if (
      !record ||
      !window.confirm("删除已保存的团队「" + book.name + "」？已有对话和本轮清单都会保留。")
    )
      return;
    try {
      removePlaybook(record);
      setMessage("已删除团队，已有对话仍可使用。");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "无法删除团队。");
    }
  }
  if (editor)
    return (
      <TeamEditor
        {...editor}
        close={() => setEditor(null)}
        saved={(item) => {
          setSelected(item.id);
          setEditor(null);
          setMessage("团队已保存到本机。");
        }}
      />
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="max-w-4xl">
        <div className={styles.panel}>
          <div data-team-panel="library" className="flex max-h-[min(780px,89dvh)] min-h-0 flex-col">
            <div className="flex items-center gap-3 border-b px-5 py-4 pr-12">
              <div className="rounded-xl bg-success/10 p-2.5 text-success-foreground">
                <Layers3 className="size-5" />
              </div>
              <div className="min-w-0 grow">
                <DialogTitle>团队与流程</DialogTitle>
                <p className="mt-0.5 text-sm text-muted-foreground">复用分工和验收标准</p>
              </div>
              <input
                ref={picker}
                type="file"
                hidden
                aria-label="选择本机团队文件"
                accept=".divanoteam"
                onChange={(event) => {
                  const selectedFile = event.target.files?.[0];
                  event.target.value = "";
                  if (selectedFile) void restore(selectedFile);
                }}
              />
              <Button
                size="sm"
                variant="ghost-muted"
                aria-label="导入团队"
                onClick={() => picker.current?.click()}
              >
                <FolderInput />
                <span className="hidden sm:inline">导入</span>
              </Button>
              <Button size="sm" variant="outline" onClick={() => setEditor({ initial: baseTeam })}>
                <Plus />
                新建团队
              </Button>
            </div>
            <div className="grid min-h-0 grow grid-rows-[auto_minmax(0,1fr)] sm:grid-cols-[203px_minmax(0,1fr)] sm:grid-rows-1">
              <nav
                aria-label="团队列表"
                className="flex max-h-36 gap-1 overflow-auto border-b bg-muted/20 p-3 sm:block sm:max-h-none sm:border-r sm:border-b-0"
              >
                {rows.map((item, i) => (
                  <div key={item.id} className="shrink-0">
                    {(i === 0 || i === teams.length) && (
                      <h3 className="hidden px-2 pt-3 pb-2 text-sm font-medium text-muted-foreground sm:block">
                        {i === teams.length ? "内置示例" : "我的团队"}
                      </h3>
                    )}
                    <button
                      type="button"
                      aria-pressed={current.id === item.id}
                      onClick={() => {
                        setSelected(item.id);
                        setMessage("");
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2.5 text-left text-base hover:bg-muted aria-pressed:bg-success/10 aria-pressed:font-medium aria-pressed:text-success-foreground"
                    >
                      <UsersRound className="size-4 shrink-0" />
                      <span className="max-w-44 truncate">{item.book.name}</span>
                    </button>
                  </div>
                ))}
              </nav>
              <section key={current.id} className="min-h-0 overflow-auto px-5 py-5 sm:px-6">
                <TeamSpec book={book} />
              </section>
            </div>
            <footer className="flex flex-wrap items-center gap-2 border-t px-4 py-3">
              {record && (
                <Button
                  size="sm"
                  variant="ghost-muted"
                  onClick={() => setEditor({ initial: book, record })}
                >
                  <PencilLine />
                  编辑
                </Button>
              )}
              <Button
                variant="ghost-muted"
                size="sm"
                onClick={() =>
                  setEditor({
                    initial: {
                      ...book,
                      name: record ? book.name.slice(0, 43) + " 副本" : book.name,
                    },
                  })
                }
              >
                <Copy />
                {record ? "复制" : "另存为团队"}
              </Button>
              <Button size="sm" variant="ghost-muted" onClick={backup} aria-label="导出团队">
                <Download />
                导出
              </Button>
              {record && (
                <Button variant="ghost-muted" size="sm" onClick={remove} aria-label="删除团队">
                  <Trash2 />
                </Button>
              )}
              <span className="min-w-0 grow text-sm text-muted-foreground" role="status">
                {message}
              </span>
              <Button onClick={() => pick(templateCopy(book))}>
                使用此团队
                <ArrowRight />
              </Button>
            </footer>
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}

export function RunChecklist({
  room,
  repeat,
  close,
  locked,
}: {
  room: Room;
  repeat: () => void;
  close: () => void;
  locked: boolean;
}) {
  const [error, setError] = useState("");
  const book = room.playbook;
  if (!book) return null;
  const checked = room.checked ?? [];
  function toggle(i: number) {
    if (locked || room.archived || room.historyOnly) return;
    try {
      saveRoom({
        ...room,
        checked: checked.includes(i) ? checked.filter((index) => index !== i) : [...checked, i],
      });
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "未能保存进度。");
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="max-w-xl">
        <div className={styles.panel}>
          <div
            data-team-panel="checklist"
            className="flex max-h-[min(690px,84dvh)] flex-col gap-4 p-5"
          >
            <DialogTitle>
              本轮流程 · {checked.length}/{book.steps.length}
            </DialogTitle>
            <div className="min-h-0 space-y-4 overflow-auto py-1">
              <div className="rounded-xl border p-2">
                {stepRows(book.steps).map(({ step, id }, i) => (
                  <label
                    key={id}
                    className="flex cursor-pointer items-start gap-2.5 rounded-lg p-2 text-base hover:bg-muted/60"
                  >
                    <input
                      type="checkbox"
                      className="mt-0.5 size-4 shrink-0 accent-primary"
                      checked={checked.includes(i)}
                      disabled={locked || room.archived}
                      onChange={() => toggle(i)}
                    />
                    <span
                      className={
                        checked.includes(i)
                          ? "text-muted-foreground line-through wrap-anywhere"
                          : "wrap-anywhere"
                      }
                    >
                      {step}
                    </span>
                  </label>
                ))}
              </div>
              <TeamSpec book={book} hideSteps />
            </div>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2 border-t pt-4">
              <span className="grow text-sm text-muted-foreground">
                {room.archived || room.historyOnly ? "历史清单仅可查看。" : "勾选只记录进度。"}
              </span>
              <Button variant="outline" onClick={repeat}>
                复用此团队
              </Button>
              <Button onClick={close}>完成</Button>
            </div>
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
