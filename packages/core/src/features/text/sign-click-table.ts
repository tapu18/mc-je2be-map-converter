// Shared by the converter and the game bundle. No parser or rewriter imports.

/** One converter-validated line command: serialized IR and its terminal native delegate. */
export interface SignClickLine { command: string; native?: string }

/** Clicks of one sign. `id` is the BE block type that must still be at the position. */
export interface SignClicks {
  id: string;
  front: SignClickLine[];
  back: SignClickLine[];
  /** Java SignBlock.getYRotationDegrees. */
  yaw: number;
  /** Java SignBlock.getSignHitboxCenterPosition, x and z within the block. */
  center: [number, number];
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
