import { legacyDisplayBlockState } from "../features/entity/display-schema.ts";
import { nbt } from "../nbt/nbt.ts";
import { normalizeArguments } from "./normalize-arguments.ts";
import type { CommandNormalization } from "./normalize-command.ts";
import type { CommandIR } from "./parser.ts";

/** 26.2 → 26.3: `summon block_display` reads `block_state` as `{id, properties}` instead of `{Name, Properties}`. */
export function normalize26_3DisplayBlockState(ir: CommandIR): CommandNormalization {
  return normalizeArguments(ir, (nodes, index, owner) => {
    const value = nodes[index]?.value;
    const kind = nodes[0]?.value;
    if (owner !== "summon" || value?.kind !== "nbt" || value.value.type !== "compound"
      || kind?.kind !== "resource" || !/^(?:minecraft:)?block_display$/.test(kind.id)) return;
    const block = value.value.value.get("block_state");
    if (block?.type !== "compound") return;
    return {...value, value: nbt.compound(new Map([...value.value.value, ["block_state", legacyDisplayBlockState(block)]]))};
  });
}
