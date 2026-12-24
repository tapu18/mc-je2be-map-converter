// The `facing` of buttons and levers on floors and ceilings (#1341). Bedrock does not have it, so the runtime gets a table
// of the saved terrain and the structures, for the blocks whose facing a condition of the world tests.
import {
  child, facings, normalizeCommandIR, paletteEntry, rememberedFacing, toCommandIR,
  type BlockDefaults, type FacingList, type MappingLookup, type NbtCompound, type RememberedBlocks, type RewriteContext,
} from "@je2be/core";
import { lostFacingBlocks } from "./block-reads.ts";

/** Append the blocks of the chunk that Bedrock would show without their facing. */
export function savedFacings(chunk: NbtCompound, ids: ReadonlySet<string>, out: FacingList, defaults?: BlockDefaults): void {
  const chunkX = Number(child(chunk, "xPos")?.value), chunkZ = Number(child(chunk, "zPos")?.value);
  const sections = child(chunk, "sections");
  if (sections?.type !== "list") return;
  for (const section of sections.value) {
    const states = child(section, "block_states"), palette = child(states, "palette"), data = child(states, "data"), sectionY = child(section, "Y");
    if (palette?.type !== "list" || sectionY?.type !== "byte") continue;
    const kept = palette.value.map(entry => {
      const {name, properties} = paletteEntry(entry, defaults);
      const facing = ids.has(name) ? rememberedFacing(name, properties) : undefined;
      return facing ? facings.indexOf(facing) : -1;
    });
    if (kept.every(facing => facing < 0)) continue;
    // Since Java 1.16, no index spans two longs. A palette of one entry has no data.
    const bits = Math.max(4, Math.ceil(Math.log2(palette.value.length))), perLong = Math.floor(64 / bits), mask = (1n << BigInt(bits)) - 1n;
    for (let index = 0; index < 4096; index++) {
      const word = data?.type === "longArray" ? BigInt.asUintN(64, data.value[Math.floor(index / perLong)]!) : 0n;
      const facing = kept[Number(word >> BigInt(index % perLong * bits) & mask)]!;
      if (facing >= 0) out.push(chunkX * 16 + (index & 15), sectionY.value * 16 + (index >> 8), chunkZ * 16 + (index >> 4 & 15), facing);
    }
  }
}

/** The blocks whose facing the commands of the world test: in runtime data, and in the text of command blocks. */
export function testedFacings(values: readonly unknown[], commands: Iterable<string>, ctx: RewriteContext): Set<string> {
  const lines = [...new Set(commands)].flatMap(command => {
    if (!command.includes("facing")) return [];
    const source = command.trim(), parsed = ctx.parser.parse(source);
    const normalized = parsed.ok ? normalizeCommandIR(toCommandIR(source, parsed.nodes), ctx.sourceVersion ?? "26.3") : undefined;
    return normalized?.ok ? [normalized.ir] : [];
  });
  return lostFacingBlocks([...values, ...lines]);
}

export function rememberedTypes(ids: ReadonlySet<string>, mappings: MappingLookup): RememberedBlocks["types"] {
  return [...ids].sort().flatMap((id): RememberedBlocks["types"] => {
    const mapped = mappings.blockPredicate(id);
    return mapped.status === "mapped" ? [[id, mapped.target.id]] : [];
  });
}

/**
 * Whether Bedrock could place or move a remembered block with the command, where the runtime does not see it. A command
 * that names no such block can only remove one, and then the block at the position tells.
 */
export function movesFacings(command: string, ids: ReadonlySet<string>): boolean {
  const [, name, rest = ""] = /(?:^\s*\/?|\srun )(setblock|fill|clone|place)\s(.*)$/s.exec(command) ?? [];
  if (name === "clone" || name === "place") return true;
  return !!name && [...ids].some(id => new RegExp(`(?:^|[\\s:])${id.slice("minecraft:".length)}(?![\\w/])`).test(rest));
}
