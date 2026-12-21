// 種類・見た目・個体の状態を表す保存値のうち、再配置で引き継がないもの（#1002）。
// Java はこれらを既定値でも必ず保存するため、既定値と比べてから報告する。
import { child, type NbtCompound } from "@je2be/core";

type LookKind = "variant" | "sound" | "color" | "size" | "state";
/** 理由の前半。警告コードは convert-report/reason-rules.ts がこの文で決める。 */
const REASONS: Record<LookKind, string> = {
  variant: "模様・品種の復元は未対応", sound: "鳴き声の種類の復元は未対応", color: "体・首輪の色の復元は未対応",
  size: "大きさの種類の復元は未対応", state: "個体の状態の復元は未対応",
};
const KINDS: Record<string, LookKind> = {
  variant: "variant", Variant: "variant", Type: "variant", RabbitType: "variant", MainGene: "variant", HiddenGene: "variant",
  sound_variant: "sound", Color: "color", CollarColor: "color", Size: "size", size: "size", type: "size",
};

const animal = { variant: "temperate", sound_variant: "classic" };
const chested = { Tame: 0, ChestedHorse: 0 };
/**
 * Java 26.3 で、タグだけを付けた `summon` が保存する値（実測、packages/bridge/src/java-default-health.servers.test.ts）。
 * ID の `minecraft:` は省く。旧版だけのキーは {@link LEGACY_LOOKS}、どの種類でも持てる `Glowing` は `nonDefaultLooks` にある。
 */
export const JAVA_DEFAULT_LOOKS: Readonly<Record<string, Readonly<Record<string, string | number>>>> = {
  axolotl: { Variant: 0 }, bee: { HasNectar: 0 }, bogged: { sheared: 0 },
  cat: { variant: "black", sound_variant: "classic", CollarColor: 14, Sitting: 0 },
  chicken: animal, copper_golem: { weather_state: "unaffected" }, cow: animal, creeper: { powered: 0 }, donkey: chested,
  fox: { Type: "red", Sitting: 0, Sleeping: 0 }, frog: { variant: "temperate" },
  goat: { IsScreamingGoat: 0, HasLeftHorn: 1, HasRightHorn: 1 }, horse: { Variant: 0, Tame: 0 },
  llama: { Variant: 0, Strength: 1, ...chested }, magma_cube: { Size: 0 }, mooshroom: { Type: "red" }, mule: chested,
  nautilus: { Sitting: 0 }, panda: { MainGene: "normal", HiddenGene: "normal" }, parrot: { Variant: 0, Sitting: 0 },
  phantom: { size: 0 }, pig: animal, rabbit: { RabbitType: 0 }, salmon: { type: "medium" }, sheep: { Color: 0, Sheared: 0 },
  shulker: { Color: 16, AttachFace: 0, Peek: 0 }, skeleton_horse: { Tame: 0 }, slime: { Size: 0 }, snow_golem: { Pumpkin: 1 },
  sulfur_cube: { Size: 0 }, trader_llama: { Variant: 0, Strength: 1, ...chested }, tropical_fish: { Variant: 0 },
  wolf: { variant: "pale", sound_variant: "classic", CollarColor: 14, Sitting: 0 }, zombie_horse: { Tame: 0 },
  zombie_nautilus: { variant: "temperate", Sitting: 0 },
};
/** 26.3 は保存せず、旧版のワールドに残るキー。 */
export const LEGACY_LOOKS: typeof JAVA_DEFAULT_LOOKS = { phantom: { Size: 0 }, pig: { Saddle: 0 }, strider: { Saddle: 0 } };
/** 描画されず、発光（Glowing）しても見た目が変わらない種類。 */
const UNSEEN = new Set(["minecraft:marker", "minecraft:interaction"]);

/** 既定でない値を持つキーと、日本語の理由。 */
export function nonDefaultLooks(type: string, entity: NbtCompound): [field: string, reason: string][] {
  const name = type.replace(/^minecraft:/, "");
  const looks = { ...JAVA_DEFAULT_LOOKS[name], ...LEGACY_LOOKS[name], ...(!UNSEEN.has(type) && { Glowing: 0 }) };
  return Object.entries(looks).flatMap(([field, normal]): [string, string][] => {
    const raw = child(entity, field)?.value;
    const value = typeof raw === "string" ? raw.replace(/^minecraft:/, "") : raw;
    // 型が違う値は Java も読まない。
    if (typeof value !== typeof normal || value === normal) return [];
    return [[field, `${REASONS[KINDS[field] ?? "state"]}: ${String(value)}`]];
  });
}
