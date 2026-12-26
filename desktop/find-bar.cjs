// In-page find bar for the Electron desktop shell.
//
// Chrome gives a page a find bar for free; Electron does not, so the preload
// draws one and drives `webContents.findInPage()` over IPC (main.cjs holds
// the found-in-page → renderer bridge). The bar lives here, in the preload,
// because it must work on every page the app loads, independent of the web
// app's React tree.
//
// Ctrl+F is intercepted here in the renderer rather than in the main process
// so that in-page handlers keep their priority, exactly as over
// browser-native find: the keydown is re-examined after the page's own
// listeners ran, and one that called preventDefault() (the file viewer's
// source search opens on Ctrl+F) keeps the key. The bar's DOM is created
// lazily on first open — after hydration — so React never sees or owns it.
// The xterm.js terminal renders to canvas, so its content is not findable.

const CHANNEL_FIND = "pi-web:find-in-page";
const CHANNEL_FIND_CLOSE = "pi-web:find-in-page-close";
const CHANNEL_FIND_RESULT = "pi-web:find-result";
const MAX_PREFILL_LENGTH = 100;

function setupFindBar({ ipcRenderer }) {
  let bar = null;
  let input = null;
  let count = null;
  let restoreFocus = null;

  function runFind(query, forward, findNext) {
    ipcRenderer.send(CHANNEL_FIND, { query, forward, findNext });
  }

  function showResult(result) {
    if (!bar || bar.style.display === "none") return;
    const query = input.value.trim();
    const matches = Number(result && result.matches) || 0;
    count.textContent = query === "" || matches === 0 ? "" : `${result.activeMatchOrdinal}/${matches}`;
    // `无结果` only on the final update, so typing never flashes it for a
    // partial count of 0.
    if (query !== "" && matches === 0 && result && result.finalUpdate) {
      count.textContent = "无结果";
    }
  }

  function open() {
    if (!document.body) return;
    ensureBar();
    const wasHidden = bar.style.display === "none";
    if (wasHidden) {
      // Prefill from the selection, as the browser find does; multi-line or
      // very long selections are noise, not a query.
      const selection = window.getSelection ? String(window.getSelection()).trim() : "";
      if (selection && selection.length <= MAX_PREFILL_LENGTH && !selection.includes("\n")) {
        input.value = selection;
      }
      restoreFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    bar.style.display = "flex";
    bar.classList.toggle("pi-find-dark", document.documentElement.classList.contains("dark"));
    input.focus();
    input.select();
    count.textContent = "";
    runFind(input.value.trim(), true, true);
  }

  function close() {
    if (!bar || bar.style.display === "none") return;
    bar.style.display = "none";
    count.textContent = "";
    ipcRenderer.send(CHANNEL_FIND_CLOSE);
    if (restoreFocus && document.contains(restoreFocus)) restoreFocus.focus();
    restoreFocus = null;
  }

  function ensureBar() {
    if (bar) return;

    const style = document.createElement("style");
    style.textContent = `
      .pi-find-bar { position: fixed; top: 10px; right: 14px; z-index: 2147483000;
        display: flex; align-items: center; gap: 6px; padding: 5px 8px;
        border-radius: 10px; border: 1px solid rgba(128,128,128,.45);
        background: rgba(255,255,255,.97); color: #18181b;
        font: 13px/1.4 system-ui, sans-serif; box-shadow: 0 6px 24px rgba(0,0,0,.25); }
      .pi-find-bar.pi-find-dark { background: rgba(30,30,34,.97); color: #e4e4e7; }
      .pi-find-bar input { width: 200px; padding: 3px 8px; font: inherit;
        border: 1px solid rgba(128,128,128,.45); border-radius: 6px;
        background: transparent; color: inherit; outline: none; }
      .pi-find-bar input:focus { border-color: #3b82f6; }
      .pi-find-bar .pi-find-count { min-width: 56px; text-align: center; white-space: nowrap; opacity: .75; }
      .pi-find-bar button { all: unset; cursor: pointer; padding: 2px 7px; border-radius: 6px;
        color: inherit; font: inherit; line-height: 1.2; }
      .pi-find-bar button:hover { background: rgba(128,128,128,.25); }
    `;
    document.head.appendChild(style);

    bar = document.createElement("div");
    bar.className = "pi-find-bar";
    bar.style.display = "none";

    input = document.createElement("input");
    input.type = "text";
    input.placeholder = "查找";
    input.setAttribute("aria-label", "查找");
    input.spellcheck = false;

    count = document.createElement("span");
    count.className = "pi-find-count";
    count.setAttribute("aria-live", "polite");

    const prev = document.createElement("button");
    prev.type = "button";
    prev.textContent = "↑";
    prev.title = "上一个（Shift+Enter）";
    prev.setAttribute("aria-label", "上一个");

    const next = document.createElement("button");
    next.type = "button";
    next.textContent = "↓";
    next.title = "下一个（Enter）";
    next.setAttribute("aria-label", "下一个");

    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.textContent = "✕";
    closeButton.title = "关闭（Esc）";
    closeButton.setAttribute("aria-label", "关闭查找");

    input.addEventListener("input", () => {
      count.textContent = "";
      // An empty query stops the running search on the main side.
      runFind(input.value.trim(), true, true);
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        const query = input.value.trim();
        if (query) runFind(query, !event.shiftKey, false);
      } else if (event.key === "Escape") {
        // Focus is inside the bar, so no page handler owns this Esc; claiming
        // it keeps the global stop-the-agent shortcut from also firing.
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    });
    prev.addEventListener("click", () => {
      if (input.value.trim()) runFind(input.value.trim(), false, false);
      input.focus();
    });
    next.addEventListener("click", () => {
      if (input.value.trim()) runFind(input.value.trim(), true, false);
      input.focus();
    });
    closeButton.addEventListener("click", () => close());

    bar.append(input, count, prev, next, closeButton);
    document.body.appendChild(bar);
  }

  window.addEventListener("keydown", (event) => {
    if (event.repeat) return;
    const key = typeof event.key === "string" ? event.key.toLowerCase() : "";
    if (key !== "f" || event.altKey || event.shiftKey || (!event.ctrlKey && !event.metaKey)) return;
    // Decide after the dispatch settles: a page handler that claims the key
    // (the file viewer's source search) keeps it, as over browser-native find.
    setTimeout(() => {
      if (!event.defaultPrevented) open();
    }, 0);
  });

  ipcRenderer.on(CHANNEL_FIND_RESULT, (_event, result) => showResult(result));
}

module.exports = { setupFindBar };
