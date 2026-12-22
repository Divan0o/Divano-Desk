import { Avatar, type Mood } from "./Avatar";
import type { Portrait } from "@t3tools/client-runtime/divano/profiles";
import type { Member } from "@t3tools/client-runtime/divano/team";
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
  mood = "idle",
  small = false,
  bare = false,
  beat,
  thread,
}: {
  kind: Product;
  face?: Portrait | undefined;
  mood?: Mood;
  beat?: number;
  thread?: string | undefined;
  small?: boolean;
  bare?: boolean;
}) {
  const identity = face ?? (kind === "agy" ? "tide" : kind === "api" ? "iris" : "fern");
  return (
    <span
      aria-hidden="true"
      className={styles.mark}
      data-size={bare ? "bare" : small ? "small" : "normal"}
      data-character={typeof identity === "string" ? identity : identity.face}
    >
      <Avatar
        face={identity}
        size={bare ? 22 : small ? 34 : 44}
        mood={mood}
        beat={beat}
        thread={thread}
      />
    </span>
  );
}
