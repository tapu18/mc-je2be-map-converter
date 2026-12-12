import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { detailsDirectory, readPages, renderPages } from "./compatibility-details.ts";

const page = (body: string) => new Map([["a.md", body]]);
const block = (id: string, body = "") => `<!-- generated:${id} -->\n${body}<!-- /generated -->`;

describe("renderPages", () => {
  it("replaces only the generated blocks and is stable", () => {
    const once = renderPages(page(`before\n${block("x", "old\n")}\nafter \`<!-- generated:… -->\`\n`), { x: "new" });
    expect(once.get("a.md")).toBe("before\n<!-- generated:x -->\n\nnew\n\n<!-- /generated -->\nafter `<!-- generated:… -->`\n");
    expect(renderPages(once, { x: "new" })).toEqual(once);
  });

  it("rejects unknown, unused and unclosed blocks", () => {
    expect(() => renderPages(page(block("y")), {})).toThrow("unknown generated block y");
    expect(() => renderPages(page("text"), { x: "" })).toThrow("No page has the generated blocks: x");
    expect(() => renderPages(page("<!-- generated:x -->\ntext"), { x: "" })).toThrow("malformed");
  });
});

/** GitHub's heading anchor. */
const anchorOf = (heading: string) => heading.trim().replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, "").replace(/ /g, "-");
const anchorsIn = (text: string) => new Set([...text.matchAll(/^#{1,6} (.+)$/gm)].map(match => anchorOf(match[1]!)));

it("has no broken local links between the status documents", () => {
  const docs = join(detailsDirectory, "..");
  const files = new Map([...readPages()].map(([name, text]) => [join(detailsDirectory, name), text]));
  files.set(join(docs, "feature-status.md"), readFileSync(join(docs, "feature-status.md"), "utf8"));
  const broken: string[] = [];
  for (const [file, text] of files) for (const [, link] of text.matchAll(/\]\(([^ )]+)\)/g)) {
    if (/^[a-z]+:/.test(link!)) continue;
    const [path, anchor] = decodeURIComponent(link!).split("#") as [string, string?];
    const target = path ? join(dirname(file), path) : file;
    if (!existsSync(target)) broken.push(`${file}: ${link}`);
    else if (anchor && target.endsWith(".md") && !anchorsIn(readFileSync(target, "utf8")).has(anchor)) broken.push(`${file}: ${link}`);
  }
  expect(broken).toEqual([]);
});
