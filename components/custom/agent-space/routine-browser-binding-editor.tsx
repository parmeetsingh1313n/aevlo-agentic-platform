"use client";

import { useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import type { RoutineBrowser } from "@/lib/agent-routine";
import { routineBrowserBindingSchema } from "@/lib/routine-browser-binding";
import editorStyles from "./routine-schedule-editor.module.css";
import styles from "./routine-browser-binding-editor.module.css";

type Binding = NonNullable<RoutineBrowser["binding"]>;
type BindingInput = NonNullable<Binding["inputs"]>[number];

export function RoutineBrowserBindingEditor({ binding, disabled, onChange }: {
  binding?: Binding; disabled: boolean; onChange: (binding?: Binding) => void;
}) {
  const fieldId = useId();
  const preference = useRef<Binding>(binding ?? { websiteUrl: "", scope: "", confirmation: { text: "" } });
  const validation = binding ? routineBrowserBindingSchema.safeParse(binding) : undefined;
  const issues = validation && !validation.success ? validation.error.issues : [];
  const invalid = (...path: Array<string | number>) => issues.some((issue) => path.every((part, index) => issue.path[index] === part));
  const messages = issues.map((issue) => {
    const labels: Record<string, string> = { websiteUrl: "Target website", scope: "Authorized operation scope", "confirmation.text": "Required confirmation text", "confirmation.url": "Exact confirmation URL", allowedOrigins: "Additional allowed origins", inputs: "Routine inputs" };
    const path = issue.path.map(String).join(".");
    const label = issue.path[0] === "inputs" && typeof issue.path[1] === "number"
      ? `Input ${issue.path[1] + 1} ${issue.path[2] === "value" ? "fixed value" : String(issue.path[2] ?? "")}`.trim()
      : labels[path] ?? labels[String(issue.path[0])];
    return label ? `${label}: ${issue.message}` : issue.message;
  });
  const errorId = `${fieldId}-errors`;
  const update = (next: Binding) => { preference.current = next; onChange(next); };
  const inputs = binding?.inputs ?? [];
  const updateInput = (index: number, next: BindingInput) => update({ ...binding!, inputs: inputs.map((input, position) => position === index ? next : input) });

  return <div className={styles.editor}>
    <label className={styles.toggle}>
      <input type="checkbox" checked={Boolean(binding)} disabled={disabled} onChange={(event) => onChange(event.target.checked ? preference.current : undefined)} />
      <span>Bind to a website</span>
    </label>
    <p className={editorStyles.hint}>Optional. Set the website, permitted work and confirmation required for each run.</p>
    {binding && <fieldset className={styles.fields} disabled={disabled}>
      <legend>Website binding</legend>
      <div className={editorStyles.fields}>
        <label className={editorStyles.wide}><span>Target website</span>
          <input type="url" value={binding.websiteUrl} maxLength={2048} placeholder="https://example.com/work" autoComplete="off" spellCheck={false}
            aria-invalid={invalid("websiteUrl")} aria-describedby={invalid("websiteUrl") ? errorId : undefined}
            onChange={(event) => update({ ...binding, websiteUrl: event.target.value })} />
        </label>
        <label className={editorStyles.wide}><span>Authorized operation scope</span>
          <textarea rows={3} value={binding.scope} maxLength={2000} placeholder="Describe the website actions this routine may perform."
            aria-invalid={invalid("scope")} aria-describedby={invalid("scope") ? errorId : undefined}
            onChange={(event) => update({ ...binding, scope: event.target.value })} />
        </label>
        <label className={editorStyles.wide}><span>Required confirmation text</span>
          <input value={binding.confirmation.text} maxLength={1000} placeholder="Text that must appear on the page after completion"
            aria-invalid={invalid("confirmation", "text")} aria-describedby={invalid("confirmation", "text") ? errorId : undefined}
            onChange={(event) => update({ ...binding, confirmation: { ...binding.confirmation, text: event.target.value } })} />
        </label>
        <label className={editorStyles.wide}><span>Exact confirmation URL (optional)</span>
          <input type="url" value={binding.confirmation.url ?? ""} maxLength={2048} placeholder="https://example.com/work/complete" autoComplete="off" spellCheck={false}
            aria-invalid={invalid("confirmation", "url")} aria-describedby={invalid("confirmation", "url") ? errorId : undefined}
            onChange={(event) => {
              const confirmation = { ...binding.confirmation };
              if (event.target.value) confirmation.url = event.target.value;
              else delete confirmation.url;
              update({ ...binding, confirmation });
            }} />
        </label>
      </div>
      <p className={editorStyles.hint}>Confirmation is checked against the page after the website work. Navigation stays on the target origin{binding.allowedOrigins?.length ? " and these additional saved origins:" : "."}{binding.allowedOrigins?.length ? ` ${binding.allowedOrigins.join(", ")}` : ""}</p>
      <div className={styles.inputs}>
        <h5>Routine inputs <span>(optional)</span></h5>
        <p className={editorStyles.hint}>Use up to 16 unique names, such as report_date. Reference them in instructions as {"{{report_date}}"}. Scheduled date uses the reserved run date in the routine’s time zone.</p>
        {inputs.map((input, index) => <fieldset key={index} className={styles.row}>
          <legend>Input {index + 1}</legend>
          <div className={editorStyles.fields}>
            <label><span>Input {index + 1} name</span>
              <input value={input.name} maxLength={64} autoComplete="off" spellCheck={false} placeholder="report_date"
                aria-invalid={invalid("inputs", index, "name")} aria-describedby={invalid("inputs", index, "name") ? errorId : undefined}
                onChange={(event) => updateInput(index, { ...input, name: event.target.value })} />
            </label>
            <label><span>Input {index + 1} source</span>
              <select value={input.source} onChange={(event) => updateInput(index, event.target.value === "scheduled_date"
                ? { name: input.name, source: "scheduled_date" } : { name: input.name, source: "fixed", value: "" })}>
                <option value="fixed">Fixed value</option><option value="scheduled_date">Scheduled date</option>
              </select>
            </label>
            {input.source === "fixed" && <label className={editorStyles.wide}><span>Input {index + 1} fixed value</span>
              <input value={input.value ?? ""} maxLength={1000} autoComplete="off"
                aria-invalid={invalid("inputs", index, "value")} aria-describedby={invalid("inputs", index, "value") ? errorId : undefined}
                onChange={(event) => updateInput(index, { ...input, value: event.target.value })} />
            </label>}
          </div>
          <Button type="button" variant="ghost" className={styles.action} aria-label={`Remove input ${index + 1}`} disabled={disabled}
            onClick={() => update({ ...binding, inputs: inputs.filter((_, position) => position !== index) })}>Remove input</Button>
        </fieldset>)}
        <Button type="button" variant="outline" className={styles.action} disabled={disabled || inputs.length >= 16}
          onClick={() => update({ ...binding, inputs: [...inputs, { name: "", source: "fixed", value: "" }] })}>Add input</Button>
      </div>
      {issues.length > 0 && <div id={errorId} className={styles.errors} role="alert">
        {[...new Set(messages)].map((message) => <p key={message}>{message}</p>)}
      </div>}
    </fieldset>}
  </div>;
}
