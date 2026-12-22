import { EntityDamageCause, EntityTypes, system, world } from "@minecraft/server";
const dim = () => world.getDimension("overworld");
const run = c => { try { return dim().runCommand(c).successCount; } catch (e) { return "error: " + String(e).split("\n")[0]; } };
const attempt = f => { try { return f() ?? null; } catch (e) { return "error: " + String(e).split("\n")[0]; } };
const wait = n => system.waitTicks(n);
const round = v => typeof v === "number" ? Math.round(v * 1000) / 1000 : v;
// Zombies and drowned are born as babies at random; babies walk faster.
const spawn = (type, x, y, z) => dim().spawnEntity(type, { x, y, z }, /:(zombie|drowned)$/.test(type) ? { spawnEvent: "minecraft:as_adult" } : {});
const attribute = c => c && ({ current: round(c.currentValue), default: round(c.defaultValue), min: round(c.effectiveMin), max: round(c.effectiveMax) });
const ids = ["health", "movement", "underwater_movement", "lava_movement", "flying_speed", "scale", "friction_modifier", "push_through",
 "breathable", "knockback_resistance", "attack", "attack_damage", "follow_range", "absorption", "luck", "jump_static", "horse.jump_strength", "physics", "variable_max_auto_step", "gravity"];
// Zombies are born with armor and weapons at random.
const bare = e => { for (const slot of ["armor.head", "armor.chest", "armor.legs", "armor.feet", "weapon.mainhand"]) attempt(() => e.runCommand(`replaceitem entity @s slot.${slot} 0 air`)); };
// Damage events are observed (and rewritten) per entity ID.
const before = new Map(), after = new Map();
world.beforeEvents.entityHurt.subscribe(e => before.get(e.hurtEntity.id)?.(e));
world.afterEvents.entityHurt.subscribe(e => after.get(e.hurtEntity.id)?.(e));
const box = (x0, y0, z0, x1, y1, z1) => { run(`fill ${x0} ${y0} ${z0} ${x1} ${y1} ${z1} barrier`); run(`fill ${x0 + 1} ${y0 + 1} ${z0 + 1} ${x1 - 1} ${y1 - 1} ${z1 - 1} air`); };

const probes = {
 components() {
  const out = {};
  let x = 2;
  for (const type of ["zombie", "cow", "villager_v2", "iron_golem", "slime", "bee", "parrot", "ghast", "horse", "strider", "drowned", "dolphin", "armor_stand", "wolf"]) {
   const e = spawn("minecraft:" + type, x += 2, 60, 60);
   const row = out[type] = {};
   for (const id of ids) {
    const c = attempt(() => e.getComponent("minecraft:" + id));
    if (c === null) continue;
    if (typeof c === "string") row[id] = c;
    else row[id] = "currentValue" in c ? attribute(c) : "value" in c ? { value: round(c.value) } : "present";
   }
   e.remove();
  }
  return out;
 },
 // Which entity types have the components that only some types have.
 holders() {
  const out = { flying_speed: [], scale: [], friction_modifier: [], push_through: [], knockback_resistance: [], attack: [], absorption: [] };
  for (const { id } of EntityTypes.getAll()) {
   if (/player|lightning|ender_dragon|wither$|npc|agent|tripod|fishing_hook|item$/.test(id)) continue;
   const e = attempt(() => spawn(id, 8, 80, 8)); if (!e || typeof e === "string") continue;
   for (const name of Object.keys(out)) { const c = attempt(() => e.getComponent("minecraft:" + name)); if (c && typeof c !== "string") out[name].push([id.replace("minecraft:", ""), round(c.value)]); }
   attempt(() => e.remove());
  }
  return out;
 },
 async scale() {
  const out = {}, e = dim().spawnEntity("minecraft:cow", { x: 20, y: 60, z: 56 }, { spawnEvent: "minecraft:entity_born" }); await wait(2);
  const c = e.getComponent("minecraft:scale"); out.baby = { value: round(c?.value), height: round(e.getAABB().extent.y * 2), set: attempt(() => { c.value = 2; return "written"; }) };
  out.grow = attempt(() => { e.triggerEvent("minecraft:ageable_grow_up"); }); await wait(4);
  out.adult = { value: round(e.getComponent("minecraft:scale")?.value), height: round(e.getAABB().extent.y * 2) };
  e.remove(); return out;
 },
 async armor() {
  const one = async (x, change) => {
   const e = spawn("minecraft:zombie", x, -60, 52.5), eq = e.getComponent("minecraft:equippable"); let damage;
   e.getComponent("minecraft:movement").setCurrentValue(0);
   bare(e); e.runCommand("replaceitem entity @s slot.armor.chest 0 diamond_chestplate"); await wait(5);
   const h = e.getComponent("minecraft:health"); before.set(e.id, ev => { damage = round(ev.damage); if (change) ev.damage *= change; });
   e.applyDamage(10, { cause: EntityDamageCause.entityAttack }); await wait(2); before.delete(e.id);
   const out = { equippable: !!eq, event: damage, lost: round(20 - h.currentValue) }; e.remove(); return out;
  };
  const [plain, half] = await Promise.all([one(24.5), one(30.5, 0.5)]); return { plain, half };
 },
 async readonly() {
  const e = spawn("minecraft:zombie", 4, 60, 56), out = {};
  const scale = e.getComponent("minecraft:scale"), friction = e.getComponent("minecraft:friction_modifier"), breathable = e.getComponent("minecraft:breathable"), health = e.getComponent("minecraft:health");
  out.scale = scale ? attempt(() => { scale.value = 2; return "written"; }) : "missing";
  out.friction = friction ? attempt(() => { friction.value = 2; return "written"; }) : "missing";
  out.totalSupply = breathable ? attempt(() => { breathable.totalSupply = 30; return "written"; }) : "missing";
  out.effectiveMax = attempt(() => { health.effectiveMax = 40; return "written"; });
  e.setOnFire(10, true); await wait(2);
  out.fireTicks = attempt(() => { e.getComponent("minecraft:onfire").onFireTicksRemaining = 5; return "written"; });
  out.nameplate = { initial: e.nameplateRenderDistance, set: attempt(() => { e.nameplateRenderDistance = 5; }), read: e.nameplateRenderDistance };
  e.remove(); return out;
 },
 async health() {
  const e = spawn("minecraft:cow", 8, 60, 56), h = () => e.getComponent("minecraft:health"), out = { initial: attribute(h()), over: attempt(() => h().setCurrentValue(11)) };
  for (const amplifier of [0, 1, 4, 255]) {
   out["boost" + amplifier] = { add: attempt(() => { e.addEffect("health_boost", 2000, { amplifier, showParticles: false }); }) };
   await wait(2); Object.assign(out["boost" + amplifier], attribute(h()));
  }
  out.fill = attempt(() => h().setCurrentValue(h().effectiveMax));
  await wait(2); out.filled = attribute(h());
  e.removeEffect("health_boost"); await wait(2); out.removed = attribute(h());
  e.remove(); return out;
 },
 async absorption() {
  const e = spawn("minecraft:cow", 12, 60, 56), out = {};
  e.addEffect("absorption", 2000, { amplifier: 1, showParticles: false }); await wait(2);
  out.health = attribute(e.getComponent("minecraft:health"));
  await wait(20); e.applyDamage(6); await wait(2); out.afterDamage6 = round(e.getComponent("minecraft:health").currentValue);
  await wait(20); e.applyDamage(6); await wait(2); out.afterDamage12 = e.isValid ? round(e.getComponent("minecraft:health").currentValue) : "dead";
  if (e.isValid) e.remove(); return out;
 },
 // Zombies chase a villager that cannot move, in separate lanes. Speed is taken between two lines.
 async walk() { return lanes(0, "movement", [undefined, 0, 0.115, 0.46], false); },
 async underwater() { return lanes(20, "underwater_movement", [undefined, 0, 0.12], true); },
 async ranges() {
  const e = spawn("minecraft:zombie", 16, 60, 56), out = {};
  for (const id of ["movement", "underwater_movement", "lava_movement"]) {
   const c = e.getComponent("minecraft:" + id); out[id] = {};
   for (const v of [0, 0.5, 1024, 1e9, -1]) out[id][v] = [attempt(() => c.setCurrentValue(v)), round(c.currentValue)];
   c.resetToDefaultValue(); out[id].reset = round(c.currentValue);
  }
  e.remove(); return out;
 },
 // Bees and allays in closed boxes: does the flying speed change how far they fly?
 async flying() {
  const cases = [undefined, 0, 1].flatMap(v => ["bee", "allay"].map(type => [type, v])), out = { bee: {}, allay: {} };
  const boxes = cases.map(([type, value], i) => {
   const x = 1 + i * 10; box(x, 0, 2, x + 9, 11, 13);
   const mobs = Array.from({ length: 6 }, (_, n) => spawn("minecraft:" + type, x + 2 + n, 5, 8));
   if (value !== undefined) for (const m of mobs) m.getComponent("minecraft:flying_speed").value = value;
   return { type, value, bees: mobs, read: round(mobs[0].getComponent("minecraft:flying_speed").value), at: mobs.map(b => b.location), sum: 0 };
  });
  for (let t = 0; t < 400; t++) { await wait(1); for (const b of boxes) b.bees.forEach((bee, i) => { if (!bee.isValid) return; const p = bee.location, q = b.at[i]; if (t >= 40) b.sum += Math.hypot(p.x - q.x, p.z - q.z); b.at[i] = p; }); }
  for (const b of boxes) { out[b.type][b.value ?? "default"] = { read: b.read, blocksPerTick: round(b.sum / 360 / 6) }; for (const bee of b.bees) if (bee.isValid) bee.remove(); }
  return out;
 },
 async gravity() {
  const drop = async (x, each) => { const e = spawn("minecraft:cow", x, 100, 20); await wait(1); const y = e.location.y; for (let t = 0; t < 20; t++) { each?.(e); await wait(1); } const d = y - e.location.y; e.remove(); return round(d); };
  const [plain, half, zero, slow] = await Promise.all([drop(4), drop(8, e => e.applyImpulse({ x: 0, y: 0.04, z: 0 })), drop(12, e => e.applyImpulse({ x: 0, y: 0.08, z: 0 })), drop(16, e => { e.addEffect("slow_falling", 100, { showParticles: false }); })]);
  return { plain, impulse004: plain && half, impulse008: zero, slowFalling: slow };
 },
 // Falls of 10 blocks onto the ground.
 async fall() {
  const one = async (x, height, change) => {
   const e = spawn("minecraft:cow", x, -60 + height, 40), seen = [];
   e.addEffect("health_boost", 2000, { amplifier: 4, showParticles: false }); await wait(1);
   const h = e.getComponent("minecraft:health"); h.setCurrentValue(30);
   before.set(e.id, ev => { seen.push([ev.damageSource.cause, round(ev.damage)]); change?.(ev); });
   await wait(60); const lost = round(30 - h.currentValue); before.delete(e.id); e.remove(); return { event: seen, lost };
  };
  const [plain, half, triple, cancel, short] = await Promise.all([one(4, 10), one(8, 10, e => { e.damage *= 0.5; }), one(12, 10, e => { e.damage *= 3; }), one(16, 10, e => { e.cancel = true; }), one(20, 2.5)]);
  return { plain, half, triple, cancel, short };
 },
 // A hit by another entity, with and without stopping the motion it causes.
 async knockback() {
  const one = async (x, mode, cause) => {
   const e = spawn("minecraft:cow", x + 0.5, -60, 48.5), g = spawn("minecraft:villager_v2", x + 0.5, -60, 46.5);
   for (const m of [e, g]) m.getComponent("minecraft:movement").setCurrentValue(0);
   await wait(20); const p = e.location; let velocity;
   after.set(e.id, () => {
    after.delete(e.id); velocity = round(Math.hypot(e.getVelocity().x, e.getVelocity().z));
    if (mode === "nextTick") system.run(() => e.clearVelocity());
    else if (mode !== "plain") e.clearVelocity();
    if (mode === "full" || mode === "half") { const k = mode === "half" ? 0.5 : 1; e.applyKnockback({ x: 0, z: 0.4 * k }, 0.4 * k); }
   });
   if (cause === "explosion") dim().createExplosion({ x: x + 0.5, y: -60, z: 46 }, 1.5, { breaksBlocks: false });
   else e.applyDamage(1, { cause: EntityDamageCause.entityAttack, damagingEntity: g });
   await wait(20); after.delete(e.id); const q = e.location, moved = round(Math.hypot(q.x - p.x, q.z - p.z));
   e.remove(); if (g.isValid) g.remove(); return { velocity, moved };
  };
  const names = ["plain", "event", "nextTick", "full", "half"], hit = await Promise.all(names.map((m, i) => one(4 + i * 6, m)));
  const blast = await Promise.all(names.slice(0, 3).map((m, i) => one(40 + i * 8, m, "explosion")));
  return { hit: Object.fromEntries(names.map((n, i) => [n, hit[i]])), explosion: Object.fromEntries(names.slice(0, 3).map((n, i) => [n, blast[i]])) };
 },
 // The damage of a natural zombie attack is replaced with the attribute value of the attacker.
 async attack() {
  const one = async (x, change) => {
   box(x, -61, 54, x + 4, -56, 58);
   const v = spawn("minecraft:villager_v2", x + 2.5, -60, 55.5), z = spawn("minecraft:zombie", x + 2.5, -60, 57.5), seen = []; bare(z);
   v.addEffect("health_boost", 2000, { amplifier: 9, showParticles: false }); await wait(1);
   const h = v.getComponent("minecraft:health"); h.setCurrentValue(50);
   before.set(v.id, ev => { if (seen.length) { ev.cancel = true; return; } seen.push([ev.damageSource.cause, round(ev.damage), ev.damageSource.damagingEntity?.id === z.id]); change?.(ev); });
   for (let t = 0; t < 300 && !seen.length; t++) await wait(1);
   await wait(2); const lost = round(50 - h.currentValue); before.delete(v.id); v.remove(); z.remove(); return { event: seen, lost };
  };
  const [plain, seven, fraction] = await Promise.all([one(40), one(46, e => { e.damage = 7; }), one(52, e => { e.damage = 4.5; })]);
  return { plain, seven, fraction };
 },
 // Fire is measured on an entity in the air of the arena, not on the ground.
 async burning() {
  const out = {}, e = spawn("minecraft:cow", 40.5, -60, 50.5), ticks = () => e.getComponent("minecraft:onfire")?.onFireTicksRemaining ?? null;
  e.setOnFire(10, true); await wait(1); out.ten = ticks();
  out.shorter = attempt(() => e.setOnFire(2, true)); await wait(1); out.shorterTicks = ticks();
  out.extinguish = e.extinguishFire(false); await wait(1); out.afterExtinguish = ticks();
  out.again = attempt(() => e.setOnFire(2, true)); await wait(1); out.againTicks = ticks();
  e.remove(); return out;
 },
};
async function lanes(row, id, values, water) {
 const y = water ? 20 : 10, made = values.map((value, i) => {
  const z = 18 + row + i * 3; box(1, y, z, 44, y + 6, z + 2);
  if (water) run(`fill 2 ${y + 1} ${z + 1} 43 ${y + 3} ${z + 1} water`);
  return { value, z };
 });
 await wait(5);
 for (const lane of made) {
  const v = lane.villager = spawn("minecraft:villager_v2", 17.5, y + 1, lane.z + 1.5);
  v.getComponent("minecraft:movement").setCurrentValue(0); v.getComponent("minecraft:underwater_movement")?.setCurrentValue(0);
  v.addEffect("water_breathing", 20000, { showParticles: false });
  const m = lane.mob = spawn(water ? "minecraft:drowned" : "minecraft:zombie", 3.5, y + 1, lane.z + 1.5);
  const c = m.getComponent("minecraft:" + id); lane.initial = round(c.currentValue);
  if (lane.value !== undefined) c.setCurrentValue(lane.value);
 }
 for (let t = 0; t < 700; t++) {
  await wait(1);
  for (const lane of made) { if (!lane.mob.isValid) continue; const x = lane.mob.location.x; if (x >= 5) lane.from ??= [t, x]; if (x >= 14) lane.to ??= [t, x]; }
  if (made.every(l => l.to || l.value === 0) && t > 200) break;
 }
 const out = {};
 for (const lane of made) {
  out[lane.value ?? "default"] = lane.to ? { blocksPerTick: round((lane.to[1] - lane.from[1]) / (lane.to[0] - lane.from[0])) } : { reached: lane.mob.isValid ? round(lane.mob.location.x) : "gone" };
  if (lane.value === undefined) out.initial = lane.initial;
  for (const e of [lane.mob, lane.villager]) if (e.isValid) e.remove();
 }
 return out;
}
system.afterEvents.scriptEventReceive.subscribe(async ({ id }) => {
 if (id !== "attr:run") return;
 run("gamerule domobspawning false"); run("time set midnight"); run("gamerule dodaylightcycle false"); run("difficulty normal");
 for (const e of dim().getEntities({ excludeTypes: ["minecraft:player"] })) e.remove();
 await Promise.all(Object.entries(probes).map(async ([name, probe]) => {
  let result; try { result = await probe(); } catch (e) { result = "failed: " + e + " " + e?.stack; }
  console.log("ATTR " + JSON.stringify({ [name]: result }));
 }));
 console.log("ATTR_DONE");
});
