/* oxlint-disable t3code/no-untranslated-copy -- Chinese-only Desk sidebar. */
import { useAtomValue } from "@effect/atom-react";
import { ProviderInstanceId, type EnvironmentId } from "@t3tools/contracts";
import { ChevronDown, RefreshCw } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "../components/ui/button";
import { Switch } from "../components/ui/switch";
import { useNowAfterDeadlines } from "../hooks/useDeadline";
import { usePersistEnvironmentProviderInstanceMutation } from "../hooks/useSettings";
import { useConnectedEnvironmentIds } from "../state/environments";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { Mark } from "./products";
import {
  quotaMaxAge,
  quotaProviders,
  quotaSummary,
  type QuotaProvider,
  type QuotaWindow,
} from "./quota";
import styles from "./quota.module.css";

const names = { codex: "Codex", antigravity: "Antigravity" };
const time = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function Amount({ item }: { item?: QuotaWindow | undefined }) {
  if (!item) return <span aria-label="未提供">–</span>;
  return (
    <strong
      aria-label={item.period + " " + item.value}
      data-low={!item.expired && item.remaining <= 15}
      data-expired={item.expired}
    >
      {item.value}
    </strong>
  );
}

function Summary({ windows }: { windows: QuotaWindow[] }) {
  const standard = windows.filter(({ period }) => period === "5 小时" || period === "每周");
  if (standard.length === 0) {
    const first = windows[0];
    return (
      <span className={styles.status}>
        {first?.period} <Amount item={first} />
      </span>
    );
  }
  return (
    <>
      <Amount item={standard.find((item) => item.period === "5 小时")} />
      <Amount item={standard.find((item) => item.period === "每周")} />
    </>
  );
}

function Detail({ item }: { item: QuotaWindow }) {
  return (
    <div className={styles.detail}>
      <div>
        <span>{item.period}</span>
        <Amount item={item} />
      </div>
      {!item.expired && (
        <>
          <div className={styles.track} aria-hidden="true">
            <i data-low={item.remaining <= 15} style={{ width: `${item.remaining}%` }} />
          </div>
          <span>{item.reset === null ? "未提供重置时间" : `${time.format(item.reset)} 重置`}</span>
        </>
      )}
    </div>
  );
}

export function QuotaPanel({ environmentId }: { environmentId: EnvironmentId }) {
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const connected = useConnectedEnvironmentIds().includes(environmentId);
  const canRefresh = useAtomValue(serverEnvironment.refreshProviders.permissionAtom(environmentId));
  const canSave = useAtomValue(
    serverEnvironment.mutateProviderInstance.permissionAtom(environmentId),
  );
  const save = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const request = useAtomCommand(serverEnvironment.refreshProviders, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const accounts = quotaProviders.map((id) => {
    const instanceId = ProviderInstanceId.make(id);
    const instance = settings?.providerInstances[instanceId];
    const provider = providers?.find(
      (item) => item.instanceId === instanceId && item.driver === id,
    );
    return { id, provider, enabled: instance?.quotaAccess === true, instance, instanceId };
  });
  const now = useNowAfterDeadlines(
    accounts.flatMap(({ provider, enabled }) => {
      const limits = provider?.usageLimits;
      return enabled && limits
        ? [
            Date.parse(limits.checkedAt) + quotaMaxAge,
            ...limits.windows.flatMap((item) => (item.resetsAt ? [Date.parse(item.resetsAt)] : [])),
          ]
        : [];
    }),
  );
  const rows = accounts.map(({ id, enabled, provider, instance }) => ({
    id,
    enabled,
    instance,
    ...quotaSummary(id, provider, enabled, connected, now),
  }));

  async function toggle(id: QuotaProvider, checked: boolean) {
    const account = accounts.find((item) => item.id === id);
    if (busy || !account?.instance || account.instance.driver !== id) return;
    setBusy(true);
    const result = await save({
      operation: "upsert",
      instanceId: account.instanceId,
      instance: { ...account.instance, quotaAccess: checked },
    });
    setError(result._tag === "Failure" ? "无法保存，请重试" : "");
    setBusy(false);
  }

  async function refresh() {
    if (busy) return;
    setBusy(true);
    const results = await Promise.all(
      accounts
        .filter((item) => item.enabled)
        .map(({ instanceId }) =>
          request({ environmentId, input: { instanceId, limitsOnly: true, fresh: true } }),
        ),
    );
    setError(results.some((result) => result._tag === "Failure") ? "刷新失败，请重试" : "");
    setBusy(false);
  }

  if (!settings || !accounts.some(({ instance }) => instance?.quotaAccess !== undefined))
    return null;
  return (
    <section data-desk-quota aria-label="剩余额度" className={styles.quota}>
      <button
        className={styles.heading}
        aria-label={expanded ? "收起剩余额度详情" : "查看剩余额度详情"}
        aria-expanded={expanded}
        aria-controls={detailsId}
        onClick={() => setExpanded(!expanded)}
      >
        <span>
          剩余额度 <ChevronDown size={15} />
        </span>
        {!expanded &&
          rows.some(({ groups }) =>
            groups.some(({ windows }) =>
              windows.some((item) => item.period === "5 小时" || item.period === "每周"),
            ),
          ) && (
            <>
              <span>5 小时</span>
              <span>每周</span>
            </>
          )}
      </button>
      <div id={detailsId} className={styles.body} data-expanded={expanded}>
        {rows.map(({ id, enabled, instance, groups, checkedAt, status }) => (
          <div key={id} data-quota-provider={id} className={styles.account}>
            <div className={styles.row}>
              <span>
                <Mark kind={id === "codex" ? "codex" : "agy"} bare />
                {names[id]}
              </span>
              {expanded ? (
                <div className={styles.status}>
                  <Switch
                    aria-label={`读取 ${names[id]} 额度`}
                    checked={enabled}
                    disabled={busy || !canSave || !connected || instance?.driver !== id}
                    onCheckedChange={(checked) => void toggle(id, checked)}
                  />
                </div>
              ) : status ? (
                <span className={styles.status}>{status}</span>
              ) : groups.length === 1 && groups[0] ? (
                <Summary windows={groups[0].windows} />
              ) : null}
            </div>
            {expanded && (
              <p>{status || (checkedAt !== undefined && `${time.format(checkedAt)} 更新`)}</p>
            )}
            {groups.map(({ name, windows }) =>
              expanded ? (
                <div key={name}>
                  {name && <h4>{name}</h4>}
                  {windows.map((item) => (
                    <Detail key={item.id} item={item} />
                  ))}
                </div>
              ) : (
                groups.length > 1 &&
                name && (
                  <div key={name} className={styles.group}>
                    <span>{name}</span>
                    <Summary windows={windows} />
                  </div>
                )
              ),
            )}
          </div>
        ))}
        {expanded && (
          <div className={styles.actions}>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void refresh()}
              disabled={busy || !connected || !canRefresh || !rows.some((row) => row.enabled)}
            >
              <RefreshCw />
              {busy ? "处理中…" : "刷新额度"}
            </Button>
            {error && <p role="alert">{error}</p>}
            <p>同账号助手共享额度。仅查询套餐，不读取对话历史。</p>
          </div>
        )}
      </div>
    </section>
  );
}
