// Regenerates the generated blocks of docs/compatibility/*.md (#744): npm run docs:compatibility [-- --check]
// The prose around the blocks is written by hand. Inputs are the repository's code and the Java reports only.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadRewriteContext } from "@je2be/converter";
import { textFormatFor } from "@je2be/core";
import { paths } from "../packages/bridge/src/paths.ts";
import { detailBlocks } from "./compatibility-detail-blocks.ts";

export const detailsDirectory = fileURLToPath(new URL("../docs/compatibility/", import.meta.url));
const marker = /^<!-- generated:([a-z-]+) -->\n[\s\S]*?^<!-- \/generated -->$/gm;

/** Replace every generated block. A page may not name an unknown block, and every block must be on some page. */
export function renderPages(pages: ReadonlyMap<string, string>, blocks: Readonly<Record<string, string>>): Map<string, string> {
  const used = new Set<string>();
  const rendered = new Map([...pages].map(([name, text]) => {
    const starts = text.match(/^<!-- generated:/gm)?.length ?? 0;
    let replaced = 0;
    const result = text.replace(marker, (_, id: string) => {
      const block = blocks[id];
      if (block === undefined) throw new Error(`${name}: unknown generated block ${id}`);
      used.add(id);
      replaced++;
      return `<!-- generated:${id} -->\n\n${block.trim()}\n\n<!-- /generated -->`;
    });
    if (starts !== replaced) throw new Error(`${name}: malformed generated block marker`);
    return [name, result] as const;
  }));
  const missing = Object.keys(blocks).filter(id => !used.has(id));
  if (missing.length) throw new Error(`No page has the generated blocks: ${missing.join(", ")}`);
  return rendered;
}

export function readPages(): Map<string, string> {
  return new Map(readdirSync(detailsDirectory).filter(name => name.endsWith(".md")).sort()
    .map(name => [name, readFileSync(join(detailsDirectory, name), "utf8")]));
}

export function currentBlocks(): Record<string, string> {
  const servers = JSON.parse(readFileSync(new URL("./servers.json", import.meta.url), "utf8")) as { java: { version: string; dataVersion: number }; bedrock: { version: string } };
  const reports = join(paths.commandsReport, "..");
  const context = loadRewriteContext({
    commandsJson: paths.commandsReport, blocksJson: join(reports, "blocks.json"), mappingsJson: paths.mappings,
  }, textFormatFor(servers.java.dataVersion));
  return detailBlocks({ context, reports, java: servers.java, bedrock: servers.bedrock.version });
}

if (import.meta.main) {
  const pages = readPages();
  const rendered = renderPages(pages, currentBlocks());
  const stale = [...rendered].filter(([name, text]) => pages.get(name) !== text);
  if (process.argv.includes("--check")) {
    if (stale.length) throw new Error(`Run npm run docs:compatibility: ${stale.map(([name]) => name).join(", ")}`);
  } else for (const [name, text] of stale) writeFileSync(join(detailsDirectory, name), text);
  console.log(stale.length ? `updated: ${stale.map(([name]) => name).join(", ")}` : "docs/compatibility is up to date");
}
