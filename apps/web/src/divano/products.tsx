import { Cable } from "lucide-react";
import { AntigravityIcon, OpenAI } from "../components/Icons";
import type { Member } from "./team";
import styles from "./team.module.css";

export const products = {
  api: { name: "第三方 API", member: "api" },
  agy: { name: "Antigravity", member: "antigravity" },
  codex: { name: "Codex", member: "codex" },
} as const;
export type Product = keyof typeof products;
export const iconFor = (id: Member): Product => (id === "antigravity" ? "agy" : id);

export function Mark({
  kind,
  small = false,
  bare = false,
}: {
  kind: Product;
  small?: boolean;
  bare?: boolean;
}) {
  const Icon = kind === "agy" ? AntigravityIcon : kind === "api" ? Cable : OpenAI;
  return (
    <span
      aria-hidden="true"
      className={styles.mark}
      data-size={bare ? "bare" : small ? "small" : "normal"}
      data-icon={kind}
    >
      <Icon className="size-full" />
    </span>
  );
}
