// Java block states that Bedrock loses (#1341): the `facing` of buttons and levers on floors and ceilings. The runtime
// remembers them per position. Shared by the converter and the game bundle.
import type { ArgumentValue } from "../../command/arguments.ts";
import type { CommandIR } from "../../command/parser.ts";

export const facings = ["north", "south", "west", "east"] as const;
export type HorizontalFacing = typeof facings[number];
type States = Readonly<Record<string, string>>;
type Point = readonly [number, number, number];
export type BlockValue = Extract<ArgumentValue, { kind: "block" }>;

/** Blocks attached to a face, whose `facing` Bedrock keeps only on walls. */
export const losesFacing = (id: string): boolean => /^minecraft:(?:\w+_button|lever)$/.test(id);

/**
 * The facing to remember for a placed block, or undefined when Bedrock shows it. States that a command leaves out have
 * Java's defaults, `face=wall` and `facing=north`.
 */
export function rememberedFacing(id: string, states: States): HorizontalFacing | undefined {
  if (!losesFacing(id) || (states.face ?? "wall") === "wall") return;
  return facings.find(facing => facing === (states.facing ?? "north"));
}

/** Whether a condition can only be judged with a remembered facing. */
export const testsLostFacing = (block: BlockValue): boolean =>
  !block.tag && !block.nbt && losesFacing(block.id) && block.states.facing !== undefined && block.states.face !== "wall";

/** The block that a `fill … replace` or `clone … filtered` selects by a lost facing. */
export function lostFacingFilter(command: NonNullable<CommandIR["command"]>): BlockValue | undefined {
  if (command.name !== "fill" && command.name !== "clone") return;
  const filter = command.nodes.find(node => node.kind === "argument" && node.name === "filter")?.value;
  return filter?.kind === "block" && testsLostFacing(filter) ? filter : undefined;
}

/** Remembered blocks of a dimension or structure: x, y, z and the index in `facings`, one after another. */
export type FacingList = number[];

/** What the converter hands to the runtime. */
export interface RememberedBlocks {
  /** Bedrock block type by Java ID, for the blocks that conditions of this world name. */
  types: [java: string, bedrock: string][];
  /** The saved terrain by Java dimension ID. */
  saved: [dimension: string, blocks: FacingList][];
  /** By the ID of a structure in the pack. */
  structures?: [id: string, size: [number, number, number], blocks: FacingList][];
}

const offsets: Record<HorizontalFacing, readonly [number, number]> = { north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] };
type Turn = "0_degrees" | "90_degrees" | "180_degrees" | "270_degrees";

/** Where Bedrock's `structure load` puts a block of a structure, relative to the minimum corner, and its facing there. */
export function loadedFacing([width, , depth]: Point, [x, y, z]: Point, facing: HorizontalFacing, rotation: string, mirror: string): { at: [number, number, number]; facing: HorizontalFacing } {
  let [dx, dz] = offsets[facing];
  if (mirror.includes("z")) { x = width - 1 - x; dx = -dx; }
  if (mirror.includes("x")) { z = depth - 1 - z; dz = -dz; }
  const turn = <T>(table: Record<Turn, T>): T => table[rotation as Turn] ?? table["0_degrees"];
  const [toX, toZ] = turn({ "0_degrees": [x, z], "90_degrees": [depth - 1 - z, x], "180_degrees": [width - 1 - x, depth - 1 - z], "270_degrees": [z, width - 1 - x] });
  const [ax, az] = turn({ "0_degrees": [dx, dz], "90_degrees": [-dz, dx], "180_degrees": [-dx, -dz], "270_degrees": [dz, -dx] });
  return { at: [toX!, y, toZ!], facing: facings.find(name => offsets[name][0] === ax! + 0 && offsets[name][1] === az! + 0)! };
}
