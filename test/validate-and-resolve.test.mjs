import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  ALLOWED_CLAUDE_SETTINGS_KEYS,
  ALLOWED_EFFORT,
  ALLOWED_ENV_KEYS,
  ALLOWED_MODE,
  ALLOWED_THINKING,
  validateConfig,
} from "../scripts/validate.mjs";
import { createHandler } from "../worker/index.js";
import {
  resolveDefault,
  resolveProject,
  resolveProjectTask,
} from "../worker/resolve.js";

const repoConfig = JSON.parse(
  readFileSync(new URL("../config.json", import.meta.url), "utf8"),
);
const repoSchema = JSON.parse(
  readFileSync(new URL("../schema.json", import.meta.url), "utf8"),
);
const VALIDATE_SCRIPT = fileURLToPath(
  new URL("../scripts/validate.mjs", import.meta.url),
);

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

describe("config.json validation", () => {
  it("accepts the repository config.json", () => {
    const result = validateConfig(repoConfig);
    assert.equal(result.ok, true, result.errors.join("; "));
  });

  it("keeps schema.json definitions in sync with validate.mjs", () => {
    assert.deepEqual(repoSchema.$defs.thinking.enum, [...ALLOWED_THINKING]);
    assert.deepEqual(repoSchema.$defs.effort.enum, [...ALLOWED_EFFORT]);
    assert.deepEqual(repoSchema.$defs.mode.enum, [...ALLOWED_MODE]);
    assert.deepEqual(repoSchema.$defs.allowedEnvKey.enum, [...ALLOWED_ENV_KEYS]);
    assert.deepEqual(
      repoSchema.$defs.allowedClaudeSettingKey.enum,
      [...ALLOWED_CLAUDE_SETTINGS_KEYS],
    );
  });

  it("accepts all Claude Code CLI thinking, effort, and mode values", () => {
    for (const thinking of ["adaptive", "enabled", "disabled"]) {
      const cfg = clone(repoConfig);
      cfg.default.thinking = thinking;
      const result = validateConfig(cfg);
      assert.equal(result.ok, true, `thinking=${thinking}: ${result.errors.join("; ")}`);
    }

    for (const effort of ["low", "medium", "high", "xhigh", "max", "ultracode"]) {
      const cfg = clone(repoConfig);
      cfg.default.effort = effort;
      const result = validateConfig(cfg);
      assert.equal(result.ok, true, `effort=${effort}: ${result.errors.join("; ")}`);
    }

    for (const mode of [
      "default",
      "acceptEdits",
      "auto",
      "plan",
      "dontAsk",
      "bypassPermissions",
    ]) {
      const cfg = clone(repoConfig);
      cfg.default.mode = mode;
      const result = validateConfig(cfg);
      assert.equal(result.ok, true, `mode=${mode}: ${result.errors.join("; ")}`);
    }
  });

  it("rejects invalid effort and thinking values", () => {
    const bad = clone(repoConfig);
    bad.default.effort = "ultra";
    bad.default.thinking = "xhigh";
    const result = validateConfig(bad);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => e.includes("default.effort")));
    assert.ok(result.errors.some((e) => e.includes("default.thinking")));

    const badLegacy = clone(repoConfig);
    badLegacy.default.effort = "none";
    badLegacy.default.thinking = "off";
    const resLegacy = validateConfig(badLegacy);
    assert.equal(resLegacy.ok, false);
    assert.ok(resLegacy.errors.some((e) => e.includes("default.effort")));
    assert.ok(resLegacy.errors.some((e) => e.includes("default.thinking")));
  });

  it("rejects invalid mode, provider, model, $schema, and malformed project keys", () => {
    const bad = clone(repoConfig);
    bad.$schema = 123;
    bad.default.provider = "claude/extra";
    bad.default.model = "claude-bad --dangerously-skip-permissions";
    bad.default.mode = "yolo";
    bad.projects["not-a-repo-key"] = { effort: "high" };
    const result = validateConfig(bad);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => e.includes("$schema")));
    assert.ok(result.errors.some((e) => e.includes("default.provider")));
    assert.ok(result.errors.some((e) => e.includes("default.model")));
    assert.ok(result.errors.some((e) => e.includes("default.mode")));
    assert.ok(result.errors.some((e) => e.includes("owner/repo")));
  });

  it("enforces closed env allowlist, control chars, and default non-nullability", () => {
    const disallowedKeys = [
      "CLAUDE_CODE_FORCE_SESSION_PERSISTENCE",
      "CLAUDE_CODE_USE_VERTEX",
      "CLAUDE_CODE_USE_BEDROCK",
      "CLAUDE_CODE_USE_FOUNDRY",
      "CLAUDE_CODE_PROCESS_WRAPPER",
      "CLAUDE_CODE_PLUGIN_DIRS",
      "CLAUDE_CODE_PLUGIN_SEED_DIR",
      "CLAUDE_CODE_CLIENT_KEY",
      "CLAUDE_CODE_GIT_BASH_PATH",
      "CLAUDE_CODE_OAUTH_TOKEN",
      "CLAUDE_CODE_SHELL",
      "ANTHROPIC_BASE_URL",
      "ANTHROPIC_API_KEY",
      "ANTHROPIC_AUTH_TOKEN",
      "GH_TOKEN",
      "PATH",
      "HOME",
      "LD_PRELOAD",
      "CUSTOM_UNLISTED_FLAG",
    ];

    for (const key of disallowedKeys) {
      const bad = clone(repoConfig);
      bad.default.env[key] = "1";
      const result = validateConfig(bad);
      assert.equal(result.ok, false, `Expected env key ${key} to be rejected`);
    }

    const badNewline = clone(repoConfig);
    badNewline.default.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = "900k\nEVIL=1";
    assert.equal(validateConfig(badNewline).ok, false);

    const badDefaultNull = clone(repoConfig);
    badDefaultNull.default.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = null;
    assert.equal(validateConfig(badDefaultNull).ok, false);

    const badProjectForbidden = clone(repoConfig);
    badProjectForbidden.projects["x2x3studio/mateo"] = {
      env: { CLAUDE_CODE_FORCE_SESSION_PERSISTENCE: "1" },
    };
    assert.equal(validateConfig(badProjectForbidden).ok, false);
  });

  it("enforces closed claudeSettings allowlist while allowing nested safe keys", () => {
    const validNested = clone(repoConfig);
    validNested.default.claudeSettings.attribution = {
      commit: "",
      pr: "",
    };
    validNested.projects["x2x3studio/mateo"] = {
      claudeSettings: {
        attribution: { commit: null },
      },
    };
    const okRes = validateConfig(validNested);
    assert.equal(okRes.ok, true, okRes.errors.join("; "));

    for (const forbidden of [
      "env",
      "permissions",
      "hooks",
      "apiKeyHelper",
      "gcpAuthRefresh",
      "awsAuthRefresh",
      "awsCredentialExport",
      "customHeadersHelper",
      "processWrapper",
      "sshHostCommands",
      "autoMode",
      "forceLoginGatewayUrl",
      "sandbox",
      "mcpServers",
      "managedMcpServers",
      "enabledPlugins",
      "appendPlugins",
      "prependPlugins",
      "pluginConfigs",
      "defaultShell",
    ]) {
      const bad = clone(repoConfig);
      bad.default.claudeSettings[forbidden] = "evil";
      const res = validateConfig(bad);
      assert.equal(res.ok, false, `Expected claudeSettings.${forbidden} to be rejected`);
    }

    const badNaN = clone(repoConfig);
    badNaN.default.claudeSettings.cleanupPeriodDays = Number.NaN;
    assert.equal(validateConfig(badNaN).ok, false);

    const badDefaultNull = clone(repoConfig);
    badDefaultNull.default.claudeSettings.promptCacheTtl = null;
    assert.equal(validateConfig(badDefaultNull).ok, false);
  });

  it("rejects dangerous prototype keys in tasks", () => {
    for (const key of ["constructor", "prototype"]) {
      const bad = clone(repoConfig);
      bad.projects["x2x3studio/mateo"] = {
        tasks: { [key]: { effort: "high" } },
      };
      assert.equal(validateConfig(bad).ok, false);
    }
    const protoCfg = JSON.parse(
      JSON.stringify({
        ...clone(repoConfig),
        projects: {},
      }).replace(
        '"projects":{}',
        '"projects":{"x2x3studio/mateo":{"tasks":{"__proto__":{"effort":"high"}}}}',
      ),
    );
    assert.equal(validateConfig(protoCfg).ok, false);
  });

  it("rejects secret-like values across all patterns without false-positiving on devops_/gitops_", () => {
    const samples = [
      ["sk-", "sk-ant-api03-example123"],
      ["ghp_", "ghp_1234567890abcdef"],
      ["gho_", "gho_1234567890abcdef"],
      ["ghu_", "ghu_1234567890abcdef"],
      ["github_pat_", "github_pat_11ABCDEFexample"],
      ["cfat_", "cfat_exampletokenvalue"],
      ["ops_", "ops_exampletokenvalue"],
      ["npm_", "npm_exampletokenvalue"],
      ["xoxb-", "xoxb-exampletokenvalue"],
      ["AIza", "AIzaSyExampleKey123456"],
      ["BEGIN PRIVATE KEY", "-----BEGIN PRIVATE KEY-----"],
      ["AKIA", "AKIAIOSFODNN7EXAMPLE"],
      ["ASIA", "ASIAIOSFODNN7EXAMPLE"],
    ];

    for (const [patternName, sampleValue] of samples) {
      const leaked = clone(repoConfig);
      leaked.default.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS = sampleValue;
      const result = validateConfig(leaked);
      assert.equal(
        result.ok,
        false,
        `Expected secret pattern ${patternName} to be rejected`,
      );
      assert.ok(
        result.errors.some((e) => e.includes(patternName)),
        `Expected error mentioning ${patternName}, got: ${result.errors.join(", ")}`,
      );
    }

    const benign = clone(repoConfig);
    benign.projects["x2x3studio/gitops_sync"] = {
      tasks: {
        "task-review": { effort: "high" },
        devops_check: { effort: "medium" },
      },
    };
    const benignRes = validateConfig(benign);
    assert.equal(benignRes.ok, true, benignRes.errors.join("; "));
  });

  it("executes CLI validation when invoked through a symlinked path", () => {
    const dir = mkdtempSync(join(tmpdir(), "validate-symlink-"));
    try {
      const linkPath = join(dir, "validate-link.mjs");
      symlinkSync(VALIDATE_SCRIPT, linkPath);
      const out = execFileSync(process.execPath, [linkPath], {
        encoding: "utf8",
      });
      assert.match(out, /Config valid:/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("config resolution", () => {
  const sampleConfig = {
    versions: repoConfig.versions,
    default: {
      ...clone(repoConfig.default),
      claudeSettings: {
        ...clone(repoConfig.default.claudeSettings),
        attribution: {
          commit: "default-commit",
          pr: "default-pr",
        },
      },
    },
    projects: {
      "x2x3studio/mateo": {
        model: "claude-sonnet-5-5",
        effort: "high",
        env: {
          CLAUDE_CODE_MAX_OUTPUT_TOKENS: "64000",
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: null,
        },
        claudeSettings: {
          promptCacheTtl: "5m",
          attribution: {
            commit: "",
          },
        },
        tasks: {
          review: {
            effort: "medium",
            env: {
              CLAUDE_CODE_SUBAGENT_MODEL: "claude-haiku-5-5",
            },
            claudeSettings: {
              includeCoAuthoredBy: true,
              attribution: {
                pr: null,
              },
            },
          },
        },
      },
    },
  };

  it("validates sampleConfig cleanly", () => {
    const res = validateConfig(sampleConfig);
    assert.equal(res.ok, true, res.errors.join("; "));
  });

  it("resolves x2x3studio/hourglass override without promptCacheTtl or skipDangerousModePermissionPrompt", () => {
    const resolved = resolveProject(repoConfig, "abc1234", "x2x3studio", "hourglass");
    assert.equal(resolved.matchedProject, "x2x3studio/hourglass");
    assert.equal(resolved.model, repoConfig.default.model);
    assert.equal(resolved.effort, "xhigh");
    assert.deepEqual(resolved.claudeSettings, { includeCoAuthoredBy: false });
    assert.deepEqual(resolved.env, repoConfig.default.env);
  });

  it("resolves default config with providerModel and matchedProject null", () => {
    const resolved = resolveDefault(sampleConfig, "abc1234");
    assert.equal(
      resolved.providerModel,
      "claude/claude-fable-5-dd-noen-4-inimeg",
    );
    assert.equal(resolved.matchedProject, null);
    assert.equal(resolved.revision, "abc1234");
    assert.equal(resolved.versions.claudeCode, repoConfig.versions.claudeCode);
  });

  it("falls back to default for an unknown repo", () => {
    const resolved = resolveProject(
      sampleConfig,
      "abc1234",
      "x2x3studio",
      "unlisted-repo",
    );
    assert.equal(resolved.matchedProject, null);
    assert.equal(resolved.model, sampleConfig.default.model);
    assert.equal(resolved.effort, "xhigh");
    assert.deepEqual(resolved.env, sampleConfig.default.env);
    assert.deepEqual(
      resolved.claudeSettings,
      sampleConfig.default.claudeSettings,
    );
  });

  it("deep-merges project overrides onto default", () => {
    const resolved = resolveProject(
      sampleConfig,
      "abc1234",
      "x2x3studio",
      "mateo",
    );
    assert.equal(resolved.matchedProject, "x2x3studio/mateo");
    assert.equal(resolved.providerModel, "claude/claude-sonnet-5-5");
    assert.equal(resolved.effort, "high");
    assert.equal(resolved.thinking, "adaptive");
    assert.equal(resolved.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS, "64000");
    assert.equal(resolved.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, "900k");
    assert.equal("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC" in resolved.env, false);
    assert.equal(resolved.claudeSettings.promptCacheTtl, "5m");
    assert.equal(resolved.claudeSettings.includeCoAuthoredBy, false);
    assert.deepEqual(resolved.claudeSettings.attribution, {
      commit: "",
      pr: "default-pr",
    });
    assert.equal("tasks" in resolved, false);
  });

  it("deep-merges project task overrides including nested null deletion", () => {
    const resolved = resolveProjectTask(
      sampleConfig,
      "abc1234",
      "x2x3studio",
      "mateo",
      "review",
    );
    assert.equal(resolved.matchedProject, "x2x3studio/mateo");
    assert.equal(resolved.matchedTask, "review");
    assert.equal(resolved.model, "claude-sonnet-5-5");
    assert.equal(resolved.effort, "medium");
    assert.equal(resolved.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS, "64000");
    assert.equal(resolved.env.CLAUDE_CODE_SUBAGENT_MODEL, "claude-haiku-5-5");
    assert.equal(resolved.claudeSettings.promptCacheTtl, "5m");
    assert.equal(resolved.claudeSettings.includeCoAuthoredBy, true);
    assert.deepEqual(resolved.claudeSettings.attribution, { commit: "" });
    assert.equal("tasks" in resolved, false);
  });

  it("never matches Object.prototype keys as tasks", () => {
    for (const protoKey of ["toString", "constructor", "valueOf", "__proto__"]) {
      const resolved = resolveProjectTask(
        sampleConfig,
        "abc1234",
        "x2x3studio",
        "mateo",
        protoKey,
      );
      assert.equal(resolved.matchedProject, "x2x3studio/mateo");
      assert.equal(
        resolved.matchedTask,
        null,
        `Expected ${protoKey} not to match a task`,
      );
    }
  });
});

describe("worker HTTP handler", () => {
  const { $schema: _s, ...cleanConfig } = repoConfig;
  const populatedConfig = {
    ...clone(cleanConfig),
    projects: {
      "x2x3studio/mateo": {
        model: "claude-sonnet-5-5",
        effort: "high",
        tasks: {
          review: {
            effort: "medium",
          },
        },
      },
    },
  };
  const handler = createHandler(populatedConfig, "deadbee");

  async function getJson(path, method = "GET") {
    const response = await handler(
      new Request(`https://agent-config.x2x3.com${path}`, { method }),
    );
    const body = method === "HEAD" ? null : await response.json();
    return { response, body };
  }

  it("serves /health with expected JSON, headers, and HEAD support", async () => {
    const { response, body } = await getJson("/health");
    assert.equal(response.status, 200);
    assert.equal(
      response.headers.get("Content-Type"),
      "application/json; charset=utf-8",
    );
    assert.equal(
      response.headers.get("Cache-Control"),
      "public, max-age=60",
    );
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), "*");
    assert.deepEqual(body, { ok: true, revision: "deadbee" });

    const head = await getJson("/health", "HEAD");
    assert.equal(head.response.status, 200);
    assert.equal(await head.response.text(), "");
  });

  it("serves RESTful /v1/default, /v1/versions, /v1/config, and populated repo/task routes including aliases", async () => {
    const def = await getJson("/v1/default");
    assert.equal(def.response.status, 200);
    assert.equal(
      def.body.providerModel,
      "claude/claude-fable-5-dd-noen-4-inimeg",
    );
    assert.equal(def.body.matchedProject, null);

    const defSlash = await getJson("/v1/default/");
    assert.equal(defSlash.response.status, 200);
    assert.equal(defSlash.body.revision, "deadbee");

    const ver = await getJson("/v1/versions");
    assert.equal(ver.response.status, 200);
    assert.equal(ver.body.revision, "deadbee");
    assert.equal(ver.body.claudeCode, repoConfig.versions.claudeCode);

    const raw = await getJson("/v1/config");
    assert.equal(raw.response.status, 200);
    assert.equal(raw.body.revision, "deadbee");
    assert.deepEqual(raw.body.default, repoConfig.default);

    const proj = await getJson("/v1/x2x3studio/mateo");
    assert.equal(proj.response.status, 200);
    assert.equal(proj.body.matchedProject, "x2x3studio/mateo");
    assert.equal(proj.body.model, "claude-sonnet-5-5");
    assert.equal(proj.body.effort, "high");
    assert.equal("matchedTask" in proj.body, false);

    const projAlias = await getJson("/v1/projects/x2x3studio/mateo");
    assert.equal(projAlias.response.status, 200);
    assert.equal(projAlias.body.matchedProject, "x2x3studio/mateo");
    assert.equal(projAlias.body.model, "claude-sonnet-5-5");
    assert.equal(projAlias.body.effort, "high");
    assert.equal("matchedTask" in projAlias.body, false);

    const task = await getJson("/v1/x2x3studio/mateo/review");
    assert.equal(task.response.status, 200);
    assert.equal(task.body.matchedProject, "x2x3studio/mateo");
    assert.equal(task.body.matchedTask, "review");
    assert.equal(task.body.effort, "medium");

    const taskShortAlias = await getJson("/v1/x2x3studio/mateo/tasks/review");
    assert.equal(taskShortAlias.response.status, 200);
    assert.equal(taskShortAlias.body.matchedProject, "x2x3studio/mateo");
    assert.equal(taskShortAlias.body.matchedTask, "review");
    assert.equal(taskShortAlias.body.effort, "medium");

    const taskAlias = await getJson("/v1/projects/x2x3studio/mateo/tasks/review");
    assert.equal(taskAlias.response.status, 200);
    assert.equal(taskAlias.body.matchedProject, "x2x3studio/mateo");
    assert.equal(taskAlias.body.matchedTask, "review");
    assert.equal(taskAlias.body.effort, "medium");

    const protoTask = await getJson("/v1/x2x3studio/mateo/toString");
    assert.equal(protoTask.response.status, 200);
    assert.equal(protoTask.body.matchedProject, "x2x3studio/mateo");
    assert.equal(protoTask.body.matchedTask, null);
  });

  it("returns 404 with no-store for legacy .json routes and malformed alias paths", async () => {
    for (const p of [
      "/health.json",
      "/v1/default.json",
      "/v1/versions.json",
      "/v1/config.json",
      "/v1/x2x3studio/mateo.json",
      "/v1/x2x3studio/mateo.JSON",
      "/v1/projects/x2x3studio/mateo.json",
      "/v1/x2x3studio/mateo/review.json",
      "/v1/projects/x2x3studio/mateo/tasks/review.json",
      "/v1/projects/default",
      "/v1/projects/x2x3studio",
      "/v1/projects/x2x3studio/tasks/review",
      "/v1/x2x3studio/mateo/tasks",
      "/v1/does/not/exist/extra",
    ]) {
      const { response } = await getJson(p);
      assert.equal(response.status, 404, `expected 404 for ${p}`);
      assert.equal(response.headers.get("Cache-Control"), "no-store");
    }
  });

  it("handles 405 and OPTIONS with RFC-compliant headers", async () => {
    const postRes = await handler(
      new Request("https://agent-config.x2x3.com/health", { method: "POST" }),
    );
    assert.equal(postRes.status, 405);
    assert.equal(postRes.headers.get("Allow"), "GET, HEAD, OPTIONS");
    assert.equal(postRes.headers.get("Cache-Control"), "no-store");

    const optRes = await handler(
      new Request("https://agent-config.x2x3.com/v1/default", {
        method: "OPTIONS",
      }),
    );
    assert.equal(optRes.status, 204);
    assert.equal(optRes.headers.get("Access-Control-Allow-Origin"), "*");
    assert.equal(optRes.headers.get("Content-Type"), null);
  });
});
