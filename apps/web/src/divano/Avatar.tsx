/* oxlint-disable t3code/no-untranslated-copy -- Sine desktop portrait controls. */
import { useEffect, useRef, useId } from "react";
import type { Mood } from "@t3tools/client-runtime/divano/presence";
import {
  faces,
  look,
  waves,
  type Face,
  type Portrait,
  type Wave,
} from "@t3tools/client-runtime/divano/profiles";
import a from "./avatar.module.css";

export { look };
export type { Mood } from "@t3tools/client-runtime/divano/presence";

const inks: Record<Face, [string, string, string]> = {
  fern: ["青绿", "#b0ff93", "#183923"],
  tide: ["海蓝", "#9fd4ff", "#142e4d"],
  ember: ["暖橙", "#ffb17d", "#4d291e"],
  iris: ["浅紫", "#dbb6ff", "#362553"],
  honey: ["琥珀", "#ffe476", "#493a15"],
  berry: ["蔷薇", "#ffa3c6", "#492033"],
};
const shapes: Record<Wave, [string, string]> = {
  sine: ["正弦波", "M15 50 C21 38 24 28 32.5 28 C41 28 44 38 50 50 S59 72 67.5 72 S79 62 85 50"],
  rounded: ["圆角矩形波", "M15 50 Q16 29 25 29 H39 C55 29 45 71 61 71 H75 Q84 71 85 50"],
  triangle: ["三角波", "M15 50 L32.5 28 L67.5 72 L85 50"],
  saw: ["锯齿波", "M15 50 L50 27 V73 L85 50"],
  square: ["方波", "M15 68 H32.5 V32 H67.5 V68 H85"],
  pulse: ["脉冲波", "M15 68 H42 V32 H58 V68 H85"],
};

export function Avatar({
  face: input,
  size = 36,
  mood = "idle",
  beat = 0,
  thread,
}: {
  face: Face | Portrait;
  size?: number;
  mood?: Mood;
  beat?: number | undefined;
  thread?: string | undefined;
}) {
  const uid = useId().replace(/[^A-Za-z0-9_-]/gu, "");
  const { face, wave } = typeof input === "string" ? look({ id: input, face: input }) : input;
  const trace = useRef<SVGPathElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only native completion events trigger an action sweep on the corresponding live card
  useEffect(() => {
    const path = trace.current;
    if (!thread || !path || mood !== "running") return;
    let animation: Animation | undefined;
    function finish(event: Event) {
      if (
        (event as CustomEvent).detail !== thread ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches
      )
        return;
      animation?.cancel();
      animation = path?.animate(
        [
          { strokeDashoffset: "13", opacity: 0 },
          { strokeDashoffset: "-44", opacity: 1 },
          { strokeDashoffset: "-100", opacity: 0 },
        ],
        { duration: 630, easing: "ease-out" },
      );
    }
    window.addEventListener("sine:computer-beat", finish);
    return () => {
      animation?.cancel();
      window.removeEventListener("sine:computer-beat", finish);
    };
  }, [thread, mood]);
  const [, color, base] = inks[face];
  const path = shapes[wave][1];
  const weight = size <= 25 ? 7.4 : size < 55 ? 6.6 : 5;
  return (
    <svg
      className={a.avatar}
      aria-hidden="true"
      viewBox="0 0 100 100"
      width={size}
      height={size}
      data-avatar={face}
      data-wave={wave}
      data-mood={mood}
    >
      <defs>
        <radialGradient id={uid} cx=".39" cy=".27" r=".82">
          <stop stopColor={base} />
          <stop offset="1" stopColor="var(--signal-rim)" />
        </radialGradient>
      </defs>
      <circle
        cx="50"
        cy="50"
        r="49"
        fill={"url(#" + uid + ")"}
        stroke={color}
        strokeOpacity=".24"
        strokeWidth="2"
      />
      <g className={a.signal} strokeLinecap="round" strokeLinejoin="round" fill="none">
        {mood === "running" && (
          <path d={path} stroke={color} strokeWidth={weight * 2.2} opacity=".13" />
        )}
        <path d={path} stroke={color} strokeWidth={weight} />
        {mood === "running" && (
          <path
            className={a.sweep}
            ref={trace}
            data-action-wave={!!thread}
            d={path}
            pathLength="100"
            stroke="var(--signal-trace)"
            strokeWidth={weight * 0.84}
          />
        )}
      </g>
      {mood === "running" && beat > 0 && (
        <circle
          className={a.beat}
          key={Math.ceil(beat / 48)}
          cx="50"
          cy="50"
          r="46"
          stroke={color}
          strokeWidth="4"
          fill="none"
        />
      )}
      {mood === "waiting" && (
        <g data-pause>
          <circle cx="83" cy="82" r="20" fill={color} stroke="var(--signal-rim)" strokeWidth="3" />
          <path
            d="M77 73v18 M89 73v18"
            stroke="var(--signal-rim)"
            strokeLinecap="round"
            strokeWidth="6"
          />
        </g>
      )}
    </svg>
  );
}

export function PortraitPicker({
  value,
  locked,
  change,
}: {
  value: Portrait;
  locked: boolean;
  change: (next: Portrait) => void;
}) {
  const { face, wave } = value;
  const label = inks[face][0] + " · " + shapes[wave][0];
  return (
    <div className={a.picker} data-locked={locked}>
      <Avatar face={value} size={locked ? 46 : 72} mood={locked ? "idle" : "running"} />
      {locked ? (
        <strong>{label} · 已固定</strong>
      ) : (
        <div className={a.customize}>
          <div className={a.options} role="group" aria-label="选择波形">
            {waves.map((item) => (
              <button
                key={item}
                type="button"
                aria-label={shapes[item][0]}
                aria-pressed={wave === item}
                onClick={() => change({ face, wave: item })}
              >
                <svg width="32" height="25" viewBox="8 19 84 62" aria-hidden="true">
                  <path
                    d={shapes[item][1]}
                    fill="none"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="6.5"
                  />
                </svg>
              </button>
            ))}
          </div>
          <div className={a.options} role="group" aria-label="选择颜色">
            {faces.map((item) => (
              <button
                key={item}
                type="button"
                aria-label={inks[item][0]}
                aria-pressed={face === item}
                onClick={() => change({ face: item, wave })}
              >
                <i style={{ background: inks[item][1] }} />
              </button>
            ))}
          </div>
          <div className={a.fixedNote} role="status">
            {label}，保存后固定
          </div>
        </div>
      )}
    </div>
  );
}
