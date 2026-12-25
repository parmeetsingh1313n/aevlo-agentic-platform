import type { LandingSampleId } from "./landing-samples";
import styles from "./profile-avatar.module.css";

export type ProfileId = LandingSampleId | "research" | "watcher";

export const profileNames = { morning: "Pip", weekly: "Rue", research: "Scout", watcher: "Kit" };

const portraits = {
  morning: { paper: "#ffddae", ink: "#ed784b", shape: <>{Array.from({ length: 10 }, (_, i) =>
    <ellipse key={i} cx="32" cy="21" rx="8" ry="14" transform={`rotate(${i * 36} 32 32)`} />)}</> },
  weekly: { paper: "#dce5cd", ink: "#84ac80", shape: <path d="M32 15C44-1 66 22 50 32C66 47 43 65 32 50C20 65-2 45 14 32C-2 19 21-1 32 15Z" /> },
  research: { paper: "#d4e0e1", ink: "#84a7b1", shape: <path d="M7 36C7 23 18 8 32 8s25 15 25 28v14q0 7-7 4l-6-3-9 4q-3 2-6 0l-9-4-6 3q-7 3-7-4Z" /> },
  watcher: { paper: "#fae8bf", ink: "#eab458", shape: <path d="M8 32Q9 3 22 15Q32 10 42 15Q55 3 56 32C56 47 46 55 32 55S8 47 8 32" /> },
};

export function ProfileAvatar({ id, size = 44 }: { id: ProfileId; size?: number }) {
  const { paper, ink, shape } = portraits[id];
  return (
    <svg className={styles.portrait} width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <rect width="64" height="64" rx="21" fill={paper} />
      <g fill={ink}>{shape}</g>
      <g className={styles.eyes}>
        {[25, 39].map(x => <g key={x}>
          <ellipse cx={x} cy="31" rx="6.6" ry="9.4" fill="#fffdf2" />
          <ellipse cx={x + 1.5} cy="32" rx="3.15" ry="5" fill="#21241f" />
          <circle cx={x + 2} cy="30" r="1" fill="#fffdf2" />
        </g>)}
        {id === "research" && <path d="M16 31a9 10 0 1 0 18 0a9 10 0 1 0-18 0m18 0a9 10 0 1 0 18 0a9 10 0 1 0-18 0" fill="none" stroke="#21241f" strokeWidth="1.6" transform="translate(-2)" />}
      </g>
      <path d="M29 42q3 3 6 0" stroke="#21241f" strokeWidth="1.7" strokeLinecap="round" fill="none" />
    </svg>
  );
}
