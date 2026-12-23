import { system, world, type Entity, type EntityDamageSource, type ItemStack, type Player, type PlayerInventoryItemChangeAfterEvent } from "@minecraft/server";
import { achieveAdvancements, itemComponentsProperty, type AdvancementEvent, type ExecutionResult, type ItemOperation, type RewardCall, type RuntimeState } from "@je2be/core/host";
import { attackerOf, carried, credited, creditedPlayer, creditHit, damage, entity, inventoryOf, item, sameStack } from "./advancement-events.ts";
import { hurtByCommand } from "./damage.ts";

// Java grants an advancement inside the command that achieves it and runs the reward before the next line. Bedrock's
// after events arrive when all functions of the tick have run, so the effects of the runtime's own commands are read
// right after each one, and the after events that report them later are skipped here (#1239).

type Change = {player: string; slot: number; before: ItemStack | undefined; after: ItemStack | undefined; started: boolean};
/** What commands of this tick have granted and Bedrock has not reported yet. Its events arrive in the same tick. */
const granted = {tick: -1, hits: [] as string[], deaths: new Set<string>(), changes: [] as Change[]};
function current(): typeof granted {
  if (granted.tick !== system.currentTick) {
    granted.tick = system.currentTick;
    granted.hits = [];
    granted.deaths.clear();
    granted.changes = [];
  }
  return granted;
}

const hitKey = (id: string, {cause, damagingEntity, damagingProjectile}: EntityDamageSource) =>
  JSON.stringify([id, cause, damagingEntity?.id, damagingProjectile?.id]);
/** Whether a command has granted this hit. Each granted hit answers once. */
export function achievedHit(id: string, source: EntityDamageSource): boolean {
  const {hits} = current(), at = hits.length ? hits.indexOf(hitKey(id, source)) : -1;
  if (at >= 0) hits.splice(at, 1);
  return at >= 0;
}
export const achievedDeath = (id: string): boolean => current().deaths.delete(id);
/** One command can write a slot more than once, so its events run from the stack before it to the stack after it. */
export function achievedChange({player, slot, beforeItemStack, itemStack}: PlayerInventoryItemChangeAfterEvent): boolean {
  const {changes} = current(), at = changes.findIndex(change => change.player === player.id && change.slot === slot);
  const change = changes[at];
  if (!change || !change.started && !sameStack(change.before, beforeItemStack)) return false;
  change.started = true;
  if (sameStack(change.after, itemStack)) changes.splice(at, 1);
  return true;
}

/** The hit of the running `damage`, seen in the before event. */
let hit: {victim: Entity; source: EntityDamageSource} | undefined;
export function noteCommandHit(victim: Entity, source: EntityDamageSource): void {
  if (hurtByCommand(victim)) hit = {victim, source};
}

/** Two stacks that differ only in their components count as the same when neither side can tell them apart. */
function unchanged(a: ItemStack | undefined, b: ItemStack | undefined): boolean {
  if (!sameStack(a, b)) return false;
  if (!a || !b) return true;
  return a.isStackable ? a.isStackableWith(b)
    : a.nameTag === b.nameTag && a.getDynamicProperty(itemComponentsProperty) === b.getDynamicProperty(itemComponentsProperty);
}
const alive = (e: Entity) => e.isValid && (e.getComponent("minecraft:health")?.currentValue ?? 0) > 0;
const dead = (e: Entity) => e.isValid && (e.getComponent("minecraft:health")?.currentValue ?? 1) <= 0;
const isPlayer = (e: Entity | undefined): e is Player => e?.typeId === "minecraft:player";

/** Native commands whose effect on the inventory or whose kills Java grants at once. `enchant` is not measured. */
const nativeItems = /(?:^|\srun )(?:give|clear|replaceitem)\s/m, nativeKill = /(?:^|\srun )kill(?:\s|$)/m;

/** Watches the commands of one session. Nothing is read without an advancement that listens to the trigger. */
export class CommandEvents {
  private readonly state: RuntimeState;
  private rewards: RewardCall[] = [];
  constructor(state: RuntimeState) { this.state = state; }

  /** The rewards of what the commands did since the last call. */
  take(): readonly RewardCall[] {
    const {rewards} = this;
    if (rewards.length) this.rewards = [];
    return rewards;
  }
  private achieve(event: AdvancementEvent): void { this.rewards.push(...achieveAdvancements(this.state, event)); }

  native<T>(command: string, run: () => T): T {
    if (nativeItems.test(command)) return this.inventories(() => world.getAllPlayers(), run);
    return nativeKill.test(command) ? this.kills(run) : run();
  }
  /** Java notices what `loot give` adds only when the player ticks, as the after events do. */
  items(operation: ItemOperation, run: () => ExecutionResult): ExecutionResult {
    const ids = operation.kind === "give" || operation.kind === "clear" ? operation.players
      : (operation.kind === "replace" || operation.kind === "lootReplace") && "entities" in operation.to ? operation.to.entities : [];
    return ids.length ? this.inventories(() => ids.map(id => world.getEntity(id)).filter(isPlayer), run) : run();
  }

  private inventories<T>(players: () => Player[], run: () => T): T {
    if (!this.state.advancements.triggers.has("inventory_changed")) return run();
    const before = players().map(player => ({player, stacks: carried(player)}));
    const result = run();
    for (const {player, stacks} of before) {
      if (!player.isValid) continue;
      const after = carried(player), changed = after.flatMap((stack, slot) => unchanged(stacks[slot], stack) ? [] : [slot]);
      if (!changed.length) continue;
      const holder = entity(player), inventory = inventoryOf(after), {size} = player.getComponent("minecraft:inventory")!.container;
      for (const slot of changed) {
        // Bedrock reports no change of armor and the offhand.
        if (slot < size) current().changes.push({player: player.id, slot, before: stacks[slot], after: after[slot], started: false});
        this.achieve({trigger: "inventory_changed", player: holder, inventory, ...(after[slot] && {item: item(after[slot])!})});
      }
    }
    return result;
  }

  damage(run: () => ExecutionResult): ExecutionResult {
    const {triggers} = this.state.advancements;
    if (!triggers.has("player_hurt_entity") && !triggers.has("player_killed_entity") && !triggers.has("entity_hurt_player")) return run();
    hit = undefined;
    const result = run(), dealt = hit as {victim: Entity; source: EntityDamageSource} | undefined;
    hit = undefined;
    if (!result.success || !dealt?.victim.isValid) return result;
    const {victim, source} = dealt, attacker = attackerOf(source);
    current().hits.push(hitKey(victim.id, source));
    if (isPlayer(attacker)) creditHit(victim, attacker);
    // Java grants a fatal hit's kill before the hit itself (#1134).
    if (dead(victim)) this.killed(victim, source);
    if (isPlayer(attacker)) this.achieve({trigger: "player_hurt_entity", player: entity(attacker), entity: entity(victim)});
    if (isPlayer(victim)) this.achieve({trigger: "entity_hurt_player", player: entity(victim), ...damage(source)});
    return result;
  }

  /** A `kill` names no attacker, so only entities that a player has hit recently count. */
  kills<T>(run: () => T): T {
    if (!this.state.advancements.triggers.has("player_killed_entity")) return run();
    const victims = credited().map(id => world.getEntity(id)).filter(e => e !== undefined).filter(alive);
    const result = run();
    for (const victim of victims) if (dead(victim)) this.killed(victim);
    return result;
  }
  private killed(victim: Entity, source?: EntityDamageSource): void {
    current().deaths.add(victim.id);
    const player = creditedPlayer(victim, source && attackerOf(source));
    if (player && player.id !== victim.id) this.achieve({trigger: "player_killed_entity", player: entity(player), entity: entity(victim), ...(source && damage(source))});
  }
}
