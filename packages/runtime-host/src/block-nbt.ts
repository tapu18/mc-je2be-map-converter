import { world, type Block, type Container } from "@minecraft/server";
import { nbt } from "../../core/src/nbt/nbt.ts";
import type { ExecutionHost, Position } from "../../core/src/runtime/context.ts";

const at = (dimension: string, [x, y, z]: Position) => world.getDimension(dimension).getBlock({x, y, z});

function inventory(block: Block): Container | undefined {
  const container = block.getComponent("minecraft:inventory")?.container;
  // Java serializes each half of a double chest separately.
  if (container?.size === 54 && (block.typeId === "minecraft:chest" || block.typeId === "minecraft:trapped_chest")) return;
  return container;
}

function stacks(container: Container) {
  const occupied = [];
  for (let slot = 0; slot < container.size; slot++) {
    const item = container.getItem(slot);
    if (item) occupied.push({slot, item});
  }
  return occupied;
}

export const readBlockNbt: NonNullable<ExecutionHost["readBlockNbt"]> = (dimension, position) => {
  const block = at(dimension, position);
  if (!block) return;
  return virtualBlockNbt(block, position);
};

/** The optional position adds coordinates to Java block entity queries that expose them. */
export function virtualBlockNbt(block: Block, position?: Position) {
  const sign = block.getComponent("minecraft:sign");
  const container = inventory(block);
  if (!sign && !container) return;
  const root = nbt.compound({});
  if (position) {
    const [x, y, z] = position;
    root.value.set("x", nbt.int(x));
    root.value.set("y", nbt.int(y));
    root.value.set("z", nbt.int(z));
  }
  if (sign) root.value.set("is_waxed", nbt.byte(Number(sign.isWaxed)));
  if (container) {
    root.value.set("Items", nbt.list("compound", stacks(container).map(({slot, item}) =>
      nbt.compound({Slot: nbt.byte(slot), count: nbt.int(item.amount), Count: nbt.byte(item.amount)}))));
  }
  return root;
}

const fail = (error: string) => ({success: false as const, error});
const saved = {success: true, result: 1} as const;

export const blockNbtStore: NonNullable<ExecutionHost["blockNbtStore"]> = (dimension, position, path) => {
  const block = at(dimension, position);
  if (!block) return fail("block NBT store target is not loaded");
  const [first, second, third] = path;
  if (path.length === 1 && first?.kind === "key" && first.key === "is_waxed") {
    const sign = block.getComponent("minecraft:sign");
    if (!sign) return fail("block NBT store target is not a sign");
    return value => { sign.setWaxed(Number(value.value) !== 0); return saved; };
  }
  if (path.length === 3 && first?.kind === "key" && first.key === "Items" && second?.kind === "index"
    && third?.kind === "key" && (third.key === "Count" || third.key === "count")) {
    const container = inventory(block);
    if (!container) return fail("unsupported block NBT: target has no supported inventory");
    return value => {
      const entry = stacks(container).at(second.index);
      if (!entry) return fail("nothing changed");
      const raw = Math.floor(Number(value.value));
      if (!Number.isFinite(raw)) return fail("invalid block NBT stack count");
      // Legacy Count is read as a signed byte. The current item codec defaults nonpositive counts to one.
      const count = third.key === "Count" ? (raw << 24) >> 24 : Math.max(1, raw);
      if (count > entry.item.maxAmount) return fail("unsupported block NBT: count exceeds the Bedrock stack range");
      if (count <= 0) container.setItem(entry.slot);
      else {
        entry.item.amount = count;
        container.setItem(entry.slot, entry.item);
      }
      return saved;
    };
  }
  return fail("unsupported block NBT: writable paths are sign is_waxed and container Items[n].count");
};
