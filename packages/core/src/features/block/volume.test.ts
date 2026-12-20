import { expect, it } from "vitest";
import type { CommandIR } from "../../command/parser.ts";
import { volumeIssue, writtenVolume } from "./volume.ts";

type Command = NonNullable<CommandIR["command"]>;
/** `fill` or `clone` with the corners and literals after them. */
function command(name: "fill" | "clone", corners: string, ...literals: string[]): Command {
  const tokens = corners.split(" ");
  const corner = (id: string, at: number) => ({kind: "argument", name: id, start: 0, end: 0, parser: "minecraft:block_pos", value: {kind: "coordinates",
    coordinates: tokens.slice(at, at + 3).map(token => ({kind: token[0] === "~" ? "relative" : token[0] === "^" ? "local" : "absolute", value: Number(token.replace(/^[~^]/, ""))}))}});
  const [from, to] = name === "fill" ? ["from", "to"] : ["begin", "end"];
  return {name, nodes: [corner(from!, 0), corner(to!, 3), ...literals.map(literal => ({kind: "literal", name: literal, start: 0, end: 0}))]} as unknown as Command;
}

it("reads the volume of corners with one origin", () => {
  const volume = (corners: string) => writtenVolume(command("fill", corners));
  expect(volume("0 0 0 31 31 31")).toEqual({blocks: 32768, exact: true});
  expect(volume("31 31 32 0 0 0")).toEqual({blocks: 33792, exact: true});
  expect(volume("~-20 ~ ~-20 ~20 ~20 ~20")).toEqual({blocks: 41 * 21 * 41, exact: true});
  // ~0.5 and ~2 are 1 or 2 blocks apart after rounding.
  expect(volume("~0.5 ~ ~ ~2 ~ ~")).toEqual({blocks: 3, exact: false});
  expect(volume("0 0 0 ~ ~ ~")).toBeUndefined();
  expect(volume("^ ^ ^ ^ ^ ^40")).toMatchObject({exact: false});
  expect(volume("^ ^ ^ ^ ^ ^40")!.blocks).toBeLessThan(32768);
});

it("leaves large fills to the runtime and rejects the forms it cannot split", () => {
  const large = "0 0 0 31 31 32", open = "0 0 0 ~ ~ ~";
  for (const delegated of [false, true]) {
    for (const form of [command("fill", "0 0 0 31 31 31"), command("clone", "0 0 0 31 31 31"), command("fill", "0 0 0 31 31 31", "hollow")]) expect(volumeIssue(form, delegated)).toBeUndefined();
    for (const form of [command("clone", large), command("fill", large, "hollow"), command("fill", large, "outline")]) {
      expect(volumeIssue(form, delegated)).toMatchObject({severity: "unsupported", message: expect.stringMatching(/33792 ブロック.*分割に未対応/)});
    }
    for (const form of [command("clone", open), command("fill", open, "outline")]) expect(volumeIssue(form, delegated)).toMatchObject({severity: "warning"});
  }
  for (const literals of [[], ["replace"], ["keep"], ["destroy"]]) {
    expect(volumeIssue(command("fill", large, ...literals), true)).toBeUndefined();
    expect(volumeIssue(command("fill", large, ...literals), false)).toMatchObject({severity: "unsupported", message: expect.stringContaining("ランタイムで分割")});
    expect(volumeIssue(command("fill", open, ...literals), false)).toMatchObject({severity: "warning"});
  }
});
