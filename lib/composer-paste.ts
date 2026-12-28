import type { ClipboardEvent } from "react";
import { replaceLinksWithMarkdown, replaceTextareaRange, scrollTextareaCaretIntoView } from "./composer-textarea";

// A paste into the composer: images attach, other files take the attach button's path (upload
// into the cwd and a mention), links in copied HTML become Markdown links, and plain text stays
// the browser's own insertion unless the browser drops it (#1513).

export interface ComposerPasteTarget {
  /** The quote composer attaches no files. */
  compact: boolean;
  processImageFiles: (files: File[]) => void;
  /** The attach button's handler; without it, pasted files other than images are ignored. */
  onAttachFiles?: (files: File[]) => void;
  /** The text paste no input event has followed yet; the composer's handleInput clears it. */
  pendingPasteRef: { current: object | null };
  valueRef: { current: string };
  setValue: (value: string) => void;
  setHistoryMenuOpen: (open: boolean) => void;
  updateSlashCaret: (text: string, cursor: number | null) => void;
  updateAtQuery: (text: string, cursor: number | null) => void;
  updateHashQuery: (text: string, cursor: number | null) => void;
}

export function pasteIntoComposer(e: ClipboardEvent<HTMLTextAreaElement>, target: ComposerPasteTarget): void {
  const {
    compact, processImageFiles, onAttachFiles, pendingPasteRef, valueRef, setValue, setHistoryMenuOpen, updateSlashCaret, updateAtQuery, updateHashQuery,
  } = target;
  const items = Array.from(e.clipboardData?.items ?? []);
  const files = items
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);
  const imageFiles = files.filter((file) => file.type.startsWith("image/"));
  const otherFiles = files.filter((file) => !file.type.startsWith("image/"));
  if (!compact && (imageFiles.length > 0 || (otherFiles.length > 0 && onAttachFiles))) {
    e.preventDefault();
    if (imageFiles.length > 0) processImageFiles(imageFiles);
    if (otherFiles.length > 0) onAttachFiles?.(otherFiles);
    return;
  }

  const html = e.clipboardData.getData("text/html");
  const text = e.clipboardData.getData("text/plain");
  if (text) {
    // A dictation tool that pastes and then restores the clipboard can write
    // it during this event; Chrome then drops its own insertion (#1513). When
    // no input followed the paste, insert the text the event delivered.
    const ta = e.currentTarget;
    const native = e.nativeEvent;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const paste = {};
    pendingPasteRef.current = paste;
    setTimeout(() => {
      if (pendingPasteRef.current !== paste) return;
      pendingPasteRef.current = null;
      if (!native.defaultPrevented && ta.isConnected) replaceTextareaRange(ta, start, end, text);
    }, 0);
  }
  if (!html || !text) return;
  // Above these sizes the link rewrite below is skipped and the paste falls
  // through to the browser's native (fast) plain-text insertion.
  const PASTE_MARKDOWN_MAX_TEXT_LENGTH = 200_000;
  const PASTE_MARKDOWN_MAX_HTML_LENGTH = 1_000_000;
  if (text.length > PASTE_MARKDOWN_MAX_TEXT_LENGTH || html.length > PASTE_MARKDOWN_MAX_HTML_LENGTH) return;
  const document = new DOMParser().parseFromString(html, "text/html");
  // occurrence counts how many times each label appeared before its link.
  // Walking a Range up to every link stringifies the whole document per link
  // (O(links x document)); counting against one snapshot with a monotonic
  // per-label cursor is linear. Non-anchor occurrences between links are not
  // counted, which only affects the tie-break for duplicate labels.
  const bodyText = document.body.textContent ?? "";
  const labelCursors = new Map<string, { pos: number; count: number }>();
  const links = Array.from(document.querySelectorAll("a[href]"), (link) => {
    const label = link.textContent ?? "";
    const href = link.getAttribute("href")?.trim() ?? "";
    let occurrence = 0;
    if (label) {
      let cursor = labelCursors.get(label);
      if (!cursor) {
        cursor = { pos: 0, count: 0 };
        labelCursors.set(label, cursor);
      }
      const at = bodyText.indexOf(label, cursor.pos);
      if (at >= 0) {
        occurrence = cursor.count;
        cursor.pos = at + label.length;
        cursor.count = occurrence + 1;
      } else {
        occurrence = cursor.count;
      }
    }
    return { label, href, occurrence };
  });
  const markdown = replaceLinksWithMarkdown(text, links);
  if (markdown === null) return;

  const ta = e.currentTarget;
  const start = ta.selectionStart;
  const nextValue = ta.value.slice(0, start) + markdown + ta.value.slice(ta.selectionEnd);
  e.preventDefault();
  valueRef.current = nextValue;
  setValue(nextValue);
  setHistoryMenuOpen(false);
  updateSlashCaret(nextValue, start + markdown.length);
  updateAtQuery(nextValue, start + markdown.length);
  updateHashQuery(nextValue, start + markdown.length);
  requestAnimationFrame(() => {
    ta.focus();
    ta.setSelectionRange(start + markdown.length, start + markdown.length);
    scrollTextareaCaretIntoView(ta);
  });
}
