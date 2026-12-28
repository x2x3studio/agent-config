import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ALLOWED_THINKING = new Set([
  "adaptive",
  "enabled",
  "disabled",
]);

export const ALLOWED_EFFORT = new Set([
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultracode",
]);

export const ALLOWED_MODE = new Set([
  "default",
  "acceptEdits",
  "auto",
  "plan",
  "dontAsk",
  "bypassPermissions",
]);

// Explicit closed allowlist of safe non-executing, non-provider Claude Code env vars.
export const ALLOWED_ENV_KEYS = new Set([
  "CLAUDE_CODE_AUTO_COMPACT_WINDOW",
  "CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY",
  "_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL",
  "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
  "CLAUDE_CODE_MAX_OUTPUT_TOKENS",
  "CLAUDE_CODE_PROMPT_CACHE_TTL",
  "CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL",
  "CLAUDE_CODE_SUBAGENT_MODEL",
  "CLAUDE_CODE_SUBAGENT_EFFORT",
  "CLAUDE_CODE_EFFORT_LEVEL",
  "CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY",
  "CLAUDE_CODE_DISABLE_AUTO_MEMORY",
  "CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING",
  "CLAUDE_CODE_DISABLE_THINKING",
  "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE",
  "DISABLE_TELEMETRY",
  "DISABLE_ERROR_REPORTING",
  "DISABLE_NON_ESSENTIAL_MODEL_CALLS",
  "DISABLE_AUTOUPDATER",
  "MAX_THINKING_TOKENS",
  "USE_BUILTIN_RIPGREP",
]);

// Explicit closed allowlist of safe non-executing Claude Code --settings keys.
export const ALLOWED_CLAUDE_SETTINGS_KEYS = new Set([
  "promptCacheTtl",
  "includeCoAuthoredBy",
  "attribution",
  "skipDangerousModePermissionPrompt",
  "alwaysThinkingEnabled",
  "cleanupPeriodDays",
  "language",
  "respectGitignore",
  "outputStyle",
  "showTurnDuration",
  "spinnerTipsEnabled",
  "terminalProgressBarEnabled",
  "fastMode",
  "advisorModel",
  "autoCompactWindow",
  "ultracode",
  "promptSuggestionEnabled",
  "prefersReducedMotion",
]);

const DANGEROUS_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function hasControlChar(value) {
  return value.includes("\r") || value.includes("\n") || value.includes("\0");
}

const SECRET_PATTERNS = [
  { name: "sk-", regex: /(^|[^A-Za-z0-9])sk-/ },
  { name: "ghp_", regex: /(^|[^A-Za-z0-9])ghp_/ },
  { name: "gho_", regex: /(^|[^A-Za-z0-9])gho_/ },
  { name: "ghu_", regex: /(^|[^A-Za-z0-9])ghu_/ },
  { name: "ghs_", regex: /(^|[^A-Za-z0-9])ghs_/ },
  { name: "ghr_", regex: /(^|[^A-Za-z0-9])ghr_/ },
  { name: "github_pat_", regex: /(^|[^A-Za-z0-9])github_pat_/ },
  { name: "cfat_", regex: /(^|[^A-Za-z0-9])cfat_/ },
  { name: "ops_", regex: /(^|[^A-Za-z0-9])ops_/ },
  { name: "npm_", regex: /(^|[^A-Za-z0-9])npm_/ },
  { name: "xoxb-", regex: /(^|[^A-Za-z0-9])xoxb-/ },
  { name: "xoxp-", regex: /(^|[^A-Za-z0-9])xoxp-/ },
  { name: "AIza", regex: /(^|[^A-Za-z0-9])AIza/ },
  { name: "BEGIN PRIVATE KEY", regex: /BEGIN [A-Z ]*PRIVATE KEY/ },
  { name: "AKIA", regex: /(^|[^A-Za-z0-9])AKIA/ },
  { name: "ASIA", regex: /(^|[^A-Za-z0-9])ASIA/ },
];

const PROVIDER_RE = /^[A-Za-z0-9._-]+$/;
const MODEL_RE = /^[A-Za-z0-9._:/-]+$/;
const SEMVER_RE = /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$/;
const ACTION_TAG_RE = /^v[0-9]+(\.[0-9]+\.[0-9]+)?(-[0-9A-Za-z.-]+)?$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const PROJECT_KEY_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const TASK_KEY_RE = /^[A-Za-z0-9._-]+$/;

const AGENT_FIELDS = new Set([
  "provider",
  "model",
  "thinking",
  "effort",
  "mode",
  "env",
  "claudeSettings",
]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateEnvMap(env, path, allowNull, errors) {
  if (!isPlainObject(env)) {
    errors.push(`${path} must be an object`);
    return;
  }
  for (const [key, value] of Object.entries(env)) {
    if (DANGEROUS_OBJECT_KEYS.has(key) || !ALLOWED_ENV_KEYS.has(key)) {
      errors.push(`${path}.${key} is not an allowed non-secret Claude env key`);
    }
    if (value === null) {
      if (!allowNull) {
        errors.push(`${path}.${key} must be a string`);
      }
      continue;
    }
    if (typeof value !== "string") {
      errors.push(
        `${path}.${key} must be a string${allowNull ? " or null" : ""}`,
      );
    } else if (hasControlChar(value)) {
      errors.push(`${path}.${key} must not contain control characters`);
    }
  }
}

function validateClaudeSettingValue(value, path, allowNull, errors) {
  if (value === null) {
    if (!allowNull) {
      errors.push(`${path} must not be null`);
    }
    return;
  }
  if (typeof value === "string" || typeof value === "boolean") {
    return;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      errors.push(`${path} must be a finite number`);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      validateClaudeSettingValue(value[i], `${path}[${i}]`, false, errors);
    }
    return;
  }
  if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (!k || DANGEROUS_OBJECT_KEYS.has(k)) {
        errors.push(`${path}.${k} is not an allowed property key`);
        continue;
      }
      validateClaudeSettingValue(v, `${path}.${k}`, allowNull, errors);
    }
    return;
  }
  errors.push(
    `${path} must be a string, finite number, boolean, array, object${allowNull ? ", or null" : ""}`,
  );
}

function validateClaudeSettings(settings, path, allowNull, errors) {
  if (!isPlainObject(settings)) {
    errors.push(`${path} must be an object`);
    return;
  }
  for (const [key, value] of Object.entries(settings)) {
    if (
      !key ||
      DANGEROUS_OBJECT_KEYS.has(key) ||
      !ALLOWED_CLAUDE_SETTINGS_KEYS.has(key)
    ) {
      errors.push(`${path}.${key} is not an allowed remote claudeSettings key`);
      continue;
    }
    validateClaudeSettingValue(value, `${path}.${key}`, allowNull, errors);
  }
}

function validateAgentLayer(layer, path, { required, allowTasks }, errors) {
  if (!isPlainObject(layer)) {
    errors.push(`${path} must be an object`);
    return;
  }

  for (const key of Object.keys(layer)) {
    if (!AGENT_FIELDS.has(key) && !(allowTasks && key === "tasks")) {
      errors.push(`${path}.${key} is not an allowed property`);
    }
  }

  if (required) {
    for (const field of AGENT_FIELDS) {
      if (!Object.hasOwn(layer, field)) {
        errors.push(`${path}.${field} is required`);
      }
    }
  }

  if (
    Object.hasOwn(layer, "provider") &&
    (typeof layer.provider !== "string" || !PROVIDER_RE.test(layer.provider))
  ) {
    errors.push(`${path}.provider must match ${PROVIDER_RE}`);
  }
  if (
    Object.hasOwn(layer, "model") &&
    (typeof layer.model !== "string" || !MODEL_RE.test(layer.model))
  ) {
    errors.push(`${path}.model must match ${MODEL_RE}`);
  }
  if (Object.hasOwn(layer, "thinking") && !ALLOWED_THINKING.has(layer.thinking)) {
    errors.push(
      `${path}.thinking must be one of: ${[...ALLOWED_THINKING].join(", ")}`,
    );
  }
  if (Object.hasOwn(layer, "effort") && !ALLOWED_EFFORT.has(layer.effort)) {
    errors.push(
      `${path}.effort must be one of: ${[...ALLOWED_EFFORT].join(", ")}`,
    );
  }
  if (Object.hasOwn(layer, "mode") && !ALLOWED_MODE.has(layer.mode)) {
    errors.push(`${path}.mode must be one of: ${[...ALLOWED_MODE].join(", ")}`);
  }
  if (Object.hasOwn(layer, "env")) {
    validateEnvMap(layer.env, `${path}.env`, !required, errors);
  }
  if (Object.hasOwn(layer, "claudeSettings")) {
    validateClaudeSettings(
      layer.claudeSettings,
      `${path}.claudeSettings`,
      !required,
      errors,
    );
  }

  if (allowTasks && Object.hasOwn(layer, "tasks")) {
    if (!isPlainObject(layer.tasks)) {
      errors.push(`${path}.tasks must be an object`);
    } else {
      for (const [taskName, taskOverride] of Object.entries(layer.tasks)) {
        if (!TASK_KEY_RE.test(taskName) || DANGEROUS_OBJECT_KEYS.has(taskName)) {
          errors.push(`${path}.tasks.${taskName} has an invalid task name`);
        }
        validateAgentLayer(
          taskOverride,
          `${path}.tasks.${taskName}`,
          { required: false, allowTasks: false },
          errors,
        );
      }
    }
  }
}

export function scanForSecrets(serialized) {
  const hits = [];
  for (const { name, regex } of SECRET_PATTERNS) {
    if (regex.test(serialized)) {
      hits.push(name);
    }
  }
  return hits;
}

export function validateConfig(config) {
  const errors = [];

  if (!isPlainObject(config)) {
    return { ok: false, errors: ["config must be a JSON object"] };
  }

  const allowedTop = new Set(["$schema", "versions", "default", "projects"]);
  for (const key of Object.keys(config)) {
    if (!allowedTop.has(key)) {
      errors.push(`unknown top-level property: ${key}`);
    }
  }

  if (
    Object.hasOwn(config, "$schema") &&
    (typeof config.$schema !== "string" || !config.$schema.trim())
  ) {
    errors.push("$schema must be a non-empty string");
  }

  if (!isPlainObject(config.versions)) {
    errors.push("versions must be an object");
  } else {
    const allowedVersionKeys = new Set([
      "claudeCode",
      "claudeAgentSdk",
      "claudeCodeAction",
    ]);
    for (const key of Object.keys(config.versions)) {
      if (!allowedVersionKeys.has(key)) {
        errors.push(`versions.${key} is not an allowed property`);
      }
    }
    if (
      typeof config.versions.claudeCode !== "string" ||
      !SEMVER_RE.test(config.versions.claudeCode)
    ) {
      errors.push("versions.claudeCode must be a valid semver string");
    }
    if (
      typeof config.versions.claudeAgentSdk !== "string" ||
      !SEMVER_RE.test(config.versions.claudeAgentSdk)
    ) {
      errors.push("versions.claudeAgentSdk must be a valid semver string");
    }
    const action = config.versions.claudeCodeAction;
    if (!isPlainObject(action)) {
      errors.push("versions.claudeCodeAction must be an object");
    } else {
      for (const key of Object.keys(action)) {
        if (key !== "tag" && key !== "sha") {
          errors.push(`versions.claudeCodeAction.${key} is not allowed`);
        }
      }
      if (typeof action.tag !== "string" || !ACTION_TAG_RE.test(action.tag)) {
        errors.push("versions.claudeCodeAction.tag must be a valid v-tag");
      }
      if (typeof action.sha !== "string" || !SHA_RE.test(action.sha)) {
        errors.push(
          "versions.claudeCodeAction.sha must be a 40-char lowercase hex commit SHA",
        );
      }
    }
  }

  validateAgentLayer(
    config.default,
    "default",
    { required: true, allowTasks: false },
    errors,
  );

  if (!isPlainObject(config.projects)) {
    errors.push("projects must be an object");
  } else {
    for (const [projectKey, projectOverride] of Object.entries(config.projects)) {
      if (!PROJECT_KEY_RE.test(projectKey)) {
        errors.push(
          `projects["${projectKey}"] key must match owner/repo format`,
        );
      }
      validateAgentLayer(
        projectOverride,
        `projects["${projectKey}"]`,
        { required: false, allowTasks: true },
        errors,
      );
    }
  }

  const serialized = JSON.stringify(config);
  for (const hit of scanForSecrets(serialized)) {
    errors.push(`potential secret detected matching pattern: ${hit}`);
  }

  return { ok: errors.length === 0, errors };
}

function canonicalPath(targetPath) {
  const resolved = resolve(targetPath);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function isMainModule() {
  return (
    Boolean(process.argv[1]) &&
    canonicalPath(process.argv[1]) === canonicalPath(fileURLToPath(import.meta.url))
  );
}

if (isMainModule()) {
  const configPath = resolve(
    process.argv[2] ?? fileURLToPath(new URL("../config.json", import.meta.url)),
  );
  const raw = readFileSync(configPath, "utf8");
  const config = JSON.parse(raw);
  const result = validateConfig(config);
  if (!result.ok) {
    console.error("Config validation failed:");
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log(`Config valid: ${configPath}`);
}
