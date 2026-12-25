// #1514: BedrockServer.start は tickingArea の全チャンクを待つ。1つでも読めていないと fill は黙って何も置かない（#1336）。
import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { SCRIPT_API_VERSION } from "@je2be/converter";
import { BedrockServer, createDataPack, paths } from "./index.ts";

const once = async (bds: BedrockServer, command: string) => expect(await bds.exec(command), command).toMatchObject({ ok: true, result: { successCount: 1 } });

it.each([[[0, 0, 63, 63]], [[-16, 0, 31, 31]], [[5, 3, 70, 40]]] as [[number, number, number, number]][])("fills %j at once after start and restart", async (area) => {
  const [x0, z0, x1, z1] = area;
  let bds = await BedrockServer.start({ tickingArea: area });
  try {
    await once(bds, `fill ${x1 - 3} -50 ${z1 - 3} ${x1} -50 ${z1} stone`);
    await once(bds, `fill ${x0} -49 ${z0} ${x1} -49 ${z1} stone`);
    bds = await bds.restart();
    await once(bds, `fill ${x0} -48 ${z0} ${x1} -48 ${z1} stone`);
  } finally { await bds.stop(); }
});

it("waits for the chunks that load later than the corner", async () => {
  const root = mkdtempSync(join(tmpdir(), "je2be-ticking-area-"));
  const pack = createDataPack();
  try {
    // The saved je2be area holds only the corner, so start() cannot add its own. The pack loads the rest later.
    const manifestPath = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.modules.push({ type: "script", language: "javascript", entry: "scripts/main.js", uuid: randomUUID(), version: [0, 1, 0] });
    manifest.dependencies = [{ module_name: "@minecraft/server", version: SCRIPT_API_VERSION }];
    writeFileSync(manifestPath, JSON.stringify(manifest));
    mkdirSync(join(pack, "scripts"));
    writeFileSync(join(pack, "scripts/main.js"), `import { system, world } from "@minecraft/server";
system.runTimeout(() => world.getDimension("overworld").runCommand("tickingarea add 0 0 0 63 0 63 late"), 60);`);
    const world = join(root, "world");
    await (await BedrockServer.start({ tickingArea: [0, 0, 15, 15] })).stop();
    cpSync(join(paths.bedrockServer, "worlds/je2be-test"), world, { recursive: true });
    const bds = await BedrockServer.start({ world, behaviorPacks: [pack] });
    try { await once(bds, "fill 0 -50 0 63 -50 63 stone"); } finally { await bds.stop(); }
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(pack, { recursive: true, force: true });
  }
});
