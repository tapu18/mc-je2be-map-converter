// The Bedrock lines that the probe runs one by one and as one `.mcfunction` (#1631).
export const kinds = ["fill", "clone", "setblock", "tp", "tag"] as const;
export type Kind = (typeof kinds)[number];
export const sizes = [10, 100, 1000] as const;
/** Entities that `tp` and `tag` lines name, one per line in turn. */
export const targets = 10;
/** Layers y=-50 (first state) and y=-49 (second state) hold what `clone` copies. */
export const sourceY = [-50, -49] as const;

/** `count` lines that all change something, if the lines of the other variant (0 or 1) ran last. */
export function lines(kind: Kind, count: number, variant: 0 | 1): string[] {
  return Array.from({ length: count }, (_, i) => {
    const x = i % 16 * 4, z = Math.floor(i / 16) % 16 * 4, y = -40 + Math.floor(i / 256) * 2;
    const block = variant ? "dirt" : "stone", target = i % targets, round = Math.floor(i / targets);
    switch (kind) {
      case "fill": return `fill ${x} ${y} ${z} ${x + 3} ${y} ${z + 3} ${block}`;
      case "clone": return `clone ${x} ${sourceY[variant]} ${z} ${x + 3} ${sourceY[variant]} ${z + 3} ${x} ${y} ${z}`;
      case "setblock": return `setblock ${x} ${y} ${z} ${block}`;
      case "tp": return `tp @e[tag=p${target}] ${target * 2}.5 ${-30 + (round + variant) % 2}.0 ${round % 32}.5`;
      // An even number of rounds ends where it started.
      case "tag": return `tag @e[tag=p${target}] ${(round + (Math.ceil(count / targets) % 2 ? variant : 0)) % 2 ? "remove" : "add"} on`;
    }
  });
}
export const functionName = (kind: Kind, count: number, variant: number) => `bundle/${kind}_${count}_${variant}`;

/** Functions that tell when and how far Bedrock runs a function. `#v` collects digits in the order of the lines. */
const digit = (n: number) => ["scoreboard players operation #v p *= #ten p", `scoreboard players add #v p ${n}`];
export const semantics: Record<string, string[]> = {
  order_inner: digit(2),
  order: [...digit(1), "function order_inner", ...digit(3)],
  // Nothing to change, an unloaded position, no target: none of them stops the lines after it.
  failing: [...digit(1), "fill 0 -20 0 3 -20 3 air", ...digit(2), "setblock 100000 0 100000 stone", ...digit(3), "tag @e[tag=nobody] add on", ...digit(4)],
  fail_all: ["fill 0 -20 0 3 -20 3 air", "tag @e[tag=nobody] add on"],
  fail_last: ["setblock 0 -21 0 stone", "tag @e[tag=nobody] add on"],
  fail_first: ["tag @e[tag=nobody] add on", "setblock 0 -21 0 stone"],
  ok_two: ["setblock 0 -21 0 stone", "setblock 1 -21 0 stone"],
  ok_sixteen: ["fill 0 -21 0 3 -21 3 stone"],
  context: ["tag @s add ran", "setblock ~ ~ ~1 gold_block", "setblock ^ ^ ^3 diamond_block", "tp @s ~ ~2 ~"],
  callback: [...digit(1), "bundle:mark", ...digit(2)],
  long: Array(10_001).fill("scoreboard players add #n p 1") as string[],
  ...Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`deep_${i}`, ["scoreboard players add #n p 1", ...(i < 199 ? [`function deep_${i + 1}`] : [])]])),
  broken: ["scoreboard players add #n p 1", "no_such_command 1"],
};
