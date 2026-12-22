import { EntityWaypoint, system, WaypointTexture, world } from "@minecraft/server";
const dim = () => world.getDimension("overworld");
const run = c => { try { return dim().runCommand(c).successCount; } catch (e) { return "error: " + String(e).split("\n")[0]; } };
const attempt = f => { try { return f() ?? null; } catch (e) { return "error: " + String(e).split("\n")[0]; } };
const wait = n => system.waitTicks(n);
const round = v => typeof v === "number" ? Math.round(v * 1000) / 1000 : v;
const attribute = c => c && ({ current: round(c.currentValue), default: round(c.defaultValue), min: round(c.effectiveMin), max: round(c.effectiveMax) });
const input = (op, ...args) => run(`scriptevent attr:input ${JSON.stringify({ op, args })}`);
let p, onHurt, onBreak;
world.beforeEvents.playerBreakBlock.subscribe(e => onBreak?.(e));
world.beforeEvents.entityHurt.subscribe(e => onHurt?.(e));
const home = async () => { input("stopMoving"); p.clearVelocity(); p.teleport({ x: 4.5, y: -60, z: 4.5 }, { rotation: { x: 0, y: 0 } }); await wait(10); };
const probes = {
 components() { return Object.fromEntries(p.getComponents().map(c => [c.typeId.replace("minecraft:", ""), "currentValue" in c ? attribute(c) : "value" in c ? round(c.value) : true])); },
 async movement() {
  const out = {}, c = p.getComponent("minecraft:movement");
  for (const [name, value, sneak] of [["default"], ["half", 0.05], ["double", 0.2], ["zero", 0], ["sneaking", undefined, true], ["sneakingDouble", 0.2, true]]) {
   await home(); c.resetToDefaultValue(); if (value !== undefined) c.setCurrentValue(value);
   input("sneak", !!sneak); await wait(2);
   input("moveRelative", 0, 1, 1); await wait(10); const a = p.location; await wait(20); const b = p.location;
   out[name] = { value: round(c.currentValue), blocksPerTick: round(Math.hypot(b.x - a.x, b.z - a.z) / 20) };
  }
  input("sneak", false); c.resetToDefaultValue(); await home(); return out;
 },
 // Walking on soul sand, and through water, with the matching component changed.
 async terrain() {
  const go = async (id, value) => {
   await home(); const c = p.getComponent("minecraft:" + id); if (value !== undefined) c.setCurrentValue(value); await wait(2);
   input("moveRelative", 0, 1, 1); await wait(10); const a = p.location; await wait(20); const b = p.location; c.resetToDefaultValue();
   return round(Math.hypot(b.x - a.x, b.z - a.z) / 20);
  };
  const out = {};
  run("fill 3 -61 3 5 -61 30 soul_sand"); await wait(5); out.soulSand = { default: await go("movement"), double: await go("movement", 0.2) };
  run("fill 3 -61 3 5 -61 30 grass_block"); run("fill 2 -60 2 6 -57 31 barrier"); run("fill 3 -60 3 5 -58 30 water"); await wait(10);
  out.water = { default: await go("underwater_movement"), triple: await go("underwater_movement", 0.06) };
  run("fill 2 -60 2 6 -57 31 air"); await home(); return out;
 },
 async speedEffect() {
  const c = p.getComponent("minecraft:movement"); c.setCurrentValue(0.2); const out = {};
  p.addEffect("speed", 20, { amplifier: 1, showParticles: false }); await wait(2); out.withSpeed = round(c.currentValue); await wait(30); out.afterSpeed = round(c.currentValue);
  c.resetToDefaultValue(); await wait(1); out.reset = round(c.currentValue); return out;
 },
 async gravity() {
  const drop = async each => { await home(); p.teleport({ x: 4.5, y: 0, z: 4.5 }); await wait(1); const y = p.location.y; for (let t = 0; t < 20; t++) { each?.(); await wait(1); } return round(y - p.location.y); };
  const out = { plain: await drop(), impulse004: await drop(() => p.applyImpulse({ x: 0, y: 0.04, z: 0 })) }; await home(); return out;
 },
 async jump() {
  const peak = async (setup, each) => { await home(); setup?.(); await wait(2); const y = p.location.y; let top = y, jumped = false; input("jump"); for (let t = 0; t < 40; t++) { await wait(1); if (!jumped && !p.isOnGround) { jumped = true; each?.(); } top = Math.max(top, p.location.y); } p.removeEffect("jump_boost"); return round(top - y); };
  return { plain: await peak(), boost1: await peak(() => p.addEffect("jump_boost", 100, { amplifier: 0, showParticles: false })), boost2: await peak(() => p.addEffect("jump_boost", 100, { amplifier: 1, showParticles: false })),
   impulse: await peak(undefined, () => p.applyImpulse({ x: 0, y: 0.2, z: 0 })), knockback: await peak(undefined, () => p.applyKnockback({ x: 0, z: 0 }, 0.6)) };
 },
 async mining() {
  const time = async (effect, amplifier) => {
   await home(); run("setblock 4 -60 6 dirt"); if (effect) p.addEffect(effect, 2000, { amplifier, showParticles: false }); await wait(5);
   input("breakBlock", { x: 4, y: -60, z: 6 }); let t = 0; for (; t < 300; t++) { await wait(1); if (dim().getBlock({ x: 4, y: -60, z: 6 }).typeId === "minecraft:air") break; }
   input("stopBreakingBlock"); if (effect) p.removeEffect(effect); run("setblock 4 -60 6 air"); return t;
  };
  const cancelled = async () => {
   await home(); run("setblock 4 -60 6 oak_planks"); await wait(5); let events = 0; onBreak = e => { events++; e.cancel = true; };
   input("breakBlock", { x: 4, y: -60, z: 6 }); await wait(100); input("stopBreakingBlock"); onBreak = undefined;
   const left = dim().getBlock({ x: 4, y: -60, z: 6 }).typeId; run("setblock 4 -60 6 air"); return { raised: events > 0, left };
  };
  return { cancelled: await cancelled(), plain: await time(), haste1: await time("haste", 0), haste5: await time("haste", 4), fatigue1: await time("mining_fatigue", 0) };
 },
 async attack() {
  const out = {};
  for (const [name, distance, change] of [["plain", 2], ["five", 2, e => { e.damage = 5; }], ["cancel", 2, e => { e.cancel = true; }], ["far", 5]]) {
   await home(); const v = dim().spawnEntity("minecraft:cow", { x: 4.5, y: -60, z: 4.5 + distance }); v.addTag("target"); v.getComponent("minecraft:movement").setCurrentValue(0); await wait(15);
   const seen = []; onHurt = e => { if (e.hurtEntity.id !== v.id) return; seen.push([e.damageSource.cause, round(e.damage), e.damageSource.damagingEntity?.typeId]); change?.(e); };
   input("attack", "target"); await wait(5); out[name] = { event: seen, lost: round(10 - v.getComponent("minecraft:health").currentValue) }; onHurt = undefined; v.remove();
  }
  return out;
 },
 async health() { const c = p.getComponent("minecraft:health"); p.addEffect("health_boost", 200, { amplifier: 4, showParticles: false }); await wait(2); const out = { boost5: attribute(c) }; p.removeEffect("health_boost"); await wait(2); out.removed = attribute(c); return out; },
 waypoint() {
  const e = dim().spawnEntity("minecraft:cow", { x: 10, y: -60, z: 10 }), bar = p.locatorBar, out = {};
  out.add = attempt(() => { bar.addWaypoint(new EntityWaypoint(e, { textureBoundsList: [{ lowerBound: 0, upperBound: 50, texture: WaypointTexture.Square }] }, {})); return "added"; });
  out.count = bar.count; bar.removeAllWaypoints(); out.removed = bar.count; e.remove(); return out;
 },
 nameplate() { const out = { initial: p.nameplateRenderDistance }; p.nameplateRenderDistance = 8; out.read = p.nameplateRenderDistance; return out; },
};
system.afterEvents.scriptEventReceive.subscribe(async ({ id }) => {
 if (id !== "attr:run") return;
 run("gamerule domobspawning false"); run("difficulty normal");
 for (const e of dim().getEntities({ excludeTypes: ["minecraft:player"] })) e.remove();
 input("spawn"); for (let t = 0; t < 100 && !p; t++) { await wait(1); p = world.getAllPlayers()[0]; }
 await wait(20);
 for (const [name, probe] of Object.entries(probes)) {
  let result; try { result = await probe(); } catch (e) { result = "failed: " + e + " " + e?.stack; }
  console.log("ATTR " + JSON.stringify({ [name]: result }));
 }
 console.log("ATTR_DONE");
});
