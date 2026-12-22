/* oxlint-disable t3code/no-untranslated-copy -- Native Chinese local assistant prompts. */
import { useRef, useState } from "react";
import { AuthOrchestrationOperateScope, ThreadId } from "@t3tools/contracts";
import { Monitor } from "lucide-react";
import { usePrimaryEnvironmentId } from "../state/environments";
import { readEnvironmentScope } from "../state/session";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { names, type Packet } from "@t3tools/client-runtime/divano/team";
import type { ComputerStep } from "@t3tools/client-runtime/divano/computerStep";
import styles from "./team.module.css";
import a from "./avatar.module.css";

export function ComputerStepPanel({ packet, step }: { packet: Packet; step: ComputerStep }) {
  const env = usePrimaryEnvironmentId();
  const submit = useOrchestrationCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const [status, setStatus] = useState("");
  const lock = useRef(false);
  async function answer(trusted: boolean, decision: "accept" | "decline" | "acceptForSession") {
    if (
      !trusted ||
      lock.current ||
      !env ||
      !readEnvironmentScope(env, AuthOrchestrationOperateScope)
    )
      return;
    if (
      decision === "acceptForSession" &&
      (!step.allowSession ||
        !window.confirm(
          "允许 Codex 在本次会话内持续调用电脑工具？\n此选项适用于当前 Codex 会话的后续应用。Sine 的电脑权限仍由你单独设置。",
        ))
    )
      return;
    lock.current = true;
    setStatus("正在提交…");
    try {
      const result = await submit({
        environmentId: env,
        input: { threadId: ThreadId.make(packet.threadId), requestId: step.requestId, decision },
      });
      if (result._tag === "Success") {
        setStatus("已提交给助手");
        return;
      }
    } catch {
      /* No automatic resubmission after a dropped response. */
    }
    setStatus("状态待核对，请查看原会话。");
  }
  const enabled = !!env && readEnvironmentScope(env, AuthOrchestrationOperateScope) && !status;
  return (
    <section className={a.approval} data-computer-step={step.count}>
      <strong>
        <Monitor size={18} />
        电脑操作 · 第 {step.count} 步
      </strong>
      <div>
        {step.label} · <bdi>{step.target}</bdi>
      </div>
      {step.detail && <p>{step.detail}</p>}
      {step.typed && (
        <details>
          <summary>核对将输入的文字（{step.typed.length} 字符）</summary>
          <pre>
            <bdi>{step.typed}</bdi>
          </pre>
        </details>
      )}
      <p>{names[packet.to]} 请求调用工具。Sine 将按「电脑」里的授权方式处理。</p>
      <code>{step.prompt}</code>
      <div className={a.buttons}>
        <button
          className={styles.plain}
          disabled={!enabled}
          onClick={(e) => void answer(e.isTrusted, "decline")}
        >
          拒绝
        </button>
        {step.allowSession && (
          <button
            className={styles.plain}
            disabled={!enabled}
            onClick={(e) => void answer(e.isTrusted, "acceptForSession")}
          >
            本次 Codex 会话允许
          </button>
        )}
        <button
          className={styles.primary}
          disabled={!enabled}
          onClick={(e) => void answer(e.isTrusted, "accept")}
        >
          只允许这一步
        </button>
      </div>
      {status && <p role="status">{status}</p>}
    </section>
  );
}
