import { memo } from "react";
import { useI18n } from "@/hooks/useI18n";

/**
 * The in-chat find bar (Ctrl+F), drawn over the transcript's top-right corner.
 * A presentational shell: the query state, the hits and the jumps live in
 * `ChatWindow`, which already owns the reveal machinery.
 */
export const ChatSearchBar = memo(function ChatSearchBar({
  query,
  onQueryChange,
  inputRef,
  countLabel,
  onPrevious,
  onNext,
  onClose,
}: {
  query: string;
  onQueryChange: (query: string) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
  countLabel: string;
  onPrevious: () => void;
  onNext: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <div
      role="search"
      className="absolute top-3 right-3 z-[45] flex items-center gap-1.5 rounded-lg border border-[color:var(--border)] bg-[color:var(--bg)] px-2 py-1.5 shadow-lg"
      style={{ pointerEvents: "auto" }}
    >
      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            // Repeated Enter walks the hits; Shift+Enter walks back. The IME
            // guard is the composer's own rule (an Enter that ends a
            // composition picks the candidate, not the search).
            if (event.nativeEvent instanceof InputEvent && event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (event.shiftKey) onPrevious();
            else onNext();
          } else if (event.key === "Escape") {
            // Focus is in the bar, so no nearer handler owns this Esc;
            // claiming it keeps the global stop-the-agent shortcut from
            // also firing.
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
        placeholder={t("chat.findInConversation")}
        aria-label={t("chat.findInConversation")}
        spellCheck={false}
        autoComplete="off"
        className="w-52 rounded-md border border-[color:var(--border)] bg-transparent px-2 py-1 text-[13px] text-[color:var(--text)] outline-none placeholder:text-[color:var(--text-dim)] focus:border-[color:var(--accent)]"
      />
      <span aria-live="polite" className="min-w-14 whitespace-nowrap text-center text-xs text-[color:var(--text-muted)]">
        {countLabel}
      </span>
      <button
        type="button"
        onClick={onPrevious}
        title={t("chat.findPrevious")}
        aria-label={t("chat.findPrevious")}
        className="rounded-md px-1.5 py-0.5 text-[13px] leading-none text-[color:var(--text-muted)] hover:bg-[color:var(--bg-subtle)] hover:text-[color:var(--text)]"
      >
        ↑
      </button>
      <button
        type="button"
        onClick={onNext}
        title={t("chat.findNext")}
        aria-label={t("chat.findNext")}
        className="rounded-md px-1.5 py-0.5 text-[13px] leading-none text-[color:var(--text-muted)] hover:bg-[color:var(--bg-subtle)] hover:text-[color:var(--text)]"
      >
        ↓
      </button>
      <button
        type="button"
        onClick={onClose}
        title={t("chat.findClose")}
        aria-label={t("chat.findClose")}
        className="rounded-md px-1.5 py-0.5 text-[13px] leading-none text-[color:var(--text-muted)] hover:bg-[color:var(--bg-subtle)] hover:text-[color:var(--text)]"
      >
        ✕
      </button>
    </div>
  );
});
