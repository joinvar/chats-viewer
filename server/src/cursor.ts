import os from "node:os";
import path from "node:path";
import { createAgentTranscriptStore, decodeAgentProjectId } from "./agentTranscripts.js";

/**
 * Cursor stores agent transcripts under
 *   ~/.cursor/projects/<projectId>/agent-transcripts/<chatId>/<chatId>.jsonl
 */
const store = createAgentTranscriptStore({
  cacheKey: "cursor",
  projectsRoot: path.join(os.homedir(), ".cursor", "projects"),
});

export const CURSOR_PROJECTS_ROOT = store.projectsRoot;

/** Best-effort decode of a Cursor project id back into a filesystem path. */
export function decodeCursorProjectId(id: string): string {
  return decodeAgentProjectId(id);
}

export const listCursorProjects = store.listProjects;
export const listCursorSessions = store.listSessions;
export const parseCursorSession = store.parseSession;
export const cursorSessionFilePath = store.sessionFilePath;
export const deleteCursorProject = store.deleteProject;
export const deleteCursorSession = store.deleteSession;
export const enumerateCursorFiles = store.enumerateFiles;
