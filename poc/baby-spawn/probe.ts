// #1029: how often Bedrock spawns babies, and which events turn them into adults.
import { system, world, type Entity } from "@minecraft/server";

declare const TYPES: string[];
declare const COUNT: number;
const EVENT_COUNT = 40;

const dim = () => world.getDimension("overworld");
const at = { x: 8.5, y: 100, z: 8.5 };
const attempt = <T>(f: () => T): T | string => { try { return f(); } catch (error) { return `error: ${error}`; } };
const baby = (entity: Entity) => !!(entity.getComponent("minecraft:is_baby") ?? entity.getComponent("minecraft:ageable"));
const own = (type: string) => dim().getEntities({ type: `minecraft:${type}` });
const clear = () => { for (const entity of dim().getEntities()) if (entity.typeId !== "minecraft:player") entity.remove(); };

/** Events that end childhood; `as_adult` belongs to the zombies. */
const growEvents = ["minecraft:ageable_grow_up", "ageable_grow_up", "grow_up", "minecraft:as_adult"];

/** What a type's own spawn event chooses besides the age. */
const traits = (entity: Entity) => ["variant", "mark_variant", "skin_id", "color", "health", "movement"].map(name => {
  const component = attempt(() => entity.getComponent(`minecraft:${name}`)) as { value?: unknown; currentValue?: unknown } | undefined;
  return component && typeof component === "object" ? `${name}=${component.value ?? component.currentValue}` : "";
}).filter(Boolean).join(",") + attempt(() => ["minecraft:climate_variant"].map(id => entity.getProperty(id)).join());

async function measure(type: string) {
  const row: Record<string, unknown> = { type, count: COUNT };
  for (const [how, spawn] of [
    ["script", () => { dim().spawnEntity(`minecraft:${type}` as "minecraft:pig", at); }],
    ["command", () => { dim().runCommand(`summon ${type} 8.5 100 8.5 0 0`); }],
  ] as const) {
    clear();
    const error = attempt(() => { for (let i = 0; i < COUNT; i++) spawn(); });
    if (error !== undefined) { row[how] = error; continue; }
    // Read before the tick ends, when a summon or a predicate would.
    const all = own(type), babies = all.filter(baby);
    row[how] = { babies: babies.length, total: all.length, others: dim().getEntities().length - all.length };
    await system.waitTicks(1);
    // A litter that comes a tick after its parent.
    const later = own(type).length - all.filter(entity => entity.isValid).length;
    if (later > 0) (row[how] as Record<string, unknown>).later = later;
    if (how !== "script" || !babies.length) continue;
    for (const event of growEvents) {
      if (typeof attempt(() => { for (const entity of babies) entity.triggerEvent(event); }) === "string") continue;
      await system.waitTicks(1);
      row.grow = { event, left: babies.filter(entity => entity.isValid && baby(entity)).length };
      break;
    }
  }
  // What an event given at the spawn does, by script and by command.
  const events: Record<string, unknown> = {};
  for (const event of (row.script as { babies?: number }).babies ? ["minecraft:entity_spawned", "minecraft:entity_born", type === "dolphin" ? "ageable_grow_up" : type === "rabbit" ? "grow_up" : "minecraft:ageable_grow_up"] : []) {
    const tries: unknown[] = [];
    for (const spawn of [
      () => { dim().spawnEntity(`minecraft:${type}` as "minecraft:pig", at, { spawnEvent: event }); },
      () => { dim().runCommand(`summon ${type} 8.5 100 8.5 0 0 ${event}`); },
    ]) {
      clear();
      const error = attempt(() => { for (let i = 0; i < EVENT_COUNT; i++) spawn(); });
      if (error !== undefined) { tries.push(error); continue; }
      const now = own(type).filter(baby).length;
      await system.waitTicks(1);
      tries.push({ now, next: own(type).filter(baby).length, later: own(type).length, traits: [...new Set(own(type).map(traits))].slice(0, 8) });
    }
    if (tries.some(result => typeof result !== "string")) events[event] = tries;
  }
  if (Object.keys(events).length) row.events = events;
  clear();
  console.log(`BABY_ROW ${JSON.stringify(row)}`);
}

system.afterEvents.scriptEventReceive.subscribe(({ id }) => {
  if (id !== "probe:baby") return;
  (async () => { for (const type of TYPES) { await measure(type); await system.waitTicks(1); } })()
    .then(() => console.log("BABY_DONE"), error => console.log(`BABY_ERROR ${error} ${error?.stack}`));
});
