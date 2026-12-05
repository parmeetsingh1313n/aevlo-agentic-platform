import Image from "next/image";
import { Wrench } from "lucide-react";
import { cn } from "@/lib/utils";
import styles from "./integration-brand-icon.module.css";

const brandAssets = {
  gmail: "/integrations/gmail.svg",
  slack: "/integrations/slack.svg",
  googlecalendar: "/integrations/googlecalendar.svg",
  googledocs: "/integrations/googledocs.svg",
  notion: "/integrations/notion.svg",
  reddit: "/integrations/reddit.svg",
} as const;

export function IntegrationBrandIcon({ slug, size = 22, className }: { slug: string; size?: number; className?: string }) {
  const brand = slug.toLowerCase();
  const asset = brandAssets[brand as keyof typeof brandAssets];

  return (
    <span className={cn(styles.icon, className)} style={{ width: size, height: size }} aria-hidden="true" data-integration-brand={brand}>
      {brand === "github" ? <>
        <Image src="/integrations/github-light.svg" alt="" width={size} height={size} className={styles.light} unoptimized />
        <Image src="/integrations/github-dark.svg" alt="" width={size} height={size} className={styles.dark} unoptimized />
      </> : asset ? <Image src={asset} alt="" width={size} height={size} unoptimized /> : <Wrench size={size} />}
    </span>
  );
}
