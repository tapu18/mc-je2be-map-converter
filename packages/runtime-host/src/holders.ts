import { DisplaySlotId, ScoreboardIdentityType, world, type Entity, type Player, type ScoreboardIdentity, type ScoreboardObjective } from "@minecraft/server";
import type { RuntimeState } from "@je2be/core/host";

/**
 * The BE score target for a runtime holder. Runtime holders are player names and
 * non-player entity IDs (`scoreHolder`). An online player or a loaded entity receives
 * the score on its own scoreboard identity; other names stay fake players. A numeric
 * holder outside the 32-bit range is taken as the ID of an unloaded entity: it never
 * becomes a fake player and its projection waits until the entity is loaded.
 */
export type HolderTarget = { kind: "entity"; entity: Entity } | { kind: "fake"; name: string } | { kind: "unavailable" };
const int32 = (holder: string) => { const value = Number(holder); return value >= -2147483648 && value <= 2147483647; };
export function holderTarget(holder: string, players = onlinePlayers()): HolderTarget {
  const player = players.get(holder);
  if (player?.isValid) return {kind: "entity", entity: player};
  if (!/^-?\d+$/.test(holder)) return {kind: "fake", name: holder};
  let found: Entity | undefined;
  try { found = world.getEntity(holder); } catch { found = undefined; }
  if (found?.isValid && found.typeId !== "minecraft:player") return {kind: "entity", entity: found};
  return int32(holder) ? {kind: "fake", name: holder} : {kind: "unavailable"};
}
export function onlinePlayers(): Map<string, Player> { return new Map(world.getPlayers().map(player => [player.name, player])); }
export const identityHolder = (entity: Entity) => entity.typeId === "minecraft:player" ? (entity as Player).name : entity.id;

export const displaySlots = {sidebar: DisplaySlotId.Sidebar, list: DisplaySlotId.List, below_name: DisplaySlotId.BelowName} as const;

/** Objective labels are readonly; recreate while retaining each actual BE identity and display slot. */
export function labeledObjective(id: string, label: string): {objective: ScoreboardObjective; recreated: boolean} {
  let objective = world.scoreboard.getObjective(id);
  if (objective?.displayName === label) return {objective, recreated: false};
  const scores = objective?.getScores() ?? [];
  const slots = Object.values(displaySlots).flatMap(slot => {
    const options = world.scoreboard.getObjectiveAtDisplaySlot(slot);
    return options?.objective.id === id ? [{slot, sortOrder: options.sortOrder}] : [];
  });
  // Removing the last objective holding an identity invalidates it (including offline players).
  // Keep the identity alive until the replacement owns it. Never reuse an existing objective.
  let anchor: ScoreboardObjective | undefined;
  try {
    if (scores.length) {
      let suffix = 0;
      while (world.scoreboard.getObjective(`je2be_label_${suffix}`)) suffix++;
      anchor = world.scoreboard.addObjective(`je2be_label_${suffix}`, "");
      for (const {participant, score} of scores) anchor.setScore(participant, score);
    }
    if (objective && !world.scoreboard.removeObjective(objective)) throw Error("objective missing");
    objective = world.scoreboard.addObjective(id, label);
    for (const {participant, score} of scores) objective.setScore(participant, score);
    for (const {slot, sortOrder} of slots) world.scoreboard.setObjectiveAtDisplaySlot(slot, {objective, ...(sortOrder !== undefined && {sortOrder})});
    return {objective, recreated: true};
  } finally { if (anchor) world.scoreboard.removeObjective(anchor); }
}

export function projectDisplaySlots(slots: ReadonlyMap<string, string>, previous?: ReadonlyMap<string, string>): void {
  for (const [name, slot] of Object.entries(displaySlots)) {
    if (previous && slots.get(name) === previous.get(name)) continue;
    const id = slots.get(name);
    if (id) {
      const objective = world.scoreboard.getObjective(id);
      if (!objective) throw Error(`display objective missing: ${id}`);
      world.scoreboard.setObjectiveAtDisplaySlot(slot, {objective});
    } else if (!previous || previous.has(name)) world.scoreboard.clearObjectiveAtDisplaySlot(slot);
  }
}

/** Capture native setdisplay changes to managed objectives at the same boundary as native values. */
export function readDisplaySlots(state: RuntimeState): void {
  for (const [name, slot] of Object.entries(displaySlots)) {
    const id = world.scoreboard.getObjectiveAtDisplaySlot(slot)?.objective.id;
    const next = id && state.scores.objectives.has(id) ? id : undefined;
    if (state.scores.displaySlots.get(name) !== next) state.scores.setDisplaySlot(name, next);
  }
}

/**
 * Holder names that `holderTarget` can send to a fake player: names, and numbers in the 32-bit
 * range. A non-player entity's `Entity.id` is outside it (BDS, #331 and #677), so only a player
 * name, or a 32-bit number that is also a loaded entity's ID, can be shadowed by a fake player.
 */
const fakeable = (holder: string) => !/^-?\d+$/.test(holder) || int32(holder);

/**
 * The fake players of one objective by name, read at most once per projection. Writing a holder
 * to its own identity drops a same-named fake player (projected while a player was offline);
 * scanning the participants for each holder made a full projection quadratic in holders (#677).
 * Use one instance per objective for one projection: changes by other code are not tracked.
 */
export class FakePlayers {
  private readonly objective: ScoreboardObjective;
  private byName: Map<string, ScoreboardIdentity[]> | undefined;
  /** Fake names written since the participants were read: their identities may be missing. */
  private readonly stale = new Set<string>();
  constructor(objective: ScoreboardObjective) { this.objective = objective; }
  remove(name: string): void {
    if (!this.byName || this.stale.has(name)) {
      this.byName = new Map();
      this.stale.clear();
      for (const participant of this.objective.getParticipants()) if (participant.type === ScoreboardIdentityType.FakePlayer) {
        const same = this.byName.get(participant.displayName);
        if (same) same.push(participant); else this.byName.set(participant.displayName, [participant]);
      }
    }
    for (const participant of this.byName.get(name) ?? []) this.objective.removeParticipant(participant);
    this.byName.delete(name);
  }
  written(name: string): void { if (this.byName) { this.byName.delete(name); this.stale.add(name); } }
}

/** Write one runtime value (or its absence) to the holder's BE target. */
export function projectHolder(objective: ScoreboardObjective, holder: string, value: number | undefined, players: Map<string, Player>, fakes = new FakePlayers(objective)): boolean {
  const target = holderTarget(holder, players);
  if (target.kind === "unavailable") return false;
  if (target.kind === "entity") { if (fakeable(holder)) fakes.remove(holder); } else fakes.written(holder);
  const participant = target.kind === "entity" ? target.entity : target.name;
  if (value === undefined) {
    if (objective.hasParticipant(participant) && !objective.removeParticipant(participant)) throw Error("score missing");
  } else objective.setScore(participant, value);
  return true;
}

/**
 * Project every runtime score at startup. Unloaded entities are skipped; the session's first
 * sync defers them so that the runtime value replaces BE's saved one when they load.
 */
export function projectAllScores(state: RuntimeState): void {
  const players = onlinePlayers();
  for (const [id, scores] of state.scores.objectives) {
    const {objective} = labeledObjective(id, state.scores.displayNames.get(id) ?? id);
    const fakes = new FakePlayers(objective);
    for (const [holder, score] of scores) projectHolder(objective, holder, score, players, fakes);
  }
  projectDisplaySlots(state.scores.displaySlots);
}

/** The scores of one objective, written through the scoreboard so changes are marked (#573). */
export type ScoreWriter = {keys(): Iterable<string>; set(holder: string, value: number): unknown; delete(holder: string): unknown};

/**
 * Read BE scores back into the runtime map. Fake players, loaded entities and online
 * players are observable; a holder whose target is unavailable (an unloaded entity), whose
 * projection is still deferred, or that is listed in `unsettled` (a player who joined or left
 * since the last projection) keeps its runtime value. An offline player's own identity is not
 * read: BE reports its name as `commands.scoreboard.players.offlinePlayerName` (BDS 1.26.66.1).
 */
export function readScores(objective: ScoreboardObjective, scores: ScoreWriter, players: Map<string, Player>, deferred: Set<string>, unsettled: ReadonlySet<string> = new Set()): void {
  const observed = new Map<string, number>();
  const fakes: [string, ScoreboardIdentity][] = [];
  for (const participant of objective.getParticipants()) {
    if (participant.type === ScoreboardIdentityType.FakePlayer) { fakes.push([participant.displayName, participant]); continue; }
    // getEntity throws for an entity that is not loaded (BDS 1.26.66.1).
    let entity: Entity | undefined;
    try { entity = participant.getEntity(); } catch { continue; }
    if (!entity?.isValid) continue;
    const value = objective.getScore(participant);
    if (value !== undefined) observed.set(identityHolder(entity), value);
  }
  // A fake player shadowed by an online player or loaded entity of the same holder is ignored.
  for (const [name, participant] of fakes) if (!observed.has(name) && holderTarget(name, players).kind === "fake") {
    const value = objective.getScore(participant);
    if (value !== undefined) observed.set(name, value);
  }
  const pending = (holder: string) => unsettled.has(holder) || deferred.has(`${objective.id}\0${holder}`);
  const keep = (holder: string) => pending(holder) || holderTarget(holder, players).kind === "unavailable";
  for (const holder of [...scores.keys()]) if (!observed.has(holder) && !keep(holder)) scores.delete(holder);
  for (const [holder, value] of observed) if (!pending(holder)) scores.set(holder, value);
}
