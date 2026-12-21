/** #1212: the same falling blocks in both editions. Each stands in its own 5 blocks along x, above a stone floor at y -60. */
export interface Case { name: string; block: string; states?: Record<string, string>; /** Height of the summon. */ y?: number; /** What stands at the landing place, by Java ID. */ at?: string; nbt?: string; victim?: true }
const tip = { block: "pointed_dripstone", states: { vertical_direction: "down", thickness: "tip" } };
export const cases: Case[] = [
  { name: "free", block: "redstone_block" },
  { name: "ground", block: "redstone_block", y: -59 },
  { name: "low", block: "redstone_block", y: -57.5 },
  { name: "inside", block: "redstone_block", y: -59, at: "redstone_block" },
  { name: "torch", block: "redstone_block", at: "torch" },
  { name: "torch_no_drop", block: "redstone_block", at: "torch", nbt: "DropItem:0b" },
  { name: "slab", block: "redstone_block", at: "smooth_stone_slab" },
  { name: "carpet", block: "redstone_block", at: "white_carpet" },
  { name: "water", block: "redstone_block", at: "water" },
  { name: "grass", block: "redstone_block", at: "short_grass" },
  { name: "snow", block: "redstone_block", at: "snow" },
  { name: "cancel", block: "redstone_block", nbt: "CancelDrop:1b" },
  { name: "still", block: "redstone_block", nbt: "NoGravity:1b" },
  { name: "tip", ...tip },
  { name: "tip_hurts", ...tip, y: -49, victim: true, nbt: "HurtEntities:1b,FallHurtAmount:2.0f,FallHurtMax:40" },
  { name: "tip_harmless", ...tip, y: -49, victim: true },
  { name: "block_hurts", block: "redstone_block", victim: true, nbt: "HurtEntities:1b,FallHurtAmount:1.5f,FallHurtMax:40" },
  { name: "block_max", block: "redstone_block", victim: true, nbt: "HurtEntities:1b,FallHurtAmount:1.5f,FallHurtMax:5" },
  { name: "low_hurts", block: "redstone_block", victim: true, y: -57.5, nbt: "HurtEntities:1b,FallHurtAmount:3.0f,FallHurtMax:40" },
];
export const place = (i: number) => ({ x: 2 + 5 * (i % 12), z: 2 + 5 * Math.floor(i / 12) });
export const ticks = 34;
