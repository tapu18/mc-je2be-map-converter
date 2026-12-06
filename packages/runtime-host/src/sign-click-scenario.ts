// Shared input of the Java and BDS sign click comparison (#589).
export const signBot = "SignProbe";
/** The player stands south of the row of signs at z = 5. */
export const signPlayer = [7.5, 80, 8.5] as const;
const run = (command: string) => ({text: command.slice(0, 12), click_event: {action: "run_command", command}});
const fn = (id: string) => run(`/function probe:${id}`);
export const signLines = (lines: unknown[]) => `[${[0, 1, 2, 3].map(i => JSON.stringify(lines[i] ?? "")).join(",")}]`;
const sign = (x: number, rotation: number, front: unknown[], back: unknown[] = [], flag = true) =>
  `setblock ${x} 80 5 oak_sign[rotation=${rotation}]{${flag ? "allow_op_features:1b," : ""}front_text:{messages:${signLines(front)}},back_text:{messages:${signLines(back)}}}`;
const step = (n: number) => ["scoreboard players operation #order seq *= #ten seq", `scoreboard players add #order seq ${n}`];

/** Signs placed by a converted function. Java 26.3 needs allow_op_features on each placed sign. */
export const signs = {
  order: 4, context: 5, back: 6, child: 7, unflagged: 8, failures: 9,
} as const;
/** Placed with RCON in Java and read from the saved chunk for BDS. */
export const worldSign = 10;
export const worldSignCommand = sign(worldSign, 0, [fn("l2"), run("scoreboard players add @s clicked 100")]);

export const signDatapack = {functions: {
  "probe:l1": step(1), "probe:l2": step(2), "probe:l3": step(3), "probe:l4": step(4),
  "probe:back": step(8), "probe:front": step(9), "probe:child": step(7), "probe:after": step(6),
  "probe:place": [
    // Four lines run in order; the back is not the facing side.
    sign(signs.order, 0, [fn("l1"), fn("l2"), fn("l3"), fn("l4")], [fn("back")]),
    // @s is the player, the position is the sign center and the rotation is 0 0, not the player's.
    sign(signs.context, 0, [run("scoreboard players add @s clicked 10"), run("setblock ~ ~1 ~ gold_block"),
      run("execute positioned ^ ^ ^1 run setblock ~ ~1 ~ diamond_block"), run("trigger choice add 3")]),
    // Facing north: the player south of it is behind the sign.
    sign(signs.back, 8, [fn("front")], [fn("back")]),
    // Only the root style of a line counts.
    sign(signs.child, 0, [{text: "", extra: [fn("child")]}]),
    // Java 26.3 refuses clicks without allow_op_features.
    sign(signs.unflagged, 0, [fn("l1")], [], false),
    // An unknown command and an admin command fail; later lines still run.
    sign(signs.failures, 0, [run("/notacommand"), fn("after"), run("/op SignProbe"), run("/scoreboard players add @s clicked 1000")]),
  ],
}};

/** Clicks in order; `order` clicks again to observe the consumed trigger. */
export const signClicks = [signs.order, signs.context, signs.back, signs.child, signs.unflagged, signs.failures, worldSign, signs.context];
/** Blocks written by the context sign. */
export const goldAt = [signs.context, 81, 5] as const;
export const diamondAt = [signs.context, 81, 6] as const;
