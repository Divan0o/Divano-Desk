/* oxlint-disable t3code/no-untranslated-copy -- Local model handoff confirmation. */
import { BookmarkCheck } from "lucide-react";
import { type MemoryPlan } from "@t3tools/client-runtime/divano/memory";
import a from "./memory.module.css";
export function MemoryChoices({
  plan,
  name,
  change,
  pending,
}: {
  plan: MemoryPlan;
  name: string;
  change: (value: MemoryPlan) => void;
  pending: boolean;
}) {
  const { shelf, route, selected, confirmed } = plan;
  const switched = !shelf.notes.some((n) => n.route === route);
  const approval = selected.some((id) => shelf.notes.some((n) => n.id === id && n.route !== route));
  return (
    <section
      className={a.choices}
      data-memory-preview
      data-approved={confirmed}
      aria-label={name + "的记忆预览"}
    >
      <div className={a.heading}>
        <BookmarkCheck size={16} />
        助手记忆 ·{" "}
        {confirmed ? (selected.length ? "带入 " + selected.length + " 条" : "本次不带") : "待确认"}
      </div>
      {(switched || approval) && (
        <p>
          {confirmed
            ? selected.length
              ? "已确认。以后默认带给此模型。"
              : "没有记忆随这条消息发出。"
            : "模型已变化，请重新选择要带入的记忆。"}
        </p>
      )}
      <div className={a.options}>
        {shelf.notes.map((note, i) => (
          <label key={note.id}>
            <input
              type="checkbox"
              aria-label={"带入 " + name + " 的第 " + (i + 1) + " 条记忆"}
              checked={selected.includes(note.id)}
              disabled={pending}
              onChange={(e) => {
                if (!e.nativeEvent.isTrusted) return;
                const next = e.target.checked
                  ? [...selected, note.id]
                  : selected.filter((id) => id !== note.id);
                const confirm =
                  !switched && !shelf.notes.some((n) => next.includes(n.id) && n.route !== route);
                change({ ...plan, selected: next, confirmed: confirm });
              }}
            />
            <span>{note.text}</span>
          </label>
        ))}
      </div>
      <div className={a.decisions}>
        {!confirmed && (
          <button
            type="button"
            disabled={pending}
            onClick={(e) => {
              if (e.isTrusted) change({ ...plan, confirmed: true, selected: [] });
            }}
          >
            这次不带
          </button>
        )}
        {!confirmed && (
          <button
            type="button"
            data-confirm-memory
            disabled={pending || !selected.length}
            onClick={(e) => {
              if (e.isTrusted) change({ ...plan, confirmed: true });
            }}
          >
            确认带入所选
          </button>
        )}
        {confirmed && selected.length > 0 && (
          <button
            type="button"
            disabled={pending}
            onClick={() => change({ ...plan, confirmed: true, selected: [] })}
          >
            这次不带
          </button>
        )}
      </div>
    </section>
  );
}
