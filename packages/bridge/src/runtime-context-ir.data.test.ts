import { readFileSync } from "node:fs";
import { deserialize, serialize } from "node:v8";
import { expect, it } from "vitest";
import {
  advanceScheduledTick, CommandParser, copyNbt, defaultExecutionContext, entityTarget, evaluatesInRuntime, executeCommand, isNoResult, noAiRejection,
  MappingLookup, nbt, nbtToPlain, normalizeCommandIR, resolvePosition, rewriteNativeCommand, RuntimeState, selectEntities, toCommandIR,
  type Block, type CommandTreeNode, type ExecutionContext, type ExecutionHost, type Position, type Rotation, type RuntimeEntity,
} from "@je2be/core";
import { paths } from "./paths.ts";
import { loadScenarios, readGolden } from "./scenario/load.ts";
import { javaBlockString } from "./scenario/normalize.ts";
import type { NormalizedState } from "./scenario/types.ts";

const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});

function parse(line: string) {
  const parsed = parser.parse(line);
  if (!parsed.ok) throw new Error(`${line}: ${parsed.error.message}`);
  return toCommandIR(line, parsed.nodes);
}

const overworld = "minecraft:overworld";
const nether = "minecraft:the_nether";
const air: Block = {kind: "block", id: "minecraft:air", tag: false, states: {}};

const chunkKey = (dimension: string, x: number, z: number) => `${dimension}:${Math.floor(x / 16)},${Math.floor(z / 16)}`;

type FakeEntity = RuntimeEntity & {motion?: Position; uuid?: [number, number, number, number]; data?: import("@je2be/core").NbtTag};

class FakeHost implements ExecutionHost {
  readonly candidates: FakeEntity[];
  readonly blocks: Map<string, Block>;
  readonly forcedChunks: Set<string>;
  readonly state = new RuntimeState(this);
  readonly delegated: {command: string; context: ExecutionContext}[] = [];
  delegate?: ExecutionHost["runNative"];
  private readonly teams = new Set<string>();
  private nextEntityId: number;

  constructor(candidates: FakeEntity[] = [], blocks = new Map<string, Block>(), forcedChunks = new Set<string>()) {
    this.candidates = candidates;
    this.blocks = blocks;
    this.forcedChunks = forcedChunks;
    this.nextEntityId = Math.max(0, ...candidates.map(entity => Number(entity.id.slice("entity-".length)))) + 1;
  }

  entities() { return this.candidates; }

  summonMarker(dimension: string, position: Position, initial: import("@je2be/core").NbtCompound) {
    const data = nbtToPlain(initial) as {Tags?: string[]; Rotation?: Rotation; Motion?: Position; UUID?: [number, number, number, number]};
    this.candidates.push({id: `entity-${this.nextEntityId++}`, type: "minecraft:marker", tags: data.Tags ?? [],
      position, dimension, rotation: data.Rotation ?? [0, 0], eyeHeight: 0,
      ...(data.Motion && {motion: data.Motion}), ...(data.UUID && {uuid: data.UUID})});
    return {success: true, result: 1} as const;
  }

  // Java gives every entity a Motion; summoned fixtures default to rest.
  entityMotion(id: string) { const entity = this.candidates.find(entity => entity.id === id); return entity && (entity.motion ?? [0, 0, 0]); }

  entityUuid(id: string) { return this.candidates.find(entity => entity.id === id)?.uuid; }

  readEntityField(id: string, key: Parameters<NonNullable<ExecutionHost["readEntityField"]>>[1]) {
    const entity = this.candidates.find(entity => entity.id === id);
    if (!entity) return;
    if (key === "data" && entity.data) return {value: entity.data};
    if (key === "fall_distance") return {value: nbt.double(0)};
    if (key === "FallDistance") return {};
    if (key === "je2be:legacy_fall_distance") return {value: nbt.float(0)};
    if (key === "NoAI") return {error: `unsupported entity NBT: ${noAiRejection}`};
  }

  writeEntityTransform(id: string, transform: Parameters<NonNullable<ExecutionHost["writeEntityTransform"]>>[1]) {
    const entity = this.candidates.find(entity => entity.id === id);
    if (!entity) return {success: false, error: "entity missing"} as const;
    Object.assign(entity, transform);
    return {success: true, result: 1} as const;
  }

  readBlockNbt(dimension: string, [x, y, z]: Position) {
    const block = this.readBlock(dimension, [x, y, z]);
    if (block?.nbt?.type === "compound") return block.nbt;
    if (block?.id === "minecraft:oak_sign") {
      return nbt.compound({x: nbt.int(x), y: nbt.int(y), z: nbt.int(z), is_waxed: nbt.byte(0)});
    }
  }

  blockNbtStore(dimension: string, position: Position, path: Parameters<NonNullable<ExecutionHost["blockNbtStore"]>>[2]): ReturnType<NonNullable<ExecutionHost["blockNbtStore"]>> {
    const block = this.readBlock(dimension, position);
    const data = this.readBlockNbt(dimension, position);
    if (block && data && path.length === 1 && path[0]?.kind === "key" && path[0].key === "is_waxed") {
      return value => {
        data.value.set("is_waxed", nbt.byte(Number(value.value) === 0 ? 0 : 1));
        this.blocks.set(`${dimension}:${position}`, {...block, nbt: data});
        return {success: true, result: 1};
      };
    }
    return {success: false, error: "unsupported block NBT store"};
  }

  editBlockNbt(dimension: string, position: Position, edit: Parameters<NonNullable<ExecutionHost["editBlockNbt"]>>[2]) {
    const block = this.readBlock(dimension, position);
    const before = this.readBlockNbt(dimension, position);
    if (!block || !before) return {success: false, error: "no block entity"} as const;
    const root = nbt.compound(Object.fromEntries([...before.value].map(([key, value]) => [key, copyNbt(value)])));
    const result = edit(root);
    // Java's item codec reads a count out of range as one.
    const items = root.value.get("Items");
    for (const item of items?.type === "list" ? items.value : []) {
      if (item.type === "compound" && !(Number(item.value.get("count")?.value ?? 1) >= 1)) item.value.set("count", nbt.int(1));
    }
    if (result.success) this.blocks.set(`${dimension}:${position}`, {...block, nbt: root});
    return result;
  }

  isLoaded(dimension: string, [x, , z]: Position) {
    const spawnArea = dimension === overworld && x >= 0 && x < 48 && z >= 0 && z < 48;
    return spawnArea || this.forcedChunks.has(chunkKey(dimension, x, z));
  }

  readBiome(dimension: string, position: Position) {
    return dimension === overworld && this.isLoaded(dimension, position) ? "minecraft:plains" : undefined;
  }

  heightmapY(dimension: string, x: number, z: number, heightmap: Parameters<NonNullable<ExecutionHost["heightmapY"]>>[3]) {
    if (!this.isLoaded(dimension, [x, 0, z])) return;
    let height = -60; // Surface of the fixture's flat overworld.
    for (const [key, block] of this.blocks) {
      const [blockX, blockY, blockZ] = key.slice(dimension.length + 1).split(",").map(Number);
      if (!key.startsWith(`${dimension}:`) || x !== blockX || z !== blockZ || block.id === air.id) continue;
      if (heightmap === "motion_blocking_no_leaves" && block.id.endsWith("_leaves")) continue;
      if (heightmap === "ocean_floor" && block.id === "minecraft:water") continue;
      height = Math.max(height, blockY! + 1);
    }
    return height;
  }

  readBlock(dimension: string, position: Position) {
    if (!this.isLoaded(dimension, position)) return;
    return this.blocks.get(`${dimension}:${position}`) ?? air;
  }

  writeBlock(dimension: string, position: Position, block: Block) {
    const current = this.readBlock(dimension, position);
    if (!current) return {success: false, error: "block position not loaded"} as const;
    if (javaBlockString(current.id, current.states) === javaBlockString(block.id, block.states)) {
      return {success: false, error: "block unchanged"} as const;
    }
    this.blocks.set(`${dimension}:${position}`, block);
    return {success: true, result: 1} as const;
  }

  runNative(command: Parameters<NonNullable<ExecutionHost["runNative"]>>[0], context: Parameters<NonNullable<ExecutionHost["runNative"]>>[1], source: string) {
    if (this.delegate) return this.delegate(command, context, source);
    if (command.name === "team") {
      const [action, team, members] = command.nodes;
      if (team?.value?.kind !== "word" && team?.value?.kind !== "string") throw new Error("Expected fixture team name");
      const name = team.value.value;
      if (action?.name === "add") {
        if (this.teams.has(name)) throw new Error("Duplicate fixture team");
        this.teams.add(name);
        return {success: true, result: this.teams.size} as const;
      }
      const target = entityTarget(members?.value);
      const entities = target && selectEntities(this, context, target, this.state.scores);
      if (action?.name !== "join" || !this.teams.has(name) || !Array.isArray(entities) || !entities.length) throw new Error("Invalid fixture team join");
      for (const entity of entities) entity.team = name;
      return {success: true, result: entities.length} as const;
    }
    if (command.name === "forceload" && command.nodes[0]?.name === "add") {
      const column = command.nodes[1]?.value;
      if (column?.kind !== "coordinates" || column.coordinates.length !== 2
        || column.coordinates.some(coordinate => coordinate.kind !== "absolute")) throw new Error("Invalid forceload fixture");
      const [x, z] = column.coordinates;
      this.forcedChunks.add(chunkKey(context.dimension, x!.value, z!.value));
      return {success: true, result: 1} as const;
    }
    if (command.name === "tp" || command.name === "kill") {
      const [target, position, rotation] = command.nodes;
      const selector = entityTarget(target?.value);
      const entities = selector && selectEntities(this, context, selector, this.state.scores);
      if (!Array.isArray(entities) || !entities.length) return {success: false, error: "no fixture targets"} as const;
      for (const entity of entities) {
        if (command.name === "kill") {
          this.candidates.splice(this.candidates.indexOf(entity), 1);
        } else {
          if (!position || position.value?.kind !== "coordinates" || rotation?.value?.kind !== "coordinates"
            || rotation.value.coordinates.some(coordinate => coordinate.kind !== "relative" || coordinate.value !== 0)) {
            throw new Error("Expected fixture teleport with source rotation");
          }
          entity.position = resolvePosition(position, source, context, this);
          entity.rotation = context.rotation;
        }
      }
      return {success: true, result: entities.length} as const;
    }
    if (command.name !== "summon") return;
    const [type, position, dataNode] = command.nodes;
    if (type?.value?.kind !== "resource" || position?.value?.kind !== "coordinates") throw new Error("Invalid summon fixture");
    const id = type.value.id;
    if (id !== "minecraft:marker" && id !== "minecraft:armor_stand") throw new Error(`Unsupported fixture entity ${id}`);
    const data = dataNode?.value?.kind === "nbt"
      ? nbtToPlain(dataNode.value.value) as {Tags?: string[]; Rotation?: Rotation; Motion?: Position; UUID?: [number, number, number, number]} : {};
    const custom = dataNode?.value?.kind === "nbt" && dataNode.value.value.type === "compound" ? dataNode.value.value.value.get("data") : undefined;
    this.candidates.push({
      id: `entity-${this.nextEntityId++}`, type: id, tags: data.Tags ?? [], rotation: data.Rotation ?? [0, 0],
      ...(data.Motion && {motion: data.Motion}), ...(data.UUID && {uuid: data.UUID}),
      ...(custom && {data: custom}),
      position: resolvePosition(position, source, context), dimension: context.dimension,
      eyeHeight: id === "minecraft:armor_stand" ? 1.7775 : 0,
    });
    return {success: true, result: 1} as const;
  }
}

it("delegates rewritten and unchanged terminals with the resolved execute context and projected scores", () => {
  const candidate: RuntimeEntity = {
    id: "entity-1", type: "minecraft:armor_stand", tags: ["delegated"],
    position: [12.25, 70, -4.5], rotation: [90, 15], dimension: nether, eyeHeight: 1.7,
  };
  const host = new FakeHost([candidate]);
  const mappings = new MappingLookup({
    schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}}, blocks: [], items: [],
  });
  const projected: (number | undefined)[] = [];
  const observed: (number | undefined)[] = [];
  host.delegate = (_command, context, source) => {
    const rewrite = rewriteNativeCommand(source, {parser, mappings, blockDefaults: () => undefined});
    if (rewrite.status === "rewritten" || rewrite.status === "unchanged") {
      host.delegated.push({command: rewrite.command, context});
      observed.push(projected.at(-1));
      return {success: true, result: 1};
    }
  };
  host.state.functions.set("test:delegate", [
    parse("scoreboard objectives add t dummy"),
    parse("scoreboard players set alice t 42"),
    parse("execute as @e[tag=delegated] at @s run say hello"),
    parse("scoreboard players add alice t 1"),
    parse('return run execute as @e[tag=delegated] at @s run tellraw @s {score:{name:"alice",objective:"t"}}'),
  ]);
  const result = executeCommand(host.state, parse("function test:delegate"), undefined, undefined, () => {
    projected.push(host.state.scores.get("alice", "t"));
    return undefined;
  });
  const context = {executor: candidate.id, position: candidate.position, rotation: candidate.rotation, dimension: nether, anchor: "feet"};
  expect(result).toEqual({success: true, result: 1});
  expect(host.delegated).toEqual([
    {command: "say hello", context},
    {command: 'tellraw @s {"rawtext":[{"score":{"name":"alice","objective":"t"}}]}', context},
  ]);
  expect(observed).toEqual([42, 43]);

  host.state.functions.set("test:unsupported", [parse("ban alice"), parse("scoreboard players set alice t 99")]);
  expect(executeCommand(host.state, parse("function test:unsupported"))).toEqual({success: false, error: "unsupported command"});
  expect(host.state.scores.get("alice", "t")).toBe(43);
});

it("propagates an unknown native result through function and store without writing a result", () => {
  const host = new FakeHost();
  host.delegate = () => ({status: "unknown"});
  host.state.scores.addObjective("t");
  host.state.functions.set("test:delegate", [parse("say hello"), parse("scoreboard players set after t 1")]);
  const result = executeCommand(host.state, parse("execute store success score outcome t run function test:delegate"));
  expect(result).toEqual({status: "unknown"});
  expect(host.state.scores.get("after", "t")).toBeUndefined();
  expect(host.state.scores.get("outcome", "t")).toBeUndefined();
});

const scenarioIds = ["bossbar", "score-multiple-sources", "score-zero-divisor", "execute-context", "execute-anchor", "execute-dimension", "calls", "execute-order", "execute-order-reload", "execute-extra", "score-selector-conditions", "entity-nbt-read", "data-get-int-range", "execute-conditions", "function-no-return"];
const scenarios = loadScenarios();

const knownDiffs = {
  facing_feet_rotation: {axes: [0], reason: "Java uses an approximate atan2 for facing angles and stores float rotations."},
  facing_eyes_rotation: {axes: [0, 1], reason: "Java uses an approximate atan2 for facing angles and stores float rotations."},
};

it.each(scenarioIds)("%s matches the recorded Java state through CommandIR", id => {
  const scenario = scenarios.find(scenario => scenario.id === `datapack/${id}`)!;
  let host = new FakeHost((scenario.players ?? []).map((name, index): FakeEntity => ({
    id: `entity-${index + 1}`, type: "minecraft:player", name, tags: [], position: [8.5, -59, 8.5], rotation: [0, 0], dimension: overworld, eyeHeight: 1.62, uuid: [0, 0, 0, index + 1],
  })));
  let state = host.state;
  const source = defaultExecutionContext();
  if (id === "execute-extra") source.position = [0, -60, 0]; // Java fixture's RCON source at spawn.
  const run = (line: string) => executeCommand(state, parse(line), undefined, source);
  const loadDatapack = () => {
    for (const [name, lines] of Object.entries(scenario.datapack?.functions ?? {})) state.functions.set(name, lines.map(parse));
    for (const [name, tag] of Object.entries(scenario.datapack?.functionTags ?? {})) {
      state.functionTags.set(name, tag.values.map(value => typeof value === "string" ? value : value.id));
    }
  };
  for (const line of scenario.setup) {
    // Setup is Java fixture state, including NBT outside the converted summon subset.
    const ir = parse(line);
    expect(ir.command?.name === "summon" ? host.runNative(ir.command, source, line) : run(line), line).toMatchObject({success: true});
  }
  loadDatapack();
  for (const [index, action] of scenario.actions.entries()) {
    if ("ticks" in action) {
      for (let tick = 0; tick < action.ticks; tick++) advanceScheduledTick(state, undefined, source);
      continue;
    }
    if ("restart" in action) {
      // The saved entity list carries the traversal order and IDs used by the scoreboard.
      const world = {
        entities: host.candidates,
        blocks: host.blocks,
        forcedChunks: host.forcedChunks,
        scores: state.scores.objectives,
        storage: state.storage.values,
      };
      const saved = serialize(world);
      const restored = deserialize(saved) as typeof world;
      host = new FakeHost(restored.entities, restored.blocks, restored.forcedChunks);
      state = host.state;
      for (const [name, scores] of restored.scores) { state.scores.addObjective(name); for (const [holder, value] of scores) state.scores.set(holder, name, value); }
      for (const [id, nbt] of restored.storage) state.storage.values.set(id, nbt);
      loadDatapack();
      continue;
    }
    if (!("run" in action)) throw new Error("Expected command action");
    const expectedError = id === "calls" ? [undefined, "return fail", undefined, "condition failed"][index]
      : id === "execute-extra" && [11, 19, 20, 22].includes(index) ? "condition failed" : undefined;
    const result = run(action.run);
    if (id === "function-no-return") {
      // Java writes no store for a function that ends without `return`, and `return run` of one returns failure (#468).
      const noResult = {success: false, error: "no result"}, returnFail = {success: false, error: "return fail"};
      const expected = [noResult, noResult, {success: true, result: 5}, {success: true, result: 0}, returnFail, noResult, returnFail,
        {success: false, error: "condition failed"}, noResult][index];
      if (expected) expect(result, action.run).toEqual(expected);
      continue;
    }
    // A function that ends without `return` completes with no result (#468).
    expect(isNoResult(result) ? {success: true} : result, action.run).toMatchObject(expectedError ? {success: false, error: expectedError} : {success: true});
  }

  if (id === "execute-dimension") expect(host.forcedChunks.has(chunkKey(nether, 8, 8))).toBe(true);

  const actual: NormalizedState = {};
  const {observe} = scenario;
  if (observe.scores) actual.scores = Object.fromEntries(observe.scores.map(key => [key, Object.fromEntries(state.scores.objectives.get(key) ?? [])]));
  if (observe.storage) actual.storage = Object.fromEntries(observe.storage.map(key => [key, nbtToPlain(state.storage.get(key))]));
  if (observe.blocks) {
    actual.blocks = {};
    for (const {from, to = from} of observe.blocks) {
      for (let x = from[0]; x <= to[0]; x++) {
        for (let y = from[1]; y <= to[1]; y++) {
          for (let z = from[2]; z <= to[2]; z++) {
          const block = host.readBlock(overworld, [x, y, z])!;
            actual.blocks[`${x},${y},${z}`] = javaBlockString(block.id, block.states);
          }
        }
      }
    }
  }
  const expected = readGolden(scenario)!.state;
  if (id === "execute-extra") {
    const readValues = (state: NormalizedState) => (state.storage?.["probe:result"] as {values: Record<string, number[]>}).values;
    const actualValues = readValues(actual), expectedValues = readValues(expected);
    for (const [key, {axes, reason}] of Object.entries(knownDiffs)) {
      for (const axis of axes) {
        const value = actualValues[key]![axis]!, golden = expectedValues[key]![axis]!;
        expect(Math.abs(value - golden), `${key}[${axis}]: ${reason}`).toBeLessThan(0.0001);
        actualValues[key]![axis] = golden;
      }
    }
  }
  expect(actual).toEqual(expected);
});

it("ends a function that returns a missing function without a result, as Java records it (#1379)", () => {
  const scenario = loadScenarios().find(({id}) => id === "convert/missing-function-chain")!;
  const {state} = new FakeHost();
  for (const line of scenario.setup) expect(executeCommand(state, parse(line)).success, line).toBe(true);
  for (const [name, lines] of Object.entries(scenario.datapack!.functions)) state.functions.set(name, lines.map(parse));
  for (const [name, tag] of Object.entries(scenario.datapack!.functionTags!)) state.functionTags.set(name, tag.values.map(value => typeof value === "string" ? value : value.id));
  executeCommand(state, parse("function t:outcome"));
  const actual = Object.fromEntries(state.scores.objectives.get("r") ?? []);
  // The other command blocks of the scenario set these, and one of the three calls that count `#before`.
  const {"#done": _done, "#after_missing": _missing, "#after_tag": _tag, "#unconditional": _next, ...golden} = readGolden(scenario)!.state.scores!.r!;
  expect(actual).toEqual({...golden, "#before": 2});
});

it("filters player gamemodes, team membership and runtime scores before applying limit", () => {
  const candidates = ([
    {id: "entity-1", type: "minecraft:player", name: "Builder", gamemode: "creative", team: "red"},
    {id: "entity-2", type: "minecraft:player", name: "Explorer", gamemode: "survival"},
    {id: "entity-3", type: "minecraft:marker"},
  ] as const).map((entity): RuntimeEntity => ({
    tags: [], position: [0, 0, 0], rotation: [0, 0], dimension: overworld, eyeHeight: 0, ...entity,
  }));
  const {state} = new FakeHost(candidates);
  const run = (line: string) => executeCommand(state, parse(line));
  expect(run("scoreboard objectives add __proto__ dummy").success).toBe(true);
  expect(run("scoreboard players set Explorer __proto__ 4").success).toBe(true);
  expect(run("scoreboard players set @e[type=marker] __proto__ 4").success).toBe(true);
  expect(run("execute if entity @e[gamemode=creative,team=red]")).toEqual({success: true, result: 1});
  expect(run("execute if entity @e[gamemode=!creative,team=]")).toEqual({success: true, result: 1});
  expect(run("scoreboard players remove @e[scores={__proto__=4},gamemode=!creative,limit=1] __proto__ 1"))
    .toEqual({success: true, result: 3});
  expect(state.scores.get("entity-3", "__proto__")).toBe(4);
  expect(run("execute as @a[scores={__proto__=3}] unless entity @s[team=red]"))
    .toEqual({success: true, result: 1});
  expect(run("scoreboard players set @e[team=] __proto__ -2147483648").success).toBe(true);
  expect(run("scoreboard players remove @e[scores={__proto__=-2147483648}] __proto__ 1"))
    .toEqual({success: true, result: -2});
});

it("distinguishes a missing score from an unknown objective in unless score", () => {
  const {state} = new FakeHost();
  const run = (line: string) => executeCommand(state, parse(line));
  expect(run("scoreboard objectives add result dummy").success).toBe(true);
  expect(run("execute store result score #missing result unless score #entry result matches 1"))
    .toEqual({success: true, result: 1});
  expect(run("execute store result score #unknown result unless score #entry result = #entry unknown"))
    .toEqual({success: false, error: "unknown objective"});
  expect(run("execute store result score #skipped result unless score #entry unknown matches 1 run scoreboard players set #ran result 42"))
    .toEqual({success: false, error: "unknown objective"});
  expect(Object.fromEntries(state.scores.objectives.get("result")!)).toEqual({"#missing": 1, "#unknown": 0});
});

it("scales relative block coordinates in both directions when changing dimensions", () => {
  const host = new FakeHost([], new Map(), new Set([chunkKey(nether, 10, -3), chunkKey(overworld, 80, -24)]));
  const {state} = host;
  const context = {...defaultExecutionContext(), position: [80, 70, -24] as Position};
  const toNether = parse("execute in minecraft:the_nether run setblock ~ ~ ~ minecraft:gold_block");
  const toOverworld = parse("execute in minecraft:overworld run setblock ~ ~ ~ minecraft:diamond_block");
  expect(executeCommand(state, toNether, undefined, context).success).toBe(true);
  expect(executeCommand(state, toOverworld, undefined, {...context, position: [10, 70, -3], dimension: "nether"}).success).toBe(true);
  expect(host.readBlock(nether, [10, 70, -3])?.id).toBe("minecraft:gold_block");
  expect(host.readBlock(overworld, [80, 70, -24])?.id).toBe("minecraft:diamond_block");
});

it("distinguishes a matching empty masked region from a failed condition", () => {
  const {state} = new FakeHost();
  const run = (line: string) => executeCommand(state, parse(line));
  const region = "16 70 16 16 70 16 17 70 16";
  expect(run("scoreboard objectives add probe dummy").success).toBe(true);
  expect(run(`execute store success score #empty probe if blocks ${region} masked`)).toEqual({success: true, result: 0});
  expect(state.scores.get("#empty", "probe")).toBe(1);
  expect(run(`execute store result score #skipped probe unless blocks ${region} masked run scoreboard players set #skipped probe 42`))
    .toEqual({success: false, error: "condition failed"});
  expect(state.scores.get("#skipped", "probe")).toBeUndefined();
  expect(run("execute store result score #unloaded probe unless blocks 1000000 0 1000000 1000000 0 1000000 16 0 16 all"))
    .toEqual({success: false, error: "block position not loaded"});
  expect(state.scores.get("#unloaded", "probe")).toBe(0);
});

it("applies terminal condition stores in selector order", () => {
  const {state} = new FakeHost();
  const run = (line: string) => executeCommand(state, parse(line));
  for (const line of [
    "scoreboard objectives add probe dummy",
    "setblock 20 70 20 stone",
    "setblock 8 -59 8 stone",
    "summon marker 8 -60 8",
    "summon marker 12 -60 12",
  ]) expect(run(line), line).toMatchObject({success: true});
  for (const [sort, expected] of [["nearest", 0], ["furthest", 1]] as const) {
    const line = `execute store result score #order probe as @e[type=marker,sort=${sort}] at @s if blocks ~ ~1 ~ ~ ~1 ~ 20 70 20 all`;
    expect(run(line)).toEqual({success: true, result: 1});
    expect(state.scores.get("#order", "probe")).toBe(expected);
  }
});

it("resets the eyes anchor after resolving positioned and validates before executing a function condition", () => {
  const host = new FakeHost();
  const {state} = host;
  const run = (line: string) => executeCommand(state, parse(line));
  expect(run("summon armor_stand 8 -60 8").success).toBe(true);
  expect(run("execute as @e[type=armor_stand] at @s anchored eyes positioned ^ ^ ^1 run setblock ^ ^ ^1 minecraft:stone").success).toBe(true);
  expect(host.readBlock(overworld, [8, -59, 10])?.id).toBe("minecraft:stone");
  state.functions.set("test:condition", [parse("data modify storage test:probe touched set value 1"), parse("return 1")]);
  expect(run("execute if function test:condition if biome ~ ~ ~ #minecraft:is_overworld run setblock ~ ~ ~ minecraft:stone")).toEqual({success: false, error: "unsupported execute step"});
  expect(state.storage.values.size).toBe(0);
});

it("only branches on block comparisons that agree across all reverse mappings", () => {
  const caveAir = {...air, id: "minecraft:cave_air"};
  const stone = {...air, id: "minecraft:stone"};
  const dry = {...air, id: "minecraft:oak_slab", states: {waterlogged: "false"}}, wet = {...dry, states: {waterlogged: "true"}};
  const state = new RuntimeState({
    entities: () => [], readBlock: () => undefined,
    readBlockCandidates: (_dimension, [x]) => x === 0 ? [stone] : x < 3 ? [dry, wet] : [air, caveAir],
  });
  const run = (line: string) => executeCommand(state, parse(line));
  for (const mode of ["if", "unless"]) {
    expect(run(`execute ${mode} block 1 0 0 minecraft:oak_slab[waterlogged=true]`))
      .toEqual({success: false, error: "ambiguous Java block state for this condition"});
    expect(run(`execute ${mode} blocks 1 0 0 1 0 0 2 0 0 all`))
      .toEqual({success: false, error: "ambiguous Java block state for this condition"});
  }
  expect(run("execute unless blocks 0 0 0 0 0 0 1 0 0 all")).toEqual({success: true, result: 1});
  // Bedrock has a single air: the Java variants are the same block for conditions (#1223).
  for (const id of ["air", "cave_air", "void_air"]) {
    expect(run(`execute if block 3 0 0 ${id}`)).toEqual({success: true, result: 1});
    expect(run(`execute unless block 3 0 0 ${id}`)).toMatchObject({success: false});
    expect(run(`execute unless block 0 0 0 ${id}`)).toEqual({success: true, result: 1});
  }
  expect(run("execute if blocks 3 0 0 4 0 0 5 0 0 all")).toEqual({success: true, result: 2});
  expect(run("execute if blocks 0 0 0 0 0 0 3 0 0 all")).toMatchObject({success: false});
});

it("rejects entity NBT outside the virtual layer with a reason instead of delegating it", () => {
  const host = new FakeHost();
  const {state} = host;
  const run = (line: string) => executeCommand(state, parse(line));
  expect(run("summon marker 8 -60 8 {Tags:[\"probe\"],UUID:[I;1,2,3,4]}").success).toBe(true);
  const delegated: string[] = [];
  host.delegate = (_command, _context, source) => { delegated.push(source); return {success: true, result: 1}; };
  const rejected = {
    "data get entity @e[tag=probe,limit=1] Brain": "entity NBT path Brain is not supported",
    "data get entity @e[tag=probe,limit=1] Pos[0].x": "entity NBT path Pos[0].x is not supported",
    "data get entity @e[tag=probe,limit=1] Pos[]": "entity NBT path Pos[] is not supported",
    "data get entity @e[tag=probe,limit=1] {Pos:[0d]}": "entity NBT path {Pos:[0d]} is not supported",
    "data get entity @e[tag=probe,limit=1]": "reading an entity's whole NBT is not supported",
    "data get entity @e[tag=probe,limit=1,nbt={Item:{components:{}}}] Pos": "nbt= cannot read Item.components; only custom_data, custom_model_data, damage, enchantment_glint_override and item_name are supported under components",
    "data merge entity @e[tag=probe,limit=1] {FallDistance:1d}": "FallDistance: physical fall distance is unavailable in the Bedrock Script API for writing",
    "data remove entity @e[tag=probe,limit=1] Pos": "removable paths include CustomName, Tags (including list elements), Fire, Health, Invulnerable, Owner, Thrower, PickupDelay, Age, armor stand Invisible and NoGravity, NoAI of some walking mobs, copper golem weather_state, supported inventory entries, the Item of dropped items and frames and its parts",
    "data modify storage test:nbt x set from entity @e[tag=probe,limit=1] Brain": "entity NBT path Brain is not supported",
  };
  for (const [line, reason] of Object.entries(rejected)) {
    const result = run(line);
    expect(result, line).toMatchObject({success: false});
    expect("error" in result && result.error, line).toEqual(reason.startsWith("entity NBT path") ? expect.stringContaining(`unsupported entity NBT: ${reason}; readable keys are `) : `unsupported entity NBT: ${reason}`);
    expect(evaluatesInRuntime(parse(line)), line).toBe(false);
  }
  // Only copper golems have `NoAI` (#1179), so the host judges the entity when the line runs.
  for (const line of ["data get entity @e[tag=probe,limit=1] NoAI", "execute if data entity @e[tag=probe,limit=1] NoAI"]) {
    expect(run(line), line).toEqual({success: false, error: `unsupported entity NBT: ${noAiRejection}`});
    expect(evaluatesInRuntime(parse(line)), line).toBe(true);
  }
  // A rejected line stops its function like other unsupported commands.
  state.functions.set("test:entity", [parse("data get entity @e[tag=probe,limit=1] Health"), parse("data modify storage test:nbt after set value 1")]);
  expect(run("function test:entity")).toMatchObject({success: false, error: expect.stringMatching(/^unsupported entity NBT: /)});
  expect(state.storage.values.size).toBe(0);
  expect(delegated).toEqual([]);
});

it("reads the virtual layer only for exactly one entity with host-supplied values", () => {
  const host = new FakeHost();
  const {state} = host;
  const run = (line: string) => executeCommand(state, parse(line));
  expect(run("summon marker 8 -60 8 {Tags:[\"probe\"]}").success).toBe(true);
  expect(run("summon marker 9 -60 8 {Tags:[\"probe\"]}").success).toBe(true);
  expect(evaluatesInRuntime(parse("data get entity @e[tag=probe,limit=1] Pos[0]"))).toBe(true);
  // The parser already rejects selectors that may match several entities, as Java does.
  expect(parser.parse("data get entity @e[tag=probe] Pos[0]").ok).toBe(false);
  expect(run("data get entity @e[tag=missing,limit=1] Pos[0]")).toEqual({success: false, error: "no entity was found"});
  expect(run("data get entity @e[tag=probe,limit=1] Pos[3]")).toEqual({success: false, error: "no elements match the path"});
  expect(run("data get entity @e[tag=probe,limit=1] Pos[0] 2")).toEqual({success: true, result: 17});
  // The summoned fixture has no Java UUID: the host cannot supply one.
  expect(run("data get entity @e[tag=probe,limit=1] UUID")).toEqual({success: false, error: "unsupported entity NBT: the host holds no Java UUID for the entity"});
});

it("entity-nbt-write matches Java's command results before physics ticks", () => {
  const name = "entity-nbt-write";
  const scenario = scenarios.find(({id}) => id === `datapack/${name}`)!;
  const host = new FakeHost();
  const {state} = host;
  const run = (line: string) => executeCommand(state, parse(line));
  for (const line of scenario.setup) {
    if (!line.startsWith("item replace ")) {
      const ir = parse(line);
      expect(ir.command?.name === "summon" ? host.runNative(ir.command, defaultExecutionContext(), line) : run(line), line).toMatchObject({success: true});
    }
  }
  const chest = host.readBlock(overworld, [5, 90, 3])!;
  host.blocks.set(`${overworld}:5,90,3`, {...chest, nbt: nbt.compound({
    Items: nbt.list("compound", [{slot: 5, count: 6}, {slot: 9, count: 7}]
      .map(({slot, count}) => nbt.compound({Slot: nbt.byte(slot), count: nbt.int(count)}))),
  })});
  for (const action of scenario.actions) {
    if (!("run" in action)) break;
    const result = run(action.run);
    if (/data merge entity .*\{(?:FallDistance|fall_distance):/.test(action.run)) {
      expect(result).toMatchObject({success: false, error: expect.stringContaining("physical fall distance")});
    } else if (/data get entity .* fall_distance /.test(action.run)) {
      expect(result).toEqual({success: true, result: 0});
    } else if (/data get entity .* FallDistance /.test(action.run)) {
      // Java 26.3 has no FallDistance (#1084).
      expect(result).toMatchObject({success: false});
    }
  }
  const expected = readGolden(scenario)!.state;
  const scores = {...expected.scores!.nbt};
  delete scores["#fall_write"];
  scores["#fall_current"] = 0; // Java wrote 3.5; the virtual field observes actual movement.
  delete scores["#fall_current_write"];
  delete scores["#fell"];
  const storage = {...expected.storage!["m2:write"] as Record<string, unknown>};
  delete storage.later_rotation;
  expect(Object.fromEntries(state.scores.objectives.get("nbt")!)).toEqual(scores);
  expect(nbtToPlain(state.storage.get("m2:write"))).toEqual(storage);
});

it("reads Java Dimension IDs for players and keeps this field absent on other entities", () => {
  const host = new FakeHost([
    {id: "player", name: "Probe", type: "minecraft:player", tags: [], dimension: "minecraft:nether", position: [0, 64, 0], rotation: [0, 0], eyeHeight: 1.6},
  ]);
  const run = (line: string) => executeCommand(host.state, parse(line));
  expect(run("data modify storage test:nbt dimension set from entity Probe Dimension")).toEqual({success: true, result: 1});
  expect(nbtToPlain(host.state.storage.get("test:nbt"))).toEqual({dimension: "minecraft:the_nether"});
  expect(run("data modify entity Probe Pos[1] set value 50d")).toEqual({success: false, error: "player NBT cannot be modified"});
});

it("keeps FallDistance absent for Java 26.3 sources and reads the float through 1.21.4 normalization (#1084)", () => {
  const host = new FakeHost([
    {id: "stand", type: "minecraft:armor_stand", tags: ["probe"], dimension: overworld, position: [0, 90, 0], rotation: [0, 0], eyeHeight: 1.7},
  ]);
  const run = (line: string, version = "26.3") => {
    const ir = normalizeCommandIR(parse(line), version);
    if (!ir.ok) throw Error(ir.reason);
    return executeCommand(host.state, ir.ir);
  };
  const lines = {
    get: "data get entity @e[tag=probe,limit=1] FallDistance",
    exists: "execute if data entity @e[tag=probe,limit=1] FallDistance",
    absent: "execute unless data entity @e[tag=probe,limit=1] FallDistance",
    zero: "execute if entity @e[tag=probe,nbt={FallDistance:0f}]",
    write: "data merge entity @e[tag=probe,limit=1] {FallDistance:1f}",
  };
  expect(run(lines.get)).toMatchObject({success: false});
  expect(run(lines.exists)).toMatchObject({success: false});
  expect(run(lines.absent)).toEqual({success: true, result: 1});
  expect(run(lines.zero)).toMatchObject({success: false});
  expect(run(lines.get, "1.21.4")).toEqual({success: true, result: 0});
  expect(run(lines.exists, "1.21.4")).toEqual({success: true, result: 1});
  expect(run(lines.absent, "1.21.4")).toMatchObject({success: false});
  expect(run(lines.zero, "1.21.4")).toEqual({success: true, result: 1});
  expect(run(lines.write, "1.21.4")).toEqual({success: false, error: "unsupported entity NBT: FallDistance: physical fall distance is unavailable in the Bedrock Script API for writing"});
  expect(run("data get entity @e[tag=probe,limit=1] fall_distance", "1.21.4")).toEqual({success: true, result: 0});
});
