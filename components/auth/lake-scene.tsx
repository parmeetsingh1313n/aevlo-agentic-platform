import styles from "./lake-scene.module.css";
import { NightSky } from "./night-sky";

const birds = [
  [0, 28, 0.7],
  [34, 14, 1],
  [59, 40, 0.56],
  [92, 30, 0.84],
  [125, 49, 0.55],
];

function Flock() {
  return (
    <svg className={styles.flock} viewBox="0 0 150 60">
      {birds.map(([x, y, scale], i) => (
        <g key={x} transform={`translate(${x} ${y}) scale(${scale})`}>
          <path
            className={styles.wings}
            style={{ animationDelay: `-${i * 0.47}s` }}
            d="M0 0Q7 -1 12 5Q16 -1 24 0Q16 1 12 8Q7 1 0 0"
          />
        </g>
      ))}
    </svg>
  );
}

function Sailboat() {
  return (
    <svg className={styles.boat} viewBox="0 0 84 94">
      <g className={styles.hull}>
        <path stroke="#503c30" strokeWidth="1.2" d="M46 2v61" />
        <path fill="#c8562f" d="M45 3l-13 2 13 3z" />
        <path fill="#fff4ce" d="M44 9Q29 28 16 54L44 56Z" />
        <path fill="#ed7542" d="M48 15 69 53 48 56Z" />
        <path fill="#ffbd78" d="M48 15Q55 34 48 56L54 55Z" />
        <path fill="#be5d38" d="M9 57Q40 61 77 56L73 60 13 61Z" />
        <path fill="#352f2c" d="M11 60Q42 63 75 58L63 66H20Z" />
      </g>
      <g className={styles.reflection}>
        <path stroke="#463e39" strokeWidth="2" d="M6 67h65m-48 3h42m-41 3h21" />
        <path stroke="#ffefcc" strokeWidth="2" d="M21 76h21m-13 4h10m-2 3h10m-8 4h3" />
        <path stroke="#e77449" strokeWidth="2" d="M49 75h10m-13 4h6m1 3h3" />
      </g>
    </svg>
  );
}

export function LakeScene() {
  return (
    <div aria-hidden="true" className={styles.scene}>
      <div className={styles.landscape}>
        <div className={styles.sun} />
        <NightSky>
          <div className={styles.moon} />
          <div className={styles.shootingStar} />
          <div className={styles.stars} />
        </NightSky>
        <Flock />
        <svg className={styles.water} viewBox="0 0 200 160" fill="none" stroke="currentColor" strokeLinecap="round">
          <path d="M86 8h23m-52 34h18m22 26h31m-6 25h16m-66 12h38m-53 21h24m44 14h17" />
          <path d="M70 17h32m7 16h25m-85 26h9m26 15h24m-92 21h18m49 24h24m-3 23h20" />
          <path d="M107 11h12m-40 14h32m13 30h26m-92 25h24m18 15h29m12 15h12m-78 39h22" />
        </svg>
        <Sailboat />
      </div>
    </div>
  );
}
