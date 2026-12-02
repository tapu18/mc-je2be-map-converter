import { world } from "@minecraft/server";
import type { ExecutionHost } from "../../core/src/runtime/context.ts";

export function lecternPlacer(ids: ReadonlyMap<string, string>): NonNullable<ExecutionHost["placeLectern"]> {
  const fail = (error: string) => ({ success: false as const, error });
  return (dimension, [x, y, z], book, keep) => {
    try {
      const target = world.getDimension(dimension);
      const position = { x, y, z };
      // The structure API queues unloaded placements. Java fails without touching the destination.
      const block = target.getBlock(position);
      if (!block) return fail("lectern destination is not loaded");
      if (keep && !block.isAir) return fail("lectern destination is occupied");
      const id = ids.get(JSON.stringify(book));
      if (!id) return fail("no converted structure for this lectern book");

      if (block.typeId === "minecraft:lectern"
        && block.permutation.getState("minecraft:cardinal_direction") === book.facing
        && !block.permutation.getState("powered_bit")) {
        const item = block.getComponent("minecraft:inventory")?.container?.getItem(0);
        const current = item?.getComponent("minecraft:book");
        if (current?.title === book.title && current.author === book.author && current.pageCount === book.pages.length) {
          const plain = current.contents;
          const raw = current.rawContents;
          // The API has no selected-page or generation getter. Preserve an equivalent book in place.
          if (book.pages.every((text, index) => plain[index] === text || raw[index]?.text === text)) {
            return fail("lectern already has the same book and state");
          }
        }
      }

      world.structureManager.place(id, target, position, { includeEntities: false });
      return { success: true, result: 1 };
    } catch (error) {
      return fail(String(error));
    }
  };
}
