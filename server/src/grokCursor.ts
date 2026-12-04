import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createAgentTranscriptStore,
  type AgentTranscriptSidecar,
} from "./agentTranscripts.js";

/**
 * grok-cursor (Grok running inside Cursor) keeps its own home, separate from
 * ~/.grok and from Cursor's ~/.cursor:
 *   ~/.grok-cursor/agent-host/projects/<projectId>/agent-transcripts/<id>/<id>.jsonl
 * Titles live in ~/.grok-cursor/agent-host/sessions/<id>/meta.json.
 */
export const GROK_CURSOR_HOME = process.env.GROK_CURSOR_HOME
  ? path.resolve(process.env.GROK_CURSOR_HOME)
  : path.join(os.homedir(), ".grok-cursor");

const SESSIONS_ROOT = path.join(GROK_CURSOR_HOME, "agent-host", "sessions");

function metaPath(sessionId: string): string {
  return path.join(SESSIONS_ROOT, sessionId, "meta.json");
}

function isoFromMs(value: unknown): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const ms = value > 1e12 ? value : value * 1000;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

async function readSidecar(sessionId: string): Promise<AgentTranscriptSidecar | null> {
  try {
    const raw = await fs.promises.readFile(metaPath(sessionId), "utf8");
    const o = JSON.parse(raw) as {
      title?: unknown;
      createdAtMs?: unknown;
      updatedAtMs?: unknown;
    };
    const title = typeof o.title === "string" ? o.title.trim() : "";
    return {
      customTitle: title || undefined,
      startedAt: isoFromMs(o.createdAtMs),
      endedAt: isoFromMs(o.updatedAtMs),
    };
  } catch {
    return null;
  }
}

const store = createAgentTranscriptStore({
  cacheKey: "grok-cursor",
  projectsRoot: path.join(GROK_CURSOR_HOME, "agent-host", "projects"),
  readSidecar,
  sidecarPath: metaPath,
});

export const GROK_CURSOR_PROJECTS_ROOT = store.projectsRoot;
export const listGrokCursorProjects = store.listProjects;
export const listGrokCursorSessions = store.listSessions;
export const parseGrokCursorSession = store.parseSession;
export const grokCursorSessionFilePath = store.sessionFilePath;
export const deleteGrokCursorProject = store.deleteProject;
export const deleteGrokCursorSession = store.deleteSession;
export const enumerateGrokCursorFiles = store.enumerateFiles;
