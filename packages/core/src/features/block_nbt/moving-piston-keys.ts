// What the converter and the host share about moving pistons (#1420).

/** The key under which the host names the block that a moving piston carries. Java's `blockState` differs between versions. */
export const movingBlockKey = "je2be:moving_block";
/** Java's single values of a moving piston. */
export const movingPistonValues = ["progress", "extending", "facing", "source"] as const;
/**
 * The piston of the bundled moving blocks, from the block. A piston is at most 13 blocks from what it moves, so the
 * bundled block and the copy of the world's, placed for the same piston, are never in the same place.
 */
export const movingPistonOffset = [0, -14, 0] as const;
/** For each compared block: the Java ID, and the number of its Bedrock states. */
export type MovingBlockTable = [id: string, states: number][];
export const movingStructureId = (block: number, state: number, extending: boolean): string => `je2be:moving_${block}_${state}_${extending ? 1 : 0}`;
