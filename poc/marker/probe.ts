import { system, world, type Entity } from "@minecraft/server";
import {
  deserializeStorage, executeCommand, nbt, parseSnbt, readSelector, RuntimeState, selectEntities,
  serializeStorage, StringReader, type CommandIR, type ExecutionContext, type NbtCompound, type RuntimeEntity,
} from "@je2be/core";

type Candidate = "virtual" | "custom" | "stand";
const kinds: Candidate[] = ["virtual", "custom", "stand"];
const bedrockTypes = {custom: "probe:marker", stand: "minecraft:armor_stand"} as const;
const logicalType = "minecraft:marker";
const tag = "marker_probe";
const dataKey = "probe:marker_nbt";
const worldPrefix = "probe:marker/";
const nativeTag = (kind: Candidate) => `probe_marker_${kind}`;
const dimension = () => world.getDimension("overworld");

declare const runtimeChain: CommandIR;

const initialData = '{width:3.5f,height:7s,values:[1b,2b],nested:{message:"seed"},long:9007199254740993L}';

function initialNbt(id: number): NbtCompound {
  return nbt.compound(new Map<string, ReturnType<typeof parseSnbt>>([
    ["UUID", {type: "intArray", value: Int32Array.of(-610452, 484, -1, id)}],
    ["data", parseSnbt(initialData)],
  ]));
}

function updatedNbt(id: number): NbtCompound {
  const root = initialNbt(id);
  const data = root.value.get("data");
  if (data?.type !== "compound") throw Error("expected marker data compound");
  data.value.set("nested", parseSnbt('{message:"updated"}'));
  return root;
}

function position(index: number): RuntimeEntity["position"] {
  return [2.5 + index % 20, 90, 2.5 + Math.floor(index / 20)];
}

function record(id: number, location: RuntimeEntity["position"]): RuntimeEntity {
  return {
    id: String(id), position: location, dimension: "minecraft:overworld",
    type: logicalType, tags: [tag], rotation: [0, 0], eyeHeight: 0,
  };
}

const virtual = new Map<string, RuntimeEntity>();
const encoded = (value: unknown): string => {
  if (typeof value !== "string") throw Error("expected encoded marker NBT");
  return value;
};

function storedId(value: string): number {
  const uuid = deserializeStorage(value).value.get("UUID");
  if (uuid?.type !== "intArray" || uuid.value.length !== 4) throw Error("missing Java UUID");
  return uuid.value[3]!;
}

function restoreVirtual() {
  virtual.clear();
  for (const key of world.getDynamicPropertyIds().filter(id => id.startsWith(worldPrefix))) {
    const row = JSON.parse(encoded(world.getDynamicProperty(key))) as {entity: RuntimeEntity; nbt: string};
    if (String(storedId(row.nbt)) !== row.entity.id) throw Error("virtual marker UUID mismatch");
    virtual.set(row.entity.id, row.entity);
  }
}

function saveVirtual(id: number, value: NbtCompound) {
  const entity = virtual.get(String(id));
  if (!entity) throw Error("missing virtual marker");
  world.setDynamicProperty(worldPrefix + id, JSON.stringify({entity, nbt: serializeStorage(value)}));
}

function actors(kind: Exclude<Candidate, "virtual">): Entity[] {
  return dimension().getEntities({type: bedrockTypes[kind], tags: [tag]});
}

function candidates(kind: Candidate): RuntimeEntity[] {
  if (kind === "virtual") return [...virtual.values()];
  return actors(kind).map(entity => {
    // BE の動的プロパティを毎回デコードせず、ホストが持つ BE ID → Java UUID の索引を使う。
    const id = ids.get(entity.id);
    if (id === undefined) throw Error("missing marker identity");
    const {x, y, z} = entity.location;
    const {x: pitch, y: yaw} = entity.getRotation();
    return {...record(id, [x, y, z]), tags: entity.getTags(), rotation: [yaw, pitch]};
  });
}

const ids = new Map<string, number>();
const target = (text: string) => ({kind: "selector" as const, selector: readSelector(new StringReader(text))});
const markerTarget = target(`@e[type=marker,tag=${tag}]`);
const namespacedTarget = target(`@e[type=minecraft:marker,tag=${tag}]`);
const origin: ExecutionContext = {
  position: [0, 120, 0], rotation: [0, 0], anchor: "feet", dimension: "minecraft:overworld",
};

function add(kind: Candidate, index: number): number | undefined {
  const location = position(index);
  const data = initialNbt(index);
  if (kind === "virtual") {
    virtual.set(String(index), record(index, location));
    saveVirtual(index, data);
    return;
  }
  const [x, y, z] = location;
  const entity = dimension().spawnEntity<string>(bedrockTypes[kind], {x, y, z});
  entity.addTag(tag);
  entity.addTag(nativeTag(kind));
  entity.setDynamicProperty(dataKey, serializeStorage(data));
  ids.set(entity.id, index);
  if (kind === "stand") entity.addEffect("invisibility", 1200, {showParticles: false});
  return entity.getDynamicPropertyTotalByteCount();
}

function updateOne(kind: Candidate) {
  const data = updatedNbt(0);
  if (kind === "virtual") saveVirtual(0, data);
  else {
    const first = actors(kind).find(entity => ids.get(entity.id) === 0);
    if (!first) throw Error("missing first marker");
    first.setDynamicProperty(dataKey, serializeStorage(data));
  }
}

function commandSucceeds(command: string): boolean {
  try { return dimension().runCommand(command).successCount > 0; }
  catch { return false; }
}

function snapshot(kind: Candidate) {
  const physical = kind === "virtual" ? [] : actors(kind);
  const type = kind === "virtual" ? logicalType : bedrockTypes[kind];
  const storage = kind === "virtual"
    ? world.getDynamicPropertyIds().filter(key => key.startsWith(worldPrefix)).map(key => {
      const row = JSON.parse(encoded(world.getDynamicProperty(key))) as {nbt: string};
      return row.nbt;
    })
    : physical.map(entity => {
      const value = encoded(entity.getDynamicProperty(dataKey));
      ids.set(entity.id, storedId(value));
      return value;
    });
  const entities = candidates(kind);
  const storedIds = new Set(storage.map(value => String(storedId(value))));
  const selected = selectEntities({entities: () => entities, readBlock: () => undefined}, origin, namespacedTarget);
  const positionsMatch = entities.every(entity =>
    entity.position.every((coordinate, i) => Math.abs(coordinate - position(Number(entity.id))[i]!) < 0.01));
  const markerAtOrigin = `tag=${nativeTag(kind)},x=2.5,y=90,z=2.5,r=0.3`;
  const selector = `@e[type=${type},${markerAtOrigin}]`;
  const native = {
    literal: commandSucceeds(`testfor @e[type=minecraft:marker,tag=${tag}]`),
    tagOnly: commandSucceeds(`testfor @e[${markerAtOrigin}]`),
    rewritten: commandSucceeds(`testfor ${selector}`),
    as: commandSucceeds(`execute positioned 0 120 0 as ${selector} if entity @s[tag=${tag}] run testfor @s`),
    at: commandSucceeds(`execute positioned 0 120 0 at ${selector} if block ~ ~-1 ~ gold_block run testfor ${selector}`),
    asAt: commandSucceeds(`execute positioned 0 120 0 as ${selector} at @s if block ~ ~-1 ~ gold_block run testfor @s`),
  };
  return {
    count: entities.length,
    runtimeTypeCount: selected?.length,
    scriptPhysicalCount: physical.length,
    positionsMatch,
    idsMatch: storedIds.size === entities.length && entities.every(entity => storedIds.has(entity.id)),
    typedData: storage.every(value => {
      const id = storedId(value);
      const expected = id === 0 ? updatedNbt(id) : initialNbt(id);
      return serializeStorage(deserializeStorage(value)) === serializeStorage(expected);
    }),
    native,
  };
}

function runtimeAsAt(kind: Candidate) {
  const source = candidates(kind);
  const expected = source.find(entity => entity.id === "0");
  let as = false, at = false;
  if (!expected) throw Error("missing runtime marker");
  const state = new RuntimeState({
    entities: () => source, readBlock: () => undefined,
    runNative(_command, context) {
      as = context.executor === expected.id;
      at = context.dimension === expected.dimension
        && context.position.every((coordinate, axis) => coordinate === expected.position[axis]);
      return {success: true, result: 1};
    },
  });
  const outcome = executeCommand(state, runtimeChain, undefined, origin);
  return {as, at, success: outcome.success === true};
}

async function tickSamples(sample: () => void) {
  const intervals = [];
  let previous = Date.now();
  for (let i = 0; i < 20; i++) {
    await system.waitTicks(1);
    const now = Date.now();
    intervals.push(now - previous);
    previous = now;
    sample();
  }
  return intervals.toSorted((a, b) => a - b)[18];
}

async function measure(kind: Candidate) {
  const count = 300;
  const start = Date.now();
  let actorPropertyBytes = 0;
  const worldBytesBefore = world.getDynamicPropertyTotalByteCount();
  for (let i = 0; i < count; i++) actorPropertyBytes += add(kind, i) ?? 0;
  const initMs = Date.now() - start;
  const propertyBytes = kind === "virtual" ? world.getDynamicPropertyTotalByteCount() - worldBytesBefore : actorPropertyBytes;
  updateOne(kind);
  await system.waitTicks(10);

  const idleTickP95Ms = await tickSamples(() => {});
  let selectionMs = 0;
  let totalSelected = 0;
  // 10 セレクタを1 tick にまとめ、API を含む経過時間を20回集計する。
  const loadedTickP95Ms = await tickSamples(() => {
    const before = Date.now();
    for (let i = 0; i < 10; i++) {
      const selected = selectEntities({entities: () => candidates(kind), readBlock: () => undefined}, origin, markerTarget);
      totalSelected += selected?.length ?? 0;
    }
    selectionMs += Date.now() - before;
  });
  // 次の候補の負荷測定とは個体数を分離し、各案1体を再起動試験に残す。
  const physical = kind === "virtual" ? [] : actors(kind);
  const first = physical.find(entity => ids.get(entity.id) === 0);
  const air = first && dimension().spawnEntity<string>(first.typeId, {x: 24.5, y: 94, z: 8.5});
  if (air) {
    if (kind === "stand") air.addEffect("invisibility", 1200, {showParticles: false});
    await system.waitTicks(10);
  }
  const measured = {
    kind, count, initMs, propertyBytes, idleTickP95Ms, loadedTickP95Ms, selectionMs, totalSelected,
    runtimeAsAt: runtimeAsAt(kind),
    collisionExtent: first?.getAABB().extent ?? null,
    invisibilityEffect: first?.getEffect("invisibility") !== undefined,
    falls: air ? air.location.y < 94 : null,
    beforeRestart: snapshot(kind),
  };
  air?.remove();
  if (kind === "virtual") {
    for (let i = 1; i < count; i++) {
      virtual.delete(String(i));
      world.setDynamicProperty(worldPrefix + i);
    }
  } else {
    for (const entity of physical) {
      if (ids.get(entity.id) === 0) continue;
      ids.delete(entity.id);
      entity.remove();
    }
  }
  return measured;
}

async function setup() {
  const dim = dimension();
  dim.runCommand("gamerule doMobSpawning false");
  dim.runCommand("fill 1 89 1 25 89 19 gold_block");
  const baselineTickP95Ms = await tickSamples(() => {});
  const result = [];
  for (const kind of kinds) result.push(await measure(kind));
  // 予約タグを付けない通常の防具立て。型だけの書換えとの区別を確認する。
  dim.spawnEntity("minecraft:armor_stand", {x: 24.5, y: 90, z: 2.5});
  return {baselineTickP95Ms, candidates: result, physicalMarkerCount: dim.getEntities({type: logicalType}).length};
}

function reload() {
  restoreVirtual();
  return {
    candidates: kinds.map(snapshot),
    ordinaryStandCount: dimension().getEntities({type: bedrockTypes.stand, excludeTags: [tag]}).length,
    allStandCount: dimension().getEntities({type: bedrockTypes.stand}).length,
  };
}

export type SetupResult = Awaited<ReturnType<typeof setup>>;
export type ReloadResult = ReturnType<typeof reload>;

system.afterEvents.scriptEventReceive.subscribe(async ({id, message}) => {
  if (id !== "probe:marker") return;
  try {
    const operations = {setup, reload};
    const result = await operations[message as keyof typeof operations]();
    console.warn("MARKER_PROBE " + JSON.stringify({op: message, result}));
  } catch (error) {
    console.warn("MARKER_PROBE " + JSON.stringify({op: message, error: String(error)}));
  }
});
