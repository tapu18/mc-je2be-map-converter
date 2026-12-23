// #1230: 構造物が中身入りの飾り壺を石・空気に置き換えたとき、Java で落ちたアイテムの位置を tick ごとに測り、results.java.json に書く。
// アイテムの初速は乱数なので、同じ配置を 81 個並べて分布を取る。使い方: node poc/pot-replace/record-java.ts
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { javaTicks } from "../../packages/bridge/src/scenario/run-java.ts";
import { loadScenarioDatapack, startScenarioJava } from "../../packages/bridge/src/scenario/datapack.ts";
import { acquireServerTestLock } from "../../packages/bridge/src/server-test-lock.ts";

const TICKS = 20;
const SCENARIO_TICKS = 10;
const template = (name: string) => `{DataVersion:5023,size:[1,1,1],palette:[{id:"minecraft:${name}"}],blocks:[{pos:[0,0,0],state:0}],entities:[]}`;
const datapack = { functions: {}, structures: { "probe:stone": template("stone"), "probe:air": template("air") } };
const pots = Array.from({ length: 81 }, (_, i) => ({ name: `p${i}`, x: 6 + (i % 9) * 6, z: 6 + Math.floor(i / 9) * 6 }));
const round = (v: number) => Math.round(v * 1000) / 1000;

/**
 * 壺が 4 -60 54 のとき、シナリオの範囲（整数の x・z は +0.5 される）に、幅と高さ 0.25 のアイテムの当たり判定が重なるか。
 * before は `positioned 2 -62 52` と `dx=4,dy=6,dz=4`、after は `positioned 0 -62 50` と `dx=7,dy=6,dz=8`
 */
const inside = ([x, y, z]: number[], [x0, x1, z0, z1]: number[]) =>
  x! + 0.125 > x0! && x! - 0.125 < x1! && y! + 0.25 > -2 && y! < 5 && z! + 0.125 > z0! && z! - 0.125 < z1!;
const before = (p: number[]) => inside(p, [-1.5, 3.5, -1.5, 3.5]);
const after = (p: number[]) => inside(p, [-3.5, 4.5, -3.5, 5.5]);

const release = await acquireServerTestLock();
try {
  const java = await startScenarioJava(datapack);
  try {
    await java.exec("tick freeze");
    await loadScenarioDatapack(java, datapack, []);
    const results = [];
    for (const block of ["stone", "air"]) {
      for (const { name, x, z } of pots) {
        await java.exec(`setblock ${x} -60 ${z} air`);
        await java.exec(`setblock ${x} -60 ${z} decorated_pot{item:{id:"minecraft:apple",count:2,components:{"minecraft:item_name":"${name}"}}}`);
      }
      for (const { x, z } of pots) await java.exec(`place template probe:${block} ${x} -60 ${z}`);
      // paths[壺][tick] は、壺のブロックの角からの相対位置
      const paths = pots.map((): number[][] => []);
      for (let tick = 0; tick <= TICKS; tick++) {
        if (tick > 0) await javaTicks(java, 1);
        const res = await java.exec("execute as @e[type=item] run data get entity @s Pos");
        for (const [, id, px, py, pz] of res.matchAll(/p(\d+) has the following entity data: \[(-?[\d.E-]+)d, (-?[\d.E-]+)d, (-?[\d.E-]+)d\]/g)) {
          const pot = pots[Number(id)]!;
          paths[Number(id)]![tick] = [round(Number(px) - pot.x), round(Number(py) + 60), round(Number(pz) - pot.z)];
        }
        if (paths.some((path) => !path[tick])) throw new Error(`${block} tick ${tick}: item missing: ${res.slice(0, 300)}`);
      }
      const at = (tick: number) => paths.map((path) => path[tick]!);
      results.push({
        block,
        items: pots.length,
        countedBefore: Array.from({ length: TICKS + 1 }, (_, tick) => at(tick).filter(before).length),
        countedAfter: Array.from({ length: TICKS + 1 }, (_, tick) => at(tick).filter(after).length),
        minY: Array.from({ length: TICKS + 1 }, (_, tick) => Math.min(...at(tick).map(([, y]) => y!))),
        maxY: Array.from({ length: TICKS + 1 }, (_, tick) => Math.max(...at(tick).map(([, y]) => y!))),
        maxHorizontal: Array.from({ length: TICKS + 1 }, (_, tick) => round(Math.max(...at(tick).flatMap(([x, , z]) => [Math.abs(x! - 0.5), Math.abs(z! - 0.5)])))),
        atScenarioTick: at(SCENARIO_TICKS).map((p) => ({ pos: p, before: before(p), after: after(p) })),
      });
      await java.exec("kill @e[type=item]");
      await javaTicks(java, 1);
    }
    const body = results.map(({ atScenarioTick, ...row }) => `  {\n${Object.entries(row).map(([k, v]) => `    ${JSON.stringify(k)}: ${JSON.stringify(v)},\n`).join("")}    "atTick${SCENARIO_TICKS}": [\n${atScenarioTick.map((r) => "      " + JSON.stringify(r)).join(",\n")}\n    ]\n  }`);
    writeFileSync(join(dirname(fileURLToPath(import.meta.url)), "results.java.json"), `[\n${body.join(",\n")}\n]\n`);
  } finally { await java.stop(); }
} finally { release(); }
