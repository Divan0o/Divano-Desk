/* oxlint-disable t3code/no-untranslated-copy -- Local Mac connection settings. */
import { useState } from "react";
import { ArrowLeft, Cable, KeyRound, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { manageProfiles, presets, useApiProfiles, type ApiProfile } from "./connections";
import { validModelId } from "@t3tools/client-runtime/divano/profiles";
import { HintButton } from "./HintButton";
import styles from "./team.module.css";

function defaultProfile(index: number) {
  const [name, base, protocol, thinking] = presets[index]!;
  return {
    name: base ? name : "",
    base,
    protocol,
    thinking,
    model: "",
    tools: true,
    vision: false,
  } as Omit<ApiProfile, "id">;
}

export function Connections({ back }: { back: () => void }) {
  const profiles = useApiProfiles();
  const [adding, setAdding] = useState(!profiles.length);
  const [preset, setPreset] = useState(0);
  const [draft, setDraft] = useState(defaultProfile(0));
  const [error, setError] = useState("");
  const [waiting, setWaiting] = useState(false);
  function select(index: number) {
    setPreset(index);
    setDraft(defaultProfile(index));
    setError("");
  }
  async function update(action: string, payload: unknown) {
    setError("");
    setWaiting(true);
    try {
      const result = await manageProfiles(action, payload);
      if (result.profiles) {
        setAdding(false);
        select(0);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "无法保存连接。");
    }
    setWaiting(false);
  }
  return (
    <>
      {adding ? (
        <>
          <label className={styles.field}>
            服务商
            <select value={preset} onChange={(e) => select(Number(e.target.value))}>
              {presets.map(([name], index) => (
                <option key={name} value={index}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <div className={styles.modelFields}>
            <label className={styles.field}>
              连接名称
              <input
                value={draft.name}
                maxLength={40}
                autoComplete="off"
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>
            <label className={styles.field}>
              协议
              <select
                value={draft.protocol}
                onChange={(e) =>
                  setDraft({ ...draft, protocol: e.target.value, thinking: "default" })
                }
              >
                <option value="chat">Chat Completions</option>
                <option value="responses">Responses</option>
                <option value="messages">Anthropic Messages</option>
              </select>
            </label>
          </div>
          <label className={styles.field}>
            接口根地址
            <input
              value={draft.base}
              spellCheck={false}
              autoComplete="off"
              placeholder="https://api.example.com/v1"
              readOnly={!!presets[preset]![1]}
              onChange={(e) => setDraft({ ...draft, base: e.target.value })}
            />
          </label>
          <div className={styles.modelFields}>
            <label className={styles.field}>
              模型 ID
              <input
                value={draft.model}
                spellCheck={false}
                autoComplete="off"
                placeholder={preset === 4 ? "模型或接入点 ID" : "填入服务商的模型 ID"}
                onChange={(e) => setDraft({ ...draft, model: e.target.value })}
              />
            </label>
            <label className={styles.field}>
              思考参数
              <select
                value={draft.thinking}
                onChange={(e) => setDraft({ ...draft, thinking: e.target.value })}
              >
                <option value="default">跟随服务商</option>
                {draft.protocol !== "messages" && <option value="openai">OpenAI 兼容</option>}
                {draft.protocol === "chat" && (
                  <>
                    <option value="deepseek">DeepSeek V4</option>
                    <option value="qwen">通义 · 开关</option>
                  </>
                )}
                {draft.protocol === "messages" && (
                  <option value="anthropic">Claude · 自适应</option>
                )}
              </select>
            </label>
          </div>
          <div className={styles.apiChecks}>
            <label>
              <input
                type="checkbox"
                checked={draft.tools}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    tools: e.target.checked,
                    vision: e.target.checked && draft.vision,
                  })
                }
              />
              允许申请电脑操作
            </label>
            <label>
              <input
                type="checkbox"
                disabled={!draft.tools}
                checked={draft.vision}
                onChange={(e) => setDraft({ ...draft, vision: e.target.checked })}
              />
              模型支持看图
            </label>
          </div>
          <p className={styles.fine}>
            <ShieldCheck size={18} />
            下一步在 Mac
            安全窗口输入密钥。保存在钥匙串，调用按服务商计费。纯文本模型请关闭电脑操作。
          </p>
        </>
      ) : (
        <>
          <p>仅在你点名并确认后，向选定的服务商发送该助手的对话。</p>
          <div className={styles.profileList}>
            {profiles.map((item) => (
              <div key={item.id}>
                <Cable size={20} />
                <span>
                  <strong>{item.name}</strong>
                  <span>{item.model}</span>
                  <span>{item.base}</span>
                </span>
                <HintButton
                  hint="更换密钥"
                  aria-label={"更换密钥 " + item.name}
                  disabled={waiting}
                  onClick={() => void update("rotate", { id: item.id })}
                >
                  <KeyRound size={17} />
                </HintButton>
                <HintButton
                  hint="移除连接"
                  aria-label={"移除连接 " + item.name}
                  disabled={waiting}
                  onClick={() => void update("remove", { id: item.id })}
                >
                  <Trash2 size={17} />
                </HintButton>
              </div>
            ))}
          </div>
          {!profiles.length && <p>未添加 API 连接</p>}
        </>
      )}
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      <div className={styles.modalFooter}>
        <button
          className={styles.plain}
          disabled={waiting}
          onClick={() => {
            if (adding && profiles.length) {
              setAdding(false);
              setError("");
            } else back();
          }}
        >
          <ArrowLeft size={16} />
          返回
        </button>
        {adding ? (
          <button
            className={styles.primary}
            disabled={
              waiting ||
              !draft.name.trim() ||
              !draft.base.trim() ||
              !validModelId(draft.model.trim())
            }
            onClick={() =>
              void update("add", {
                ...draft,
                name: draft.name.trim(),
                base: draft.base.trim(),
                model: draft.model.trim(),
              })
            }
          >
            <KeyRound size={17} />
            设置密钥
          </button>
        ) : (
          <button
            className={styles.primary}
            disabled={waiting}
            onClick={() => {
              select(0);
              setAdding(true);
            }}
          >
            <Plus size={17} />
            添加连接
          </button>
        )}
      </div>
    </>
  );
}
