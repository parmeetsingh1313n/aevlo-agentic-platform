#!/usr/bin/env node

/**
 * Export the current presentation as one offline, email-ready HTML file.
 *
 * Run from the repository with: node scripts/export-presentation.mjs
 * The app and its route remain unchanged. Installed build dependencies are used
 * locally; this exporter never downloads assets or reads environment secrets.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import postcss from "postcss";
import tailwindcss from "@tailwindcss/postcss";
import ts from "typescript";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputPath = path.join(projectRoot, "output", "aevlo-presentation.html");
const globalStylesPath = path.join(projectRoot, "app", "globals.css");
const fontsDefinitionPath = path.join(projectRoot, "app", "fonts.ts");

// Read the app's declarative font configuration without executing app modules.
function literalValue(node) {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (ts.isArrayLiteralExpression(node)) return node.elements.map(literalValue);
  if (ts.isObjectLiteralExpression(node)) {
    return Object.fromEntries(node.properties.map((property) => {
      if (!ts.isPropertyAssignment(property)) {
        throw new Error("Font configuration must use literal object properties.");
      }
      const key = ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)
        ? property.name.text : null;
      if (!key) throw new Error("Unsupported font configuration property.");
      return [key, literalValue(property.initializer)];
    }));
  }
  throw new Error(`Unsupported font configuration value: ${node.getText()}`);
}

function fontDefinitions(source) {
  const tree = ts.createSourceFile(fontsDefinitionPath, source, ts.ScriptTarget.Latest, true);
  const definitions = [];
  for (const statement of tree.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      const call = declaration.initializer;
      if (!call || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression)
        || call.expression.text !== "localFont") continue;
      if (!ts.isIdentifier(declaration.name) || call.arguments.length !== 1) {
        throw new Error("Unsupported localFont declaration in app/fonts.ts.");
      }
      definitions.push({ name: declaration.name.text, ...literalValue(call.arguments[0]) });
    }
  }
  if (!definitions.length) throw new Error("No local fonts found in app/fonts.ts.");
  return definitions;
}

async function embeddedFonts(definitions) {
  const faces = [];
  const variables = [];
  let assetBytes = 0;
  let faceCount = 0;
  const formats = {
    ".ttf": ["font/ttf", "truetype"],
    ".otf": ["font/otf", "opentype"],
    ".woff": ["font/woff", "woff"],
    ".woff2": ["font/woff2", "woff2"],
  };
  for (const definition of definitions) {
    if (!/^--[\w-]+$/.test(definition.variable ?? "")) {
      throw new Error(`A CSS variable is required for local font ${definition.name}.`);
    }
    const family = `AevloStandalone_${definition.name}`;
    const sources = typeof definition.src === "string"
      ? [{ path: definition.src }] : definition.src;
    if (!Array.isArray(sources) || !sources.length) {
      throw new Error(`No sources found for local font ${definition.name}.`);
    }
    for (const source of sources) {
      const assetPath = path.resolve(path.dirname(fontsDefinitionPath), source.path);
      const relative = path.relative(projectRoot, assetPath);
      if (relative.startsWith("..") || path.isAbsolute(relative)) {
        throw new Error(`Font asset must belong to the project: ${source.path}`);
      }
      const format = formats[path.extname(assetPath).toLowerCase()];
      if (!format) throw new Error(`Unsupported embedded font format: ${assetPath}`);
      const bytes = await readFile(assetPath);
      assetBytes += bytes.length;
      faceCount += 1;
      faces.push(`@font-face{font-family:${JSON.stringify(family)};src:url("data:${format[0]};base64,${bytes.toString("base64")}") format("${format[1]}");font-weight:${source.weight ?? definition.weight ?? "400"};font-style:${source.style ?? definition.style ?? "normal"};font-display:${definition.display ?? "swap"}}`);
    }
    variables.push(`${definition.variable}:${JSON.stringify(family)}`);
  }
  return { css: `${faces.join("\n")}\n:root{${variables.join(";")}}`, assetBytes, faceCount };
}

// Native anchors work under file://. The app-home logo replays this file's cover.
const linkShim = `
import { forwardRef } from "react";
export default forwardRef(function StandaloneLink({
  href, as, replace, scroll, shallow, prefetch, locale, legacyBehavior, passHref,
  onNavigate, onClick, ...props
}, ref) {
  const original = typeof href === "string" ? href : href?.pathname || "";
  const destination = original === "/" ? "#cover" : original;
  function handleClick(event) {
    onClick?.(event);
    if (event.defaultPrevented) return;
    const plainClick = event.button === 0 && !event.metaKey && !event.ctrlKey
      && !event.shiftKey && !event.altKey && props.target !== "_blank";
    if (plainClick && onNavigate) {
      onNavigate({ preventDefault() { event.preventDefault(); } });
    }
  }
  return <a {...props} ref={ref} href={destination} onClick={handleClick} />;
});
`;

function escapeInlineScript(source) {
  return source.replace(/<\/script/gi, "<\\/script")
    .replace(/<!--/g, "\\x3c!--")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function escapeInlineStyle(source) {
  return source.replace(/<\/style/gi, "\\3c /style");
}

async function exportPresentation() {
  const globalSource = await readFile(globalStylesPath, "utf8");
  const fontSource = await readFile(fontsDefinitionPath, "utf8");
  const fonts = await embeddedFonts(fontDefinitions(fontSource));
  // Regeneration must not scan the previous export as application source.
  const processedGlobals = await postcss([
    tailwindcss({ base: projectRoot, optimize: true }),
  ]).process(`${globalSource}\n@source not "../output";\n`, {
    from: globalStylesPath,
    map: false,
  });

  const bundle = await esbuild.build({
    absWorkingDir: projectRoot,
    stdin: {
      contents: `
import "./app/globals.css";
import { createRoot } from "react-dom/client";
import { PresentationDeck } from "./components/presentation/presentation-deck";
createRoot(document.getElementById("presentation-root")).render(<PresentationDeck />);
`,
      loader: "tsx",
      resolveDir: projectRoot,
      sourcefile: "standalone-presentation-entry.tsx",
    },
    bundle: true,
    write: false,
    outfile: path.join(projectRoot, "output", "standalone-presentation.js"),
    format: "iife",
    platform: "browser",
    target: ["chrome109", "edge109", "firefox115", "safari16.4"],
    jsx: "automatic",
    minify: true,
    charset: "utf8",
    sourcemap: false,
    legalComments: "inline",
    metafile: true,
    define: { "process.env.NODE_ENV": '"production"' },
    loader: {
      ".module.css": "local-css",
      ".css": "css",
      ".svg": "dataurl",
      ".png": "dataurl",
      ".jpg": "dataurl",
      ".jpeg": "dataurl",
      ".gif": "dataurl",
      ".webp": "dataurl",
      ".avif": "dataurl",
      ".ttf": "dataurl",
      ".otf": "dataurl",
      ".woff": "dataurl",
      ".woff2": "dataurl",
    },
    plugins: [{
      name: "standalone-presentation",
      setup(build) {
        build.onResolve({ filter: /^next\/link$/ }, () => ({ path: "next/link", namespace: "offline-link" }));
        build.onLoad({ filter: /.*/, namespace: "offline-link" }, () => ({
          contents: linkShim, loader: "tsx", resolveDir: projectRoot,
        }));
        build.onLoad({ filter: /[\\/]app[\\/]globals\.css$/ }, () => ({
          contents: processedGlobals.css, loader: "css", resolveDir: path.dirname(globalStylesPath),
        }));
        build.onResolve({ filter: /^(?:https?:)?\/\// }, (args) => ({
          errors: [{ text: `An offline export cannot load a remote dependency: ${args.path}` }],
        }));
      },
    }],
    logLevel: "warning",
  });

  const javascript = bundle.outputFiles.find((file) => file.path.endsWith(".js"));
  const stylesheet = bundle.outputFiles.find((file) => file.path.endsWith(".css"));
  if (!javascript || !stylesheet || bundle.outputFiles.length !== 2) {
    throw new Error("Expected exactly one JavaScript bundle and one embedded stylesheet.");
  }
  for (const output of Object.values(bundle.metafile.outputs)) {
    if (output.imports.some((entry) => entry.external)) {
      throw new Error("The standalone bundle contains an external import.");
    }
  }
  const css = `${fonts.css}\n${stylesheet.text}`;
  for (const match of css.matchAll(/url\(\s*["']?([^\s"')]+)/gi)) {
    if (!match[1].startsWith("data:") && !match[1].startsWith("#")) {
      throw new Error(`The standalone stylesheet contains an unembedded URL: ${match[1]}`);
    }
  }
  if (/@import\b/i.test(css)) throw new Error("The standalone stylesheet contains an unresolved import.");

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="description" content="Team 16: Aevlo — AI Agentic Platform. A 20-slide academic presentation covering research, methodology, app workflow, technology, evaluation and IEEE references.">
<meta name="theme-color" content="#191c1a">
<title>Aevlo | Team 16 Academic Project Presentation</title>
<style>${escapeInlineStyle(css)}</style>
</head>
<body>
<div id="presentation-root"></div>
<noscript><main style="max-width:42rem;margin:10vh auto;padding:2rem"><h1>Aevlo — AI Agentic Platform</h1><p>This interactive Aevlo presentation needs JavaScript. Open this HTML file in a browser with JavaScript enabled to explore the slides, demos, and presenter notes. Everything is included in this file; an internet connection is not required.</p></main></noscript>
<script>${escapeInlineScript(javascript.text)}</script>
</body>
</html>
`;
  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, html, "utf8");
  const bytes = Buffer.byteLength(html);
  const sha256 = createHash("sha256").update(html).digest("hex");
  console.log(JSON.stringify({
    file: path.relative(projectRoot, outputPath).replaceAll("\\", "/"),
    bytes,
    megabytes: Number((bytes / 1024 / 1024).toFixed(2)),
    embeddedFontFaces: fonts.faceCount,
    fontAssetBytes: fonts.assetBytes,
    bundledInputs: Object.keys(bundle.metafile.inputs).length,
    sha256,
  }, null, 2));
}

await exportPresentation();
