import { copyNbt, dimensionId, type Block, type BlockNbtRead, type NbtCompound, type Position } from "@je2be/core/host";
import { probeHooks } from "./probe-hooks.ts";

// What a runtime tick has read from blocks, so that lines which test the same container do not read it from Bedrock
// again (#1320). Between `begin` and `end` only the runtime changes blocks, and it says so here. Outside a tick (player
// events, load, command blocks) nothing is kept.

/** `execute if blocks` can read 32768 positions; repeated reads are of a few. */
const LIMIT = 4096;
const keyOf = (dimension: string, [x, y, z]: Position) => `${dimensionId(dimension)} ${x} ${y} ${z}`;

export class BlockReads {
  private ticking = false;
  /** Depth of `changing`. Commands inside a native one (a Bedrock function) change blocks between the runtime's reads. */
  private changes = 0;
  private readonly nbt = new Map<string, NbtCompound>();
  private readonly states = new Map<string, readonly Block[]>();

  begin(): void { this.clear(); this.ticking = true; }
  end(): void { this.clear(); this.ticking = false; }
  private clear(): void { this.nbt.clear(); this.states.clear(); }

  /** Run something that may change any block. */
  changing<T>(run: () => T): T {
    this.clear();
    this.changes++;
    try { return run(); } finally { this.changes--; }
  }
  /** Run something that changes only the block entity or the states of one block. */
  changingAt<T>(dimension: string, position: Position, run: () => T): T {
    try { return run(); } finally {
      const key = keyOf(dimension, position);
      this.nbt.delete(key);
      // The blocks over and under a vine tell its stem from its tip.
      const [x, y, z] = position;
      for (const near of [y - 1, y, y + 1]) this.states.delete(keyOf(dimension, [x, near, z]));
    }
  }

  /**
   * The block entity data. The caller may change what it gets, unless `shared`: then it gets the kept value itself and
   * only reads it. Copying a full container costs a good part of what reading it does.
   */
  readNbt(dimension: string, position: Position, shared: boolean, read: () => BlockNbtRead): BlockNbtRead {
    if (!this.ticking || this.changes) return read();
    const key = keyOf(dimension, position);
    let root = this.nbt.get(key);
    if (!root) {
      const found = read();
      // Missing blocks and failed reads are cheap or may succeed later.
      if (!found || "success" in found) return found;
      if (this.nbt.size < LIMIT) this.nbt.set(key, found);
      root = found;
    } else probeHooks.reuse?.hit("block nbt", key, root, read);
    return shared ? root : copyNbt(root) as NbtCompound;
  }

  readStates<T>(dimension: string, position: Position, read: () => readonly Block[] | T): readonly Block[] | T {
    if (!this.ticking || this.changes) return read();
    const key = keyOf(dimension, position), known = this.states.get(key);
    if (known) {
      // The `nbt` of a candidate is read on demand and checked there.
      const states = (blocks: ReturnType<typeof read>) => Array.isArray(blocks) ? (blocks as readonly Block[]).map(({id, states}) => ({id, states})) : blocks;
      probeHooks.reuse?.hit("block states", key, states(known), () => states(read()));
      return known;
    }
    const found = read();
    if (Array.isArray(found) && this.states.size < LIMIT) this.states.set(key, found);
    return found;
  }
}
