import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import type {
  ProjectSummary,
  SessionSummary,
  Transcript,
  Entry,
  SessionMeta,
  UserEntry,
  AssistantEntry,
  ContentBlock,
} from "./types.js";
import { dirSafe, parseJsonLine } from "./util.js";
import { evictCachedProject, evictCachedSession, summarizeCached } from "./summaryCache.js";

/**
 * Cursor and grok-cursor both keep one jsonl per chat:
 *   <projectsRoot>/<projectId>/agent-transcripts/<chatId>/<chatId>.jsonl
 * Each line is {"role":"user"|"assistant","message":{"content":[...]}}.
 * There are no uuid / parentUuid / timestamp fields, so we synthesize a
 * linear chain the rest of the viewer already understands.
 */
export interface AgentTranscriptSidecar {
  customTitle?: string;
  startedAt?: string;
  endedAt?: string;
}

export interface AgentTranscriptStore {
  projectsRoot: string;
  listProjects: () => Promise<ProjectSummary[]>;
  listSessions: (projectId: string) => Promise<SessionSummary[]>;
  sessionFilePath: (projectId: string, sessionId: string) => string;
  parseSession: (projectId: string, sessionId: string, filePath: string) => Promise<Transcript>;
  deleteProject: (projectId: string) => Promise<void>;
  deleteSession: (projectId: string, sessionId: string) => Promise<void>;
  enumerateFiles: () => Promise<
    Array<{ projectId: string; sessionId: string; file: string; mtime: number }>
  >;
}

export function decodeAgentProjectId(id: string): string {
  if (!id) return id;
  if (id.startsWith("-")) {
    return "/" + id.slice(1).replace(/-/g, "/");
  }
  const m = id.match(/^([A-Za-z])-(.+)$/);
  if (m) {
    return `${m[1].toUpperCase()}:\\` + m[2].replace(/-/g, "\\");
  }
  return id;
}

function cleanUserText(raw: string): string {
  const joined = raw.trim();
  if (!joined) return "";
  const queries = [...joined.matchAll(/<user_query>([\s\S]*?)<\/user_query>/g)].map((m) =>
    m[1].trim()
  );
  if (queries.length > 0) return queries.filter(Boolean).join("\n\n");
  return joined.replace(/<timestamp>[\s\S]*?<\/timestamp>/g, "").trim();
}

function firstUserText(content: any): string {
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const b of content) {
    if (b?.type === "text" && typeof b.text === "string") parts.push(b.text);
  }
  return cleanUserText(parts.join("\n"));
}

export function createAgentTranscriptStore(opts: {
  cacheKey: string;
  projectsRoot: string;
  /** Extra label/time stored beside the jsonl (grok-cursor meta.json). */
  readSidecar?: (sessionId: string) => Promise<AgentTranscriptSidecar | null>;
  sidecarPath?: (sessionId: string) => string | undefined;
}): AgentTranscriptStore {
  const { cacheKey, projectsRoot } = opts;

  function transcriptsRoot(projectId: string): string {
    return path.join(projectsRoot, projectId, "agent-transcripts");
  }

  function chatJsonlPath(projectId: string, chatId: string): string {
    return path.join(transcriptsRoot(projectId), chatId, `${chatId}.jsonl`);
  }

  async function listChatFiles(
    projectId: string
  ): Promise<Array<{ chatId: string; file: string }>> {
    const root = transcriptsRoot(projectId);
    const subs = await dirSafe(root);
    const out: Array<{ chatId: string; file: string }> = [];
    for (const d of subs) {
      if (!d.isDirectory()) continue;
      const file = chatJsonlPath(projectId, d.name);
      if (fs.existsSync(file)) out.push({ chatId: d.name, file });
    }
    return out;
  }

  function assertSafeId(id: string): void {
    if (!id || id.includes("..") || id.includes("/") || id.includes("\\") || id.includes("\0")) {
      throw new Error("invalid id");
    }
  }

  async function applySidecar(
    sessionId: string,
    target: { customTitle?: string; startedAt?: string; endedAt?: string }
  ): Promise<void> {
    if (!opts.readSidecar) return;
    const side = await opts.readSidecar(sessionId);
    if (!side) return;
    if (side.customTitle) target.customTitle = side.customTitle;
    if (side.startedAt) target.startedAt = side.startedAt;
    if (side.endedAt) target.endedAt = side.endedAt;
  }

  async function listProjects(): Promise<ProjectSummary[]> {
    if (!fs.existsSync(projectsRoot)) return [];
    const dirents = await fs.promises.readdir(projectsRoot, { withFileTypes: true });
    const out: ProjectSummary[] = [];
    for (const d of dirents) {
      if (!d.isDirectory()) continue;
      const chats = await listChatFiles(d.name);
      if (chats.length === 0) continue;
      let lastModified = 0;
      for (const { file } of chats) {
        try {
          const st = await fs.promises.stat(file);
          if (st.mtimeMs > lastModified) lastModified = st.mtimeMs;
        } catch {}
      }
      out.push({
        id: d.name,
        cwd: decodeAgentProjectId(d.name),
        sessionCount: chats.length,
        lastModified: lastModified ? new Date(lastModified).toISOString() : "",
        revealPath: transcriptsRoot(d.name),
      });
    }
    out.sort((a, b) => (b.lastModified || "").localeCompare(a.lastModified || ""));
    return out;
  }

  async function summarize(
    projectId: string,
    sessionId: string,
    filePath: string
  ): Promise<SessionSummary> {
    const st = await fs.promises.stat(filePath);
    const endedAt = new Date(st.mtimeMs).toISOString();
    const summary: SessionSummary = {
      sessionId,
      projectId,
      cwd: decodeAgentProjectId(projectId),
      messageCount: 0,
      endedAt,
      startedAt: endedAt,
      revealPath: filePath,
    };

    const stream = fs.createReadStream(filePath, { encoding: "utf8" });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    for await (const line of rl) {
      const o = parseJsonLine(line);
      if (!o) continue;
      if (o.role !== "user" && o.role !== "assistant") continue;
      summary.messageCount++;
      if (o.role === "user" && !summary.firstUserText) {
        const t = firstUserText(o.message?.content);
        if (t) summary.firstUserText = t.slice(0, 300);
      }
    }
    await applySidecar(sessionId, summary);
    return summary;
  }

  async function listSessions(projectId: string): Promise<SessionSummary[]> {
    const chats = await listChatFiles(projectId);
    const settled = await Promise.all(
      chats.map(({ chatId, file }) => {
        const extra = opts.sidecarPath?.(chatId);
        const watch = extra ? [file, extra] : [file];
        return summarizeCached(cacheKey, file, watch, () => summarize(projectId, chatId, file));
      })
    );
    const results = settled.filter((s): s is SessionSummary => s != null);
    results.sort((a, b) => (b.endedAt || "").localeCompare(a.endedAt || ""));
    return results;
  }

  async function parseSession(
    projectId: string,
    sessionId: string,
    filePath: string
  ): Promise<Transcript> {
    const st = await fs.promises.stat(filePath);
    const endedAt = new Date(st.mtimeMs).toISOString();
    const meta: SessionMeta = {
      sessionId,
      projectId,
      cwd: decodeAgentProjectId(projectId),
      messageCount: 0,
      startedAt: endedAt,
      endedAt,
    };
    await applySidecar(sessionId, meta);
    const entries: Entry[] = [];
    const byUuid: Record<string, Entry> = {};

    const stream = fs.createReadStream(filePath, { encoding: "utf8" });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

    let idx = 0;
    let prevUuid: string | null = null;
    let toolCounter = 0;
    const stamp = meta.endedAt || endedAt;

    for await (const line of rl) {
      const o = parseJsonLine(line);
      if (!o) continue;
      if (o.role !== "user" && o.role !== "assistant") continue;

      const uuid = `${sessionId}:${idx}`;
      idx++;
      const rawContent = Array.isArray(o.message?.content) ? o.message.content : [];

      let entry: Entry;
      if (o.role === "user") {
        const textParts: string[] = [];
        for (const b of rawContent) {
          if (b?.type === "text" && typeof b.text === "string") textParts.push(b.text);
        }
        const content = cleanUserText(textParts.length > 0 ? textParts.join("\n\n") : "");
        const ue: UserEntry = {
          uuid,
          parentUuid: prevUuid,
          timestamp: stamp,
          isSidechain: false,
          kind: "user",
          content,
          isMeta: false,
        };
        entry = ue;
      } else {
        const content: ContentBlock[] = [];
        for (const b of rawContent) {
          if (!b || typeof b !== "object") continue;
          if (b.type === "text" && typeof b.text === "string") {
            content.push({ type: "text", text: b.text });
          } else if (b.type === "tool_use") {
            toolCounter++;
            content.push({
              type: "tool_use",
              id: `${sessionId}:tool:${toolCounter}`,
              name: typeof b.name === "string" ? b.name : "tool",
              input: b.input ?? {},
            });
          }
        }
        const ae: AssistantEntry = {
          uuid,
          parentUuid: prevUuid,
          timestamp: stamp,
          isSidechain: false,
          kind: "assistant",
          content,
        };
        entry = ae;
      }

      entries.push(entry);
      byUuid[uuid] = entry;
      prevUuid = uuid;
      meta.messageCount++;
    }

    const childrenOf: Record<string, string[]> = {};
    for (const e of entries) {
      if (e.parentUuid && byUuid[e.parentUuid]) {
        (childrenOf[e.parentUuid] ??= []).push(e.uuid);
      }
    }
    const roots = entries.length > 0 ? [entries[0].uuid] : [];
    return { meta, entries, byUuid, childrenOf, roots, sidechainsByParent: {} };
  }

  async function deleteProject(projectId: string): Promise<void> {
    assertSafeId(projectId);
    const dir = path.join(projectsRoot, projectId, "agent-transcripts");
    const resolved = path.resolve(dir);
    if (!resolved.startsWith(path.resolve(projectsRoot) + path.sep)) {
      throw new Error("path escapes projects root");
    }
    if (!fs.existsSync(dir)) throw new Error("project not found");
    evictCachedProject(cacheKey, projectId);
    await fs.promises.rm(dir, { recursive: true, force: true });
  }

  async function deleteSession(projectId: string, sessionId: string): Promise<void> {
    assertSafeId(projectId);
    assertSafeId(sessionId);
    const dir = path.join(projectsRoot, projectId, "agent-transcripts", sessionId);
    const resolved = path.resolve(dir);
    if (!resolved.startsWith(path.resolve(projectsRoot) + path.sep)) {
      throw new Error("path escapes projects root");
    }
    if (!fs.existsSync(dir)) throw new Error("session not found");
    evictCachedSession(cacheKey, sessionId);
    await fs.promises.rm(dir, { recursive: true, force: true });
  }

  async function enumerateFiles(): Promise<
    Array<{ projectId: string; sessionId: string; file: string; mtime: number }>
  > {
    if (!fs.existsSync(projectsRoot)) return [];
    const out: Array<{ projectId: string; sessionId: string; file: string; mtime: number }> = [];
    const projDirs = await fs.promises.readdir(projectsRoot, { withFileTypes: true });
    for (const d of projDirs) {
      if (!d.isDirectory()) continue;
      const projectId = d.name;
      let chatDirs: fs.Dirent[];
      try {
        chatDirs = await fs.promises.readdir(transcriptsRoot(projectId), { withFileTypes: true });
      } catch {
        continue;
      }
      for (const c of chatDirs) {
        if (!c.isDirectory()) continue;
        const file = chatJsonlPath(projectId, c.name);
        try {
          const st = await fs.promises.stat(file);
          out.push({ projectId, sessionId: c.name, file, mtime: st.mtimeMs });
        } catch {
          // ignore
        }
      }
    }
    return out;
  }

  return {
    projectsRoot,
    listProjects,
    listSessions,
    sessionFilePath: chatJsonlPath,
    parseSession,
    deleteProject,
    deleteSession,
    enumerateFiles,
  };
}
