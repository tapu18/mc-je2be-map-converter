import { describe, expect, it } from "vitest";
import { assessComparison, compareStates, unexpectedDiffs } from "./compare.ts";
import { currentJavaBlocks, javaBlockString, minimalBlockMapper, parseJavaBlock, normalizeBedrock, normalizeJava, wrapYaw } from "./normalize.ts";

describe("scenario normalize/compare", () => {
  it("fails missing or incomparable required observations while allowing investigative comparisons", () => {
    const j = { blocks: { "0,0,0": "minecraft:stone" } };
    const b = { blocks: { "0,0,0": { unmapped: "minecraft:stone" } } };
    expect(assessComparison(j, b).passed).toBe(true);
    expect(assessComparison(j, b, ["blocks"])).toMatchObject({ passed: false, completeMatch: false, required: { incomparable: 1 } });
    expect(assessComparison({}, {}, ["scores.t"])).toMatchObject({ passed: false, required: { missing: 1 } });
    expect(assessComparison({}, {}).completeMatch).toBe(false);
    expect(() => assessComparison({}, {}, [""])).toThrow();
    const absent = normalizeJava({ scores: ["t"] }, { scores: [] });
    expect(assessComparison(absent, absent, ["scores.t"]).passed).toBe(false);
  });
  it("narrows Bedrock candidates with waterlogging and lectern books observed outside the permutation (#695)", () => {
    const sign = ["minecraft:oak_sign[rotation=4,waterlogged=false]", "minecraft:oak_sign[rotation=4,waterlogged=true]"];
    const lectern = ["minecraft:lectern[facing=west,has_book=false,powered=false]", "minecraft:lectern[facing=west,has_book=true,powered=false]"];
    const mapper = (type: string) => type === "minecraft:standing_sign" ? sign : type === "minecraft:lectern" ? lectern : undefined;
    const observed = normalizeBedrock({ blocks: [] }, { blocks: [
      { pos: [0, 0, 0], type: "minecraft:standing_sign", states: {}, waterlogged: false },
      { pos: [1, 0, 0], type: "minecraft:lectern", states: {}, waterlogged: false, hasBook: true },
      { pos: [2, 0, 0], type: "minecraft:lectern", states: {} },
    ] }, mapper);
    expect(observed.blocks).toEqual({
      "0,0,0": sign[0],
      "1,0,0": lectern[1],
      "2,0,0": { unmapped: "minecraft:lectern", candidates: lectern },
    });
  });
  it("reports known differences separately from complete required matches", () => {
    const j = { scores: { t: { a: 1 } } }, b = { scores: { t: { a: 2 } } };
    expect(assessComparison(j, b, ["scores.t"], { "scores.t.a": "known difference" })).toMatchObject({ passed: true, completeMatch: false, required: { "known-difference": 1, matched: 0 } });
    expect(assessComparison(j, j, ["scores.t"])).toMatchObject({ passed: true, completeMatch: true, required: { matched: 1 } });
    expect(assessComparison(j, b, ["scores.t"])).toMatchObject({ passed: false, required: { different: 1 } });
  });
  const observe = { scores: ["t"], blocks: [{ from: [0, 0, 0] as [number, number, number] }], entityTags: ["p"] };

  it("normalizes both editions into the same shape", () => {
    const j = normalizeJava(observe, {
      scores: [{ objective: "t", scores: [{ participant: "#a", score: 3 }] }, { objective: "other", scores: [] }],
      blocks: [{ pos: [0, 0, 0], type: "minecraft:gold_block", states: {} }],
      entities: [{ type: "minecraft:pig", tags: ["q", "p"] }, { type: "minecraft:pig", tags: ["p", "q"] }, { type: "minecraft:cow", tags: ["x"] }],
    });
    const b = normalizeBedrock(observe, {
      scores: [{ objective: "t", scores: [{ participant: "#a", score: 3 }] }],
      blocks: [{ pos: [0, 0, 0], type: "minecraft:gold_block", states: {} }],
      entities: [{ type: "minecraft:pig", tags: ["p", "q"] }, { type: "minecraft:pig", tags: ["q", "p"] }],
    });
    expect(j).toEqual(b);
    expect(j.entities).toEqual({ "minecraft:pig p,q": 2 });
    expect(compareStates(j, b)).toEqual({ diffs: [], incomparable: [] });
  });

  it("counts Bedrock substitute and alias entity types as their Java types (#694)", () => {
    const tags = { entityTags: ["p"] };
    const j = normalizeJava(tags, { entities: [
      { type: "minecraft:marker", tags: ["p"] }, { type: "minecraft:end_crystal", tags: ["p"] }, { type: "minecraft:block_display", tags: ["p"] },
    ] });
    const b = normalizeBedrock(tags, { entities: [
      { type: "je2be:marker", tags: ["p"] }, { type: "minecraft:ender_crystal", tags: ["p"] }, { type: "je2be:block_display", tags: ["p"] },
    ] });
    expect(b.entities).toEqual({ "minecraft:marker p": 1, "minecraft:end_crystal p": 1, "minecraft:block_display p": 1 });
    expect(compareStates(j, b)).toEqual({ diffs: [], incomparable: [] });
  });

  it("reports differences, missing values, and unmapped blocks", () => {
    const j = normalizeJava(observe, {
      scores: [{ objective: "t", scores: [{ participant: "#a", score: 3 }, { participant: "#b", score: 1 }] }],
      blocks: [{ pos: [0, 0, 0], type: "minecraft:oak_stairs", states: { half: "top", facing: "east" } }],
      entities: [],
    });
    const b = normalizeBedrock(observe, {
      scores: [{ objective: "t", scores: [{ participant: "#a", score: 4 }] }],
      blocks: [{ pos: [0, 0, 0], type: "minecraft:oak_stairs", states: { weirdo_direction: 0 } }],
      entities: [{ type: "minecraft:pig", tags: ["p"] }],
    });
    const r = compareStates(j, b);
    expect(r.diffs).toEqual([
      { path: "scores.t.#a", java: 3, bedrock: 4 },
      { path: "scores.t.#b", java: 1, bedrock: undefined },
      { path: "entities.minecraft:pig p", java: undefined, bedrock: 1 },
    ]);
    expect(r.incomparable).toEqual(['blocks.0,0,0: minecraft:oak_stairs{"weirdo_direction":0}']);
    expect(unexpectedDiffs(r, { "scores.t.#b": "調査済み" }).map((d) => d.path)).toEqual(["scores.t.#a", "entities.minecraft:pig p"]);
  });

  it("compares effect presence, amplifier and remaining ticks independently", () => {
    const j = { entityEffects: { pig: {
      "minecraft:speed": { amplifier: 2, duration: 235 },
      "minecraft:resistance": { amplifier: 255, duration: 235 },
      "minecraft:village_hero": { amplifier: 0, duration: -1 },
      "minecraft:glowing": { amplifier: 0, duration: 395 },
    } } };
    const b = { entityEffects: { pig: {
      "minecraft:speed": { amplifier: 2, duration: 230 },
      "minecraft:resistance": { amplifier: 254, duration: 224 },
      "minecraft:village_hero": { amplifier: 0, duration: 1 },
      "minecraft:glowing": null,
    } } };
    expect(compareStates(j, b).diffs).toEqual([
      { path: "entityEffects.pig.minecraft:resistance.amplifier", java: 255, bedrock: 254 },
      { path: "entityEffects.pig.minecraft:resistance.duration", java: 235, bedrock: 224 },
      { path: "entityEffects.pig.minecraft:village_hero.duration", java: -1, bedrock: 1 },
      { path: "entityEffects.pig.minecraft:glowing", java: { amplifier: 0, duration: 395 }, bedrock: null },
    ]);
  });

  it("normalizes entity poses by unique tag and compares them with a float tolerance", () => {
    const observe = { entityPoses: ["a", "b", "gone"] };
    const raw = [
      { type: "minecraft:armor_stand", tags: ["a"], pos: [1.25, -60, 2.5], rot: [-30, 190] },
      { type: "minecraft:armor_stand", tags: ["b"], pos: [3, -60, 4], rot: [0, -45] },
    ];
    const j = normalizeJava(observe, { entities: raw });
    expect(j.entityPoses).toEqual({ a: { pos: [1.25, -60, 2.5], rot: [-30, -170] }, b: { pos: [3, -60, 4], rot: [0, -45] }, gone: null });
    expect(wrapYaw(180)).toBe(-180);
    const b = normalizeBedrock(observe, { entities: [
      { type: "minecraft:armor_stand", tags: ["a"], pos: [1.2549, -60, 2.5], rot: [0, -170.004] },
      { type: "minecraft:armor_stand", tags: ["b", "gone"], pos: [3, -60, 4.5], rot: [0, -45] },
    ] });
    expect(compareStates(j, b).diffs).toEqual([
      { path: "entityPoses.a.rot", java: [-30, -170], bedrock: [0, -170.004] },
      { path: "entityPoses.b.pos", java: [3, -60, 4], bedrock: [3, -60, 4.5] },
      { path: "entityPoses.gone", java: null, bedrock: { pos: [3, -60, 4.5], rot: [0, -45] } },
    ]);
    expect(compareStates({ entityPoses: { a: { pos: [0, 0, 0], rot: [0, 179.999] } } }, { entityPoses: { a: { pos: [0, 0, 0], rot: [0, -180] } } }).diffs).toEqual([]);
    expect(() => normalizeJava(observe, { entities: [...raw, raw[0]!] })).toThrow(/2 体/);
  });

  it("compares a compound storage root per key so one known difference cannot hide another", () => {
    const j = { storage: { "a:b": { trace: [1], executors: [1, 2] }, "a:list": [1] } };
    const b = { storage: { "a:b": { trace: [2], executors: [] }, "a:list": [2] } };
    expect(compareStates(j, b).diffs.map(d => d.path)).toEqual(["storage.a:b.executors", "storage.a:b.trace", "storage.a:list"]);
    const known = { "storage.a:b.executors": "known", "storage.a:list": "known" };
    expect(assessComparison(j, b, ["storage.a:b"], known)).toMatchObject({ passed: false, required: { different: 1 } });
    expect(assessComparison({ storage: { "a:b": { trace: [1], executors: [1] } } }, { storage: { "a:b": { trace: [1], executors: [] } } }, ["storage.a:b"], known))
      .toMatchObject({ passed: true, required: { "known-difference": 1 } });
  });

  it("splits a nested compound diff per key when a known difference names a key below it (#584)", () => {
    const j = { storage: { "a:b": { values: { kept: [1], known: [1], other: [1] } } } };
    const b = { storage: { "a:b": { values: { kept: [1], known: [2], other: [2] } } } };
    const known = { "storage.a:b.values.known": "known" };
    const result = assessComparison(j, b, ["storage.a:b"], known);
    expect(result.diffs.map(d => d.path)).toEqual(["storage.a:b.values.known", "storage.a:b.values.other"]);
    expect(unexpectedDiffs(result, known).map(d => d.path)).toEqual(["storage.a:b.values.other"]);
    expect(result).toMatchObject({ passed: false, required: { different: 1 } });
    const fixed = { storage: { "a:b": { values: { kept: [1], known: [2], other: [1] } } } };
    expect(assessComparison(j, fixed, ["storage.a:b"], known)).toMatchObject({ passed: true, required: { "known-difference": 1 } });
    // Without a nested known difference the compound stays one diff.
    expect(assessComparison(j, b).diffs.map(d => d.path)).toEqual(["storage.a:b.values"]);
  });

  it("fails a required storage value that BDS did not report (#509)", () => {
    const java = { storage: { "a:b": { accepted: 3 } } };
    for (const bedrock of [{}, { storage: {} }, { storage: { "a:b": {} } }]) {
      expect(assessComparison(java, bedrock, ["storage.a:b.accepted"])).toMatchObject({ passed: false, required: { missing: 1 } });
    }
    expect(assessComparison(java, { storage: { "a:b": { accepted: 3 } } }, ["storage.a:b.accepted"])).toMatchObject({ passed: true, required: { matched: 1 } });
  });

  it("compares player fields separately and requires a missing player observation", () => {
    const p = {inventory: {"minecraft:diamond": 5}, level: 3, points: 2, spawn: null};
    const java = {players: {Probe: p}, worldSpawn: [1, 2, 3] as [number, number, number]};
    const bedrock = {players: {Probe: {...p, level: 4, inventory: {"minecraft:diamond": 3}}}, worldSpawn: [1, 3, 3] as [number, number, number]};
    expect(compareStates(java, bedrock).diffs.map(d => d.path)).toEqual(["players.Probe.inventory", "players.Probe.level", "worldSpawn"]);
    expect(assessComparison(java, bedrock, ["players.Probe"], {"players.Probe.level": "known"}).passed).toBe(false);
    expect(assessComparison(java, {}, ["players.Probe"]).required.missing).toBe(1);
  });

  it("compares the required states of an ambiguous Bedrock block and names what it assumed and could not compare", () => {
    // Geyser: BE の床レバー up_north_south は open_bit だけでは Java の向きと電源を一意に決められない
    const lever = (facing: string, powered: boolean) => `minecraft:lever[face=floor,facing=${facing},powered=${powered}]`;
    const pos = "4,-57,10";
    const javaLever = (powered: boolean) => ({ blocks: { [pos]: lever("north", powered) } });
    const bedrockLever = (open: boolean) => ({ blocks: { [pos]: {
      unmapped: `minecraft:lever{"lever_direction":"up_north_south","open_bit":${open}}`,
      candidates: open ? [lever("north", true), lever("south", false)] : [lever("north", false), lever("south", true)],
    } } });
    const required = [`blocks.${pos}.powered`];
    const same = assessComparison(javaLever(true), bedrockLever(true), required);
    expect(same).toMatchObject({ passed: true, completeMatch: false, diffs: [], required: { matched: 1 } });
    expect(same.checks).toEqual([{ path: required[0], status: "matched", assumed: ["facing"] }]);
    expect(same.incomparable).toEqual([`blocks.${pos}: minecraft:lever{"lever_direction":"up_north_south","open_bit":true} (not comparable: facing,powered)`]);
    const off = assessComparison(javaLever(true), bedrockLever(false), required);
    expect(off).toMatchObject({ passed: false, required: { different: 1 }, incomparable: [] });
    expect(off.diffs.map((d) => d.path)).toEqual([`blocks.${pos}`]);
    // 必須でない状態の違いも差分にする
    expect(assessComparison({ blocks: { [pos]: lever("east", true) } }, bedrockLever(true), required)).toMatchObject({ passed: false, required: { different: 1 } });
    // 必須の状態だけが違う候補が残れば比較不能（扉の powered は BE に現れない）
    const door = (powered: boolean) => `minecraft:iron_door[facing=east,half=lower,hinge=left,open=false,powered=${powered}]`;
    const javaDoor = { blocks: { [pos]: door(false) } };
    const bedrockDoor = { blocks: { [pos]: { unmapped: "minecraft:iron_door{}", candidates: [door(false), door(true)] } } };
    expect(assessComparison(javaDoor, bedrockDoor, [`blocks.${pos}.half`, `blocks.${pos}.open`]).checks).toEqual([
      { path: `blocks.${pos}.half`, status: "matched" }, { path: `blocks.${pos}.open`, status: "matched" },
    ]);
    expect(assessComparison(javaDoor, bedrockDoor, [`blocks.${pos}.powered`])).toMatchObject({ passed: false, required: { incomparable: 1 } });
    // Java の状態が候補になくても、候補がそろって一致する状態は一致とし、違う状態だけを different にする（#695）
    const openDoor = { blocks: { [pos]: door(false).replace("open=false", "open=true") } };
    const opened = assessComparison(openDoor, bedrockDoor, [`blocks.${pos}.half`, `blocks.${pos}.open`]);
    expect(opened).toMatchObject({ passed: false, required: { matched: 1, different: 1 } });
    expect(opened.checks.map(({ status }) => status)).toEqual(["matched", "different"]);
    expect(assessComparison(javaLever(true), { blocks: { [pos]: lever("south", true) } }, required)).toMatchObject({ required: { matched: 1 } });
    expect(assessComparison(javaLever(true), { blocks: { [pos]: "minecraft:stone" } }, required)).toMatchObject({ required: { missing: 1 } });
    expect(assessComparison(javaLever(true), { blocks: { [pos]: { unmapped: "x" } } }, required)).toMatchObject({ required: { incomparable: 1 } });
    expect(normalizeBedrock({ blocks: [{ from: [4, -57, 10] }] }, { blocks: [{ pos: [4, -57, 10], type: "minecraft:lever", states: { open_bit: true } }] },
      () => [lever("north", true)]).blocks).toEqual({ [pos]: { unmapped: 'minecraft:lever{"open_bit":true}', candidates: [lever("north", true)] } });
  });

  it("compares a block recorded under its old name with the current name only (#1448)", () => {
    const recorded = (block: string) => currentJavaBlocks({ blocks: { "1,2,3": block, "4,5,6": "minecraft:stone" } });
    const bedrock = { blocks: { "1,2,3": "minecraft:iron_chain[axis=x,waterlogged=false]", "4,5,6": "minecraft:stone" } };
    expect(assessComparison(recorded("minecraft:chain[axis=x,waterlogged=false]"), bedrock, ["blocks"])).toMatchObject({ passed: true, completeMatch: true });
    // 名前のほかの違いは差分のまま残る
    for (const other of ["minecraft:chain[axis=y,waterlogged=false]", "minecraft:iron_bars", "minecraft:chain_command_block[conditional=false,facing=up]"]) {
      expect(assessComparison(recorded(other), bedrock, ["blocks"]).diffs.map(({ path }) => path), other).toEqual(["blocks.1,2,3"]);
    }
    expect(currentJavaBlocks({ scores: {} })).toEqual({ scores: {} });
  });

  it("formats Java block states in a stable order", () => {
    expect(parseJavaBlock("minecraft:lever[face=floor,powered=true]")).toEqual({ id: "minecraft:lever", states: { face: "floor", powered: "true" } });
    expect(parseJavaBlock("minecraft:stone")).toEqual({ id: "minecraft:stone", states: {} });
    expect(javaBlockString("minecraft:oak_stairs", { half: "top", facing: "east" })).toBe("minecraft:oak_stairs[facing=east,half=top]");
    expect(minimalBlockMapper("minecraft:stone", {})).toBeUndefined();
    expect(minimalBlockMapper("minecraft:gold_block", {})).toBe("minecraft:gold_block");
  });
});
