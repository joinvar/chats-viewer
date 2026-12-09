export function formatRelative(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  const diffMs = Date.now() - d.getTime();
  const diffSec = Math.round(diffMs / 1000);
  const abs = Math.abs(diffSec);
  if (abs < 60) return diffSec >= 0 ? `${diffSec}s ago` : `in ${-diffSec}s`;
  const diffMin = Math.round(diffSec / 60);
  if (Math.abs(diffMin) < 60) return diffMin >= 0 ? `${diffMin}m ago` : `in ${-diffMin}m`;
  const diffHr = Math.round(diffMin / 60);
  if (Math.abs(diffHr) < 24) return diffHr >= 0 ? `${diffHr}h ago` : `in ${-diffHr}h`;
  const diffDay = Math.round(diffHr / 24);
  if (Math.abs(diffDay) < 30) return diffDay >= 0 ? `${diffDay}d ago` : `in ${-diffDay}d`;
  return d.toISOString().slice(0, 10);
}

export function formatTime(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

export function stripSystemReminders(s: string): string {
  return s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
}

// T3 Code stores the real prompt inside these wrappers. The blocks themselves
// are agent instructions, not something the person typed.
// Keep this in sync with server/src/util.ts.
const T3_NOISE_BLOCKS = [
  "t3_code_orchestration_instructions",
  "runtime_info",
  "pull_request_linking",
  "workspace_folders",
  "image_files",
  "agent_skills",
  "open_and_recently_viewed_files",
];

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripXmlBlocks(s: string, names: readonly string[]): string {
  let out = s;
  for (const name of names) {
    const n = escapeRegExp(name);
    out = out.replace(new RegExp(`<${n}(?:\\s[^>]*)?>[\\s\\S]*?</${n}>`, "gi"), "");
  }
  return out;
}

function innerBlocks(s: string, name: string): string[] {
  const n = escapeRegExp(name);
  return [...s.matchAll(new RegExp(`<${n}>([\\s\\S]*?)</${n}>`, "gi"))]
    .map((m) => m[1].trim())
    .filter(Boolean);
}

function unwrapContextHandoff(text: string): string {
  const trimmed = text.trim();
  if (!/^Context handoff\b/i.test(trimmed)) return trimmed;
  const marker = "\nUser message:\n";
  const idx = trimmed.lastIndexOf(marker);
  if (idx >= 0) {
    const msg = trimmed.slice(idx + marker.length).trim();
    if (msg) return msg;
  }
  const hist: string[] = [];
  const seen = new Set<string>();
  const re =
    /\[Historical user;[^\]]*\][ \t]*\r?\n([\s\S]*?)(?=\r?\n\[Historical |\r?\nUser message:|$)/g;
  let h: RegExpExecArray | null;
  while ((h = re.exec(trimmed))) {
    const body = h[1].trim();
    if (!body || seen.has(body)) continue;
    seen.add(body);
    hist.push(body);
  }
  if (hist.length) return hist.join("\n\n");
  return trimmed;
}

export function visibleUserText(raw: string): string {
  let s = raw.trim();
  if (!s) return "";
  s = s.replace(/<timestamp>[\s\S]*?<\/timestamp>/gi, "");
  const queries = innerBlocks(s, "user_query");
  if (queries.length) s = queries.join("\n\n");
  s = stripXmlBlocks(s, T3_NOISE_BLOCKS);
  const requests = innerBlocks(s, "user_request");
  if (requests.length) s = requests.join("\n\n");
  return unwrapContextHandoff(s).trim();
}

// Orca wakes an agent with this canned user line when another agent sends
// mail. The person did not type it. Kept strict so a real message that merely
// mentions the sentence is left alone.
const ORCHESTRATION_PING =
  /^You have \d+ orchestration messages?\.\s*Run `orca orchestration check [^`]+`\.?\s*$/i;

export function isOrchestrationPingText(raw: string | undefined | null): boolean {
  if (!raw) return false;
  const t = stripSystemReminders(raw).trim();
  if (!t || t.length > 400) return false;
  return ORCHESTRATION_PING.test(t);
}

export function orchestrationPingLabel(count: number): string {
  return `Agent 互发 · ${count} 条`;
}

// Strip Claude Code's system wrapper tags from a raw first-user-message so it
// can be shown as a session title. Examples:
//   <command-name>/clear</command-name><command-args></command-args>  → "/clear"
//   <command-name>/model</command-name><command-args>opus</command-args>X  → "/model opus X"
//   [Image #1] 你看下这个截图  → "你看下这个截图"
// Returns "" when nothing readable is left, so callers can fall through to
// the next candidate in their title chain.
export function cleanSessionTitle(
  raw: string | undefined | null,
  maxLen = 60
): string {
  if (!raw) return "";
  const extracted = visibleUserText(raw);
  if (!extracted) return "";
  // Codex injects this before the user's first line. Callers fall through
  // when this returns "".
  if (extracted.trim().startsWith("# AGENTS.md instructions")) return "";
  // Agent-to-agent wake-up. Not a session title.
  if (isOrchestrationPingText(extracted)) return "";
  let s = extracted;
  // The picture is shown in the message body. The title only needs the words.
  s = s.replace(/\[Attached image "[^"]*" is saved at:\s*[^\]]+\]/g, " ");
  s = s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "");
  // <command-message> just repeats command-name's content, drop the whole
  // block. <local-command-stdout/stderr> are local exec output, also noise.
  s = s.replace(/<command-message>[\s\S]*?<\/command-message>/g, "");
  s = s.replace(
    /<local-command-(?:stdout|stderr)>[\s\S]*?<\/local-command-(?:stdout|stderr)>/g,
    ""
  );
  s = s.replace(
    /<command-name>([\s\S]*?)<\/command-name>\s*(?:<command-args>([\s\S]*?)<\/command-args>)?/g,
    (_m, name, args) => {
      const n = (name ?? "").trim();
      const a = (args ?? "").trim();
      return a ? `${n} ${a} ` : `${n} `;
    }
  );
  // Drop any remaining xml-ish wrapper tags but keep inner text.
  s = s.replace(/<\/?[a-zA-Z][\w-]*(?:\s[^>]*)?>/g, "");
  // Drop leading [Image #N] / [Image: source: ...] placeholder markers, one
  // or more in a row, so an image+text opening reads as just the text.
  s = s.replace(/^(?:\s*\[Image[^\]]*\])+/g, "");
  s = s.replace(/\s+/g, " ").trim();
  if (s.length > maxLen) s = s.slice(0, maxLen) + "…";
  return s;
}

// True when the cleaned title still has substantive content (i.e. it isn't
// just a slash command like "/clear" or "/compact"). Callers use this to
// skip past a "/clear" opening when searching for the first meaningful
// user message to display as a session title.
export function hasMeaningfulTitle(raw: string | undefined | null): boolean {
  const cleaned = cleanSessionTitle(raw, 300);
  if (!cleaned) return false;
  // A bare slash command, optionally with a few args, is not meaningful.
  if (/^\/[a-zA-Z][\w-]*(?:\s+\S+){0,2}$/.test(cleaned)) return false;
  return true;
}

import type { Entry, ContentBlock } from "./types";

// Shared by ToolUse block and Entry-level chip — pulls the most "describing"
// field from arbitrary tool input. Returns "" when nothing distinguishing.
export function summarizeToolInput(input: unknown, max = 90): string {
  if (!input || typeof input !== "object") return "";
  const i = input as Record<string, unknown>;
  const pick =
    (typeof i.command === "string" && i.command) ||
    (typeof i.file_path === "string" && i.file_path) ||
    (typeof i.pattern === "string" && i.pattern) ||
    (typeof i.path === "string" && i.path) ||
    (typeof i.description === "string" && i.description) ||
    (typeof i.prompt === "string" && i.prompt) ||
    (typeof i.url === "string" && i.url) ||
    "";
  if (!pick) return "";
  const one = pick.replace(/\s+/g, " ").trim();
  return one.length > max ? one.slice(0, max) + "…" : one;
}

// User-role entries that contain only tool_result blocks are tool outputs
// from Bash/Edit/Read/etc., not actual user input — the API encodes tool
// results as user-role messages.
export function isToolResultEntry(e: Entry): boolean {
  if (e.kind !== "user") return false;
  const c = e.content;
  if (typeof c === "string") return false;
  if (!Array.isArray(c) || c.length === 0) return false;
  return (c as ContentBlock[]).every((b) => b.type === "tool_result");
}

export function userEntryText(e: Entry): string {
  if (e.kind !== "user") return "";
  const c = e.content;
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return "";
  const parts: string[] = [];
  for (const b of c) {
    if (b.type === "text" && b.text) parts.push(b.text);
  }
  return parts.join("\n");
}

export function isOrchestrationPingEntry(e: Entry): boolean {
  return e.kind === "user" && isOrchestrationPingText(userEntryText(e));
}
