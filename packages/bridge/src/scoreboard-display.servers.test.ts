// #386: compare saved Java display slots with BDS's actual scoreboard state.
import { join } from "node:path";
import { expect, it } from "vitest";
import { nbtToPlain, rewriteCommand } from "@je2be/core";
import { loadRewriteContext, readGzipNbt } from "@je2be/converter";
import { BedrockServer, JavaServer, checkJavaSyntax, rewriteResources } from "./index.ts";

it("compares scoreboard display settings with Java and rejects Java-only settings (#386)", async () => {
  const ctx = loadRewriteContext(await rewriteResources(), "snbt");
  const java = await JavaServer.start();
  let bds: BedrockServer | undefined;
  let javaStopped = false;
  try {
    await java.exec("scoreboard objectives add display dummy");
    await java.exec("scoreboard objectives add other dummy");
    await java.exec("scoreboard players set probe display 17");
    bds = await BedrockServer.start();
    for (const command of ["scoreboard objectives add display dummy", "scoreboard objectives add other dummy", "scoreboard players set probe display 17"]) {
      expect(await bds.exec(command)).toMatchObject({ ok: true, result: { successCount: 1 } });
    }
    const saved = async () => {
      await java.exec("save-all flush");
      return nbtToPlain(readGzipNbt(join(java.worldDirectory, "data/minecraft/scoreboard.dat"))) as { data: { DisplaySlots?: Record<string, string>; PlayerScores: { Objective: string; Score: number; Name: string }[] } };
    };
    for (const slot of ["sidebar", "list", "below_name"]) {
      for (const objective of ["display", "other", undefined]) {
        const command = `scoreboard objectives setdisplay ${slot}${objective ? ` ${objective}` : ""}`;
        const rewritten = rewriteCommand(command, ctx);
        expect("command" in rewritten, command).toBe(true);
        if (!("command" in rewritten)) throw new Error(command);
        expect(await java.exec(command), command).toContain("display slot");
        expect(await bds.exec(rewritten.command), command).toMatchObject({ ok: true, result: { successCount: 1 } });
        const data = (await saved()).data;
        const expected = Object.fromEntries(Object.entries({ List: "list", Sidebar: "sidebar", BelowName: "below_name" }).map(([be, je]) => [be, data.DisplaySlots?.[je] ?? null]));
        expect(await bds.request("scoreboardDisplay"), command).toMatchObject({ ok: true, result: expected });
        const expectedScores = data.PlayerScores.filter(score => score.Objective === "display").map(score => ({ participant: score.Name, score: score.Score }));
        expect(await bds.request("scores")).toMatchObject({ ok: true, result: expect.arrayContaining([
          { objective: "display", scores: expectedScores.map(score => ({ ...score, type: "FakePlayer" })) },
        ]) });
      }
    }
    const colors = ["black", "dark_blue", "dark_green", "dark_aqua", "dark_red", "dark_purple", "gold", "gray", "dark_gray", "blue", "green", "aqua", "red", "light_purple", "yellow", "white"];
    for (const color of colors) {
      const slot = `sidebar.team.${color}`;
      const command = `scoreboard objectives setdisplay ${slot} display`;
      expect(await java.exec(command)).toContain("display slot");
      expect((await saved()).data.DisplaySlots?.[slot]).toBe("display");
      expect(rewriteCommand(command, ctx)).toMatchObject({ status: "unsupported" });
      expect(await bds.exec(command)).toMatchObject({ ok: false, error: expect.stringContaining("Syntax error") });
      const clear = `scoreboard objectives setdisplay ${slot}`;
      expect(await java.exec(clear)).toContain("display slot");
      expect((await saved()).data.DisplaySlots?.[slot]).toBeUndefined();
      expect(rewriteCommand(clear, ctx)).toMatchObject({ status: "unsupported" });
      expect(await bds.exec(clear)).toMatchObject({ ok: false, error: expect.stringContaining("Syntax error") });
    }
    const javaOnly = [
      "scoreboard objectives modify display displayname 'Changed'",
      "scoreboard objectives modify display displayautoupdate false",
      "scoreboard objectives modify display rendertype hearts",
      "scoreboard objectives modify display rendertype integer",
      "scoreboard objectives modify display numberformat blank",
      "scoreboard objectives modify display numberformat fixed 'Fixed'",
      "scoreboard objectives modify display numberformat styled {color:'red'}",
      "scoreboard objectives modify display numberformat",
      "scoreboard players display name probe display 'Alias'",
      "scoreboard players display name probe display",
      "scoreboard players display numberformat probe display blank",
      "scoreboard players display numberformat probe display fixed 'Fixed'",
      "scoreboard players display numberformat probe display styled {color:'red'}",
      "scoreboard players display numberformat probe display",
      "scoreboard players enable @a trigger_probe",
    ];

    await java.exec("scoreboard objectives add trigger_probe trigger");
    for (const command of javaOnly) {
      const result = await java.exec(command);
      expect(result, command).not.toContain("Unknown scoreboard objective");
      expect(rewriteCommand(command, ctx), command).toMatchObject({ status: "unsupported" });
      expect(await bds.exec(command), command).toMatchObject({ ok: false, error: expect.stringContaining("Syntax error") });
      // The reported fallback is omission: these rejected settings leave the BE numeric score intact.
      expect(await bds.request("scores"), command).toMatchObject({ok: true, result: expect.arrayContaining([
        {objective: "display", scores: [{participant: "probe", score: 17, type: "FakePlayer"}]},
      ])});
    }
    // Command syntax failure is distinct from an execution failure for an unknown objective.
    expect(await bds.exec("scoreboard objectives setdisplay sidebar missing_objective")).toMatchObject({ ok: true, result: { successCount: 0 } });
    expect(await java.exec("scoreboard objectives setdisplay sidebar missing_objective")).toContain("Unknown scoreboard objective");
    await java.stop();
    javaStopped = true;
    expect((await checkJavaSyntax(javaOnly)).filter(r => !r.ok)).toEqual([]);
  } finally {
    await bds?.stop();
    if (!javaStopped) await java.stop();
  }
});
