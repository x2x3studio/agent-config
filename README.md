# x2x3studio/agent-config

Centralized, public read-only configuration source, Cloudflare Worker (`https://agent-config.x2x3.com`), and shared GitHub Actions Composite Action for running Claude Code CLI in CI workflows.

> This repository stores only non-sensitive configuration (model ID, thinking mode, effort level, non-secret Claude runtime flags, safe Claude settings, and upstream tool versions). Never commit tokens or credentials. `scripts/validate.mjs` enforces strict schema rules, env allowlists, settings security denylists, and secret-pattern scanning on every PR and build.

## GitHub Actions Quick Start

Pin `actions/setup-claude` to a full commit SHA to fetch `/v1/${{ github.repository }}`, sanitize `env` and `claudeSettings`, export runtime env vars, and install the pinned ephemeral `@anthropic-ai/claude-code` CLI:

```yaml
- name: Setup Claude Code CLI
  id: claude
  uses: x2x3studio/agent-config/actions/setup-claude@<commit-sha>

- name: Run Claude CLI
  env:
    ANTHROPIC_BASE_URL: ${{ secrets.ANTHROPIC_BASE_URL }}
    ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
  run: |
    claude -p \
      --model "${{ steps.claude.outputs.model }}" \
      --effort "${{ steps.claude.outputs.effort }}" \
      --settings "${{ steps.claude.outputs.settings_file }}" \
      --permission-mode dontAsk \
      --no-session-persistence \
      < prompt.txt
```

### Security Boundary

- **Managed remotely via `agent-config`**: `versions.claudeCode`, `model`, `effort`, `thinking`, explicitly allowlisted non-secret `env`, and explicitly allowlisted non-executing `claudeSettings`.
- **Owned locally by each repository workflow**: `--permission-mode`, `--tools` / `--allowedTools` / `--disallowedTools`, `ANTHROPIC_BASE_URL`, and all secrets/tokens. Both `scripts/validate.mjs` and `actions/setup-claude` enforce closed allowlists for `env` and `claudeSettings` and never apply remote `mode`, provider-redirect env vars, or command-executing settings keys.

## HTTP Endpoints

| Endpoint | Description |
| --- | --- |
| `GET /health` | Health check `{ ok: true, revision }` |
| `GET /v1/default` | Resolved global defaults (`providerModel`, `versions`, `revision`, `matchedProject: null`) |
| `GET /v1/versions` | Upstream version manifest (`@anthropic-ai/claude-code`, `@anthropic-ai/claude-agent-sdk`, `anthropics/claude-code-action`) |
| `GET /v1/config` | Embedded `config.json` (with `$schema` stripped) plus `revision` |
| `GET /v1/:owner/:repo` | Merged `default` + `projects["owner/repo"]` (alias: `/v1/projects/:owner/:repo`; unlisted repos fall back to `default` with `matchedProject: null`) |
| `GET /v1/:owner/:repo/:task` | Merged `default` + `projects["owner/repo"]` + `tasks[task]` (aliases: `/v1/:owner/:repo/tasks/:task`, `/v1/projects/:owner/:repo/tasks/:task`; includes `matchedTask`) |

All endpoints support `GET`, `HEAD`, and `OPTIONS`, normalize trailing slashes, return CORS headers (`Access-Control-Allow-Origin: *`), cache successful `200` responses with `Cache-Control: public, max-age=60`, and return `Cache-Control: no-store` on `404`/`405` responses. Legacy `.json` route suffixes return `404`.

## Claude CLI Enum Reference

- `thinking`: `adaptive`, `enabled`, `disabled` (maps to `claude --thinking`)
- `effort`: `low`, `medium`, `high`, `xhigh`, `max`, `ultracode` (maps to `claude --effort`)
- `mode`: `default`, `acceptEdits`, `auto`, `plan`, `dontAsk`, `bypassPermissions` (maps to `claude --permission-mode`)

## Per-Repo & Per-Task Overrides

All repositories inherit `default`. Add entries under `projects` in `config.json` to override a repository or task. `env` merges key-by-key, `claudeSettings` recursively deep-merges nested objects, and setting any override key to `null` removes the inherited key:

```json
{
  "projects": {
    "x2x3studio/example": {
      "model": "claude-sonnet-5-5",
      "effort": "high",
      "env": {
        "CLAUDE_CODE_MAX_OUTPUT_TOKENS": "64000"
      },
      "claudeSettings": {
        "attribution": {
          "commit": "",
          "pr": ""
        }
      },
      "tasks": {
        "review": {
          "effort": "medium"
        }
      }
    }
  }
}
```

## Deployment (Cloudflare Workers Builds)

Production deployment to `https://agent-config.x2x3.com` is handled automatically by Cloudflare Workers Builds watching `main`:

- **Production branch**: `main`
- **Build command**: `npm run build`
- **Deploy command**: `npm run deploy`

`.github/workflows/ci.yml` runs validation and tests on PRs and pushes. `.github/workflows/version-sync.yml` runs daily at UTC 02:00 to sync upstream versions in `config.json` and push to `main`, triggering Cloudflare Workers Builds automatically.

## Local Development

```bash
npm ci
npm run validate
npm test
```
