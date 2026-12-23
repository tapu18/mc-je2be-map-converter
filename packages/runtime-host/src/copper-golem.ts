import { system, world, type Entity } from "@minecraft/server";
import { golemWeathers, type GolemWeather } from "@je2be/core/host";

// `weather_state` of copper golems (#1179, docs/findings/04-Script-API/1136-copper-golem.md). `NoAI` is in no-ai.ts.

export const isCopperGolem = (entity: Entity): boolean => entity.typeId === "minecraft:copper_golem";

const oxidationProperty = "minecraft:oxidation_level";
const bedrockLevel: Record<GolemWeather, string> = {unaffected: "unoxidized", exposed: "exposed", weathered: "weathered", oxidized: "oxidized"};

/** Bedrock returns the previous value of a property until the tick after the write; Java reads its own write at once. */
const pendingWeather = new Map<string, {tick: number; state: GolemWeather}>();
const pendingTicks = 2;

export function golemWeather(entity: Entity): GolemWeather {
  const pending = pendingWeather.get(entity.id);
  if (pending && system.currentTick - pending.tick < pendingTicks) return pending.state;
  const level = entity.getProperty(oxidationProperty);
  return golemWeathers.find(state => bedrockLevel[state] === level) ?? "unaffected";
}

export function writeGolemWeather(entity: Entity, state: GolemWeather): void {
  if (!isCopperGolem(entity)) return; // Java accepts and ignores the field on other entities.
  const before = golemWeather(entity);
  if (before === state) return;
  entity.setProperty(oxidationProperty, bedrockLevel[state]);
  // Only these events start and stop the change into a statue. Neither game turns a waxed golem into one.
  if (entity.getProperty("minecraft:is_waxed") !== true) {
    if (state === "oxidized") entity.triggerEvent("minecraft:maximum_oxidation");
    else if (before === "oxidized") entity.triggerEvent("minecraft:restart_oxidation_timer");
  }
  pendingWeather.set(entity.id, {tick: system.currentTick, state});
}

export function trackCopperGolems(): void {
  world.afterEvents.entityRemove.subscribe(({removedEntityId}) => { pendingWeather.delete(removedEntityId); });
}
