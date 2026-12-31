// A request for the contents of a document has no topic to match against its text.
const sourceWords = new Set("pdf pdfs doc docs document documents file files upload uploaded attached पीडीएफ फ़ाइल फाइल दस्तावेज".split(" "));
const contextWords = new Set((
  "what whats is are s does do can could you tell give please this these that those my the a an of there " +
  "kya hai hain iss ye yeh us ke ka ki mujhe iska karo क्या है हैं इस के इसका"
).split(" "));
const overviewWords = new Set((
  "show explain describe read about in inside on present written mentioned contain contains " +
  "content contents information details include includes included overview summary summarize summarise " +
  "mein me mai andar likha likhi batao btao में अंदर लिखा बताओ सारांश"
).split(" "));

export function documentOverview(question: string): "pdf" | "all" | null {
  const words = question.normalize("NFKC").toLowerCase().match(/[\p{L}\p{M}\p{N}_-]+/gu) ?? [];
  if (!words.some(word => sourceWords.has(word))) return null;
  if (!words.some(word => overviewWords.has(word))) return null;
  if (words.some(word => !sourceWords.has(word) && !contextWords.has(word) && !overviewWords.has(word))) return null;
  return words.some(word => /^(?:pdfs?|पीडीएफ)$/u.test(word)) ? "pdf" : "all";
}
