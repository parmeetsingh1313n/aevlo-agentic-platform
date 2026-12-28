import type { Element, Root } from "hast";

/** Read GitHub alert markers from parsed quotes only, before splitting prose into words. */
export function rehypeAgentCallouts() {
  return (tree: Root) => {
    for (const quote of tree.children) {
      if (quote.type !== "element" || quote.tagName !== "blockquote") continue;
      const paragraph = quote.children.find((child): child is Element => child.type === "element");
      const first = paragraph?.children[0];
      if (paragraph?.tagName !== "p" || first?.type !== "text") continue;
      const marker = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\s+|$)/i.exec(first.value);
      if (!marker) continue;
      quote.properties["data-callout"] = marker[1].toLowerCase();
      first.value = first.value.slice(marker[0].length);
      if (!first.value) paragraph.children.shift();
      if (paragraph.children[0]?.type === "element" && paragraph.children[0].tagName === "br") {
        paragraph.children.shift();
      }
      if (!paragraph.children.length) quote.children.splice(quote.children.indexOf(paragraph), 1);
    }
  };
}
