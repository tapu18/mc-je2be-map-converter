import { ItemStack, type Container, type Entity, type EquipmentSlot, type Player, type RawMessage } from "@minecraft/server";
import { itemComponentProblem, itemComponentsProperty, endsAtLegacyCount, settleLegacyCount, writtenLegacyCount, joinLore, splitLore, isProbedEquipmentPath, legacyEquipmentSlots, legacyInventory, probedEquipmentTypes, deserializeStorage, serializeStorage, child, nameTagComponent, nbt, equalNbt, mergeNbt, removeNbtPath, setNbtOrigin, setNbtPath, storageLists, getNbtPath, matchesNbt, type EquippedItem, type NbtPathNode, type NbtCompound, type NbtTag, type ItemNbtWrite, type ListOptions, type RuntimeState, type TextFormat } from "@je2be/core/host";
import { bannerId } from "./banners.ts";
import { writeItemStack } from "./dropped-item.ts";
import { fillFrame, frameItem, isFrame } from "./frames.ts";
import { settleItemLists } from "./item-lists.ts";
import { stackEditor } from "./stack-edit.ts";

/** Java components that Bedrock has no place for: in a dynamic property, or in the lore of a stackable item (#981). */
export function storedItemComponents(stack: ItemStack): NbtCompound {
  const stored = stack.isStackable ? undefined : stack.getDynamicProperty(itemComponentsProperty);
  const components = stack.isStackable ? splitLore(stack.getRawLore()).components
    : typeof stored === "string" ? deserializeStorage(stored) : nbt.compound({});
  // Items that Java last saved in an older version still have lists.
  settleItemLists(components);
  return components;
}

export function storeItemComponents(stack: ItemStack, components: NbtCompound): void {
  settleItemLists(components);
  if (stack.isStackable) stack.setLore(joinLore(itemLore(stack), components));
  else stack.setDynamicProperty(itemComponentsProperty, components.value.size ? serializeStorage(components) : undefined);
}

/** The lore without the stored components. `getLore` would show them. */
export const itemLore = (stack: ItemStack): (RawMessage | string)[] => splitLore(stack.getRawLore()).lines;

/** Replaces the lore and keeps the stored components. */
export function setItemLore(stack: ItemStack, lines: (RawMessage | string)[]): void {
  stack.setLore(stack.isStackable ? joinLore(lines, storedItemComponents(stack)) : lines);
}

const damageKey = "minecraft:damage";
/** Components an item predicate compares (#582, #667). Java gives every damageable stack a damage component, also when undamaged. */
export function predicateComponents(stack: ItemStack): NbtCompound {
  const components = storedItemComponents(stack), durability = stack.getComponent("minecraft:durability");
  if (durability) components.value.set(damageKey, nbt.int(durability.damage));
  if (stack.nameTag !== undefined) components.value.set(nameTagComponent, nbt.string(stack.nameTag));
  return components;
}
const writableVirtualComponents = new Set(["minecraft:custom_data", "minecraft:custom_model_data"]);
const modelFields = new Map([["floats", "float"], ["flags", "byte"], ["strings", "string"], ["colors", "int"]]);
const slotNames = {
  mainhand: { script: "Mainhand", command: "slot.weapon.mainhand" },
  offhand: { script: "Offhand", command: "slot.weapon.offhand" },
  head: { script: "Head", command: "slot.armor.head" },
  chest: { script: "Chest", command: "slot.armor.chest" },
  legs: { script: "Legs", command: "slot.armor.legs" },
  feet: { script: "Feet", command: "slot.armor.feet" },
} as const;
const playerArmorSlots = [
  [100, slotNames.feet.script], [101, slotNames.legs.script], [102, slotNames.chest.script],
  [103, slotNames.head.script], [-106, slotNames.offhand.script],
] as const;
const equipmentSlot = (key: string) => Object.hasOwn(slotNames, key) ? slotNames[key as keyof typeof slotNames] : undefined;
const keyPart = (key: string): NbtPathNode => ({kind: "key", key});
/** Bedrock types of the Java types whose slots commands probe. Java's villager is Bedrock's villager_v2. */
const commandEquipment = new Set([...probedEquipmentTypes, "minecraft:villager_v2"]);
const containerEntities = new Set(["minecraft:chest_minecart", "minecraft:hopper_minecart", "minecraft:chest_boat"]);
const mobInventory = new Set(["minecraft:villager", "minecraft:villager_v2", "minecraft:piglin"]);
const key = (part: NbtPathNode | undefined) => part?.kind === "key" ? part.key : undefined;
const integer = (tag: NbtTag | undefined) => tag?.type === "int" ? tag.value : undefined;
const fail = (error: string) => ({success: false as const, error});
const success = (result: number) => ({success: true as const, result});
const unsupported = (message: string): never => { throw Error("unsupported entity NBT: " + message); };

function supportedModelData(tag: NbtCompound): boolean {
  return [...tag.value].every(([name, list]) => modelFields.has(name) && list.type === "list"
    && list.value.every(entry => entry.type === modelFields.get(name)));
}

function checkComponentPath(path: readonly NbtPathNode[]): void {
  // The converter reports the same paths (unsupportedEntityPath, #1190).
  const problem = itemComponentProblem(path);
  if (problem) unsupported(problem);
}

function container(entity: Entity, field: string): Container {
  const value = field === "EnderItems" ? entity.getComponent("minecraft:ender_inventory")?.container
    : entity.getComponent("minecraft:inventory")?.container;
  return value ?? unsupported(field + " has no accessible Bedrock container on " + entity.typeId);
}

function entries(inventory: Container) {
  const values: {slot: number; stack: ItemStack}[] = [];
  for (let slot = 0; slot < inventory.size; slot++) {
    const stack = inventory.getItem(slot);
    if (stack) values.push({slot, stack});
  }
  return values;
}

function equipmentCount(entity: Entity, slot: string, item: string, quantity: string): boolean {
  if (!/^minecraft:[a-z0-9_]+$/.test(item)) return unsupported("item ID cannot be expressed in hasitem");
  return !!entity.runCommand(`testfor @s[hasitem={item=${item},location=${slot},quantity=${quantity}}]`).successCount;
}

/** 'keep air' succeeds for an empty slot and leaves a filled slot intact on the supported types. */
function emptySlot(entity: Entity, slot: string): boolean {
  return !!entity.runCommand(`replaceitem entity @s ${slot} 0 keep air`).successCount;
}

/** Whether a stack is only an ID, a count and damage, which is all that `replaceitem` can write. */
function commandWritable(stack: ItemStack): boolean {
  if (stack.isStackable) return stack.isStackableWith(new ItemStack(stack.typeId));
  const potion = stack.getComponent("minecraft:potion")?.potionEffectType.id;
  return stack.nameTag === undefined && !stack.getRawLore().length && !stack.getDynamicPropertyIds().length
    && !stack.getCanDestroy().length && !stack.getCanPlaceOn().length
    && !stack.getComponent("minecraft:durability")?.unbreakable && !stack.getComponent("minecraft:enchantable")?.getEnchantments().length
    && !stack.getComponent("minecraft:book") && !stack.getComponent("minecraft:dyeable")?.color
    && stack.getComponent("minecraft:inventory")?.container.firstItem() === undefined && (potion === undefined || potion === "None");
}

/** `item replace` and `loot replace` on the types without the equippable component (#1014). Undefined for other types. */
export function commandSlots(entity: Entity): {write(slot: string, stack: ItemStack | undefined): boolean} | undefined {
  if (!commandEquipment.has(entity.typeId)) return;
  return {write(name, stack) {
    const slot = "slot." + name;
    if (!stack) {
      entity.runCommand(`replaceitem entity @s ${slot} 0 air`);
      return emptySlot(entity, slot);
    }
    if (!commandWritable(stack)) return unsupported("replaceitem cannot write item components to " + entity.typeId);
    const damage = stack.getComponent("minecraft:durability")?.damage ?? 0;
    entity.runCommand(`replaceitem entity @s ${slot} 0 ${stack.typeId} ${stack.amount} ${damage}`);
    // The command also succeeds for an item that the slot refuses, and then keeps the old one, as Java does.
    return equipmentCount(entity, slot, stack.typeId, String(stack.amount));
  }};
}

function stackComponents(stack: ItemStack): NbtCompound {
  const components = storedItemComponents(stack);
  const damage = stack.getComponent("minecraft:durability")?.damage;
  if (damage) components.value.set(damageKey, nbt.int(damage));
  return components;
}

/** Java item IDs and item stack NBT for Bedrock stacks, shared by entity and block NBT. */
export function stackCodec(toBedrock: ReadonlyMap<string, string>) {
  // The generated table has at most one Java row per Bedrock type.
  const toJava = new Map(Array.from(toBedrock, ([java, bedrock]) => [bedrock, java]));
  const bedrockId = (id: string) => toBedrock.get(id.includes(":") ? id : "minecraft:" + id)
    ?? unsupported("no unambiguous Bedrock item mapping for " + id);
  const knownId = (stack: ItemStack) => toJava.get(stack.typeId) ?? bannerId(stack);
  const javaId = (stack: ItemStack) => knownId(stack) ?? unsupported("no unambiguous Java item mapping for " + stack.typeId);

  function stackNbt(stack: ItemStack, slot?: number, id = javaId(stack)): NbtCompound {
    const components = stackComponents(stack);
    const tag = nbt.compound({id: nbt.string(id), count: nbt.int(stack.amount),
      ...(slot !== undefined && {Slot: nbt.byte(slot)}), ...(components.value.size && {components})});
    setNbtOrigin(tag, stack);
    return tag;
  }
  return {toJava, bedrockId, knownId, javaId, stackNbt};
}

export function entityItems(toBedrock: ReadonlyMap<string, string>, scores: RuntimeState["scores"]) {
  const {editItem, wholeStack} = stackEditor(toBedrock, "entity");
  const {toJava, bedrockId, knownId, javaId, stackNbt} = stackCodec(toBedrock);

  /**
   * A path into one stack, optionally starting with a filter. A stack without an unambiguous Java ID is none of the
   * mapped IDs, so it fails only when the filter or the result needs its ID (#893).
   */
  function readStack(stack: ItemStack, path: readonly NbtPathNode[], slot?: number): NbtTag[] {
    const id = knownId(stack), [first, second] = path;
    const filter = first?.kind === "filter" ? first.filter : undefined, wanted = child(filter, "id");
    if (wanted?.type === "string" && wanted.value !== id) {
      if (id === undefined) bedrockId(wanted.value);
      return [];
    }
    const tag = stackNbt(stack, slot, id ?? "");
    // Only the conditions of predicates name this internal component (#914).
    if (stack.nameTag !== undefined && child(child(filter, "components"), nameTagComponent)) {
      const components = child(tag, "components") as NbtCompound | undefined ?? nbt.compound({});
      components.value.set(nameTagComponent, nbt.string(stack.nameTag));
      tag.value.set("components", components);
    }
    const values = getNbtPath(tag, path);
    if (values.length && id === undefined && !["count", "Slot", "components"].includes(key(filter ? second : first) ?? "")) javaId(stack);
    return values;
  }

  function makeStack(value: NbtTag | undefined, previous?: ItemStack): ItemStack | undefined {
    if (value === undefined || value.type === "compound" && value.value.size === 0) return;
    const id = child(value, "id"), count = integer(child(value, "count")) ?? 1;
    if (value.type !== "compound" || id?.type !== "string" || !Number.isInteger(count) || count < 1 || count > 255
      || value.value.has("count") && child(value, "count")?.type !== "int"
      || [...value.value.keys()].some(name => !["id", "count", "Slot", "components"].includes(name))) {
      return unsupported("expected an item stack compound with an id and a positive integer count");
    }
    const type = bedrockId(id.value);
    const stack = previous?.typeId === type ? previous.clone() : new ItemStack(type);
    if (count > stack.maxAmount) return unsupported("count exceeds Bedrock maximum stack size");
    stack.amount = count;
    const components = child(value, "components");
    if (components && components.type !== "compound") return unsupported("expected an item components compound");
    const retained = nbt.compound({});
    const kept = previous?.typeId === type ? storedItemComponents(previous).value : undefined;
    for (const [name, tag] of components?.value ?? []) {
      const before = kept?.get(name);
      if (name === damageKey) {
        const durability = stack.getComponent("minecraft:durability"), damage = integer(tag);
        if (!durability || damage === undefined || damage < 0 || damage >= durability.maxDurability) {
          return unsupported("damage does not fit the Bedrock durability component");
        }
        durability.damage = damage;
      } else if (writableVirtualComponents.has(name) && tag.type === "compound"
        && (name === "minecraft:custom_data" || supportedModelData(tag))
        // give and item store more components (#895). They can stay as they are but not change here.
        || before && equalNbt(before, tag)) retained.value.set(name, tag);
      else return unsupported("item component " + name + " cannot be represented");
    }
    if (!components?.value.has(damageKey) && previous?.typeId === type) {
      const durability = stack.getComponent("minecraft:durability");
      if (durability) durability.damage = 0;
    }
    if (retained.value.size || storedItemComponents(stack).value.size) storeItemComponents(stack, retained);
    return stack;
  }

  const equippedItem = (stack: ItemStack): EquippedItem => ({id: knownId(stack) ?? null, count: stack.amount,
    // A container range reads many stacks, and most differ by ID already.
    get components() { return predicateComponents(stack); }});

  /** One slot for `slots` predicates, by Java's slot number (#914). Java mobs keep their inventories outside these numbers. */
  function slotItem(entity: Entity, slot: number | "cursor"): {exists: boolean; item?: EquippedItem} {
    const player = entity.typeId === "minecraft:player";
    if (slot === "cursor") {
      if (!player) return {exists: false};
      const stack = entity.getComponent("minecraft:cursor_inventory")?.item;
      return {exists: true, ...(stack && {item: equippedItem(stack)})};
    }
    if (!player && !containerEntities.has(entity.typeId)) return {exists: false};
    const inventory = container(entity, "Inventory");
    if (slot >= inventory.size) return {exists: false};
    const stack = inventory.getItem(slot);
    return {exists: true, ...(stack && {item: equippedItem(stack)})};
  }

  /** One slot for equipment predicates (#582). Candidates are the Java IDs the predicate names. */
  function equipped(entity: Entity, name: string, candidates: readonly string[]): {living: boolean; item?: EquippedItem} {
    const slot = equipmentSlot(name) ?? unsupported("this equipment slot is not available");
    const equippable = entity.getComponent("minecraft:equippable");
    if (equippable) {
      const stack = equippable.getEquipment(slot.script as EquipmentSlot);
      if (!stack) return {living: true};
      return {living: true, item: equippedItem(stack)};
    }
    if (!commandEquipment.has(entity.typeId)) {
      // The pack's own types (marker…) stand for Java entities that are not living, but Bedrock still gives them health.
      const living = !entity.typeId.startsWith("je2be:") && entity.getComponent("minecraft:health");
      return living ? unsupported("equipment of " + entity.typeId + " cannot be read") : {living: false};
    }
    for (const id of candidates) {
      const item = bedrockId(id);
      if (!equipmentCount(entity, slot.command, item, "1..")) continue;
      return {living: true, item: {id, count: candidateCount(entity, slot.command, item)}};
    }
    if (emptySlot(entity, slot.command)) return {living: true};
    return {living: true, item: candidates.length ? {id: null} : {}};
  }

  /** Binary search: hasitem only answers whether the count is in a range. */
  function candidateCount(entity: Entity, slot: string, item: string): number {
    let low = 1, high = new ItemStack(item).maxAmount;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (equipmentCount(entity, slot, item, `${middle}..`)) low = middle;
      else high = middle - 1;
    }
    return low;
  }

  function readEquipment(entity: Entity, path: readonly NbtPathNode[]): NbtTag[] {
    const equippable = entity.getComponent("minecraft:equippable");
    if (equippable) {
      // Java stores the player's held hotbar stack in Inventory and exposes it as SelectedItem.
      const player = entity.typeId === "minecraft:player";
      const name = key(path[0]);
      if (name !== undefined) {
        if (player && name === "mainhand") return [];
        const slot = equipmentSlot(name);
        if (!slot) return unsupported("this equipment slot is not available");
        const stack = equippable.getEquipment(slot.script as EquipmentSlot);
        return stack ? readStack(stack, path.slice(1)) : [];
      }
      const gear = nbt.compound({});
      for (const [name, {script}] of Object.entries(slotNames)) {
        if (player && name === "mainhand") continue;
        const stack = equippable.getEquipment(script as EquipmentSlot);
        if (stack) gear.value.set(name, stackNbt(stack));
      }
      return gear.value.size ? getNbtPath(gear, path) : [];
    }

    // The converter warns about the same forms by target type (equipmentReadProblem, #1180).
    if (!commandEquipment.has(entity.typeId) || !isProbedEquipmentPath(path)) {
      return unsupported("equipment requires equippable or a slot filter with a known id followed by id/count");
    }
    const [slotPart, predicate, leaf] = path as [NbtPathNode, Extract<NbtPathNode, {kind: "filter"}>, NbtPathNode];
    const slot = equipmentSlot(key(slotPart)!)!;
    const id = child(predicate.filter, "id") as Extract<NbtTag, {type: "string"}>;
    const count = integer(child(predicate.filter, "count"));
    const item = bedrockId(id.value);
    if (toJava.get(item) !== id.value) return [];
    if (!equipmentCount(entity, slot.command, item, count === undefined ? "1.." : String(count))) return [];
    if (key(leaf) === "id") return [id];
    if (count !== undefined) return [nbt.int(count)];
    return [nbt.int(candidateCount(entity, slot.command, item))];
  }

  function read(entity: Entity, path: readonly NbtPathNode[], whole?: {textFormat: TextFormat | undefined}) {
    checkComponentPath(path);
    const source = key(path[0]);
    const field = source === legacyInventory ? "Inventory" : source;
    const parts = path.slice(1);
    if (field === "equipment") return readEquipment(entity, parts);
    const legacySlots = legacyEquipmentSlots.get(field ?? "");
    if (legacySlots) {
      if (!commandEquipment.has(entity.typeId)) return unsupported("legacy equipment has no verified Bedrock slots on this type");
      const [selection, ...rest] = parts;
      if (selection?.kind === "filter" && child(selection.filter, "id")) {
        return legacySlots.flatMap(name => readEquipment(entity, [keyPart(name), selection, ...rest]));
      }
      const empty = (name: string) => {
        if (!emptySlot(entity, equipmentSlot(name)!.command)) {
          return unsupported("a filled legacy equipment slot needs an id predicate to be read");
        }
        return nbt.compound({});
      };
      if (selection?.kind === "index") {
        const name = legacySlots.at(selection.index);
        return name ? getNbtPath(empty(name), rest) : [];
      }
      return getNbtPath(nbt.list("compound", legacySlots.map(empty)), parts);
    }
    if (field === "Item" || field === "SelectedItem") {
      if (entity.typeId === "minecraft:player" && field === "SelectedItem") {
        const stack = container(entity, "Inventory").getItem((entity as Player).selectedSlotIndex);
        return stack ? readStack(stack, parts) : [];
      }
      if (field === "Item" && isFrame(entity)) {
        const stack = frameItem(entity);
        return stack ? readStack(stack, parts) : [];
      }
      if (field !== "Item" || entity.typeId !== "minecraft:item") return unsupported(field + " has no supported Bedrock entity representation on " + entity.typeId);
      const item = entity.getComponent("minecraft:item")?.itemStack;
      if (!item) return [];
      if (!whole) return readStack(item, parts);
      javaId(item);
      return getNbtPath(wholeStack(item, whole.textFormat === "json"), parts);
    }
    const player = entity.typeId === "minecraft:player";
    if (!field || !(player || field === "Inventory" && mobInventory.has(entity.typeId))) {
      return unsupported("no Java-format " + field + " projection for " + entity.typeId);
    }
    const contents = entries(container(entity, field));
    if (player && source === legacyInventory) {
      const gear = entity.getComponent("minecraft:equippable") ?? unsupported("legacy player Inventory needs readable armor and offhand slots");
      for (const [slot, equipment] of playerArmorSlots) {
        const stack = gear.getEquipment(equipment as EquipmentSlot);
        if (stack) contents.push({slot, stack});
      }
    }
    const element = parts[0];
    if (element?.kind === "filter") {
      // A filter in braces compares the list itself.
      const path = [{...element, compound: true as const}, ...parts.slice(1)];
      return element.compound ? [] : contents.flatMap(({slot, stack}) => readStack(stack, path, player ? slot : undefined));
    }
    return getNbtPath(nbt.list("compound", contents.map(({slot, stack}) => stackNbt(stack, player ? slot : undefined))), parts);
  }

  function update(root: NbtCompound, path: readonly NbtPathNode[], value: NbtTag | undefined, merge: boolean, lists: ListOptions): number {
    if (value === undefined) return removeNbtPath(root, path);
    if (!merge) return setNbtPath(root, path, value, lists);
    const current = getNbtPath(root, path)[0];
    if (current?.type === "compound" && value.type === "compound") return Number(mergeNbt(current, value));
    return setNbtPath(root, path, value, lists);
  }

  function writeEquipment(entity: Entity, path: readonly NbtPathNode[], value: NbtTag | undefined, merge: boolean, lists: ListOptions) {
    let name = key(path[1]);
    if (path.length === 1 && merge && value?.type === "compound" && value.value.size === 1) {
      [name, value] = [...value.value][0]!;
      path = [...path, {kind: "key", key: name}];
    }
    const slot = name && equipmentSlot(name);
    if (!name || !slot) return unsupported("equipment writes need one named hand or armor slot");
    const equippable = entity.getComponent("minecraft:equippable");
    if (equippable) {
      const stack = equippable.getEquipment(slot.script as EquipmentSlot);
      const root = nbt.compound({equipment: nbt.compound(stack ? {[name]: stackNbt(stack)} : {})});
      const changed = update(root, path, value, merge, lists);
      if (!changed) return fail("nothing changed");
      const after = child(child(root, "equipment"), name);
      if (!equippable.setEquipment(slot.script as EquipmentSlot, makeStack(after, path.length > 2 ? stack : undefined))) {
        return fail("Bedrock rejected the equipment");
      }
      return success(merge ? 1 : changed);
    }
    if (!commandEquipment.has(entity.typeId) || path.length !== 2 || child(value, "components")) {
      return unsupported("replaceitem supports assigning a complete component-free slot on tested mobs");
    }
    const stack = makeStack(value);
    if (!stack) {
      if (emptySlot(entity, slot.command)) return fail("nothing changed");
      if (merge) return unsupported("merging an empty compound does not remove equipment");
      const cleared = entity.runCommand(`replaceitem entity @s ${slot.command} 0 air`);
      return cleared.successCount && emptySlot(entity, slot.command) ? success(1) : fail("Bedrock rejected clearing equipment");
    }
    if (equipmentCount(entity, slot.command, stack.typeId, String(stack.amount))) {
      return unsupported("hasitem cannot determine whether equipment with the same id/count already has components");
    }
    const mode = merge ? " keep" : "";
    const replaced = entity.runCommand(`replaceitem entity @s ${slot.command} 0${mode} ${stack.typeId} ${stack.amount}`);
    if (!replaced.successCount && merge) return unsupported("merging into an occupied slot needs an equipment read API");
    if (!replaced.successCount || !equipmentCount(entity, slot.command, stack.typeId, String(stack.amount))) {
      return fail("Bedrock rejected the equipment");
    }
    return success(1);
  }

  /** Java changes the stack in place. Bedrock needs a new entity for a dropped item (dropped-item.ts, #1353) and a structure for a frame (#1417). */
  function writeItem(entity: Entity, path: readonly NbtPathNode[], value: NbtTag | undefined, merge: boolean, {textFormat, blocks, edit}: ItemNbtWrite) {
    const frame = isFrame(entity);
    const stack = frame ? frameItem(entity) : entity.getComponent("minecraft:item")?.itemStack ?? unsupported("the dropped item has no stack");
    const fresh = !edit && !merge && value !== undefined && path.length === 2 && key(path[1]) === "components";
    const legacy = !edit && endsAtLegacyCount(path);
    if (legacy && value) value = writtenLegacyCount(value);
    const result = editItem(stack, root => {
      const changed = edit ? edit(root) : update(root, path, value, merge, storageLists(textFormat)), item = child(root, "Item");
      if (changed && legacy && item?.type === "compound" && !settleLegacyCount(item)) {
        root.value.delete("Item");
        return changed;
      }
      // A frame takes any count, and then holds one item.
      if (frame && item?.type === "compound" && integer(child(item, "count")) !== 1) item.value.delete("count");
      return changed;
    }, {json: textFormat === "json", blocks, fresh});
    if ("error" in result) return fail(result.error);
    if (!result.changed) return fail("nothing changed");
    if (frame) fillFrame(entity, result.stack, path.length === 1 && !edit && !merge ? value : undefined);
    else writeItemStack(entity, result.stack, scores);
    return success(merge ? 1 : result.changed);
  }

  function write(entity: Entity, path: readonly NbtPathNode[], value: NbtTag | undefined, merge: boolean, options: ItemNbtWrite = {}) {
    if (key(path[0]) === "Item" && (entity.typeId === "minecraft:item" || isFrame(entity))) return writeItem(entity, path, value, merge, options);
    checkComponentPath(path);
    const lists = storageLists(options.textFormat);
    const source = key(path[0]);
    const field = source === legacyInventory ? "Inventory" : source;
    if (source === legacyInventory) path = [keyPart("Inventory"), ...path.slice(1)];
    if (field === "Item") return unsupported("Item is writable on dropped items and item frames only");
    if (field === "equipment") return writeEquipment(entity, path, value, merge, lists);
    const legacySlots = legacyEquipmentSlots.get(field ?? "");
    if (legacySlots) {
      if (!commandEquipment.has(entity.typeId)) return unsupported("legacy equipment has no verified Bedrock slots on this type");
      const selection = path[1];
      let name: string | undefined;
      if (selection?.kind === "index" && path.length === 2 && value) {
        name = legacySlots.at(selection.index);
        if (!name) return fail("nothing changed");
      } else if (path.length === 1 && value?.type === "list" && value.value.length === legacySlots.length) {
        const entries = value.value;
        const changed = legacySlots.flatMap((slot, index) => {
          const tag = entries[index]!;
          if (tag.type === "compound" && tag.value.size === 0 && emptySlot(entity, equipmentSlot(slot)!.command)) return [];
          return [{slot, tag}];
        });
        if (!changed.length) return fail("nothing changed");
        if (changed.length !== 1) return unsupported("changing multiple legacy equipment slots has no atomic Bedrock operation");
        ({slot: name, tag: value} = changed[0]!);
      } else return unsupported("legacy equipment writes need a complete indexed stack or fixed-length list");
      return writeEquipment(entity, [keyPart("equipment"), keyPart(name)], value, false, lists);
    }
    if (field !== "Inventory" || !mobInventory.has(entity.typeId)) return unsupported("no writable Java inventory on " + entity.typeId);
    const inventory = container(entity, field);
    const before = entries(inventory);
    const original = before.map(({stack}) => stackNbt(stack));
    const root = nbt.compound({Inventory: nbt.list("compound", original)});
    const legacy = endsAtLegacyCount(path);
    const changed = update(root, path, legacy && value ? writtenLegacyCount(value) : value, merge, lists);
    if (!changed) return fail("nothing changed");
    const after = child(root, field);
    // Java leaves out the stacks without items.
    if (legacy && after?.type === "list") after.value = after.value.filter(entry => entry.type !== "compound" || settleLegacyCount(entry));
    if (after && (after.type !== "list" || after.value.length > inventory.size)) {
      return unsupported("Inventory must be a list fitting the Bedrock container");
    }
    const sources = new Map(original.map((entry, index) => [entry, before[index]!.stack]));
    const next = after?.value.map(entry => {
      if (entry.type !== "compound" || entry.value.has("Slot") || !entry.value.has("id")) return unsupported("mob Inventory needs item stacks without Slot");
      const old = sources.get(entry);
      // Keep unrelated native data attached to untouched entries and partial edits.
      if (old && equalNbt(stackNbt(old), entry)) return old;
      return makeStack(entry, path.length > 2 ? old : undefined);
    }) ?? [];
    const snapshot = new Map(before.map(({slot, stack}) => [slot, stack]));
    const touched: number[] = [];
    try {
      for (let slot = 0; slot < inventory.size; slot++) {
        if (snapshot.get(slot) === next[slot]) continue;
        inventory.setItem(slot, next[slot]);
        touched.push(slot);
      }
    } catch (error) {
      for (const slot of touched.reverse()) inventory.setItem(slot, snapshot.get(slot));
      throw error;
    }
    return success(merge ? 1 : changed);
  }

  return {read, write, equipped, slotItem};
}
