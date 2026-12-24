import { legacyEntityFields, legacySelectorNbt } from "../features/entity_nbt/equipment.ts";
import { mapSelectorNbt, normalizeArguments } from "./normalize-arguments.ts";
import type { CommandNormalization } from "./normalize-command.ts";
import type { CommandIR } from "./parser.ts";

/** Java 1.21.5 replaced the fixed-length HandItems/ArmorItems lists with a slot-keyed equipment compound and the float FallDistance with the double fall_distance. */
export function normalize1215Equipment(ir: CommandIR): CommandNormalization {
  return normalizeArguments(ir, (nodes, index, owner) => {
    const value = nodes[index]?.value;
    if (value?.kind === "selector") return mapSelectorNbt(value, legacySelectorNbt);
    if (value?.kind === "nbtPath" && ["data", "if", "unless", "store"].includes(owner) && nodes[index - 2]?.name === "entity") {
      const [root] = value.path;
      const filter = root?.kind === "filter" && root.compound && root.filter.type === "compound" ? [{...root, filter: legacySelectorNbt(root.filter)}] : [];
      const [field, ...rest] = value.path.slice(filter.length);
      const key = field?.kind === "key" && legacyEntityFields.get(field.key);
      if (key) return {...value, path: [...filter, {kind: "key", key}, ...rest]};
      if (filter.length) return {...value, path: [...filter, ...value.path.slice(1)]};
    }
    if (value?.kind === "nbt" && value.value.type === "compound"
      && owner === "data" && nodes[0]?.name === "merge" && nodes[1]?.name === "entity") {
      if ([...value.value.value.keys()].some(key => legacyEntityFields.has(key))) {
        return {...value, value: {type: "compound", value: new Map([...value.value.value].map(([key, tag]) =>
          [legacyEntityFields.get(key) ?? key, tag]))}};
      }
    }
  });
}
