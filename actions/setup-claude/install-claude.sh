#!/usr/bin/env bash
set -euo pipefail

CLI_VERSION="${SETUP_CLAUDE_CLI_VERSION:-}"
INSTALL_ROOT="${SETUP_CLAUDE_INSTALL_DIR:-${RUNNER_TEMP:-${TMPDIR:-/tmp}}/agent-config-claude-cli}"
FAIL_ON_ERROR="${SETUP_CLAUDE_FAIL_ON_INSTALL_ERROR:-false}"
JS_RUNTIME="${SETUP_CLAUDE_JS_RUNTIME:-}"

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

# Propagate js-runtime directory into PATH and wire bun when js-runtime points to bun.
if [ -n "$JS_RUNTIME" ]; then
  resolved_rt=""
  if [ -f "$JS_RUNTIME" ] && [ -x "$JS_RUNTIME" ]; then
    resolved_rt="$JS_RUNTIME"
  elif command -v "$JS_RUNTIME" >/dev/null 2>&1; then
    resolved_rt="$(command -v "$JS_RUNTIME")"
  fi
  if [ -n "$resolved_rt" ]; then
    rt_dir="$(dirname -- "$resolved_rt")"
    PATH="${rt_dir}:${PATH}"
    export PATH
    if [ -z "${SETUP_CLAUDE_BUN:-}" ] && [ "$(basename -- "$resolved_rt")" = "bun" ]; then
      SETUP_CLAUDE_BUN="$resolved_rt"
    fi
  fi
fi

# Canonicalize INSTALL_ROOT to a physical absolute path so symlinks and GITHUB_PATH are never relative.
if ! mkdir -p -- "$INSTALL_ROOT" 2>/dev/null; then
  fail_or_warn "Failed to create Claude CLI install directory: ${INSTALL_ROOT}"
fi
if ! INSTALL_ROOT="$(cd -- "$INSTALL_ROOT" && pwd -P)"; then
  fail_or_warn "Failed to resolve Claude CLI install directory: ${INSTALL_ROOT}"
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

verify_candidate() {
  local candidate="$1"
  [ -f "$candidate" ] && [ -x "$candidate" ] || return 1
  if grep -Fq 'Error: claude native binary not installed.' "$candidate" 2>/dev/null; then
    return 1
  fi
  "$candidate" --version </dev/null >/dev/null 2>&1
}

find_installed_claude() {
  local prefix="$1"
  local platform candidate
  if platform="$(detect_platform_suffix 2>/dev/null)"; then
    candidate="$prefix/node_modules/@anthropic-ai/claude-code-$platform/claude"
    if verify_candidate "$candidate"; then
      printf '%s\n' "$candidate"
      return 0
    fi
    if [ "${platform%%-*}" = "linux" ]; then
      candidate="$prefix/node_modules/@anthropic-ai/claude-code-$platform-musl/claude"
      if verify_candidate "$candidate"; then
        printf '%s\n' "$candidate"
        return 0
      fi
    fi
  fi

  candidate="$prefix/node_modules/@anthropic-ai/claude-code/cli.js"
  if verify_candidate "$candidate"; then
    printf '%s\n' "$candidate"
    return 0
  fi

  candidate="$prefix/node_modules/.bin/claude"
  if verify_candidate "$candidate"; then
    printf '%s\n' "$candidate"
    return 0
  fi

  return 1
}

acquire_lock() {
  local lock_dir="$1"
  local tries=0
  while ! mkdir -- "$lock_dir" 2>/dev/null; do
    tries=$((tries + 1))
    if [ "$tries" -ge 60 ]; then
      return 1
    fi
    sleep 1
  done
  return 0
}

run_installer_into_stage() {
  local installer="$1"
  local installer_bin="$2"
  local stage="$3"
  if [ "$installer" = "bun" ]; then
    (cd -- "$stage" && "$installer_bin" install --ignore-scripts --linker hoisted </dev/null) >&2
  else
    (cd -- "$stage" && "$installer_bin" install --omit=dev --ignore-scripts --no-audit --no-fund </dev/null) >&2
  fi
}

install_claude_code() {
  local version="$1"
  local prefix="$2"
  local bun_bin="" npm_bin=""
  local parent lock_dir stage attempt installed installer installer_bin

  if [ -n "${SETUP_CLAUDE_BUN:-}" ] && [ -f "$SETUP_CLAUDE_BUN" ] && [ -x "$SETUP_CLAUDE_BUN" ]; then
    bun_bin="$SETUP_CLAUDE_BUN"
  elif command -v bun >/dev/null 2>&1; then
    bun_bin="$(command -v bun)"
  fi
  if command -v npm >/dev/null 2>&1; then
    npm_bin="$(command -v npm)"
  fi

  if [ -z "$bun_bin" ] && [ -z "$npm_bin" ]; then
    echo "Neither bun nor npm is available to install @anthropic-ai/claude-code@${version}" >&2
    return 1
  fi

  parent="$(dirname -- "$prefix")"
  mkdir -p -- "$parent" || return 1
  lock_dir="$parent/.lock-${version}"

  local -a installers=()
  if [ -n "$bun_bin" ]; then
    installers+=("bun:${bun_bin}")
  fi
  if [ -n "$npm_bin" ]; then
    installers+=("npm:${npm_bin}")
  fi

  for spec in "${installers[@]}"; do
    installer="${spec%%:*}"
    installer_bin="${spec#*:}"

    for attempt in 1 2 3; do
      stage="$(mktemp -d "$parent/.stage-${version}.XXXXXX")" || return 1
      if [ -z "$stage" ] || [ ! -d "$stage" ]; then
        return 1
      fi
      if ! printf '{"private":true,"dependencies":{"@anthropic-ai/claude-code":"%s"}}\n' "$version" >"$stage/package.json"; then
        rm -rf -- "$stage"
        return 1
      fi

      installed=""
      if run_installer_into_stage "$installer" "$installer_bin" "$stage"; then
        installed="$(find_installed_claude "$stage" || true)"
      fi

      if [ -n "$installed" ]; then
        if acquire_lock "$lock_dir"; then
          if find_installed_claude "$prefix" >/dev/null 2>&1; then
            rm -rf -- "$stage"
            rmdir -- "$lock_dir" 2>/dev/null || true
            return 0
          fi
          rm -rf -- "$prefix"
          if mv -- "$stage" "$prefix" && find_installed_claude "$prefix" >/dev/null 2>&1; then
            rmdir -- "$lock_dir" 2>/dev/null || true
            return 0
          fi
          rm -rf -- "$prefix"
          rmdir -- "$lock_dir" 2>/dev/null || true
        fi
      fi

      rm -rf -- "$stage"
      if [ "$attempt" -lt 3 ]; then
        echo "Install of @anthropic-ai/claude-code@${version} via ${installer} failed (attempt ${attempt}/3); retrying" >&2
        sleep "$attempt"
      fi
    done

    if [ "${#installers[@]}" -gt 1 ]; then
      echo "Installer ${installer} exhausted retries for @anthropic-ai/claude-code@${version}; trying next available installer" >&2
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

mkdir -p -- "${PREFIX}/bin" || fail_or_warn "Failed to create bin directory under ${PREFIX}"
BIN_LINK="${PREFIX}/bin/claude"
ln -sfn -- "$CLAUDE_BIN" "$BIN_LINK" || fail_or_warn "Failed to symlink ${BIN_LINK}"

if ! VERSION_OUT="$("$BIN_LINK" --version </dev/null 2>&1)"; then
  rm -f -- "$BIN_LINK"
  fail_or_warn "Installed Claude CLI at ${BIN_LINK} failed --version check"
fi

echo "Installed @anthropic-ai/claude-code@${CLI_VERSION} at ${BIN_LINK} (${VERSION_OUT})"

emit_output "$BIN_LINK"
if [ -n "${GITHUB_PATH:-}" ]; then
  printf '%s\n' "${PREFIX}/bin" >>"$GITHUB_PATH"
fi
if [ -n "${GITHUB_ENV:-}" ]; then
  printf 'CLAUDE_EXECUTABLE=%s\n' "$BIN_LINK" >>"$GITHUB_ENV"
fi
