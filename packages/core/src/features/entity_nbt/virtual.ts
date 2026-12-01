import type { NbtPathNode } from "../../command/arguments.ts";
import { nbt, type NbtTag } from "../../nbt/nbt.ts";
import { dimensionId, type EntityTransform, type ExecutionHost, type Position, type Rotation, type RuntimeEntity } from "../../runtime/context.ts";
import type { ExecutionResult } from "../../runtime/index.ts";
import { getNbtPath } from "../../runtime/nbt-path.ts";

/**
 * Virtual NBT layer (design.md 5.7, #345): Java entity NBT assembled from host values instead of a saved compound.
 * Only these top-level keys are readable, each optionally followed by one list or array index.
 */
export const virtualEntityKeys = ["Pos", "Rotation", "Motion", "UUID", "Dimension"] as const;
type VirtualKey = typeof virtualEntityKeys[number];
const transformKeys = ["Pos", "Rotation", "Motion"] as const;
type TransformKey = typeof transformKeys[number];
const isTransformKey = (key: string): key is TransformKey => (transformKeys as readonly string[]).includes(key);
const isFallDistance = (key: string) => key === "FallDistance" || key === "fall_distance";
const fallDistanceReason = "physical fall distance is unavailable in the Bedrock Script API";

export type VirtualRead = {ok: true; value: NbtTag} | {ok: false; error: string};

/** Why a path is outside the virtual layer, or undefined when it can be read. `text` is the path as written. */
export function unsupportedEntityPath(path: readonly NbtPathNode[] | undefined, text = ""): string | undefined {
  if (!path) return "reading an entity's whole NBT is not supported";
  const [first, second, ...rest] = path;
  if (first?.kind === "key" && isFallDistance(first.key)) return `${first.key}: ${fallDistanceReason}`;
  if (first?.kind !== "key" || !(virtualEntityKeys as readonly string[]).includes(first.key) || rest.length || (second && (second.kind !== "index" || first.key === "Dimension"))) {
    return `entity NBT path ${text || "(unnamed)"} is not supported; readable paths are Pos, Rotation, Motion, UUID (optionally indexed), and Dimension`;
  }
}

function rootValue(host: ExecutionHost | undefined, entity: RuntimeEntity, key: VirtualKey): VirtualRead {
  switch (key) {
    case "Pos": return {ok: true, value: nbt.list("double", entity.position.map(nbt.double))};
    // Java stores rotations as floats; scaled reads see the float's exact value (12.7f * 10 floors to 126).
    // -0 becomes 0: Java's float tags compare them as equal and the recorded JSON cannot tell them apart.
    case "Rotation": return {ok: true, value: nbt.list("float", entity.rotation.map(angle => nbt.float(Math.fround(angle) || 0)))};
    case "Motion": {
      const motion = host?.entityMotion?.(entity.id);
      return motion ? {ok: true, value: nbt.list("double", motion.map(nbt.double))} : {ok: false, error: "unsupported entity NBT: Motion is unavailable from the host"};
    }
    case "UUID": {
      const uuid = host?.entityUuid?.(entity.id);
      return uuid ? {ok: true, value: {type: "intArray", value: Int32Array.from(uuid)}} : {ok: false, error: "unsupported entity NBT: the host holds no Java UUID for the entity"};
    }
    case "Dimension": return entity.type === "minecraft:player"
      ? {ok: true, value: nbt.string(dimensionId(entity.dimension))}
      : {ok: false, error: "no elements match the path"};
  }
}

export function unsupportedEntityWrite(path: readonly NbtPathNode[] | undefined): string | undefined {
  const [first, second, ...rest] = path ?? [];
  if (first?.kind === "key" && isFallDistance(first.key)) return fallDistanceReason;
  if (first?.kind !== "key" || !isTransformKey(first.key) || rest.length || (second && second.kind !== "index" && second.kind !== "all")) {
    return "writable fields are Pos, Rotation and Motion, optionally followed by a list index";
  }
}

const fail = (error: string): ExecutionResult => ({success: false, error});
function numeric(tag: NbtTag): number {
  if (tag.type === "float") return Math.fround(tag.value);
  return typeof tag.value === "number" || typeof tag.value === "bigint" ? Number(tag.value) : NaN;
}

/** Validate and collect the entire update before handing any fields to the host. */
export function writeVirtualEntity(
  host: ExecutionHost | undefined,
  entity: RuntimeEntity,
  writes: readonly {path: readonly NbtPathNode[]; value: NbtTag}[],
  merge = false,
): ExecutionResult {
  if (entity.type === "minecraft:player") return fail("player NBT cannot be modified");
  if (!host?.writeEntityTransform) return fail("unsupported entity NBT: host cannot update transforms");
  const transform: EntityTransform = {};
  let changed = 0;
  for (const {path, value} of writes) {
    const reason = unsupportedEntityWrite(path);
    if (reason) return fail(`unsupported entity NBT: ${reason}`);
    const key = (path[0] as {key: TransformKey}).key;
    const part = path[1];
    const current = rootValue(host, entity, key);
    if (!current.ok) return fail(current.error);
    if (current.value.type !== "list") return fail("invalid entity NBT vector");
    const before = current.value.value;
    const after = [...before];
    let count = 0;
    if (!part) {
      if (value.type !== "list" || value.value.length !== before.length) return fail(`invalid entity NBT: ${key} requires ${before.length} numbers`);
      // SNBT represents mixed-type list elements as anonymous wrappers.
      after.splice(0, after.length, ...value.value.map(tag => tag.type === "compound" && tag.value.size === 1 ? tag.value.get("") ?? tag : tag));
      count = after.some((tag, i) => tag.type !== before[i]!.type || numeric(tag) !== numeric(before[i]!)) ? 1 : 0;
    } else {
      const index = part.kind === "index" ? (part.index < 0 ? before.length + part.index : part.index) : undefined;
      for (const [i, tag] of before.entries()) {
        if (index !== undefined && i !== index) continue;
        if (tag.type !== value.type || numeric(tag) !== numeric(value)) {
          after[i] = value;
          count++;
        }
      }
    }
    const numbers = after.map(numeric);
    if (numbers.some(n => !Number.isFinite(n))) return fail(`invalid entity NBT: ${key} requires finite numbers`);
    if (!count) continue;
    changed += count;
    if (key === "Rotation") {
      const [yaw, pitch] = numbers.map(Math.fround) as Rotation;
      if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return fail("invalid entity NBT: Rotation exceeds float range");
      transform.rotation = [yaw, Math.max(-90, Math.min(90, pitch % 360))];
    } else if (key === "Motion") {
      transform.motion = numbers.map(n => Math.abs(n) <= 10 ? n : 0) as Position;
    } else transform.position = numbers as Position;
  }
  if (!changed) return fail("nothing changed");
  const outcome = host.writeEntityTransform(entity.id, transform);
  return outcome.success ? {success: true, result: merge ? 1 : changed} : outcome;
}

/** Read one supported path (checked with `unsupportedEntityPath`) from a selected entity. */
export function readVirtualEntityPath(host: ExecutionHost | undefined, entity: RuntimeEntity, path: readonly NbtPathNode[]): VirtualRead {
  const [first, ...rest] = path;
  if (first?.kind !== "key" || !(virtualEntityKeys as readonly string[]).includes(first.key)) return {ok: false, error: "unsupported entity NBT path"};
  const root = rootValue(host, entity, first.key as VirtualKey);
  if (!root.ok) return root;
  const [value] = getNbtPath(root.value, rest);
  return value ? {ok: true, value} : {ok: false, error: "no elements match the path"};
}
