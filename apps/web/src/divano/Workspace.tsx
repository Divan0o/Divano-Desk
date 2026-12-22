/* oxlint-disable t3code/no-untranslated-copy -- Chinese workspace selector. */
import { useEffect, useState } from "react";
import { ChevronDown, Folder, FolderPlus } from "lucide-react";
import { useScratchProject } from "../hooks/useScratchProject";
import { usePrimaryEnvironmentId } from "../state/environments";
import { useProjects } from "../state/entities";
import { openCommandPalette } from "../commandPaletteBus";
import { listenForRoomProject } from "./projectChoice";
import { HintButton } from "./HintButton";
import styles from "./team.module.css";

export function useWorkspace(initial = "") {
  const env = usePrimaryEnvironmentId();
  const all = useProjects().filter((p) => p.environmentId === env && !p.archivedAt);
  const projects = all.filter((p) => !p.isScratch);
  const scratch = useScratchProject();
  const [target, select] = useState(initial);
  const current = projects.find((p) => p.id === target);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- receive the project selected in the existing T3 folder picker
  useEffect(() => listenForRoomProject(env, select), [env, select]);
  async function resolve() {
    if (!env) throw new Error("本机服务尚未连接，请稍后重试。");
    const project = target ? current : await scratch.openScratchProject(env);
    if (!project || project.environmentId !== env) throw new Error("找不到这个项目，请重新选择。");
    return project;
  }
  return { env, all, projects, select, current, target, resolve };
}

export function ProjectPicker({
  workspace,
  disabled,
}: {
  workspace: ReturnType<typeof useWorkspace>;
  disabled: boolean;
}) {
  const { target, current, select, projects } = workspace;
  return (
    <div className={styles.project}>
      <label aria-description={current?.workspaceRoot ?? "每位助手使用独立的临时目录"}>
        <Folder size={18} />
        <select
          aria-label="开发项目"
          value={target}
          disabled={disabled}
          onChange={(e) => select(e.target.value)}
        >
          <option value="">临时工作区</option>
          {target && !current && <option value={target}>核对项目…</option>}
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>
        <ChevronDown size={15} />
      </label>
      <HintButton
        aria-label="添加项目"
        hint="添加本机项目"
        disabled={disabled}
        onClick={() => openCommandPalette({ open: "add-project" })}
      >
        <FolderPlus size={19} />
      </HintButton>
    </div>
  );
}
