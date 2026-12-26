import { nbt, type NbtCompound, type NbtTag } from "../nbt/nbt.ts";
import type { ArgumentValue, NbtPathNode } from "./arguments.ts";
import { mapSelectorNbt, normalizeArguments } from "./normalize-arguments.ts";
import type { CommandNormalization } from "./normalize-command.ts";
import type { CommandIR, ParsedNode } from "./parser.ts";
import { nbtList } from "./snbt.ts";

// 1.20.1 → 1.20.2: effects in NBT got names instead of numbers, and other keys (#1668). Measured in
// packages/bridge/src/versioned-grammar-effects-1-20.servers.test.ts.

/** The DataVersion of Java 1.20.2, which first saves effects by name. */
export const NAMED_EFFECTS_DATA_VERSION = 3578;

/** The effects by their number, from 1. */
const effectNames = `speed slowness haste mining_fatigue strength instant_health instant_damage jump_boost nausea regeneration resistance
  fire_resistance water_breathing invisibility blindness night_vision hunger weakness poison wither health_boost absorption saturation glowing
  levitation luck unluck slow_falling conduit_power dolphins_grace bad_omen hero_of_the_village darkness`.trim().split(/\s+/);
/** Every other number of a beacon is lost when the game loads it. */
const beaconEffects = new Set(["speed", "haste", "resistance", "jump_boost", "strength", "regeneration"].map(name => "minecraft:" + name));

const effectKeys = new Map([["Id", "id"], ["Amplifier", "amplifier"], ["Duration", "duration"], ["Ambient", "ambient"], ["ShowParticles", "show_particles"],
  ["ShowIcon", "show_icon"], ["HiddenEffect", "hidden_effect"], ["FactorCalculationData", "factor_calculation_data"]]);
const stewKeys = new Map([["EffectId", "id"], ["EffectDuration", "duration"]]);
/** The lists of effects of mobs, clouds and arrows. */
const effectLists = new Map([["ActiveEffects", "active_effects"], ["Effects", "effects"], ["CustomPotionEffects", "custom_potion_effects"]]);
const potions = new Set(["potion", "splash_potion", "lingering_potion", "tipped_arrow"].map(name => "minecraft:" + name));
const beaconKeys = new Map([["Primary", "primary_effect"], ["Secondary", "secondary_effect"]]);

/** Java before 1.20.2 does not know these: it ignores a written one, and a condition on it matches nothing. */
const newKeys = new Set([...effectLists.values(), "stew_effects", ...beaconKeys.values()]);

const stacks = new Set(["Item", "SelectedItem", "item", "Inventory", "EnderItems", "HandItems", "ArmorItems", "Items", "ChargedProjectiles", "RecordItem"]);
/** Entities and block entities in others. `SpawnPotentials[].data.entity` and `SpawnData.entity` are those of spawners. */
const nested = new Set(["Passengers", "TileEntityData", "BlockEntityTag", "EntityTag", "SpawnData", "SpawnPotentials", "entity"]);

/** The value of a condition that nothing matches: no list of effects is a number. */
const never = nbt.byte(0);
const compound = (value: Map<string, NbtTag>): NbtCompound => ({ type: "compound", value });
const namespaced = (id: string): string => id.includes(":") ? id : "minecraft:" + id;
const nameOf = (id: number): string | undefined => effectNames[id - 1] && "minecraft:" + effectNames[id - 1];

/** Java reads a number of any type where it wants an integer, and 0 from anything else. */
function integer(tag: NbtTag | undefined): number {
  if (typeof tag?.value === "bigint") return Number(BigInt.asIntN(32, tag.value));
  return typeof tag?.value === "number" ? Math.trunc(tag.value) : 0;
}

/**
 * One effect with the new names. Undefined for a value that Java skips, and for a condition that no effect meets: Java saves
 * the number as an int, and compares the types too.
 */
function upgradeEffect(tag: NbtTag, written: boolean, keys = effectKeys): NbtCompound | undefined {
  if (tag.type !== "compound") return;
  const result = new Map<string, NbtTag>();
  for (const [key, value] of tag.value) {
    const name = keys.get(key);
    if (!name) { if (written) continue; return; }
    if (name === "id") {
      const id = written || value.type === "int" ? nameOf(integer(value)) : undefined;
      if (!id) return;
      result.set(name, nbt.string(id));
    } else if (name === "hidden_effect") {
      const hidden = upgradeEffect(value, written);
      if (hidden) result.set(name, hidden);
      else if (!written) return;
    } else if (name === "amplifier" && written) {
      // Read as a byte. A negative one becomes 0.
      result.set(name, nbt.byte(Math.max(0, integer(value) << 24 >> 24)));
    } else result.set(name, value);
  }
  return written && !result.has("id") ? undefined : compound(result);
}

/** A list of effects. Undefined for a value without any, which Java reads like a missing key. */
function upgradeEffects(tag: NbtTag, written: boolean, keys = effectKeys): NbtTag | undefined {
  if (tag.type !== "list") return written ? undefined : never;
  const effects = tag.value.map(effect => upgradeEffect(effect, written, keys));
  if (written) {
    const kept = effects.filter(effect => effect !== undefined);
    return kept.length ? nbtList(kept) : undefined;
  }
  // An entity without effects has no list, so that an empty one matches nothing.
  if (!effects.length || effects.includes(undefined)) return never;
  // Each compound looks for an effect by itself, so naming one twice asks for no second one.
  const seen = new Set<unknown>();
  return nbtList((effects as NbtCompound[]).filter(({ value }) => {
    const id = value.size === 1 && value.get("id")?.value;
    if (!id) return true;
    return !seen.has(id) && seen.add(id);
  }));
}

/** The key and the value of an item's `tag` that hold effects. Other items can have the same keys for the map's own data. */
function upgradeTagEntry(key: string, value: NbtTag, id: string | undefined, written: boolean): [string, NbtTag] | undefined {
  if (key === "CustomPotionEffects" && (!id || potions.has(id))) return ["custom_potion_effects", upgradeEffects(value, written) ?? nbtList([])];
  const stew = id ? id === "minecraft:suspicious_stew" : value.type === "list" && value.value.some(effect => effect.type === "compound" && effect.value.has("EffectId"));
  if (key === "Effects" && stew) return ["effects", upgradeEffects(value, written, stewKeys) ?? nbtList([])];
}

/** An item's `tag` of Java before 1.20.2. Without `id` any item can have it. */
export function upgrade1_20_2ItemTag(tag: NbtCompound, id: string | undefined, written = true): NbtCompound {
  let changed = false;
  const value = new Map([...tag.value].map(([key, child]): [string, NbtTag] => {
    const entry = upgradeTagEntry(key, child, id, written) ?? [key, stacks.has(key) ? upgradeStack(child, written) : nested.has(key) ? upgradeData(child, written) : child];
    if (entry[1] !== child) changed = true;
    return entry;
  }));
  return changed ? compound(value) : tag;
}

function upgradeStack<T extends NbtTag>(stack: T, written: boolean): NbtTag {
  if (stack.type === "list") return upgradeList(stack, child => upgradeStack(child, written));
  const tag = stack.type === "compound" ? stack.value.get("tag") : undefined, id = stack.type === "compound" ? stack.value.get("id") : undefined;
  if (stack.type !== "compound" || tag?.type !== "compound") return stack;
  const upgraded = upgrade1_20_2ItemTag(tag, id?.type === "string" ? namespaced(id.value) : undefined, written);
  return upgraded === tag ? stack : compound(new Map([...stack.value, ["tag", upgraded]]));
}

function upgradeList(list: Extract<NbtTag, { type: "list" }>, map: (tag: NbtTag) => NbtTag): NbtTag {
  const value = list.value.map(map);
  return value.some((child, index) => child !== list.value[index]) ? { ...list, value } : list;
}

function upgradeData(tag: NbtTag, written: boolean): NbtTag {
  if (tag.type === "list") return upgradeList(tag, child => upgradeData(child, written));
  if (tag.type !== "compound") return tag;
  const value = new Map<string, NbtTag>();
  let changed = false;
  const set = (key: string, child: NbtTag | undefined) => { changed = true; if (child) value.set(key, child); };
  for (const [key, child] of tag.value) {
    const list = effectLists.get(key), beacon = beaconKeys.get(key);
    if (list) set(list, upgradeEffects(child, written));
    else if (newKeys.has(key)) set(key, written ? undefined : never);
    else if (key === "EffectId" && nameOf(integer(child))) {
      const { EffectDuration } = Object.fromEntries(tag.value);
      set("stew_effects", upgradeEffects(nbtList([nbt.compound({ EffectId: child, ...(EffectDuration && { EffectDuration }) })]), written, stewKeys));
    } else if (key === "EffectDuration" && tag.value.has("EffectId")) changed = true;
    else if (beacon && typeof child.value === "number") {
      const name = nameOf(integer(child));
      if (name && beaconEffects.has(name) && (written || child.type === "int")) set(beacon, nbt.string(name));
      else if (written) set(beacon, undefined);
      else value.set(key, child);
    } else if (key === "data" && tag.value.has("weight") || nested.has(key)) {
      const inner = upgradeData(child, written);
      if (inner !== child) changed = true;
      value.set(key, inner);
    } else {
      const stack = stacks.has(key) ? upgradeStack(child, written) : child;
      if (stack !== child) changed = true;
      value.set(key, stack);
    }
  }
  if (!written) for (const [key, name] of effectLists) if (tag.value.has(key) && tag.value.has(name)) value.set(name, never);
  return changed ? compound(value) : tag;
}

/** The NBT of an entity or a block entity that Java before 1.20.2 saved or a command of it writes. */
export const upgrade1_20_2Data = (data: NbtCompound): NbtCompound => upgradeData(data, true) as NbtCompound;
/** The same for the compound of a condition. */
export const upgrade1_20_2Pattern = (pattern: NbtCompound): NbtCompound => upgradeData(pattern, false) as NbtCompound;

const keyOf = (node: NbtPathNode | undefined): string | undefined => node?.kind === "key" ? node.key : undefined;
/** The parts of an effect that read the same in both forms. */
const sameValues = new Set(["Amplifier", "Duration", "Ambient", "ShowParticles", "ShowIcon"]);

/** A path into an entity or a block. `exists`: only whether it has something is asked. */
function upgradePath(path: NbtPathNode[], source: string, exists: boolean): NbtPathNode[] | string {
  const at = path[0]?.kind === "filter" ? 1 : 0, root = keyOf(path[at]);
  if (source === "block" && root && beaconKeys.has(root)) return `1.20.1 以前のビーコンの ${root}（効果なしは -1）を読む NBT パスを変換できない`;
  const [first] = path;
  const data = first?.kind === "filter" && first.compound ? upgradeData(first.filter, false) : undefined;
  const start = first?.kind === "filter" && data && data !== first.filter ? { ...first, filter: data } : first;
  const list = source === "entity" && root ? effectLists.get(root) : undefined;
  if (!list) {
    if (source === "entity" && (root === "EffectId" || root === "EffectDuration")) return `1.20.1 以前のムーシュルームの ${root} を参照する NBT パスを変換できない`;
    // `Inventory[{…}].tag.CustomPotionEffects`: the key is one of Java's own, which the next step reports.
    const result = path.map((node, index): NbtPathNode => {
      if (node === first && start) return start;
      if (node.kind === "filter") {
        const filter = upgradeStack(node.filter, false);
        return filter === node.filter ? node : { ...node, filter };
      }
      return keyOf(node) === "CustomPotionEffects" && keyOf(path[index - 1]) === "tag" ? { kind: "key", key: "custom_potion_effects" } : node;
    });
    return result.some((node, index) => node !== path[index]) ? result : path;
  }
  const last = path.at(-1);
  if (!exists && !(last?.kind === "key" && sameValues.has(last.key))) return `1.20.1 以前の ${root} は効果を数値の Id で持つため、値として読み書きする NBT パスを変換できない`;
  return path.map((node, index): NbtPathNode => {
    if (index < at) return start!;
    if (index === at) return { kind: "key", key: list };
    if (node.kind === "key") return { kind: "key", key: effectKeys.get(node.key) ?? node.key };
    if (node.kind !== "filter") return node;
    return { ...node, filter: upgradeEffect(node.filter, false) ?? nbt.compound({ id: never }) };
  });
}

const targets = new Set(["entity", "block"]);

function upgradeValue(nodes: ParsedNode[], index: number, owner: string): ArgumentValue | string | undefined {
  const { value, parser } = nodes[index]!;
  switch (value?.kind) {
    case "block": {
      const data = value.nbt && upgradeData(value.nbt, parser === "minecraft:block_state");
      return data === value.nbt ? undefined : { ...value, nbt: data as NbtCompound };
    }
    case "item": case "itemPredicate": {
      const tag = value.legacyTag && upgrade1_20_2ItemTag(value.legacyTag, value.tag ? undefined : value.id, value.kind === "item");
      return tag === value.legacyTag ? undefined : { ...value, legacyTag: tag! };
    }
    case "selector": return mapSelectorNbt(value, upgrade1_20_2Pattern);
    case "nbtPath": {
      const source = nodes[index - 2]?.name ?? "";
      if (!targets.has(source)) return;
      // A literal that replaces the whole list is rewritten with the path.
      const whole = owner === "data" && value.path.length === 1 && nodes[index]!.name === "targetPath" && nodes[index + 1]?.name === "set" && nodes[index + 2]?.name === "value";
      const path = upgradePath(value.path, source, whole || owner === "if" || owner === "unless" || owner === "data" && nodes[0]?.name === "remove");
      return typeof path === "string" ? path : path === value.path ? undefined : { ...value, path };
    }
    case "nbt": {
      if (owner !== "summon" && !(owner === "data" && targets.has(nodes[1]?.name ?? ""))) return;
      const path = owner === "data" && nodes[0]?.name === "modify" && nodes[3]?.value?.kind === "nbtPath" ? nodes[3].value.path : [];
      const root = keyOf(path[0]), list = root && nodes[1]?.name === "entity" ? effectLists.has(root) : false;
      const data = !path.length || path.length === 1 && path[0]!.kind === "filter" ? upgradeData(value.value, true)
        : list && path.length === 1 ? upgradeEffects(value.value, true) ?? nbtList([])
        : root && stacks.has(root) && keyOf(path.at(-1)) !== "tag" ? upgradeStack(value.value, true) : value.value;
      return data === value.value ? undefined : { ...value, value: data };
    }
  }
}

/** The effects in the NBT that commands write and compare. Values of command storage are the map's own data and stay. */
export const normalize1_20_2Effects = (ir: CommandIR): CommandNormalization => normalizeArguments(ir, upgradeValue);
