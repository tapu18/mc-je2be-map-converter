import { world, type Dimension } from "@minecraft/server";

const known = new Map<string, Dimension>();

/**
 * `world.getDimension`, asked once per ID: a tick can need it hundreds of times (#1507). The object stays usable and
 * current for the life of the script (`entity-by-id.servers.test.ts`). An unknown ID throws every time.
 */
export function dimensionOf(id: string): Dimension {
  let dimension = known.get(id);
  if (!dimension) known.set(id, dimension = world.getDimension(id));
  return dimension;
}
