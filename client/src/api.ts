import type {
  ProjectSummary,
  SessionSummary,
  Transcript,
  Entry,
  SearchHit,
  PageResult,
  FavoriteItem,
  FavoriteRecord,
} from "./types";

export type Source =
  | "claude"
  | "cursor"
  | "codex"
  | "grok"
  | "grok-cursor"
  | "antigravity"
  | "orca";
// The top selector also offers the aggregated cross-tool view and favorites.
export type View = Source | "all" | "favorites";
export type ProjectSearchScope = { source: Source; projectId: string };
export type SearchRole = "all" | "user" | "assistant";

/** Default page size for progressive list loading (scroll for more). */
export const LIST_PAGE_SIZE = 40;

export type { PageResult };

function withSource(url: string, source: View): string {
  if (source === "claude") return url; // keep default URLs clean
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}source=${source}`;
}

function withPage(url: string, offset: number, limit: number): string {
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}offset=${offset}&limit=${limit}`;
}

function withFresh(url: string, fresh?: boolean): string {
  if (!fresh) return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}fresh=1`;
}

function listOpts(fresh?: boolean): RequestInit | undefined {
  return fresh ? { cache: "no-store" } : undefined;
}

/** HTTP error with status so callers can distinguish 404 (stale selection) etc. */
export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export function isNotFoundError(e: unknown): boolean {
  return e instanceof ApiError && e.status === 404;
}

async function j<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, init);
  if (!r.ok) {
    let msg = `${r.status} ${r.statusText}`;
    try {
      const body = await r.json();
      if (body?.error) msg = String(body.error);
    } catch {
      // keep statusText
    }
    throw new ApiError(r.status, msg);
  }
  return r.json() as Promise<T>;
}

// After JSON.parse, `entries[i]` and `byUuid[uuid]` are distinct objects even
// though the server meant them as the same node. Rebuild byUuid from entries
// so both sides share a single reference per entry — cuts ~half the transcript
// memory for long sessions.
async function loadTranscript(
  projectId: string,
  sessionId: string,
  source: Source
): Promise<Transcript> {
  const t = await j<Transcript>(
    withSource(
      `/api/sessions/${encodeURIComponent(projectId)}/${encodeURIComponent(sessionId)}`,
      source
    )
  );
  const byUuid: Record<string, Entry> = {};
  for (const e of t.entries) byUuid[e.uuid] = e;
  t.byUuid = byUuid;
  return t;
}

async function del(url: string): Promise<void> {
  const r = await fetch(url, { method: "DELETE" });
  if (!r.ok) {
    let msg = `${r.status} ${r.statusText}`;
    try {
      const body = await r.json();
      if (body?.error) msg = body.error;
    } catch {}
    throw new Error(msg);
  }
}

async function put<T>(url: string, body: unknown): Promise<T> {
  return j<T>(url, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function delJson(url: string, body: unknown): Promise<void> {
  const r = await fetch(url, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    let msg = `${r.status} ${r.statusText}`;
    try {
      const b = await r.json();
      if (b?.error) msg = b.error;
    } catch {}
    throw new Error(msg);
  }
}

async function patch(url: string, body: unknown): Promise<void> {
  const r = await fetch(url, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    let msg = `${r.status} ${r.statusText}`;
    try {
      const b = await r.json();
      if (b?.error) msg = b.error;
    } catch {}
    throw new Error(msg);
  }
}

export const api = {
  projects: (
    source: Source = "claude",
    offset = 0,
    limit = LIST_PAGE_SIZE,
    fresh = false
  ) =>
    j<PageResult<ProjectSummary>>(
      withFresh(
        withPage(withSource("/api/projects", source), offset, limit),
        fresh
      ),
      listOpts(fresh)
    ),
  sessions: (
    projectId: string,
    source: Source = "claude",
    offset = 0,
    limit = LIST_PAGE_SIZE,
    fresh = false
  ) =>
    j<PageResult<SessionSummary>>(
      withFresh(
        withPage(
          withSource(
            `/api/projects/${encodeURIComponent(projectId)}/sessions`,
            source
          ),
          offset,
          limit
        ),
        fresh
      ),
      listOpts(fresh)
    ),
  // Aggregated cross-tool listings. Each row carries its own `source`.
  allProjects: (offset = 0, limit = LIST_PAGE_SIZE, fresh = false) =>
    j<PageResult<ProjectSummary>>(
      withFresh(withPage("/api/all/projects", offset, limit), fresh),
      listOpts(fresh)
    ),
  allSessions: (offset = 0, limit = LIST_PAGE_SIZE, fresh = false) =>
    j<PageResult<SessionSummary>>(
      withFresh(withPage("/api/all/sessions", offset, limit), fresh),
      listOpts(fresh)
    ),
  session: loadTranscript,
  search: (
    q: string,
    source: View = "claude",
    projectId?: string,
    since?: string,
    until?: string,
    projectScopes?: ProjectSearchScope[],
    role: SearchRole = "all"
  ) => {
    let url = `/api/search?q=${encodeURIComponent(q)}`;
    if (projectId) url += `&projectId=${encodeURIComponent(projectId)}`;
    if (projectScopes?.length) {
      url += `&projectScopes=${encodeURIComponent(JSON.stringify(projectScopes))}`;
    }
    if (role !== "all") url += `&role=${encodeURIComponent(role)}`;
    if (since) url += `&since=${encodeURIComponent(since)}`;
    if (until) url += `&until=${encodeURIComponent(until)}`;
    // Search GETs must not be reused: a cached "不限" body would make
    // the User / Agent dropdown look like it did nothing.
    return j<SearchHit[]>(withSource(url, source), { cache: "no-store" });
  },
  deleteProject: (projectId: string, source: Source = "claude") =>
    del(withSource(`/api/projects/${encodeURIComponent(projectId)}`, source)),
  deleteSession: (projectId: string, sessionId: string, source: Source = "claude") =>
    del(
      withSource(
        `/api/sessions/${encodeURIComponent(projectId)}/${encodeURIComponent(sessionId)}`,
        source
      )
    ),
  renameSession: (
    projectId: string,
    sessionId: string,
    customTitle: string,
    source: Source = "claude"
  ) =>
    patch(
      withSource(
        `/api/sessions/${encodeURIComponent(projectId)}/${encodeURIComponent(sessionId)}`,
        source
      ),
      { customTitle }
    ),
  favorites: () => j<FavoriteItem[]>("/api/favorites"),
  saveFavorite: (body: {
    source: Source;
    projectId: string;
    sessionId: string;
    note?: string;
  }) => put<FavoriteRecord>("/api/favorites", body),
  removeFavorite: (body: { source: Source; projectId: string; sessionId: string }) =>
    delJson("/api/favorites", body),
  // Opens the local file manager at the folder backing a project (sessionId
  // omitted) or the specific session file (sessionId set).
  reveal: async (projectId: string, sessionId: string | undefined, source: Source = "claude") => {
    const r = await fetch(withSource("/api/reveal", source), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, sessionId }),
    });
    if (!r.ok) {
      let msg = `${r.status} ${r.statusText}`;
      try {
        const b = await r.json();
        if (b?.error) msg = b.error;
      } catch {}
      throw new Error(msg);
    }
  },
};
