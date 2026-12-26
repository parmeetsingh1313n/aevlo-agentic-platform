import { BrandMarkPaths } from "@/components/brand";
import type { Ref } from "react";
import styles from "./brand-loader.module.css";

// Center the visible folds (15.55, 15) within the mark's original 32-unit square.
const viewBox = "-0.45 -1 32 32";

export function LoadingMark() {
  return (
    <svg className={styles.mark} viewBox={viewBox} aria-hidden="true">
      <g className={styles.guide}><BrandMarkPaths /></g>
      <g className={styles.folds}><BrandMarkPaths /></g>
      <g className={styles.sheen}><BrandMarkPaths /></g>
    </svg>
  );
}

export function BrandLoader({ label, variant, ref }: {
  label: string;
  variant: "screen" | "cover";
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <div ref={ref} className={styles[variant]} role="status" data-brand-loader={variant}>
      <span className={styles.label}>{label}</span>
      <LoadingMark />
    </div>
  );
}
