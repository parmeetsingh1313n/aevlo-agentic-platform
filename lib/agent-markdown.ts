import type { Element, ElementContent, Root } from "hast";

/** Annotate parsed prose, never split the raw Markdown or the model's history. */
export function rehypeAgentWords() {
  return (tree: Root) => {
    let index = 0;
    const blocks = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote"]);
    function visit(parent: Root | Element) {
      const start = index;
      const children: ElementContent[] = [];
      for (const child of parent.children) {
        if (child.type === "doctype") continue;
        if (child.type === "text") {
          for (const value of child.value.split(/(\s+)/u).filter(Boolean)) {
            children.push(/^\s+$/u.test(value) ? { type: "text", value } : {
              type: "element", tagName: "span", properties: { "data-reveal-word": index++ },
              children: [{ type: "text", value }],
            });
          }
        } else {
          if (child.type === "element") {
            // Code and tabular data appear as complete units with their whitespace intact.
            if (["pre", "code", "table", "hr"].includes(child.tagName)) child.properties["data-reveal-word"] = index++;
            else visit(child);
          }
          children.push(child);
        }
      }
      parent.children = children;
      if (parent.type === "element" && blocks.has(parent.tagName) && index > start) parent.properties["data-reveal-start"] = start;
    }
    visit(tree);
  };
}

/** Bound presentation time even for a reply at the maximum allowed length. */
export function agentWordInterval(words: number): number {
  return Math.min(28, 4000 / Math.max(1, words - 1));
}
