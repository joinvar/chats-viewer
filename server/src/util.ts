import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function stripSystemReminders(s: string): string {
  return s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
}

// T3 Code stores the real prompt inside these wrappers. The blocks themselves
// are agent instructions, not something the person typed.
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

// A resumed T3 thread arrives as one user message whose body is a provider
// handoff. The person's words are the trailing "User message:" section.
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

// Pull the text a person actually wrote out of a Cursor / T3 stored prompt.
// Keep this in sync with client/src/util.ts.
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

// Ignore command-only and image-only openings, matching the transcript title.
export function openingSnippet(text: string): string | undefined {
  const prompt = stripSystemReminders(visibleUserText(text));
  let s = prompt;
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
  s = s.replace(/<\/?[a-zA-Z][\w-]*(?:\s[^>]*)?>/g, "");
  s = s.replace(/^(?:\s*\[Image[^\]]*\])+/g, "");
  s = s.replace(/\s+/g, " ").trim();
  if (!s) return undefined;
  // A bare slash command, optionally with a few args, is not meaningful.
  if (/^\/[a-zA-Z][\w-]*(?:\s+\S+){0,2}$/.test(s)) return undefined;
  return prompt.slice(0, 300);
}

export async function dirSafe(p: string): Promise<fs.Dirent[]> {
  try {
    return await fs.promises.readdir(p, { withFileTypes: true });
  } catch {
    return [];
  }
}

const LOCAL_IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"]);

// Transcripts name image files by absolute path. Only serve pictures that
// already live in the tool attachment folders, not an arbitrary disk path.
function localImageRoots(): string[] {
  const home = os.homedir();
  return [
    path.join(home, ".t3", "userdata", "attachments"),
    path.join(home, ".cursor", "projects"),
  ];
}

function isInsideDir(rootReal: string, targetReal: string): boolean {
  const sep = path.sep.toLowerCase();
  const root = rootReal.toLowerCase().replace(/[\\/]+$/, "");
  const target = targetReal.toLowerCase();
  return target === root || target.startsWith(root + sep);
}

export function resolveLocalImage(rawPath: string): string | null {
  if (!rawPath || rawPath.includes("\0")) return null;
  if (!LOCAL_IMAGE_EXT.has(path.extname(rawPath).toLowerCase())) return null;
  let real: string;
  try {
    real = fs.realpathSync(path.resolve(rawPath));
    if (!fs.statSync(real).isFile()) return null;
  } catch {
    return null;
  }
  for (const root of localImageRoots()) {
    let rootReal: string;
    try {
      rootReal = fs.realpathSync(root);
    } catch {
      continue;
    }
    if (isInsideDir(rootReal, real)) return real;
  }
  return null;
}

export function imageContentType(file: string): string {
  const ext = path.extname(file).toLowerCase();
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".gif") return "image/gif";
  if (ext === ".webp") return "image/webp";
  if (ext === ".bmp") return "image/bmp";
  return "image/png";
}

export function parseJsonLine(line: string): any | null {
  if (!line.trim()) return null;
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}
