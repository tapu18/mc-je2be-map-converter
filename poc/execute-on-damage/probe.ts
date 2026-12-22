// This probe uses only the stable Script API. The event cache is local to the experiment.
import { EntityDamageCause, system, world, type Entity } from "@minecraft/server";

const lastHit = new Map<string, { id: string; tick: number }>();
const hits = new Map<string, { cause: EntityDamageCause; entity: boolean; projectile: boolean }>();

world.afterEvents.entityHurt.subscribe(({ damageSource, hurtEntity }) => {
  const { cause, damagingEntity, damagingProjectile } = damageSource;
  hits.set(hurtEntity.id, { cause, entity: !!damagingEntity, projectile: !!damagingProjectile });
  if (damagingEntity) lastHit.set(hurtEntity.id, { id: damagingEntity.id, tick: system.currentTick });
});

const spawn = (type: string, name: string, x: number, z: number) => {
  const entity = world.getDimension("overworld").spawnEntity(type, { x, y: 90, z });
  entity.nameTag = name;
  return entity;
};

const ticks = (count: number) => new Promise<void>(resolve => system.runTimeout(resolve, count));

function attacker(victim: Entity, maxAge = Infinity) {
  const hit = lastHit.get(victim.id);
  if (!hit || system.currentTick - hit.tick >= maxAge) return null;
  const entity = world.getEntity(hit.id);
  return entity?.isValid ? entity.nameTag : null;
}

async function probe() {
  const victim = spawn("cow", "victim", 4.5, 4.5);
  const first = spawn("cow", "first", 8.5, 4.5);
  const second = spawn("cow", "second", 8.5, 8.5);
  const projectileVictim = spawn("iron_golem", "projectile victim", 15.5, 10.5);

  const before = attacker(victim);
  if (!victim.applyDamage(1, { cause: EntityDamageCause.entityAttack, damagingEntity: first })) throw Error("direct damage failed");
  await ticks(2);
  const direct = attacker(victim);
  const scores = world.scoreboard.addObjective("probe");
  const selected = lastHit.get(victim.id);
  const source = selected && world.getEntity(selected.id);
  if (!source) throw Error("attacker did not resolve");
  scores.addScore(source, 1);
  const score = scores.getScore(source);
  const health = source.getComponent("minecraft:health");
  if (!health) throw Error("missing attacker health");
  const beforeRetaliation = health.currentValue;
  if (!source.applyDamage(1, { cause: EntityDamageCause.entityAttack, damagingEntity: victim })) throw Error("retaliation failed");
  const retaliation = beforeRetaliation - health.currentValue;

  await ticks(20);
  if (!victim.applyDamage(1, { cause: EntityDamageCause.fall })) throw Error("unattributed damage failed");
  await ticks(2);
  const unattributed = { hit: hits.get(victim.id), attacker: attacker(victim) };
  await ticks(20);
  if (!victim.applyDamage(1, { cause: EntityDamageCause.entityAttack, damagingEntity: second })) throw Error("replacement damage failed");
  await ticks(2);
  const replacement = attacker(victim);

  const { x, y, z } = projectileVictim.location;
  const arrow = world.getDimension("overworld").spawnEntity("minecraft:arrow", { x: x - 2, y: y + 1.3, z });
  const projectile = arrow.getComponent("minecraft:projectile");
  if (!projectile) throw Error("missing projectile component");
  projectile.owner = first;
  projectile.shoot({ x: 1, y: 0, z: 0 });
  for (let attempt = 0; attempt < 20 && !hits.has(projectileVictim.id); attempt++) await ticks(1);
  const ranged = { hit: hits.get(projectileVictim.id), attacker: attacker(projectileVictim) };

  await ticks(120);
  const expired = { withoutLimit: attacker(victim), withLimit: attacker(victim, 100) };
  second.remove();
  await ticks(1);
  const removed = attacker(victim);

  return { before, direct, score, retaliation, unattributed, replacement, ranged, expired, removed,
    targetGetter: "target" in projectileVictim, lastAttackerGetter: "lastHurtByMob" in victim };
}

system.afterEvents.scriptEventReceive.subscribe(async ({ id }) => {
  if (id !== "je2be:damage_probe") return;
  try {
    console.warn("DAMAGE_PROBE " + JSON.stringify(await probe()));
  } catch (error) {
    console.warn("DAMAGE_PROBE " + JSON.stringify({ error: String(error), stack: error instanceof Error ? error.stack : undefined }));
  }
});
