// #663: where the per-entity cost of a function tick goes. Two probes share one world setup:
// - je2be:entity-api measures single BE API calls and single product host/core steps, one measurement per tick.
// - je2be:entity-tick runs one function variant through the product loop and splits each tick's time.
import { system, world, type Entity } from "@minecraft/server";
import { RuntimeState } from "../../packages/core/src/runtime/command.ts";
import { selectEntities, type ExecutionContext, type ExecutionHost } from "../../packages/core/src/runtime/context.ts";
import { loadDatapacks, type Datapacks } from "../../packages/core/src/runtime/datapacks.ts";
import { RuntimeSession } from "../../packages/runtime-host/src/host.ts";
import { runTick } from "../../packages/runtime-host/src/loop.ts";
import { attempt } from "../../packages/runtime-host/src/host-result.ts";
import { bedrockDimension } from "../../packages/runtime-host/src/native.ts";
import { onlinePlayers, projectAllScores, projectHolder, readScores } from "../../packages/runtime-host/src/holders.ts";
import { commitState } from "../../packages/runtime-host/src/persistence.ts";
import { entityProfile, resetEntityProfile } from "./entity-profile.ts";
import { datapacks, nativeCommands, blockStates } from "./fixture.js";

type Setup = {entities: number; matched: number};
const dimension = () => world.getDimension("overworld");
/** Entity `i` carries the `m` tag when it is one of `matched` entities spread evenly over spawn order. */
const isMatched = (i: number, {entities, matched}: Setup) => Math.floor((i + 1) * matched / entities) > Math.floor(i * matched / entities);

function setup(config: Setup): {state: RuntimeState; session: RuntimeSession; spawned: Entity[]} {
  const overworld = dimension();
  for (const entity of overworld.getEntities()) entity.remove();
  overworld.runCommand("gamerule domobspawning false");
  overworld.runCommand("fill 0 -60 0 31 -60 31 stone");
  overworld.runCommand("fill 0 -59 0 31 -54 31 air");
  world.clearDynamicProperties();
  for (const objective of world.scoreboard.getObjectives()) world.scoreboard.removeObjective(objective);
  const state = new RuntimeState();
  state.scores.addObjective("bench");
  state.scores.set("#c", "bench", 0);
  const spawned: Entity[] = [];
  for (let i = 0; i < config.entities; i++) {
    const entity = overworld.spawnEntity("minecraft:armor_stand", {x: i % 30 + .5, y: -59, z: Math.floor(i / 30) + .5});
    if (isMatched(i, config)) entity.addTag("m");
    state.scores.set(entity.id, "bench", 0);
    spawned.push(entity);
  }
  loadDatapacks(state, datapacks as Datapacks);
  const native = new Map<string, string>(nativeCommands);
  const session = new RuntimeSession(state, source => {
    const command = native.get(source);
    return command === undefined ? undefined : {command, completion: "synchronous"};
  }, {blockStates});
  projectAllScores(state);
  return {state, session, spawned};
}

const selector = (variable: string, tag?: string) => ({kind: "selector" as const, selector: {variable, arguments: tag ? [{key: "tag", negated: false, value: {kind: "string" as const, value: tag}}] : []}});
const origin: ExecutionContext = {position: [0, 0, 0], rotation: [0, 0], anchor: "feet", dimension: "minecraft:overworld"};

system.afterEvents.scriptEventReceive.subscribe(event => {
  if (event.id !== "je2be:entity-api") return;
  const config = JSON.parse(event.message) as Setup & {id: string; visits: number};
  try {
    const {state, session, spawned} = setup(config);
    const host = state.host as ExecutionHost;
    const overworld = dimension();
    const objective = world.scoreboard.getObjective("bench")!;
    const entities = overworld.getEntities();
    if (entities.length !== config.entities) throw Error(`spawned ${entities.length} of ${config.entities}`);
    const ids = entities.map(entity => entity.id);
    const n = Math.max(config.entities, 1);
    // Repeat each per-entity loop until about `visits` entities were visited; per-call measurements as often.
    const reps = Math.max(5, Math.ceil(config.visits / n));
    const cached = host.entities();
    const cachedHost: ExecutionHost = {...host, entities: () => cached};
    const cachedById = new Map(cached.map(entity => [entity.id, entity]));
    const cachedSelfHost: ExecutionHost = {...host, entities: () => cached, entityById: id => cachedById.get(id)};
    const players = onlinePlayers();
    const below = entities.map((e): [number, number, number] => [Math.floor(e.location.x), -60, Math.floor(e.location.z)]);
    const blocks = below.map(([x, y, z]) => overworld.getBlock({x, y, z})!);
    let sink = 0;
    const each = (fn: (entity: Entity, i: number) => unknown) => () => { for (let i = 0; i < entities.length; i++) if (fn(entities[i]!, i)) sink++; };
    const setblock = () => overworld.runCommand(`setblock 31 -55 31 minecraft:${sink % 2 ? "gold_block" : "iron_block"}`).successCount;
    /** Time only the setblock, after an untimed step that runs before it in a function tick (#648 saw runCommand grow with entities). */
    const setblockAfter = (before: () => unknown) => () => { if (before()) sink++; const start = Date.now(); sink += setblock(); return Date.now() - start; };
    const measurements: [string, number, () => void | number][] = [
      // [name, operations per repetition, one repetition]. A repetition that returns a number times itself.
      ["getEntities", 1, () => { sink += overworld.getEntities().length; }],
      ["getEntitiesTagged", 1, () => { sink += overworld.getEntities({tags: ["m"]}).length; }],
      ["entity.id", n, each(e => e.id)],
      ["entity.typeId", n, each(e => e.typeId)],
      ["entity.getTags", n, each(e => e.getTags())],
      ["entity.hasTag", n, each(e => e.hasTag("m"))],
      ["entity.location", n, each(e => e.location)],
      ["entity.getRotation", n, each(e => e.getRotation())],
      ["entity.getAABB", n, each(e => e.getAABB())],
      ["entity.getHeadLocation", n, each(e => e.getHeadLocation())],
      ["entity.isValid", n, each(e => e.isValid)],
      ["entity.dimension", n, each(e => e.dimension)],
      ["world.getEntity", n, each((_, i) => world.getEntity(ids[i]!))],
      ["dimension.isChunkLoaded", n, each(e => overworld.isChunkLoaded(e.location))],
      ["host.entities", 1, () => { sink += host.entities().length; }],
      ["host.entityById", n, each((_, i) => host.entityById!(ids[i]!))],
      ["selectAllTagged", 1, () => { const found = selectEntities(host, origin, selector("e", "m")); sink += Array.isArray(found) ? found.length : 0; }],
      ["selectAllTaggedCachedHost", 1, () => { const found = selectEntities(cachedHost, origin, selector("e", "m")); sink += Array.isArray(found) ? found.length : 0; }],
      ["selectSelf", n, each((_, i) => selectEntities(host, {...origin, executor: ids[i]!}, selector("s")))],
      ["selectSelfCachedHost", n, each((_, i) => selectEntities(cachedSelfHost, {...origin, executor: ids[i]!}, selector("s")))],
      ["objective.getParticipants", 1, () => { sink += objective.getParticipants().length; }],
      ["objective.getScores", 1, () => { sink += objective.getScores().length; }],
      ["objective.getScoreEntity", n, each(e => objective.getScore(e))],
      ["participant.getEntity", n, () => { for (const participant of objective.getParticipants()) if (participant.getEntity()) sink++; }],
      ["objective.setScoreEntity", n, each(e => objective.setScore(e, 1))],
      ["projectHolder", n, each((_, i) => projectHolder(objective, ids[i]!, 2, players))],
      ["readScores", 1, () => { readScores(objective, state.scores.objectives.get("bench")!, players, new Set()); }],
      ["session.syncScores", 1, () => { session.syncScores(); }],
      // `if block ~ ~-1 ~` below each entity: the product read and its BE calls.
      ["host.readBlockCandidates", n, each(e => host.readBlockCandidates!("minecraft:overworld", [Math.floor(e.location.x), -60, Math.floor(e.location.z)]))],
      ["dimension.getBlock", n, each(e => overworld.getBlock({x: Math.floor(e.location.x), y: -60, z: Math.floor(e.location.z)}))],
      // #676: the product read's BE calls on a freshly read block, one more call per row, and the JS around them.
      ["readBlock.getDimensionGetBlock", n, () => { for (const [x, y, z] of below) if (world.getDimension(bedrockDimension("minecraft:overworld")).getBlock({x, y, z})) sink++; }],
      ["readBlock.plusTypeIdStates", n, () => { for (const [x, y, z] of below) { const b = world.getDimension(bedrockDimension("minecraft:overworld")).getBlock({x, y, z})!; if (b.typeId && b.permutation.getAllStates()) sink++; } }],
      ["readBlock.plusWaterlogged", n, () => { for (const [x, y, z] of below) { const b = world.getDimension(bedrockDimension("minecraft:overworld")).getBlock({x, y, z})!; if (b.typeId && b.permutation.getAllStates() && !b.isWaterlogged) sink++; } }],
      ["readBlock.plusComponents", n, () => { for (const [x, y, z] of below) { const b = world.getDimension(bedrockDimension("minecraft:overworld")).getBlock({x, y, z})!; if (b.typeId && b.permutation.getAllStates() && !b.isWaterlogged && !b.getComponent("minecraft:sign") && !b.getComponent("minecraft:inventory")) sink++; } }],
      ["readBlock.attemptPositionMap", n, () => { for (const position of below) { const r = attempt(() => position.map(Math.floor)); if (r.ok) sink++; } }],
      ["readBlock.rowsFilter", n, () => { const observed = blocks[0]!.permutation.getAllStates(); for (let i = 0; i < n; i++) if (blockStates["minecraft:stone"]?.filter(([states]) => Object.entries(states).every(([k, v]) => observed[k] === v)).length) sink++; }],
      ["host.matchBlock", n, () => { for (const position of below) if (host.matchBlock!("minecraft:overworld", position, {id: "minecraft:stone", states: {}})) sink++; }],
      ["world.getDimension", n, each(() => world.getDimension("overworld"))],
      ["block.typeId", n, () => { for (const block of blocks) if (block.typeId) sink++; }],
      ["block.permutation.getAllStates", n, () => { for (const block of blocks) if (block.permutation.getAllStates()) sink++; }],
      ["block.isWaterlogged", n, () => { for (const block of blocks) if (!block.isWaterlogged) sink++; }],
      ["block.getComponent.sign", n, () => { for (const block of blocks) if (!block.getComponent("minecraft:sign")) sink++; }],
      ["block.getComponent.inventory", n, () => { for (const block of blocks) if (!block.getComponent("minecraft:inventory")) sink++; }],
      ["block.matches", n, () => { for (const block of blocks) if (block.matches("minecraft:stone")) sink++; }],
      ["runCommand.setblock", 1, () => { sink += setblock(); }],
      ["runCommand.setblockAfterGetEntities", 1, setblockAfter(() => overworld.getEntities().length)],
      ["runCommand.setblockAfterHostEntities", 1, setblockAfter(() => host.entities().length)],
      ["runCommand.setblockAfterSetScores", 1, setblockAfter(() => { for (const entity of entities) objective.setScore(entity, sink % 7); return true; })],
    ];
    const results: Record<string, {ms: number; operations: number; usPerOperation: number}> = {};
    let index = 0;
    const handle = system.runInterval(() => {
      try {
        if (index < measurements.length) {
          const [name, operations, run] = measurements[index++]!;
          const total = operations === 1 ? Math.max(20, Math.ceil(config.visits / n)) : reps;
          let timed = 0, selfTimed = false;
          const start = Date.now();
          for (let r = 0; r < total; r++) { const ms = run(); if (typeof ms === "number") { timed += ms; selfTimed = true; } }
          const ms = selfTimed ? timed : Date.now() - start;
          results[name] = {ms, operations: operations * total, usPerOperation: ms * 1000 / (operations * total)};
          return;
        }
        system.clearRun(handle);
        console.warn(`ENTITY_API ${JSON.stringify({id: config.id, entities: config.entities, matched: config.matched, results, semantics: semantics(spawned, config), sink: sink > 0})}`);
      } catch (error) { system.clearRun(handle); console.error(`ENTITY_ERROR ${String(error)}`); }
    }, 1);
  } catch (error) { console.error(`ENTITY_ERROR ${String(error)}`); }
});

/**
 * What a candidate-narrowing selector (#663) would have to preserve: traversal order of the tag-filtered query
 * against the full enumeration, and same-tick visibility of spawns, removals, moves and tag changes.
 */
function semantics(spawned: Entity[], config: Setup) {
  const overworld = dimension();
  const ids = (list: Entity[]) => list.map(entity => entity.id);
  const filtered = () => ids(overworld.getEntities({tags: ["m"]}));
  const unfiltered = () => ids(overworld.getEntities().filter(entity => entity.hasTag("m")));
  const sameOrder = (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i]);
  const result: Record<string, unknown> = {
    initialOrderEqual: sameOrder(filtered(), unfiltered()),
    spawnOrderEqual: sameOrder(ids(overworld.getEntities()), ids(spawned)),
    // #677: a non-player entity ID in the 32-bit range could also be a fake player's name.
    int32Ids: ids(spawned).filter(id => Number(id) >= -2147483648 && Number(id) <= 2147483647).length,
    idRange: spawned.length ? [ids(spawned).reduce((a, b) => BigInt(a) < BigInt(b) ? a : b), ids(spawned).reduce((a, b) => BigInt(a) > BigInt(b) ? a : b)] : [],
  };
  if (config.entities < 3) return result;
  const added = overworld.spawnEntity("minecraft:armor_stand", {x: 31.5, y: -59, z: 31.5});
  added.addTag("m");
  const afterSpawn = filtered();
  result.spawnVisible = afterSpawn.includes(added.id);
  result.spawnPositionInFiltered = afterSpawn.indexOf(added.id);
  result.spawnPositionInUnfiltered = unfiltered().indexOf(added.id);
  result.afterSpawnOrderEqual = sameOrder(afterSpawn, unfiltered());
  const untagged = spawned.find(entity => !entity.hasTag("m"));
  if (untagged) { untagged.addTag("m"); result.addTagVisible = filtered().includes(untagged.id); result.afterAddTagOrderEqual = sameOrder(filtered(), unfiltered()); }
  const tagged = spawned.find(entity => entity.hasTag("m"))!;
  tagged.removeTag("m");
  result.removeTagHidden = !filtered().includes(tagged.id);
  added.teleport({x: 30.5, y: -59, z: 30.5});
  const seen = overworld.getEntities({tags: ["m"]}).find(entity => entity.id === added.id)?.location;
  result.teleportVisible = seen?.x === 30.5 && seen?.z === 30.5;
  const removed = spawned.find(entity => entity.isValid && entity.hasTag("m"));
  if (removed) {
    const removedId = removed.id;
    removed.remove();
    result.removeHidden = !filtered().includes(removedId) && !ids(overworld.getEntities()).includes(removedId);
  }
  result.afterChangesOrderEqual = sameOrder(filtered(), unfiltered());
  return result;
}

system.afterEvents.scriptEventReceive.subscribe(event => {
  if (event.id !== "je2be:entity-tick") return;
  const config = JSON.parse(event.message) as Setup & {id: string; variant: string; samples: number; warmup: number};
  try {
    const {state, session} = setup(config);
    state.functionTags.set("minecraft:tick", [`bench:${config.variant}`]);
    const host = state.host as ExecutionHost;
    const wrap = <K extends "entities" | "entityById" | "matchBlock" | "readBlockCandidates">(key: K, ms: keyof typeof entityProfile, calls: keyof typeof entityProfile) => {
      const original = host[key] as (...args: unknown[]) => unknown;
      (host as unknown as Record<string, unknown>)[key] = (...args: unknown[]) => {
        const start = Date.now(); entityProfile[calls]++;
        try { return original.apply(host, args); } finally { entityProfile[ms] += Date.now() - start; }
      };
    };
    wrap("entities", "hostEntitiesMs", "hostEntitiesCalls");
    wrap("entityById", "entityByIdMs", "entityByIdCalls");
    wrap("matchBlock", "matchBlockMs", "matchBlockCalls");
    wrap("readBlockCandidates", "readBlockMs", "readBlockCalls");
    const sync = session.syncScores.bind(session);
    session.syncScores = (writable?: boolean) => {
      const start = Date.now(); entityProfile.syncCalls++;
      try { sync(writable); } finally { entityProfile.syncMs += Date.now() - start; }
    };
    const properties = {get: (key: string) => world.getDynamicProperty(key), set: (key: string, value?: string) => world.setDynamicProperty(key, value)};
    commitState(properties, state);
    let iteration = 0;
    const samples: Record<string, number>[] = [];
    const handle = system.runInterval(() => {
      try {
        resetEntityProfile();
        const start = Date.now();
        runTick(session, () => false);
        const commitStart = Date.now();
        commitState(properties, state);
        const end = Date.now();
        const p = entityProfile;
        const tickMs = commitStart - start;
        if (iteration >= config.warmup) samples.push({totalMs: end - start, tickMs, commitMs: end - commitStart, ...p,
          // Within executeCommand: selector time includes the host enumeration and the direct @s lookup.
          coreRestMs: p.commandMs - p.selectorAllMs - p.selectorSelfMs - p.matchBlockMs - p.readBlockMs - p.executeNativeMs,
          hostRestMs: tickMs - p.commandMs - p.syncMs - p.snapshotMs - p.projectMs});
        iteration++;
        if (iteration < config.warmup + config.samples) return;
        system.clearRun(handle);
        const expectedCounter = ["as", "at", "block"].includes(config.variant) ? iteration * 10 * config.matched : 0;
        const expectedEntity = ["self", "score", "native"].includes(config.variant) ? iteration * 10 : 0;
        const tagged = dimension().getEntities({tags: ["m"]});
        const ok = state.scores.get("#c", "bench") === expectedCounter && tagged.length === config.matched
          && tagged.every(entity => state.scores.get(entity.id, "bench") === expectedEntity && world.scoreboard.getObjective("bench")!.getScore(entity) === expectedEntity)
          && dimension().getEntities().length === config.entities;
        console.warn(`ENTITY_TICK ${JSON.stringify({id: config.id, ok, counter: state.scores.get("#c", "bench"), expectedCounter, expectedEntity, samples})}`);
      } catch (error) { system.clearRun(handle); console.error(`ENTITY_ERROR ${String(error)}`); }
    }, 1);
  } catch (error) { console.error(`ENTITY_ERROR ${String(error)}`); }
});
