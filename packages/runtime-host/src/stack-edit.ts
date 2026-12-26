import type { ItemStack } from "@minecraft/server";
import {
  child, componentStackSpec, copyNbt, equalNbt, javaEnchantmentId, nbt, nbtOrigin, setNbtOrigin, unwrapListElement,
  type ItemBlocks, type NbtCompound, type NbtTag,
} from "@je2be/core/host";
import { buildStack } from "./item-command.ts";
import { itemLore, setItemLore, stackCodec, storedItemComponents, storeItemComponents } from "./item-nbt.ts";

// Edits of a stack through its Java NBT, for containers (#889), dropped items (#1353) and item frames (#1417).

const numeric = (tag: NbtTag | undefined): number | undefined =>
  tag && (typeof tag.value === "number" || typeof tag.value === "bigint") ? Math.trunc(Number(tag.value)) : undefined;
const nameKey = "minecraft:custom_name", loreKey = "minecraft:lore", itemNameKey = "minecraft:item_name";

const unbreakableKey = "minecraft:unbreakable";

/** The Java components of what `keepEffects` keeps. */
function stackEffects(stack: ItemStack, id: string): Map<string, NbtTag> {
  const effects = new Map<string, NbtTag>(), enchantments = stack.getComponent("minecraft:enchantable")?.getEnchantments() ?? [];
  if (enchantments.length) effects.set(id === "minecraft:enchanted_book" ? "minecraft:stored_enchantments" : "minecraft:enchantments",
    nbt.compound(Object.fromEntries(enchantments.map(({type, level}) => [javaEnchantmentId(type.id), nbt.int(level)]))));
  if (stack.getComponent("minecraft:durability")?.unbreakable) effects.set(unbreakableKey, nbt.compound({}));
  return effects;
}

/** Java reads a stack of air as no item. */
const isAir = (tag: NbtCompound) => ["minecraft:air", "air"].includes(child(tag, "id")?.value as string);

const sameText = (a: ItemStack, b: ItemStack) => a.nameTag === b.nameTag && JSON.stringify(itemLore(a)) === JSON.stringify(itemLore(b));

/** Enchantments and `unbreakable` that the new type can have. */
function keepEffects(from: ItemStack, to: ItemStack): void {
  const enchantable = to.getComponent("minecraft:enchantable");
  for (const enchantment of from.getComponent("minecraft:enchantable")?.getEnchantments() ?? []) {
    if (enchantable && !enchantable.hasEnchantment(enchantment.type) && enchantable.canAddEnchantment(enchantment)) enchantable.addEnchantment(enchantment);
  }
  const durability = to.getComponent("minecraft:durability");
  if (durability && from.getComponent("minecraft:durability")?.unbreakable) durability.unbreakable = true;
}

export function stackEditor(itemIds: ReadonlyMap<string, string>, kind: "block" | "entity") {
  const {knownId, bedrockId, stackNbt} = stackCodec(itemIds);
  const unsupported = (reason: string): never => { throw Error(`unsupported ${kind} NBT: ${reason}`); };
  // An item without a Java row keeps its Bedrock ID, so that the other slots stay readable and it can still be moved.
  const entry = (stack: ItemStack, slot?: number) => stackNbt(stack, slot, knownId(stack) ?? stack.typeId);

  /** The stack for one entry of an edited list, or undefined for an entry Java drops. */
  function stackFor(tag: NbtCompound, json: boolean, blocks?: ItemBlocks): ItemStack | undefined {
    const id = child(tag, "id");
    if (id?.type !== "string") return;
    const components = child(tag, "components");
    const written = components?.type === "compound" ? components : nbt.compound({});
    const origin = nbtOrigin(tag) as ItemStack | undefined;
    const before = origin && entry(origin, 0);
    const beforeId = before && child(before, "id")!.value;
    const javaId = id.value.includes(":") ? id.value : "minecraft:" + id.value;
    const spec = (value: NbtCompound) => {
      const result = componentStackSpec(javaId, value, json, id => blocks?.[id]);
      return typeof result === "string" ? unsupported(result) : result;
    };
    let stack: ItemStack;
    const previous = before && child(before, "components");
    if (!origin || beforeId !== javaId || previous && !components) {
      const kept = nbt.compound({}), fresh = nbt.compound({});
      const held = origin && beforeId !== javaId ? storedItemComponents(origin).value : undefined;
      for (const [name, value] of written.value) {
        const known = held?.get(name);
        (known && equalNbt(known, value) ? kept : fresh).value.set(name, value);
      }
      stack = buildStack(spec(fresh), bedrockId);
      // Java keeps the components when only the ID changes; the projection does not list names and lore.
      if (origin && beforeId !== javaId) {
        if (stack.nameTag === undefined && origin.nameTag !== undefined) stack.nameTag = origin.nameTag;
        if (!itemLore(stack).length) setItemLore(stack, itemLore(origin));
        keepEffects(origin, stack);
      }
      if (kept.value.size) {
        const stored = storedItemComponents(stack);
        for (const [name, value] of kept.value) stored.value.set(name, value);
        storeItemComponents(stack, stored);
      }
    } else {
      stack = origin.clone();
      const old = previous?.type === "compound" ? previous.value : new Map<string, NbtTag>();
      const changed = nbt.compound({});
      for (const [name, value] of written.value) {
        const known = old.get(name);
        if (!known || !equalNbt(known, value)) changed.value.set(name, value);
      }
      const removed = [...old.keys()].filter(name => !written.value.has(name));
      if (removed.includes("minecraft:damage")) changed.value.set("minecraft:damage", nbt.int(0));
      if (changed.value.size) {
        const edits = spec(changed), itemName = old.get("minecraft:item_name");
        // Java shows item_name only without a custom_name. The stack's name is a custom one unless item_name gave it.
        const custom = stack.nameTag !== undefined && stack.nameTag !== (itemName && spec(nbt.compound({"minecraft:item_name": itemName})).name);
        if (custom && !child(changed, "minecraft:custom_name") && !child(changed, "custom_name")) delete edits.name;
        stack = buildStack(edits, bedrockId, stack);
      }
      const stored = storedItemComponents(stack);
      if (removed.filter(name => stored.value.delete(name)).length) storeItemComponents(stack, stored);
    }
    // Java's codec reads a missing or out-of-range count as one.
    const count = numeric(child(tag, "count")) ?? 1;
    const amount = count < 1 || count > 99 ? 1 : count;
    if (amount > stack.maxAmount) return unsupported(`count ${amount} exceeds the Bedrock maximum stack size of ${javaId}`);
    if (stack.amount !== amount) stack.amount = amount;
    return stack;
  }

  /** The NBT of a stack with its name, lore, enchantments and `unbreakable`, which `entry` leaves out. */
  function fullStack(stack: ItemStack, json: boolean) {
    const id = child(entry(stack), "id")!.value as string;
    const read = (components: Record<string, NbtTag>) => {
      const result = componentStackSpec(id, nbt.compound(components), json, () => undefined);
      return typeof result === "string" ? unsupported(result) : result;
    };
    const text = (value: string) => nbt.string(json ? JSON.stringify(value) : value);
    const tag = entry(stack), old = child(tag, "components"), components = nbt.compound(old?.type === "compound" ? Object.fromEntries(old.value) : {});
    // Java shows item_name only without a custom_name, and Bedrock has one place for both.
    const itemName = components.value.get(itemNameKey), shown = itemName && read({[itemNameKey]: itemName}).name;
    const name = stack.nameTag === undefined || stack.nameTag === shown ? undefined : text(stack.nameTag);
    // A translated line has no text here. It stays as it is while its stand-in does.
    const lines = itemLore(stack), stands = lines.map((line, index) => text(typeof line === "string" ? line : `\0${index}`));
    const lore = lines.length ? nbt.list("string", stands) : undefined;
    if (name) components.value.set(nameKey, name);
    if (lore) components.value.set(loreKey, lore);
    const effects = stackEffects(stack, id);
    for (const [key, value] of effects) components.value.set(key, value);
    if (components.value.size) tag.value.set("components", components);
    return {tag, name, lore, lines, stands, effects, read};
  }

  /** `fullStack` for a command that reads it. A translated line has no text to give, so the lore is left out. */
  function wholeStack(stack: ItemStack, json: boolean): NbtCompound {
    const {tag, lines} = fullStack(stack, json), components = child(tag, "components");
    if (components?.type === "compound" && lines.some(line => typeof line !== "string")) {
      components.value.delete(loreKey);
      if (!components.value.size) tag.value.delete("components");
    }
    return tag;
  }

  /**
   * Edit one stack under the key `Item`. Unlike `entry`, the root is a `fullStack`, so that commands can change or remove the
   * name and the lore. The root of an empty frame has no item, and the result has no `stack` when the edit leaves none.
   */
  function editItem(stack: ItemStack | undefined, change: (root: NbtCompound) => number | string, {json, blocks, fresh}: {json: boolean; blocks?: ItemBlocks | undefined; /** The command wrote all the components. */ fresh: boolean}): {changed: number; stack?: ItemStack | undefined} | {error: string} {
    if (!stack) {
      const root = nbt.compound({}), changed = change(root);
      if (typeof changed === "string") return {error: changed};
      const after = child(root, "Item");
      return {changed, stack: after?.type === "compound" && !isAir(after) ? stackFor(after, json, blocks) : undefined};
    }
    const {tag, name, lore, lines, stands, effects, read} = fullStack(stack, json);
    const root = nbt.compound({Item: copyNbt(tag)}), changed = change(root);
    if (typeof changed === "string") return {error: changed};
    if (!changed) return {changed};

    const after = child(root, "Item");
    if (after?.type !== "compound") return {changed};
    if (isAir(after)) return {changed};
    if (fresh) return {changed, stack: stackFor(nbt.compound(Object.fromEntries(after.value)), json, blocks)};
    const origin = nbtOrigin(after) as ItemStack | undefined;
    // A stack read from elsewhere has no name and lore in its NBT.
    if (origin && origin !== stack && equalNbt(after, entry(stack)) && sameText(origin, stack)) return {changed: 0};
    if (origin !== stack) return {changed, stack: stackFor(after, json, blocks)};

    const written = child(after, "components"), kept = nbt.compound(written?.type === "compound" ? Object.fromEntries(written.value) : {});
    const nextName = kept.value.get(nameKey), nextLore = kept.value.get(loreKey);
    kept.value.delete(nameKey);
    kept.value.delete(loreKey);
    let base = stack;
    for (const [key, before] of effects) {
      const next = kept.value.get(key);
      // The new stack is made from this one, which already has them.
      if (next && equalNbt(next, before)) kept.value.delete(key);
      else if (key !== unbreakableKey) {
        base = stack.clone();
        base.getComponent("minecraft:enchantable")?.removeAllEnchantments();
      }
    }
    const plain = nbt.compound({...Object.fromEntries(after.value), components: kept});
    setNbtOrigin(plain, base);
    const next = stackFor(plain, json, blocks);
    if (!next) return {changed};
    if (nextName ? !name || !equalNbt(nextName, name) : name) {
      const itemName = kept.value.get(itemNameKey);
      // The type allows leaving the name out, but not undefined.
      (next as {nameTag: string | undefined}).nameTag = nextName ? read({[nameKey]: nextName}).name : itemName && read({[itemNameKey]: itemName}).name;
    }
    if (nextLore ? !lore || !equalNbt(nextLore, lore) : lore) {
      if (nextLore && nextLore.type !== "list") return unsupported("expected a list of lore lines");
      setItemLore(next, (nextLore?.value ?? []).map(element => {
        const line = unwrapListElement(element);
        const same = stands.findIndex(stand => equalNbt(stand, line));
        return same < 0 ? read({[loreKey]: nbt.list(line.type, [line])}).lore![0]! : lines[same]!;
      }));
    }
    return {changed, stack: next};
  }

  return {entry, stackFor, editItem, wholeStack};
}
