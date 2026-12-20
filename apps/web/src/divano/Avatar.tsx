import { useId } from "react";
import { faceFor, type Face, type Assistant } from "./profiles";
import a from "./avatar.module.css";

const colors: Record<Face, [string, string, string, string]> = {
  fern: ["#bdffdd", "#50dca8", "#149b78", "#073c37"],
  tide: ["#c1e7ff", "#79bbfa", "#507bd0", "#162e54"],
  ember: ["#ffe6b3", "#ff9967", "#e66f43", "#592824"],
  iris: ["#eadfff", "#b69bfa", "#896ad3", "#35235f"],
  honey: ["#fff2a9", "#ffd665", "#eba532", "#493214"],
  berry: ["#ffe0ec", "#ff9db6", "#de688f", "#5d233c"],
};
export const faceNames: Record<Face, string> = {
  fern: "青芽",
  tide: "海潮",
  ember: "小橘",
  iris: "铃兰",
  honey: "蜜糖",
  berry: "莓果",
};
export type Mood = "idle" | "running" | "waiting" | "error" | "done";
export function look(person: Pick<Assistant, "id" | "face">): Face {
  return person.face ?? faceFor(person.id);
}

// The silhouette belongs to the assistant. Changing the model never changes it.
export function Avatar({
  face,
  size = 36,
  mood = "idle",
}: {
  face: Face;
  size?: number;
  mood?: Mood;
}) {
  const uid = useId().replace(/[^A-Za-z0-9_-]/gu, "");
  const [high, mid, low, ink] = colors[face];
  const fill = "url(#" + uid + ")";
  return (
    <svg
      className={a.avatar}
      aria-hidden="true"
      viewBox="0 0 112 112"
      width={size}
      height={size}
      data-avatar={face}
      data-mood={mood}
    >
      <defs>
        <radialGradient id={uid} cx=".31" cy=".11" r=".98">
          <stop stopColor={high} />
          <stop offset=".58" stopColor={mid} />
          <stop offset="1" stopColor={low} />
        </radialGradient>
      </defs>
      <g className={a.head}>
        {face === "fern" && (
          <g className={a.sprout}>
            <path d="M53 35Q56 8 79 8Q80 29 53 35" fill={low} />
            <path d="M54 32Q29 32 27 15Q51 11 54 32" fill={mid} />
            <path d="M56 27Q62 13 76 11Q73 21 56 27" fill={mid} />
          </g>
        )}
        {face === "tide" && (
          <path
            fill={fill}
            d="M33 41C33 28 24 23 15 18Q16 5 36 14Q46 19 48 31Q55 7 79 9Q66 21 70 33Z"
          />
        )}
        {face === "iris" && (
          <g fill={fill}>
            <ellipse cx="38" cy="28" rx="13" ry="25" transform="rotate(-15 38 28)" />
            <ellipse cx="75" cy="28" rx="13" ry="25" transform="rotate(21 75 28)" />
          </g>
        )}
        {face === "ember" && (
          <path fill={fill} d="M13 60L15 18Q16 11 23 15L52 34H62L89 15Q96 10 97 19L100 64Z" />
        )}
        {face === "berry" && (
          <g fill={fill}>
            <circle cx="26" cy="34" r="19" />
            <circle cx="86" cy="34" r="19" />
          </g>
        )}
        {face === "honey" && (
          <g stroke={low} strokeWidth="6" strokeLinecap="round">
            <path d="M41 34L33 16M71 34L79 16" />
            <g fill={high}>
              <circle cx="31" cy="14" r="6" />
              <circle cx="81" cy="14" r="6" />
            </g>
          </g>
        )}
        <path
          fill={fill}
          d="M6 72C6 43 26 26 56 26C86 26 106 44 106 72C106 96 84 104 56 104C28 104 6 96 6 72Z"
        />
        <path
          d="M19 51Q28 35 49 34"
          stroke="var(--color-white)"
          opacity=".46"
          strokeWidth="4"
          fill="none"
          strokeLinecap="round"
        />
        <g fill={ink} stroke={ink} strokeWidth="6" strokeLinecap="round" className={a.eyes}>
          {mood === "done" ? (
            <path d="M31 69Q37 55 44 69 M68 69Q75 55 81 69" fill="none" />
          ) : mood === "running" ? (
            <path d="M31 65H43M69 65H81" />
          ) : (
            <g strokeWidth="0">
              {[37, 75].map((x) => (
                <g key={x}>
                  <rect
                    x={x - 6}
                    y={mood === "waiting" ? 51 : 55}
                    width="12"
                    height={mood === "waiting" ? 26 : 21}
                    rx="6"
                  />
                  <circle cx={x + 1.5} cy="60" r="2" fill="var(--color-white)" opacity=".84" />
                </g>
              ))}
            </g>
          )}
          {mood === "error" ? (
            <path d="M51 81Q56 74 61 81" fill="none" strokeWidth="4.2" />
          ) : mood === "waiting" ? (
            <circle cx="56" cy="77" r="3" strokeWidth="1" />
          ) : (
            <path d="M50 75Q56 83 62 75" strokeWidth="4" fill="none" />
          )}
        </g>
        <g fill={high} opacity=".66">
          <ellipse cx="24" cy="79" rx="7" ry="4" />
          <ellipse cx="88" cy="79" rx="7" ry="4" />
        </g>
      </g>
    </svg>
  );
}
