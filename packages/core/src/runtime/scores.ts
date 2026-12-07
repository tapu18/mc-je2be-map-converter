const eventCriteria = {
  "deathCount": "deathCount",
  "custom:deaths": "minecraft.custom:minecraft.deaths",
  "custom:leave_game": "minecraft.custom:minecraft.leave_game",
  "custom:play_time": "minecraft.custom:minecraft.play_time",
  "custom:sneak_time": "minecraft.custom:minecraft.sneak_time",
  "used:carrot_on_a_stick": "minecraft.used:minecraft.carrot_on_a_stick",
  "used:warped_fungus_on_a_stick": "minecraft.used:minecraft.warped_fungus_on_a_stick",
  "used:iron_pickaxe": "minecraft.used:minecraft.iron_pickaxe",
  "used:stone_pickaxe": "minecraft.used:minecraft.stone_pickaxe",
  "mined:oak_log": "minecraft.mined:minecraft.oak_log",
  "mined:iron_ore": "minecraft.mined:minecraft.iron_ore",
  "mined:wheat": "minecraft.mined:minecraft.wheat",
  "mined:red_mushroom": "minecraft.mined:minecraft.red_mushroom",
  "mined:brown_mushroom": "minecraft.mined:minecraft.brown_mushroom",
} as const;

export type EventCriterion = typeof eventCriteria[keyof typeof eventCriteria];

export function eventCriterion(criterion: string | undefined): EventCriterion | undefined {
  if (criterion === "deathCount") return criterion;
  if (!criterion?.includes(":")) return undefined;
  const key = criterion.replace(/^minecraft\./, "").replace(":minecraft.", ":");
  return Object.hasOwn(eventCriteria, key) ? eventCriteria[key as keyof typeof eventCriteria] : undefined;
}

/** Runtime-owned Java scoreboard state. Values are signed 32-bit integers. */
export class Scoreboard {
  readonly objectives = new Map<string, Map<string, number>>();

  readonly triggers = new Map<string, Set<string>>();

  readonly eventCriteria = new Map<string, EventCriterion>();

  readonly displayNames = new Map<string, string>();
  readonly displaySlots = new Map<string, string>();
  readonly playerNames = new Map<string, Map<string, string>>();
  /**
   * Counts changes through the methods below to objectives, values, display names and display slots, so a host can skip
   * comparing copies when nothing changed (#770). Writing the maps directly does not count. Not part of the state's value.
   */
  #revision = 0;
  get revision(): number { return this.#revision; }

  addObjective(name: string, criterion?: string, displayName = name): boolean {
    if (this.objectives.has(name)) return false;
    this.#revision++;
    this.objectives.set(name, new Map());
    this.displayNames.set(name, displayName);
    this.playerNames.set(name, new Map());
    if (criterion === "trigger") this.triggers.set(name, new Set());
    const event = eventCriterion(criterion);
    if (event) this.eventCriteria.set(name, event);
    return true;
  }

  removeObjective(name: string): boolean {
    this.#revision++;
    this.displayNames.delete(name);
    this.playerNames.delete(name);
    for (const [slot, id] of this.displaySlots) if (id === name) this.displaySlots.delete(slot);
    this.triggers.delete(name);
    this.eventCriteria.delete(name);
    return this.objectives.delete(name);
  }
  get(holder: string, objective: string): number | undefined { return this.objectives.get(objective)?.get(holder); }

  set(holder: string, objective: string, value: number): boolean {
    const scores = this.objectives.get(objective);
    if (!scores || !Number.isInteger(value) || value < -2147483648 || value > 2147483647) return false;
    scores.set(holder, value);
    this.#revision++;
    return true;
  }

  setDisplaySlot(slot: string, objective: string | undefined): void {
    this.#revision++;
    if (objective === undefined) this.displaySlots.delete(slot); else this.displaySlots.set(slot, objective);
  }

  setDisplayName(objective: string, label: string): void {
    this.#revision++;
    this.displayNames.set(objective, label);
  }

  /** Remove the holder's scores and return how many were removed. Java reports success either way. */
  reset(holder: string, objective?: string): number {
    this.#revision++;
    if (objective !== undefined) { this.playerNames.get(objective)?.delete(holder); this.triggers.get(objective)?.delete(holder); return this.objectives.get(objective)?.delete(holder) ? 1 : 0; }
    for (const names of this.playerNames.values()) names.delete(holder);
    for (const enabled of this.triggers.values()) enabled.delete(holder);
    let count = 0;
    for (const scores of this.objectives.values()) if (scores.delete(holder)) count++;
    return count;
  }

  change(holder: string, objective: string, amount: number, subtract = false): number | undefined {
    if (!Number.isInteger(amount) || amount < 0 || amount > 2147483647 || !this.objectives.has(objective)) return undefined;
    const value = ((this.get(holder, objective) ?? 0) + (subtract ? -amount : amount)) | 0;
    this.set(holder, objective, value);
    return value;
  }

  /** Java treats an unset source as 0 and creates it (datapack/score-selector-holders). */
  operation(target: string, objective: string, op: ScoreOperation, source: string, sourceObjective: string): number | undefined {
    if (!this.objectives.has(objective) || !this.objectives.has(sourceObjective)) return undefined;
    const rhs = this.get(source, sourceObjective) ?? 0;
    this.set(source, sourceObjective, rhs);
    const lhs = this.get(target, objective) ?? 0;
    if ((op === '/=' || op === '%=') && rhs === 0) return undefined;
    let result: number;
    switch (op) {
      case '=': result = rhs; break;
      case '+=': result = (lhs + rhs) | 0; break;
      case '-=': result = (lhs - rhs) | 0; break;
      case '*=': result = Math.imul(lhs, rhs); break;
      case '/=': result = Math.floor(lhs / rhs) | 0; break;
      case '%=': result = (lhs - Math.floor(lhs / rhs) * rhs) | 0; break;
      case '<': result = Math.min(lhs, rhs); break;
      case '>': result = Math.max(lhs, rhs); break;
      case '><': result = rhs; this.set(source, sourceObjective, lhs); break;
    }
    this.set(target, objective, result);
    return result;
  }
}

export type ScoreOperation = '=' | '+=' | '-=' | '*=' | '/=' | '%=' | '<' | '>' | '><';
