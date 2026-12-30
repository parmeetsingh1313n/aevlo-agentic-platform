import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const dir = fileURLToPath(new URL("./.local/minilm-v1/", import.meta.url));
const base = "https://huggingface.co/Xenova/paraphrase-multilingual-MiniLM-L12-v2/resolve/2c4055b12046f11709e9df2c122e59ffbdc2f900/";
const hash = data => createHash("sha256").update(data).digest("hex");
await mkdir(dir, {recursive:true});
for (const [name, expected] of [
  ["tokenizer.json","b60b6b43406a48bf3638526314f3d232d97058bc93472ff2de930d43686fa441"],
  ["onnx/model_quantized.onnx","66fc00f5f29afcaff34092e1bdd20008ca3918265a82fb9695a551e510cc4ebc"],
]) {
  const file = resolve(dir, name.split("/").at(-1));
  const previous = await readFile(file).catch(e => { if (e.code !== "ENOENT") throw e; });
  if (previous && hash(previous) === expected) continue;
  const response = await fetch(base+name,{signal:AbortSignal.timeout(300000)});
  if (!response.ok) throw new Error("Model download failed with HTTP " + response.status);
  const data = Buffer.from(await response.arrayBuffer());
  if (hash(data) !== expected) throw new Error("Local model checksum mismatch.");
  await writeFile(file+".partial",data);
  await rename(file+".partial",file);
  console.log("Verified",name);
}
console.log("Multilingual MiniLM is ready.");
