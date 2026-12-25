/** The five lines that the synthetic tick functions repeat (#583). */
export const mix = [
  "scoreboard players operation #value bench += #one bench",
  "execute if score #gate bench matches 0 run scoreboard players set #gate bench 0",
  "execute as @e[tag=bench] at @s if block ~ ~-1 ~ minecraft:stone run scoreboard players add @s bench 1",
  "data modify storage bench:state value set value 1",
  "setblock 20 -59 0 minecraft:gold_block",
];

/** A function of `lines` lines. Its setblock lines take turns between iron and gold, so that each one changes the block. */
export const tickFunction = (lines: number): string =>
  Array.from({length: lines}, (_, i) => i % 5 === 4 && Math.floor(i / 5) % 2 === 0 ? "setblock 20 -59 0 minecraft:iron_block" : mix[i % mix.length]).join("\n") + "\n";
