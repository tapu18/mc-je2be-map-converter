import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { NormalizedState } from "../scenario/types.ts";
import { advancementMap, advancementSection, representativeMap } from "./advancements.ts";
import { runRepresentativeMap } from "./run.ts";
import { assertBedrockBaseline } from "./bedrock-baseline.ts";

test("advancement station records real triggers, repeat grants, and consumed interaction NBT", async () => {
  expect(advancementSection.commandBlocks).toHaveLength(3);
  expect(Object.values(advancementSection.datapack!.functions).reduce((n, lines) => n + lines.length, 0)).toBe(47);
  const bounds = advancementSection.bounds;
  for (const section of representativeMap.sections.slice(0, -1)) {
    expect(bounds.from.every((v, i) => v <= section.bounds.to[i]! && bounds.to[i]! >= section.bounds.from[i]!), section.id).toBe(false);
  }
  const temp = mkdtempSync(join(tmpdir(), "je2be-repr-advancements-"));
  try {
    const output = join(temp, "map");
    const result = await runRepresentativeMap(advancementMap, output);
    const actual = readFileSync(join(output, "java.json"), "utf8");
    const [{checkpoints}] = JSON.parse(actual) as [{checkpoints: {id: string; state: NormalizedState}[]}];
    const states = new Map(checkpoints.map(c => [c.id, c.state]));
    const score = (id: string) => states.get(id)!.scores!.repr_adv!;
    expect(score("initial")).toEqual({flag: 0, rewards: 0, inventory: 0, using: 0, location: 0, consume: 0, click: 0, interaction: 0, attack: 0});
    expect(score("granted")).toMatchObject({flag: 1, rewards: 1});
    expect(states.get("grant-repeat")).toEqual(states.get("granted"));
    expect(score("revoked")).toMatchObject({flag: 0, rewards: 1});
    expect(score("regranted")).toMatchObject({flag: 1, rewards: 2});
    for (const id of ["wrong-inventory", "wrong-use", "wrong-consume", "outside-location", "wrong-target"]) {
      expect(score(id)).toEqual(score("regranted"));
      expect(states.get(id)!.scores!.repr_stage!.stage).toBe(5);
    }
    for (const id of ["inventory", "using", "location", "consume"]) expect(score(id)[id], id).toBe(1);
    expect(score("interaction")).toMatchObject({interaction: 1, attack: 0, click: 0});
    expect(states.get("interaction-cleared")).toEqual(states.get("interaction"));
    expect(score("attack")).toMatchObject({interaction: 1, attack: 1});
    expect(states.get("attack-cleared")).toEqual(states.get("attack"));
    expect(states.get("completed-repeat")).toEqual(states.get("attack"));
    expect(states.get("exit")!.scores!.repr_stage!.stage).toBe(6);
    expect(states.get("exit")!.blocks).toEqual({"17,-57,30": "minecraft:air", "17,-56,30": "minecraft:air", "17,-58,31": "minecraft:gold_block"});
    const golden = new URL("./advancements.java.json", import.meta.url);
    if (process.env.JE2BE_RECORD === "1") writeFileSync(golden, actual);
    expect(actual).toBe(readFileSync(golden, "utf8"));
    const bedrock = result.sections[0]!;
    if (!("checkpoints" in bedrock)) throw new Error(JSON.stringify(bedrock));
    expect(bedrock.checkpoints.map(c => c.id)).toEqual(checkpoints.map(c => c.id));
    // #577: the converted button chains must select the station player and preserve grant/revoke rewards.
    for (const id of ["granted", "grant-repeat", "revoked", "regranted"]) {
      const actual = bedrock.checkpoints.find(c => c.id === id)!.state.scores!.repr_adv!;
      expect({flag: actual.flag, rewards: actual.rewards}, id).toEqual({flag: score(id).flag, rewards: score(id).rewards});
    }
    // #732: the injected attributed click updates interaction NBT, the tick function consumes it once, and finish opens the exit.
    const be = (id: string) => bedrock.checkpoints.find(c => c.id === id)!.state;
    expect(be("wrong-target").scores!.repr_adv).toMatchObject({click: 0, interaction: 0, attack: 0});
    expect(be("interaction").scores!.repr_adv).toMatchObject({click: 1, interaction: 1, attack: 0});
    for (const id of ["interaction-cleared", "attack", "attack-cleared", "completed-repeat"]) expect(be(id).scores!.repr_adv!.interaction, id).toBe(1);
    for (const id of ["attack-cleared", "completed-repeat", "exit"]) expect(be(id).scores!.repr_adv!.attack, id).toBe(1);
    expect(be("exit").scores!.repr_stage!.stage).toBe(6);
    expect(be("exit").blocks).toEqual(states.get("exit")!.blocks);
    if (process.env.JE2BE_RECORD === "1") writeFileSync(new URL("./advancements.bedrock.json", import.meta.url), JSON.stringify({
      status: bedrock.status,
      inputPending: "アイテム使用・消費と interaction への攻撃は GameTest のプレイヤーで入力する。GameTest の右クリックは playerInteractWithEntity を発火しない（#490/#491）ため、#409 の決定どおり帰属付き入力をランタイムのクリック処理へ注入して検証する（#732）。通常クライアントでの playerInteractWithEntity 到達確認のみ #421 へ引継ぎ。",
      checkpoints: bedrock.checkpoints.map(({id, state, comparison}) => ({id, state, passed: comparison.passed,
        differences: comparison.diffs.map(d => d.path), incomplete: comparison.checks.filter(c => c.status === "missing" || c.status === "incomparable")})),
    }, null, 2) + "\n");
    assertBedrockBaseline(bedrock);
    console.log(`advancements BDS: ${bedrock.status}`);
  } finally { rmSync(temp, {recursive: true, force: true}); }
});
