const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function getOwn(obj, key) {
  if (!isPlainObject(obj) || DANGEROUS_KEYS.has(key)) return null;
  return Object.hasOwn(obj, key) ? obj[key] : null;
}

function cloneJsonValue(value) {
  if (Array.isArray(value)) {
    return value.map(cloneJsonValue);
  }
  if (isPlainObject(value)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (DANGEROUS_KEYS.has(k)) continue;
      out[k] = cloneJsonValue(v);
    }
    return out;
  }
  return value;
}

function mergeEnv(base, override) {
  const result = {};
  if (isPlainObject(base)) {
    for (const [key, value] of Object.entries(base)) {
      if (DANGEROUS_KEYS.has(key) || value === null || value === undefined) continue;
      result[key] = value;
    }
  }
  if (!isPlainObject(override)) return result;
  for (const [key, value] of Object.entries(override)) {
    if (DANGEROUS_KEYS.has(key)) continue;
    if (value === null) {
      delete result[key];
    } else if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
}

function deepMergeSettings(base, override) {
  const result = isPlainObject(base) ? cloneJsonValue(base) : {};
  if (!isPlainObject(override)) return result;
  for (const [key, value] of Object.entries(override)) {
    if (DANGEROUS_KEYS.has(key)) continue;
    if (value === null) {
      delete result[key];
    } else if (value !== undefined) {
      if (isPlainObject(value) && isPlainObject(result[key])) {
        result[key] = deepMergeSettings(result[key], value);
      } else {
        result[key] = cloneJsonValue(value);
      }
    }
  }
  return result;
}

function mergeAgentLayer(base, override) {
  if (!override) {
    return {
      provider: base.provider,
      model: base.model,
      thinking: base.thinking,
      effort: base.effort,
      mode: base.mode,
      env: mergeEnv(base.env, null),
      claudeSettings: deepMergeSettings(base.claudeSettings, null),
    };
  }

  return {
    provider: override.provider ?? base.provider,
    model: override.model ?? base.model,
    thinking: override.thinking ?? base.thinking,
    effort: override.effort ?? base.effort,
    mode: override.mode ?? base.mode,
    env: mergeEnv(base.env, override.env),
    claudeSettings: deepMergeSettings(base.claudeSettings, override.claudeSettings),
  };
}

function finalizeResolved(resolved, config, revision, extra) {
  return {
    ...resolved,
    providerModel: `${resolved.provider}/${resolved.model}`,
    versions: cloneJsonValue(config.versions),
    revision,
    ...extra,
  };
}

export function resolveDefault(config, revision) {
  const resolved = mergeAgentLayer(config.default, null);
  return finalizeResolved(resolved, config, revision, {
    matchedProject: null,
  });
}

export function resolveProject(config, revision, owner, repo) {
  const projectKey = `${owner}/${repo}`;
  const projectOverride = getOwn(config.projects, projectKey);
  const resolved = mergeAgentLayer(config.default, projectOverride);
  return finalizeResolved(resolved, config, revision, {
    matchedProject: projectOverride ? projectKey : null,
  });
}

export function resolveProjectTask(config, revision, owner, repo, task) {
  const projectKey = `${owner}/${repo}`;
  const projectOverride = getOwn(config.projects, projectKey);
  const taskOverride = projectOverride
    ? getOwn(projectOverride.tasks, task)
    : null;

  const afterProject = mergeAgentLayer(config.default, projectOverride);
  const resolved = mergeAgentLayer(afterProject, taskOverride);

  return finalizeResolved(resolved, config, revision, {
    matchedProject: projectOverride ? projectKey : null,
    matchedTask: taskOverride ? task : null,
  });
}
