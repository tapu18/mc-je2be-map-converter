import { system, world, type Entity } from "@minecraft/server";

// Whatever creates a wandering trader on Bedrock, and with whatever spawn event, two leashed llamas join it on its next
// tick. Java adds them only to a trader that arrives by itself, not to a summoned or saved one (#1305).

const alone = "je2be:without_llamas";
/** Marked traders whose llamas have not come yet. */
const awaited = new Set<Entity>();

/** Marks a trader that Java has without llamas. Saved with it, since one in an unloaded chunk gets its llamas only later. */
export function withoutLlamas(entity: Entity): void {
  if (entity.typeId !== "minecraft:wandering_trader") return;
  entity.setDynamicProperty(alone, true);
  awaited.add(entity);
}

/** A llama of the Java world or of `summon` is not on a lead when it spawns. */
function removeCompanion(llama: Entity): boolean {
  if (llama.getComponent("minecraft:leashable")?.leashHolder?.getDynamicProperty(alone) !== true) return false;
  llama.remove();
  return true;
}

export function trackTraderLlamas(): void {
  // Registered before the runtime tick: the spawn event comes after it, and its commands would see the llamas.
  system.runInterval(() => {
    for (const trader of awaited) {
      if (!trader.isValid) { awaited.delete(trader); continue; }
      const near = trader.dimension.getEntities({type: "minecraft:trader_llama", location: trader.location, maxDistance: 16});
      if (near.filter(removeCompanion).length) awaited.delete(trader);
    }
  }, 1);
  // The llamas of a trader that was unloaded or saved before they came.
  world.afterEvents.entitySpawn.subscribe(({entity}) => {
    if (entity.isValid && entity.typeId === "minecraft:trader_llama") removeCompanion(entity);
  });
}
