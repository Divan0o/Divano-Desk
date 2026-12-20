import { Avatar } from "./Avatar";
import type { Face } from "./profiles";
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
  face,
  small = false,
  bare = false,
}: {
  kind: Product;
  face?: Face | undefined;
  small?: boolean;
  bare?: boolean;
}) {
  const identity = face ?? (kind === "agy" ? "tide" : kind === "api" ? "iris" : "fern");
  return (
    <span
      aria-hidden="true"
      className={styles.mark}
      data-size={bare ? "bare" : small ? "small" : "normal"}
      data-character={identity}
    >
      <Avatar face={identity} size={bare ? 22 : small ? 34 : 44} />
    </span>
  );
}
