/** Restore table row boundaries from summaries written before Markdown
 * whitespace was preserved. Normal prose is returned unchanged. */
export function restoreBrowserSummaryMarkdown(value: string): string {
  if (!value.includes("|")) return value;
  return value
    .replace(/\s+\|\s*(?=(?:subject|course|module)\s*\|)/i, "\n\n| ")
    .replace(/\|\s+(?=\|)/g, "|\n");
}
