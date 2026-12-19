import { AntigravityIcon, OpenAI } from "../components/Icons";
export const products = {
  gemini: {
    name: "Gemini",
    purpose: "官网聊天",
    tone: "bg-blue-50 text-blue-600 dark:bg-blue-950 dark:text-blue-300",
  },
  agy: {
    name: "Antigravity",
    purpose: "辅助开发",
    tone: "bg-violet-50 text-violet-700 dark:bg-violet-950 dark:text-violet-300",
  },
  codex: {
    name: "Codex",
    purpose: "编程与调试",
    tone: "bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
  },
};
export type Product = keyof typeof products;
export function Mark({ kind, small = false }: { kind: Product; small?: boolean }) {
  const size = small ? "size-4" : "size-6";
  return (
    <span
      className={
        "inline-grid shrink-0 place-items-center " +
        (small ? "size-7 rounded-lg " : "size-11 rounded-2xl ") +
        products[kind].tone
      }
    >
      {kind === "gemini" ? (
        <svg viewBox="0 0 24 24" fill="currentColor" className={size}>
          <path d="M12 0C13.5 8 16 10.5 24 12C16 13.5 13.5 16 12 24C10.5 16 8 13.5 0 12C8 10.5 10.5 8 12 0Z" />
        </svg>
      ) : kind === "agy" ? (
        <AntigravityIcon className={size} />
      ) : (
        <OpenAI className={size} />
      )}
    </span>
  );
}
