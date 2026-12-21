import type { AttributeOperation } from "./value.ts";
import type { AttributeId } from "./value.ts";
import { attributeRanges } from "./defaults.ts";

/** What a line does to an attribute: a new base, or a modifier. */
export type AttributeChange = {base: number} | {amount: number; operation: AttributeOperation};

/**
 * What BE does with each attribute of Java 26.3 (#961). The runtime keeps the value of every attribute.
 * - `applied`: the host applies the value to the Bedrock entity.
 * - `lower` / `higher`: it applies values on that side of Java's default only; `reason` says what is lost otherwise.
 * - `kept`: nothing in the pinned stable Script API reaches the behaviour, so the value only answers commands.
 */
export type AttributeSupport = {kind: "applied"} | {kind: "lower" | "higher" | "kept"; reason: string};
const applied: AttributeSupport = {kind: "applied"};
const kept = (reason: string): AttributeSupport => ({kind: "kept", reason});

export const attributeSupport: Readonly<Record<AttributeId, AttributeSupport>> = {
  max_health: applied, movement_speed: applied, attack_damage: applied, armor: applied, armor_toughness: applied,
  fall_damage_multiplier: applied, name_tag_distance: applied, flying_speed: applied,
  block_interaction_range: {kind: "lower", reason: "ブロックに届く距離は短くできるが、BE の元の距離より長くできない"},
  entity_interaction_range: {kind: "lower", reason: "エンティティに届く距離は短くできるが、BE の元の距離より長くできない"},
  safe_fall_distance: {kind: "higher", reason: "落下でダメージを受けない高さは上げられるが、BE の 3 ブロックより低くできない"},
  air_drag_modifier: kept("空気抵抗を変える API がない"),
  attack_knockback: kept("攻撃のノックバックの強さを変える API がない"),
  attack_speed: kept("BE に攻撃の溜め時間がなく、攻撃の速さは変わらない"),
  below_name_distance: kept("名前の下のスコアが見える距離を変える API がない"),
  block_break_speed: kept("ブロックを壊す速さを変える API がない"),
  bounciness: kept("跳ね返りの強さを変える API がない"),
  burning_time: kept("燃える時間の倍率を変える API がない"),
  camera_distance: kept("三人称視点のカメラの距離を、視点を固定せずに変える API がない"),
  explosion_knockback_resistance: kept("爆発のノックバックへの耐性を変える API がない"),
  follow_range: kept("モブが相手を追う距離を変える API がない"),
  friction_modifier: kept("摩擦の成分は読み取り専用で、変える API がない"),
  gravity: kept("重力の強さを変える API がない"),
  jump_strength: kept("ジャンプの高さを変える API がない"),
  knockback_resistance: kept("ノックバックへの耐性を変える API がない"),
  luck: kept("ルートテーブルの幸運の値を変える API がない"),
  max_absorption: kept("吸収体力の上限を変える API がない"),
  mining_efficiency: kept("採掘の速さを変える API がない"),
  movement_efficiency: kept("足場による減速を打ち消す API がない"),
  oxygen_bonus: kept("水中で息が減る速さを変える API がない"),
  scale: kept("大きさの成分は読み取り専用で、大きさを変える API がない"),
  sneaking_speed: kept("スニーク中の速さだけを変える API がない"),
  spawn_reinforcements: kept("ゾンビが援軍を呼ぶ確率を変える API がない"),
  step_height: kept("登れる段差の高さを変える API がない"),
  submerged_mining_speed: kept("水中での採掘の速さを変える API がない"),
  sweeping_damage_ratio: kept("BE に範囲攻撃がなく、その割合は働かない"),
  tempt_range: kept("動物が餌に気づく距離を変える API がない"),
  water_movement_efficiency: kept("水の抵抗を打ち消す API がない"),
  waypoint_receive_range: kept("ロケーターバーに映る距離を変える API がない"),
  waypoint_transmit_range: kept("ロケーターバーに映る距離を変える API がない"),
};

/** The warning for a line that changes an attribute in a way BE does not show. */
export function attributeLoss(id: AttributeId, change: AttributeChange): string | undefined {
  const support = attributeSupport[id];
  if (support.kind === "applied") return;
  const rise = "base" in change ? change.base - attributeRanges[id].base : change.amount;
  if (support.kind === "lower" && rise <= 0 || support.kind === "higher" && rise >= 0) return;
  return `attribute ${id}: ${support.reason}`;
}
