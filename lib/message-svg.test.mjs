import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  interopDefault: true,
  moduleCache: false,
});
const { buildSvgDocument } = await jiti.import("./message-svg.ts");

function part(html, width, height) {
  return { html, width, height };
}

test("the SVG document wraps the parts in a padded, column-laid foreignObject", () => {
  const svg = buildSvgDocument(
    [part('<div xmlns="http://www.w3.org/1999/xhtml">a</div>', 754, 40),
     part('<div xmlns="http://www.w3.org/1999/xhtml">b</div>', 754, 60)],
    "rgb(18, 18, 18)",
  );
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="786" height="140" viewBox="0 0 786 140">/);
  // Two blocks of 40 + 60 plus the 8px gap between them, inside 16px padding.
  assert.equal(svg.indexOf("width=\"786\" height=\"140\"") > -1, true);
  assert.equal(svg.indexOf("<foreignObject x=\"0\" y=\"0\" width=\"786\" height=\"140\">") > -1, true);
  assert.equal(svg.indexOf('style="background:rgb(18, 18, 18);padding:16px;display:flex;flex-direction:column;gap:8px;box-sizing:border-box;width:786px;"') > -1, true);
  assert.equal(svg.indexOf(">a</div>") > -1 && svg.indexOf(">b</div>") > -1, true);
  assert.equal(svg.endsWith("</foreignObject></svg>"), true);
});

test("width follows the widest part, height stacks them all", () => {
  const svg = buildSvgDocument(
    [part("<p>wide</p>", 800, 10), part("<p>short</p>", 500, 30)],
    "#ffffff",
  );
  assert.match(svg, /width="832" height="80" viewBox="0 0 832 80"/);
});

test("a single part takes no gap into account", () => {
  const svg = buildSvgDocument([part("<p>only</p>", 100, 50)], "rgb(255, 255, 255)", 10, 0);
  assert.match(svg, /width="120" height="70"/);
});

test("no content to serialize is a caller's mistake, reported as one", () => {
  assert.throws(() => buildSvgDocument([], "#ffffff"), /No message content/);
});
