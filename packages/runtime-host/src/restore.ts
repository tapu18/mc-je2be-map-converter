import { applyEntityInitialState, initialSpawnOptions } from "./entity-initial-state.ts";
import { spawnInteraction } from "./interaction.ts";
import { spawnMarker } from "./marker.ts";
import { deserializeStorage } from "../../core/src/command/ir-codec.ts";
import { nbt } from "../../core/src/nbt/nbt.ts";
import { world, system, ItemStack, type EquipmentSlot } from "@minecraft/server";
import type { PlacedEntity } from "./types.ts";
import { applyArmorStandInvisibility, javaUuidProperty, setEntityName } from "./entity-nbt.ts";

const PROGRESS = "je2be:entity_progress";
const AREA = "je2be_entity_init";
const BATCH_SIZE = 32;
const ARMOR_STAND_SLOTS = {
  Head: "slot.armor.head", Chest: "slot.armor.chest", Legs: "slot.armor.legs", Feet: "slot.armor.feet",
  Mainhand: "slot.weapon.mainhand", Offhand: "slot.weapon.offhand"
};

export async function restoreEntities(ENTITIES: PlacedEntity[]): Promise<number> {
  let index = world.getDynamicProperty(PROGRESS) as number;
  if (index >= ENTITIES.length) return 0;
  const areas = world.tickingAreaManager;
  let failures = 0;
  const report = (entry: PlacedEntity, field: string, error: unknown) => {
    failures++;
    console.warn("[je2be] entity " + JSON.stringify({
      type: entry.type, uuid: entry.uuid, dimension: entry.dimension, pos: entry.pos, field, error: String(error)
    }));
  };
  while (index < ENTITIES.length) {
    const first = ENTITIES[index]!;
    const dimension = world.getDimension(first.dimension);
    const chunkX = Math.floor(first.pos.x / 16);
    const chunkZ = Math.floor(first.pos.z / 16);
    let end = index + 1;
    while (end < ENTITIES.length) {
      const next = ENTITIES[end]!;
      if (next.dimension !== first.dimension || Math.floor(next.pos.x / 16) !== chunkX || Math.floor(next.pos.z / 16) !== chunkZ) break;
      end++;
    }
    let area = false;
    try {
      // プレイヤーが近くにいないディメンションとチャンクも一時的に読み込む。
      const corner = { x: chunkX * 16, y: 0, z: chunkZ * 16 };
      await areas.createTickingArea(AREA, { dimension, from: corner, to: corner });
      area = true;
      while (index < end) {
        const entry = ENTITIES[index]!;
        const attempt = (field: string, run: () => void) => {
          try { run(); } catch (error) { report(entry, field, error); if (["je2be:marker", "je2be:interaction"].includes(entry.type)) throw error; }
        };
        attempt("spawn", () => {
          if (["je2be:marker", "je2be:interaction"].includes(entry.type)) {
            let entity = entry.uuid ? dimension.getEntities({type: entry.type}).find(entity => entity.getDynamicProperty(javaUuidProperty) === entry.uuid) : undefined;
            if (entity && entity.getDynamicProperty(entry.type + "_ready") !== true) { entity.remove(); entity = undefined; }
            if (!entity) {
              const encoded = entry.type === "je2be:interaction" ? entry.interactionNbt : entry.markerNbt;
              const initial = encoded ? deserializeStorage(encoded) : nbt.compound({});
              initial.value.set("Tags", nbt.list("string", entry.tags.map(nbt.string)));
              initial.value.set("Rotation", nbt.list("float", [nbt.float(entry.rot.y), nbt.float(entry.rot.x)]));
              entity = (entry.type === "je2be:interaction" ? spawnInteraction : spawnMarker)(entry.dimension, entry.pos, initial, entry.uuid);
            }
            if (entry.initialState) applyEntityInitialState(entity, entry.initialState, attempt);
            else if (entry.name !== undefined) setEntityName(entity, entry.name, entry.nameNbt);
            for (const [objective, score] of entry.scores) world.scoreboard.getObjective(objective)!.setScore(entity, score);
            return;
          }
          const entity = dimension.spawnEntity(entry.type, entry.pos, { initialRotation: entry.rot.y, ...initialSpawnOptions(entry.initialState ?? {persistent: entry.persistent}) });
          if (entry.uuid) attempt("UUID", () => entity.setDynamicProperty(javaUuidProperty, entry.uuid));
          attempt("Rotation", () => entity.setRotation(entry.rot));
          if (entry.initialState) applyEntityInitialState(entity, entry.initialState, attempt);
          if (entry.invisible) attempt("Invisible", () => applyArmorStandInvisibility(entity, true));
          if (entry.professionEvent) attempt("VillagerData.profession", () => entity.triggerEvent(entry.professionEvent!));
          const display = entry.name;
          if (display !== undefined) attempt("CustomName", () => setEntityName(entity, display, entry.nameNbt));
          for (const tag of entry.tags) attempt("Tags", () => {
            if (!entity.addTag(tag) && !entity.hasTag(tag)) throw Error("tag was rejected: " + tag);
          });
          for (const item of entry.equipment) attempt("equipment." + item.slot, () => {
            if (entry.type === "minecraft:armor_stand") {
              const slot = ARMOR_STAND_SLOTS[item.slot as keyof typeof ARMOR_STAND_SLOTS];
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
          for (const [objective, score] of entry.scores) attempt("score." + objective, () => {
            world.scoreboard.getObjective(objective)!.setScore(entity, score);
          });
        });
        index++;
        world.setDynamicProperty(PROGRESS, index);
        if (index % BATCH_SIZE === 0) await system.waitTicks(1);
      }
    } catch (error) {
      // 残りのエンティティは次のワールド読み込みで再試行する。
      report(ENTITIES[index] ?? first, "chunk", error);
      throw error;
    } finally {
      if (area) areas.removeTickingArea(AREA);
    }
  }
  return failures;
}
