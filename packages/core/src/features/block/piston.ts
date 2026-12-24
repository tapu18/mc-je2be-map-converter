// The `extended` of a piston base (#1421). Bedrock keeps it in the block's piston component, not in a block state.
import type { Block } from "../../runtime/context.ts";

/** `BlockPistonState` of the Script API. */
export type PistonState = "Expanded" | "Expanding" | "Retracted" | "Retracting";

/**
 * The Java blocks that a Bedrock piston base stands for, from those that differ only in `extended`. Java shows the base as
 * extended from the start of the push, and as a `moving_piston` until it is back (piston-extended.servers.test.ts).
 */
export function pistonCandidates(candidates: readonly Block[], state: PistonState | undefined): readonly Block[] {
  const base = candidates[0];
  if (!state || !base) return candidates;
  if (state === "Retracting") {
    const type = base.id === "minecraft:sticky_piston" ? "sticky" : "normal";
    return [{ kind: "block", id: "minecraft:moving_piston", states: { facing: base.states.facing!, type }, tag: false }];
  }
  const extended = String(state !== "Retracted");
  return candidates.filter(({ states }) => states.extended === extended);
}
