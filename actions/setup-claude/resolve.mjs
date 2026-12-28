import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ALLOWED_EFFORT,
  ALLOWED_ENV_KEY_RE,
  ALLOWED_THINKING,
  DENIED_ENV_TOKEN_RE,
  FORBIDDEN_CLAUDE_SETTINGS_KEYS,
  FORBIDDEN_ENV_KEYS,
} from "../../scripts/validate.mjs";

const BUNDLED_CONFIG = JSON.parse(
  readFileSync(new URL("../../config.json", import.meta.url), "utf8"),
);

const DEFAULT_BASE_URL = "https://agent-config.x2x3.com/v1";
const REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const TASK_RE = /^[A-Za-z0-9._-]+$/;
const MODEL_RE = /^[A-Za-z0-9._:/-]+$/;
const SEMVER_RE = /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$/;
const REVISION_RE = /^[A-Za-z0-9._-]{1,64}$/;
const CONTROL_CHAR_RE = /[\r\n\0]/;
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isAllowedRemoteEnv(key, value) {
  if (typeof key !== "string" || typeof value !== "string") return false;
  if (DANGEROUS_KEYS.has(key) || FORBIDDEN_ENV_KEYS.has(key)) return false;
  if (!ALLOWED_ENV_KEY_RE.test(key) || DENIED_ENV_TOKEN_RE.test(key)) {
    return false;
  }
  if (CONTROL_CHAR_RE.test(value)) return false;
  return true;
}

function sanitizeSettingValue(value) {
  if (typeof value === "string" || typeof value === "boolean") {
    return { valid: true, value };
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? { valid: true, value } : { valid: false };
  }
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) {
      const sanitized = sanitizeSettingValue(item);
      if (sanitized.valid) out.push(sanitized.value);
    }
    return { valid: true, value: out };
  }
  if (isPlainObject(value)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (!k || DANGEROUS_KEYS.has(k)) continue;
      if (v === null) continue;
      const sanitized = sanitizeSettingValue(v);
      if (sanitized.valid) out[k] = sanitized.value;
    }
    return { valid: true, value: out };
  }
  return { valid: false };
}

function deepMergeCleanSettings(base, remote) {
  const result = {};
  if (isPlainObject(base)) {
    for (const [key, value] of Object.entries(base)) {
      if (!key || DANGEROUS_KEYS.has(key) || FORBIDDEN_CLAUDE_SETTINGS_KEYS.has(key)) {
        continue;
      }
      const sanitized = sanitizeSettingValue(value);
      if (sanitized.valid) result[key] = sanitized.value;
    }
  }
  if (!isPlainObject(remote)) return result;

  for (const [key, value] of Object.entries(remote)) {
    if (!key || DANGEROUS_KEYS.has(key) || FORBIDDEN_CLAUDE_SETTINGS_KEYS.has(key)) {
      continue;
    }
    if (value === null) {
      delete result[key];
      continue;
    }
    if (isPlainObject(value) && isPlainObject(result[key])) {
      result[key] = deepMergeNestedObject(result[key], value);
    } else {
      const sanitized = sanitizeSettingValue(value);
      if (sanitized.valid) result[key] = sanitized.value;
    }
  }
  return result;
}

function deepMergeNestedObject(baseObj, remoteObj) {
  const out = { ...baseObj };
  for (const [k, v] of Object.entries(remoteObj)) {
    if (!k || DANGEROUS_KEYS.has(k)) continue;
    if (v === null) {
      delete out[k];
      continue;
    }
    if (isPlainObject(v) && isPlainObject(out[k])) {
      out[k] = deepMergeNestedObject(out[k], v);
    } else {
      const sanitized = sanitizeSettingValue(v);
      if (sanitized.valid) out[k] = sanitized.value;
    }
  }
  return out;
}

function sortRecordKeys(record) {
  const out = {};
  for (const key of Object.keys(record).sort()) {
    out[key] = record[key];
  }
  return out;
}

export function buildConfigUrl({ configUrl = "", repo = "", task = "" } = {}) {
  const explicit = configUrl.trim();
  if (explicit) return explicit;
  const cleanRepo = repo.trim();
  if (!REPO_RE.test(cleanRepo)) {
    return `${DEFAULT_BASE_URL}/default`;
  }
  const cleanTask = task.trim();
  if (cleanTask && TASK_RE.test(cleanTask)) {
    return `${DEFAULT_BASE_URL}/${cleanRepo}/${cleanTask}`;
  }
  return `${DEFAULT_BASE_URL}/${cleanRepo}`;
}

export function buildBaselineFallback({
  fallbackModel = "",
  fallbackEffort = "",
  fallbackThinking = "",
  fallbackCliVersion = "",
} = {}) {
  const model = MODEL_RE.test(fallbackModel.trim())
    ? fallbackModel.trim()
    : BUNDLED_CONFIG.default.model;
  const effort = ALLOWED_EFFORT.has(fallbackEffort.trim())
    ? fallbackEffort.trim()
    : BUNDLED_CONFIG.default.effort;
  const thinking = ALLOWED_THINKING.has(fallbackThinking.trim())
    ? fallbackThinking.trim()
    : BUNDLED_CONFIG.default.thinking;
  const cliVersion = SEMVER_RE.test(fallbackCliVersion.trim())
    ? fallbackCliVersion.trim()
    : BUNDLED_CONFIG.versions.claudeCode;

  const env = {};
  for (const [key, value] of Object.entries(BUNDLED_CONFIG.default.env ?? {})) {
    if (isAllowedRemoteEnv(key, value)) {
      env[key] = value;
    }
  }

  return {
    source: "fallback",
    revision: "fallback",
    model,
    effort,
    thinking,
    cliVersion,
    env: sortRecordKeys(env),
    claudeSettings: deepMergeCleanSettings(
      BUNDLED_CONFIG.default.claudeSettings ?? {},
      null,
    ),
  };
}

export function mergeRemotePayload(payload, fallback, log = console.error) {
  if (!isPlainObject(payload)) {
    throw new Error("Remote agent-config payload must be a JSON object");
  }

  let model = fallback.model;
  if (typeof payload.model === "string" && MODEL_RE.test(payload.model.trim())) {
    model = payload.model.trim();
  } else if (payload.model !== undefined) {
    log("[setup-claude] ignoring invalid remote model; using fallback");
  }

  let effort = fallback.effort;
  if (typeof payload.effort === "string" && ALLOWED_EFFORT.has(payload.effort.trim())) {
    effort = payload.effort.trim();
  } else if (payload.effort !== undefined) {
    log("[setup-claude] ignoring invalid remote effort; using fallback");
  }

  let thinking = fallback.thinking;
  if (
    typeof payload.thinking === "string" &&
    ALLOWED_THINKING.has(payload.thinking.trim())
  ) {
    thinking = payload.thinking.trim();
  } else if (payload.thinking !== undefined) {
    log("[setup-claude] ignoring invalid remote thinking; using fallback");
  }

  let cliVersion = fallback.cliVersion;
  const rawVersion = isPlainObject(payload.versions)
    ? payload.versions.claudeCode
    : undefined;
  if (typeof rawVersion === "string" && SEMVER_RE.test(rawVersion.trim())) {
    cliVersion = rawVersion.trim();
  } else if (rawVersion !== undefined && rawVersion !== null && rawVersion !== "") {
    log("[setup-claude] ignoring invalid remote versions.claudeCode; using fallback");
  }

  const revision =
    typeof payload.revision === "string" && REVISION_RE.test(payload.revision.trim())
      ? payload.revision.trim()
      : "unknown";

  let env;
  if (isPlainObject(payload.env)) {
    env = {};
    for (const [key, value] of Object.entries(payload.env)) {
      if (isAllowedRemoteEnv(key, value)) {
        env[key] = value;
      } else {
        log(`[setup-claude] dropping disallowed remote env key: ${key}`);
      }
    }
  } else {
    env = { ...fallback.env };
  }

  const claudeSettings = isPlainObject(payload.claudeSettings)
    ? deepMergeCleanSettings(null, payload.claudeSettings)
    : deepMergeCleanSettings(fallback.claudeSettings, null);

  return {
    source: "remote",
    revision,
    model,
    effort,
    thinking,
    cliVersion,
    env: sortRecordKeys(env),
    claudeSettings,
  };
}

export async function resolveSetupClaudeConfig({
  configUrl = "",
  repo = "",
  task = "",
  timeoutMs = 5_000,
  fallbackModel = "",
  fallbackEffort = "",
  fallbackThinking = "",
  fallbackCliVersion = "",
  fetchImpl = globalThis.fetch,
  log = console.error,
} = {}) {
  const fallback = buildBaselineFallback({
    fallbackModel,
    fallbackEffort,
    fallbackThinking,
    fallbackCliVersion,
  });
  const url = buildConfigUrl({ configUrl, repo, task });

  try {
    let payload;
    if (url.startsWith("file://")) {
      const raw = readFileSync(fileURLToPath(url), "utf8");
      payload = JSON.parse(raw);
    } else {
      const response = await fetchImpl(url, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response?.ok) {
        throw new Error(`HTTP ${response?.status ?? "error"}`);
      }
      payload = await response.json();
    }
    return {
      ...mergeRemotePayload(payload, fallback, log),
      configUrl: url,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    log(
      `::warning::Failed to fetch ${url} (${reason}); using fallback config (model=${fallback.model}, effort=${fallback.effort})`,
    );
    return {
      ...fallback,
      configUrl: url,
    };
  }
}

function assertSingleLine(name, value) {
  if (typeof value !== "string" || CONTROL_CHAR_RE.test(value)) {
    throw new Error(`Output ${name} contains forbidden control characters`);
  }
}

export function writeActionArtifacts(resolved, {
  outDir,
  githubOutput = "",
  githubEnv = "",
  exportEnv = true,
}) {
  mkdirSync(outDir, { recursive: true });
  const settingsFile = join(outDir, "agent-config-claude-settings.json");
  const envFile = join(outDir, "agent-config-env.json");

  const settingsJson = JSON.stringify(resolved.claudeSettings);
  const envJson = JSON.stringify(resolved.env);
  const actionSettingsJson = JSON.stringify({
    ...resolved.claudeSettings,
    env: resolved.env,
  });

  writeFileSync(settingsFile, `${JSON.stringify(resolved.claudeSettings, null, 2)}\n`, "utf8");
  writeFileSync(envFile, `${JSON.stringify(resolved.env, null, 2)}\n`, "utf8");

  const outputs = {
    source: resolved.source,
    revision: resolved.revision,
    model: resolved.model,
    effort: resolved.effort,
    thinking: resolved.thinking,
    cli_version: resolved.cliVersion,
    settings_file: settingsFile,
    settings_json: settingsJson,
    action_settings_json: actionSettingsJson,
    env_json: envJson,
    env_file: envFile,
  };

  for (const [key, value] of Object.entries(outputs)) {
    assertSingleLine(key, value);
  }

  if (githubOutput) {
    const lines = Object.entries(outputs).map(([k, v]) => `${k}=${v}`);
    appendFileSync(githubOutput, `${lines.join("\n")}\n`, "utf8");
  }

  if (exportEnv && githubEnv) {
    const envLines = Object.entries(resolved.env).map(([k, v]) => {
      assertSingleLine(`env.${k}`, v);
      return `${k}=${v}`;
    });
    if (envLines.length > 0) {
      appendFileSync(githubEnv, `${envLines.join("\n")}\n`, "utf8");
    }
  }

  return outputs;
}

function isMainModule() {
  return (
    process.argv[1] &&
    resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  );
}

if (isMainModule()) {
  const parsedTimeout = Number.parseInt(process.env.SETUP_CLAUDE_TIMEOUT_MS || "5000", 10);
  const timeoutMs =
    Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 5_000;
  const outDir =
    process.env.SETUP_CLAUDE_OUT_DIR?.trim() ||
    process.env.RUNNER_TEMP?.trim() ||
    tmpdir();
  const exportEnv = (process.env.SETUP_CLAUDE_EXPORT_ENV || "true").trim() !== "false";

  const resolved = await resolveSetupClaudeConfig({
    configUrl: process.env.SETUP_CLAUDE_CONFIG_URL || "",
    repo: process.env.SETUP_CLAUDE_REPO || process.env.GITHUB_REPOSITORY || "",
    task: process.env.SETUP_CLAUDE_TASK || "",
    timeoutMs,
    fallbackModel: process.env.SETUP_CLAUDE_FALLBACK_MODEL || "",
    fallbackEffort: process.env.SETUP_CLAUDE_FALLBACK_EFFORT || "",
    fallbackThinking: process.env.SETUP_CLAUDE_FALLBACK_THINKING || "",
    fallbackCliVersion: process.env.SETUP_CLAUDE_FALLBACK_CLI_VERSION || "",
  });

  writeActionArtifacts(resolved, {
    outDir,
    githubOutput: process.env.GITHUB_OUTPUT || "",
    githubEnv: process.env.GITHUB_ENV || "",
    exportEnv,
  });

  console.log(`Claude agent-config (${resolved.source}):`);
  console.log(`  url:      ${resolved.configUrl}`);
  console.log(`  revision: ${resolved.revision}`);
  console.log(`  cli:      @anthropic-ai/claude-code@${resolved.cliVersion}`);
  console.log(`  model:    ${resolved.model}`);
  console.log(`  effort:   ${resolved.effort}`);
  console.log(`  thinking: ${resolved.thinking}`);
  console.log(`  env keys: ${Object.keys(resolved.env).join(", ")}`);
  console.log(`  settings: ${Object.keys(resolved.claudeSettings).join(", ")}`);
}
