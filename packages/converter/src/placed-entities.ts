import { bedrockMotif, paintingSize, mannequinJavaType, bedrockEntityType, UNSUMMONABLE, child, displayPassengerTag, entityUuid, savedOnGround, nbt, serializeStorage, textFormatFor, prepareEntityInitialState, javaEquipment, prepareDisplay, displayModel, displayFields, legacyDisplayBlockState, renamed1_21_9BlockState, NAMED_EFFECTS_DATA_VERSION, upgrade1_20_2Data, upgrade1_20_3Data, legacyDisplayItem, legacyDisplayModelData, scriptItemMappings, interactionNbtFields, type PaintingFacing, type PlacedEntity, type ItemMapping, type ItemModels, type MappingLookup, type NbtCompound, type NbtTag } from "@je2be/core";
import type { JavaWorld } from "./java-world.ts";
import { editActors } from "./bedrock-db.ts";
import { hasDefaultHealth } from "./java-default-health.ts";
import { nonDefaultLooks } from "./java-entity-looks.ts";
import { BEDROCK_DIMENSIONS, chunkerHangingEntity } from "./java-world.ts";
import { savedFrame, selectsAllFrames, type SavedFrameEntity } from "./placed-frames.ts";
import { emptyPlacedItemReport, placedItemInFrame, type PlacedItemReport, type PlacedItemRestore } from "./placed-items.ts";

export type { PlacedEntity } from "@je2be/core";

export interface EntityIssue {
  type: string;
  dimension: string;
  uuid?: string;
  pos?: PlacedEntity["pos"];
  field: string;
  reason: string;
}

/** 再配置（spawnEntity）に固有の変換。コマンドの `villager` は BE で `villager_v2` を指すが、spawnEntity には v2 の ID を渡す。 */
const SPAWN_IDS = new Map([
  ["minecraft:villager", "minecraft:villager_v2"], ["minecraft:zombie_villager", "minecraft:zombie_villager_v2"],
]);

/** Java の種類を spawnEntity に渡す BE の ID にする。召喚できない・対応がない種類は理由を返す。 */
export function placedEntityType(type: string): { type: string } | { error: string } {
  if (UNSUMMONABLE.has(type)) return { error: `BE で召喚できない種類 ${type}` };
  const spawn = SPAWN_IDS.get(type);
  if (spawn) return { type: spawn };
  const bedrock = bedrockEntityType(type);
  if (!bedrock) return { error: `BE に対応する種類がない ${type}` };
  return { type: bedrock.includes(":") ? bedrock : `minecraft:${bedrock}` };
}
const VILLAGER_PROFESSIONS = new Set(["armorer", "butcher", "cartographer", "cleric", "farmer", "fisherman",
  "fletcher", "leatherworker", "librarian", "mason", "shepherd", "toolsmith", "weaponsmith"]);
const DISPLAYS = new Set(["minecraft:block_display", "minecraft:item_display", "minecraft:text_display"]);
/** 表示エンティティが保存するが、動かず燃えない表示では観測できない共通の値（sample-map 1,497 体で既定値のみ） */
const DISPLAY_INERT = new Set(["id", "Pos", "Rotation", "UUID", "Tags", "Motion", "FallDistance", "fall_distance", "Fire", "Air", "OnGround", "PortalCooldown", "width", "height"]);
/** 動的プロパティ1件の上限（`display.ts` の `spawnDisplay` と同じ） */
const DISPLAY_NBT_BYTES = 32767;
const SPECIAL = new Set(["minecraft:item", "minecraft:leash_knot",
  "minecraft:experience_orb", "minecraft:lightning_bolt", "minecraft:area_effect_cloud", "minecraft:player", "minecraft:fishing_bobber"]);
const OMITTED_FIELDS = [
  "DisabledSlots", "Offers", "Owner", "Leash", "leash", "Passengers", "Inventory", "Items",
];

const string = (tag: NbtTag | undefined) => tag?.type === "string" ? tag.value : undefined;
const number = (tag: NbtTag | undefined) => tag && typeof tag.value === "number" && Number.isFinite(tag.value) ? tag.value : undefined;
const list = (tag: NbtTag | undefined) => tag?.type === "list" ? tag.value : [];

/** 既定（等倍・修飾子なし）でない scale 属性の説明。旧形式の Name・Base・Modifiers と `generic.` 付きの ID も読む。 */
function nonDefaultScale(entity: NbtCompound): string | undefined {
  for (const attribute of list(child(entity, "attributes") ?? child(entity, "Attributes"))) {
    if (attribute.type !== "compound") continue;
    const id = string(child(attribute, "id") ?? child(attribute, "Name"));
    if (!id || !/^(minecraft:)?(generic\.)?scale$/.test(id)) continue;
    const base = number(child(attribute, "base") ?? child(attribute, "Base")) ?? 1;
    const modifiers = list(child(attribute, "modifiers") ?? child(attribute, "Modifiers")).length;
    if (base !== 1 || modifiers) return `基礎値 ${Number(base.toFixed(4))}${modifiers ? `、修飾子 ${modifiers} 件` : ""}`;
  }
  return undefined;
}

/** 種類や見た目に関わる保存値のうち、再配置で引き継がないもの（#856・#1002）。既定値は返さない。 */
function omittedTypeFields(type: string, entity: NbtCompound): [field: string, reason: string][] {
  const omitted: [string, string][] = [];
  const scale = type === mannequinJavaType ? undefined : nonDefaultScale(entity);
  if (scale) omitted.push(["scale", `大きさ（scale 属性）の復元は未対応: ${scale}`]);
  const loot = string(child(entity, "LootTable"));
  if (loot) omitted.push(["LootTable", `中身のルートテーブルの復元は未対応: ${loot}`]);
  if (type === "minecraft:cushion") {
    const color = string(child(entity, "color"));
    if (color) omitted.push(["color", `クッションの色の復元は未対応: ${color}`]);
    const block = child(entity, "block_pos");
    if (block?.type === "intArray") omitted.push(["block_pos", `クッションの設置座標の復元は未対応: ${[...block.value].join(" ")}`]);
  }
  if (type === "minecraft:boat" || type === "minecraft:chest_boat") {
    const wood = string(child(entity, "Type"))?.replace(/^minecraft:/, "");
    if (wood && wood !== "oak") omitted.push(["Type", `ボートの木材の復元は未対応: ${wood}`]);
  }
  omitted.push(...nonDefaultLooks(type, entity));
  return omitted;
}

function hasNonDefault(tag: NbtTag | undefined): boolean {
  if (!tag) return false;
  if (tag.type === "compound") return tag.value.size > 0;
  if (tag.type === "list") return tag.value.length > 0;
  return tag.value !== 0;
}

export interface EntityReport {
  scheduled: number;
  skipped: EntityIssue[];
  fields: EntityIssue[];
  /** Chunker に渡した額縁・絵画の数 */
  chunker?: number;
  /** そのうち、選択用のエンティティを付ける額縁の数（#1416） */
  frames?: number;
  frameItems?: PlacedItemReport;
}

/** Java 1.20.3, which renamed `grass` and reads texts strictly (#1667). */
const SHORT_GRASS_DATA_VERSION = 3698;

/**
 * Java の保存エンティティを初期化パック用の値に変換する。`template` は構造物内のエンティティ（#1067）で、
 * Chunker を通らない。`result` は集め終えてから1回だけ呼ぶ。
 */
export function entityCollector(dataVersion: number | undefined, items: readonly ItemMapping[], blocks?: MappingLookup, template = false, itemModels?: ItemModels) {
  const mappings = new Map(scriptItemMappings(items));
  const entities: PlacedEntity[] = [];
  const skipped: EntityIssue[] = [];
  const fields: EntityIssue[] = [];
  const uuids = new Set<string>();
  let chunker = 0;
  const chunkerUuids = new Set<string>();
  const frameItems = emptyPlacedItemReport();
  const frameRestores: PlacedItemRestore[] = [];
  const framePlaces = new Map<string, number>();
  const paintingTags: PaintingTagRestore[] = [];
  const frames: SavedFrameEntity[] = [];

  function collect(saved: NbtCompound, sourceDimension: string, vehicle?: PlacedEntity | string): void {
    const named = dataVersion !== undefined && dataVersion < NAMED_EFFECTS_DATA_VERSION ? upgrade1_20_2Data(saved) : saved;
    const entity = dataVersion !== undefined && dataVersion < SHORT_GRASS_DATA_VERSION ? upgrade1_20_3Data(named) : named;
    const rawType = string(child(entity, "id")) ?? "(id なし)";
    const type = /^[a-z0-9_]+$/.test(rawType) ? `minecraft:${rawType}` : rawType;
    const uuid = entityUuid(entity);
    const [x, y, z] = list(child(entity, "Pos")).map(number);
    const pos = x === undefined || y === undefined || z === undefined ? undefined : { x, y, z };
    const source = { type, dimension: sourceDimension, ...(uuid ? { uuid } : {}), ...(pos ? { pos } : {}) };
    const omit = (field: string, reason: string) => fields.push({ ...source, field, reason });
    // 表示エンティティに乗る 1 体（#1426）以外の乗客は、種類と UUID を個別にレポートする。
    const skipPassengers = (reason = "") => {
      for (const p of list(child(entity, "Passengers"))) if (p.type === "compound") collect(p, sourceDimension, reason);
    };
    const found = DISPLAYS.has(type) ? displayPassengerTag(child(entity, "Passengers")) : undefined;
    const rider = found && "source" in found && !template && uuid && vehicle === undefined ? found.source : undefined;
    if (!rider) skipPassengers(found && "reason" in found ? found.reason : "");
    const skip = (reason: string) => {
      skipped.push({ ...source, field: "type", reason });
      if (rider) skipPassengers("台の表示エンティティを再配置しない");
    };
    const dimension = BEDROCK_DIMENSIONS.get(sourceDimension);
    if (typeof vehicle === "string") { if (vehicle) skip(`乗客の再配置は未対応: ${vehicle}`); else skip("乗客の再配置は未対応"); return; }
    if (!dimension) { skip("カスタムディメンションは未対応"); return; }
    if (chunkerHangingEntity(entity, sourceDimension)) {
      // TemplateContentReader takes the paintings (#1181) and the frames (#1196) of a template before they come here.
      if (template) { skip("構造物の額縁・絵画は読み取れない"); return; }
      chunker++;
      if (uuid) chunkerUuids.add(uuid);
      const tagsLost = () => omit("Tags", "Chunker に渡した絵画のタグは引き継がれない");
      if (type === "minecraft:painting") {
        const restore = hasNonDefault(child(entity, "Tags")) && paintingTagRestore(entity, sourceDimension, pos, tagsLost);
        if (restore) paintingTags.push(restore); else if (restore === undefined) tagsLost();
        if (child(entity, "CustomName")) omit("CustomName", "Chunker に渡した絵画の名前は引き継がれない");
      } else {
        const frame = pos && !(uuid && uuids.has(uuid)) ? savedFrame(entity, type, dimension, pos, uuid, dataVersion, items.length ? id => mappings.get(id) : id => id, blocks) : undefined;
        if (frame) {
          if (uuid) uuids.add(uuid);
          frames.push({entity: frame.entity, issues: frame.issues.map(([field, reason]) => ({...source, field, reason}))});
        } else for (const field of ["Tags", "CustomName"]) if (hasNonDefault(child(entity, field))) omit(field, "額縁の位置・向きを読み取れないか UUID が重複していて、タグと名前を引き継げない");
        for (const field of ["Invisible", "Fixed"]) {
          if (hasNonDefault(child(entity, field))) omit(field, "Chunker の額縁変換ではこの保存値を再現しない");
        }
        // 額縁の位置は、支えのブロックとの境目から少し離れた、額縁自身のブロックの中にある。
        if (pos) {
          const at = { dimension: sourceDimension, pos: [Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)] as [number, number, number], container: type }, place = JSON.stringify([at.dimension, at.pos]);
          framePlaces.set(place, (framePlaces.get(place) ?? 0) + 1);
          frameRestores.push(...placedItemInFrame(entity, at, dataVersion, frameItems, blocks));
        }
      }
      return;
    }
    if (!DISPLAYS.has(type) && (!type.startsWith("minecraft:") || SPECIAL.has(type))) { skip("種類専用の再配置が必要"); return; }
    const placed = placedEntityType(type);
    if ("error" in placed) { skip(placed.error); return; }
    if (!pos) { skip("位置を読み取れない"); return; }
    if (uuid && uuids.has(uuid)) { skip("同じ UUID の保存エンティティが複数ある"); return; }
    if (uuid && !DISPLAYS.has(type)) uuids.add(uuid);

    const [yaw, pitch] = list(child(entity, "Rotation")).map(number);
    if (DISPLAYS.has(type)) {
      const display = placeDisplay(entity, type, dataVersion, itemModels);
      if ("error" in display) { skip(display.error); return; }
      if (uuid) uuids.add(uuid);
      const next: PlacedEntity = {
        type: placed.type, dimension, pos, rot: { x: pitch ?? 0, y: yaw ?? 0 },
        ...(uuid ? { uuid } : {}), tags: [], persistent: true, equipment: [], scores: [], displayNbt: display.encoded,
        ...(savedOnGround(entity) && { onGround: true }),
      };
      for (const tag of list(child(entity, "Tags"))) {
        if (tag.type === "string" && tag.value.length > 0 && tag.value.length < 256) next.tags.push(tag.value);
        else omit("Tags", "空または長すぎるタグを省略");
      }
      for (const [field, reason] of display.omitted) if (field !== "Passengers") omit(field, reason);
      entities.push(next);
      if (rider) collect(rider, sourceDimension, next);
      return;
    }
    const next: PlacedEntity = {
      type: placed.type, dimension, pos: vehicle?.pos ?? pos, rot: { x: pitch ?? 0, y: yaw ?? 0 },
      ...(vehicle?.uuid && { vehicle: vehicle.uuid }),
      ...(uuid ? { uuid } : {}), tags: [], persistent: false, equipment: [], scores: [],
    };
    if (type === "minecraft:marker") {
      next.persistent = true;
      const data = child(entity, "data");
      next.markerNbt = serializeStorage(nbt.compound({data: data?.type === "compound" ? data : nbt.compound({})}));
    }
    if (type === "minecraft:interaction") {
      next.persistent = true;
      next.interactionNbt = serializeStorage(nbt.compound(new Map(interactionNbtFields.flatMap(key => {
        const value = entity.value.get(key);
        return value ? [[key, value]] : [];
      }))));
      omit("response", "音・振りと実クライアントの右クリック通知は未検証。寸法は変換時の定数のみ投影。GameTest の右クリックはプレイヤー付き通知を返さない（#490）");
    }
    if ((type === "minecraft:marker" || type === "minecraft:interaction") && savedOnGround(entity)) next.onGround = true;
    // 満タンの Health は Java が必ず保存する既定値で、BE の既定の体力に任せる（設定も近似の警告もしない）。
    const initial = hasDefaultHealth(type, entity) ? nbt.compound(new Map([...entity.value].filter(([key]) => key !== "Health"))) : entity;
    const prepared = prepareEntityInitialState(type, initial, textFormatFor(dataVersion));
    // 装備は対応表で BE の ID にした next.equipment で適用する。
    const { equipment: _javaIds, ...state } = prepared.state;
    next.initialState = state;
    next.persistent = prepared.state.persistent ?? next.persistent;
    for (const issue of prepared.issues) {
      if (type === mannequinJavaType) { omit(issue.field, issue.reason); continue; }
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
    for (const [field, reason] of omittedTypeFields(type, entity)) omit(field, reason);
    const equipment = type === mannequinJavaType ? {items: prepared.state.equipment ?? [], issues: []}
      : javaEquipment(child(entity, "equipment"), child(entity, "ArmorItems"), child(entity, "HandItems"));
    for (const issue of equipment.issues) omit(issue.field, issue.reason);
    for (const item of equipment.items) {
      // Without a mapping table, keep the previous best-effort vanilla placement.
      const type = items.length ? mappings.get(item.type) : item.type;
      if (!type || !/^minecraft:[a-z0-9_]+$/.test(type)) {
        omit(`equipment.${item.slot}`, `${item.type} を Script API で一意に扱える BE のアイテム ID がない`);
        continue;
      }
      next.equipment.push({ ...item, type });
    }
    entities.push(next);
  }
  function result() {
    // Java allows several frames in one block and Bedrock one, so the stack there may be that of another frame.
    const alone = ({ dimension, pos }: PlacedItemRestore) => framePlaces.get(JSON.stringify([dimension, pos])) === 1;
    for (const restore of frameRestores) if (!alone(restore)) restore.lost();
    return { entities, frames, chunkerUuids, frameRestores: frameRestores.filter(alone), paintingTags, report: { scheduled: entities.length, skipped, fields, ...(chunker ? { chunker } : {}), ...(frameItems.items ? { frameItems } : {}) } as EntityReport };
  }
  return { collect, result };
}

/**
 * The entities of the saved frames that commands can select (#1416): those with a tag, a name or a score, and all of them when a
 * line selects frames without naming a tag. The others stay plain blocks, which cost nothing while the world runs.
 */
export function keepFrames({ frames, report }: { frames: readonly SavedFrameEntity[]; report: { fields: EntityIssue[]; frames?: number } }, commands: unknown, sources: readonly string[] = []): PlacedEntity[] {
  if (!frames.length) return [];
  const all = selectsAllFrames(commands, sources);
  const kept = frames.filter(({ entity }) => all || entity.tags.length || entity.initialState?.name || entity.scores.length);
  for (const { issues } of kept) report.fields.push(...issues);
  if (kept.length) report.frames = kept.length;
  return kept.map(({ entity }) => entity);
}

/** Java tags of a painting that Chunker converts, to be put on the Bedrock painting at the same place (#1299). */
export interface PaintingTagRestore {
  dimension: string;
  /** Java's center */
  pos: { x: number; y: number; z: number };
  facing: PaintingFacing;
  /** Bedrock `Motif` */
  motif: string;
  tags: string[];
  lost: () => void;
}

/** The restore of a painting's tags, or undefined when the painting or a tag cannot be matched in Bedrock. */
function paintingTagRestore(entity: NbtCompound, dimension: string, pos: PlacedEntity["pos"] | undefined, lost: () => void): PaintingTagRestore | undefined {
  // Java 1.21 renamed Motive and Facing.
  const variant = string(child(entity, "variant") ?? child(entity, "Motive")), facing = number(child(entity, "facing") ?? child(entity, "Facing"));
  if (!pos || !variant || !paintingSize(variant) || facing === undefined || ![0, 1, 2, 3].includes(facing)) return undefined;
  const tags: string[] = [];
  for (const tag of list(child(entity, "Tags"))) {
    if (tag.type !== "string" || tag.value.length === 0 || tag.value.length >= 256) return undefined;
    tags.push(tag.value);
  }
  return { dimension, pos, facing: facing as PaintingFacing, motif: bedrockMotif(variant), tags, lost };
}

const PAINTING_PLACE = 0.01;
/** Put the Java tags on the paintings that Chunker wrote. The restores whose painting is not there report the tags as lost. */
export function restorePaintingTags(db: string, restores: readonly PaintingTagRestore[]): void {
  const missing = editActors(db, restores.map(restore => ({
    ...restore, pos: [Math.floor(restore.pos.x), Math.floor(restore.pos.y), Math.floor(restore.pos.z)] as [number, number, number],
    matches: (actor: NbtCompound) => {
      const at = list(child(actor, "Pos")).map(number);
      return child(actor, "identifier")?.value === "minecraft:painting" && child(actor, "Motif")?.value === restore.motif
        && number(child(actor, "Direction")) === restore.facing && at.length === 3
        && [restore.pos.x, restore.pos.y, restore.pos.z].every((value, i) => Math.abs(value - (at[i] ?? NaN)) < PAINTING_PLACE);
    },
    apply: (actor: NbtCompound) => {
      const known = list(child(actor, "Tags")).flatMap(tag => tag.type === "string" ? [tag.value] : []);
      actor.value.set("Tags", nbt.list("string", [...new Set([...known, ...restore.tags])].map(nbt.string)));
    },
  })));
  for (const { lost } of missing) lost();
}

/** ワールドに保存されたエンティティを集める。 */
export function collectPlacedEntities(world: JavaWorld, legacy: boolean, dataVersion: number | undefined, items: readonly ItemMapping[], blocks?: MappingLookup, itemModels?: ItemModels) {
  const { collect, result } = entityCollector(dataVersion, items, blocks, false, itemModels);
  for (const dimension of world.dimensions()) for (const entity of world.entities(dimension, legacy)) collect(entity, dimension);
  return result();
}

/**
 * 保存された表示エンティティを #461 の仮想 NBT にする。保存形式の版差（1.20〜26.2 の `block_state {Name, Properties}`、
 * 1.21.5 より前の JSON テキスト、1.21.5+ の異種数値リスト）は `prepareDisplay` と同じ規則でそろえる。
 */
function placeDisplay(entity: NbtCompound, type: string, dataVersion: number | undefined, itemModels?: ItemModels): { encoded: string; omitted: [string, string][] } | { error: string } {
  let input = entity;
  const block = child(entity, "block_state");
  // 26.3 は {id, properties} で保存する。Name があるのはそれより前の保存形式（#782）。1.21.9 以降に chain というブロックはない（#1545）。
  if (block?.type === "compound" && block.value.has("Name")) input = nbt.compound(new Map([...entity.value, ["block_state", legacyDisplayBlockState(renamed1_21_9BlockState(block))]]));
  // Before 1.20.5 a stack has `Count` and `tag`, and before 1.21.4 its model data is a number (#890).
  input = legacyDisplayModelData(legacyDisplayItem(input));
  let encoded: string;
  let normalized: NbtCompound;
  try {
    normalized = prepareDisplay(type, input, textFormatFor(dataVersion));
    encoded = serializeStorage(normalized);
  } catch (error) {
    return { error: `表示エンティティの NBT を読み取れない: ${String(error instanceof Error ? error.message : error)}` };
  }
  if (new TextEncoder().encode(encoded).length > DISPLAY_NBT_BYTES) return { error: "表示エンティティの NBT が動的プロパティの上限を超える" };
  // display.ts の displayWarnings と同じ範囲（#461）。
  const omitted: [string, string][] = [["display", type === "minecraft:text_display"
    ? "表示エンティティの見た目: 文字は TextPrimitive で近似する（文字・背景・奥行き・回転・一様な拡大まで。不透明度・配置・折り返し・四元数の回転・一様でない拡大・billboard の向きは異なる）。補間・明るさ・影は再現しない"
    : "表示エンティティの見た目: 対応するアイテム・ブロックを生成リソースパックで近似する。補間・明るさ・影・カリングは再現しない"]];
  if (type !== "minecraft:text_display") {
    const projection = displayModel(type, normalized, itemModels);
    for (const reason of projection.warnings) omitted.push(["display", `表示エンティティの見た目: ${reason}`]);
    const pitch = list(child(entity, "Rotation"))[1];
    if ((projection.model ?? projection.packed) && pitch && number(pitch)) omitted.push(["Rotation", "表示エンティティの見た目: 個体の pitch は保持するが描画には反映しない"]);
  }
  const item = child(normalized, "item");
  if (item?.type === "compound" && (item.value.has("Count") || item.value.has("tag"))) omitted.push(["item", "1.20.5 より前のアイテム NBT（Count・tag）に components へ変換できない内容があり、そのまま保持"]);
  for (const [key, tag] of entity.value) {
    if (DISPLAY_INERT.has(key) || (displayFields as readonly string[]).includes(key) || !hasNonDefault(tag)) continue;
    omitted.push([key, "表示エンティティでは保存値の復元は未対応"]);
  }
  return { encoded, omitted };
}

export type PlacedEntityReport = EntityReport;
