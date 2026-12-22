/* oxlint-disable t3code/no-untranslated-copy -- User chooses every receiving worker. */
import { useState } from "react";
import { ArrowRight, Check } from "lucide-react";
import { Dialog, DialogPopup, DialogTitle } from "../components/ui/dialog";
import { Mark, iconFor } from "./products";
import { people, type Person } from "@t3tools/client-runtime/divano/compose";
import { tasksFromOutline } from "@t3tools/client-runtime/divano/chair";
import { maxBody, relay, type Room } from "@t3tools/client-runtime/divano/team";
import type { Proposal, Message } from "./useRound";
import { HintButton } from "./HintButton";
import styles from "./team.module.css";

export type Sharing =
  | { kind: "ask" | "review" | "answer"; source: Person; body: string }
  | { kind: "cross"; replies: Map<string, string> }
  | { kind: "assign"; task: string };
const titles = {
  ask: "把问题转给谁？",
  review: "请谁评审？",
  answer: "把答复转给谁？",
  cross: "选择互评成员",
  assign: "这项任务交给谁？",
};

export function Suggestions({ text, pick }: { text: string; pick: (task: string) => void }) {
  const tasks = tasksFromOutline(text);
  if (!tasks.length)
    return <p className={styles.lineStatus}>请手动复制需要的部分，选择助手后分开写。</p>;
  return (
    <div className={styles.suggestions}>
      {tasks.map((task, index) => (
        <HintButton key={String(index) + task.slice(0, 15)} hint={task} onClick={() => pick(task)}>
          分配任务 {index + 1}
          <ArrowRight size={16} />
        </HintButton>
      ))}
    </div>
  );
}

function toPerson(person: Person) {
  return { to: person.member, ...(person.id === person.member ? {} : { agentId: person.id }) };
}
export function HandOff({
  room,
  sharing,
  close,
  propose,
  assign,
}: {
  room: Room;
  sharing: Sharing;
  close: () => void;
  propose: (proposal: Proposal) => void;
  assign: (id: string, task: string) => void;
}) {
  const [ids, setIds] = useState<string[]>([]);
  const [error, setError] = useState("");
  const options = people(room.agents).filter((p) =>
    sharing.kind === "cross"
      ? !!sharing.replies.get(p.id)
      : sharing.kind === "assign" || p.id !== sharing.source.id,
  );
  const picked = options.filter((item) => ids.includes(item.id));
  const cross = sharing.kind === "cross";
  function proceed() {
    if (sharing.kind === "assign") {
      if (picked[0]) assign(picked[0].id, sharing.task);
      return;
    }
    if (!picked.length || (sharing.kind === "cross" && picked.length !== 2)) return;
    const messages: Message[] = picked.map((person) => {
      const source =
        sharing.kind === "cross" ? picked.find((p) => p.id !== person.id)! : sharing.source;
      const raw = sharing.kind === "cross" ? sharing.replies.get(source.id)! : sharing.body;
      const body = relay(
        sharing.kind === "cross" ? "review" : sharing.kind,
        source.member,
        raw,
        room.playbook,
        source.name,
      );
      return {
        ...toPerson(person),
        from: source.member,
        ...(source.member === source.id ? {} : { fromAgentId: source.id }),
        body,
      };
    });
    const text =
      sharing.kind === "cross"
        ? picked.map((p) => p.name).join(" ↔ ") + " · 互评"
        : sharing.source.name + " → " + picked.map((p) => p.name).join("、");
    if (messages.some((m) => m.body.length > maxBody)) {
      setError("内容过长，请先复制所需段落，手动发给对方。");
      return;
    }
    close();
    propose({ kind: sharing.kind === "cross" ? "review" : sharing.kind, text, messages });
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="max-w-lg">
        <div className={styles.panel}>
          <div
            data-team-panel={sharing.kind === "assign" ? "assign" : "choose-peer"}
            className={styles.formPanel}
          >
            <DialogTitle>{titles[sharing.kind]}</DialogTitle>
            {sharing.kind === "assign" ? (
              <p className={styles.quote}>{sharing.task}</p>
            ) : sharing.kind === "cross" ? (
              <p>勾选两位，互相评审各自最近一条完整回复。</p>
            ) : (
              <p>引用 {sharing.source.name} 的这条回复。下一步可以删减引用。</p>
            )}
            <div className={styles.pickers}>
              {options.map((person) => {
                const selected = ids.includes(person.id);
                return (
                  <button
                    key={person.id}
                    aria-pressed={selected}
                    data-pick={person.id}
                    disabled={!selected && cross && ids.length >= 2}
                    onClick={() => {
                      setError("");
                      setIds(
                        selected
                          ? ids.filter((id) => id !== person.id)
                          : sharing.kind === "assign"
                            ? [person.id]
                            : [...ids, person.id],
                      );
                    }}
                  >
                    <Mark kind={iconFor(person.member)} face={person.face} small />
                    {person.name}
                    {selected && <Check size={19} />}
                  </button>
                );
              })}
            </div>
            {error && (
              <p role="alert" className={styles.error}>
                {error}
              </p>
            )}
            <div className={styles.modalFooter}>
              <button className={styles.plain} onClick={close}>
                取消
              </button>
              <button
                className={styles.primary}
                disabled={!picked.length || (cross && picked.length !== 2)}
                onClick={proceed}
              >
                {sharing.kind === "assign" ? "填入分工" : "预览发送"}
                <ArrowRight size={17} />
              </button>
            </div>
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
