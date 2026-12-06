import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConvertReport } from "@je2be/converter";
import { expect, test } from "vitest";
import type { NormalizedState, Vec3 } from "../scenario/types.ts";
import { circuitBays, circuitMap, circuitSection } from "./circuits.ts";
import { runRepresentativeMap } from "./run.ts";
import { assertBedrockBaseline } from "./bedrock-baseline.ts";

const iron = "minecraft:iron_block";
const air = "minecraft:air";
const dark = "minecraft:redstone_lamp[lit=false]";
const lit = "minecraft:redstone_lamp[lit=true]";
type Reading = { id: string; state: NormalizedState };

test("representative circuits record Java and exercise the converted BDS world", async () => {
  expect(circuitSection.commandBlocks).toHaveLength(73);
  expect(Object.values(circuitSection.datapack!.functions).flat()).toHaveLength(28);

  const temp = mkdtempSync(join(tmpdir(), "je2be-circuits-"));
  try {
    const output = join(temp, "circuits");
    const result = await runRepresentativeMap(circuitMap, output);
    const actual = readFileSync(join(output, "java.json"), "utf8");
    const [{ checkpoints }] = JSON.parse(actual) as [{ checkpoints: Reading[] }];
    const javaById = new Map(checkpoints.map(({ id, state }) => [id, state]));
    expect(javaById.get("entrance")?.scores?.repr_stage?.stage).toBe(2);

    expect(result.sections).toHaveLength(1);
    const bedrock = result.sections[0]!;
    if (!("checkpoints" in bedrock)) throw new Error(JSON.stringify(bedrock));
    expect(bedrock.checkpoints.map(({ id }) => id)).toEqual(checkpoints.map(({ id }) => id));
    const bedrockById = new Map(bedrock.checkpoints.map(({ id, state }) => [id, state]));

    const report = JSON.parse(readFileSync(join(output, "bedrock-world.report.json"), "utf8")) as ConvertReport;
    if (!report.commands) throw new Error("Missing command rewrite report");
    const chains = new Map(report.commands.chains.map((chain) => [chain.head.pos.join(","), chain]));
    for (const bay of circuitBays) {
      const j = (step: string) => javaById.get(`${bay.id}-${step}`)!;
      const b = (step: string) => bedrockById.get(`${bay.id}-${step}`)!;
      const scores = (state: NormalizedState) => state.scores?.[bay.objective];
      const blocks = (state: NormalizedState, positions: Vec3[]) => positions.map((pos) => state.blocks?.[pos.join(",")]);
      const gate = (step: string) => blocks(j(step), [bay.gate, bay.top]);
      const successLamps = bay.lamps.map((_, index) => index === bay.correct ? lit : dark);

      // #420 owns full-world agreement. Compare the chains and circuits that can run on both editions.
      for (const [edition, read] of [["java", j], ["bedrock", b]] as const) {
        const where = (step: string) => `${edition} ${bay.id}-${step}`;
        expect(scores(read("initial"))).toEqual({ attempted: 0, cleared: 0, pulses: 0 });
        expect(blocks(read("initial"), [bay.ready])).toEqual(["minecraft:light_gray_wool"]);
        expect(scores(read("empty"))).toEqual({ attempted: 1, cleared: 0, pulses: 0 });
        expect(read("empty").entities).toEqual({});
        expect(scores(read("loaded"))).toEqual({ attempted: 0, cleared: 0, pulses: 0 });
        expect(read("loaded").entities).toEqual({ [`minecraft:armor_stand ${bay.tag}`]: 1 });
        expect(blocks(read("loaded"), [bay.ready])).toEqual(["minecraft:yellow_wool"]);
        expect(scores(read("cleared"))).toEqual({ attempted: 1, cleared: 1, pulses: 0 });
        expect(read("cleared").entities).toEqual({});
        expect(scores(read("powered"))?.pulses).toBeGreaterThan(0);
        const stopped = scores(read("stopped"))?.pulses;
        expect(stopped).toBeGreaterThanOrEqual(scores(read("powered"))!.pulses!);
        expect(scores(read("signal-right"))?.pulses).toBe(stopped);
        expect(scores(read("repeated"))?.pulses).toBe(stopped);
        // ランプとコマンドの成否を一緒に比べ、失敗時にどちらが欠けたかを残す (#522)
        const signal = (step: string) => ({
          lamps: blocks(read(step), bay.lamps),
          signal: bay.handles.map((holder) => read(step).scores?.repr_signal?.[holder]),
        });
        expect(signal("signal-wrong"), where("signal-wrong")).toEqual({ lamps: [dark, dark], signal: [0, 0] });
        expect(signal("signal-right"), where("signal-right")).toEqual({
          lamps: successLamps,
          signal: bay.handles.map((_, index) => index === bay.correct ? 1 : 0),
        });
      }
      expect(j("repeated")).toEqual(j("signal-right"));
      for (const step of ["initial", "signal-wrong", "empty", "loaded", "cleared", "powered", "stopped"]) {
        expect(gate(step)).toEqual([iron, iron]);
      }
      expect(gate("signal-right")).toEqual([air, air]);
      for (const lamp of bay.lamps) {
        const [x, y, z] = lamp;
        expect(chains.get(`${x},${y},${z - 2}`)).toMatchObject({ status: "native" });
      }
      const [x, y, z] = bay.buttons[1]!.pos;
      expect(chains.get(`${x},${y},${z - 1}`)).toMatchObject({ status: "runtime", deferred: true });
    }

    const exit = javaById.get("exit")!;
    expect(exit.scores?.repr_stage?.stage).toBe(3);
    expect(exit.blocks).toEqual({ "7,-58,60": "minecraft:gold_block", "5,-57,60": air });
    expect(actual).toBe(readFileSync(new URL("./circuits.java.json", import.meta.url), "utf8"));
    const matched = bedrock.checkpoints.filter(({ comparison }) => comparison.passed).length;
    assertBedrockBaseline(bedrock);
    console.log(`representative-map circuits: ${bedrock.status}, ${matched}/${checkpoints.length} checkpoints, ${result.elapsedMs} ms`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
