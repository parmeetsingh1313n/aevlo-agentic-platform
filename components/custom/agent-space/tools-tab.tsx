"use client";

import { useState } from "react";
import { Search, RefreshCw, ExternalLink } from "lucide-react";
import { BrandLoader } from "@/components/brand-loader";
import { useLoadingCycle } from "@/hooks/use-loading-cycle";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAgentTools } from "@/hooks/use-agent-tools";
import { agentToolConnectionState } from "@/lib/agent-tool-readiness";
import { DisconnectToolDialog } from "./disconnect-tool-dialog";
import { IntegrationBrandIcon } from "./integration-brand-icon";

export function ToolsTab({ prefix, agentId }: { prefix: string; agentId?: string }) {
  const [search, setSearch] = useState("");
  const [manage, setManage] = useState(false);
  const { state, loading, refreshing, busy, error, authorization, refresh, change } = useAgentTools(agentId);
  const query = search.trim().toLowerCase();
  const ready = (tool: typeof state.tools[number]) => agentToolConnectionState({ slug: tool.slug, connected: tool.connected, status: tool.connectionStatus }) === "ready";
  const filtered = state.tools.filter((tool) => (manage ? tool.isActive || tool.enabled : tool.isActive && tool.enabled && ready(tool)) &&
    (tool.name + " " + tool.description + " " + tool.category).toLowerCase().includes(query));
  const unverified = state.tools.some((tool) => tool.isActive && tool.enabled && agentToolConnectionState({ slug: tool.slug, connected: tool.connected, status: tool.connectionStatus }) === "unavailable");
  const { visible, ref } = useLoadingCycle(loading && !state.tools.length);
  const disabled = Boolean(busy) || loading || visible;
  return <div className={visible ? "relative min-h-44" : undefined}>
    <div className="flex items-center justify-between gap-3">
      <h3 className="text-sm font-semibold">{manage ? "Manage integrations" : "Connected tools"}</h3>
      <Button type="button" variant="ghost" size="icon" className="size-11" aria-label="Refresh tool connections" disabled={disabled || refreshing} onClick={() => void refresh()}><RefreshCw size={15} aria-hidden="true" /></Button>
    </div>
    <p className="mt-1 text-xs leading-5 text-muted-foreground">{manage ? "Choose the services this agent can use. Connect your account to give it access." : "Apps currently connected and enabled for this agent."}</p>
    <Button type="button" variant="outline" className="mt-4 min-h-11 text-xs" aria-expanded={manage} aria-controls={prefix + "-tool-inventory"} disabled={!agentId || visible} onClick={() => { setManage(!manage); setSearch(""); }}>{manage ? "Back to connected tools" : "Manage integrations"}</Button>
    <div className="relative mt-4">
      <Label htmlFor={prefix + "-tool-search"} className="sr-only">Search tools</Label>
      <Search className="pointer-events-none absolute top-3 left-3 size-4 text-muted-foreground" aria-hidden="true" />
      <Input id={prefix + "-tool-search"} value={search} disabled={visible} onChange={(event) => setSearch(event.target.value)} placeholder="Find a tool…" maxLength={100} className="h-10 pl-9" />
    </div>
    {visible && <BrandLoader ref={ref} variant="cover" label="Loading your tools…" />}
    {!visible && <>
      {error && <p role="alert" className="mt-3 text-xs leading-5 text-destructive">{error}</p>}
      {state.connectionError && <p role="status" className="mt-3 text-xs leading-5 text-muted-foreground">{state.connectionError}</p>}
      {!loading && !error && !state.configured && agentId && <p className="mt-3 text-xs leading-5 text-muted-foreground">Connections need to be configured by your workspace administrator.</p>}
      {authorization && <div className="mt-4 border-t border-border pt-3 text-xs leading-5" role="status">
        <p>Authorize {authorization.name} in the new tab. If it didn’t open, use the link below. We’ll check the connection when you return.</p>
        <a href={authorization.url} target="_blank" rel="noopener noreferrer" aria-disabled={disabled || undefined} onClick={(event) => { if (disabled) event.preventDefault(); }} className="mt-2 inline-flex min-h-11 items-center gap-2 font-semibold text-primary underline underline-offset-4">Authorize {authorization.name}<ExternalLink size={13} aria-hidden="true" /></a>
        <p>If consent was canceled or the link expired, request a new link.</p>
        <Button type="button" variant="ghost" className="min-h-11 text-xs" disabled={disabled || !state.configured} onClick={() => void change(authorization.slug, "connect")}>Get a new authorization link</Button>
      </div>}
      <ul id={prefix + "-tool-inventory"} aria-label={manage ? "Available integrations" : "Connected tools"} className="mt-2 divide-y divide-border">
        {filtered.map((tool) => {
          const status = tool.connectionStatus === "UNKNOWN" ? "Connection status unavailable" : tool.connected ? tool.connectionStatus === "NO_AUTH" ? "Ready · No account needed" : "Connected" : "Not connected";
          return <li key={tool.slug} className="py-4" data-tools-tab-slug={tool.slug}>
            <div className="flex items-center gap-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted"><IntegrationBrandIcon slug={tool.slug} /></span>
              <div className="min-w-0 flex-1"><p className="text-[13px] font-medium">{tool.name}</p><p className="mt-0.5 text-xs leading-5 text-muted-foreground">{tool.description}</p></div>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 pl-12">
              {manage && <label className="flex min-h-11 cursor-pointer items-center gap-2 text-xs"><input type="checkbox" checked={tool.enabled} disabled={disabled || (!tool.isActive && !tool.enabled)} onChange={() => void change(tool.slug, "enable", !tool.enabled)} className="size-4 accent-primary" aria-label={"Enable " + tool.name + " for this agent"} />{!tool.isActive ? "Unavailable · Disable" : tool.enabled ? "Enabled" : "Use this tool"}</label>}
              {tool.enabled && <p role="status" className="text-xs text-muted-foreground">{busy?.slug === tool.slug ? "Working…" : status}</p>}
              {tool.connected ? tool.connectionStatus !== "NO_AUTH" && <DisconnectToolDialog name={tool.name} className="min-h-11 text-xs" disabled={disabled || !state.configured} onDisconnect={() => change(tool.slug, "disconnect")} /> : tool.enabled && tool.isActive && authorization?.slug !== tool.slug && <Button type="button" size="sm" variant="outline" disabled={disabled || !state.configured} onClick={() => void change(tool.slug, "connect")} className="min-h-11 text-xs">Connect {tool.name}</Button>}
            </div>
          </li>;
        })}
      </ul>
      {!loading && !error && !filtered.length && <p role="status" className="py-6 text-center text-xs leading-5 text-muted-foreground">{search ? "No tools match “" + search + "”." : !agentId ? "Save this agent before managing its tool connections." : manage ? "No tools are available yet." : unverified || state.connectionError ? "Connected tools could not be verified. Refresh or manage integrations to check access." : "No connected tools yet. Use Manage integrations to enable or connect an app."}</p>}
    </>}
    <p className="border-t border-border pt-3 text-xs leading-5 text-muted-foreground">Tool choices save immediately. Account connections are shared across your agents; each agent uses only its enabled services.</p>
  </div>;
}
