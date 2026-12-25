import {
  bannerData, bannerLook, bedrockBanner, bedrockPatterns, patternsKey, buildMcstructure, frameStructureId, irTextFormat, isFrameType, itemStack, itemWrites, lootCommandTable, lootItems, nbt, plainFrameItem, prepareSummon,
  type CommandIR, type LootTable, type NbtTag, type PlacedEntity, type StackSpec,
} from "@je2be/core";
import { isSingleStack, restoreItem } from "./item-restore.ts";
import { visitSerializedCommands } from "./serialized-commands.ts";
import { frameBlock } from "./template-contents.ts";

/** The stack of a frame block as Bedrock saves it, with what the structure can hold of its components. */
function savedItem({id, damage, name, lore, unbreakable, canBreak, canPlaceOn, customData, compared}: StackSpec, bedrock: string) {
  const patterns = compared?.value.get(patternsKey);
  const item = nbt.compound({Name: nbt.string(bedrock), Count: nbt.byte(1), Damage: nbt.short(bannerData(id) ?? 0), WasPickedUp: nbt.byte(0),
    ...(damage ? {tag: nbt.compound({Damage: nbt.int(damage)})} : patterns && {tag: nbt.compound({Patterns: bedrockPatterns(patterns)})})});
  const components = nbt.compound(new Map([...compared?.value ?? [], ...(customData ? [["minecraft:custom_data", customData] as const] : [])]));
  restoreItem(item, {
    ...(name !== undefined && {name}), ...(lore && {lore}), ...(unbreakable && {unbreakable}), ...(canBreak && {canBreak}), ...(canPlaceOn && {canPlaceOn}),
    // One item's data belongs to a property of the pack's module, whose ID depends on this pack. The runtime keeps it itself.
    ...(components.value.size && !isSingleStack(bedrock) && {components}),
  }, "");
  return item;
}

/** Every Java ID in a text, also as a part of something else. More structures than needed do no harm. */
const namedIds = (text: string): string[] => [...new Set(text.match(/[a-z0-9_]+/g))].map(word => "minecraft:" + word);

/**
 * One structure per item that the packs can show in the frames they summon (#1222) or write into them and the saved frames (#1417), because no
 * script can put an item into a frame. The item as a command names it also has its name and data in the block, which players
 * take out; the plain ones only show the type.
 */
export function frameStructures(commands: unknown, itemIds: ReadonlyMap<string, string>, tables: ReadonlyMap<string, LootTable>, saved: readonly PlacedEntity[] = []): [string, Uint8Array][] {
  /** What the frames look like without their item. */
  const looks = new Map<string, {glow: boolean; turned: number}>(), items = new Map<string, [item: NbtTag, stack: StackSpec, bedrock: string]>(), made = new Map<string, Uint8Array>();
  const add = ({glow, turned}: {glow: boolean; turned: number}, item: NbtTag, stack: StackSpec, bedrock: string) => {
    made.set(frameStructureId(glow, turned, item), buildMcstructure({size: [1, 1, 1], fillAir: false,
      blocks: [frameBlock({pos: [0, 0, 0], glow, facing: 1, rotation: turned, dropChance: 1, item: savedItem(stack, bedrock)}, false)]}));
  };
  const look = (glow: boolean, turned: number) => looks.set(`${glow} ${turned}`, {glow, turned});
  const bedrockId = (stack: StackSpec) => stack.book ? "minecraft:written_book" : bannerData(stack.id) === undefined ? itemIds.get(stack.id) : bedrockBanner;
  /** Also under its look alone, for a frame that gets the same banner from elsewhere (#1468). */
  const addBanner = ({id, compared}: StackSpec) => {
    const patterns = compared?.value.get(patternsKey), look = bannerLook(id, patterns);
    if (bannerData(id) !== undefined && patterns) items.set(frameStructureId(false, 0, look), [look, {id, amount: 1, compared: nbt.compound({[patternsKey]: patterns})}, bedrockBanner]);
  };
  visitSerializedCommands(commands, serialized => serialized.includes("item_frame"), ({name}, _macro, ir) => {
    for (const {kind, nodes: [type]} of ir.context) if (kind === "summon" && type?.value?.kind === "resource" && isFrameType(type.value.id)) look(type.value.id !== "minecraft:item_frame", 0);
    const prepared = name === "summon" ? prepareSummon(ir) : undefined;
    if (!prepared || !("special" in prepared) || prepared.special?.kind !== "frame") return;
    const {frame} = prepared.special, bedrock = frame.shown && bedrockId(frame.shown.stack);
    look(frame.glow, frame.turned);
    if (!bedrock) return;
    add(frame, frame.shown!.item, frame.shown!.stack, bedrock);
    addBanner(frame.shown!.stack);
  });
  for (const {type, savedFrame} of saved) if (savedFrame) look(type === "je2be:glow_item_frame", savedFrame.turned ?? 0);
  if (!looks.size) return [];
  const plain = new Set<string>();
  let copied = false;
  visitSerializedCommands(commands, serialized => /\bItem\b|\breplace\b/.test(serialized), (_command, _macro, ir) => {
    const sources = new Set(itemWrites(ir).flatMap(({type, source}) => type === undefined || isFrameType(type) ? [source] : []));
    copied ||= sources.has("copied");
    if (!sources.has("named")) return;
    const terminal = terminalOf(ir), table = lootCommandTable(terminal);
    const stack = writtenStack(terminal), bedrock = stack && bedrockId(stack[1]);
    if (bedrock) {
      items.set(frameStructureId(false, 0, stack[0]), [...stack, bedrock]);
      addBanner(stack[1]);
    }
    for (const id of table === undefined ? namedIds(ir.source) : lootItems(table, tables)) plain.add(id);
  });
  if (copied) for (const id of namedIds(JSON.stringify(commands))) plain.add(id);
  for (const id of plain) {
    const bedrock = id === "minecraft:written_book" ? id : itemIds.get(id);
    if (bannerData(id) !== undefined) items.set(id, [bannerLook(id, undefined), {id, amount: 1}, bedrockBanner]);
    else if (bedrock) items.set(bedrock, [plainFrameItem(bedrock), {id, amount: 1}, bedrock]);
  }
  for (const frame of looks.values()) for (const item of items.values()) add(frame, ...item);
  return [...made];
}

const terminalOf = (ir: CommandIR): CommandIR => ir.command?.run ? terminalOf(ir.command.run) : ir;

/** The whole stack in `data modify entity … Item set value`, which the runtime looks up by this NBT. */
function writtenStack(ir: CommandIR): [item: NbtTag, stack: StackSpec] | undefined {
  const {name, nodes = []} = ir.command ?? {}, path = nodes[3]?.value, value = nodes[6]?.value;
  if (name !== "data" || path?.kind !== "nbtPath" || path.path.length !== 1 || nodes[4]?.name !== "set" || value?.kind !== "nbt") return;
  const stack = itemStack(value.value, irTextFormat(ir) === "json", id => value.bedrockBlocks?.[id], []);
  return stack && typeof stack !== "string" ? [value.value, stack] : undefined;
}
