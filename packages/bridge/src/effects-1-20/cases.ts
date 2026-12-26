/** Effect NBT around Java 1.20.2 (#1668). The answers are recorded in java.json. */

/** NBT of a summoned zombie, and what the zombie saves. */
export const written: Record<string, string> = {
  int: "{ActiveEffects:[{Id:1,Duration:20000,Amplifier:1b}]}",
  byte: "{ActiveEffects:[{Id:1b,Duration:20000}]}",
  short: "{ActiveEffects:[{Id:1s,Duration:20000s,Amplifier:1}]}",
  double: "{ActiveEffects:[{Id:1.9d,Duration:20000.7d,Amplifier:1.9f}]}",
  text: '{ActiveEffects:[{Id:"minecraft:speed",Duration:20000}]}',
  lower_in_old: '{ActiveEffects:[{id:"minecraft:speed",duration:20000}]}',
  unknown: "{ActiveEffects:[{Id:99,Duration:20000},{Id:0,Duration:20000},{Id:5,Duration:20000}]}",
  no_id: "{ActiveEffects:[{Duration:20000}]}",
  infinite: "{ActiveEffects:[{Id:1,Duration:-1}]}",
  twice: "{ActiveEffects:[{Id:1,Duration:20000},{Id:1,Duration:20000,Amplifier:3b}]}",
  large: "{ActiveEffects:[{Id:1,Duration:20000,Amplifier:200b}]}",
  negative: "{ActiveEffects:[{Id:1,Duration:20000,Amplifier:-1b}]}",
  flags: "{ActiveEffects:[{Id:1,Duration:20000,Ambient:1b,ShowParticles:0b}]}",
  icon: "{ActiveEffects:[{Id:1,Duration:20000,ShowParticles:0b,ShowIcon:1b}]}",
  hidden: "{ActiveEffects:[{Id:1,Duration:20000,Amplifier:3b,HiddenEffect:{Id:1,Duration:40000,Amplifier:0b}}]}",
  compound: "{ActiveEffects:{Id:1,Duration:20000}}",
  new_form: '{active_effects:[{id:"minecraft:speed",duration:20000,amplifier:1b}]}',
  new_bare: '{active_effects:[{id:"speed",duration:20000}]}',
  new_number: "{active_effects:[{id:1,duration:20000}]}",
  both: '{ActiveEffects:[{Id:1,Duration:20000}],active_effects:[{id:"minecraft:strength",duration:20000}]}',
};

/** Whether `nbt=` matches a pig with speed 2 and strength. */
export const compared: string[] = [
  "{ActiveEffects:[{Id:1}]}", "{ActiveEffects:[{Id:1b}]}", "{ActiveEffects:[{Id:1s}]}", '{ActiveEffects:[{Id:"minecraft:speed"}]}', "{ActiveEffects:[{Id:2}]}",
  "{ActiveEffects:[{Id:1},{Id:5}]}", "{ActiveEffects:[{Id:5},{Id:1}]}", "{ActiveEffects:[{Id:1},{Id:1}]}", "{ActiveEffects:[{Id:1},{Id:1},{Id:1}]}",
  "{ActiveEffects:[{Id:1,Amplifier:1b}]}", "{ActiveEffects:[{Id:1,Amplifier:1}]}", "{ActiveEffects:[{Id:1,Amplifier:0b}]}", "{ActiveEffects:[{Amplifier:1b}]}",
  "{ActiveEffects:[{Id:1,Ambient:0b,ShowParticles:1b,ShowIcon:1b}]}", "{ActiveEffects:[]}", "{ActiveEffects:[{}]}", "{ActiveEffects:{}}", "{ActiveEffects:[{id:1}]}",
  '{active_effects:[{id:"minecraft:speed"}]}', '{active_effects:[{id:"speed"}]}', '{active_effects:[{id:"minecraft:speed",amplifier:1b}]}', "{active_effects:[]}",
];

/** The path of an effect of the same pig, through `if data` and `data get`. */
export const paths: string[] = [
  "ActiveEffects", "ActiveEffects[]", "ActiveEffects[{Id:1}]", "ActiveEffects[{Id:1b}]", "ActiveEffects[{Id:1}].Id", "ActiveEffects[{Id:1}].Amplifier",
  "ActiveEffects[{Id:9}]", "active_effects", 'active_effects[{id:"minecraft:speed"}].amplifier', 'active_effects[{id:"minecraft:speed"}].id',
  "{ActiveEffects:[{Id:1}]}", "ActiveEffects[0].id",
];

/** `data` edits of a zombie with speed, and what it saves. */
export const edits: Record<string, string> = {
  merge: "merge entity @s {ActiveEffects:[{Id:5,Duration:20000}]}",
  merge_new: 'merge entity @s {active_effects:[{id:"minecraft:strength",duration:20000}]}',
  set: "modify entity @s ActiveEffects set value [{Id:5,Duration:20000}]",
  append: "modify entity @s ActiveEffects append value {Id:5,Duration:20000}",
  append_new: 'modify entity @s active_effects append value {id:"minecraft:strength",duration:20000}',
  field: "modify entity @s ActiveEffects[{Id:1}].Amplifier set value 4b",
  id: "modify entity @s ActiveEffects[{Id:1}].Id set value 5",
  remove: "remove entity @s ActiveEffects",
  remove_new: "remove entity @s active_effects",
};

/** Other entities and blocks that hold effects: what they save of the NBT given to them. */
export const holders: Record<string, { summon?: string; block?: string; paths: string[] }> = {
  cloud: { summon: "area_effect_cloud ~ ~ ~ {Duration:20000,Effects:[{Id:1,Duration:600,Amplifier:1b}],Potion:\"minecraft:strength\",Color:3}", paths: ["Effects", "effects", "Potion", "Color"] },
  cloud_new: { summon: 'area_effect_cloud ~ ~ ~ {Duration:20000,effects:[{id:"minecraft:speed",duration:600,amplifier:1b}]}', paths: ["Effects", "effects"] },
  arrow: { summon: "arrow ~ ~ ~ {CustomPotionEffects:[{Id:1,Duration:600}]}", paths: ["CustomPotionEffects", "custom_potion_effects"] },
  arrow_new: { summon: 'arrow ~ ~ ~ {custom_potion_effects:[{id:"minecraft:speed",duration:600}]}', paths: ["CustomPotionEffects", "custom_potion_effects"] },
  mooshroom: { summon: 'mooshroom ~ ~ ~ {Type:"brown",EffectId:1,EffectDuration:160}', paths: ["EffectId", "EffectDuration", "stew_effects"] },
  mooshroom_new: { summon: 'mooshroom ~ ~ ~ {Type:"brown",stew_effects:[{id:"minecraft:speed",duration:160}]}', paths: ["EffectId", "stew_effects"] },
  beacon: { block: "beacon{Primary:1,Secondary:10}", paths: ["Primary", "Secondary", "primary_effect", "secondary_effect"] },
  beacon_other: { block: "beacon{Primary:2,Secondary:99}", paths: ["Primary", "Secondary", "primary_effect", "secondary_effect"] },
  beacon_new: { block: 'beacon{primary_effect:"minecraft:speed",secondary_effect:"minecraft:regeneration"}', paths: ["Primary", "Secondary", "primary_effect", "secondary_effect"] },
};

/** A splash potion that breaks on a pig, and the effects of the pig. */
export const thrown: Record<string, string> = {
  old: "{CustomPotionEffects:[{Id:1,Duration:20000,Amplifier:1b}]}",
  new: '{custom_potion_effects:[{id:"minecraft:speed",duration:20000,amplifier:1b}]}',
};

/** Clouds over a pig, and the effects of the pig. */
export const clouds: Record<string, string> = {
  old: "{Effects:[{Id:1,Duration:20000,Amplifier:1b}],Duration:40,WaitTime:0,Radius:2f}",
  new: '{effects:[{id:"minecraft:speed",duration:20000,amplifier:1b}],Duration:40,WaitTime:0,Radius:2f}',
};
