// What `Entity.applyDamage` does on BDS, for the parts of Java's `damage` that the runtime must match (#962).
import { EntityDamageCause, GameMode, ItemStack, system, world, type Entity, type Player } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";

const causes = Object.values(EntityDamageCause);
const overworld = () => world.getDimension("overworld");
const ticks = (count: number) => new Promise<void>(resolve => system.runTimeout(resolve, count));
const round = (value: number) => Math.round(value * 1000) / 1000;
const health = (entity: Entity) => entity.getComponent("minecraft:health")!;
/** Damage seen by the before event, to tell a hit from one that the cooldown swallowed. */
const hits: string[] = [];
let next = 0;

function spawn(type: string): Entity {
  const index = next++;
  for (;;) {
    const entity = overworld().spawnEntity(type, {x: 2.5 + index % 14 * 4, y: -60, z: 14.5 + Math.floor(index / 14) % 11 * 4});
    // A few percent of husks spawn as babies, which mount a nearby cow and then take no knockback (#1268).
    if (type !== "husk" || !entity.hasComponent("minecraft:is_baby")) return entity;
    entity.remove();
  }
}
/** What the entity lost, or the error. */
function hurt(entity: Entity, amount: number, options?: Parameters<Entity["applyDamage"]>[1]): string {
  const before = health(entity).currentValue;
  try {
    hits.length = 0;
    const result = entity.applyDamage(amount, options);
    return `${result ? "" : "false "}${round(before - health(entity).currentValue)}${hits.length ? " event " + hits.join() : ""}`;
  } catch (error) { return String(error); }
}
/** Attackers that are not mobs, resistance V, projectiles against armor, game rules, and undoing or replacing the knockback. */
async function details() {
  const out: Record<string, unknown> = {};
  overworld().runCommand("difficulty hard");
  const at = (index: number) => ({x: 3.5 + index * 4, y: -60, z: 60.5});
  const player = (index: number) => spawnSimulatedPlayer({...at(index), dimension: overworld()}, `Detail${index}`, GameMode.Survival) as unknown as Player;
  const attackerTypes = ["armor_stand", "arrow", "boat", "item", "ender_crystal"];
  const victims = attackerTypes.map((_, index) => player(index));
  const [cleared, replaced, plain, ruled, armored, owned] = [5, 6, 7, 8, 9, 10].map(player) as [Player, Player, Player, Player, Player, Player];
  const cow = overworld().spawnEntity("cow", {x: 58.5, y: -60, z: 60.5});
  await ticks(40);
  for (const [index, type] of attackerTypes.entries()) {
    const where = {...at(index), z: 57.5};
    const attacker = type === "item" ? overworld().spawnItem(new ItemStack("minecraft:stone"), where) : overworld().spawnEntity(type, where);
    out[`by ${type}`] = hurt(victims[index]!, 6, {cause: EntityDamageCause.entityAttack, damagingEntity: attacker});
    attacker.remove();
  }
  armor(armored);
  const shot = (target: Player, by?: Entity) => hurt(target, 6, {damagingProjectile: overworld().spawnEntity("minecraft:arrow", {...at(12), y: -50}), ...(by && {damagingEntity: by})});
  await ticks(2);
  out.projectileArmored = shot(armored);
  out.projectileByCow = shot(owned, cow);
  const husk = spawn("husk");
  husk.addEffect("resistance", 200, {amplifier: 4});
  out.resistance5 = hurt(husk, 6, {cause: EntityDamageCause.entityAttack});
  for (const [rule, cause] of [["fallDamage", "fall"], ["fireDamage", "fire"], ["drowningDamage", "drowning"], ["freezeDamage", "freezing"]] as const) {
    overworld().runCommand(`gamerule ${rule} false`);
    out[`${rule} false`] = hurt(ruled, 1, {cause: cause as EntityDamageCause});
    overworld().runCommand(`gamerule ${rule} true`);
    await ticks(22);
  }
  const mobs = [spawn("husk"), spawn("husk")] as const;
  for (const mob of mobs) mob.addEffect("slowness", 200, {amplifier: 20});
  await ticks(5);
  const speed = (entity: Entity) => { const {x, y, z} = entity.getVelocity(); return [x, y, z].map(value => Math.round(value * 10) / 10); };
  const hit = (entity: Entity) => { hurt(entity, 1, {cause: EntityDamageCause.entityAttack, damagingEntity: cow}); };
  const undo = (entity: Entity) => { try { entity.clearVelocity(); return "ok"; } catch (error) { return String(error); } };
  const replace = (entity: Entity) => { try { entity.applyKnockback({x: 0, z: 0.4}, 0.4); return "ok"; } catch (error) { return String(error); } };
  hit(plain);
  hit(cleared); out.clearPlayer = undo(cleared);
  hit(replaced); undo(replaced); out.replacePlayer = replace(replaced);
  hit(mobs[0]); out.clearMob = undo(mobs[0]);
  hit(mobs[1]); undo(mobs[1]); out.replaceMob = replace(mobs[1]);
  await ticks(1);
  // The cow walks, so only the strength of its push is fixed, not the direction.
  const push = plain.getVelocity();
  out.velocities = {plain: {horizontal: Math.round(Math.hypot(push.x, push.z) * 10) / 10, up: Math.round(push.y * 10) / 10}, clearedPlayer: speed(cleared), replacedPlayer: speed(replaced), clearedMob: speed(mobs[0]), replacedMob: speed(mobs[1])};
  overworld().runCommand("difficulty normal");
  emit("details", out);
  clear();
}

const emit = (name: string, value: unknown) => console.log("DAMAGE " + JSON.stringify({name, value}));
const clear = () => { for (const type of ["cow", "zombie", "husk"]) for (const entity of overworld().getEntities({type})) entity.remove(); };

function armor(entity: Entity) {
  for (const [slot, item] of [["head", "diamond_helmet"], ["chest", "diamond_chestplate"], ["legs", "diamond_leggings"], ["feet", "diamond_boots"]]) entity.runCommand(`replaceitem entity @s slot.armor.${slot} 0 ${item}`);
}

async function mobs() {
  const byCause: Record<string, unknown> = Object.fromEntries(causes.map(cause => [cause, null]));
  const all = causes.map(cause => {
    const plain = spawn("husk"), armored = spawn("husk"), resistant = spawn("husk"), absorbing = spawn("husk"), fireproof = spawn("husk"), twice = spawn("husk");
    armor(armored);
    resistant.addEffect("resistance", 200, {amplifier: 1});
    absorbing.addEffect("absorption", 200, {amplifier: 0});
    fireproof.addEffect("fire_resistance", 200);
    return {cause, plain, armored, resistant, absorbing, fireproof, twice};
  });
  await ticks(2);
  for (const {cause, plain, armored, resistant, absorbing, fireproof, twice} of all) {
    byCause[cause] = {
      plain: hurt(plain, 10, {cause}), armored: hurt(armored, 10, {cause}), resistance2: hurt(resistant, 10, {cause}),
      absorption4: hurt(absorbing, 10, {cause}), fireResistance: hurt(fireproof, 10, {cause}),
      cooldown: [2, 2, 5].map(amount => hurt(twice, amount, {cause})),
    };
  }
  clear();
  emit("mobs", byCause);
  const recovery: Record<string, string> = {};
  for (const wait of [4, 8, 9, 10, 11, 12, 20]) {
    const mob = spawn("husk");
    await ticks(2);
    hurt(mob, 2, {cause: EntityDamageCause.entityAttack});
    await ticks(wait);
    recovery[wait] = hurt(mob, 2, {cause: EntityDamageCause.entityAttack});
  }
  emit("recovery", recovery);
  const amounts: Record<string, unknown> = {};
  for (const amount of [0, 0.001, 0.4, 0.5, 1.5, 2.5, 100]) {
    const [a, b, c] = [spawn("husk"), spawn("husk"), spawn("husk")];
    await ticks(2);
    amounts[amount] = {none: hurt(a, amount), attack: hurt(b, amount, {cause: EntityDamageCause.entityAttack}), void: hurt(c, amount, {cause: EntityDamageCause.void})};
  }
  emit("amounts", amounts);
  clear();
}

async function knockback() {
  const out: Record<string, unknown> = {};
  for (const cause of causes) {
    const [victim, attacker, alone] = [spawn("husk"), spawn("cow"), spawn("husk")];
    await ticks(5);
    hurt(victim, 1, {cause, damagingEntity: attacker});
    hurt(alone, 1, {cause});
    await ticks(1);
    // Walking changes the exact speed: a push is about 0.4.
    const pushed = (entity: Entity) => { const {x, z} = entity.getVelocity(); return Math.hypot(x, z) > 0.2; };
    out[cause] = {by: pushed(victim), alone: pushed(alone)};
    if (next % 60 === 0) clear();
  }
  clear();
  emit("knockback", out);
}

async function others() {
  const out: Record<string, unknown> = {};
  for (const type of ["armor_stand", "boat", "minecart", "ender_crystal", "arrow", "xp_orb", "painting", "leash_knot", "tnt", "falling_block"]) {
    try {
      const entity = spawn(type);
      await ticks(1);
      const component = entity.getComponent("minecraft:health");
      const before = component?.currentValue;
      const result = entity.applyDamage(1);
      out[type] = {health: before, result, after: entity.isValid ? entity.getComponent("minecraft:health")?.currentValue : "gone"};
      await ticks(3);
      (out[type] as {later?: unknown}).later = entity.isValid;
      if (entity.isValid) entity.remove();
    } catch (error) { out[type] = {...(out[type] as object ?? {}), error: String(error)}; }
  }
  const item = overworld().spawnItem(new ItemStack("minecraft:stone"), {x: 10.5, y: -59, z: 10.5});
  await ticks(1);
  try { out.item = {health: item.getComponent("minecraft:health")?.currentValue, result: item.applyDamage(1), valid: item.isValid}; } catch (error) { out.item = String(error); }
  emit("others", out);
}

/** Cases run side by side, each on its own player: a player needs over 20 ticks between two hits. */
async function players() {
  const pool = Array.from({length: 14}, (_, index) => spawnSimulatedPlayer({x: 3.5 + index * 4, y: -60, z: 5.5, dimension: overworld()}, `Victim${index}`, GameMode.Survival) as unknown as Player);
  const attackers = pool.map(player => overworld().spawnEntity("cow", {x: player.location.x, y: -60, z: 9.5}));
  await ticks(40);
  const heal = async (player: Player) => { await ticks(22); health(player).resetToMaxValue(); };
  const each = async <T>(cases: readonly T[], run: (item: T, player: Player, attacker: Entity) => Promise<void>) => {
    const queue = [...cases];
    await Promise.all(pool.map(async (player, index) => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await run(item, player, attackers[index]!);
    }));
  };
  const difficulty: Record<string, unknown> = {};
  const scaled = [EntityDamageCause.none, EntityDamageCause.entityAttack, EntityDamageCause.entityExplosion, EntityDamageCause.sonicBoom, EntityDamageCause.void, EntityDamageCause.override, EntityDamageCause.magic];
  for (const level of ["peaceful", "easy", "normal", "hard"]) {
    overworld().runCommand(`difficulty ${level}`);
    await ticks(2);
    const row: Record<string, string> = Object.fromEntries(scaled.flatMap(cause => [[cause, ""], [`${cause} by`, ""]]));
    await each(scaled.flatMap(cause => [{cause, by: false}, {cause, by: true}]), async ({cause, by}, player, attacker) => {
      await heal(player);
      row[by ? `${cause} by` : cause] = hurt(player, 6, {cause, ...(by && {damagingEntity: attacker})});
    });
    difficulty[level] = row;
  }
  emit("difficulty", difficulty);
  overworld().runCommand("difficulty normal");
  const byCause: Record<string, unknown> = Object.fromEntries(causes.map(cause => [cause, null]));
  await each(causes, async (cause, player) => {
    await heal(player);
    const plain = hurt(player, 7.5, {cause});
    await heal(player);
    const twice = [2, 2, 5].map(amount => hurt(player, amount, {cause}));
    armor(player);
    await heal(player);
    const armored = hurt(player, 10, {cause});
    player.runCommand("clear @s");
    byCause[cause] = {plain, armored, twice};
  });
  emit("players", byCause);
  const modes: Record<string, unknown> = {};
  await each([GameMode.Creative, GameMode.Spectator, GameMode.Adventure], async (mode, player) => {
    await heal(player);
    player.setGameMode(mode);
    await ticks(2);
    modes[mode] = Object.fromEntries([EntityDamageCause.entityAttack, EntityDamageCause.void, EntityDamageCause.override, EntityDamageCause.selfDestruct].map(cause => [cause, hurt(player, 2, {cause})]));
  });
  const [creative, attacker, easy, hard, peaceful, thrower] = pool as [Player, Player, Player, Player, Player, Player];
  attacker.setGameMode(GameMode.Survival);
  creative.setGameMode(GameMode.Creative);
  const byPlayer: Record<string, unknown> = {};
  for (const [level, victim] of [["easy", easy], ["hard", hard], ["peaceful", peaceful]] as const) {
    overworld().runCommand(`difficulty ${level}`);
    await heal(victim);
    byPlayer[level] = hurt(victim, 6, {cause: EntityDamageCause.entityAttack, damagingEntity: attacker});
  }
  overworld().runCommand("difficulty hard");
  await heal(thrower);
  const arrow = overworld().spawnEntity("minecraft:arrow", {x: thrower.location.x, y: -50, z: 7.5});
  byPlayer.projectile = hurt(thrower, 6, {damagingProjectile: arrow, damagingEntity: attacker});
  await heal(thrower);
  byPlayer.projectileOnly = hurt(thrower, 6, {damagingProjectile: overworld().spawnEntity("minecraft:arrow", {x: thrower.location.x, y: -50, z: 7.5})});
  overworld().runCommand("difficulty normal");
  health(creative).setCurrentValue(5);
  byPlayer.creativeHealth = health(creative).currentValue;
  health(creative).setCurrentValue(0);
  await ticks(2);
  byPlayer.creativeDead = health(creative).currentValue;
  emit("byPlayer", byPlayer);
  emit("modes", Object.fromEntries(Object.entries(modes).sort()));
}

world.beforeEvents.entityHurt.subscribe(({damage}) => { hits.push(String(round(damage))); });
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
  if (id !== "je2be:damage_probe") return;
  const run = async (name: string, part: () => Promise<void>) => { try { await part(); } catch (error) { emit(`${name} failed`, String(error)); } };
  await run("mobs", mobs);
  // Difficulty is global, and peaceful removes the husks: players come last.
  await Promise.all([run("knockback", knockback), run("others", others)]);
  await run("details", details);
  await run("players", players);
  emit("done", true);
});
