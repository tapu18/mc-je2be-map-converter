import { EquipmentSlot, GameMode, ItemStack, system, world, type Entity } from "@minecraft/server";
import { LookDuration, spawnSimulatedPlayer, type SimulatedPlayer } from "@minecraft/server-gametest";
import { deserializeStorage, nbt, parseSnbt, serializeStorage, type NbtCompound } from "@je2be/core";
import { selectEntities, type RuntimeEntity } from "../../packages/core/src/runtime/context.ts";
import { removeNbtPath } from "../../packages/core/src/runtime/nbt-mutation.ts";
import { getNbtPath, matchesNbt } from "../../packages/core/src/runtime/nbt-path.ts";

const custom = "probe:interaction";
const key = "probe:virtual_nbt";
const dimension = () => world.getDimension("overworld");
const javaType = "minecraft:interaction";
const javaPlayer = parseSnbt("[I;201,-202,203,-204]");
const target = { x: 8.5, y: 80, z: 10.5 };
const path = (...keys: string[]) => keys.map(key => ({ kind: "key" as const, key }));
type Click = "interaction" | "attack";

let trace: { event: string; tick: number }[] = [];
let advancement: { sameTick: boolean; seesPlayer: boolean; sameTarget: boolean } | undefined;
let playerId: string | undefined;

function read(entity: Entity): NbtCompound {
  const saved = entity.getDynamicProperty(key);
  if (typeof saved !== "string") throw new Error("virtual NBT missing");
  return deserializeStorage(saved);
}

function save(entity: Entity, value: NbtCompound) {
  entity.setDynamicProperty(key, serializeStorage(value));
}

function record(event: string, entity: Entity, player: Entity | undefined, write?: Click) {
  if (!entity.hasTag("probe") || !player || playerId !== player.id) return;
  const tick = system.currentTick;
  trace.push({ event, tick });
  if (write) commitClick(entity, write, tick);
}

function commitClick(entity: Entity, write: Click, tick: number) {
  const data = read(entity);
  const uuid = data.value.get("UUID");
  if (!uuid) throw new Error("missing Java entity UUID");
  const time = nbt.long(BigInt(world.getAbsoluteTime()));
  data.value.set(write, nbt.compound({ player: javaPlayer, timestamp: time }));
  save(entity, data);
  if (write === "interaction") {
    // Stand-in for the #413 adapter. Read through the virtual store at delivery time.
    const latest = read(entity);
    advancement = {
      sameTick: system.currentTick === tick,
      seesPlayer: matchesNbt(latest, nbt.compound({ interaction: nbt.compound({ player: javaPlayer, timestamp: time }) })),
      sameTarget: matchesNbt(latest, nbt.compound({ UUID: uuid })),
    };
  }
}

world.beforeEvents.playerInteractWithEntity.subscribe(e => record("interact-before", e.target, e.player));
world.afterEvents.playerInteractWithEntity.subscribe(e => record("interact-after", e.target, e.player, "interaction"));
world.afterEvents.entityHitEntity.subscribe(e => record("hit-after", e.hitEntity, e.damagingEntity, "attack"));
world.beforeEvents.entityHurt.subscribe(e => {
  const player = e.damageSource.damagingEntity;
  record("hurt-before", e.hurtEntity, player);
  if (e.hurtEntity.typeId === custom && e.hurtEntity.hasTag("probe") && player?.id === playerId) e.cancel = true;
});
world.afterEvents.dataDrivenEntityTrigger.subscribe(e => {
  if (e.eventId === "probe:clicked" || e.eventId === "probe:clicked_feedback") {
    trace.push({ event: e.eventId, tick: system.currentTick });
  }
});
world.afterEvents.entityHurt.subscribe(e => record("hurt-after", e.hurtEntity, e.damageSource.damagingEntity));

function raySamples(entity: Entity) {
  const { x: baseX, y: baseY, z: baseZ } = entity.location;
  const hits = (x: number, y: number) => dimension().getEntitiesFromRay(
    { x: baseX + x, y: baseY + y, z: baseZ - 2 }, { x: 0, y: 0, z: 1 }, { maxDistance: 3 },
  ).some(hit => hit.entity.id === entity.id);
  return { center: hits(0, 0.3), wide: hits(0.9, 0.3), tall: hits(0, 1.2), outside: hits(1.4, 1.7) };
}

function runtimeSelection(entity: Entity) {
  const { x, y, z } = entity.location;
  const mapped: RuntimeEntity = {
    id: entity.id, type: javaType, tags: entity.getTags(), position: [x, y, z],
    rotation: [0, 0], dimension: "minecraft:overworld", eyeHeight: 0,
  };
  return selectEntities({ entities: () => [mapped], readBlock: () => undefined }, {
    anchor: "feet", position: [x, y, z], rotation: [0, 0], dimension: "minecraft:overworld",
  }, { kind: "selector", selector: { variable: "e", arguments: [{ key: "type", negated: false, value: { kind: "resource", id: javaType, tag: false } }] } })?.[0]?.id === entity.id;
}

function nativeChain(type: string) {
  try {
    return dimension().runCommand(`execute as @e[type=${type},tag=probe] at @s run testfor @s[type=${type},tag=probe]`).successCount;
  } catch {
    return 0;
  }
}

function inspect(entity: Entity, field: Click) {
  const data = read(entity);
  const timestamp = getNbtPath(data, path(field, "timestamp"))[0];
  return {
    nbtMatch: matchesNbt(data, nbt.compound({ [field]: nbt.compound({ player: javaPlayer }) })),
    timeType: timestamp?.type ?? null,
    worldTicks: timestamp?.type === "long" && timestamp.value <= BigInt(world.getAbsoluteTime()),
  };
}

async function click(bot: SimulatedPlayer, entity: Entity, field: Click, direct = false) {
  trace = [];
  advancement = undefined;
  const actionTick = system.currentTick;
  const aimed = bot.getEntitiesFromViewDirection({ maxDistance: 4 }).some(hit => hit.entity.id === entity.id);
  const accepted = field === "interaction"
    ? (direct ? bot.interactWithEntity(entity) : bot.interact())
    : (direct ? bot.attackEntity(entity) : bot.attack());
  await system.waitTicks(3);
  const observed = inspect(entity, field);
  let removed = null;
  if (field === "interaction") removed = remove(entity, field);
  return {
    aimed, accepted, trace: trace.map(({ event, tick }) => [event, tick - actionTick]),
    observed, advancement: advancement ?? null, removed,
  };
}

function remove(entity: Entity, field: Click) {
  const data = read(entity);
  const count = removeNbtPath(data, path(field));
  save(entity, data);
  return { count, absent: getNbtPath(read(entity), path(field)).length === 0 };
}

function snapshot(entity: Entity) {
  const data = read(entity);
  return {
    rays: raySamples(entity), runtime: runtimeSelection(entity),
    native: nativeChain(entity.typeId), nativeJava: nativeChain(javaType),
    javaId: matchesNbt(data, nbt.compound({
      UUID: parseSnbt(entity.typeId === custom ? "[I;101,-102,103,-104]" : "[I;105,-106,107,-108]"),
      id: nbt.string(javaType), width: nbt.float(2.5), height: nbt.float(1.5),
      response: nbt.byte(entity.typeId === custom ? 1 : 0),
    })),
    attack: inspect(entity, "attack"),
    interactionAbsent: getNbtPath(data, path("interaction")).length === 0,
  };
}

const types = [custom, "minecraft:armor_stand"] as const;

async function compare() {
  const overworld = dimension();
  overworld.runCommand("fill 5 79 6 19 79 13 stone");
  const bot = spawnSimulatedPlayer({ ...target, z: target.z - 2, dimension: overworld }, "ClickProbe", GameMode.Survival);
  playerId = bot.id;
  const results = [];
  try {
    for (const [index, type] of types.entries()) {
      const location = { ...target, x: target.x + index * 7 };
      const entity = overworld.spawnEntity<string>(type, location);
      entity.addTag("probe");
      save(entity, nbt.compound({
        UUID: parseSnbt(type === custom ? "[I;101,-102,103,-104]" : "[I;105,-106,107,-108]"),
        id: nbt.string(javaType), width: nbt.float(2.5), height: nbt.float(1.5), response: nbt.byte(0),
      }));
      const initial = raySamples(entity);
      if (type === custom) entity.triggerEvent("probe:wide");
      await system.waitTicks(2);
      bot.teleport({ ...location, z: location.z - 2 });
      bot.lookAtLocation({ ...location, y: location.y + 0.8 }, LookDuration.Continuous);
      await system.waitTicks(12);
      const right = await click(bot, entity, "interaction");
      const left = await click(bot, entity, "attack");
      await system.waitTicks(12);

      if (type === custom) {
        entity.triggerEvent("probe:feedback");
        const data = read(entity);
        data.value.set("response", nbt.byte(1));
        save(entity, data);
      } else {
        bot.getComponent("minecraft:equippable")?.setEquipment(EquipmentSlot.Mainhand, new ItemStack("minecraft:iron_helmet"));
      }
      await system.waitTicks(2);
      const secondRight = await click(bot, entity, "interaction", true);
      const directLeft = await click(bot, entity, "attack", true);
      const health = entity.getComponent("minecraft:health")?.currentValue ?? null;
      const standHead = entity.getComponent("minecraft:equippable")?.getEquipment(EquipmentSlot.Head)?.typeId ?? null;

      // Separately verify the downstream path with an injected, attributed right click.
      advancement = undefined;
      commitClick(entity, "interaction", system.currentTick);
      const injected = { observed: inspect(entity, "interaction"), advancement: advancement ?? null, removed: remove(entity, "interaction") };
      results.push({ type, initial, right, left, secondRight, directLeft, health, standHead, injected, snapshot: snapshot(entity) });
    }
    return results;
  } finally {
    bot.disconnect();
    playerId = undefined;
  }
}

function reload() {
  return types.map(type => {
    const entity = dimension().getEntities({ type, tags: ["probe"] })[0];
    if (!entity) throw new Error(`missing ${type} after restart`);
    return { type, ...snapshot(entity), removedAttack: remove(entity, "attack") };
  });
}

system.afterEvents.scriptEventReceive.subscribe(async ({ id, message: op }) => {
  if (id !== "probe:interaction") return;
  try {
    const result = op === "compare" ? await compare() : reload();
    console.log("CLICK_PROBE " + JSON.stringify({ op, result }));
  } catch (error) {
    console.log("CLICK_PROBE " + JSON.stringify({ op, error: String(error) }));
  }
});
