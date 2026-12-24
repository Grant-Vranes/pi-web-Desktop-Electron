import assert from "node:assert/strict";

/**
 * The session's ```js fence must actually gain Prism tokens. A plain box here
 * means Prism registered its languages into a different refractor instance
 * than the one the highlighter renders with (a production-build-only failure:
 * module concatenation can split refractor/core across chunks), which the
 * highlighter swallows without an error.
 */
export async function checkCodeHighlight(page) {
  // The fence renders plain until its language chunk loads and an idle slice
  // promotes it (lib/highlight-queue.ts, lib/prism-languages.ts), so wait.
  const fence = page.locator(".markdown-code-block", {
    has: page.locator(".markdown-code-lang", { hasText: /^js$/ }),
  });
  await fence.locator(".token").first().waitFor({ timeout: 15_000 });
  assert.equal(await fence.count(), 1, "exactly one ```js fence in the fixture");
  console.log("PASS: code fences gain Prism tokens once their language loads");
}
