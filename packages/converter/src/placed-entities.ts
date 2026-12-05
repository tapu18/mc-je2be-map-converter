import { child, entityUuid, nbt, serializeStorage, textFormatFor, prepareEntityInitialState, javaEquipment, type EntityInitialState, type ItemMapping, type NbtCompound, type NbtTag } from "@je2be/core";
import type { JavaWorld } from "./java-world.ts";
import { hasDefaultHealth } from "./java-default-health.ts";

export interface PlacedEntity {
  type: string;
  dimension: string;
  pos: { x: number; y: number; z: number };
  rot: { x: number; y: number };
  uuid?: string;
  markerNbt?: string;
  interactionNbt?: string;
  initialState?: EntityInitialState;
  name?: string;
  nameNbt?: string;
  tags: string[];
  persistent: boolean;
  invisible?: boolean;
  professionEvent?: string;
  equipment: { slot: string; type: string; count: number; damage?: number }[];
  scores: [string, number][];
}

export interface EntityIssue {
  type: string;
  dimension: string;
  uuid?: string;
  pos?: PlacedEntity["pos"];
  field: string;
  reason: string;
}

const DIMENSIONS = new Map([
  ["minecraft:overworld", "overworld"], ["minecraft:the_nether", "nether"], ["minecraft:the_end", "the_end"],
]);
const BEDROCK_IDS = new Map([
  ["minecraft:villager", "minecraft:villager_v2"], ["minecraft:zombie_villager", "minecraft:zombie_villager_v2"],
  ["minecraft:end_crystal", "minecraft:ender_crystal"],
]);
const VILLAGER_PROFESSIONS = new Set(["armorer", "butcher", "cartographer", "cleric", "farmer", "fisherman",
  "fletcher", "leatherworker", "librarian", "mason", "shepherd", "toolsmith", "weaponsmith"]);
const JAVA_ONLY = new Set(["minecraft:block_display", "minecraft:item_display", "minecraft:text_display"]);
const SPECIAL = new Set(["minecraft:item", "minecraft:item_frame", "minecraft:glow_item_frame", "minecraft:painting", "minecraft:leash_knot",
  "minecraft:experience_orb", "minecraft:lightning_bolt", "minecraft:area_effect_cloud", "minecraft:player", "minecraft:fishing_bobber"]);
const OMITTED_FIELDS = [
  "DisabledSlots", "Offers", "Age", "Owner", "Leash", "Passengers", "Inventory", "Items",
];

const string = (tag: NbtTag | undefined) => tag?.type === "string" ? tag.value : undefined;
const number = (tag: NbtTag | undefined) => tag && typeof tag.value === "number" && Number.isFinite(tag.value) ? tag.value : undefined;
const list = (tag: NbtTag | undefined) => tag?.type === "list" ? tag.value : [];

function hasNonDefault(tag: NbtTag | undefined): boolean {
  if (!tag) return false;
  if (tag.type === "compound") return tag.value.size > 0;
  if (tag.type === "list") return tag.value.length > 0;
  return tag.value !== 0;
}

/** Java の保存エンティティを初期化パック用の値に変換する。 */
export function collectPlacedEntities(world: JavaWorld, legacy: boolean, dataVersion: number | undefined, items: readonly ItemMapping[]) {
  const mappings = new Map(items.map((item) => [item.javaId, item]));
  const entities: PlacedEntity[] = [];
  const skipped: EntityIssue[] = [];
  const fields: EntityIssue[] = [];
  const uuids = new Set<string>();

  function collect(entity: NbtCompound, sourceDimension: string, passenger = false): void {
    const rawType = string(child(entity, "id")) ?? "(id なし)";
    const type = /^[a-z0-9_]+$/.test(rawType) ? `minecraft:${rawType}` : rawType;
    const uuid = entityUuid(entity);
    const [x, y, z] = list(child(entity, "Pos")).map(number);
    const pos = x === undefined || y === undefined || z === undefined ? undefined : { x, y, z };
    const source = { type, dimension: sourceDimension, ...(uuid ? { uuid } : {}), ...(pos ? { pos } : {}) };
    const skip = (reason: string) => skipped.push({ ...source, field: "type", reason });
    const omit = (field: string, reason: string) => fields.push({ ...source, field, reason });
    // 同乗関係の意味を変えないよう、乗客は種類と UUID を個別にレポートする。
    for (const p of list(child(entity, "Passengers"))) if (p.type === "compound") collect(p, sourceDimension, true);
    const dimension = DIMENSIONS.get(sourceDimension);
    if (passenger) { skip("乗客の再配置は未対応"); return; }
    if (!dimension) { skip("カスタムディメンションは未対応"); return; }
    if (JAVA_ONLY.has(type)) { skip("Java 専用。代替エンティティの移植対象"); return; }
    if (!type.startsWith("minecraft:") || SPECIAL.has(type)) { skip("種類専用の再配置が必要"); return; }
    if (!pos) { skip("位置を読み取れない"); return; }
    if (uuid && uuids.has(uuid)) { skip("同じ UUID の保存エンティティが複数ある"); return; }
    if (uuid) uuids.add(uuid);

    const [yaw, pitch] = list(child(entity, "Rotation")).map(number);
    const next: PlacedEntity = {
      type: type === "minecraft:interaction" ? "je2be:interaction" : type === "minecraft:marker" ? "je2be:marker" : BEDROCK_IDS.get(type) ?? type, dimension, pos, rot: { x: pitch ?? 0, y: yaw ?? 0 },
      ...(uuid ? { uuid } : {}), tags: [], persistent: false, equipment: [], scores: [],
    };
    if (type === "minecraft:marker") {
      next.persistent = true;
      const data = child(entity, "data");
      next.markerNbt = serializeStorage(nbt.compound({data: data?.type === "compound" ? data : nbt.compound({})}));
    }
    if (type === "minecraft:interaction") {
      next.persistent = true;
      next.interactionNbt = serializeStorage(nbt.compound(new Map([...entity.value].filter(([key]) => ["width", "height", "response", "interaction", "attack"].includes(key)))));
      omit("response", "音・振りと実クライアントの右クリック通知は未検証。寸法は変換時の定数のみ投影。GameTest の右クリックはプレイヤー付き通知を返さない（#490）");
    }
    // 満タンの Health は Java が必ず保存する既定値で、BE の既定の体力に任せる（設定も近似の警告もしない）。
    const initial = hasDefaultHealth(type, entity) ? nbt.compound(new Map([...entity.value].filter(([key]) => key !== "Health"))) : entity;
    const prepared = prepareEntityInitialState(type, initial, textFormatFor(dataVersion));
    // 装備は対応表で BE の ID にした next.equipment で適用する。
    const { equipment: _javaIds, ...state } = prepared.state;
    next.initialState = state;
    next.persistent = prepared.state.persistent ?? next.persistent;
    for (const issue of prepared.issues) {
      if (issue.field.startsWith("equipment.")) continue;
      if (hasNonDefault(child(entity, issue.field))) omit(issue.field, issue.reason);
    }
    for (const tag of list(child(entity, "Tags"))) {
      if (tag.type === "string" && tag.value.length > 0 && tag.value.length < 256) next.tags.push(tag.value);
      else omit("Tags", "空または長すぎるタグを省略");
    }
    const villager = child(entity, "VillagerData");
    if (villager) {
      const profession = string(child(villager, "profession"))?.replace(/^minecraft:/, "");
      if (type === "minecraft:villager" && profession && VILLAGER_PROFESSIONS.has(profession)) {
        next.professionEvent = `minecraft:become_${profession === "shepherd" ? "sheperd" : profession}`;
      } else if (profession && profession !== "none") omit("VillagerData.profession", "職業に対応する初期化イベントがない");
      if ((number(child(villager, "level")) ?? 1) !== 1) omit("VillagerData.level", "取引レベルの復元は未対応");
      const variant = string(child(villager, "type"));
      if (variant) omit("VillagerData.type", `${variant} の服装を明示的に指定できない`);
    }
    for (const field of OMITTED_FIELDS) {
      if (hasNonDefault(child(entity, field))) omit(field, "保存値の復元は未対応");
    }
    const equipment = javaEquipment(child(entity, "equipment"), child(entity, "ArmorItems"), child(entity, "HandItems"));
    for (const issue of equipment.issues) omit(issue.field, issue.reason);
    for (const item of equipment.items) {
      const mapping = mappings.get(item.type);
      if (!/^minecraft:[a-z0-9_]+$/.test(mapping?.bedrockId ?? item.type) || (mapping?.data ?? 0) !== 0) {
        omit(`equipment.${item.slot}`, `${item.type} のスロットまたはデータ値は未対応`);
        continue;
      }
      next.equipment.push({ ...item, type: mapping?.bedrockId ?? item.type });
    }
    entities.push(next);
  }
  for (const dimension of world.dimensions()) for (const entity of world.entities(dimension, legacy)) collect(entity, dimension);
  return { entities, report: { scheduled: entities.length, skipped, fields } };
}

export type PlacedEntityReport = ReturnType<typeof collectPlacedEntities>["report"];
