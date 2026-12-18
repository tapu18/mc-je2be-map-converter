// LOAD structure blocks (#1048). Bedrock commands cannot read or write their name, and Bedrock loads nothing on a
// pulse within one tick, so the pack holds the block's settings and places the template itself.
// Java's rules: poc/structure-block/results.java.json. Shared by the converter and the game bundle.
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";

export type TemplateRotation = "none" | "clockwise_90" | "180" | "counterclockwise_90";
export type TemplateMirror = "none" | "front_back" | "left_right";

export interface LoadBlock {
  /** Template ID as Java saves it; empty when unset or invalid. */
  name: string;
  offset: [number, number, number];
  rotation: TemplateRotation;
  mirror: TemplateMirror;
  ignoreEntities: boolean;
  /** Java loads only when the power turns on, and saves this with the block. */
  powered: boolean;
}
/** LOAD blocks keyed by `dimension x y z` (`containerLockKey`). */
export type LoadBlockTable = [string, LoadBlock][];

/** The name Java keeps of a written value: an ID with its namespace, or empty for anything it cannot parse. */
export function structureName(tag: NbtTag | undefined): string {
  const match = tag?.type === "string" ? /^(?:([a-z0-9_.-]*):)?([a-z0-9_./-]*)$/.exec(tag.value) : null;
  return !match || !match[0] ? "" : `${match[1] || "minecraft"}:${match[2]}`;
}

const rotationNames: Record<TemplateRotation, string> = {none: "NONE", clockwise_90: "CLOCKWISE_90", "180": "CLOCKWISE_180", counterclockwise_90: "COUNTERCLOCKWISE_90"};
const mirrorNames: Record<TemplateMirror, string> = {none: "NONE", front_back: "FRONT_BACK", left_right: "LEFT_RIGHT"};
/** Java keeps the default for an unknown name. */
const named = <T extends string>(names: Record<T, string>, tag: NbtTag | undefined): T =>
  (Object.keys(names) as T[]).find(key => names[key] === tag?.value) ?? "none" as T;
export const templateRotation = (tag: NbtTag | undefined): TemplateRotation => named(rotationNames, tag);
export const templateMirror = (tag: NbtTag | undefined): TemplateMirror => named(mirrorNames, tag);

/** The block entity keys that commands can read. */
export const loadBlockKeys = ["name", "mode", "posX", "posY", "posZ", "rotation", "mirror", "ignoreEntities", "powered"] as const;
export const loadBlockNbt = (block: LoadBlock): NbtCompound => nbt.compound({
  name: nbt.string(block.name), mode: nbt.string("LOAD"),
  posX: nbt.int(block.offset[0]), posY: nbt.int(block.offset[1]), posZ: nbt.int(block.offset[2]),
  rotation: nbt.string(rotationNames[block.rotation]), mirror: nbt.string(mirrorNames[block.mirror]),
  ignoreEntities: nbt.byte(Number(block.ignoreEntities)), powered: nbt.byte(Number(block.powered)),
} satisfies Record<typeof loadBlockKeys[number], NbtTag>);

const bedrockRotations: Record<TemplateRotation, string> = {none: "0_degrees", clockwise_90: "90_degrees", "180": "180_degrees", counterclockwise_90: "270_degrees"};
const bedrockMirrors: Record<TemplateMirror, string> = {none: "none", front_back: "z", left_right: "x"};

/** Java rotates and mirrors around the origin. Bedrock uses the minimum corner of the transformed volume. */
export function bedrockTemplate([width, , depth]: readonly [number, number, number], rotation: TemplateRotation, mirror: TemplateMirror): {dx: number; dz: number; rotation: string; mirror: string} {
  const x = (width - 1) * (mirror === "front_back" ? -1 : 1);
  const z = (depth - 1) * (mirror === "left_right" ? -1 : 1);
  const [dx, dz] = ({
    none: [x, z], clockwise_90: [-z, x], "180": [-x, -z], counterclockwise_90: [z, -x],
  } as const)[rotation];
  // Adding zero turns -0 into 0.
  return {dx: Math.min(dx, 0) + 0, dz: Math.min(dz, 0) + 0, rotation: bedrockRotations[rotation], mirror: bedrockMirrors[mirror]};
}
