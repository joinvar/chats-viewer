export type Role = "user" | "assistant";

export interface TextBlock {
  type: "text";
  text: string;
}
export interface ThinkingBlock {
  type: "thinking";
  thinking: string;
  signature?: string;
}
export interface ToolUseBlock {
  type: "tool_use";
  id: string;
  name: string;
  input: unknown;
}
export interface ToolResultBlock {
  type: "tool_result";
  tool_use_id: string;
  content: string | Array<{ type: string; text?: string; [k: string]: unknown }>;
  is_error?: boolean;
}
export interface ImageBlock {
  type: "image";
  source: {
    type: "base64" | "url" | string;
    media_type?: string;
    data?: string;
    url?: string;
  };
}
export type ContentBlock =
  | TextBlock
  | ThinkingBlock
  | ToolUseBlock
  | ToolResultBlock
  | ImageBlock;

export type EntryKind =
  | "user"
  | "assistant"
  | "attachment"
  | "system_local_command"
  | "system_away_summary"
  | "system_api_error"
  | "system_other";

export interface BaseEntry {
  uuid: string;
  parentUuid: string | null;
  timestamp: string;
  isSidechain: boolean;
  kind: EntryKind;
}

export interface UserEntry extends BaseEntry {
  kind: "user";
  content: string | ContentBlock[];
  toolUseResult?: any;
  isMeta?: boolean;
}
export interface AssistantEntry extends BaseEntry {
  kind: "assistant";
  model?: string;
  content: ContentBlock[];
  stopReason?: string;
}
export interface AttachmentEntry extends BaseEntry {
  kind: "attachment";
  attachment: any;
}
export interface SystemEntry extends BaseEntry {
  kind: "system_local_command" | "system_away_summary" | "system_api_error" | "system_other";
  subtype: string;
  content?: string;
}

export type Entry = UserEntry | AssistantEntry | AttachmentEntry | SystemEntry;

export type ToolSource =
  | "claude"
  | "cursor"
  | "codex"
  | "grok"
  | "grok-cursor"
  | "antigravity"
  | "orca";

export interface SessionMeta {
  sessionId: string;
  projectId: string;
  // Only set in the aggregated ("all") view so the client can route the
  // transcript/delete/rename calls back to the right backend. Left undefined
  // by the per-tool endpoints.
  source?: ToolSource;
  cwd?: string;
  customTitle?: string;
  agentName?: string;
  agentColor?: string;
  lastPrompt?: string;
  gitBranch?: string;
  version?: string;
  startedAt?: string;
  endedAt?: string;
  messageCount: number;
  // True when the transcript jsonl is gone and this row is rebuilt from
  // ~/.claude/history.jsonl — user prompts only, no assistant replies.
  promptOnly?: boolean;
  // Absolute path of the session's backing file, for the reveal-in-file-manager
  // button's tooltip. Undefined only for sources where it can't be resolved.
  revealPath?: string;
}

export interface SessionSummary extends SessionMeta {
  firstUserText?: string;
}

export interface Transcript {
  meta: SessionMeta;
  entries: Entry[];
  byUuid: Record<string, Entry>;
  childrenOf: Record<string, string[]>;
  roots: string[];
  sidechainsByParent: Record<string, string[]>;
}

/** Paginated list response used by projects / sessions endpoints. */
export interface PageResult<T> {
  items: T[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
}

export interface ProjectSummary {
  id: string;
  // Only set in the aggregated ("all") view — project ids can collide across
  // tools (e.g. claude `D--code-x` vs cursor `d-code-x`), so the source is what
  // disambiguates which backend a row belongs to.
  source?: ToolSource;
  cwd: string;
  sessionCount: number;
  lastModified: string;
  // Absolute path of the project directory, for the reveal-in-file-manager
  // button's tooltip. Undefined for sources with no single project directory
  // (Codex), where the button itself is hidden.
  revealPath?: string;
}

export interface SearchHit {
  projectId: string;
  sessionId: string;
  source?: ToolSource;
  uuid: string;
  role: string;
  snippet: string;
  timestamp: string;
  customTitle?: string;
  cwd?: string;
}
