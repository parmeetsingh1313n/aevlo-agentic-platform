"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Bot, Shuffle } from "lucide-react";
import { ScreenLoading } from "@/components/loading-layer";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { agentSpacePath, buildCreateAgentRequest } from "@/lib/agent-space";
import { getAgentAvatarUrl } from "@/lib/workspace-ui";
import { isAgentId, MAX_AGENT_DESCRIPTION_LENGTH, MAX_AGENT_NAME_LENGTH, type AgentFieldErrors } from "@/lib/agent-validation";
import { cacheAgentStarters } from "@/lib/agent-starters-client";
import { starterCreationError } from "@/lib/agent-starters";
import styles from "./create-agent-form.module.css";

const suggestions = [
  { label: "Research", name: "Research partner", description: "Research topics I give you, compare reliable sources, and link to the evidence behind each finding." },
  { label: "Inbox", name: "Inbox assistant", description: "Review messages in my connected inbox. Flag deadlines, group related requests and draft replies for me to review." },
  { label: "Web tasks", name: "Web assistant", description: "Visit websites I specify, check the information I request and report what changed. Ask before submitting a form." },
];

const motionQuery = "(prefers-reduced-motion: reduce)";
function subscribeMotionPreference(callback: () => void) {
  const query = window.matchMedia(motionQuery);
  query.addEventListener("change", callback);
  return () => query.removeEventListener("change", callback);
}
const getReducedMotion = () => window.matchMedia(motionQuery).matches;
const getServerReducedMotion = () => true;

export function CreateAgentForm() {
  const router = useRouter();
  const [avatarSeed, setAvatarSeed] = useState("aevlo");
  const [failedAvatarSeed, setFailedAvatarSeed] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [creating, setCreating] = useState(false);
  const [opening, startOpening] = useTransition();
  const saving = creating || opening;
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<AgentFieldErrors>({});
  const pending = useRef(false);
  const creationRequest = useRef<{ id: string; signature: string } | null>(null);
  const activeRequest = useRef<AbortController | null>(null);
  const reducedMotion = useSyncExternalStore(subscribeMotionPreference, getReducedMotion, getServerReducedMotion);

  useEffect(() => () => activeRequest.current?.abort(), []);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || opening) return;
    setError(null);
    setFieldErrors({});
    if (!name.trim()) { setFieldErrors({ name: "Enter an agent name." }); return; }

    const details = { name: name.trim(), description: description.trim(), agentImage: getAgentAvatarUrl(avatarSeed) };
    const signature = JSON.stringify(details);
    if (creationRequest.current?.signature !== signature) creationRequest.current = { id: crypto.randomUUID(), signature };
    const controller = new AbortController();
    activeRequest.current = controller;
    pending.current = true;
    setCreating(true);
    try {
      const response = await fetch("/api/agent", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildCreateAgentRequest({ agentId: creationRequest.current.id, ...details })), signal: controller.signal,
      });
      const result = await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (!response.ok) {
        if (response.status === 401) {
          router.push("/sign-in?callbackUrl=%2Fworkspace%2Fcreate-agent");
          return;
        }
        if (result?.fieldErrors && typeof result.fieldErrors === "object") {
          const fields: AgentFieldErrors = {};
          for (const key of ["name", "description", "agentImage", "agentId"] as const) {
            if (typeof result.fieldErrors[key] === "string") fields[key] = result.fieldErrors[key];
          }
          setFieldErrors(fields);
        }
        setError(typeof result?.error === "string" ? result.error : "We couldn’t save your agent. Please try again.");
        return;
      }
      if (!isAgentId(result?.agent?.agentId) || result.agent.agentId !== creationRequest.current.id) throw new Error("Invalid creation response");
      const destination = agentSpacePath(result.agent.agentId);
      if (!destination) throw new Error("Invalid creation response");
      if (!cacheAgentStarters(result.agent.agentId, details, result.starters)) {
        setError(starterCreationError);
        return;
      }
      startOpening(() => {
        router.push(destination);
        router.refresh();
      });
    } catch {
      if (!controller.signal.aborted) setError("Couldn’t reach the save service. Check your connection and try again.");
    } finally {
      pending.current = false;
      if (!controller.signal.aborted) setCreating(false);
    }
  }

  return (
    <section className={styles.create}>
      {saving && <ScreenLoading label="Creating your agent…" />}
      <header>
        <h1>Create new agent</h1>
        <p>Choose an avatar and tell your agent how to help.</p>
      </header>

      <form className={styles.details} aria-label="New agent details" aria-busy={saving} onSubmit={onSubmit}>
        <div className={styles.profile}>
          <div className={styles.avatar} aria-live="polite">
            {failedAvatarSeed === avatarSeed ? (
              <Bot className="size-16 text-primary" aria-label="Agent avatar unavailable" />
            ) : (
              <Image key={`${avatarSeed}-${reducedMotion}`} src={getAgentAvatarUrl(avatarSeed, !reducedMotion)}
                alt="Selected agent avatar" width={112} height={112} unoptimized
                className="size-full object-contain" onError={() => setFailedAvatarSeed(avatarSeed)} />
            )}
          </div>
          <div className={styles.previewName} aria-hidden="true">{name.trim() || "Your agent"}</div>
          <Button type="button" variant="outline" disabled={saving} className="h-10 gap-2 rounded-xl bg-card px-3 motion-reduce:transition-none"
            onClick={() => setAvatarSeed(crypto.randomUUID())}>
            <Shuffle size={15} aria-hidden="true" /> Shuffle avatar
          </Button>
          {failedAvatarSeed === avatarSeed && <p className="text-xs text-muted-foreground">Avatar couldn’t load. Shuffle to try again.</p>}
          {fieldErrors.agentImage && <p role="alert" className="text-xs text-destructive">{fieldErrors.agentImage}</p>}
        </div>

        <div className={styles.fields}>
          <div className="space-y-2">
            <Label htmlFor="agent-name">Agent name</Label>
            <Input id="agent-name" name="name" value={name} disabled={saving}
              onChange={(event) => { setName(event.target.value); setFieldErrors((fields) => ({ ...fields, name: undefined })); }}
              placeholder="Daily briefer" maxLength={MAX_AGENT_NAME_LENGTH} required autoComplete="off"
              aria-invalid={Boolean(fieldErrors.name)} aria-describedby={fieldErrors.name ? "agent-name-error" : undefined} className="h-11 bg-card px-3" />
            {fieldErrors.name && <p id="agent-name-error" role="alert" className="text-xs text-destructive">{fieldErrors.name}</p>}
          </div>
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Label htmlFor="agent-description">Instructions / Description</Label>
              <span className="text-xs text-muted-foreground">Optional</span>
            </div>
            <Textarea id="agent-description" name="description" value={description} disabled={saving}
              onChange={(event) => { setDescription(event.target.value); setFieldErrors((fields) => ({ ...fields, description: undefined })); }} maxLength={MAX_AGENT_DESCRIPTION_LENGTH}
              aria-invalid={Boolean(fieldErrors.description)} aria-describedby={fieldErrors.description ? "description-limit agent-description-error" : "description-limit"} className="min-h-28 resize-y bg-card px-3 py-3"
              placeholder="Summarize my calendar, highlight deadlines and suggest three priorities for the day." />
            <div className={styles.assist}>
              {!description && <div className={styles.suggestions} role="group" aria-label="Suggested agent instructions">
                <span>Try</span>
                {suggestions.map(item => <button type="button" key={item.label} disabled={saving} onClick={() => {
                  if (!name.trim()) setName(item.name);
                  setDescription(item.description);
                  setFieldErrors({});
                  document.getElementById("agent-description")?.focus();
                }}>{item.label}</button>)}
              </div>}
              <p id="description-limit" className="ml-auto text-right text-xs text-muted-foreground tabular-nums">{description.length} / {MAX_AGENT_DESCRIPTION_LENGTH}</p>
            </div>
            {fieldErrors.description && <p id="agent-description-error" role="alert" className="text-xs text-destructive">{fieldErrors.description}</p>}
          </div>
          <div className={styles.actions}>
            <Link href="/workspace" aria-disabled={saving} tabIndex={saving ? -1 : undefined}
              onClick={(event) => { if (saving) event.preventDefault(); }}
              className={cn(buttonVariants({ variant: "ghost", size: "lg" }), "h-11 rounded-xl px-4", saving && "pointer-events-none opacity-50")}>Cancel</Link>
            <Button type="submit" size="lg" className="h-11 gap-2 rounded-xl px-5 font-semibold" disabled={saving || !name.trim()}>
              {saving ? "Creating agent…" : "Create agent"}
              <ArrowRight size={16} aria-hidden="true" />
            </Button>
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>
      </form>
    </section>
  );
}
