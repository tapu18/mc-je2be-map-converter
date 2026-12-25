// BDS の script watchdog の hang（既定 10,000 ms）が、何の合計で数えられるか（#1511）。
// 1 つのスクリプトの呼び出しは 4,000 ms なので、合計で数える範囲に 3 つ入ると止まり、1 つずつなら止まらない。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { BedrockServer, jsonLines, waitForLog } from "@je2be/bridge";
import { SCRIPT_API_VERSION } from "@je2be/converter";
import { expect, it } from "vitest";

const script = `
import { CommandPermissionLevel, system } from "@minecraft/server";
const spin = source => {
  const start = Date.now();
  while (Date.now() - start < 4000);
  console.warn("SPIN " + JSON.stringify({source, tick: system.currentTick}));
};
let commands = 0, armed = false;
system.beforeEvents.startup.subscribe(({customCommandRegistry}) => customCommandRegistry.registerCommand(
  {name: "hang:spin", description: "spin", permissionLevel: CommandPermissionLevel.GameDirectors, cheatsRequired: false},
  () => { if (armed && commands++ < 3) spin("command"); }));
system.afterEvents.scriptEventReceive.subscribe(({id}) => {
  if (id === "hang:commands") armed = true;
  if (id === "hang:ticks") { let left = 3; const run = system.runInterval(() => { spin("ticks"); if (!--left) system.clearRun(run); }, 1); }
  if (id === "hang:callbacks") for (let i = 0; i < 3; i++) system.run(() => spin("callbacks"));
});`;

it("adds up every script callback of one tick, and starts again in the next tick", async () => {
  const pack = mkdtempSync(join(tmpdir(), "je2be-watchdog-"));
  try {
    for (const directory of ["scripts", "functions"]) mkdirSync(join(pack, directory));
    const version = [1, 0, 0];
    writeFileSync(join(pack, "manifest.json"), JSON.stringify({
      format_version: 2, header: {name: "Watchdog probe", description: "#1511", uuid: randomUUID(), version, min_engine_version: [1, 21, 0]},
      modules: [{type: "script", language: "javascript", entry: "scripts/main.js", uuid: randomUUID(), version}],
      dependencies: [{module_name: "@minecraft/server", version: SCRIPT_API_VERSION}],
    }));
    writeFileSync(join(pack, "scripts/main.js"), script);
    writeFileSync(join(pack, "functions/tick.json"), JSON.stringify({values: ["spin"]}));
    writeFileSync(join(pack, "functions/spin.mcfunction"), "hang:spin\n".repeat(3));
    // The server that a hang stops cannot run the next case.
    for (const cases of [["ticks", "callbacks"], ["commands"]]) {
      const bds = await BedrockServer.start({behaviorPacks: [pack]});
      try {
        for (const source of cases) {
          const from = bds.log.length;
          bds.console(`scriptevent hang:${source}`);
          const spins = () => jsonLines<{source: string; tick: number}>(bds.log, "SPIN", from);
          await waitForLog(bds.log, () => spins().length === 3, 30_000, from);
          const ticks = new Set(spins().map(({tick}) => tick)).size;
          const hang = (line: string) => /\[Watchdog\] \d+ ms hang detected/.test(line);
          if (source === "ticks") {
            // The server answers again, so the watchdog has let all three ticks pass.
            await bds.waitTicks(5);
            expect({ticks, hang: bds.log.slice(from).some(hang)}).toEqual({ticks: 3, hang: false});
          } else {
            const line = await waitForLog(bds.log, hang, 10_000, from);
            console.log(`${source}: ${line}`);
            expect(ticks).toBe(1);
            expect(Number(/(\d+) ms hang/.exec(line)![1])).toBeGreaterThan(11_900);
          }
        }
      } finally { await bds.stop(); }
    }
  } finally { rmSync(pack, {recursive: true, force: true}); }
}, 180_000);
