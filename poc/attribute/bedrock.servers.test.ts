// #1197: Java の属性を、BDS の安定版 Script API（@minecraft/server 2.11.0）でどこまで実際の挙動に反映できるか。
// mob の計測は Beta APIs を無効にしたワールドで行う。プレイヤーの計測では、GameTest の試験用プレイヤーを
// 動かすパックだけがベータを使い、測る側のスクリプトは安定版のままにする。
// JE2BE_ATTRIBUTE_RECORD=1 を付けると results.bedrock.json を書き直す。
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BedrockServer, bridgeScriptApiVersion, createDataPack } from "@je2be/bridge";
import { SCRIPT_API_VERSION } from "@je2be/converter";
import { expect, it } from "vitest";

const resultsFile = new URL("./results.bedrock.json", import.meta.url);

function scriptPack(file: string, modules: Record<string, string>): string {
  const pack = createDataPack();
  const manifest = JSON.parse(readFileSync(join(pack, "manifest.json"), "utf8"));
  manifest.modules.push({ type: "script", language: "javascript", entry: "scripts/main.js", uuid: randomUUID(), version: [0, 1, 0] });
  manifest.dependencies = Object.entries(modules).map(([module_name, version]) => ({ module_name, version }));
  writeFileSync(join(pack, "manifest.json"), JSON.stringify(manifest));
  mkdirSync(join(pack, "scripts"));
  writeFileSync(join(pack, "scripts", "main.js"), readFileSync(new URL(file, import.meta.url)));
  return pack;
}

async function run(probe: string, player: boolean): Promise<Record<string, any>> {
  const packs = [scriptPack(probe, { "@minecraft/server": SCRIPT_API_VERSION })];
  if (player) packs.push(scriptPack("./player-input.js", { "@minecraft/server": bridgeScriptApiVersion(), "@minecraft/server-gametest": "1.0.0-beta" }));
  let bds: BedrockServer | undefined;
  try {
    bds = await BedrockServer.start({ behaviorPacks: packs, betaApis: player });
    bds.console("scriptevent attr:run");
    const end = await bds.waitForLog(l => l.includes("ATTR_DONE") || (l.includes("ERROR]") && l.includes("[Scripting]")), 100_000, "attribute probe");
    if (!end.includes("ATTR_DONE")) throw new Error(end);
    const results: Record<string, any> = {};
    for (const line of bds.log) {
      const at = line.indexOf("ATTR {");
      if (at >= 0) Object.assign(results, JSON.parse(line.slice(at + 5)));
    }
    return results;
  } finally {
    try { await bds?.stop(); } finally { for (const p of packs) rmSync(p, { recursive: true, force: true }); }
  }
}

function record(part: string, result: unknown): void {
  if (!process.env.JE2BE_ATTRIBUTE_RECORD) return;
  const all = existsSync(resultsFile) ? JSON.parse(readFileSync(resultsFile, "utf8")) : {};
  writeFileSync(resultsFile, JSON.stringify({ ...all, [part]: result }, null, 1) + "\n");
}
const between = (value: number, low: number, high: number) => { expect(value).toBeGreaterThan(low); expect(value).toBeLessThan(high); };

it("mob の属性に当たる挙動を安定版 API で変えられる範囲", async () => {
  const r = await run("./probe-mob.js", false);
  record("mob", r);

  // どの種類にもある成分は体力と3つの移動速度だけ。scale は子ども（召喚時の抽選）などにだけ付く
  for (const [type, c] of Object.entries<any>(r.components)) expect(Object.keys(c).filter(k => !["flying_speed", "breathable", "scale"].includes(k)), type).toEqual(["health", "movement", "underwater_movement", "lava_movement"]);
  expect(r.holders).toMatchObject({ knockback_resistance: [], attack: [], absorption: [], push_through: [] });
  expect(r.holders.flying_speed.map((v: [string]) => v[0]).sort()).toEqual(["allay", "bee", "happy_ghast"]);
  for (const key of ["totalSupply", "effectiveMax", "fireTicks"]) expect(r.readonly[key]).toContain("read-only");
  expect(r.readonly.nameplate).toEqual({ initial: 64, set: null, read: 5 });
  expect(r.scale).toMatchObject({ baby: { value: 0.5, set: expect.stringContaining("read-only") }, adult: { height: 1.3 } });

  expect(r.health.over).toContain("ArgumentOutOfBounds");
  expect([0, 1, 4, 255].map(a => r.health[`boost${a}`].max)).toEqual([14, 18, 30, 1034]);
  expect(r.health.filled.current).toBe(1034);
  expect(r.health.removed).toMatchObject({ current: 10, max: 10 });
  expect(r.absorption).toMatchObject({ health: { current: 10, max: 10 }, afterDamage6: 10, afterDamage12: 6 });

  for (const id of ["movement", "underwater_movement", "lava_movement"]) {
    expect(r.ranges[id]["1024"]).toEqual([true, 1024]);
    expect(r.ranges[id]["-1"][0]).toContain("ArgumentOutOfBounds");
  }
  // 地上の速さは値のほぼ2乗、水中の速さはほぼ比例
  expect(r.walk["0"]).toEqual({ reached: 3.5 });
  between(r.walk["0.46"].blocksPerTick / r.walk.default.blocksPerTick, 3, 5);
  between(r.walk.default.blocksPerTick / r.walk["0.115"].blocksPerTick, 3, 5);
  between(r.underwater["0.12"].blocksPerTick / r.underwater.default.blocksPerTick, 1.6, 2.4);
  // 飛行速度は 0 にしても止まらない
  for (const type of ["bee", "allay"]) { expect(r.flying[type]["0"].read).toBe(0); expect(r.flying[type]["0"].blocksPerTick).toBeGreaterThan(0.01); }

  between(r.gravity.impulse004 / r.gravity.plain, 0.4, 0.6);
  between(r.gravity.impulse008, -1, 1);
  expect([r.fall.plain.lost, r.fall.half.lost, r.fall.triple.lost, r.fall.cancel.lost]).toEqual([7, 3.5, 21, 0]);
  expect(r.fall.short).toEqual({ event: [], lost: 0 });
  expect(r.attack.plain.lost).toBe(3);
  expect(r.attack.seven).toEqual({ event: [["entityAttack", 3, true]], lost: 7 });
  expect(r.attack.fraction.lost).toBe(4.5);
  // イベントの damage は防具で減った後の値
  expect(r.armor).toMatchObject({ plain: { event: 7.6, lost: 7.6 }, half: { event: 7.6, lost: 3.8 } });
  expect(r.knockback.hit.plain.moved).toBeGreaterThan(1);
  expect(r.knockback.hit.event.moved).toBeLessThan(0.1);
  expect(r.knockback.hit.half.moved).toBeLessThan(r.knockback.hit.full.moved);
  expect(r.knockback.explosion.nextTick.moved).toBeLessThan(r.knockback.explosion.plain.moved / 2);
  between(r.burning.ten, 190, 201);
  expect(r.burning.shorterTicks).toBeGreaterThan(190);
  expect(r.burning.afterExtinguish).toBeNull();
  between(r.burning.againTicks, 30, 41);
}, 200_000);

it("プレイヤーの属性に当たる挙動を安定版 API で変えられる範囲", async () => {
  const r = await run("./probe-player.js", true);
  record("player", r);

  between(r.movement.double.blocksPerTick / r.movement.default.blocksPerTick, 1.9, 2.1);
  between(r.movement.half.blocksPerTick / r.movement.default.blocksPerTick, 0.45, 0.55);
  expect(r.movement.zero.blocksPerTick).toBe(0);
  between(r.terrain.soulSand.double / r.terrain.soulSand.default, 1.8, 2.2);
  expect(r.terrain.water.triple).toBeGreaterThan(r.terrain.water.default * 1.5);
  // 速度の効果を付けると、書いた値 0.2 は残らず既定値から計算し直される
  expect(r.speedEffect).toEqual({ withSpeed: 0.14, afterSpeed: 0.1, reset: 0.1 });
  between(r.gravity.impulse004 / r.gravity.plain, 0.4, 0.6);
  expect(r.jump.boost1).toBeGreaterThan(r.jump.plain + 0.3);
  expect(r.jump.boost2).toBeGreaterThan(r.jump.boost1 + 0.3);
  expect(r.jump.impulse).toBeGreaterThan(r.jump.plain + 0.3);
  expect(r.mining.haste1).toBeLessThan(r.mining.plain);
  expect(r.mining.haste5).toBeLessThan(r.mining.haste1);
  expect(r.mining.fatigue1).toBeGreaterThan(r.mining.plain * 2);
  expect(r.mining.cancelled).toEqual({ raised: true, left: "minecraft:oak_planks" });
  expect([r.attack.plain.lost, r.attack.five.lost, r.attack.cancel.lost]).toEqual([1, 5, 0]);
  expect(r.health).toMatchObject({ boost5: { current: 20, max: 40 }, removed: { max: 20 } });
  expect(r.waypoint).toEqual({ add: "added", count: 1, removed: 0 });
  expect(r.nameplate).toEqual({ initial: 64, read: 8 });
}, 200_000);
