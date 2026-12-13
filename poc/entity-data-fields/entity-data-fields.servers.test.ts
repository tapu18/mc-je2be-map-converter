import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { BedrockServer } from "@je2be/bridge";
import { jsonLines } from "../../packages/bridge/src/poc-kit.ts";

const here = dirname(fileURLToPath(import.meta.url));
type Row = Record<string, any>;
// #892. Which Java NBT fields have a Bedrock state a script can change. JE2BE_FIELDS_RECORD=1 rewrites results.json;
// JE2BE_FIELDS_DESPAWN=1 also waits five minutes for a dropped item to despawn.
it("measures the Bedrock state behind Health, Invulnerable, Owner, Age and PickupDelay", async () => {
  const pack = mkdtempSync(join(tmpdir(), "je2be-fields-"));
  try {
    cpSync(join(here, "pack"), pack, { recursive: true });
    await build({ entryPoints: [join(here, "probe.ts")], outfile: join(pack, "scripts/main.js"), bundle: true, format: "esm", external: ["@minecraft/server", "@minecraft/server-gametest"] });
    const bds = await BedrockServer.start({ behaviorPacks: [pack], betaApis: true, tickingArea: [0, 0, 31, 31] });
    try {
      if (process.env.JE2BE_FIELDS_DESPAWN) bds.console("scriptevent probe:fields despawn");
      bds.console("scriptevent probe:fields start");
      await bds.waitForLog(line => line.includes("FIELD_DONE") || line.includes("FIELD_ERROR"), 240_000, "field probe");
      if (process.env.JE2BE_FIELDS_DESPAWN) await bds.waitForLog(line => line.includes("FIELD_DESPAWN_DONE"), 400_000, "item despawn");
      const rows = jsonLines<Row>(bds.log, "FIELD_ROW");
      if (process.env.JE2BE_FIELDS_RECORD) writeFileSync(join(here, "results.json"), "[\n" + rows.map(row => JSON.stringify(row)).join(",\n") + "\n]\n");
      expect(bds.log.filter(line => line.includes("FIELD_ERROR"))).toEqual([]);
      const of = (kind: string, type?: string) => rows.filter(row => row.kind === kind && (type === undefined || row.type === type));
      for (const type of ["villager_v2", "wolf", "iron_golem"]) {
        const [row] = of("health", type);
        expect(row!["set 7.3"], type).toEqual([true, Math.fround(7.3)]);
        expect(row!["set max+10"][0], type).toContain("ArgumentOutOfBoundsError");
        expect(row!.after[0], `${type} stays at 0 while it dies`).toBe(0);
        expect(row!.after.at(-1), type).toBe("removed");
      }
      expect(of("health").filter(row => !row.has).map(row => row.type)).toEqual(["minecart", "arrow", "ender_crystal"]);
      expect(of("player health")[0]).toMatchObject({ set: true, read: 7.5 });
      // Canceling entityHurt protects a mob, also from kill. Other types raise no event to cancel.
      for (const row of of("hurt", "cow")) {
        if (row.guard) expect(row.after, row.action).toBe(row.before);
        else expect(row.after, row.action).toBeLessThan(row.before);
        expect(row.events.length, row.action).toBeGreaterThan(0);
      }
      for (const type of ["minecart", "chest_minecart", "boat", "ender_crystal"]) {
        expect(of("hurt", type).flatMap(row => row.events), type).toEqual([]);
        expect(of("hurt", type).filter(row => row.action === "kill").map(row => row.after), type).toEqual(["removed", "removed"]);
      }
      for (const type of ["arrow", "snowball"]) {
        expect(of("owner", type)[0]).toMatchObject({ initial: null, mob: "minecraft:pig", player: "minecraft:player", self: `minecraft:${type}`, clear: null });
      }
      for (const type of ["wolf", "cat", "parrot"]) {
        expect(of("tame", type)[0]).toMatchObject({ event: true, withoutOwner: { tamed: [false] }, tame: true, immediate: { tameable: true }, later: { tamed: true } });
      }
      const [free, blocked] = of("pickup");
      expect(free).toMatchObject({ gone: true });
      expect(free!.ticks).toBeLessThan(10);
      expect(blocked).toMatchObject({ gone: true });
      expect(blocked!.ticks).toBeGreaterThanOrEqual(60);
      for (const row of of("baby")) expect(row).toMatchObject({ event: true, baby: true });
      for (const row of of("despawn")) expect(row.ticks).toBe(6000);
    } finally { await bds.stop(); }
  } finally { rmSync(pack, { recursive: true, force: true }); }
}, 700_000);
