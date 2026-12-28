import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateConfig } from "./validate.mjs";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const configPath = resolve(rootDir, "config.json");
const FETCH_TIMEOUT_MS = 15_000;

async function fetchJson(url, headers = {}) {
  const response = await fetch(url, {
    headers: {
      "User-Agent": "x2x3studio-agent-config-sync",
      Accept: "application/json",
      ...headers,
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} fetching ${url}`);
  }
  return response.json();
}

async function getNpmLatestVersion(pkg) {
  const encoded = encodeURIComponent(pkg);
  const data = await fetchJson(
    `https://registry.npmjs.org/${encoded}/latest`,
  );
  if (typeof data.version !== "string" || !data.version) {
    throw new Error(`Missing version in npm response for ${pkg}`);
  }
  return data.version;
}

async function getLatestClaudeCodeAction() {
  const ghHeaders = {
    Accept: "application/vnd.github+json",
    ...(process.env.GITHUB_TOKEN
      ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` }
      : {}),
  };

  const release = await fetchJson(
    "https://api.github.com/repos/anthropics/claude-code-action/releases/latest",
    ghHeaders,
  );
  const tag = release.tag_name;
  if (typeof tag !== "string" || !tag) {
    throw new Error("Missing tag_name from claude-code-action latest release");
  }

  let ref = await fetchJson(
    `https://api.github.com/repos/anthropics/claude-code-action/git/ref/tags/${encodeURIComponent(tag)}`,
    ghHeaders,
  );
  let objectType = ref.object?.type;
  let sha = ref.object?.sha;

  while (objectType === "tag") {
    const tagObj = await fetchJson(
      `https://api.github.com/repos/anthropics/claude-code-action/git/tags/${sha}`,
      ghHeaders,
    );
    objectType = tagObj.object?.type;
    sha = tagObj.object?.sha;
  }

  if (objectType !== "commit" || typeof sha !== "string") {
    throw new Error(
      `Could not resolve commit SHA for claude-code-action tag ${tag}`,
    );
  }

  return { tag, sha };
}

const current = JSON.parse(readFileSync(configPath, "utf8"));
const [claudeCode, claudeAgentSdk, claudeCodeAction] = await Promise.all([
  getNpmLatestVersion("@anthropic-ai/claude-code"),
  getNpmLatestVersion("@anthropic-ai/claude-agent-sdk"),
  getLatestClaudeCodeAction(),
]);

const nextVersions = {
  claudeCode,
  claudeAgentSdk,
  claudeCodeAction,
};

const changed =
  current.versions?.claudeCode !== nextVersions.claudeCode ||
  current.versions?.claudeAgentSdk !== nextVersions.claudeAgentSdk ||
  current.versions?.claudeCodeAction?.tag !== nextVersions.claudeCodeAction.tag ||
  current.versions?.claudeCodeAction?.sha !== nextVersions.claudeCodeAction.sha;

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
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `claude_agent_sdk=${claudeAgentSdk}\n`,
    "utf8",
  );
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `claude_code_action_tag=${claudeCodeAction.tag}\n`,
    "utf8",
  );
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `claude_code_action_sha=${claudeCodeAction.sha}\n`,
    "utf8",
  );
}
