import type { NbtTag } from "../nbt/nbt.ts";
import { normalizeArguments } from "./normalize-arguments.ts";
import type { ArgumentValue } from "./arguments.ts";
import type { CommandNormalization } from "./normalize-command.ts";
import type { CommandIR } from "./parser.ts";

/** Whether the pattern has a list that could be longer than a list it otherwise matches. */
export function hasLongList(pattern: NbtTag | undefined): boolean {
  if (pattern?.type === "compound") return [...pattern.value.values()].some(hasLongList);
  return pattern?.type === "list" && (pattern.value.length > 1 || pattern.value.some(hasLongList));
}

const loose = { looseLists: true } as const;

function markValue(value: ArgumentValue): ArgumentValue | undefined {
  switch (value.kind) {
    case "selector":
      if (!value.selector.arguments.some(({ value: v }) => v.kind === "nbt" && hasLongList(v.value))) return;
      return { ...value, selector: { ...value.selector, arguments: value.selector.arguments.map(argument =>
        argument.value.kind === "nbt" && hasLongList(argument.value.value) ? { ...argument, value: { ...argument.value, ...loose } } : argument) } };
    case "nbtPath":
      if (!value.path.some(node => node.kind === "filter" && hasLongList(node.filter))) return;
      return { ...value, path: value.path.map(node => node.kind === "filter" && hasLongList(node.filter) ? { ...node, ...loose } : node) };
    case "block":
      return hasLongList(value.nbt) ? { ...value, ...loose } : undefined;
    case "itemPredicate":
      if (!value.alternatives.some(group => group.some(test => test.op === "~" && hasLongList(test.value)))) return;
      return { ...value, alternatives: value.alternatives.map(group => group.map(test => test.op === "~" && hasLongList(test.value) ? { ...test, ...loose } : test)) };
  }
}

/** 1.20.4 → 1.20.5: a list of an NBT condition no longer matches a shorter list (#1480). Mark the conditions that could tell. */
export const normalizeLooseLists = (ir: CommandIR): CommandNormalization => normalizeArguments(ir, (nodes, index) => {
  const { value, parser } = nodes[index]!;
  // A placed block writes its NBT instead of comparing it.
  return value && parser !== "minecraft:block_state" ? markValue(value) : undefined;
});
