import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  Transcript,
  Entry,
  ContentBlock,
  ToolUseBlock,
  ToolResultBlock,
} from "../types";
import { EntryView, isPureToolEntry } from "./Entry";
import { TreeView } from "./TreeView";
import { CopyResume } from "./CopyResume";
import { FavoriteNote, FavoriteStar } from "./FavoriteNote";
import { Splitter } from "./Splitter";
import {
  cleanSessionTitle,
  formatTime,
  hasMeaningfulTitle,
  isOrchestrationPingEntry,
  isToolResultEntry,
  orchestrationPingLabel,
} from "../util";
import type { Source } from "../api";

const TREE_W_KEY = "chats-viewer:tree-width";
const VIEW_MODE_KEY = "chats-viewer:view-mode";
const BRANCH_KEY = "chats-viewer:branch";
const SCROLL_KEY = "chats-viewer:scroll";
const SCROLL_DUR_KEY = "chats-viewer:scroll-dur";
const SCROLL_DUR_DEFAULT = 200;
const PER_SESSION_CAP = 50;
const TREE_MIN = 180;
const TREE_DEFAULT = 320;

// Per-session maps — branch leaf and scroll position. Capped insertion-order
// LRU so localStorage doesn't grow forever as the user opens new sessions.
function loadSessionMap<T>(key: string): Record<string, T> {
  try {
    const s = localStorage.getItem(key);
    if (s) {
      const o = JSON.parse(s);
      if (o && typeof o === "object") return o as Record<string, T>;
    }
  } catch {}
  return {};
}

function saveSessionEntry<T>(key: string, sessionId: string, value: T) {
  try {
    const m = loadSessionMap<T>(key);
    delete m[sessionId];
    m[sessionId] = value;
    const keys = Object.keys(m);
    if (keys.length > PER_SESSION_CAP) {
      for (const k of keys.slice(0, keys.length - PER_SESSION_CAP)) delete m[k];
    }
    localStorage.setItem(key, JSON.stringify(m));
  } catch {}
}

function loadSessionEntry<T>(key: string, sessionId: string): T | undefined {
  return loadSessionMap<T>(key)[sessionId];
}

function loadTreeWidth(): number {
  try {
    const s = localStorage.getItem(TREE_W_KEY);
    if (s) {
      const n = Number(s);
      if (Number.isFinite(n) && n >= TREE_MIN) return n;
    }
  } catch {}
  return TREE_DEFAULT;
}

// Global (not per-session) scroll-animation duration in ms. 0 = instant jump.
function loadScrollDur(): number {
  try {
    const s = localStorage.getItem(SCROLL_DUR_KEY);
    if (s != null) {
      const n = Number(s);
      if (Number.isFinite(n) && n >= 0 && n <= 2000) return n;
    }
  } catch {}
  return SCROLL_DUR_DEFAULT;
}

function loadViewMode(): { showAll: boolean; showTree: boolean } {
  try {
    const s = localStorage.getItem(VIEW_MODE_KEY);
    if (s) {
      const o = JSON.parse(s);
      return {
        showAll: o.showAll === true,
        showTree: o.showTree === true,
      };
    }
  } catch {}
  return { showAll: false, showTree: false };
}

export function TranscriptView(props: {
  transcript: Transcript;
  scrollToUuid: string | null;
  onConsumedScroll: () => void;
  source?: Source;
  onRefresh?: () => void;
  refreshing?: boolean;
  searchQuery?: string;
  chromeHidden?: boolean;
  onToggleChrome?: () => void;
  favorited?: boolean;
  favoriteNote?: string;
  onToggleFavorite?: () => void;
  onSaveFavoriteNote?: (note: string) => void;
}) {
  const {
    transcript,
    scrollToUuid,
    onConsumedScroll,
    source,
    onRefresh,
    refreshing,
    searchQuery,
    chromeHidden,
    onToggleChrome,
    favorited,
    favoriteNote,
    onToggleFavorite,
    onSaveFavoriteNote,
  } = props;
  const { entries, byUuid, childrenOf, roots } = transcript;

  const [showTree, setShowTree] = useState(() => loadViewMode().showTree);
  const [showAll, setShowAll] = useState(() => loadViewMode().showAll);
  const [treeWidth, setTreeWidth] = useState(loadTreeWidth);
  const [scrollDurMs, setScrollDurMs] = useState(loadScrollDur);
  function changeScrollDur(v: number) {
    setScrollDurMs(v);
    try {
      localStorage.setItem(SCROLL_DUR_KEY, String(v));
    } catch {}
  }

  function persistViewMode(next: { showAll: boolean; showTree: boolean }) {
    try {
      localStorage.setItem(VIEW_MODE_KEY, JSON.stringify(next));
    } catch {}
  }
  function toggleShowAll() {
    setShowAll((v) => {
      const next = !v;
      persistViewMode({ showAll: next, showTree });
      return next;
    });
  }
  function toggleShowTree() {
    setShowTree((v) => {
      const next = !v;
      persistViewMode({ showAll, showTree: next });
      return next;
    });
  }
  const [selectedLeaf, setSelectedLeaf] = useState<string | null>(null);
  const [clickedNode, setClickedNode] = useState<string | null>(null);
  const [innerScroll, setInnerScroll] = useState<string | null>(null);
  const [trackedUuid, setTrackedUuid] = useState<string | null>(null);

  function descendToLeaf(start: string): string {
    let cur = start;
    while (true) {
      const kids = (childrenOf[cur] ?? [])
        .map((k) => byUuid[k])
        .filter((e) => e && !e.isSidechain);
      if (kids.length === 0) return cur;
      kids.sort((a, b) =>
        (b.timestamp ?? "").localeCompare(a.timestamp ?? "")
      );
      cur = kids[0].uuid;
    }
  }

  function handleTreeSelect(uuid: string) {
    const leaf = descendToLeaf(uuid);
    setSelectedLeaf(leaf);
    setClickedNode(uuid);
    setInnerScroll(uuid);
  }

  function resizeTree(dx: number) {
    setTreeWidth((w) => {
      const max = Math.max(TREE_MIN, window.innerWidth * 0.6);
      return Math.max(TREE_MIN, Math.min(max, w + dx));
    });
  }
  function persistTreeWidth() {
    try {
      localStorage.setItem(TREE_W_KEY, String(treeWidth));
    } catch {}
  }

  // Default selection: newest leaf by timestamp along the main chain.
  // On refresh, keep the user's current branch: if the previous selection is
  // still a leaf, nothing moves; if new messages were appended below it we
  // follow the chain down to the new leaf so they render at the end without
  // jumping the user to an unrelated branch. On a fresh mount (session
  // switch) we first try the persisted leaf for this sessionId; if that
  // uuid is gone we fall back to the newest leaf.
  useEffect(() => {
    setSelectedLeaf((prev) => {
      if (prev && byUuid[prev]) return descendToLeaf(prev);
      const persisted = loadSessionEntry<string>(
        BRANCH_KEY,
        transcript.meta.sessionId
      );
      if (persisted && byUuid[persisted]) return descendToLeaf(persisted);
      const leaves = findLeaves(childrenOf, byUuid);
      if (leaves.length === 0) return null;
      leaves.sort((a, b) =>
        (byUuid[b]?.timestamp ?? "").localeCompare(byUuid[a]?.timestamp ?? "")
      );
      return leaves[0];
    });
  }, [transcript]);

  // Persist the leaf the user is currently viewing so reloading or
  // re-entering the session lands on the same branch.
  useEffect(() => {
    if (!selectedLeaf) return;
    saveSessionEntry<string>(BRANCH_KEY, transcript.meta.sessionId, selectedLeaf);
  }, [selectedLeaf, transcript]);

  // cursor/codex/antigravity sessions are inherently linear (no branching), so "All"
  // toggles compact vs full instead of branch-path vs all-branches:
  //   compact = hide entries whose only content is tool_use / tool_result /
  //             thinking (keep the conversational flow).
  //   full    = show every entry.
  const isLinearSource =
    source === "cursor" ||
    source === "grok-cursor" ||
    source === "codex" ||
    source === "antigravity" ||
    source === "orca";

  const pathEntries = useMemo<Entry[]>(() => {
    const nonSide = entries.filter((e) => !e.isSidechain);
    if (isLinearSource) {
      return showAll ? nonSide : nonSide.filter((e) => !isAuxiliaryEntry(e));
    }
    if (showAll || !selectedLeaf) return nonSide;
    const path: string[] = [];
    let cur: string | null = selectedLeaf;
    while (cur && byUuid[cur]) {
      path.push(cur);
      cur = byUuid[cur]?.parentUuid ?? null;
    }
    path.reverse();
    return path.map((u) => byUuid[u]).filter(Boolean);
  }, [entries, byUuid, selectedLeaf, showAll, isLinearSource]);

  // Collapse runs of pure-tool entries into group placeholders. Memoized
  // because pathEntries can be thousands of entries in long sessions and
  // this runs on every parent render (scroll, hover, search-query change).
  const renderItems = useMemo(() => groupPathEntries(pathEntries), [pathEntries]);

  const scrollHostRef = useRef<HTMLDivElement | null>(null);
  // The actual scrolling element is `.entries` (the flex column inside the
  // body — the body itself is overflow:hidden so the tree panel and entries
  // can scroll independently). scrollHostRef is kept on `.transcript-body`
  // because the highlight walker wants to span both panels.
  const entriesScrollRef = useRef<HTMLDivElement | null>(null);

  // Highlight `searchQuery` everywhere it appears in the transcript body
  // (including inside markdown / code blocks). Uses CSS Custom Highlight API
  // so we don't rewrite the DOM — Range objects on text nodes plus a
  // ::highlight() pseudo-element. Re-runs on query change, branch path
  // change, AND any DOM mutation in the host (so expanding a collapsed tool
  // result re-applies highlights to the newly mounted text).
  useEffect(() => {
    const root = scrollHostRef.current;
    const w = window as unknown as {
      Highlight?: typeof Highlight;
      CSS?: { highlights?: Map<string, Highlight> };
    };
    const HighlightCtor = w.Highlight!;
    const registry = w.CSS?.highlights;
    if (!root || !w.Highlight || !registry) return;

    const q = (searchQuery ?? "").trim();

    function apply() {
      if (!root) {
        registry?.delete("chats-search");
        return;
      }
      if (!q || q.length < 2) {
        registry?.delete("chats-search");
        return;
      }
      const ql = q.toLowerCase();
      const ranges: Range[] = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          // Skip text inside <script> / <style>, and empty whitespace nodes.
          const p = node.parentElement;
          if (!p) return NodeFilter.FILTER_REJECT;
          const tag = p.tagName;
          if (tag === "SCRIPT" || tag === "STYLE") return NodeFilter.FILTER_REJECT;
          if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        },
      });
      let node: Node | null;
      while ((node = walker.nextNode())) {
        const text = node.nodeValue || "";
        const tl = text.toLowerCase();
        let i = 0;
        while (true) {
          const j = tl.indexOf(ql, i);
          if (j < 0) break;
          try {
            const range = document.createRange();
            range.setStart(node, j);
            range.setEnd(node, j + ql.length);
            ranges.push(range);
          } catch {
            // ignore — node may have been re-rendered between walk and range
          }
          i = j + ql.length;
        }
      }
      if (ranges.length > 0) {
        registry?.set("chats-search", new HighlightCtor(...ranges));
      } else {
        registry?.delete("chats-search");
      }
    }

    apply();

    // Re-apply when any descendant text changes (e.g. tool result expand).
    let raf = 0;
    const obs = new MutationObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(apply);
    });
    obs.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      obs.disconnect();
      cancelAnimationFrame(raf);
      registry?.delete("chats-search");
    };
  }, [searchQuery, pathEntries]);

  useEffect(() => {
    if (!scrollToUuid) return;
    // Target entry not loaded yet (transcript still fetching). Wait — the
    // effect will re-run when pathEntries changes after load.
    if (!byUuid[scrollToUuid]) return;
    // Don't scroll while selectedLeaf is still null — that's the initial
    // mount window where pathEntries falls back to *all* nonSide entries
    // (see the "if (!selectedLeaf) return nonSide" branch). Scrolling now
    // would hit the target, but milliseconds later transcript-init sets
    // selectedLeaf to the newest leaf, pathEntries shrinks to that branch's
    // chain, the target entry unmounts, and the scroll position is lost.
    // Wait one render — once selectedLeaf is set, decide whether to keep it
    // or switch leaves so the target stays mounted.
    if (!isLinearSource && selectedLeaf === null) return;
    // Search hits can land on an off-branch entry. The default selectedLeaf
    // is the newest leaf, so the entry's row may not be rendered at all.
    // Switch the branch to a leaf that descends from the target before
    // attempting the scroll; the effect re-runs once pathEntries updates.
    if (!showAll && !isLinearSource && !pathEntries.some((e) => e.uuid === scrollToUuid)) {
      setSelectedLeaf(descendToLeaf(scrollToUuid));
      return;
    }
    // Sync the tree highlight to the search-hit node so it gets the orange
    // selection bar in addition to the on-path styling.
    setClickedNode(scrollToUuid);
    // If the target is inside a collapsed group chip (chat side) or
    // collapsed tree group, the DOM element doesn't exist yet — the chip
    // auto-expands because clickedNode now matches one of its entries, but
    // that expansion runs in a following render. Retry a few frames so we
    // catch the element once the group's children have mounted.
    scrollHitWhenReady(scrollToUuid, onConsumedScroll, scrollDurMs);
  }, [scrollToUuid, pathEntries, byUuid, showAll, isLinearSource, selectedLeaf]);

  // Restore scroll position once per session, after pathEntries has settled
  // (selectedLeaf is the persisted/initial value, not the transient null).
  // Search-hit navigation owns scrolling for that load — we mark this session
  // restored so the persisted scroll doesn't fight scrollIntoView.
  const restoredScrollRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const sid = transcript.meta.sessionId;
    if (restoredScrollRef.current === sid) return;
    if (!isLinearSource && (!selectedLeaf || !byUuid[selectedLeaf])) return;
    if (scrollToUuid) {
      restoredScrollRef.current = sid;
      return;
    }
    const host = entriesScrollRef.current;
    if (!host) return;
    const top = loadSessionEntry<number>(SCROLL_KEY, sid);
    if (typeof top === "number" && Number.isFinite(top)) {
      host.scrollTop = top;
    }
    // The tree panel has its own scrollbar — without this it would still be
    // pinned to the top after reload even though the leaf is highlighted
    // somewhere far down.
    if (selectedLeaf) {
      const treeEl = document.getElementById("tn-" + selectedLeaf);
      treeEl?.scrollIntoView({ block: "center" });
    }
    restoredScrollRef.current = sid;
  }, [transcript, selectedLeaf, byUuid, scrollToUuid, isLinearSource, pathEntries]);

  // Persist scroll position (debounced) so the next visit lands where the
  // user left off. Cleanup flushes the latest value when the transcript
  // changes or the component unmounts.
  useEffect(() => {
    const host = entriesScrollRef.current;
    if (!host) return;
    const sid = transcript.meta.sessionId;
    let timer: number | null = null;
    function onScroll() {
      // Skip writes until the initial restore for this session has happened —
      // otherwise the listener can save scrollTop=0 from the brief pre-restore
      // frame and clobber the persisted position.
      if (restoredScrollRef.current !== sid) return;
      if (timer != null) clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        if (host) saveSessionEntry<number>(SCROLL_KEY, sid, host.scrollTop);
      }, 200);
    }
    host.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      host.removeEventListener("scroll", onScroll);
      if (timer != null) {
        clearTimeout(timer);
        if (restoredScrollRef.current === sid) {
          saveSessionEntry<number>(SCROLL_KEY, sid, host.scrollTop);
        }
      }
    };
  }, [transcript]);

  // Track which entry currently anchors the top of the right pane, so the
  // tree can highlight the matching node and follow as the user scrolls.
  // We pick the last entry whose top has crossed an anchor line ~80px below
  // the host's top edge — that's the entry the user is "reading".
  useEffect(() => {
    const host = entriesScrollRef.current;
    if (!host) return;
    let raf = 0;
    function update() {
      raf = 0;
      if (!host) return;
      const kids = host.children;
      const anchor = 80;
      let pickId: string | null = null;
      for (let i = 0; i < kids.length; i++) {
        const el = kids[i] as HTMLElement;
        if (!el.id || !el.id.startsWith("e-")) continue;
        const top = el.offsetTop - host.scrollTop;
        if (top <= anchor) pickId = el.id;
        else break;
      }
      if (!pickId && kids.length > 0) {
        const first = kids[0] as HTMLElement;
        if (first.id?.startsWith("e-")) pickId = first.id;
      }
      const next = pickId ? pickId.slice(2) : null;
      setTrackedUuid((prev) => (prev === next ? prev : next));
    }
    function onScroll() {
      if (raf) return;
      raf = requestAnimationFrame(update);
    }
    update();
    host.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      host.removeEventListener("scroll", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [pathEntries, showTree]);

  // Keep the tracked tree node visible inside the tree panel — only scrolls
  // when the node has actually left the visible area (block: "nearest").
  // Fallback: if the tracked entry is hidden inside a collapsed group, the
  // group placeholder publishes data-uuids="...", so we still find an
  // element to scroll to (and to receive the tracking highlight) without
  // having to expand the group.
  useEffect(() => {
    if (!trackedUuid || !showTree) return;
    const treeEl =
      document.getElementById("tn-" + trackedUuid) ??
      document.querySelector(`[data-uuids~="${CSS.escape(trackedUuid)}"]`);
    treeEl?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [trackedUuid, showTree]);

  // Scroll to the node clicked in the tree (separate from external scrollToUuid).
  useEffect(() => {
    if (!innerScroll) return;
    const el = document.getElementById("e-" + innerScroll);
    if (el) {
      animateScrollToCenter(el, scrollDurMs);
      el.classList.add("flash");
      setTimeout(() => el.classList.remove("flash"), 3600);
    }
    setInnerScroll(null);
  }, [innerScroll, pathEntries]);

  const leafCount = useMemo(() => findLeaves(childrenOf, byUuid).length, [
    childrenOf,
    byUuid,
  ]);
  const hasBranches = roots.length > 1 || leafCount > 1;
  const hasHiddenInCompact = useMemo(
    () => isLinearSource && entries.some((e) => !e.isSidechain && isAuxiliaryEntry(e)),
    [entries, isLinearSource]
  );
  const allHasEffect = isLinearSource ? hasHiddenInCompact : hasBranches;
  const allTitle = isLinearSource
    ? "Show every entry (including tool calls, tool results, and thinking)"
    : "Show every message in the session (ignore branch path)";

  return (
    <div className="transcript">
      {!chromeHidden && (
        <div className="transcript-head">
          <div className="transcript-title">
            {onToggleFavorite && (
              <FavoriteStar on={!!favorited} onToggle={onToggleFavorite} />
            )}
            <span className="transcript-title-text">
              {transcript.meta.customTitle ||
                cleanSessionTitle(firstRealUserText(entries)) ||
                cleanSessionTitle(transcript.meta.agentName) ||
                cleanSessionTitle(transcript.meta.lastPrompt) ||
                transcript.meta.sessionId.slice(0, 8)}
            </span>
          </div>
          {favorited && onSaveFavoriteNote && (
            <div className="transcript-fav-note">
              <FavoriteNote
                note={favoriteNote ?? ""}
                onSave={onSaveFavoriteNote}
                clamp={false}
              />
            </div>
          )}
          <div className="transcript-sub">
            {transcript.meta.cwd && <span>{transcript.meta.cwd}</span>}
            {transcript.meta.gitBranch && (
              <span> · {transcript.meta.gitBranch}</span>
            )}
            {transcript.meta.startedAt && (
              <span> · {formatTime(transcript.meta.startedAt)}</span>
            )}
            <span>
              {" · "}
              {transcript.meta.promptOnly
                ? `${transcript.meta.messageCount} 条输入`
                : `${transcript.meta.messageCount} messages`}
            </span>
          </div>
          {transcript.meta.promptOnly && (
            <div className="prompt-only-banner">
              全文已经被 Claude Code 清掉了。下面只剩你当时输入的内容，没有回复。
            </div>
          )}
          {!transcript.meta.promptOnly && (
            <div className="transcript-resume">
              <CopyResume sessionId={transcript.meta.sessionId} source={source} />
            </div>
          )}
          <div className="transcript-actions">
            {onToggleChrome && (
              <button
                className="toggle head-collapse"
                onClick={onToggleChrome}
                title="进入沉浸模式（隐藏顶栏与会话头）"
              >
                ⤢
              </button>
            )}
            {onRefresh && (
              <button
                className="toggle refresh-btn"
                onClick={onRefresh}
                disabled={refreshing}
                title="重新加载当前对话"
              >
                <span className={"refresh-icon" + (refreshing ? " spinning" : "")}>↻</span>
                {refreshing ? " 刷新中" : " 刷新"}
              </button>
            )}
            <button
              className={"toggle" + (showAll ? " on" : "")}
              onClick={toggleShowAll}
              title={allTitle}
            >
              ≡ All {allHasEffect && <span className="dot">•</span>}
            </button>
            <button
              className={"toggle" + (showTree ? " on" : "")}
              onClick={toggleShowTree}
              title="Toggle branch tree view"
            >
              ⎇ Tree {hasBranches && <span className="dot">•</span>}
            </button>
            <label
              className="scroll-speed"
              title="点击 tree 节点跳转时的滑动时长（0 = 瞬间到位）"
            >
              <span className="scroll-speed-icon">⇅</span>
              <input
                type="range"
                min={0}
                max={600}
                step={50}
                value={scrollDurMs}
                onChange={(e) => changeScrollDur(Number(e.target.value))}
              />
              <span className="scroll-speed-val">
                {scrollDurMs === 0 ? "瞬间" : scrollDurMs + "ms"}
              </span>
            </label>
          </div>
        </div>
      )}
      <div className="transcript-body" ref={scrollHostRef}>
        {showTree && (
          <>
            <div className="tree-panel" style={{ width: treeWidth }}>
              <TreeView
                transcript={transcript}
                selectedUuid={selectedLeaf}
                clickedUuid={clickedNode}
                trackedUuid={trackedUuid}
                onSelect={handleTreeSelect}
              />
            </div>
            <Splitter onDrag={resizeTree} onEnd={persistTreeWidth} />
          </>
        )}
        <div className="entries" ref={entriesScrollRef}>
          {renderItems.map((item) =>
            item.kind === "group" ? (
              <ToolGroupChip
                key={item.entries[0].uuid}
                transcript={transcript}
                entries={item.entries}
                scrollToUuid={scrollToUuid}
              />
            ) : (
              <EntryView
                key={item.entry.uuid}
                transcript={transcript}
                entry={item.entry}
                forceExpanded={item.entry.uuid === scrollToUuid}
              />
            )
          )}
        </div>
      </div>
    </div>
  );
}

// Collapse every run of consecutive pure-tool entries into a single
// near-invisible placeholder so the transcript reads as a clean
// natural-language dialog like the Claude.ai chat view. Click the
// placeholder to expand the run into individual chips when you actually
// need to see what happened.
//
// Agent-to-agent wake-ups ("You have N orchestration message…") are not
// part of that tool run. They are meaningless on their own and repeat once
// per mail check, so every one between two things you actually typed is
// folded into a single "Agent 互发 · N 条" chip, shown just before your
// next message.
type RenderItem =
  | { kind: "single"; entry: Entry }
  | { kind: "group"; entries: Entry[] };

function groupPathEntries(entries: Entry[]): RenderItem[] {
  const out: RenderItem[] = [];
  let run: Entry[] = [];
  let pings: Entry[] = [];
  const flushTools = () => {
    if (run.length === 0) return;
    out.push({ kind: "group", entries: run });
    run = [];
  };
  const flushPings = () => {
    if (pings.length === 0) return;
    out.push({ kind: "group", entries: pings });
    pings = [];
  };
  for (const e of entries) {
    if (isOrchestrationPingEntry(e)) {
      flushTools();
      pings.push(e);
      continue;
    }
    if (isPureToolEntry(e)) {
      run.push(e);
      continue;
    }
    flushTools();
    if (e.kind === "user") flushPings();
    out.push({ kind: "single", entry: e });
  }
  flushTools();
  flushPings();
  return out;
}

// Group chip — module-level so React preserves its useState across parent
// re-renders (would lose user-expanded state if defined inside the parent
// component). Auto-expands when scrollToUuid points into the group so
// search hits land on a visible entry; otherwise the user toggles it.
function ToolGroupChip({
  transcript,
  entries,
  scrollToUuid,
}: {
  transcript: Transcript;
  entries: Entry[];
  scrollToUuid: string | null;
}) {
  const containsScroll =
    scrollToUuid != null && entries.some((e) => e.uuid === scrollToUuid);
  const [userExpanded, setUserExpanded] = useState(false);
  const expanded = userExpanded || containsScroll;
  const pingOnly = entries.every(isOrchestrationPingEntry);
  if (expanded) {
    return (
      <div className="tool-group expanded">
        <button
          className="tool-group-collapse"
          onClick={() => setUserExpanded(false)}
          title={pingOnly ? "收起 Agent 互发" : "收起组"}
        >
          ▾ 收起 {entries.length} {pingOnly ? "条" : "步"}
        </button>
        {entries.map((e) => (
          <EntryView
            key={e.uuid}
            transcript={transcript}
            entry={e}
            forceExpanded={e.uuid === scrollToUuid}
          />
        ))}
      </div>
    );
  }
  const first = entries[0];
  const typeSummary = summarizeGroupTypes(entries);
  const summary = pingOnly
    ? orchestrationPingLabel(entries.length)
    : `··· ${entries.length} 步`;
  const title = pingOnly
    ? `${entries.length} 条 Agent 之间的消息 — 点击展开`
    : `${entries.length} 步：${typeSummary} — 点击展开`;
  return (
    <button
      id={"e-" + first.uuid}
      className="entry entry-chip entry-chip-group"
      onClick={() => setUserExpanded(true)}
      title={title}
    >
      <span className="chip-summary">{summary}</span>
    </button>
  );
}

// Center `el` inside its `.entries` host over `duration` ms. duration <= 0
// snaps instantly. We animate scrollTop by hand (rAF + easing) rather than
// native scrollIntoView({behavior:"smooth"}) because the native duration
// scales with distance and isn't tunable — here the user controls it via the
// toolbar slider. The module-level token cancels any in-flight animation so
// rapid clicks don't fight. (We also dropped `scroll-behavior: smooth` from
// `.entries` so the per-frame scrollTop writes aren't re-smoothed by CSS.)
let scrollAnimToken = 0;
function animateScrollToCenter(el: HTMLElement, duration: number) {
  const host = el.closest(".entries") as HTMLElement | null;
  if (!host) {
    el.scrollIntoView({ block: "center" });
    return;
  }
  const hostRect = host.getBoundingClientRect();
  const elRect = el.getBoundingClientRect();
  const delta =
    elRect.top - hostRect.top - (host.clientHeight - el.clientHeight) / 2;
  const start = host.scrollTop;
  const max = host.scrollHeight - host.clientHeight;
  const target = Math.max(0, Math.min(max, start + delta));
  const dist = target - start;
  const token = ++scrollAnimToken;
  if (duration <= 0 || Math.abs(dist) < 2) {
    host.scrollTop = target;
    return;
  }
  const t0 = performance.now();
  const ease = (t: number) =>
    t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  const step = (now: number) => {
    if (token !== scrollAnimToken) return;
    const p = Math.min(1, (now - t0) / duration);
    host.scrollTop = start + dist * ease(p);
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// Retry scrollIntoView for a few animation frames so that if the target
// entry was inside a just-auto-expanded group chip (chat or tree side),
// we still find it once React commits the expansion. Without this,
// search hits into collapsed groups silently scroll nowhere.
function scrollHitWhenReady(uuid: string, onDone: () => void, duration: number) {
  let attempts = 6;
  const tryOnce = () => {
    const el = document.getElementById("e-" + uuid);
    const treeEl = document.getElementById("tn-" + uuid);
    if (el) {
      animateScrollToCenter(el, duration);
      el.classList.add("flash");
      setTimeout(() => el.classList.remove("flash"), 3600);
    }
    if (treeEl) {
      treeEl.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    if (el || attempts <= 0) {
      onDone();
      return;
    }
    attempts--;
    requestAnimationFrame(tryOnce);
  };
  tryOnce();
}

function summarizeGroupTypes(entries: Entry[]): string {
  const counts = new Map<string, number>();
  for (const e of entries) {
    const t = entryTypeLabel(e);
    counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([t, n]) => (n > 1 ? `${t}×${n}` : t))
    .join(", ");
}

function entryTypeLabel(e: Entry): string {
  if (e.kind === "attachment") return e.attachment?.type ?? "attachment";
  if (e.kind === "user") {
    if (isOrchestrationPingEntry(e)) return "互发";
    const blocks = e.content as ContentBlock[];
    const tr = blocks.find((b) => b.type === "tool_result") as
      | ToolResultBlock
      | undefined;
    return tr?.is_error ? "error" : "result";
  }
  if (e.kind === "assistant") {
    const tu = e.content.find((b) => b.type === "tool_use") as
      | ToolUseBlock
      | undefined;
    if (tu) return tu.name;
    if (e.content.some((b) => b.type === "thinking")) return "thinking";
    return "(empty)";
  }
  return "?";
}

// First user-authored text in the session — skips sidechain entries, the
// user-role wrappers that actually carry tool_result blocks, and openings
// that are just slash commands or bare image placeholders (so a chat that
// starts with /clear or "[Image #1]" shows the first substantive user line
// as the title instead of the noise).
function firstRealUserText(entries: Entry[]): string {
  for (const e of entries) {
    if (e.kind !== "user" || e.isSidechain) continue;
    if (isToolResultEntry(e)) continue;
    let text = "";
    if (typeof e.content === "string") {
      text = e.content;
    } else if (Array.isArray(e.content)) {
      for (const b of e.content as ContentBlock[]) {
        if (b.type === "text" && b.text && b.text.trim()) {
          text = b.text;
          break;
        }
      }
    }
    if (text && hasMeaningfulTitle(text)) return text;
  }
  return "";
}

function findLeaves(
  childrenOf: Record<string, string[]>,
  byUuid: Record<string, Entry>
): string[] {
  const leaves: string[] = [];
  for (const uuid in byUuid) {
    const e = byUuid[uuid];
    if (e.isSidechain) continue;
    if (!childrenOf[uuid] || childrenOf[uuid].length === 0) leaves.push(uuid);
  }
  return leaves;
}

// True when the entry carries no conversational text — only tool calls,
// tool results, thinking, or attachments. These are hidden in compact mode
// for linear sources (cursor / codex / 反重力) so the "All" toggle has visible effect.
function isAuxiliaryEntry(e: Entry): boolean {
  if (e.kind === "user") {
    if (typeof e.content === "string") return e.content.trim().length === 0;
    const blocks = e.content as ContentBlock[];
    if (blocks.length === 0) return true;
    return blocks.every(
      (b) => b.type !== "text" || !b.text || !b.text.trim()
    );
  }
  if (e.kind === "assistant") {
    if (e.content.length === 0) return true;
    return e.content.every(
      (b) => b.type !== "text" || !b.text || !b.text.trim()
    );
  }
  return false;
}
