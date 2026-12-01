import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const preloader = resolve(root, "scripts/development-env.cjs");
const placeholderSecret = "your-random-secret-key-at-least-32-chars-long";
const placeholderProvider = "your-github-oauth-client-id";
const fixtureKeys = ["NEXTAUTH_SECRET", "GITHUB_CLIENT_ID", "NEXT_PUBLIC_APP_URL", "AUTH_FIXTURE_SUFFIX", "DATABASE_URL"];
const inspection = "console.log(JSON.stringify(Object.fromEntries(" +
  JSON.stringify(fixtureKeys) + ".map(key => [key, process.env[key] ?? null]))));";

async function fixture(t, files) {
  const directory = await mkdtemp(resolve(tmpdir(), "aevlo-development-env-test-"));
  t.after(async () => {
    assert.equal(dirname(directory), resolve(tmpdir()));
    assert.ok(basename(directory).startsWith("aevlo-development-env-test-"));
    await rm(directory, { recursive: true, force: true });
  });
  await Promise.all(Object.entries(files).map(([name, contents]) =>
    writeFile(resolve(directory, name), contents)));
  return directory;
}

function inspect(directory, overrides = {}) {
  const environment = { ...process.env, NODE_ENV: "development" };
  for (const key of [...fixtureKeys, "__NEXT_PROCESSED_ENV"]) delete environment[key];
  Object.assign(environment, overrides);
  const output = execFileSync(process.execPath, ["--require", preloader, "-e", inspection], {
    cwd: directory,
    env: environment,
    encoding: "utf8",
  });
  return JSON.parse(output.trim());
}

test("development preload replaces inherited scaffold placeholders with local auth settings", async (t) => {
  const directory = await fixture(t, {
    ".env.example": `NEXTAUTH_SECRET=${placeholderSecret}\nGITHUB_CLIENT_ID=${placeholderProvider}\n`,
    ".env.local": "NEXTAUTH_SECRET=private-local-secret-fixture\nGITHUB_CLIENT_ID=local-provider-fixture\n",
  });
  const settings = inspect(directory, {
    NEXTAUTH_SECRET: placeholderSecret,
    GITHUB_CLIENT_ID: placeholderProvider,
    __NEXT_PROCESSED_ENV: "true",
  });
  assert.equal(settings.NEXTAUTH_SECRET, "private-local-secret-fixture");
  assert.equal(settings.GITHUB_CLIENT_ID, "local-provider-fixture");
});

test("development preload preserves deliberate nonplaceholder shell overrides", async (t) => {
  const directory = await fixture(t, {
    ".env.example": `NEXTAUTH_SECRET=${placeholderSecret}\nGITHUB_CLIENT_ID=${placeholderProvider}\n`,
    ".env.local": "NEXTAUTH_SECRET=private-local-secret-fixture\nGITHUB_CLIENT_ID=local-provider-fixture\n",
  });
  const settings = inspect(directory, {
    NEXTAUTH_SECRET: "deliberate-shell-secret-fixture",
    GITHUB_CLIENT_ID: "deliberate-shell-provider-fixture",
  });
  assert.equal(settings.NEXTAUTH_SECRET, "deliberate-shell-secret-fixture");
  assert.equal(settings.GITHUB_CLIENT_ID, "deliberate-shell-provider-fixture");
});

test("database tooling replaces an inherited example URL before Drizzle loads its config and preserves real shell overrides", async (t) => {
  const placeholder = "postgresql://postgres:your_password@localhost:5432/your_database";
  const privateFixture = "postgresql://fixture:fixture@fixture.invalid:5432/local_fixture";
  const shellFixture = "postgresql://fixture:fixture@shell.invalid:5432/shell_fixture";
  const directory = await fixture(t, {
    ".env.example": `DATABASE_URL=${placeholder}\n`,
    ".env.local": `DATABASE_URL=${privateFixture}\n`,
  });
  assert.equal(inspect(directory, { DATABASE_URL: placeholder }).DATABASE_URL, privateFixture);
  assert.equal(inspect(directory, { DATABASE_URL: shellFixture }).DATABASE_URL, shellFixture);
});

test("development preload retires the old shared fallback only when a local replacement exists", async (t) => {
  const directory = await fixture(t, {
    ".env.example": `NEXTAUTH_SECRET=${placeholderSecret}\n`,
    ".env.local": "NEXTAUTH_SECRET=private-local-secret-fixture\n",
  });
  assert.equal(inspect(directory, {
    NEXTAUTH_SECRET: "default-development-secret-change-in-env",
  }).NEXTAUTH_SECRET, "private-local-secret-fixture");
});

test("development preload respects Next.js file precedence and variable expansion", async (t) => {
  const directory = await fixture(t, {
    ".env.example": `NEXTAUTH_SECRET=${placeholderSecret}\nGITHUB_CLIENT_ID=${placeholderProvider}\n`,
    ".env": "NEXTAUTH_SECRET=base-secret-fixture\nGITHUB_CLIENT_ID=base-provider-fixture\n",
    ".env.development": "NEXTAUTH_SECRET=development-secret-fixture\n",
    ".env.local": "NEXTAUTH_SECRET=local-secret-fixture\nGITHUB_CLIENT_ID=local-provider-fixture\n",
    ".env.development.local": "AUTH_FIXTURE_SUFFIX=expanded-fixture\nNEXTAUTH_SECRET=preferred-${AUTH_FIXTURE_SUFFIX}\n",
  });
  const settings = inspect(directory, { NEXTAUTH_SECRET: placeholderSecret, GITHUB_CLIENT_ID: placeholderProvider });
  assert.equal(settings.NEXTAUTH_SECRET, "preferred-expanded-fixture");
  assert.equal(settings.GITHUB_CLIENT_ID, "local-provider-fixture");
});

test("development preload matches quoted scaffold values without changing local quoted values", async (t) => {
  const directory = await fixture(t, {
    ".env.example": `NEXTAUTH_SECRET="${placeholderSecret}"\nGITHUB_CLIENT_ID='${placeholderProvider}'\n`,
    ".env.local": "NEXTAUTH_SECRET='quoted-local-secret-fixture'\nGITHUB_CLIENT_ID=\"quoted-local-provider-fixture\"\n",
  });
  const settings = inspect(directory, { NEXTAUTH_SECRET: placeholderSecret, GITHUB_CLIENT_ID: placeholderProvider });
  assert.equal(settings.NEXTAUTH_SECRET, "quoted-local-secret-fixture");
  assert.equal(settings.GITHUB_CLIENT_ID, "quoted-local-provider-fixture");
});

test("development preload preserves placeholders that have no file-backed replacement", async (t) => {
  const directory = await fixture(t, {
    ".env.example": `NEXTAUTH_SECRET=${placeholderSecret}\nGITHUB_CLIENT_ID=${placeholderProvider}\n`,
    ".env.local": "NEXT_PUBLIC_APP_URL=http://localhost:4000\n",
  });
  const settings = inspect(directory, { NEXTAUTH_SECRET: placeholderSecret, GITHUB_CLIENT_ID: placeholderProvider });
  assert.equal(settings.NEXTAUTH_SECRET, placeholderSecret);
  assert.equal(settings.GITHUB_CLIENT_ID, placeholderProvider);
});

test("development preload reuses the same private secret across starts without rewriting configuration", async (t) => {
  const contents = "# Preserve this private fixture file.\nNEXTAUTH_SECRET=stable-local-secret-fixture\n";
  const directory = await fixture(t, {
    ".env.example": `NEXTAUTH_SECRET=${placeholderSecret}\n`,
    ".env.local": contents,
  });
  const inherited = { NEXTAUTH_SECRET: placeholderSecret };
  assert.equal(inspect(directory, inherited).NEXTAUTH_SECRET, "stable-local-secret-fixture");
  assert.equal(inspect(directory, inherited).NEXTAUTH_SECRET, "stable-local-secret-fixture");
  assert.equal(await readFile(resolve(directory, ".env.local"), "utf8"), contents);
});

for (const mode of ["production", "test"]) {
  test(`development preload leaves the ${mode} environment intact`, async (t) => {
    const directory = await fixture(t, {
      ".env.example": `NEXTAUTH_SECRET=${placeholderSecret}\n`,
      ".env.local": "NEXTAUTH_SECRET=private-local-secret-fixture\nNEXT_PUBLIC_APP_URL=http://localhost:4000\n",
      [`.env.${mode}.local`]: "NEXTAUTH_SECRET=mode-file-secret-fixture\n",
    });
    const settings = inspect(directory, { NODE_ENV: mode, NEXTAUTH_SECRET: placeholderSecret });
    assert.equal(settings.NEXTAUTH_SECRET, placeholderSecret);
    assert.equal(settings.NEXT_PUBLIC_APP_URL, null, "The development preloader must not load files in another mode.");
  });
}
