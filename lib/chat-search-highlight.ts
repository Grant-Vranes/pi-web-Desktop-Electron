/**
 * Text-level marks for the in-chat find bar, via the CSS Custom Highlight
 * API: matches are painted without touching the React tree, so the memoized
 * Markdown rows never re-render for a search. Browsers without the API
 * (Safari < 17.2) keep the reveal path's block flash. The palette matches the
 * file viewer's search hits (`::highlight` rules in `app/globals.css`).
 */

export const CHAT_SEARCH_HITS_HIGHLIGHT = "chat-search-hits";
export const CHAT_SEARCH_ACTIVE_HIGHLIGHT = "chat-search-hit-active";

/** The whole transcript is not scanned past this: a 64 MB session would turn every keystroke into a layout-size regex walk. */
export const CHAT_SEARCH_MAX_SCAN_CHARS = 2_000_000;

/** Nodes whose text is not what the reader reads: the sanitizer can't reach here, KaTeX's MathML duplicates the formula for screen readers. */
const SKIP_TEXT_SELECTOR = "script, style, noscript, template, .katex-mathml";

export function chatSearchHighlightSupported(): boolean {
  return typeof CSS !== "undefined" && "highlights" in CSS && typeof (globalThis as { Highlight?: unknown }).Highlight === "function";
}

/** One character of the folded text, and where it came from. */
interface FoldedChar {
  node: Text;
  /** The offset in the node of the original character this fold keeps. */
  offset: number;
}

/** A text node and its data, enough to fold without a live DOM walk. */
interface TextChunk {
  node: Text;
  data: string;
}

/**
 * Folds the chunks' text into one string, runs of whitespace folded to one
 * space across node boundaries (a paragraph's newlines are text nodes'
 * newlines; a query with spaces must find them), with a per-character map back
 * to the node it came from. Whitespace folds keep the run's first character,
 * so a range ending on a fold ends on real text.
 */
export function foldChatSearchChunks(chunks: readonly TextChunk[], budget = CHAT_SEARCH_MAX_SCAN_CHARS): { text: string; map: FoldedChar[] } {
  let text = "";
  let lastWasSpace = true;
  const map: FoldedChar[] = [];
  for (const { node, data } of chunks) {
    if (text.length >= budget) break;
    for (let index = 0; index < data.length && text.length < budget; index++) {
      const char = data[index];
      if (/\s/.test(char)) {
        if (!lastWasSpace) {
          text += " ";
          map.push({ node, offset: index });
          lastWasSpace = true;
        }
      } else {
        text += char;
        map.push({ node, offset: index });
        lastWasSpace = false;
      }
    }
  }
  return { text, map };
}

/** `foldChatSearchChunks` over the text nodes under `root` a reader reads. */
export function foldChatSearchText(root: Node, budget = CHAT_SEARCH_MAX_SCAN_CHARS): { text: string; map: FoldedChar[] } {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      return node.parentElement?.closest(SKIP_TEXT_SELECTOR) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
    },
  });
  const chunks: TextChunk[] = [];
  for (let current = walker.nextNode() as Text | null; current; current = walker.nextNode() as Text | null) {
    chunks.push({ node: current, data: current.data });
    if (chunks.reduce((sum, chunk) => sum + chunk.data.length, 0) >= budget) break;
  }
  return foldChatSearchChunks(chunks, budget);
}

/**
 * Every match of the literal query in `root`'s visible text, in document
 * order, case-insensitive and whitespace-folded. The match is one literal,
 * escaped like the server's search is.
 */
export function collectChatSearchMatches(root: Node, rawQuery: string, budget?: number): Range[] {
  const query = rawQuery.trim();
  if (!query) return [];
  const { text, map } = foldChatSearchText(root, budget);
  if (!text) return [];
  const matcher = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
  const ranges: Range[] = [];
  for (let match = matcher.exec(text); match; match = matcher.exec(text)) {
    const start = map[match.index];
    const end = map[match.index + match[0].length - 1];
    const range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset + 1);
    ranges.push(range);
    if (match[0].length === 0) matcher.lastIndex += 1;
  }
  return ranges;
}

/**
 * The `ordinal`th match inside `element` — the block a hit lives in — counted
 * over that element's own text. A query matching Markdown syntax (`bold` in
 * `**bold**`) can shift the count against the raw text; clamping keeps a mark
 * on the block instead of dropping it.
 */
export function nthChatSearchMatch(element: Element, rawQuery: string, ordinal: number): Range | null {
  const ranges = collectChatSearchMatches(element, rawQuery);
  if (!ranges.length) return null;
  return ranges[Math.min(Math.max(ordinal, 0), ranges.length - 1)] ?? null;
}

/** Puts the match near the container's vertical centre, in one scroll write. */
export function scrollChatSearchRangeIntoView(container: HTMLElement, range: Range): void {
  const rects = range.getClientRects();
  const rect = rects.length ? rects[0] : range.getBoundingClientRect();
  const box = container.getBoundingClientRect();
  if (!rect.width && !rect.height) return;
  container.scrollTop += rect.top - box.top - box.height / 2 + rect.height / 2;
}

export function registerChatSearchHighlight(name: string, ranges: readonly Range[]): void {
  if (!chatSearchHighlightSupported()) return;
  if (ranges.length) CSS.highlights.set(name, new Highlight(...ranges));
  else CSS.highlights.delete(name);
}

export function clearChatSearchHighlights(): void {
  if (!chatSearchHighlightSupported()) return;
  CSS.highlights.delete(CHAT_SEARCH_HITS_HIGHLIGHT);
  CSS.highlights.delete(CHAT_SEARCH_ACTIVE_HIGHLIGHT);
}
