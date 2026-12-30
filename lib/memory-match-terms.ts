// Drop conversational scaffolding, not arbitrary short words (e.g. Goa,
// UK). Only a narrow set of equivalent spellings is folded automatically.
const filler = new Set((
  "a an and as at be by do for from has have in is it my of on that the this to with " +
  "i im me mine we our you your user users they their them please always would should want wants " +
  "like likes prefer prefers preference preferred use uses using speak write answer answers " +
  "reply replies respond response responses language live lives based " +
  "mujhe mera meri mere main mujko ko hai hain ho mein mai me hamesha pasand dena karo karna jawab " +
  "मैं मुझे मेरी मेरा मेरे को है हैं में हमेशा पसंद करना देना दो जवाब"
).split(" "));
const equivalents = new Map([
  ["हिंदी", "hindi"], ["हिन्दी", "hindi"], ["अंग्रेज़ी", "english"], ["अंग्रेजी", "english"],
  ["concise", "brief"], ["short", "brief"], ["summaries", "summary"], ["tables", "table"],
  ["colour", "color"], ["favourite", "favorite"],
]);
export function memoryWords(value: string) {
  return (value.normalize("NFKC").toLowerCase().replace(/\p{Cf}/gu, "").match(/[\p{L}\p{M}\p{N}]+/gu) ?? [])
    .map(word => equivalents.get(word) ?? word);
}

/** Shared with the confirmation preview so it describes the server rule. */
export function memoryMatchTerms(phrase: string) {
  const tokens = memoryWords(phrase);
  const key = tokens.filter(token => !filler.has(token));
  return [...new Set(key.length ? key : tokens)];
}
