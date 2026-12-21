import {
  armorFactor, attributeValue, bedrockEffect, creativeModifiers, damageBeforeArmor, defaultBase, effectModifiers, javaEntityType, spawnBase, sprintingModifier,
  type AttributeId, type AttributeModifiers, type AttributeRecord, type EntityAttributes, type Position,
} from "@je2be/core/host";
import { EntityDamageCause, GameMode, system, world, type Block, type Entity, type EntityHurtBeforeEvent, type Player, type Vector3 } from "@minecraft/server";
import { isStopped } from "./copper-golem.ts";
import { attempt } from "./host-result.ts";

// Java attributes that commands changed (#961). The entity keeps them, like the other Java state BE has no place for.
// What BE lets scripts change was measured in poc/attribute.

const attributesProperty = "je2be:attributes";
/** The amplifier of the health boost that carries `max_health`, to tell it from one a command gave. */
const boostProperty = "je2be:health_boost";
/** The longest finite effect. A boost that ran for half of it is given again. */
const BOOST_TICKS = 20_000_000;
const HEALTH_PER_LEVEL = 4;

/** A changed entity. `health` is what it had at the last tick, and `boosted` whether our boost carried it. */
type Changed = {attributes: EntityAttributes; health?: number; boosted?: boolean};
const changed = new Map<string, Changed>();

const plays = (entity: Entity): entity is Player => entity.typeId === "minecraft:player";
const typeOf = (entity: Entity) => javaEntityType(entity.typeId);

function load(entity: Entity): Changed | undefined {
  const known = changed.get(entity.id);
  if (known) return known;
  const stored = entity.getDynamicProperty(attributesProperty);
  if (typeof stored !== "string") return;
  const loaded: Changed = {attributes: JSON.parse(stored) as EntityAttributes};
  changed.set(entity.id, loaded);
  return loaded;
}

function ambient(entity: Entity, attribute: AttributeId): AttributeModifiers {
  const modifiers: Record<string, AttributeModifiers[string]> = {};
  for (const {effect, attribute: changes, id, amount, operation} of effectModifiers) {
    if (changes !== attribute) continue;
    const active = entity.getEffect(bedrockEffect(effect)!);
    if (!active || attribute === "max_health" && ownBoost(entity)) continue;
    modifiers[id] = {amount: amount * (active.amplifier + 1), operation};
  }
  if (attribute === "movement_speed" && entity.isSprinting) Object.assign(modifiers, sprintingModifier);
  if (plays(entity) && entity.getGameMode() === GameMode.Creative) Object.assign(modifiers, creativeModifiers[attribute]);
  if (attribute === "armor" || attribute === "armor_toughness") {
    const worn = entity.getComponent("minecraft:equippable");
    const amount = (attribute === "armor" ? worn?.totalArmor : worn?.totalToughness) ?? 0;
    if (amount) modifiers["je2be:equipment"] = {amount, operation: "add_value"};
  }
  return modifiers;
}

/** The entity's value of an attribute, from what commands changed and what the game adds. */
function valueOf(entity: Entity, attribute: AttributeId, {attributes}: Changed): number {
  const record = attributes[attribute];
  const base = record?.base ?? spawnBase(typeOf(entity), attribute, attribute === "max_health" ? nativeMaxHealth(entity) : undefined) ?? 0;
  return attributeValue(attribute, base, record?.modifiers, ambient(entity, attribute));
}

// ---- Maximum health: BE only raises it, by an effect of 4 per level. Lower values and the rest of a level are kept by the current health ----

/** Whether the active health boost is ours and not one a command gave. */
export function ownBoost(entity: Entity): boolean {
  const amplifier = entity.getDynamicProperty(boostProperty);
  if (amplifier === undefined) return false;
  const active = entity.getEffect("health_boost");
  return active?.amplifier === amplifier && active.duration > BOOST_TICKS / 4;
}
/** The maximum health the entity has without any boost. */
function nativeMaxHealth(entity: Entity): number | undefined {
  const health = entity.getComponent("minecraft:health"), boost = entity.getEffect("health_boost");
  return health && health.effectiveMax - (boost ? HEALTH_PER_LEVEL * (boost.amplifier + 1) : 0);
}
/** The maximum health that commands gave an entity; undefined when none did or BE keeps its own. */
export function javaMaxHealth(entity: Entity): number | undefined {
  const known = load(entity);
  // An armor stand's health is not Java's (6 instead of 20), and it takes damage by other rules.
  return known?.attributes.max_health && entity.typeId !== "minecraft:armor_stand" ? valueOf(entity, "max_health", known) : undefined;
}

function applyMaxHealth(entity: Entity): void {
  const wanted = javaMaxHealth(entity), own = ownBoost(entity), active = entity.getEffect("health_boost");
  const native = nativeMaxHealth(entity);
  if (native === undefined) return;
  // A boost that a command gave stays: it already counts in the wanted value.
  if (active && !own) return;
  const levels = wanted === undefined ? 0 : Math.min(256, Math.max(0, Math.ceil((wanted - native) / HEALTH_PER_LEVEL)));
  if ((own ? active!.amplifier + 1 : 0) === levels && (!own || active!.duration > BOOST_TICKS / 2)) return;
  const health = entity.getComponent("minecraft:health")!, current = health.currentValue;
  // A weaker boost does not replace a stronger one, and taking one away cuts the health down.
  if (own) entity.removeEffect("health_boost");
  if (levels) entity.addEffect("health_boost", BOOST_TICKS, {amplifier: levels - 1, showParticles: false});
  entity.setDynamicProperty(boostProperty, levels ? levels - 1 : undefined);
  if (current > 0 && health.currentValue !== current) health.setCurrentValue(Math.min(current, health.effectiveMax));
}

function tickHealth(entity: Entity, known: Changed): void {
  const health = entity.getComponent("minecraft:health");
  if (!known.attributes.max_health || !health || health.currentValue <= 0) {
    delete known.health;
    return;
  }
  // `effect clear` or milk took the boost away and cut the health down to the entity's own maximum.
  const cut = known.boosted && !entity.getEffect("health_boost") && known.health !== undefined && known.health > health.currentValue && health.currentValue >= health.effectiveMax;
  applyMaxHealth(entity);
  if (cut) health.setCurrentValue(Math.min(known.health!, health.effectiveMax));
  const wanted = javaMaxHealth(entity);
  if (wanted !== undefined && health.currentValue > wanted) health.setCurrentValue(wanted);
  known.health = health.currentValue;
  known.boosted = ownBoost(entity);
}

// ---- Values BE keeps in a component or a property ----

/** BE's own speed stands for the default of the Java type, so the change is applied as a ratio. */
function ratio(entity: Entity, attribute: AttributeId, known: Changed): number {
  const usual = defaultBase(typeOf(entity), attribute);
  return usual ? valueOf(entity, attribute, known) / usual : 1;
}

/** BE sets the speed back to its default when an effect or a sprint begins or ends. */
function applyMovement(entity: Entity, known: Changed): void {
  const movement = entity.getComponent("minecraft:movement");
  if (!movement || isStopped(entity)) return;
  const speed = Math.fround(movement.defaultValue * ratio(entity, "movement_speed", known));
  if (Math.abs(movement.currentValue - speed) > 1e-6) movement.setCurrentValue(speed);
}

const flyingDefaults = new Map<string, number>();
function applyFlying(entity: Entity, known: Changed): void {
  const flying = entity.getComponent("minecraft:flying_speed");
  if (!flying) return;
  // The component has no default to read; an entity whose speed nothing changed yet shows its type's.
  const held = entity.getDynamicProperty("je2be:flying_speed");
  const usual = typeof held === "number" ? held : flyingDefaults.get(entity.typeId) ?? flying.value;
  if (held === undefined) entity.setDynamicProperty("je2be:flying_speed", usual);
  flying.value = usual * ratio(entity, "flying_speed", known);
}

/** Apply a changed attribute at once. Java lowers the current health only in the entity's own tick. */
function apply(entity: Entity, attribute: AttributeId, known: Changed): void {
  switch (attribute) {
    case "max_health": return applyMaxHealth(entity);
    case "movement_speed": return applyMovement(entity, known);
    case "flying_speed": return applyFlying(entity, known);
    case "name_tag_distance": entity.nameplateRenderDistance = valueOf(entity, attribute, known);
  }
}

// ---- Host operations ----

function living(id: string): Entity {
  const entity = world.getEntity(id);
  if (!entity?.isValid) throw Error("entity is unavailable");
  return entity;
}
export function readAttributes(id: string) {
  const entity = living(id);
  return {attributes: load(entity)?.attributes ?? {}, ambient: (attribute: AttributeId) => ambient(entity, attribute), nativeMaxHealth: nativeMaxHealth(entity)};
}
export function writeAttribute(id: string, attribute: AttributeId, record: AttributeRecord | undefined): void {
  const entity = living(id), before = load(entity);
  const {[attribute]: _, ...others} = before?.attributes ?? {};
  const known: Changed = {...before, attributes: record ? {...others, [attribute]: record} : others};
  const any = Object.keys(known.attributes).length > 0;
  entity.setDynamicProperty(attributesProperty, any ? JSON.stringify(known.attributes) : undefined);
  if (any) changed.set(id, known);
  else changed.delete(id);
  apply(entity, attribute, known);
}

// ---- Events ----

/** Damage that Java's armor reduces. BE leaves the same causes alone (fall and magic were measured). */
const armored: ReadonlySet<string> = new Set<`${EntityDamageCause}`>([
  "entityAttack", "projectile", "entityExplosion", "blockExplosion", "anvil", "fallingBlock", "contact", "lava", "fire", "lightning",
  "campfire", "magma", "ramAttack", "maceSmash", "thorns",
]);
/** The height BE's fall damage starts from. */
const BEDROCK_SAFE_FALL = 3;

function changeDamage(event: EntityHurtBeforeEvent): void {
  if (!changed.size) return;
  const {hurtEntity: victim, damageSource: {cause, damagingEntity: attacker}} = event;
  const hurt = changed.get(victim.id), hitting = cause === EntityDamageCause.entityAttack && attacker ? changed.get(attacker.id) : undefined;
  if (cause === EntityDamageCause.fall) {
    if (!hurt?.attributes.safe_fall_distance && !hurt?.attributes.fall_damage_multiplier) return;
    const type = typeOf(victim), usual = defaultBase(type, "fall_damage_multiplier") || 1;
    const higher = hurt.attributes.safe_fall_distance ? valueOf(victim, "safe_fall_distance", hurt) - BEDROCK_SAFE_FALL : 0;
    const factor = hurt.attributes.fall_damage_multiplier ? valueOf(victim, "fall_damage_multiplier", hurt) / usual : 1;
    return setDamage(event, Math.floor(Math.max(0, event.damage - Math.max(0, higher)) * factor + 1e-6));
  }
  if (hitting?.attributes.entity_interaction_range && attacker && tooFar(attacker, "entity_interaction_range", hitting, boxOf(victim))) {
    event.cancel = true;
    return;
  }
  const attack = hitting?.attributes.attack_damage;
  const armor = armored.has(cause) && (hurt?.attributes.armor || hurt?.attributes.armor_toughness) ? hurt : undefined;
  if (!attack && !armor) return;
  // BE reports the damage after armor, and takes the new one as it is.
  const worn = armored.has(cause) ? victim.getComponent("minecraft:equippable") : undefined;
  const from: [number, number] = [worn?.totalArmor ?? 0, worn?.totalToughness ?? 0];
  const to: [number, number] = armor ? [valueOf(victim, "armor", armor), valueOf(victim, "armor_toughness", armor)] : from;
  let damage = damageBeforeArmor(event.damage, ...from);
  if (attack && attacker) {
    // BE's hit already has the weapon and effects, which stand in Java's sum next to the base.
    const usual = spawnBase(typeOf(attacker), "attack_damage") ?? 0;
    damage = attributeValue("attack_damage", damage + (attack.base ?? usual) - usual, attack.modifiers);
  }
  setDamage(event, damage * armorFactor(damage, ...to));
}
function setDamage(event: EntityHurtBeforeEvent, damage: number): void {
  if (damage > 0) event.damage = damage;
  else event.cancel = true;
}

type Box = {min: Position; max: Position};
function boxOf(entity: Entity): Box {
  const {center: {x, y, z}, extent} = entity.getAABB();
  return {min: [x - extent.x, y - extent.y, z - extent.z], max: [x + extent.x, y + extent.y, z + extent.z]};
}
const blockBox = ({location: {x, y, z}}: Block): Box => ({min: [x, y, z], max: [x + 1, y + 1, z + 1]});
const axes = ["x", "y", "z"] as const satisfies readonly (keyof Vector3)[];

/** Whether a shortened reach ends before the box. BE decides alone about any reach from Java's default up. */
function tooFar(entity: Entity, attribute: "block_interaction_range" | "entity_interaction_range", known: Changed, box: Box): boolean {
  const reach = valueOf(entity, attribute, known);
  if (reach >= defaultBase("player", attribute)!) return false;
  const eyes = entity.getHeadLocation();
  return Math.hypot(...axes.map((axis, i) => Math.max(box.min[i]! - eyes[axis], 0, eyes[axis] - box.max[i]!))) > reach;
}
const outOfReach = (player: Player, attribute: "block_interaction_range" | "entity_interaction_range", box: () => Box): boolean => {
  const known = changed.get(player.id);
  return !!known?.attributes[attribute] && tooFar(player, attribute, known, box());
};

export function trackAttributes(): void {
  // Entities that BE saved with the world keep what commands changed.
  const restore = (entity: Entity) => { attempt(() => { if (entity.isValid) load(entity); }); };
  world.afterEvents.entityLoad.subscribe(({entity}) => restore(entity));
  world.afterEvents.worldLoad.subscribe(() => {
    for (const id of ["overworld", "nether", "the_end"]) for (const entity of world.getDimension(id).getEntities()) restore(entity);
  });
  world.afterEvents.playerSpawn.subscribe(({player, initialSpawn}) => {
    restore(player);
    if (initialSpawn || !changed.get(player.id)?.attributes.max_health) return;
    system.run(() => { attempt(() => {
      if (!player.isValid) return;
      applyMaxHealth(player);
      player.getComponent("minecraft:health")?.resetToMaxValue();
    }); });
  });
  world.afterEvents.entityRemove.subscribe(({removedEntityId}) => { changed.delete(removedEntityId); });
  world.beforeEvents.entityHurt.subscribe(changeDamage);
  world.beforeEvents.playerBreakBlock.subscribe(event => {
    if (outOfReach(event.player, "block_interaction_range", () => blockBox(event.block))) event.cancel = true;
  });
  world.beforeEvents.playerInteractWithBlock.subscribe(event => {
    if (outOfReach(event.player, "block_interaction_range", () => blockBox(event.block))) event.cancel = true;
  });
  world.beforeEvents.playerInteractWithEntity.subscribe(event => {
    if (outOfReach(event.player, "entity_interaction_range", () => boxOf(event.target))) event.cancel = true;
  });
}

/** The entity part of a Java tick that follows its functions. */
export function tickAttributes(): void {
  for (const [id, known] of changed) {
    const result = attempt(() => {
      const entity = world.getEntity(id);
      if (!entity?.isValid) return;
      tickHealth(entity, known);
      if (known.attributes.movement_speed) applyMovement(entity, known);
    });
    if (result.ok) continue;
    // One entity that cannot be changed must not stop the commands, nor be reported every tick.
    console.warn(`[je2be] attributes of ${id}: ${result.error.message}`);
    changed.delete(id);
  }
}
