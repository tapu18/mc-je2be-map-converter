import { EnchantmentTypes, ItemStack, type Container, type Dimension, type Entity, type EquipmentSlot, type Player } from "@minecraft/server";
import { bannerData, nbt, equalNbt, matchesNbt, matchesStoredComponent, scatterStacks, type ItemOperation, type ItemPredicate, type ItemTarget, type LootStacks, type Position, type StackSpec, type ExecutionResult, type RuntimeState } from "@je2be/core/host";
import { bannerStack } from "./banners.ts";
import { writeItemStack } from "./dropped-item.ts";
import { fillFrame, frameItem, isFrame } from "./frames.ts";
import { currentEntity } from "./replaced-entities.ts";
import { heldCustomData } from "./item-lists.ts";
import { commandSlots, setItemLore, storeItemComponents, storedItemComponents } from "./item-nbt.ts";

interface Slot {
  read(): ItemStack | undefined;
  write(stack: ItemStack | undefined): boolean;
}
const success = (result: number): ExecutionResult => ({success: true, result});
const fail = (error: string): ExecutionResult => ({success: false, error});
const unsupported = (reason: string): never => { throw Error("unsupported item command: " + reason); };
const equipment: Record<string, EquipmentSlot> = {
  "weapon.mainhand": "Mainhand" as EquipmentSlot, "weapon.offhand": "Offhand" as EquipmentSlot, "armor.feet": "Feet" as EquipmentSlot,
  "armor.legs": "Legs" as EquipmentSlot, "armor.chest": "Chest" as EquipmentSlot, "armor.head": "Head" as EquipmentSlot,
};
type LootOperation = Extract<ItemOperation, {stacks: LootStacks}>;
/** Java's slot numbers that an entity can have. */
const lootSlots = new Map<number, string>([...Array.from({length: 54}, (_, index): [number, string] => [index, `container.${index}`]),
  [98, "weapon.mainhand"], [99, "weapon.offhand"], [100, "armor.feet"], [101, "armor.legs"], [102, "armor.chest"], [103, "armor.head"]]);
/** Bedrock blocks whose Java block entity can hold a `LootTable`. */
const lootContainer = /^minecraft:(?:chest|trapped_chest|barrel|hopper|dispenser|dropper|crafter|(?:[a-z]+_)*shulker_box|(?:[a-z]+_)*copper_chest)$/;
const customData = "minecraft:custom_data";
const count = "minecraft:count";
const air = "minecraft:air";

function entity(id: string): Entity {
  const value = currentEntity(id);
  return value?.isValid ? value : unsupported("target entity is unavailable");
}

function containerSlot(container: Container | undefined, index: number): Slot | undefined {
  if (!container || index >= container.size) return;
  return {
    read: () => container.getItem(index),
    write: stack => { container.setItem(index, stack); return true; },
  };
}

function entitySlot(entity: Entity, slot: string, scores?: RuntimeState["scores"]): Slot | undefined {
  const inventory = entity.getComponent("minecraft:inventory")?.container;
  const player = entity.typeId === "minecraft:player" ? entity as Player : undefined;
  const [kind, index] = slot.split(".");
  // A dropped item and a frame have one slot, which Java numbers 0.
  const frame = isFrame(entity);
  if (frame || entity.typeId === "minecraft:item") {
    if (slot !== "contents" && slot !== "container.0") return;
    if (frame) return {read: () => frameItem(entity), write: stack => { fillFrame(entity, stack); return true; }};
    return {
      read: () => entity.getComponent("minecraft:item")?.itemStack,
      write: stack => {
        if (!scores) return unsupported("the scores of the dropped item are unavailable");
        writeItemStack(entity, stack, scores);
        return true;
      },
    };
  }
  if (slot === "contents") return;
  if (player) {
    if (slot === "weapon.mainhand") return containerSlot(inventory, player.selectedSlotIndex);
    if (kind === "hotbar") return containerSlot(inventory, Number(index));
    if (kind === "inventory") return containerSlot(inventory, 9 + Number(index));
  }
  const commands = commandSlots(entity);
  if (commands) {
    // Java gives these types no container, hotbar or inventory slots, not even a villager.
    if (!equipment[slot]) return;
    return {read: () => unsupported("cannot read equipment of " + entity.typeId), write: stack => commands.write(slot, stack)};
  }
  if (kind === "container") {
    if (!inventory) return unsupported("entity container is unavailable on " + entity.typeId);
    return containerSlot(inventory, Number(index));
  }
  const gear = entity.getComponent("minecraft:equippable");
  const name = equipment[slot];
  if (!gear || !name) return unsupported("cannot address " + slot + " on " + entity.typeId);
  return {read: () => gear.getEquipment(name), write: stack => gear.setEquipment(name, stack)};
}

/** The slots `clear` looks at. */
export function clearSlots(player: Entity): Slot[] {
  const inventory = player.getComponent("minecraft:inventory")?.container;
  if (!inventory) return unsupported("player inventory is unavailable");
  const slots = Array.from({length: inventory.size}, (_, index) => containerSlot(inventory, index)!);
  for (const name of ["armor.feet", "armor.legs", "armor.chest", "armor.head", "weapon.offhand"]) {
    const slot = entitySlot(player, name);
    if (slot) slots.push(slot);
  }
  return slots;
}

/** A new stack for a spec, or `base` with the spec's components applied over its own. */
export function buildStack(spec: StackSpec, mapped: (id: string) => string, base?: ItemStack): ItemStack {
  const stack = base && !spec.book ? base : bannerData(spec.id) !== undefined ? bannerStack(spec.id) : new ItemStack(mapped(spec.book ? "minecraft:writable_book" : spec.id));
  if (spec.enchantments?.length) {
    const component = stack.getComponent("minecraft:enchantable");
    if (!component) return unsupported("item is not enchantable in Bedrock");
    for (const [id, level] of spec.enchantments) {
      const type = EnchantmentTypes.get(id);
      if (!type) return unsupported("Bedrock has no enchantment " + id);
      const enchantment = {type, level};
      if (!component.canAddEnchantment(enchantment)) return unsupported("Bedrock rejected enchantment " + id);
      component.addEnchantment(enchantment);
    }
  }
  if (spec.book) {
    const book = stack.getComponent("minecraft:book");
    if (!book) return unsupported("book component is unavailable");
    book.setContents(spec.book.pages);
    book.signBook(spec.book.title, spec.book.author);
    if (!stack.getComponent("minecraft:book")?.isSigned) return unsupported("Bedrock rejected signing a book");
  }
  if (spec.name !== undefined) stack.nameTag = spec.name;
  if (spec.lore !== undefined) setItemLore(stack, spec.lore);
  const durability = stack.getComponent("minecraft:durability");
  if (spec.damage !== undefined) {
    if (!durability || spec.damage >= durability.maxDurability) return unsupported("damage does not fit the Bedrock durability component");
    durability.damage = spec.damage;
  }
  if (durability) {
    const max = durability.maxDurability;
    for (const {left, add} of spec.durabilityEdits ?? []) {
      const previous = add ? Math.fround(1 - Math.fround(durability.damage / max)) : 0;
      const remaining = Math.max(0, Math.min(1, Math.fround(Math.fround(left) + previous)));
      durability.damage = Math.floor(Math.fround(Math.fround(1 - remaining) * max));
    }
    if (spec.unbreakable) durability.unbreakable = true;
  }
  if (spec.canBreak) stack.setCanDestroy(spec.canBreak);
  if (spec.canPlaceOn) stack.setCanPlaceOn(spec.canPlaceOn);
  if (spec.customData || spec.compared) {
    const stored = storedItemComponents(stack);
    for (const [name, value] of spec.compared?.value ?? []) stored.value.set(name, value);
    if (spec.customData) stored.value.set(customData, spec.customData);
    storeItemComponents(stack, stored);
  }
  return stack;
}

export function itemCommands(ids: ReadonlyMap<string, string>, dimension: (id: string) => Dimension, scores?: RuntimeState["scores"]) {
  const mapped = (id: string) => ids.get(id) ?? unsupported("no unambiguous Bedrock item mapping for " + id);

  function slots(target: ItemTarget): Slot[][] {
    if ("entities" in target) return target.entities.map(id => {
      const e = entity(id);
      return target.slots.flatMap(name => {
        const slot = entitySlot(e, name, scores);
        return slot ? [slot] : [];
      });
    });
    const [x, y, z] = target.position;
    const block = dimension(target.dimension).getBlock({x, y, z});
    const inventory = block?.getComponent("minecraft:inventory")?.container;
    if (!inventory) return unsupported("block container is unavailable");
    // Java addresses either half of a double chest independently.
    if (inventory.size > 27) {
      return unsupported("double chest has no verified Java slot mapping");
    }
    return [target.slots.flatMap(name => {
      const slot = containerSlot(inventory, Number(name.split(".")[1]));
      return slot ? [slot] : [];
    })];
  }

  const stackFor = (spec: StackSpec) => buildStack(spec, mapped);

  function matcher(predicate: ItemPredicate): (stack: ItemStack) => boolean {
    const id = predicate.id === "*" || predicate.id === air ? undefined : mapped(predicate.id);
    const alternatives = predicate.alternatives.map(group => group.map(test =>
      test.key === customData && test.value ? {...test, value: heldCustomData(test.value)} : test));
    return stack => {
      if (predicate.id === air || id && id !== stack.typeId) return false;
      if (!alternatives.length) return true;
      return alternatives.some(group => group.every(test => {
        const value = test.value;
        let match: boolean;
        if (test.key === customData) {
          const data = storedItemComponents(stack).value.get(customData);
          match = data !== undefined && (!value || (test.op === "~" ? matchesNbt(data, value, test.looseLists) : equalNbt(data, value)));
        } else if (test.key !== count) {
          match = matchesStoredComponent(test, storedItemComponents(stack).value.get(test.key), stack.typeId);
        } else if (value?.type === "int") match = value.value === stack.amount;
        else if (value?.type === "compound") {
          const min = value.value.get("min"), max = value.value.get("max");
          match = (min?.type !== "int" || stack.amount >= min.value) && (max?.type !== "int" || stack.amount <= max.value);
        } else match = false;
        return match !== test.negated;
      }));
    };
  }

  /** Java splits a stack only when it exceeds the maximum size; an empty stack stays in the list. */
  const split = (specs: LootStacks) => specs.flatMap((spec): (ItemStack | undefined)[] => {
    if (!spec) return [undefined];
    const stack = stackFor(spec), parts: ItemStack[] = [];
    for (let left = spec.amount; left > 0; left -= stack.maxAmount) {
      const part = stack.clone();
      part.amount = Math.min(left, stack.maxAmount);
      parts.push(part);
    }
    return parts;
  });

  /** Java visits the slots once in order: the first empty slot takes the rest, and equal stacks before it are filled up. */
  function insert(container: Container, stack: ItemStack): boolean {
    let left = stack.amount, used = false;
    for (let index = 0; index < container.size && left > 0; index++) {
      const current = container.getItem(index);
      if (current && !current.isStackableWith(stack)) continue;
      // Java counts the stack as used once it meets an equal one, even a full one.
      used = true;
      if (current && current.amount >= current.maxAmount) continue;
      const moved = current ? Math.min(left, current.maxAmount - current.amount) : left;
      const next = current ?? stack.clone();
      next.amount = (current?.amount ?? 0) + moved;
      container.setItem(index, next);
      left -= moved;
    }
    return used;
  }

  function blockContainer(target: {dimension: string; position: Position}): Container | undefined {
    const [x, y, z] = target.position;
    const container = dimension(target.dimension).getBlock({x, y, z})?.getComponent("minecraft:inventory")?.container;
    // Java addresses either half of a double chest independently.
    return container && container.size > 27 ? unsupported("double chest has no verified Java slot mapping") : container;
  }

  /** Measured results and side effects on Java 26.3: docs/findings/05-コマンドの意味の違い/894-loot.md. */
  function loot(operation: LootOperation): ExecutionResult {
    const stacks = split(operation.stacks);
    let used = 0;
    switch (operation.kind) {
      case "lootGive": {
        const players = operation.players.map(id => {
          const player = entity(id) as Player;
          return {inventory: player.getComponent("minecraft:inventory")?.container ?? unsupported("player inventory is unavailable"),
            creative: player.getGameMode() === "Creative"};
        });
        // What does not fit is lost. Only a stack that fits whole counts, except that a creative player takes any.
        for (const stack of stacks) for (const {inventory, creative} of players) if (stack && (!inventory.addItem(stack.clone()) || creative)) used++;
        return success(used);
      }
      case "lootSpawn": {
        const [x, y, z] = operation.position;
        for (const stack of stacks) if (stack) dimension(operation.dimension).spawnItem(stack, {x, y, z});
        return success(stacks.length);
      }
      case "lootInsert": {
        const container = blockContainer(operation);
        if (!container) return fail("target position is not a container");
        for (const stack of stacks) if (stack && insert(container, stack)) used++;
        return success(used);
      }
      case "lootFill": {
        const [x, y, z] = operation.position;
        const container = blockContainer(operation);
        if (!container) return fail("target position is not a container");
        // Java succeeds without a change on other block entities, such as furnaces.
        if (!lootContainer.test(dimension(operation.dimension).getBlock({x, y, z})!.typeId)) return success(1);
        container.clearAll();
        for (const {from, amount, slot} of scatterStacks(stacks.map(stack => stack?.amount ?? 0), container.size, Math.random)) {
          const part = stacks[from]!.clone();
          part.amount = amount;
          container.setItem(slot, part);
        }
        return success(1);
      }
      case "lootReplace": {
        const {to, slot: first, count = stacks.length} = operation;
        if ("entities" in to) {
          for (const id of to.entities) for (let i = 0; i < count; i++) {
            const name = lootSlots.get(first + i);
            if (name && entitySlot(entity(id), name, scores)?.write(stacks[i]?.clone())) used++;
          }
          return success(used);
        }
        const container = blockContainer(to);
        if (!container) return fail("target position is not a container");
        if (first >= container.size) return fail(`the target does not have slot ${first}`);
        for (let i = 0; i < count; i++) {
          // Java fills the slots up to the last one before it fails.
          if (first + i >= container.size) return fail("loot replace ran past the last slot");
          container.setItem(first + i, stacks[i]);
        }
        return success(count);
      }
    }
  }

  return function execute(operation: ItemOperation): ExecutionResult {
    switch (operation.kind) {
      case "lootGive": case "lootSpawn": case "lootInsert": case "lootFill": case "lootReplace": return loot(operation);
      case "give": {
        const stack = stackFor(operation.stack);
        const amount = operation.stack.amount;
        if (amount > stack.maxAmount * 100) return fail("give exceeds 100 stacks");
        for (const id of operation.players) {
          const player = entity(id);
          const inventory = player.getComponent("minecraft:inventory")?.container;
          if (!inventory) return unsupported("player inventory is unavailable");
          for (let remaining = amount; remaining > 0; remaining -= stack.maxAmount) {
            const delivery = stack.clone();
            delivery.amount = Math.min(remaining, stack.maxAmount);
            const overflow = inventory.addItem(delivery);
            if (overflow) player.dimension.spawnItem(overflow, player.location);
          }
        }
        return success(operation.players.length);
      }
      case "clear": {
        const matches = matcher(operation.predicate);
        let removed = 0;
        for (const id of operation.players) {
          let remaining = operation.max;
          for (const slot of clearSlots(entity(id))) {
            if (operation.max > 0 && remaining === 0) break;
            const stack = slot.read();
            if (!stack || !matches(stack)) continue;
            const count = operation.max > 0 ? Math.min(remaining, stack.amount) : stack.amount;
            if (operation.max !== 0) {
              const after = stack.amount > count ? stack : undefined;
              if (after) after.amount -= count;
              if (!slot.write(after)) return fail("Bedrock rejected clearing the slot");
            }
            removed += count;
            remaining -= count;
          }
        }
        return removed ? success(removed) : fail("no matching items");
      }
      case "replace": {
        let stack: ItemStack | undefined;
        if ("id" in operation.source) {
          if (operation.source.id !== air) {
            stack = stackFor(operation.source);
            if (operation.source.amount > stack.maxAmount) return unsupported("count exceeds Bedrock maximum stack size");
            stack.amount = operation.source.amount;
          }
        } else {
          const from = slots(operation.source).flat();
          if (from.length !== 1) return fail("item source must have one accessible slot");
          stack = from[0]!.read();
        }
        let changed = 0;
        // Java pairs the slots with the source stacks in order, so one stack fills only the first slot of `container.*`.
        for (const [slot] of slots(operation.to)) if (slot?.write(stack?.clone())) changed++;
        return changed ? success(changed) : fail("no destination slots were replaced");
      }
      case "count": {
        const matches = matcher(operation.predicate);
        let count = 0;
        for (const slot of slots(operation.from).flat()) {
          const stack = slot.read();
          if (stack && matches(stack)) count += stack.amount;
        }
        return success(count);
      }
    }
  };
}
