type DisplayCitation = {title:string; quote:string; page?:number; chunkIndex:number};

function shortQuote(value:string, maximum = 90) {
  const text = value.replace(/\s+/gu," ").trim();
  if (text.length <= maximum) return text;
  const boundary = text.lastIndexOf(" ",maximum-1);
  return text.slice(0,boundary > maximum*0.65 ? boundary : maximum-1).trimEnd() + "…";
}

function escapeMarkdown(value:string) {
  return value.replace(/([\\`*_{}[\]()<>#!|~])/gu,"\\$1");
}

export function formatKnowledgeChatAnswer(answer:string, citations:DisplayCitation[]) {
  const sources = citations.map(item => {
    const where = item.page ? "page " + item.page : "passage " + (item.chunkIndex+1);
    return "**" + escapeMarkdown(item.title) + " · " + where + "**\n\n“" +
      escapeMarkdown(shortQuote(item.quote)) + "”";
  });
  return answer.trim() + "\n\n> [!NOTE] **Source**\n>\n> " + sources.join("\n>\n> ");
}
