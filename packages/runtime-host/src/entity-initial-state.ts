import { ItemStack, type Entity, type EquipmentSlot, type SpawnEntityOptions } from "@minecraft/server";
import { mannequinPoseProperty, mannequinType, type EntityInitialState, type EquipmentItem } from "@je2be/core/host";
import { writeGolemNoAi } from "./copper-golem.ts";
import { writeMobAge } from "./mob-age.ts";
import { applyArmorStandGravity, applyArmorStandInvisibility, setEntityName } from "./entity-nbt.ts";

export function initialSpawnOptions(state: EntityInitialState): SpawnEntityOptions {
  return state.persistent === undefined ? {} : {initialPersistence: state.persistent};
}

const ARMOR_STAND_SLOTS = {
  Head: "slot.armor.head", Chest: "slot.armor.chest", Legs: "slot.armor.legs", Feet: "slot.armor.feet",
  Mainhand: "slot.weapon.mainhand", Offhand: "slot.weapon.offhand",
};

/** Equip Bedrock item IDs. Armor stands have no equippable component, so they use replaceitem. */
export function applyEquipment(entity: Entity, items: readonly EquipmentItem[], attempt: (field: string, run: () => void) => void = (_field, run) => run()): void {
  for (const item of items) attempt("equipment." + item.slot, () => {
    if (entity.typeId === mannequinType) {
      applyMannequinMainhand(entity, item);
      return;
    }
    if (entity.typeId === "minecraft:armor_stand") {
      const slot = ARMOR_STAND_SLOTS[item.slot as keyof typeof ARMOR_STAND_SLOTS];
      if (!slot) throw Error("armor stand has no " + item.slot + " slot");
      const result = entity.runCommand("replaceitem entity @s " + slot + " 0 " + item.type + " " + item.count + " " + (item.damage ?? 0));
      if (!result.successCount) throw Error("equipment was rejected");
      return;
    }
    const stack = new ItemStack(item.type, item.count);
    const durability = stack.getComponent("minecraft:durability");
    if (item.damage !== undefined) {
      if (!durability) throw Error("item has no durability");
      durability.damage = item.damage;
    }
    if (!entity.getComponent("minecraft:equippable")?.setEquipment(item.slot as EquipmentSlot, stack)) throw Error("equipment was rejected");
  });
}

/** The custom entity has command equipment slots but no Script API equippable component. */
export function applyMannequinMainhand(entity: Entity, item: EquipmentItem | null): void {
  if (item && item.slot !== "Mainhand") throw Error("mannequin supports only mainhand");
  const stack = item ? `${item.type} ${item.count}` : "air";
  if (!entity.runCommand(`replaceitem entity @s slot.weapon.mainhand 0 ${stack}`).successCount) throw Error("mannequin mainhand was rejected");
}

/** Apply each independent field and let placement report individual failures. */
export function applyEntityInitialState(entity: Entity, state: EntityInitialState, attempt: (field: string, run: () => void) => void = (_field, run) => run()): void {
  if (state.mannequin) {
    const {pose, scale} = state.mannequin;
    attempt("pose", () => entity.setProperty(mannequinPoseProperty, pose));
    if (scale === 1.2) attempt("attributes", () => entity.triggerEvent("je2be:scale_1_2"));
  }
  if (state.name) attempt("CustomName", () => setEntityName(entity, state.name!.display, state.name!.stored));
  if (state.age !== undefined) attempt("Age", () => writeMobAge(entity, state.age!, true));
  if (state.invisible !== undefined) attempt("Invisible", () => applyArmorStandInvisibility(entity, state.invisible!));
  if (state.noGravity !== undefined) attempt("NoGravity", () => applyArmorStandGravity(entity, state.noGravity!));
  if (state.noAi !== undefined) attempt("NoAI", () => writeGolemNoAi(entity, state.noAi!));
  if (state.health !== undefined) attempt("Health", () => {
    const health = entity.getComponent("minecraft:health");
    if (!health || !health.setCurrentValue(Math.max(health.effectiveMin, Math.min(health.effectiveMax, state.health!)))) throw Error("Health: Bedrock health component rejected the initial value");
  });
}
