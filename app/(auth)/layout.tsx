import type { ReactNode } from "react";
import { AuthShell } from "@/components/auth/auth-shell";

// Keep the lake and theme controls mounted when switching account modes.
export default function AuthLayout({ children }: { children: ReactNode }) {
  return <AuthShell>{children}</AuthShell>;
}
