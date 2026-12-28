import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateConfig } from "./validate.mjs";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const configPath = resolve(rootDir, "config.json");
const FETCH_TIMEOUT_MS = 15_000;

async function getNpmLatestVersion(pkg) {
  const encoded = encodeURIComponent(pkg);
  const url = `https://registry.npmjs.org/${encoded}/latest`;
  const response = await fetch(url, {
    headers: {
      "User-Agent": "x2x3studio-agent-config-sync",
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} fetching ${url}`);
  }
  const data = await response.json();
  if (typeof data.version !== "string" || !data.version) {
    throw new Error(`Missing version in npm response for ${pkg}`);
  }
  return data.version;
}

const current = JSON.parse(readFileSync(configPath, "utf8"));
const claudeCode = await getNpmLatestVersion("@anthropic-ai/claude-code");
const nextVersions = { claudeCode };
const changed = current.versions?.claudeCode !== claudeCode;

if (changed) {
  const updated = {
    ...current,
    versions: nextVersions,
  };
  const validation = validateConfig(updated);
  if (!validation.ok) {
    console.error("Synced config failed validation:");
    for (const err of validation.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  writeFileSync(configPath, `${JSON.stringify(updated, null, 2)}\n`, "utf8");
  console.log("Updated versions:", JSON.stringify(nextVersions));
} else {
  console.log("Versions already up to date:", JSON.stringify(nextVersions));
}

if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\n`, "utf8");
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `claude_code=${claudeCode}\n`,
    "utf8",
  );
}
