import { buildMcstructure, nbt, prepareSummon, type FrameSpec, type StackSpec } from "@je2be/core";
import { isSingleStack, restoreItem } from "./item-restore.ts";
import { visitSerializedCommands } from "./serialized-commands.ts";
import { frameBlock } from "./template-contents.ts";

/** The stack of a frame block as Bedrock saves it, with what the structure can hold of its components. */
function savedItem({damage, name, lore, unbreakable, canBreak, canPlaceOn, customData, compared}: StackSpec, bedrock: string) {
  const item = nbt.compound({Name: nbt.string(bedrock), Count: nbt.byte(1), Damage: nbt.short(0), WasPickedUp: nbt.byte(0), ...(damage && {tag: nbt.compound({Damage: nbt.int(damage)})})});
  const components = nbt.compound(new Map([...compared?.value ?? [], ...(customData ? [["minecraft:custom_data", customData] as const] : [])]));
  restoreItem(item, {
    ...(name !== undefined && {name}), ...(lore && {lore}), ...(unbreakable && {unbreakable}), ...(canBreak && {canBreak}), ...(canPlaceOn && {canPlaceOn}),
    // One item's data belongs to a property of the pack's module, whose ID depends on this pack. The runtime keeps it itself.
    ...(components.value.size && !isSingleStack(bedrock) && {components}),
  }, "");
  return item;
}

/** One structure per item that a `summon item_frame` names, because no script can put an item into a frame (#1222). */
export function summonFrameStructures(commands: unknown, itemIds: ReadonlyMap<string, string>): [string, Uint8Array][] {
  const found = new Map<string, FrameSpec>();
  visitSerializedCommands(commands, serialized => serialized.includes("item_frame"), ({name}, _macro, ir) => {
    const prepared = name === "summon" ? prepareSummon(ir) : undefined;
    if (prepared && "special" in prepared && prepared.special?.kind === "frame" && prepared.special.frame.shown) found.set(prepared.special.frame.shown.structure, prepared.special.frame);
  });
  return [...found].flatMap(([id, {facing, glow, shown}]) => {
    const {stack, turned} = shown!, bedrock = stack.book ? "minecraft:written_book" : itemIds.get(stack.id);
    if (!bedrock) return [];
    const block = frameBlock({pos: [0, 0, 0], glow, facing, rotation: turned, dropChance: 1, item: savedItem(stack, bedrock)}, false);
    return [[id, buildMcstructure({size: [1, 1, 1], blocks: [block], fillAir: false})] as [string, Uint8Array]];
  });
}
