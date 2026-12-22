import { buildMcstructure, nbt, type NbtTag } from "@je2be/core";

/** One entity per structure, as the runtime places paintings (#1181). */
export const structures: { name: string; type: string; extra?: Record<string, NbtTag> }[] = [
  ...["area_effect_cloud", "breeze_wind_charge_projectile", "dragon_fireball", "ender_pearl", "eye_of_ender_signal", "falling_block", "fireball", "fishing_hook",
    "lingering_potion", "llama_spit", "ominous_item_spawner", "shulker_bullet", "small_fireball", "thrown_trident", "wither_skull"].map(type => ({ name: type, type })),
  { name: "thrown_trident_moving", type: "thrown_trident" }, { name: "shulker_bullet_moving", type: "shulker_bullet" }, { name: "fireball_moving", type: "fireball" },
  ...Object.entries({
    radius: { InitialRadius: nbt.float(3), Radius: nbt.float(3) },
    duration: { InitialRadius: nbt.float(3), Radius: nbt.float(3), Duration: nbt.int(2147483647) },
    small: { InitialRadius: nbt.float(0.5), Radius: nbt.float(0.5), Duration: nbt.int(2147483647) },
    lingering: { InitialRadius: nbt.float(3), Radius: nbt.float(3), Duration: nbt.int(2147483647), DurationOnUse: nbt.int(0), RadiusOnUse: nbt.float(0), RadiusPerTick: nbt.float(0), ReapplicationDelay: nbt.int(20), ParticleId: nbt.int(0), ParticleColor: nbt.int(0), SpawnTick: { type: "long", value: 0n } as NbtTag, mobEffects: nbt.list("compound", []) },
  }).map(([name, extra]) => ({ name: "cloud_" + name, type: "area_effect_cloud", extra })),
  ...["oak", "birch"].map((wood, i) => ({ name: "boat_" + wood, type: "boat", extra: { Variant: nbt.int(i * 2) } })),
];

export function entityStructure({ type, extra }: typeof structures[number]): Uint8Array {
  const list = (values: number[]) => nbt.list("float", values.map(nbt.float));
  return buildMcstructure({ size: [1, 1, 1], blocks: [], fillAir: false, entities: [nbt.compound({
    identifier: nbt.string("minecraft:" + type), Pos: list([0.5, 0.5, 0.5]), Rotation: list([0, 0]), Motion: list([0, 0, 0]),
    Tags: nbt.list("string", []), definitions: nbt.list("string", []), UniqueID: { type: "long", value: -4294967296n }, internalComponents: nbt.compound({}), ...extra,
  })] });
}
