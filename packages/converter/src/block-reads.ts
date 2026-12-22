import { bedrockIdsReading, compactBlockReads, deserializeCommandIR, type BlockReadMappings, type CommandIR, type CompactBlockReads, type ExecuteStep } from "@je2be/core";

/**
 * The Java blocks that the runtime may read back from a BE block (#1069), or `"all"` when it may read any block.
 * The runtime reads blocks for `execute if|unless block` without a Bedrock predicate or with NBT, for `if|unless blocks`,
 * and for location predicates without a Bedrock predicate (`execute-steps.ts`, `location-predicate.ts`). Other
 * conditions use `matchBlock` and never read the table.
 */
export function blockReadNeeds(values: readonly unknown[]): Set<string> | "all" {
  const ids = new Set<string>();
  let all = false;
  const step = (s: ExecuteStep, macro: CommandIR["macro"]) => {
    if (s.kind !== "if" && s.kind !== "unless") return;
    const [sub, , predicate] = s.nodes;
    if (sub?.name === "blocks") { all = true; return; }
    if (sub?.name !== "block" || !predicate) return;
    const block = predicate.value;
    // A macro slot holds a placeholder value, so the line can test any block.
    if (block?.kind !== "block" || block.tag || macro?.arguments.some(a => a.start === predicate.start)) { all = true; return; }
    if (block.nbt || !block.bedrockPredicate) ids.add(block.id);
  };
  const location = (test: {blocks?: unknown; bedrock?: unknown}) => {
    if (test.bedrock !== undefined) return;
    if (!Array.isArray(test.blocks)) { all = true; return; }
    for (const id of test.blocks) {
      if (typeof id !== "string" || id.startsWith("#")) all = true;
      else ids.add(id);
    }
  };
  const visit = (value: any, macro?: CommandIR["macro"]): void => {
    if (all) return;
    if (typeof value === "string") {
      if (!value.startsWith("{") && !value.startsWith("[") || !value.includes("block")) return;
      const decoded = deserializeCommandIR(value);
      if (decoded.ok) { visit(decoded.document.ir); return; }
      try { visit(JSON.parse(value)); } catch { /* Ordinary source text. */ }
    } else if (Array.isArray(value)) { for (const item of value) visit(item, macro); }
    else if (value && typeof value === "object" && !(value instanceof Map)) {
      const slots = value.macro ?? macro;
      if (Array.isArray(value.context) && typeof value.source === "string") for (const s of value.context) step(s, slots);
      const block = value.block;
      if (block && typeof block === "object" && !Array.isArray(block) && block.state && typeof block.state === "object" && block.kind === undefined) location(block);
      for (const item of Object.values(value)) visit(item, slots);
    }
  };
  for (const value of values) visit(value);
  return all ? "all" : ids;
}

/** The table to write to scripts/data.js, or undefined when nothing reads blocks. */
export function blockReadTable(table: BlockReadMappings, needs: Set<string> | "all"): CompactBlockReads | undefined {
  if (needs === "all") return compactBlockReads(table);
  return needs.size ? compactBlockReads(table, bedrockIdsReading(table, needs)) : undefined;
}
