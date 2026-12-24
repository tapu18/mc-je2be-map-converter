// Shared by the converter and the game bundle. No parser or rewriter imports.

/** One converter-validated line command: serialized IR and its terminal native delegate. */
export interface SignClickLine { command: string; native?: string }

/** Clicks of one sign. `id` is the BE block type that must still be at the position. */
export interface SignClicks {
  id: string;
  front: SignClickLine[];
  back: SignClickLine[];
  /** The facing when the clicks were registered. The block may have been turned since (#1348). */
  yaw: SignFacing["yaw"];
  center: SignFacing["center"];
}

export interface SignFacing {
  /** Java SignBlock.getYRotationDegrees. */
  yaw: number;
  /** Java SignBlock.getSignHitboxCenterPosition, x and z within the block. */
  center: [number, number];
}

const horizontalYaw: Readonly<Record<string, number>> = {south: 0, west: 90, north: 180, east: 270};
// WallSignBlock shapes: a 2-pixel plate against the block behind the front face.
const wallCenter: Readonly<Record<string, readonly [number, number]>> = {north: [0.5, 0.9375], south: [0.5, 0.0625], west: [0.9375, 0.5], east: [0.0625, 0.5]};

/** Facing of a wall sign, or of a hanging sign on the side of a block, which hangs at the block center. */
export function wallSignFacing(facing: string, hanging: boolean): SignFacing | undefined {
  const yaw = horizontalYaw[facing], center = wallCenter[facing];
  if (yaw !== undefined && center) return {yaw, center: hanging ? [0.5, 0.5] : [center[0], center[1]]};
}

/** Facing of a standing sign or a hanging sign below a block, from its rotation in 16 steps. */
export function standingSignFacing(rotation: number): SignFacing | undefined {
  if (Number.isInteger(rotation) && rotation >= 0 && rotation <= 15) return {yaw: rotation * 22.5, center: [0.5, 0.5]};
}

const bedrockFacing: Readonly<Record<number, string>> = {2: "north", 3: "south", 4: "west", 5: "east"};

/** The same facing from the states of a Bedrock sign block. `hanging` is false for a hanging sign on the side of a block. */
export function bedrockSignFacing(states: Readonly<Record<string, string | number | boolean>>): SignFacing | undefined {
  const {hanging, ground_sign_direction: rotation, facing_direction: facing} = states;
  return rotation === undefined || hanging === false
    ? wallSignFacing(bedrockFacing[Number(facing)] ?? "", hanging !== undefined)
    : standingSignFacing(Number(rotation));
}

/** Placed sign clicks keyed by `dimension x y z`. */
export type SignClickTable = [string, SignClicks][];
export const signClickKey = (dimension: string, [x, y, z]: readonly [number, number, number]) => `${dimension} ${x} ${y} ${z}`;

/** Java SignBlockEntity.getSlotPlayerIsFacing, using the player's feet x and z. */
export function signSideFacing(sign: Pick<SignClicks, "yaw" | "center">, block: readonly [number, number, number], player: readonly [number, number]): "front" | "back" {
  const dx = player[0] - (block[0] + sign.center[0]);
  const dz = player[1] - (block[2] + sign.center[1]);
  const angle = Math.fround(Math.atan2(dz, dx) * 57.2957763671875) - 90;
  // Mth.degreesDifferenceAbs: the absolute wrapped difference in [0, 180].
  const difference = Math.abs(((((angle - sign.yaw) % 360) + 540) % 360) - 180);
  return difference <= 90 ? "front" : "back";
}
