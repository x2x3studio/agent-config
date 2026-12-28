import { CONFIG, REVISION } from "./generated-config.js";
import {
  resolveDefault,
  resolveProject,
  resolveProjectTask,
} from "./resolve.js";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept",
};

const OK_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "public, max-age=60",
  ...CORS_HEADERS,
};

const ERROR_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  ...CORS_HEADERS,
};

const SEG = "([A-Za-z0-9._-]+)";
const PROJECTS_TASK_ROUTE_RE = new RegExp(
  `^/v1/projects/${SEG}/${SEG}/tasks/${SEG}$`,
);
const PROJECTS_ROUTE_RE = new RegExp(`^/v1/projects/${SEG}/${SEG}$`);
const SHORT_TASKS_ROUTE_RE = new RegExp(`^/v1/${SEG}/${SEG}/tasks/${SEG}$`);
const SHORT_TASK_ROUTE_RE = new RegExp(`^/v1/${SEG}/${SEG}/${SEG}$`);
const SHORT_PROJECT_ROUTE_RE = new RegExp(`^/v1/${SEG}/${SEG}$`);

function jsonResponse(body, status = 200, isHead = false, extraHeaders = null) {
  const base = status >= 400 ? ERROR_HEADERS : OK_HEADERS;
  const headers = extraHeaders ? { ...base, ...extraHeaders } : base;
  return new Response(isHead ? null : `${JSON.stringify(body, null, 2)}\n`, {
    status,
    headers,
  });
}

function normalizePath(rawPathname) {
  return rawPathname.length > 1 ? rawPathname.replace(/\/+$/, "") : rawPathname;
}

export function createHandler(config, revision) {
  return function handleRequest(request) {
    const method = request.method.toUpperCase();
    if (method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (method !== "GET" && method !== "HEAD") {
      return jsonResponse({ error: "Method Not Allowed" }, 405, false, {
        Allow: "GET, HEAD, OPTIONS",
      });
    }

    const isHead = method === "HEAD";
    const { pathname: rawPathname } = new URL(request.url);
    const pathname = normalizePath(rawPathname);

    if (pathname.toLowerCase().endsWith(".json")) {
      return jsonResponse({ error: "Not Found", path: rawPathname }, 404, isHead);
    }

    if (pathname === "/health") {
      return jsonResponse({ ok: true, revision }, 200, isHead);
    }
    if (pathname === "/v1/default") {
      return jsonResponse(resolveDefault(config, revision), 200, isHead);
    }
    if (pathname === "/v1/versions") {
      return jsonResponse({ revision, ...config.versions }, 200, isHead);
    }
    if (pathname === "/v1/config") {
      return jsonResponse({ revision, ...config }, 200, isHead);
    }

    const projectsTaskMatch = PROJECTS_TASK_ROUTE_RE.exec(pathname);
    if (projectsTaskMatch) {
      const [, owner, repo, task] = projectsTaskMatch;
      return jsonResponse(
        resolveProjectTask(config, revision, owner, repo, task),
        200,
        isHead,
      );
    }

    const projectsMatch = PROJECTS_ROUTE_RE.exec(pathname);
    if (projectsMatch) {
      const [, owner, repo] = projectsMatch;
      return jsonResponse(
        resolveProject(config, revision, owner, repo),
        200,
        isHead,
      );
    }

    const shortTasksMatch = SHORT_TASKS_ROUTE_RE.exec(pathname);
    if (shortTasksMatch && shortTasksMatch[1] !== "projects") {
      const [, owner, repo, task] = shortTasksMatch;
      return jsonResponse(
        resolveProjectTask(config, revision, owner, repo, task),
        200,
        isHead,
      );
    }

    const shortTaskMatch = SHORT_TASK_ROUTE_RE.exec(pathname);
    if (
      shortTaskMatch &&
      shortTaskMatch[1] !== "projects" &&
      shortTaskMatch[3] !== "tasks"
    ) {
      const [, owner, repo, task] = shortTaskMatch;
      return jsonResponse(
        resolveProjectTask(config, revision, owner, repo, task),
        200,
        isHead,
      );
    }

    const shortProjectMatch = SHORT_PROJECT_ROUTE_RE.exec(pathname);
    if (shortProjectMatch && shortProjectMatch[1] !== "projects") {
      const [, owner, repo] = shortProjectMatch;
      return jsonResponse(
        resolveProject(config, revision, owner, repo),
        200,
        isHead,
      );
    }

    return jsonResponse({ error: "Not Found", path: rawPathname }, 404, isHead);
  };
}

export default {
  fetch: createHandler(CONFIG, REVISION),
};
