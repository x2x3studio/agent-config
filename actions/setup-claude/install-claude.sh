#!/usr/bin/env bash
set -euo pipefail

CLI_VERSION="${SETUP_CLAUDE_CLI_VERSION:-}"
INSTALL_ROOT="${SETUP_CLAUDE_INSTALL_DIR:-${RUNNER_TEMP:-${TMPDIR:-/tmp}}/agent-config-claude-cli}"
FAIL_ON_ERROR="${SETUP_CLAUDE_FAIL_ON_INSTALL_ERROR:-false}"

emit_output() {
  local value="$1"
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    printf 'claude_bin=%s\n' "$value" >>"$GITHUB_OUTPUT"
  fi
}

fail_or_warn() {
  local msg="$1"
  emit_output ""
  if [ "$FAIL_ON_ERROR" = "true" ]; then
    echo "::error::${msg}" >&2
    exit 1
  fi
  echo "::warning::${msg}; falling back to runner default claude" >&2
  exit 0
}

if [ -z "$CLI_VERSION" ]; then
  fail_or_warn "No Claude CLI version resolved"
fi

if [[ ! "$CLI_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
  fail_or_warn "Invalid Claude CLI semver: ${CLI_VERSION}"
fi

detect_platform_suffix() {
  local os arch
  case "$(uname -s)" in
    Linux) os="linux" ;;
    Darwin) os="darwin" ;;
    *) return 1 ;;
  esac
  case "$(uname -m)" in
    x86_64|amd64) arch="x64" ;;
    aarch64|arm64) arch="arm64" ;;
    *) return 1 ;;
  esac
  printf '%s-%s\n' "$os" "$arch"
}

find_installed_claude() {
  local prefix="$1"
  local platform candidate
  if platform="$(detect_platform_suffix 2>/dev/null)"; then
    candidate="$prefix/node_modules/@anthropic-ai/claude-code-$platform/claude"
    if [ -f "$candidate" ] && [ -x "$candidate" ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
    if [ "${platform%%-*}" = "linux" ]; then
      candidate="$prefix/node_modules/@anthropic-ai/claude-code-$platform-musl/claude"
      if [ -f "$candidate" ] && [ -x "$candidate" ]; then
        printf '%s\n' "$candidate"
        return 0
      fi
    fi
  fi

  candidate="$prefix/node_modules/@anthropic-ai/claude-code/cli.js"
  if [ -f "$candidate" ] && [ -x "$candidate" ]; then
    printf '%s\n' "$candidate"
    return 0
  fi

  candidate="$prefix/node_modules/.bin/claude"
  if [ -f "$candidate" ] && [ -x "$candidate" ] \
    && ! grep -Fq 'Error: claude native binary not installed.' "$candidate" 2>/dev/null; then
    printf '%s\n' "$candidate"
    return 0
  fi

  return 1
}

install_claude_code() {
  local version="$1"
  local prefix="$2"
  local installer="" installer_bin=""
  local parent stage attempt installed

  if [ -n "${SETUP_CLAUDE_BUN:-}" ] && [ -x "$SETUP_CLAUDE_BUN" ]; then
    installer="bun"
    installer_bin="$SETUP_CLAUDE_BUN"
  elif command -v bun >/dev/null 2>&1; then
    installer="bun"
    installer_bin="$(command -v bun)"
  elif command -v npm >/dev/null 2>&1; then
    installer="npm"
    installer_bin="$(command -v npm)"
  else
    echo "Neither bun nor npm is available to install @anthropic-ai/claude-code@${version}" >&2
    return 1
  fi

  parent="$(dirname "$prefix")"
  mkdir -p "$parent"

  for attempt in 1 2 3; do
    stage="$(mktemp -d "$parent/.stage-${version}.XXXXXX")"
    printf '{"private":true,"dependencies":{"@anthropic-ai/claude-code":"%s"}}\n' "$version" >"$stage/package.json"

    if [ "$installer" = "bun" ]; then
      if (cd "$stage" && "$installer_bin" install --production --ignore-scripts) >&2; then
        installed="$(find_installed_claude "$stage" || true)"
      else
        installed=""
      fi
    else
      if (cd "$stage" && "$installer_bin" install --omit=dev --ignore-scripts --no-audit --no-fund) >&2; then
        installed="$(find_installed_claude "$stage" || true)"
      else
        installed=""
      fi
    fi

    if [ -n "$installed" ]; then
      if mv "$stage" "$prefix" 2>/dev/null; then
        return 0
      fi
      if find_installed_claude "$prefix" >/dev/null 2>&1; then
        rm -rf "$stage"
        return 0
      fi
      rm -rf "$prefix"
      if mv "$stage" "$prefix" 2>/dev/null; then
        return 0
      fi
    fi

    rm -rf "$stage"
    if [ "$attempt" -lt 3 ]; then
      echo "Install of @anthropic-ai/claude-code@${version} failed (attempt ${attempt}/3); retrying" >&2
      sleep "$attempt"
    fi
  done

  return 1
}

PREFIX="${INSTALL_ROOT}/${CLI_VERSION}"
CLAUDE_BIN="$(find_installed_claude "$PREFIX" || true)"
if [ -z "$CLAUDE_BIN" ]; then
  if install_claude_code "$CLI_VERSION" "$PREFIX"; then
    CLAUDE_BIN="$(find_installed_claude "$PREFIX" || true)"
  fi
fi

if [ -z "$CLAUDE_BIN" ]; then
  fail_or_warn "Failed to install @anthropic-ai/claude-code@${CLI_VERSION}"
fi

mkdir -p "${PREFIX}/bin"
BIN_LINK="${PREFIX}/bin/claude"
ln -sfn "$CLAUDE_BIN" "$BIN_LINK"

echo "Installed @anthropic-ai/claude-code@${CLI_VERSION} at ${BIN_LINK}"
"$BIN_LINK" --version || true

emit_output "$BIN_LINK"
if [ -n "${GITHUB_PATH:-}" ]; then
  printf '%s\n' "${PREFIX}/bin" >>"$GITHUB_PATH"
fi
if [ -n "${GITHUB_ENV:-}" ]; then
  printf 'CLAUDE_EXECUTABLE=%s\n' "$BIN_LINK" >>"$GITHUB_ENV"
fi
