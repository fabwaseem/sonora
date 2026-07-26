/** Client helpers for Sonora's local HTTP API. */

const KEY_MIRROR = "vs.api.keyMirror";

export type ApiAccessState = {
  require_api_key: boolean;
  has_api_key: boolean;
  allow_loopback_without_key: boolean;
  cors_origins: string[];
  docs_enabled: boolean;
  api_key: string | null;
  base_url: string;
  docs_url: string | null;
  openapi_url: string | null;
};

export type ApiRouteGroup = {
  id: string;
  label: string;
  description: string;
  routes: { method: string; path: string; summary: string }[];
};

export type ApiExample = {
  title: string;
  method: string;
  path: string;
  description: string;
  curl: string;
  body?: Record<string, unknown> | null;
};

export type ApiCatalog = {
  base_url: string;
  groups: ApiRouteGroup[];
  examples: ApiExample[];
};

export function readMirroredApiKey(): string {
  try {
    return localStorage.getItem(KEY_MIRROR) ?? "";
  } catch {
    return "";
  }
}

export function writeMirroredApiKey(key: string): void {
  try {
    if (key) localStorage.setItem(KEY_MIRROR, key);
    else localStorage.removeItem(KEY_MIRROR);
  } catch {
    /* ignore */
  }
}

/** Auth headers for studio → backend and external-style clients. */
export function apiAuthHeaders(): Record<string, string> {
  const key = readMirroredApiKey();
  if (!key) return {};
  return {
    "X-API-Key": key,
    Authorization: `Bearer ${key}`,
  };
}

export async function apiFetch(
  input: string,
  init?: RequestInit,
): Promise<Response> {
  const headers = new Headers(init?.headers ?? undefined);
  const auth = apiAuthHeaders();
  for (const [k, v] of Object.entries(auth)) {
    if (!headers.has(k)) headers.set(k, v);
  }
  // FormData must set its own multipart boundary — a pre-set Content-Type
  // (or some WebView Header merges) causes TypeError: Expected boundary…
  if (typeof FormData !== "undefined" && init?.body instanceof FormData) {
    headers.delete("Content-Type");
  }
  return fetch(input, { ...init, headers });
}

function apiRoot(backendUrl: string): string {
  const isTauri =
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);
  const isViteDev =
    typeof window !== "undefined" && window.location.port === "1420";
  const root = backendUrl.replace(/\/$/, "");
  return isViteDev && !isTauri ? "/api" : `${root}/api`;
}

async function jsonOrThrow<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const data = (await res.json()) as { detail?: string };
      if (data.detail) detail = data.detail;
    } catch {
      /* ignore */
    }
    throw new Error(detail || `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export async function fetchApiAccess(
  backendUrl: string,
): Promise<ApiAccessState> {
  const data = await jsonOrThrow<ApiAccessState>(
    await apiFetch(`${apiRoot(backendUrl)}/access`),
  );
  if (data.api_key) writeMirroredApiKey(data.api_key);
  return data;
}

export async function updateApiAccess(
  backendUrl: string,
  body: Partial<{
    require_api_key: boolean;
    allow_loopback_without_key: boolean;
    cors_origins: string[];
    docs_enabled: boolean;
    api_key: string;
  }>,
): Promise<ApiAccessState> {
  const data = await jsonOrThrow<ApiAccessState>(
    await apiFetch(`${apiRoot(backendUrl)}/access`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  if (data.api_key) writeMirroredApiKey(data.api_key);
  return data;
}

export async function rotateApiKey(backendUrl: string): Promise<ApiAccessState> {
  const data = await jsonOrThrow<ApiAccessState>(
    await apiFetch(`${apiRoot(backendUrl)}/access/rotate-key`, {
      method: "POST",
    }),
  );
  if (data.api_key) writeMirroredApiKey(data.api_key);
  return data;
}

export async function fetchApiCatalog(
  backendUrl: string,
): Promise<ApiCatalog> {
  return jsonOrThrow<ApiCatalog>(
    await apiFetch(`${apiRoot(backendUrl)}/access/catalog`),
  );
}
