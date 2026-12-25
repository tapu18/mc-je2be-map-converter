import { bedrockIdsReading, eventCriterion, compactBlockReads, comparedMovingBlock, deserializeCommandIR, lostFacingFilter, movingBlockKey, normalizeCommandIR, testsLostFacing, type BlockReadMappings, type CommandIR, type CompactBlockReads, type ExecuteStep } from "@je2be/core";

type Macro = CommandIR["macro"];
type LocationTest = {blocks?: unknown; bedrock?: unknown};
type RuntimeDataVisitor = {
  /** Whether to decode a serialized string. Test plain words only; nested IR is escaped once per level. */
  mayMatch(serialized: string): boolean;
  step(step: ExecuteStep, macro: Macro): void;
  location?(test: LocationTest): void;
  command?(command: NonNullable<CommandIR["command"]>, macro: Macro): void;
};

/** A macro template keeps the IDs of its own release, and the runtime normalizes each expanded line (#1499). */
function expandedForm(value: any): any {
  if (typeof value.macro?.version !== "string" || typeof value.source !== "string" || !Array.isArray(value.context)) return value;
  const normalized = normalizeCommandIR(value, value.macro.version);
  return normalized.ok ? normalized.ir : value;
}

/** Visit the execute steps and the block tests of location predicates in runtime data. */
function visitRuntimeData(values: readonly unknown[], visitor: RuntimeDataVisitor): void {
  const visit = (raw: any, macro?: Macro): void => {
    const value = raw && typeof raw === "object" ? expandedForm(raw) : raw;
    if (typeof value === "string") {
      if (!value.startsWith("{") && !value.startsWith("[") || !visitor.mayMatch(value)) return;
      const decoded = deserializeCommandIR(value);
      if (decoded.ok) { visit(decoded.document.ir); return; }
      try { visit(JSON.parse(value)); } catch { /* Ordinary source text. */ }
    } else if (Array.isArray(value)) { for (const item of value) visit(item, macro); }
    else if (value && typeof value === "object" && !(value instanceof Map)) {
      const slots = value.macro ?? macro;
      if (Array.isArray(value.context) && typeof value.source === "string") for (const s of value.context) visitor.step(s, slots);
      if (typeof value.command?.name === "string") visitor.command?.(value.command, slots);
      const block = value.block;
      if (block && typeof block === "object" && !Array.isArray(block) && block.state && typeof block.state === "object" && block.kind === undefined) visitor.location?.(block);
      for (const item of Object.values(value)) visit(item, slots);
    }
  };
  for (const value of values) visit(value);
}

const isCondition = (step: ExecuteStep) => step.kind === "if" || step.kind === "unless";

/** The block tags that the runtime's `execute if|unless block` conditions name (#1275). A macro hole cannot be in one: the line does not compile. */
export function namedBlockTags(values: readonly unknown[]): Set<string> {
  const tags = new Set<string>();
  visitRuntimeData(values, {
    mayMatch: serialized => serialized.includes("block") && serialized.includes("#"),
    step(step) {
      const block = step.nodes[2]?.value;
      if (isCondition(step) && step.nodes[0]?.name === "block" && block?.kind === "block" && block.tag) tags.add(block.id);
    },
  });
  return tags;
}

/** The blocks whose lost `facing` a condition or a filter tests (#1341). A filter with a macro hole can name any block. */
export function lostFacingBlocks(values: readonly unknown[]): Set<string> {
  const ids = new Set<string>();
  const fixed = (node: ExecuteStep["nodes"][number] | undefined, macro: Macro) => !!node && !macro?.arguments.some(hole => hole.start < node.end && hole.end > node.start);
  visitRuntimeData(values, {
    mayMatch: serialized => serialized.includes("facing"),
    step(step, macro) {
      const node = step.nodes[2], block = node?.value;
      if (isCondition(step) && step.nodes[0]?.name === "block" && block?.kind === "block" && testsLostFacing(block) && fixed(node, macro)) ids.add(block.id);
    },
    command(command, macro) {
      const filter = lostFacingFilter(command);
      if (filter && fixed(command.nodes.find(node => node.value === filter), macro)) ids.add(filter.id);
    },
  });
  return ids;
}

/** The blocks that conditions compare with what a piston moves (#1420). */
export function comparedMovingBlocks(values: readonly unknown[]): string[] {
  const ids = new Set<string>();
  visitRuntimeData(values, {
    mayMatch: serialized => serialized.includes(movingBlockKey),
    step(step) { const id = comparedMovingBlock(step); if (id) ids.add(id); },
  });
  return [...ids].sort();
}

/** The Java blocks whose mining the saved objectives or a command's new objective count (#1425), or `"all"` when a macro names the criterion. */
export function minedBlockNeeds(criteria: Iterable<string | undefined>, values: readonly unknown[]): Set<string> | "all" {
  const ids = new Set<string>();
  let all = false;
  const add = (criterion: string | undefined) => {
    const event = eventCriterion(criterion);
    if (event?.startsWith("minecraft.mined:")) ids.add(event.slice("minecraft.mined:".length).replace(".", ":"));
  };
  for (const criterion of criteria) add(criterion);
  visitRuntimeData(values, {
    mayMatch: serialized => !all && serialized.includes("objectives"),
    step() {},
    command({name, nodes}, macro) {
      if (name !== "scoreboard" || nodes[0]?.name !== "objectives" || nodes[1]?.name !== "add") return;
      const node = nodes.find(({name}) => name === "criteria");
      if (node && macro?.arguments.some(hole => hole.start < node.end && hole.end > node.start)) all = true;
      else if (node?.value?.kind === "word") add(node.value.value);
    },
  });
  return all ? "all" : ids;
}

/**
 * The Java blocks that the runtime may read back from a BE block (#1069), or `"all"` when it may read any block.
 * The runtime reads blocks for `execute if|unless block` without a Bedrock predicate or with NBT, for `if|unless blocks`,
 * and for location predicates without a Bedrock predicate (`execute-steps.ts`, `location-predicate.ts`). Other
 * conditions use `matchBlock` and never read the table. A condition on a tag that `members` does not know fails unread.
 */
export function blockReadNeeds(values: readonly unknown[], members: (tag: string) => readonly string[] | undefined = () => undefined): Set<string> | "all" {
  const ids = new Set<string>();
  let all = false;
  visitRuntimeData(values, {
    mayMatch: serialized => !all && serialized.includes("block"),
    step(step, macro) {
      if (!isCondition(step)) return;
      const [sub, , predicate] = step.nodes;
      if (sub?.name === "blocks") { all = true; return; }
      if (sub?.name !== "block" || !predicate) return;
      const block = predicate.value;
      // A macro slot holds a placeholder value, so the line can test any block.
      if (block?.kind !== "block" || macro?.arguments.some(a => a.start === predicate.start)) all = true;
      else if (block.tag) {
        const tagged = members(block.id);
        for (const id of tagged ?? []) ids.add(id);
        // An empty tag matches nothing, but the runtime still reads the position, which needs a table.
        if (tagged && !tagged.length) ids.add("minecraft:air");
      }
      else if (block.nbt || !block.bedrockPredicate) ids.add(block.id);
    },
    location(test) {
      if (test.bedrock !== undefined) return;
      if (!Array.isArray(test.blocks)) { all = true; return; }
      for (const id of test.blocks) {
        if (typeof id !== "string" || id.startsWith("#")) all = true;
        else ids.add(id);
      }
    },
  });
  return all ? "all" : ids;
}

/** The table to write to scripts/data.js, or undefined when nothing reads blocks. */
export function blockReadTable(table: BlockReadMappings, needs: Set<string> | "all"): CompactBlockReads | undefined {
  if (needs === "all") return compactBlockReads(table);
  return needs.size ? compactBlockReads(table, bedrockIdsReading(table, needs)) : undefined;
}
