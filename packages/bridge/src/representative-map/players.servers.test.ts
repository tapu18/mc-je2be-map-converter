import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { NormalizedState } from "../scenario/types.ts";
import { playerMap, playerName, playerRooms, representativeMap } from "./players.ts";
import { runRepresentativeMap } from "./run.ts";
import { assertBedrockBaseline } from "./bedrock-baseline.ts";

test("representative player stations record equipment, key use, effects, modes, spawn and trigger", async () => {
  const bounds = playerMap.sections[0]!.bounds;
  for (const section of representativeMap.sections.slice(0, -1)) {
    expect(bounds.from.every((v, i) => v <= section.bounds.to[i]! && bounds.to[i]! >= section.bounds.from[i]!), section.id).toBe(false);
  }
  expect(playerMap.sections[0]!.commandBlocks).toHaveLength(19);
  expect(Object.values(playerMap.sections[0]!.datapack!.functions).reduce((n, lines) => n + lines.length, 0)).toBe(84);
  const temporary = mkdtempSync(join(tmpdir(), "je2be-repr-players-"));
  try {
    const output = join(temporary, "map");
    const result = await runRepresentativeMap(playerMap, output);
    const actual = readFileSync(join(output, "java.json"), "utf8");
    const [{checkpoints}] = JSON.parse(actual) as [{checkpoints: {id: string; state: NormalizedState}[]}];
    const byId = new Map(checkpoints.map(c => [c.id, c.state]));
    for (const [index, room] of playerRooms.entries()) {
      const state = (id: string) => byId.get(`${room.phase}-${id}`)!;
      const equipped = state("equipped");
      expect(equipped.players![playerName]).toMatchObject({
        gameMode: "Adventure", spawn: room.spawn,
        slots: expect.arrayContaining([
          {slot: 0, id: "minecraft:iron_sword", count: 1, name: room.name, lore: [room.lore]},
          {slot: 1, id: room.key, count: 2, name: "", lore: []},
        ]),
      });
      expect(equipped.entityEffects!.repr_player_actor!["minecraft:speed"]).toEqual({amplifier: index, duration: -1});
      expect(state("early").scores!.repr_player![room.phase]).toBe(0);
      expect(state("equip-repeat")).toEqual(equipped);
      expect(state("reset").players![playerName]).toMatchObject({inventory: {}, slots: [], gameMode: "Survival"});
      expect(state("reset").entityEffects!.repr_player_actor!["minecraft:speed"]).toBeNull();
      expect(state("reequipped")).toEqual(equipped);
      expect(state("used").players![playerName]!.slots).toContainEqual({slot: 1, id: room.key, count: 1, name: "", lore: []});
      expect(state("used").players![playerName]!.inventory["minecraft:stone"]).toBe(3);
      expect(state("use-repeat")).toEqual(state("used"));
      expect(state("restored").players![playerName]!.gameMode).toBe("Survival");
      expect(state("restored").entityEffects!.repr_player_actor!["minecraft:speed"]).toBeNull();
      expect(state("complete").scores!.repr_player![room.phase]).toBe(4);
      expect(state("complete").blocks![room.gate.join(",")]).toBe("minecraft:air");
      expect(state("complete").blocks![`${room.gate[0]},${room.gate[1] + 1},${room.gate[2]}`]).toBe("minecraft:air");
      expect(state("repeat")).toEqual(state("complete"));
    }
    const exit = byId.get("exit")!;
    expect(exit.scores!.repr_stage).toEqual({stage: 5});
    expect(exit.blocks!["38,-58,49"]).toBe("minecraft:gold_block");
    const golden = new URL("./players.java.json", import.meta.url);
    if (process.env.JE2BE_RECORD === "1") writeFileSync(golden, actual);
    expect(actual).toBe(readFileSync(golden, "utf8"));
    const bedrock = result.sections[0]!;
    if (!("checkpoints" in bedrock)) throw new Error(JSON.stringify(bedrock));
    expect(bedrock.checkpoints[0]!.comparison.passed).toBe(true);
    // Keep every measured difference visible; bedrock-baseline.json guards the matched checkpoints (#699).
    if (process.env.JE2BE_RECORD === "1") writeFileSync(new URL("./players.bedrock.json", import.meta.url), JSON.stringify({
      status: bedrock.status,
      inputStatus: "プレイヤーが入力する trigger は、変換後の入口 /je2be:trigger を GameTest のプレイヤー本人の runCommand で実行する (#724)。実クライアントのチャット入力と title/tellraw/sidebar の表示確認は #421。",
      checkpoints: bedrock.checkpoints.map(({id, state, comparison}) => ({id, state, passed: comparison.passed,
        differences: comparison.diffs.map(d => d.path),
        incomplete: comparison.checks.filter(c => c.status === "missing" || c.status === "incomparable"),
      })),
    }, null, 2) + "\n");
    assertBedrockBaseline(bedrock);
    console.log(`players BDS: ${bedrock.status}; ${result.elapsedMs} ms`);
  } finally { rmSync(temporary, {recursive: true, force: true}); }
});
