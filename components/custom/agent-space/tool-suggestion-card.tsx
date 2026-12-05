"use client";

import { useId } from "react";
import { Check, ExternalLink, LoaderCircle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ToolSuggestion } from "@/lib/agent-routine";
import { INITIAL_TOOL_CATALOG } from "@/lib/tool-catalog";
import { useAgentTools } from "@/hooks/use-agent-tools";
import { agentToolConnectionState } from "@/lib/agent-tool-readiness";
import { DisconnectToolDialog } from "./disconnect-tool-dialog";
import { IntegrationBrandIcon } from "./integration-brand-icon";
import styles from "./tool-suggestion-card.module.css";

type Props = { agentId: string; tool: ToolSuggestion; disabled?: boolean };

export function ToolSuggestionCard({ agentId, tool, disabled = false }: Props) {
  const headingId = useId();
  const { state, loading, refreshing, busy, error, authorization, refresh, change } = useAgentTools(agentId);
  const current = state.tools.find((item) => item.slug === tool.slug);
  const catalog = INITIAL_TOOL_CATALOG.find((item) => item.slug === tool.slug);
  const name = current?.name ?? catalog?.name ?? tool.name;
  const blocked = disabled || loading || Boolean(busy);
  const pending = authorization?.slug === tool.slug ? authorization : null;
  const action = busy?.slug === tool.slug ? busy.action : "";
  const noAccountNeeded = current?.connectionStatus === "NO_AUTH";
  const connected = current ? agentToolConnectionState({ slug: current.slug, connected: current.connected, status: current.connectionStatus }) === "ready" : false;
  const reason = !loading && current?.isActive && connected
    ? noAccountNeeded ? current.enabled ? `${name} is ready for this agent. No account connection is needed.` : `${name} is ready without an account connection. Enable it for this agent to use it.`
      : current.enabled ? `${name} is connected and ready for this agent.` : `Your ${name} account is connected. Enable it for this agent to use it.`
    : tool.reason;
  const status = action === "disconnect" ? "Disconnecting…" : loading ? "Loading connection…" : !current ? "Status unavailable" :
    !current.isActive ? "Unavailable" : !current.enabled ? "Not enabled" : connected ? noAccountNeeded ? "Ready · No account needed" : "Enabled · Connected" :
    current.connectionStatus === "UNKNOWN" ? "Enabled · Connection status unavailable" : "Enabled · Not connected";
  return (
    <section className={styles.card} aria-labelledby={headingId} data-agent-tool-slug={tool.slug}>
      <div className={styles.heading}>
        <IntegrationBrandIcon slug={tool.slug} className={styles.brandIcon} />
        <div><h3 id={headingId}>{name}</h3><p className={styles.description}>{current?.description ?? catalog?.description ?? tool.description}</p></div>
        <Button type="button" variant="ghost" size="icon" className={styles.refresh} aria-label={`Refresh ${name} connection`} disabled={blocked || refreshing} onClick={() => void refresh()}><RefreshCw size={15} aria-hidden="true" /></Button>
      </div>
      <p className={styles.reason}>{reason}</p>
      <div className={styles.footer}>
        <p className={styles.status} role="status">{loading || action ? <LoaderCircle size={14} className={styles.spinner} aria-hidden="true" /> : connected && current?.enabled ? <Check size={14} aria-hidden="true" /> : null}{status}</p>
        {current?.isActive && !current.enabled && <Button type="button" variant="outline" className={styles.action} disabled={blocked} onClick={() => void change(tool.slug, "enable")}>{action === "enable" ? "Enabling…" : `Enable ${name}`}</Button>}
        {current?.isActive && current.enabled && !connected && !pending && <Button type="button" variant="outline" className={styles.action} disabled={blocked || !state.configured} onClick={() => void change(tool.slug, "connect")}>{action === "connect" ? "Connecting…" : `Connect ${name}`}</Button>}
        {connected && !noAccountNeeded && <DisconnectToolDialog name={name} className={styles.action} disabled={blocked || !state.configured} onDisconnect={() => change(tool.slug, "disconnect")} />}
      </div>
      {!loading && current?.enabled && !current.connected && !state.configured && <p className={styles.notice}>Connections need to be configured by your workspace administrator.</p>}
      {state.connectionError && <p className={styles.notice}>{state.connectionError}</p>}
      {pending && <div className={styles.authorization}>
        <p>Authorize your account in the new tab. If it didn’t open, use the link below. We’ll check the connection when you return.</p>
        <a href={pending.url} target="_blank" rel="noopener noreferrer" aria-disabled={blocked || undefined} className={styles.authorizationLink} onClick={(event) => { if (blocked) event.preventDefault(); }}>Authorize {name}<ExternalLink size={14} aria-hidden="true" /></a>
        <p>If consent was canceled or the link expired, request a new link.</p>
        <Button type="button" variant="ghost" className={styles.action} disabled={blocked || !state.configured} onClick={() => void change(tool.slug, "connect")}>Get a new authorization link</Button>
      </div>}
      {error && <p className={styles.error} role="alert">{error}</p>}
    </section>
  );
}
