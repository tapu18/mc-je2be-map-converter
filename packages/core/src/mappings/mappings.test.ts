import { describe, expect, it } from "vitest";
import { blockStateKey, MappingLookup, type MappingTables } from "./mappings.ts";

function tables(): MappingTables {
  return {
    schemaVersion: 1,
    source: { repository: "test", revision: "test", javaVersion: "test", bedrockVersion: "test", sha256: {} },
    blocks: [
      ...["false", "true"].map((waterlogged) => ({
        java: { id: "minecraft:oak_stairs", states: { facing: "east", half: "top", waterlogged } },
        bedrock: { id: "minecraft:oak_stairs", states: { weirdo_direction: 0, upside_down_bit: true } },
      })),
      { java: { id: "minecraft:stone", states: {} }, bedrock: { id: "minecraft:stone", states: {} } },
    ],
    items: [
      { javaId: "minecraft:arrow", bedrockId: "minecraft:arrow" },
      { javaId: "minecraft:test_arrow", bedrockId: "minecraft:arrow", data: 0 },
      { javaId: "minecraft:tipped_arrow", bedrockId: "minecraft:arrow", data: 5 },
    ],
  };
}

describe("mapping lookup", () => {
  it("matches complete states regardless of order and identifies collapsed/waterlogged states", () => {
    const lookup = new MappingLookup(tables());
    expect(lookup.block("minecraft:oak_stairs", { waterlogged: "true", half: "top", facing: "east" })).toEqual({
      status: "mapped", target: { id: "minecraft:oak_stairs", states: { weirdo_direction: 0, upside_down_bit: true } },
      sharedBy: 2, waterlogged: true, verification: "unverified",
    });
    expect(lookup.block("minecraft:stone")).toMatchObject({ status: "mapped", sharedBy: 1, waterlogged: false });
  });

  it("does not silently default partial conditions or pass through unsupported states", () => {
    const lookup = new MappingLookup(tables());
    expect(lookup.block("minecraft:oak_stairs", { facing: "east" })).toEqual({ status: "incomplete-state" });
    expect(lookup.block("minecraft:oak_stairs", { facing: "west", half: "top", waterlogged: "false" })).toEqual({ status: "unknown-state" });
    expect(lookup.block("minecraft:stone", { invalid: "x" })).toEqual({ status: "unknown-state" });
    expect(lookup.block("custom:stone")).toEqual({ status: "unknown-block" });
    expect(blockStateKey({ id: "minecraft:stone", states: { bit: true } })).not.toBe(blockStateKey({ id: "minecraft:stone", states: { bit: "true" } }));
  });

  it("maps partial block predicates only when the BE predicate selects exactly the same rows", () => {
    const t = tables();
    t.blocks.push(
      ...["false", "true"].map((waterlogged) => ({
        java: { id: "minecraft:oak_stairs", states: { facing: "west", half: "top", waterlogged } },
        bedrock: { id: "minecraft:oak_stairs", states: { weirdo_direction: 1, upside_down_bit: true } },
      })),
      { java: { id: "minecraft:smooth_stone", states: {} }, bedrock: { id: "minecraft:stone", states: { stone_type: "smooth" } } },
    );
    t.blocks[2] = { java: { id: "minecraft:stone", states: {} }, bedrock: { id: "minecraft:stone", states: { stone_type: "stone" } } };
    const lookup = new MappingLookup(t);
    expect(lookup.blockPredicate("minecraft:oak_stairs")).toEqual({ status: "mapped", target: { id: "minecraft:oak_stairs", states: {} }, verification: "unverified" });
    expect(lookup.blockPredicate("minecraft:oak_stairs", { facing: "west" })).toMatchObject({ target: { states: { weirdo_direction: 1 } } });
    // waterlogged は BE の状態にないため、片方だけの条件は書けない
    expect(lookup.blockPredicate("minecraft:oak_stairs", { waterlogged: "true" })).toEqual({ status: "inexact", reason: "waterlogged" });
    expect(lookup.blockPredicate("minecraft:stone")).toMatchObject({ status: "mapped", target: { states: { stone_type: "stone" } } });
    // 別の Java のブロックが同じ BE の状態になっても、変換後は見分けられないため問わない
    t.blocks.push({ java: { id: "minecraft:cave_air", states: {} }, bedrock: { id: "minecraft:air", states: {} } }, { java: { id: "minecraft:air", states: {} }, bedrock: { id: "minecraft:air", states: {} } });
    expect(new MappingLookup(t).blockPredicate("minecraft:air")).toMatchObject({ status: "mapped", target: { id: "minecraft:air" } });
    expect(lookup.blockPredicate("minecraft:oak_stairs", { facing: "south" })).toEqual({ status: "unknown-state" });
    expect(lookup.blockPredicate("minecraft:oak_stairs", { color: "red" })).toEqual({ status: "unknown-state" });
    expect(lookup.blockPredicate("custom:x")).toEqual({ status: "unknown-block" });
  });

  it("gives the runtime a Bedrock block check only when reading the block back could not disagree (#676)", () => {
    const t = tables();
    t.blocks.push(
      ...["false", "true"].map((waterlogged) => ({
        java: { id: "minecraft:oak_stairs", states: { facing: "west", half: "top", waterlogged } },
        bedrock: { id: "minecraft:oak_stairs", states: { weirdo_direction: 1, upside_down_bit: true } },
      })),
      { java: { id: "minecraft:air", states: {} }, bedrock: { id: "minecraft:air", states: {} } },
      { java: { id: "minecraft:cave_air", states: {} }, bedrock: { id: "minecraft:air", states: {} } },
      { java: { id: "minecraft:sand", states: {} }, bedrock: { id: "minecraft:sand", states: {} } },
      { java: { id: "minecraft:suspicious_sand", states: {} }, bedrock: { id: "minecraft:sand", states: {} } },
      { java: { id: "minecraft:dirt", states: { kind: "a" } }, bedrock: { id: "minecraft:dirt", states: { dirt_type: "normal" } } },
      { java: { id: "minecraft:dirt", states: { kind: "b" } }, bedrock: { id: "minecraft:dirt", states: {} } },
      { java: { id: "minecraft:glass", states: {} }, bedrock: { id: "minecraft:glass", states: { tint: 0 } } },
      { java: { id: "minecraft:tinted_glass", states: {} }, bedrock: { id: "minecraft:glass", states: { tint: 1 } } },
    );
    const lookup = new MappingLookup(t);
    expect(lookup.runtimeBlockPredicate("minecraft:stone")).toEqual({ id: "minecraft:stone", states: {} });
    expect(lookup.runtimeBlockPredicate("minecraft:oak_stairs", { facing: "west" })).toEqual({ id: "minecraft:oak_stairs", states: { weirdo_direction: 1 } });
    // Bedrock has one air: every Java air variant checks it (#1223).
    expect(lookup.runtimeBlockPredicate("minecraft:air")).toEqual({ id: "minecraft:air", states: {} });
    expect(lookup.runtimeBlockPredicate("minecraft:cave_air")).toEqual({ id: "minecraft:air", states: {} });
    // Another Java block shares the state: reading it back gives several candidates.
    expect(lookup.blockPredicate("minecraft:sand")).toMatchObject({ status: "mapped" });
    expect(lookup.runtimeBlockPredicate("minecraft:sand")).toBeUndefined();
    // A row that omits the tested Bedrock state is also a candidate for the matched block.
    expect(lookup.runtimeBlockPredicate("minecraft:dirt", { kind: "a" })).toBeUndefined();
    // Rows of other Java blocks that differ in a tested state cannot be candidates.
    expect(lookup.runtimeBlockPredicate("minecraft:glass")).toEqual({ id: "minecraft:glass", states: { tint: 0 } });
    expect(lookup.runtimeBlockPredicate("minecraft:oak_stairs", { waterlogged: "true" })).toBeUndefined();
    expect(lookup.runtimeBlockPredicate("custom:x")).toBeUndefined();
  });

  it("ignores a Bedrock state that has one value in every row of the block, except the depth of a fluid (#1521)", () => {
    const row = (id: string, states: Record<string, string>, bedrock: string, be: Record<string, string | number | boolean>) =>
      ({ java: { id: `minecraft:${id}`, states }, bedrock: { id: `minecraft:${bedrock}`, states: be } });
    const lookup = new MappingLookup({ ...tables(), blocks: [
      ...["true", "false"].map(persistent => row("oak_leaves", { persistent }, "oak_leaves", { persistent_bit: persistent === "true", update_bit: false })),
      row("pumpkin", {}, "pumpkin", { "minecraft:cardinal_direction": "north" }),
      row("water", { level: "0" }, "water", { liquid_depth: 0 }), row("water", { level: "1" }, "flowing_water", { liquid_depth: 1 }),
    ] });
    expect(lookup.blockReadMappings()["minecraft:pumpkin"]).toEqual([[{}, "minecraft:pumpkin", {}]]);
    expect(lookup.blockPredicate("minecraft:oak_leaves", { persistent: "true" })).toMatchObject({ status: "mapped", target: { states: { persistent_bit: true } } });
    expect(lookup.runtimeBlockPredicate("minecraft:oak_leaves")).toEqual({ id: "minecraft:oak_leaves", states: {} });
    expect(lookup.blockReadMappings()["minecraft:water"]).toEqual([[{ liquid_depth: 0 }, "minecraft:water", { level: "0" }]]);
    // Placement still writes every state of the table.
    expect(lookup.block("minecraft:pumpkin")).toMatchObject({ target: { states: { "minecraft:cardinal_direction": "north" } } });
  });

  it("reads the values between the growth stages and water levels of the table (#1521)", () => {
    const stage = (id: string, bedrock: string, name: string, value: string, state: string, be: number) =>
      ({ java: { id: `minecraft:${id}`, states: { [name]: value } }, bedrock: { id: `minecraft:${bedrock}`, states: { [state]: be } } });
    // The table grows a beetroot by 0, 3, 4 and 7; the terrain converter writes 2 for age 1.
    for (const second of [2, 3]) {
      const lookup = new MappingLookup({ ...tables(), blocks: [0, second, 4, 7].map((growth, age) => stage("beetroots", "beetroot", "age", String(age), "growth", growth)) });
      const ages = Array.from({ length: 8 }, (_, growth) => lookup.blockReadMappings()["minecraft:beetroot"]!.filter(([states]) => states.growth === growth).map(([, , states]) => states.age));
      expect(ages).toEqual([["0"], ["0"], ["1"], ["1"], ["2"], ["2"], ["2"], ["3"]]);
      expect(lookup.block("minecraft:beetroots", { age: "1" })).toMatchObject({ target: { states: { growth: second } } });
      expect(lookup.blockPredicateTargets("minecraft:beetroots", { age: "1" })).toEqual({ status: "mapped", targets: [2, 3].map(growth => ({ id: "minecraft:beetroot", states: { growth } })) });
      expect(lookup.blockPredicate("minecraft:beetroots", { age: "3" })).toMatchObject({ status: "mapped", target: { states: { growth: 7 } } });
      expect(lookup.runtimeBlockPredicate("minecraft:beetroots", { age: "1" })).toBeUndefined();
    }
    const cauldron = new MappingLookup({ ...tables(), blocks: [1, 2, 3].map(level => stage("water_cauldron", "cauldron", "level", String(level), "fill_level", level * 2)) });
    expect(cauldron.blockReadMappings()["minecraft:cauldron"]!.map(([states, , java]) => [states.fill_level, java.level])).toEqual([[1, "1"], [2, "1"], [3, "2"], [4, "2"], [5, "3"], [6, "3"]]);
  });

  it("reads every signal of a stepped plate as powered, and places the one of the table (#1512)", () => {
    const plate = (id: string, powered: string, redstone_signal: number) => ({ java: { id, states: { powered } }, bedrock: { id, states: { redstone_signal } } });
    const id = "minecraft:stone_pressure_plate", other = "minecraft:oak_pressure_plate";
    const lookup = new MappingLookup({ ...tables(), blocks: [id, other].flatMap((id) => [plate(id, "false", 0), plate(id, "true", 15)]) });
    const signals = Array.from({ length: 15 }, (_, i) => ({ id, states: { redstone_signal: i + 1 } }));
    expect(lookup.block(id, { powered: "true" })).toMatchObject({ target: { states: { redstone_signal: 15 } }, sharedBy: 1 });
    expect(lookup.placementRows(id)).toHaveLength(2);
    expect(lookup.blockReadMappings()[id]).toEqual([[{ redstone_signal: 0 }, id, { powered: "false" }], ...signals.map(({ states }) => [states, id, { powered: "true" }])]);
    expect(lookup.runtimeBlockPredicate(id, { powered: "true" })).toEqual({ id, states: {}, except: { redstone_signal: 0 } });
    expect(lookup.runtimeBlockPredicate(id, { powered: "false" })).toEqual({ id, states: { redstone_signal: 0 } });
    expect(lookup.runtimeBlockPredicate(id)).toEqual({ id, states: {} });
    // One Bedrock command condition cannot say "not 0", but a list of them can.
    expect(lookup.blockPredicate(id, { powered: "true" })).toEqual({ status: "inexact", reason: "overlap" });
    expect(lookup.blockPredicateTargets(id, { powered: "true" })).toEqual({ status: "mapped", targets: signals });
    expect(lookup.blockTagProblems([id, other], { powered: "true" })).toEqual({ ambiguous: [], lost: [], unmapped: [] });
    expect(lookup.lostConditionStates(id, { powered: "true" })).toEqual([]);
  });

  it("finds what a block tag cannot tell apart on Bedrock (#1275)", () => {
    const block = (java: string, bedrock: string, states: Record<string, string> = {}, bedrockStates: Record<string, string | number> = {}) =>
      ({ java: { id: `minecraft:${java}`, states }, bedrock: { id: `minecraft:${bedrock}`, states: bedrockStates } });
    const lookup = new MappingLookup({ ...tables(), blocks: [
      block("air", "air"), block("cave_air", "air"), block("kelp", "kelp"), block("kelp_plant", "kelp"), block("sand", "sand"), block("quicksand", "sand"),
      block("glass", "glass", {}, { tint: 0 }), block("tinted_glass", "glass", {}, { tint: 1 }),
      ...["false", "true"].flatMap(waterlogged => ["1", "2"].map(distance => block("leaves", "leaves", { waterlogged, distance }))),
    ] });
    const ids = (...names: string[]) => names.map(name => `minecraft:${name}`);
    const exact = { ambiguous: [], lost: [], unmapped: [] };
    expect(lookup.blockTagProblems(ids("kelp", "kelp_plant", "glass", "leaves"))).toEqual(exact);
    expect(lookup.blockTagProblems(ids("cave_air"))).toEqual(exact);
    expect(lookup.blockTagProblems(ids("sand", "grass"))).toEqual({ ambiguous: ["minecraft:sand"], lost: [], unmapped: ["minecraft:grass"] });
    // The block beside a vine tells its stem from its tip (#1569).
    expect(lookup.blockTagProblems(ids("kelp_plant"))).toEqual(exact);
    // The runtime reads waterlogging beside the Bedrock states, but nothing tells the leaves' distance.
    expect(lookup.blockTagProblems(ids("leaves"), { waterlogged: "true" })).toEqual(exact);
    expect(lookup.blockTagProblems(ids("leaves"), { distance: "1" })).toEqual({ ambiguous: [], lost: [{ id: "minecraft:leaves", states: ["distance"] }], unmapped: [] });
    // The other row differs in both states, and only the lost one is named.
    expect(lookup.blockTagProblems(ids("leaves"), { distance: "1", waterlogged: "true" }).lost).toEqual([{ id: "minecraft:leaves", states: ["distance"] }]);
  });

  it("reads the direction of a hanging sign from the state that Bedrock turns it by (#1569)", () => {
    const sign = (id: string, states: Record<string, string>, attached_bit: boolean, facing_direction: number, ground_sign_direction: number) =>
      ({ java: { id: `minecraft:oak_${id}`, states }, bedrock: { id: "minecraft:oak_hanging_sign", states: { attached_bit, facing_direction, ground_sign_direction, hanging: id === "hanging_sign" } } });
    const lookup = new MappingLookup({ ...tables(), blocks: [
      ...[3, 4, 2, 5].flatMap((facing, i) => Array.from({ length: 4 }, (_, n) => String(i * 4 + n)).flatMap((rotation) => [true, false].map((attached) =>
        sign("hanging_sign", { attached: String(attached), rotation }, attached, facing, Number(rotation))))),
      ...Object.entries({ north: 2, south: 3, west: 4, east: 5 }).map(([facing, be]) => sign("wall_hanging_sign", { facing }, false, be, 0)),
    ] });
    const read = (hanging: boolean, attached_bit: boolean, facing_direction: number, ground_sign_direction: number) => {
      const observed: Record<string, unknown> = { hanging, attached_bit, facing_direction, ground_sign_direction };
      return lookup.blockReadMappings()["minecraft:oak_hanging_sign"]!.filter(([states]) => Object.entries(states).every(([k, v]) => observed[k] === v)).map(([, id, states]) => [id.replace("minecraft:oak_", ""), states]);
    };
    // As a Bedrock player places them, then as the terrain converter writes them.
    expect(read(true, true, 0, 9)).toEqual([["hanging_sign", { attached: "true", rotation: "9" }]]);
    expect(read(true, true, 2, 9)).toEqual([["hanging_sign", { attached: "true", rotation: "9" }]]);
    for (const direction of [0, 8]) expect(read(true, false, 2, direction)).toEqual([["hanging_sign", { attached: "false", rotation: "8" }]]);
    expect(read(true, false, 3, 0)).toEqual([["hanging_sign", { attached: "false", rotation: "0" }]]);
    expect(read(true, false, 3, 3)).toEqual([["hanging_sign", { attached: "false", rotation: "3" }]]);
    for (const direction of [0, 2]) expect(read(false, false, 2, direction)).toEqual([["wall_hanging_sign", { facing: "north" }]]);
    expect(lookup.blockPredicate("minecraft:oak_wall_hanging_sign", { facing: "north" })).toMatchObject({ target: { states: { hanging: false, facing_direction: 2 } } });
    expect(lookup.blockPredicateTargets("minecraft:oak_hanging_sign", { attached: "false", rotation: "8" })).toMatchObject({ targets: [{ states: { ground_sign_direction: 8 } }, { states: { ground_sign_direction: 0 } }] });
  });

  it("leaves the signal of a bell and the parts of a vine to the runtime (#1569)", () => {
    const row = (id: string, states: Record<string, string>, bedrock: string, be: Record<string, string | number | boolean>) =>
      ({ java: { id: `minecraft:${id}`, states }, bedrock: { id: `minecraft:${bedrock}`, states: be } });
    const lookup = new MappingLookup({ ...tables(), blocks: [
      ...["true", "false"].flatMap((powered) => ["north", "south"].map((facing) => row("bell", { powered, facing }, "bell", { direction: facing === "north" ? 0 : 2, toggle_bit: powered === "true" }))),
      ...[0, 1].map((age) => row("kelp", { age: String(age) }, "kelp", { kelp_age: age })), row("kelp_plant", {}, "kelp", { kelp_age: 0 }),
    ] });
    expect(lookup.blockPredicate("minecraft:bell", { powered: "true" })).toEqual({ status: "inexact", reason: "collapsed-states" });
    expect(lookup.runtimeBlockPredicate("minecraft:bell", { powered: "true" })).toBeUndefined();
    expect(lookup.lostConditionStates("minecraft:bell", { powered: "true" })).toEqual([]);
    expect(lookup.runtimeBlockPredicate("minecraft:bell", { facing: "south" })).toEqual({ id: "minecraft:bell", states: { direction: 2 } });
    expect(lookup.blockReadMappings()["minecraft:kelp"]).toContainEqual([{}, "minecraft:kelp_plant", {}]);
    for (const id of ["minecraft:kelp", "minecraft:kelp_plant"]) expect(lookup.runtimeBlockPredicate(id)).toBeUndefined();
  });

  it("reads cave vines with berries as a stem or a tip whichever ID Bedrock has (#1569)", () => {
    const vine = (id: string, states: Record<string, string>, bedrock: string, age: number) => ({ java: { id: `minecraft:${id}`, states }, bedrock: { id: `minecraft:${bedrock}`, states: { growing_plant_age: age } } });
    const lookup = new MappingLookup({ ...tables(), blocks: ["true", "false"].flatMap((berries) => [
      ...[0, 1].map((age) => vine("cave_vines", { age: String(age), berries }, berries === "true" ? "cave_vines_head_with_berries" : "cave_vines", age)),
      vine("cave_vines_plant", { berries }, berries === "true" ? "cave_vines_body_with_berries" : "cave_vines", 0),
    ]) });
    const rows = lookup.blockReadMappings();
    for (const id of ["head", "body"]) expect(rows[`minecraft:cave_vines_${id}_with_berries`]).toEqual([
      [{ growing_plant_age: 0 }, "minecraft:cave_vines", { age: "0", berries: "true" }], [{ growing_plant_age: 1 }, "minecraft:cave_vines", { age: "1", berries: "true" }],
      [{}, "minecraft:cave_vines_plant", { berries: "true" }],
    ].sort());
    expect(lookup.blockPredicateTargets("minecraft:cave_vines")).toEqual({ status: "mapped", targets: ["head_with_berries", "body_with_berries", ""].map((part) => ({ id: `minecraft:cave_vines${part && "_" + part}`, states: {} })) });
    // The other part does not count as another block (#1568), but the other ages of the tip do.
    expect(lookup.blockPredicateTargets("minecraft:cave_vines", { age: "1" })).toEqual({ status: "mapped", targets: ["head_with_berries", "body_with_berries", ""].map((part) => ({ id: `minecraft:cave_vines${part && "_" + part}`, states: { growing_plant_age: 1 } })) });
    for (const id of ["cave_vines", "cave_vines_plant"]) expect(lookup.blockPredicate(`minecraft:${id}`, { berries: "false" })).toMatchObject({ status: "mapped", target: { id: "minecraft:cave_vines", states: {} } });
  });

  it("reads the extended state of pistons outside the block states (#1421)", () => {
    const piston = (id: string) => ["true", "false"].map((extended) => ({ java: { id: `minecraft:${id}`, states: { extended } }, bedrock: { id: `minecraft:${id}`, states: { facing_direction: 1 } } }));
    const lookup = new MappingLookup({ ...tables(), blocks: [...piston("piston"), ...piston("sticky_piston")] });
    const ids = ["minecraft:piston", "minecraft:sticky_piston"];
    expect(lookup.blockTagProblems(ids, { extended: "true" })).toEqual({ ambiguous: [], lost: [], unmapped: [] });
    expect(lookup.lostConditionStates("minecraft:piston", { extended: "false" })).toEqual([]);
    // A retracting base is no piston in Java, so even a condition without the state reads it.
    for (const states of [{}, { extended: "true" }]) expect(lookup.runtimeBlockPredicate("minecraft:piston", states)).toBeUndefined();
    expect(lookup.blockPredicate("minecraft:piston", { extended: "true" })).toEqual({ status: "inexact", reason: "collapsed-states" });
  });

  it("selects the blocks of a tag with disjoint Bedrock conditions (#1422)", () => {
    const block = (java: string, bedrock: string, states: Record<string, string> = {}, bedrockStates: Record<string, string | number> = {}) =>
      ({ java: { id: `minecraft:${java}`, states }, bedrock: { id: `minecraft:${bedrock}`, states: bedrockStates } });
    const lookup = new MappingLookup({ ...tables(), blocks: [
      block("air", "air"), block("cave_air", "air"), block("kelp", "kelp"), block("kelp_plant", "kelp"), block("sand", "sand"), block("quicksand", "sand"), block("stone", "stone"),
      block("glass", "glass", {}, { tint: 0 }), block("tinted_glass", "glass", {}, { tint: 1 }),
      ...["x", "y"].map(axis => block("log", "log", { axis }, { axis })), ...["1", "2"].map(distance => block("leaves", "leaves", { distance })),
    ] });
    const select = (names: string[], states?: Record<string, string>) => lookup.blockTagTargets(names.map(name => `minecraft:${name}`), states);
    const target = (id: string, states = {}) => ({ id: `minecraft:${id}`, states });
    const exact = { status: "mapped", shared: [], unmapped: [] };
    // Bedrock has one air, so nothing outside the tag is lost with it (#1223).
    expect(select(["air", "stone", "kelp", "kelp_plant"])).toEqual({ ...exact, targets: [target("air"), target("stone"), target("kelp")] });
    expect(select(["glass"])).toEqual({ ...exact, targets: [target("glass", { tint: 0 })] });
    expect(select(["glass", "tinted_glass"])).toEqual({ ...exact, targets: [target("glass")] });
    // Java matches no block that lacks a written state.
    expect(select(["log", "stone"], { axis: "x" })).toEqual({ ...exact, targets: [target("log", { axis: "x" })] });
    expect(select(["stone"], { axis: "x" })).toEqual({ ...exact, targets: [] });
    expect(select([])).toEqual({ ...exact, targets: [] });
    expect(select(["kelp", "grass"])).toEqual({ status: "mapped", targets: [target("kelp")], shared: ["minecraft:kelp"], unmapped: ["minecraft:grass"] });
    expect(select(["leaves"], { distance: "1" })).toEqual({ status: "inexact", reason: "collapsed-states" });
  });

  it("reads every piston head as not short, and still places a short one (#1414)", () => {
    const head = (type: string, short: string) => ({ java: { id: "minecraft:piston_head", states: { short, type } }, bedrock: { id: `minecraft:${type}_arm`, states: { facing_direction: 1 } } });
    const lookup = new MappingLookup({ ...tables(), blocks: ["normal", "sticky"].flatMap((type) => ["true", "false"].map((short) => head(type, short))) });
    expect(Object.values(lookup.blockReadMappings()).flat().map(([, , states]) => states.short)).toEqual(["false", "false"]);
    expect(lookup.runtimeBlockPredicate("minecraft:piston_head", { type: "sticky", short: "false" })).toEqual({ id: "minecraft:sticky_arm", states: {} });
    expect(lookup.lostConditionStates("minecraft:piston_head", { short: "false" })).toEqual([]);
    expect(lookup.runtimeBlockPredicate("minecraft:piston_head", { type: "sticky", short: "true" })).toBeUndefined();
    expect(lookup.lostConditionStates("minecraft:piston_head", { short: "true" })).toEqual(["short"]);
    expect(lookup.block("minecraft:piston_head", { type: "sticky", short: "true" })).toMatchObject({ status: "mapped", target: { id: "minecraft:sticky_arm" } });
  });

  it("keeps item data and distinguishes variants while reporting shared targets", () => {
    const lookup = new MappingLookup(tables());
    expect(lookup.item("minecraft:arrow")).toMatchObject({ sharedBy: 2, verification: "unverified" });
    expect(lookup.item("minecraft:tipped_arrow")).toMatchObject({ target: { bedrockId: "minecraft:arrow", data: 5 }, sharedBy: 1 });
    expect(lookup.scriptItem("minecraft:arrow")).toBe("minecraft:arrow");
    expect(lookup.scriptItem("minecraft:test_arrow")).toBeUndefined();
    expect(lookup.scriptItem("minecraft:tipped_arrow")).toBeUndefined();
    expect(lookup.commandItem("minecraft:arrow")).toMatchObject({ bedrockId: "minecraft:arrow", data: 0 });
    expect(lookup.commandItem("minecraft:test_arrow")).toBeUndefined();
    expect(lookup.commandItem("minecraft:tipped_arrow")).toMatchObject({ bedrockId: "minecraft:arrow", data: 5 });
    expect(lookup.item("custom:arrow")).toEqual({ status: "unknown-item" });
  });

  it("rejects duplicate source rows rather than choosing one silently", () => {
    const blocks = tables();
    blocks.blocks.push(blocks.blocks[0]!);
    expect(() => new MappingLookup(blocks)).toThrow(/duplicate Java block state/);
    const items = tables();
    items.items.push(items.items[0]!);
    expect(() => new MappingLookup(items)).toThrow(/duplicate Java item/);
  });

  it("keeps a predicate off another Java block that Bedrock tells apart by its states (#1568)", () => {
    const row = (java: string, states: Record<string, string>, bedrock: string, be: Record<string, string | number | boolean>) =>
      ({ java: { id: `minecraft:${java}`, states }, bedrock: { id: `minecraft:${bedrock}`, states: be } });
    const lookup = new MappingLookup({ ...tables(), blocks: [
      row("cauldron", {}, "cauldron", { cauldron_liquid: "water", fill_level: 0 }),
      ...[1, 2, 3].map(level => row("water_cauldron", { level: String(level) }, "cauldron", { cauldron_liquid: "water", fill_level: level * 2 })),
      row("lava_cauldron", {}, "cauldron", { cauldron_liquid: "lava", fill_level: 6 }),
      row("a", { n: "0" }, "mixed", { x: 0, y: 0 }), row("a", { n: "1" }, "mixed", { x: 1, y: 1 }),
      row("b", {}, "mixed", { x: 0, y: 1 }), row("c", {}, "mixed", { x: 1, y: 0 }),
    ] });
    const level = (fill_level: number) => ({ id: "minecraft:cauldron", states: { cauldron_liquid: "water", fill_level } });
    expect(lookup.blockPredicate("minecraft:water_cauldron")).toEqual({ status: "inexact", reason: "other-blocks",
      target: { id: "minecraft:cauldron", states: { cauldron_liquid: "water" } }, except: [{ fill_level: 0 }] });
    expect(lookup.blockPredicateTargets("minecraft:water_cauldron")).toEqual({ status: "mapped", targets: [1, 2, 3, 4, 5, 6].map(level) });
    // Each Java level reads as two Bedrock levels (#1521).
    expect(lookup.blockPredicateTargets("minecraft:water_cauldron", { level: "1" })).toEqual({ status: "mapped", targets: [level(1), level(2)] });
    expect(lookup.blockPredicate("minecraft:cauldron")).toMatchObject({ status: "mapped", target: level(0) });
    // The other blocks have no state in common that would leave this block alone.
    expect(lookup.blockPredicate("minecraft:a")).toMatchObject({ reason: "other-blocks", target: { states: {} }, except: [{ x: 0, y: 1 }, { x: 1, y: 0 }] });
  });

  it("splits a predicate over several Bedrock IDs into disjoint predicates (#1085)", () => {
    const row = (java: string, states: Record<string, string>, bedrock: string, be: Record<string, string | number | boolean>) =>
      ({ java: { id: `minecraft:${java}`, states }, bedrock: { id: `minecraft:${bedrock}`, states: be } });
    const torch = (lit: string, direction: string) => row("redstone_wall_torch", { facing: direction, lit }, lit === "true" ? "redstone_torch" : "unlit_redstone_torch", { torch_facing_direction: direction });
    const lookup = new MappingLookup({ ...tables(), blocks: [
      ...["0", "1"].flatMap(level => ["false", "true"].map(waterlogged => row("light", { level, waterlogged }, `light_block_${level}`, {}))),
      ...["true", "false"].flatMap(lit => ["east", "west"].map(direction => torch(lit, direction))),
      ...["true", "false"].map(lit => row("redstone_torch", { lit }, lit === "true" ? "redstone_torch" : "unlit_redstone_torch", { torch_facing_direction: "top" })),
      row("mixed", { a: "0", b: "0" }, "one", {}), row("mixed", { a: "0", b: "1" }, "two", {}), row("mixed", { a: "1", b: "0" }, "one", {}),
      row("stone", {}, "stone", {}),
    ] });
    const ids = (id: string, states = {}) => {
      const result = lookup.blockPredicateTargets(`minecraft:${id}`, states);
      return result.status === "mapped" ? result.targets.map(target => [target.id.slice(10), target.states]) : result;
    };
    expect(ids("light")).toEqual([["light_block_0", {}], ["light_block_1", {}]]);
    expect(ids("light", { level: "1" })).toEqual([["light_block_1", {}]]);
    expect(ids("stone")).toEqual([["stone", {}]]);
    // A wall torch must not select the standing torch of the same Bedrock ID.
    expect(ids("redstone_wall_torch")).toEqual(["redstone_torch", "unlit_redstone_torch"].flatMap(id => ["east", "west"].map(direction => [id, { torch_facing_direction: direction }])));
    expect(ids("redstone_torch")).toEqual([["redstone_torch", { torch_facing_direction: "top" }], ["unlit_redstone_torch", { torch_facing_direction: "top" }]]);
    expect(ids("mixed", { a: "0" })).toEqual({ status: "inexact", reason: "collapsed-states" });
    expect(ids("missing")).toEqual({ status: "unknown-block" });
  });
});
