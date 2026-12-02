// #358: private corpus input, aggregate-only output. Never print commands or map identifiers.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { rewriteCommand, type RewriteContext } from "@je2be/core";
import { loadJavaGrammars, loadRewriteContext } from "@je2be/converter";
import { corpusContext, type CorpusVersion } from "./corpus-grammar.ts";
import { terminalShape } from "./compatibility-inventory.ts";

const input = process.argv[2];
if (!input) throw new Error("usage: node tools/player-command-corpus.ts PRIVATE-commands.jsonl");
const root = fileURLToPath(new URL("../", import.meta.url));
const { java } = JSON.parse(readFileSync(new URL("./servers.json", import.meta.url), "utf8")) as {java: {version: string}};
const base = loadRewriteContext({commandsJson: `${root}servers/reports-${java.version}/reports/commands.json`, blocksJson: `${root}servers/reports-${java.version}/reports/blocks.json`, mappingsJson: `${root}servers/mappings/mappings.json`}, "snbt");
const grammars = loadJavaGrammars();
const contexts = new Map<string, RewriteContext>();
const shapes: Record<string, number> = {};
const counts: Record<string, number> = {};
const count = (key: string) => { counts[key] = (counts[key] ?? 0) + 1; };
for (const line of readFileSync(input, "utf8").split("\n").filter(Boolean)) {
  const row = JSON.parse(line) as CorpusVersion & {cmd: string};
  const command = row.cmd.trim();
  if (!/(?:^\/?|\brun )(?:clear|spawnpoint|experience|xp|setworldspawn)(?: |$)/.test(command)) continue;
  const chosen = corpusContext(row, command, grammars, base, contexts);
  if (!chosen.context) { count(chosen.different ? "ambiguous" : "noGrammar"); continue; }
  const ctx = chosen.context;
  const parsed = ctx.parser.parse(command);
  if (!parsed.ok) { count("invalid"); continue; }
  const shape = terminalShape(ctx.parser.root, parsed.nodes);
  if (!shape || !/^(?:clear|spawnpoint|experience|setworldspawn)(?: |$)/.test(shape)) continue;
  const canonical = shape.replace(/^(experience (?:add|set|query)) targets</, "$1 target<")
    .replace(" angle<minecraft:angle>", " rotation<minecraft:rotation>");
  shapes[canonical] = (shapes[canonical] ?? 0) + 1;
  const result = rewriteCommand(command, ctx);
  count(result.status);
  if (result.status !== "invalid" && result.issues.some(i => i.severity === "warning")) count("warning");
  if (shape.startsWith("clear")) {
    const item = parsed.nodes.findLast(n => n.name === "item")?.value;
    if (item?.kind === "itemPredicate") {
      if (item.legacyTag || item.alternatives.length) count("clearPredicateConditions");
      if (item.tag) count("clearItemTags");
      if (item.id === "*") count("clearWildcard");
    }
  }
}
console.log(JSON.stringify({counts, shapes: Object.fromEntries(Object.entries(shapes).sort())}, null, 2));
