/* oxlint-disable t3code/no-untranslated-copy -- Local confirmation in Chinese. */
import { useState } from "react";
import { Folder, LockKeyhole, Send } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { ProviderInstanceId } from "@t3tools/contracts";
import { usePrimaryEnvironmentId } from "../state/environments";
import { Dialog, DialogPopup, DialogTitle } from "../components/ui/dialog";
import { Mark, iconFor } from "./products";
import { useDesk } from "./session";
import { maxBody, names, targetId, type Room } from "@t3tools/client-runtime/divano/team";
import { useRound, type Proposal } from "./useRound";
import { look } from "./Avatar";
import { planFor } from "./memoryStore";
import type { MemoryPlan } from "@t3tools/client-runtime/divano/memory";
import { MemoryChoices } from "./MemoryChoices";
import { validateDirect } from "@t3tools/client-runtime/divano/direct";
import { validateAddresses } from "@t3tools/client-runtime/divano/compose";
import styles from "./team.module.css";

export type Preview = { room: Room; proposal: Proposal };
const titles = {
  plan: "核对分工",
  follow: "核对消息",
  review: "核对评审内容",
  ask: "转交问题",
  answer: "转交答复",
  retry: "重发失败的消息",
  outline: "请主持拆分任务",
  digest: "请主持汇总结果",
};

export function SendPanel({
  preview,
  close,
  done,
}: {
  preview: Preview;
  close: () => void;
  done: () => void;
}) {
  const { room, proposal } = preview;
  const { lookup, send, pending } = useRound(room);
  const { go } = useDesk();
  const navigate = useNavigate();
  const env = usePrimaryEnvironmentId();
  const [drafts, setDrafts] = useState(proposal.messages);
  const [error, setError] = useState("");
  const [plans, setPlans] = useState(() =>
    drafts.map((item) => {
      try {
        return planFor(room, item, lookup(item).model);
      } catch {
        return "记忆无法读取，请重新预览或本次不带。";
      }
    }),
  );
  function setPlan(index: number, value: MemoryPlan | undefined) {
    setError("");
    setPlans(plans.map((old, i) => (i === index ? value : old)));
  }
  const dual = drafts.length > 1;
  const invalid =
    plans.some((p) => typeof p === "string" || p?.confirmed === false) ||
    drafts.some(
      (d) =>
        !d.body.trim() || d.body.length > maxBody || d.body.includes("\0") || !lookup(d).available,
    );
  function cancel() {
    if (
      !pending &&
      (drafts === proposal.messages || window.confirm("放弃预览中的修改？原草稿会保留。"))
    )
      close();
  }
  async function submit() {
    if (pending || invalid) return;
    setError("");
    try {
      if (proposal.kind === "follow" || proposal.kind === "plan") {
        for (const [i, d] of drafts.entries()) {
          if (d.body !== proposal.messages[i]?.body) {
            if (room.direct && room.agents?.[0]) validateDirect(d.body, room.agents[0], d.to);
            else validateAddresses(d.body, [targetId(d)], room.agents ?? []);
          }
        }
      }
      const same = drafts.every((p) => p.body.trim() === drafts[0]?.body.trim());
      const text =
        proposal.kind === "follow" && drafts !== proposal.messages
          ? same
            ? drafts[0]!.body.trim()
            : "分开发送"
          : proposal.text;
      if (
        await send(
          { ...proposal, text, messages: drafts },
          plans.map((p) => (typeof p === "string" ? undefined : p)),
        )
      )
        done();
    } catch (e) {
      setError(e instanceof Error ? e.message : "发送未完成，请先检查任务看板。");
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
    >
      <DialogPopup
        className={drafts.length > 2 ? "max-w-6xl" : dual ? "max-w-4xl" : "max-w-xl"}
        initialFocus={false}
        showCloseButton={!pending}
      >
        <div className={styles.panel}>
          <div className={styles.preview} data-team-panel={proposal.kind} lang="zh-CN">
            <DialogTitle>
              {titles[proposal.kind]}
              {dual && " · " + drafts.length + " 位助手"}
            </DialogTitle>
            <div className={styles.scope}>
              <Folder size={17} />
              <span>
                {room.scratch
                  ? dual
                    ? "临时工作区 · 各用独立目录"
                    : "临时工作区"
                  : room.workspace}
              </span>
            </div>
            {!room.scratch && dual && (
              <p className={styles.warning}>多位助手会使用同一个项目，请划分各自能修改的文件。</p>
            )}
            <div className={styles.previewBodies} data-pair={dual}>
              {drafts.map((item, i) => {
                const member = lookup(item);
                const plan = plans[i];
                const id = targetId(item);
                const person = room.agents?.find((a) => a.id === id);
                return (
                  <div className={styles.previewBody} key={id} data-member={id}>
                    <label htmlFor={"dv-" + id}>
                      <Mark
                        kind={iconFor(item.to)}
                        face={person ? look(person) : undefined}
                        small
                      />
                      <strong>{member.name}</strong>
                      <span data-ready={!!member.available}>{member.status}</span>
                    </label>
                    <span className={styles.model}>
                      {names[item.to]} · {member.detail}
                    </span>
                    {room.direct &&
                      room.entries.length > 0 &&
                      (room.entries.at(-1)?.packets[0]?.chatModel !== item.chatModel ||
                        room.entries.at(-1)?.packets[0]?.to !== item.to) && (
                        <span className={styles.warning}>
                          本次不附带其他模型的对话记录。
                          {room.scratch ? "临时目录也会分开。" : "不同模型共用当前项目文件。"}
                        </span>
                      )}
                    {member.api && (
                      <span className={styles.warning}>
                        {member.api.profile.base} · 发送本条及该助手最近最多 12 轮文字，按 API 计费
                      </span>
                    )}
                    <textarea
                      id={"dv-" + id}
                      aria-label={"发给 " + member.name}
                      disabled={pending}
                      readOnly={proposal.kind === "retry"}
                      value={item.body}
                      rows={plan ? 5 : 9}
                      onChange={(e) => {
                        const body = e.target.value;
                        setError("");
                        setDrafts(drafts.map((d, index) => (i === index ? { ...d, body } : d)));
                      }}
                    />
                    {typeof plan === "string" ? (
                      <div className={styles.warning}>
                        {plan}
                        <button
                          type="button"
                          className={styles.pill}
                          onClick={() => setPlan(i, undefined)}
                        >
                          这次不带
                        </button>
                      </div>
                    ) : (
                      plan && (
                        <MemoryChoices
                          name={member.name}
                          plan={plan}
                          pending={pending}
                          change={(value) => setPlan(i, value)}
                        />
                      )
                    )}
                    {item.body.length > maxBody && (
                      <span className={styles.error}>请缩短至 24,000 字以内。</span>
                    )}
                    {!member.ready && item.to !== "api" && (
                      <button
                        className={styles.textLink}
                        disabled={pending}
                        onClick={() => {
                          void navigate({
                            to: "/settings/providers",
                            search: {
                              instanceId: ProviderInstanceId.make(item.to),
                              ...(env ? { environmentId: env } : {}),
                            },
                          });
                        }}
                      >
                        连接 {names[item.to]}
                      </button>
                    )}
                    {member.shell && !member.available && (
                      <button
                        className={styles.textLink}
                        disabled={pending}
                        onClick={() => go("t:" + member.shell?.id)}
                      >
                        {member.waiting ? "前往审批" : "查看原会话"}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            {error && (
              <p className={styles.error} role="alert">
                {error}
              </p>
            )}
            <div className={styles.modalFooter}>
              <span>
                <LockKeyhole size={15} />
                {plans.some((p) => typeof p === "object" && p?.selected.length)
                  ? "仅附选中记忆，工具另行审批"
                  : "仅此一轮，工具另行审批"}
              </span>
              <button className={styles.plain} onClick={cancel} disabled={pending}>
                取消
              </button>
              <button
                data-confirm-send
                className={styles.primary}
                disabled={pending || invalid}
                onClick={(e) => {
                  if (e.isTrusted) void submit();
                }}
              >
                <Send size={17} />
                {pending
                  ? "发送中…"
                  : dual
                    ? "发送给 " + drafts.length + " 位"
                    : "发送给 " + lookup(drafts[0]!).name}
              </button>
            </div>
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
