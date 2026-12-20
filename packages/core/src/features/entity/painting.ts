// Paintings (#1181). Bedrock has no command or script API that places a painting of a given motif, so the runtime loads a
// small `.mcstructure` with one painting. Java keeps a base block (`block_pos`) and computes the center from it.
import { buildMcstructure } from "../../bedrock/mcstructure.ts";
import { nbt, type NbtCompound } from "../../nbt/nbt.ts";
import type { TemplateMirror, TemplateRotation } from "../block_nbt/load-block.ts";

type Point = [number, number, number];
/** Java's `facing` of a painting: 0 south, 1 west, 2 north, 3 east. */
export type PaintingFacing = 0 | 1 | 2 | 3;

/**
 * Java 26.3 variants with width and height. Bedrock names the older ones in CamelCase and those of Java 1.21 like Java;
 * it turns an unknown motif into Kebab (poc/painting).
 */
const variants: Record<string, [width: number, height: number]> = {
  alban: [1, 1], aztec: [1, 1], aztec2: [1, 1], backyard: [3, 4], baroque: [2, 2], bomb: [1, 1], bouquet: [3, 3], burning_skull: [4, 4],
  bust: [2, 2], cavebird: [3, 3], changing: [4, 2], cotan: [3, 3], courbet: [2, 1], creebet: [2, 1], dennis: [3, 3], donkey_kong: [4, 3],
  earth: [2, 2], endboss: [3, 3], fern: [3, 3], fighters: [4, 2], finding: [4, 2], fire: [2, 2], graham: [1, 2], humble: [2, 2],
  kebab: [1, 1], lowmist: [4, 2], match: [2, 2], meditative: [1, 1], orb: [4, 4], owlemons: [3, 3], passage: [4, 2], pigscene: [4, 4],
  plant: [1, 1], pointer: [4, 4], pond: [3, 4], pool: [2, 1], prairie_ride: [1, 2], sea: [2, 1], skeleton: [4, 3], skull_and_roses: [2, 2],
  stage: [2, 2], sunflowers: [3, 3], sunset: [2, 1], tides: [3, 3], unpacked: [4, 4], void: [2, 2], wanderer: [1, 2], wasteland: [1, 1],
  water: [2, 2], wind: [2, 2], wither: [2, 2],
};
const classic = new Set(["alban", "aztec", "aztec2", "bomb", "burning_skull", "bust", "courbet", "creebet", "donkey_kong", "earth", "fighters",
  "fire", "graham", "kebab", "match", "pigscene", "plant", "pointer", "pool", "sea", "skeleton", "skull_and_roses", "stage", "sunset", "void",
  "wanderer", "wasteland", "water", "wind", "wither"]);

const short = (variant: string): string => variant.replace(/^minecraft:/, "");
/** The size of a Java variant, or undefined for one that Bedrock does not have. */
export function paintingSize(variant: string): [number, number] | undefined {
  return Object.hasOwn(variants, short(variant)) && (variant.startsWith("minecraft:") || !variant.includes(":")) ? variants[short(variant)] : undefined;
}
export const paintingVariantIds = (): string[] => Object.keys(variants).map(name => "minecraft:" + name);

export function bedrockMotif(variant: string): string {
  const name = short(variant);
  return classic.has(name) ? name.split("_").map(part => part[0]!.toUpperCase() + part.slice(1)).join("") : name;
}

/** Steps along the facing, and along its counterclockwise neighbor (where Java moves an even width). */
const forward: Record<PaintingFacing, [number, number]> = {0: [0, 1], 1: [-1, 0], 2: [0, -1], 3: [1, 0]};
const left: Record<PaintingFacing, [number, number]> = {0: [1, 0], 1: [0, 1], 2: [-1, 0], 3: [0, -1]};

/** Java's center of a painting: 1/32 off the wall, and half a block toward the counterclockwise side and up for an even size. */
export function paintingCenter([x, y, z]: Readonly<Point>, facing: PaintingFacing, [width, height]: readonly [number, number]): Point {
  const side = width % 2 ? 0 : 0.5, up = height % 2 ? 0 : 0.5, [fx, fz] = forward[facing], [lx, lz] = left[facing];
  return [x + 0.5 - 0.46875 * fx + side * lx + 0, y + 0.5 + up, z + 0.5 - 0.46875 * fz + side * lz + 0];
}

/** Java's base block of a painting moved to a point: the block that contains it. */
export const paintingBlock = (point: Readonly<Point>): Point => point.map(Math.floor) as Point;

/** Java turns a hanging entity of a template, then mirrors it (scenarios/datapack/load-structure-paintings). */
export function templateFacing(facing: PaintingFacing, rotation: TemplateRotation, mirror: TemplateMirror): PaintingFacing {
  const turned = (facing + {none: 0, clockwise_90: 1, "180": 2, counterclockwise_90: 3}[rotation]) % 4;
  if (mirror === "front_back" && turned % 2) return (4 - turned) as PaintingFacing;
  if (mirror === "left_right" && !(turned % 2)) return (2 - turned + 4) % 4 as PaintingFacing;
  return turned as PaintingFacing;
}

export const paintingStructureId = (variant: string, facing: PaintingFacing): string => `je2be:painting_${short(variant)}_${facing}`;

/** One painting in a block. The runtime loads it at the block that holds the painting's center. */
function paintingStructure(variant: string, facing: PaintingFacing): Uint8Array {
  const center = paintingCenter([0, 0, 0], facing, paintingSize(variant)!), offset = paintingBlock(center);
  const entity: NbtCompound = nbt.compound({
    identifier: nbt.string("minecraft:painting"), Motif: nbt.string(bedrockMotif(variant)),
    // Bedrock's directions are those of Java; `Dir` is its older field.
    Direction: nbt.byte(facing), Dir: nbt.byte([2, 1, 0, 3][facing]!),
    Pos: nbt.list("float", center.map((n, i) => nbt.float(n - offset[i]!))),
    // Bedrock sets the yaw from the direction again: 180° minus Java's.
    Rotation: nbt.list("float", [nbt.float((180 - facing * 90 + 360) % 360), nbt.float(0)]),
    Motion: nbt.list("float", [0, 0, 0].map(nbt.float)), Tags: nbt.list("string", []), definitions: nbt.list("string", []),
    UniqueID: {type: "long", value: -4294967296n}, Sitting: nbt.byte(0), internalComponents: nbt.compound({}),
  });
  return buildMcstructure({size: [1, 1, 1], blocks: [], fillAir: false, entities: [entity]});
}

/** Every painting the runtime can place: each variant in each facing. */
export function paintingStructures(): [string, Uint8Array][] {
  return paintingVariantIds().flatMap(variant => ([0, 1, 2, 3] as const).map(facing => [paintingStructureId(variant, facing), paintingStructure(variant, facing)] as [string, Uint8Array]));
}
