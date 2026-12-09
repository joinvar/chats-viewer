import type {
  Entry,
  ContentBlock,
  Transcript,
  UserEntry,
  AssistantEntry,
  AttachmentEntry,
  SystemEntry,
  ToolUseBlock,
  ToolResultBlock,
  ImageBlock,
} from "../types";
import { Markdown } from "./Markdown";
import { ToolUse } from "./ToolUse";
import { ToolResult } from "./ToolResult";
import { Thinking } from "./Thinking";
import { SidechainBlock } from "./Sidechain";
import { CopyIconButton } from "./CopyIconButton";
import { useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  formatTime,
  stripSystemReminders,
  visibleUserText,
  isToolResultEntry,
  isOrchestrationPingEntry,
  summarizeToolInput,
} from "../util";

export function EntryView({
  transcript,
  entry,
  forceExpanded = false,
}: {
  transcript: Transcript;
  entry: Entry;
  forceExpanded?: boolean;
}) {
  const toolResult = isToolResultEntry(entry);
  const pureTool = isPureToolEntry(entry);
  const [chipExpanded, setChipExpanded] = useState(false);

  useLayoutEffect(() => {
    if (forceExpanded) setChipExpanded(true);
  }, [forceExpanded]);

  if (pureTool && !chipExpanded && !forceExpanded) {
    const summary = pureToolEntrySummary(entry);
    const variantClass =
      entry.kind === "attachment"
        ? "entry-chip-attachment"
        : toolResult
        ? "entry-chip-result"
        : "entry-chip-use";
    return (
      <button
        id={"e-" + entry.uuid}
        className={"entry entry-chip " + variantClass}
        onClick={() => setChipExpanded(true)}
        title={entry.timestamp}
      >
        <span className="chip-summary">{summary}</span>
        {entry.timestamp && (
          <span className="ts">{formatTime(entry.timestamp)}</span>
        )}
      </button>
    );
  }

  return (
    <div
      className={
        "entry entry-" + entry.kind + (toolResult ? " entry-tool-result" : "")
      }
      id={"e-" + entry.uuid}
    >
      <EntryHeader entry={entry} toolResult={toolResult} />
      <div className="entry-body">
        {entry.kind === "user" && <UserBody entry={entry} />}
        {entry.kind === "assistant" && (
          <AssistantBody transcript={transcript} entry={entry} />
        )}
        {entry.kind === "attachment" && <AttachmentBody entry={entry} />}
        {entry.kind.startsWith("system_") && (
          <SystemBody entry={entry as SystemEntry} />
        )}
      </div>
    </div>
  );
}

// True when an entry carries only tool plumbing or system attachments
// (tool_use / tool_result / thinking / Claude Code's injected attachments
// like async_hook_response, task_reminder, hook_success) plus Orca's
// agent-to-agent wake-up line. These are rendered as collapsed single-line
// chips so the user's natural-language dialog isn't drowned by tool/system
// noise. Also used by Transcript's consecutive-tool grouping to find runs
// of plumbing entries to collapse.
export function isPureToolEntry(e: Entry): boolean {
  if (e.kind === "attachment") return true;
  if (isToolResultEntry(e)) return true;
  if (isOrchestrationPingEntry(e)) return true;
  if (e.kind !== "assistant") return false;
  const blocks = e.content;
  if (blocks.length === 0) return true; // empty assistant placeholder
  const hasText = blocks.some(
    (b) => b.type === "text" && b.text && b.text.trim()
  );
  if (hasText) return false;
  return blocks.some((b) => b.type === "tool_use" || b.type === "thinking");
}

function pureToolEntrySummary(e: Entry): string {
  if (e.kind === "attachment") {
    const t = e.attachment?.type ?? "attachment";
    return `📎 ${t}`;
  }
  if (e.kind === "user") {
    if (isOrchestrationPingEntry(e)) return "Agent 互发";
    const blocks = e.content as ContentBlock[];
    const tr = blocks.find((b) => b.type === "tool_result") as
      | ToolResultBlock
      | undefined;
    const head = tr?.is_error ? "⇐ error" : "⇐ result";
    if (!tr) return head;
    const text =
      typeof tr.content === "string"
        ? tr.content
        : (tr.content as Array<{ text?: string }>)
            .map((c) => c.text ?? "")
            .filter(Boolean)
            .join("\n");
    const first = text.split("\n").find((l) => l.trim()) ?? "";
    const one = first.replace(/\s+/g, " ").trim();
    if (!one) return head;
    const clipped = one.length > 90 ? one.slice(0, 90) + "…" : one;
    return `${head} · ${clipped}`;
  }
  // pureToolEntrySummary is only called for pure-tool entries, so by the
  // time we get here `e` is an assistant entry with a tool_use block.
  if (e.kind !== "assistant") return "⇒ tool";
  const tu = e.content.find((b) => b.type === "tool_use") as
    | ToolUseBlock
    | undefined;
  if (tu) {
    const summary = summarizeToolInput(tu.input);
    return summary ? `⇒ ${tu.name} · ${summary}` : `⇒ ${tu.name}`;
  }
  if (e.content.some((b) => b.type === "thinking")) return "…thinking";
  return "(empty)";
}

function EntryHeader({
  entry,
  toolResult,
}: {
  entry: Entry;
  toolResult: boolean;
}) {
  const label = toolResult ? "Tool Result" : labelFor(entry);
  const roleClass = toolResult ? "role-tool-result" : "role-" + entry.kind;
  // One-click copy of visible natural-language text for user prompts and
  // assistant replies (skips tool_result wrappers / pure tool plumbing).
  const copyText = entryCopyText(entry, toolResult);
  const copyTitle =
    entry.kind === "user"
      ? "复制用户内容"
      : entry.kind === "assistant"
      ? "复制助手回复"
      : "复制内容";
  return (
    <div className="entry-head">
      <span className={"role " + roleClass}>{label}</span>
      {copyText && <CopyIconButton text={copyText} title={copyTitle} />}
      {entry.timestamp && (
        <span className="ts" title={entry.timestamp}>
          {formatTime(entry.timestamp)}
        </span>
      )}
      {entry.kind === "assistant" && (entry as AssistantEntry).model && (
        <span className="model">{(entry as AssistantEntry).model}</span>
      )}
    </div>
  );
}

/** Visible plain text for copy — text blocks only, no thinking/tools/reminders. */
function entryCopyText(entry: Entry, toolResult: boolean): string {
  if (toolResult) return "";
  if (entry.kind === "user") {
    const content = (entry as UserEntry).content;
    if (typeof content === "string") return stripSystemReminders(visibleUserText(content));
    return textBlocksCopyText(content as ContentBlock[]);
  }
  if (entry.kind === "assistant") {
    return textBlocksCopyText((entry as AssistantEntry).content);
  }
  return "";
}

function textBlocksCopyText(blocks: ContentBlock[]): string {
  const parts: string[] = [];
  for (const b of blocks) {
    if (b.type === "text" && b.text) {
      const t = stripSystemReminders(visibleUserText(b.text));
      if (t) parts.push(t);
    }
  }
  return parts.join("\n\n").trim();
}

function labelFor(e: Entry): string {
  switch (e.kind) {
    case "user":
      return "User";
    case "assistant":
      return "Assistant";
    case "attachment":
      return "Attachment";
    case "system_local_command":
      return "Command";
    case "system_away_summary":
      return "Away summary";
    case "system_api_error":
      return "API error";
    default:
      return (e as SystemEntry).subtype ?? "System";
  }
}

function UserBody({ entry }: { entry: UserEntry }) {
  if (typeof entry.content === "string") {
    return <UserTextContent text={entry.content} />;
  }
  return (
    <>
      {(entry.content as ContentBlock[]).map((b, i) => {
        if (b.type === "text") return <UserTextContent key={i} text={b.text} />;
        if (b.type === "image")
          return <ImageView key={i} block={b as ImageBlock} />;
        if (b.type === "tool_result")
          return (
            <ToolResult
              key={i}
              block={b as ToolResultBlock}
              toolUseResult={entry.toolUseResult}
            />
          );
        return (
          <pre key={i} className="raw">
            {JSON.stringify(b, null, 2)}
          </pre>
        );
      })}
    </>
  );
}

const ATTACHED_IMAGE =
  /\[Attached image "([^"]*)" is saved at:\s*([^\]]+)\]/g;

function UserTextContent({ text }: { text: string }) {
  const reminders: string[] = [];
  const cleaned = visibleUserText(text).replace(
    /<system-reminder>([\s\S]*?)<\/system-reminder>/g,
    (_m, inner) => {
      reminders.push(inner);
      return "";
    }
  );
  const pieces = splitAttachedImages(cleaned.trim());
  return (
    <>
      {pieces.map((piece, i) =>
        piece.kind === "image" ? (
          <LocalImage key={i} name={piece.name} file={piece.file} />
        ) : (
          piece.text.trim() && <Markdown key={i}>{piece.text.trim()}</Markdown>
        )
      )}
      {reminders.map((r, i) => (
        <SystemReminderChip key={i} content={r} />
      ))}
    </>
  );
}

function splitAttachedImages(
  text: string
): Array<
  | { kind: "text"; text: string }
  | { kind: "image"; name: string; file: string }
> {
  const pieces: Array<
    | { kind: "text"; text: string }
    | { kind: "image"; name: string; file: string }
  > = [];
  const re = new RegExp(ATTACHED_IMAGE.source, "g");
  let last = 0;
  for (const m of text.matchAll(re)) {
    const start = m.index ?? 0;
    if (start > last) pieces.push({ kind: "text", text: text.slice(last, start) });
    const file = (m[2] ?? "").trim();
    if (file) pieces.push({ kind: "image", name: m[1] || "image", file });
    last = start + m[0].length;
  }
  if (last < text.length) pieces.push({ kind: "text", text: text.slice(last) });
  if (pieces.length === 0 && text) pieces.push({ kind: "text", text });
  return pieces;
}

function LocalImage({ name, file }: { name: string; file: string }) {
  const src = `/api/local-image?path=${encodeURIComponent(file)}`;
  return <ZoomableImage src={src} alt={name} missingLabel={`${name} 打不开`} />;
}

function ZoomableImage({
  src,
  alt,
  missingLabel,
}: {
  src: string;
  alt: string;
  missingLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  if (broken) {
    return (
      <div className="image-block image-block-missing">
        <span className="badge">image</span>
        <span className="muted">{missingLabel}</span>
      </div>
    );
  }
  return (
    <>
      <button
        type="button"
        className="image-block image-zoom"
        title="点击放大"
        onClick={() => setOpen(true)}
      >
        <img src={src} alt={alt} loading="lazy" onError={() => setBroken(true)} />
      </button>
      {open &&
        createPortal(
          <div className="image-lightbox" onClick={() => setOpen(false)}>
            <img
              src={src}
              alt={alt}
              onClick={(e) => e.stopPropagation()}
            />
            <span className="image-lightbox-hint">点暗处，或按 Esc 关闭</span>
          </div>,
          document.body
        )}
    </>
  );
}

function SystemReminderChip({ content }: { content: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="reminder">
      <button className="reminder-head" onClick={() => setOpen(!open)}>
        <span className="caret">{open ? "▾" : "▸"}</span>
        system-reminder
      </button>
      {open && <pre className="reminder-body">{content.trim()}</pre>}
    </div>
  );
}

function AssistantBody({
  transcript,
  entry,
}: {
  transcript: Transcript;
  entry: AssistantEntry;
}) {
  return (
    <>
      {entry.content.map((b, i) => {
        if (b.type === "text") return <Markdown key={i}>{b.text}</Markdown>;
        if (b.type === "thinking") return <Thinking key={i} block={b} />;
        if (b.type === "image")
          return <ImageView key={i} block={b as ImageBlock} />;
        if (b.type === "tool_use") {
          const sideRoots =
            transcript.sidechainsByParent[(b as ToolUseBlock).id];
          return (
            <div key={i}>
              <ToolUse block={b as ToolUseBlock} />
              {sideRoots && sideRoots.length > 0 && (
                <SidechainBlock transcript={transcript} rootUuids={sideRoots} />
              )}
            </div>
          );
        }
        return (
          <pre key={i} className="raw">
            {JSON.stringify(b, null, 2)}
          </pre>
        );
      })}
    </>
  );
}

function AttachmentBody({ entry }: { entry: AttachmentEntry }) {
  const [open, setOpen] = useState(false);
  const t = entry.attachment?.type ?? "attachment";
  return (
    <div className="attachment">
      <button className="attachment-head" onClick={() => setOpen(!open)}>
        <span className="caret">{open ? "▾" : "▸"}</span>
        <span className="badge">{t}</span>
      </button>
      {open && (
        <pre className="attachment-body">
          {JSON.stringify(entry.attachment, null, 2)}
        </pre>
      )}
    </div>
  );
}

function ImageView({ block }: { block: ImageBlock }) {
  const src = imageSrc(block);
  const label =
    block.source?.type === "base64"
      ? block.source.media_type ?? "image"
      : block.source?.type === "url"
      ? "image (url)"
      : "image";
  if (!src) {
    return (
      <div className="image-block image-block-missing">
        <span className="badge">image</span>
        <span className="muted">(no source)</span>
      </div>
    );
  }
  return <ZoomableImage src={src} alt={label} missingLabel="(no source)" />;
}

function imageSrc(block: ImageBlock): string | null {
  const s = block.source;
  if (!s) return null;
  if (s.type === "base64" && s.data) {
    const mt = s.media_type || "image/png";
    return `data:${mt};base64,${s.data}`;
  }
  if (s.type === "url" && s.url) return s.url;
  return null;
}

function SystemBody({ entry }: { entry: SystemEntry }) {
  if (!entry.content) return <span className="muted">({entry.subtype})</span>;
  if (entry.subtype === "local_command") {
    return <pre className="sys-cmd">{stripSystemReminders(entry.content)}</pre>;
  }
  return <Markdown>{entry.content}</Markdown>;
}
