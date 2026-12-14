import { EntityDamageCause, system, world, type Entity } from "@minecraft/server";

const type = "probe:mannequin";
const dim = () => world.getDimension("overworld");
const byTag = (tag: string) => dim().getEntities({type, tags: [tag]})[0]!;
const objective = "mannequin_probe";

function succeeds(command: string) {
  try { return dim().runCommand(command).successCount > 0; }
  catch { return false; }
}

function shot(entity: Entity) {
  return {
    position: entity.location,
    rotation: entity.getRotation(),
    tags: entity.getTags(),
    score: world.scoreboard.getObjective(objective)?.getScore(entity),
    pose: entity.getProperty("probe:pose"),
    scale: Number(entity.getComponent("minecraft:scale")?.value.toFixed(2)),
    mainHand: succeeds("testfor @e[type=probe:mannequin,tag=placed,hasitem={item=netherite_boots,location=slot.weapon.mainhand}]"),
    scriptEquippable: entity.getComponent("minecraft:equippable") !== undefined,
  };
}

function snapshot() {
  return {
    placed: shot(byTag("placed")),
    customCount: dim().getEntities({type}).length,
    standCount: dim().getEntities({type: "minecraft:armor_stand"}).length,
    selectsJavaType: succeeds("testfor @e[type=minecraft:mannequin]"),
    selectsPositionAndScore: succeeds(
      "execute as @e[type=probe:mannequin,scores={mannequin_probe=17}] at @s if block ~ ~-1 ~ gold_block run testfor @s[tag=placed]",
    ),
  };
}

async function setup() {
  const area = dim();
  area.runCommand("setblock 4 89 4 gold_block");
  const placed = area.spawnEntity<string>(type, {x: 4.5, y: 90, z: 4.5});
  placed.addTag("placed");
  placed.setRotation({x: 0, y: 37});
  world.scoreboard.addObjective(objective).setScore(placed, 17);
  const target = "@e[type=probe:mannequin,tag=placed]";
  const equip = succeeds(`replaceitem entity ${target} slot.weapon.mainhand 0 netherite_boots`);
  const equipped = shot(placed).mainHand;
  const clear = succeeds(`replaceitem entity ${target} slot.weapon.mainhand 0 air`);
  const cleared = !shot(placed).mainHand;
  succeeds(`replaceitem entity ${target} slot.weapon.mainhand 0 netherite_boots`);
  placed.triggerEvent("probe:scale_1_2");
  placed.setProperty("probe:pose", "crouching");
  await system.waitTicks(2);
  const crouching = placed.getProperty("probe:pose");
  placed.setProperty("probe:pose", "standing");
  await system.waitTicks(2);
  const standing = placed.getProperty("probe:pose");
  placed.setProperty("probe:pose", "crouching");

  const summoned = succeeds("summon probe:mannequin 7.5 96 4.5");
  const stand = area.spawnEntity("minecraft:armor_stand", {x: 10.5, y: 96, z: 4.5});
  const floating = area.getEntities({type}).find(entity => entity.id !== placed.id)!;
  const damage = floating.applyDamage(2, {cause: EntityDamageCause.entityAttack});
  const healthAfterDamage = floating.getComponent("minecraft:health")?.currentValue;
  const before = floating.location;
  await system.waitTicks(15);
  const stayed = floating.location.y === before.y;
  // Explicit /kill has to work even when ordinary damage is filtered.
  floating.addTag("summoned");
  const killed = succeeds("kill @e[type=probe:mannequin,tag=summoned]");
  await system.waitTicks(30);
  const killedCount = area.getEntities({type, tags: ["summoned"]}).length;

  return {summoned, stayed, standFalls: stand.location.y < 96, damage, healthAfterDamage, killed, killedCount,
    equip, equipped, clear, cleared, crouching, standing, ...snapshot()};
}

system.afterEvents.scriptEventReceive.subscribe(async ({id, message}) => {
  if (id !== "probe:mannequin") return;
  try {
    const result = message === "setup" ? await setup() : snapshot();
    console.warn("MANNEQUIN_PROBE " + JSON.stringify({op: message, result}));
  } catch (error) {
    console.warn("MANNEQUIN_PROBE " + JSON.stringify({op: message, error: String(error)}));
  }
});
