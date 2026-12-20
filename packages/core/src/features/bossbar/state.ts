import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";

export const bossbarColors = ["pink", "blue", "red", "green", "yellow", "purple", "white"] as const;
export const bossbarStyles = ["progress", "notched_6", "notched_10", "notched_12", "notched_20"] as const;

export interface Bossbar {
  name: NbtTag;
  value: number;
  max: number;
  visible: boolean;
  color: typeof bossbarColors[number];
  style: typeof bossbarStyles[number];
  /** Player names, the runtime's player identity. Java keeps a player who left, also across a restart. */
  players: ReadonlySet<string>;
}

/**
 * A bar in the shape of Java's `custom_boss_events.dat`, which omits defaults (`Visible` defaults to false there),
 * so that saved bars can be read the same way (#657). `Players` holds names here and UUID int arrays in Java.
 */
export function bossbarNbt(bar: Bossbar): NbtCompound {
  return nbt.compound({
    Name: bar.name, Value: nbt.int(bar.value), Max: nbt.int(bar.max), Visible: nbt.byte(bar.visible ? 1 : 0),
    Color: nbt.string(bar.color), Overlay: nbt.string(bar.style),
    Players: nbt.list("string", [...bar.players].sort().map(name => nbt.string(name))),
  });
}

export function readBossbarNbt({value: fields}: NbtCompound): Bossbar {
  const number = (key: string, fallback: number): number => {
    const tag = fields.get(key);
    if (tag && tag.type !== "int" && tag.type !== "byte") throw Error(`invalid bossbar ${key}`);
    return tag?.value ?? fallback;
  };
  const choice = <T extends string>(key: string, values: readonly T[], fallback: T): T => {
    const tag = fields.get(key);
    const found = tag ? values.find(value => value === tag.value) : fallback;
    if (found === undefined) throw Error(`invalid bossbar ${key}`);
    return found;
  };
  const name = fields.get("Name"), players = fields.get("Players");
  if (!name || players && players.type !== "list") throw Error("invalid bossbar");
  return {
    name, value: number("Value", 0), max: number("Max", 100), visible: number("Visible", 0) !== 0,
    color: choice("Color", bossbarColors, "white"), style: choice("Overlay", bossbarStyles, "progress"),
    players: new Set((players?.value ?? []).flatMap(tag => tag.type === "string" ? [tag.value] : [])),
  };
}

/** Custom boss bars by ID. Change bars only through `update`, which marks them for the next commit and display. */
export class BossbarState {
  private readonly entries = new Map<string, Bossbar>();
  private changed = new Set<string>();
  /** Increases with every change. */
  revision = 0;

  get bars(): ReadonlyMap<string, Readonly<Bossbar>> { return this.entries; }
  get(id: string): Readonly<Bossbar> | undefined { return this.entries.get(id); }

  add(id: string, name: NbtTag): boolean {
    if (this.entries.has(id)) return false;
    this.restore(id, {name, value: 0, max: 100, visible: true, color: "white", style: "progress", players: new Set()});
    return true;
  }
  restore(id: string, bar: Bossbar): void {
    this.entries.set(id, bar);
    this.mark(id);
  }
  remove(id: string): boolean {
    if (!this.entries.delete(id)) return false;
    this.mark(id);
    return true;
  }
  /** `bar` may have been removed since it was read, as by the command whose result is stored in it. */
  update(id: string, bar: Readonly<Bossbar>, change: Partial<Bossbar>): void {
    Object.assign(bar, change);
    if (this.entries.get(id) === bar) this.mark(id);
  }
  /** IDs changed since the last call. */
  takeChanged(): ReadonlySet<string> {
    const taken = this.changed;
    this.changed = new Set();
    return taken;
  }
  private mark(id: string): void {
    this.changed.add(id);
    this.revision++;
  }
}
