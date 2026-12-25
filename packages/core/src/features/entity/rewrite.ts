import { isMannequinInitialKey, mannequinJavaType } from "./mannequin.ts";
import { isDisplayType } from "./display-schema.ts";
import { displayWarnings } from "./display.ts";
import { initialEntityKeys, initialStateWarning, prepareEntityInitialState } from "./initial-state.ts";
import { isMarkerSummon, markerSummonWarnings } from "./marker.ts";
import { interactionLimitations, interactionSummonFields } from "./interaction.ts";
// kill・tag・teleport（tp）・summon の書き換え（#346・#449）。意味の照合は scenarios/convert/。
import { bedrockEntityType } from "../../command/bedrock-command-ids.ts";
import { irTextFormat } from "../../command/ir-codec.ts";
import type { CommandIR, ParsedNode } from "../../command/parser.ts";
import { isSpecialSummon } from "./special-summon.ts";
import { boatApproximation, boatWarning, noBedrockSummon, runtimeSummonReason, summonBoat, summonInitial } from "./summon.ts";

interface EntityEditor {
  replace(start: number, end: number, text: string): void;
  unsupported(message: string): void;
  warn(message: string): void;
}

const arg = (nodes: ParsedNode[], name: string): ParsedNode | undefined => nodes.find((n) => n.kind === "argument" && n.name === name);

/** kill は BE でも同じ形で書ける */
export function rewriteKill(_nodes: ParsedNode[], _ed: EntityEditor): void {}

/** tag の add・remove・list は BE でも同じ形で書ける */
export function rewriteTag(_nodes: ParsedNode[], _ed: EntityEditor): void {}

/**
 * teleport・tp。BE の facing は `facing <対象>` で、Java の `facing entity <対象> [feet|eyes]` の entity と feet を除く。
 * BE は常に目の高さを向くため eyes だけは変換できない
 */
export function rewriteTeleport(nodes: ParsedNode[], ed: EntityEditor): void {
  const target = arg(nodes, "facingEntity");
  if (!target) return;
  const anchor = arg(nodes, "facingAnchor");
  if (anchor?.value?.kind === "word" && anchor.value.value === "eyes") {
    return ed.unsupported("tp の facing entity eyes は BE の tp にない");
  }
  const entity = nodes[nodes.indexOf(target) - 1]!;
  const facing = nodes[nodes.indexOf(entity) - 1]!;
  ed.replace(facing.end, entity.end, "");
  if (anchor) ed.replace(target.end, anchor.end, "");
}

// BDS 1.26.66.1 ではセレクタに書けるが summon の引数には書けない種類（rewrite.servers.test.ts）。
// このうち isSpecialSummon の種類は、ランタイムが別の方法で召喚する（#964）。
export const UNSUMMONABLE = new Set(`
  area_effect_cloud breeze_wind_charge dragon_fireball ender_pearl eye_of_ender falling_block fireball
  fishing_bobber item lingering_potion llama_spit ominous_item_spawner painting player shulker_bullet
  small_fireball trident wither_skull
`.trim().split(/\s+/).map(id => `minecraft:${id}`));

/** NBT のない召喚。種類の別名はセレクタと同じ対応表を使う。 */
export function rewriteSummon(nodes: ParsedNode[], ed: EntityEditor, ir: CommandIR): void {
  const entity = arg(nodes, "entity");
  const initial = arg(nodes, "nbt")?.value;
  if (entity?.value?.kind === "resource" && isDisplayType(entity.value.id)) {
    for (const warning of displayWarnings(entity.value.id, initial?.kind === "nbt" && initial.value.type === "compound" ? initial.value : undefined, irTextFormat(ir))) ed.unsupported(warning);
    return ed.unsupported("display summon uses runtime initialization");
  }
  if (entity?.value?.kind === "resource" && entity.value.id === "minecraft:interaction") {
    ed.unsupported(`summon NBT 未対応キー: ${interactionLimitations}`);
    if (initial?.kind === "nbt" && initial.value.type === "compound") for (const key of initial.value.value.keys()) {
      if (!interactionSummonFields.includes(key)) ed.unsupported(`summon NBT 未対応キー: ${key}`);
    }
    return ed.unsupported("interaction の召喚はランタイムで扱う");
  }
  if (isMarkerSummon(ir)) {
    for (const warning of markerSummonWarnings(ir)) ed.unsupported(warning);
    return ed.unsupported("marker の召喚はランタイムで扱う");
  }
  if (entity?.value?.kind === "resource" && isSpecialSummon(entity.value.id)) {
    const prepared = summonInitial(ir);
    if (prepared && "error" in prepared) return ed.unsupported(prepared.error);
    for (const warning of prepared?.warnings ?? []) ed.unsupported(warning);
    return ed.unsupported(`${entity.value.id} の召喚はランタイムで扱う`);
  }
  const boat = entity?.value?.kind === "resource" ? summonBoat(entity.value.id) : undefined;
  if (initial?.kind === "nbt") {
    if (boat && !boat.oak) ed.unsupported(boatApproximation);
    if (initial.value.type === "compound") {
      const type = entity?.value?.kind === "resource" ? entity.value.id : "";
      for (const issue of prepareEntityInitialState(type, initial.value).issues) ed.unsupported(initialStateWarning(issue));
      for (const key of initial.value.value.keys()) if (key !== "Tags" && key !== "Rotation" && !Object.hasOwn(initialEntityKeys, key) && !(type === mannequinJavaType && isMannequinInitialKey(key))) ed.unsupported(`summon NBT 未対応キー: ${key} (no initial-state mapping)`);
    }
    return ed.unsupported("summon の NBT はランタイムで扱う（初期状態の共通表を適用）");
  }
  if (entity?.value?.kind !== "resource") return;
  if (UNSUMMONABLE.has(entity.value.id)) return ed.unsupported(`BE で召喚できない種類 ${entity.value.id}`);
  const type = boat?.type ?? bedrockEntityType(entity.value.id);
  if (boat && !boat.oak) ed.warn(boatWarning);
  if (!type) return ed.unsupported(noBedrockSummon(entity.value.id));
  const reason = runtimeSummonReason(entity.value.id);
  if (reason) return ed.unsupported(reason);
  ed.replace(entity.start, entity.end, type);
}
