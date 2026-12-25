// #387: syntax coverage for every fixed grammar shape, plus state comparison against Java.
import { expect, it } from "vitest";
import { rewriteCommand, type CommandTreeNode } from "@je2be/core";
import { loadRewriteContext } from "@je2be/converter";
import { BedrockServer, JavaServer, checkJavaSyntax, rewriteResources } from "./index.ts";
import type { Vec3 } from "./java-dump.ts";

const range = { from: [0, -50, 0] as Vec3, to: [15, -46, 4] as Vec3 };
const reset = "fill 0 -50 0 15 -46 4 minecraft:air";
// The filter must not be one of the 12 types that Bedrock's clone also applies to other blocks (#1547): those go to the runtime.
const filterBlock = "minecraft:gold_block";
const cloneSetup = [reset, "fill 1 -49 1 3 -49 1 minecraft:air", `setblock 1 -49 1 ${filterBlock}`,
  "setblock 2 -49 1 minecraft:dirt", "fill 7 -49 1 9 -49 1 minecraft:glass"];
const cases: { name: string; setup: string[]; command: string }[] = [];
for (const mask of ["", "replace", "masked", `filtered ${filterBlock}`]) {
  for (const mode of mask ? ["", "normal", "force", "move"] : [""]) {
    cases.push({ name: `clone ${mask} ${mode}`, setup: cloneSetup,
      command: `clone 1 -49 1 3 -49 1 7 -49 1 ${mask} ${mode}`.trim() });
  }
}
for (const mode of ["normal", "force", "move"]) {
  cases.push({ name: `overlap ${mode}`, setup: cloneSetup,
    command: `clone 1 -49 1 3 -49 1 2 -49 1 replace ${mode}` });
}
for (const mode of ["", "replace", "destroy", "keep", "hollow", "outline", "replace minecraft:stone"]) {
  cases.push({ name: `fill ${mode}`, setup: [reset, "fill 1 -49 1 3 -47 3 minecraft:dirt", "setblock 2 -48 2 minecraft:stone"],
    command: `fill 1 -49 1 3 -47 3 minecraft:glass ${mode}`.trim() });
}
for (const mode of ["", "replace", "destroy", "keep"]) {
  cases.push({ name: `setblock ${mode}`, setup: [reset, "setblock 1 -49 1 minecraft:dirt"],
    command: `setblock 1 -49 1 minecraft:glass ${mode}`.trim() });
}
cases.push({ name: "clone state filter", setup: [reset, "setblock 1 -49 1 minecraft:oak_log[axis=x]",
  "setblock 2 -49 1 minecraft:oak_log[axis=y]", "fill 7 -49 1 9 -49 1 minecraft:glass"],
command: "clone 1 -49 1 3 -49 1 7 -49 1 filtered minecraft:oak_log[axis=x] move" });
cases.push({ name: "fill state filter", setup: [reset, "setblock 1 -49 1 minecraft:oak_log[axis=x]", "setblock 2 -49 1 minecraft:oak_log[axis=y]"],
command: "fill 1 -49 1 3 -49 1 minecraft:glass replace minecraft:oak_log[axis=x]" });

it("compares clone/fill/setblock modes with Java and probes all 121 grammar shapes (#387)", async () => {
  const ctx = loadRewriteContext(await rewriteResources(), "snbt");
  const shapes: { command: string; unsupported: boolean }[] = [];
  const values: Record<string, string> = {
    "minecraft:block_pos": "0 -49 0", "minecraft:block_state": "minecraft:stone",
    "minecraft:block_predicate": filterBlock, "minecraft:dimension": "minecraft:overworld",
  };
  function walk(node: CommandTreeNode, parts: string[]): void {
    if (node.executable) {
      const command = parts.join(" ");
      shapes.push({ command, unsupported: /\b(strict|from|to)\b/.test(command) || /replace minecraft:gold_block (destroy|hollow|outline)$/.test(command) });
    }
    for (const [name, child] of Object.entries(node.children ?? {})) {
      const value = child.type === "literal" ? name
        : child.parser === "minecraft:block_pos" && name === "destination" ? "8 -49 0"
        : child.parser === "minecraft:block_pos" && name === "end" ? "2 -49 0" : values[child.parser ?? ""];
      if (!value) throw new Error(`Missing probe argument: ${name} ${child.parser}`);
      walk(child, [...parts, value]);
    }
  }
  for (const name of ["clone", "fill", "setblock"]) walk(ctx.parser.root.children![name]!, [name]);
  expect(shapes).toHaveLength(121);
  expect(shapes.filter(s => s.unsupported)).toHaveLength(97);
  expect((await checkJavaSyntax([...shapes.map(s => s.command), ...cases.map(c => c.command)]))
    .filter(r => !r.ok)).toEqual([]);

  for (const source of ["clone ~ ~ ~ ~2 ~ ~ ~1 ~ ~ replace move", "clone 1 -49 1 3 -49 1 2 -49 1 masked move",
    `clone 1 -49 1 3 -49 1 2 -49 1 filtered ${filterBlock} move`]) {
    expect(rewriteCommand(source, ctx), source).toMatchObject({ status: "unsupported" });
  }
  expect(rewriteCommand("clone 1 -49 1 3 -49 1 7 -49 1 filtered minecraft:stone", ctx))
    .toMatchObject({ status: "unsupported", issues: [{ message: expect.stringContaining("別のブロック（granite") }] });
  for (const source of ["clone ~ ~ ~ ~2 ~ ~ 1 -49 1 replace move", "clone ^ ^ ^ ^2 ^ ^ ^1 ^ ^ replace move"]) {
    expect(rewriteCommand(source, ctx), source).toMatchObject({ issues: [{ severity: "warning", message: expect.stringContaining("重なる") }] });
  }
  expect(rewriteCommand("clone ~ ~ ~ ~2 ~ ~ 1 ~3 1 replace move", ctx)).toMatchObject({ issues: [] });

  const expected = new Map<string, { pos: Vec3; type: string }[]>();
  const java = await JavaServer.start();
  try {
    for (const c of cases) {
      for (const command of c.setup) await java.exec(command);
      await java.exec(c.command);
      const dump = await java.dump({ blocks: range });
      expected.set(c.name, dump.blocks!.map(({ pos, type }) => ({ pos, type })));
    }
    // strict suppresses support updates; dropping the keyword would change Java's world.
    for (const mode of ["", " strict"]) {
      for (const command of ["setblock 1 -49 1 minecraft:air", "fill 1 -49 1 1 -49 1 minecraft:air",
        "clone 3 -49 1 3 -49 1 1 -49 1"]) {
        for (const setup of [reset, "setblock 1 -49 1 minecraft:stone", "setblock 1 -48 1 minecraft:torch"]) await java.exec(setup);
        await java.exec(command + mode);
        const dump = await java.dump({ blocks: { from: [1, -48, 1] } });
        expect(dump.blocks![0]!.type, command + mode).toBe(mode ? "minecraft:torch" : "minecraft:air");
      }
    }
  } finally { await java.stop(); }

  const bds = await BedrockServer.start();
  try {
    for (const s of shapes) {
      const output = rewriteCommand(s.command, ctx);
      if (s.unsupported) {
        expect(output, s.command).toMatchObject({ status: "unsupported" });
        expect(await bds.exec(s.command), s.command).toMatchObject({ ok: false, error: expect.stringContaining("Syntax error") });
      } else {
        if (!("command" in output)) throw new Error(JSON.stringify(output));
        expect(await bds.exec(output.command), s.command).toMatchObject({ ok: true });
      }
    }
    for (const command of ["setblock 1 -49 1 minecraft:air", "fill 1 -49 1 1 -49 1 minecraft:air",
      "clone 3 -49 1 3 -49 1 1 -49 1"]) {
      for (const setup of [reset, "setblock 1 -49 1 minecraft:stone", "setblock 1 -48 1 minecraft:torch"]) await bds.exec(setup);
      expect(await bds.exec(command)).toMatchObject({ ok: true });
      const block = await bds.request<{ type: string }[]>("blocks", { from: [1, -48, 1] });
      expect(block.result![0]!.type, command).toBe("minecraft:air");
    }
    for (const c of cases) {
      for (const command of [...c.setup, c.command]) {
        const output = rewriteCommand(command, ctx);
        if (c.name === "overlap move" && command === c.command) {
          expect(output).toMatchObject({ status: "unsupported" });
          // BDS accepts this syntax but reports zero and leaves the source untouched.
          expect(await bds.exec(command)).toMatchObject({ ok: true, result: { successCount: 0 } });
        } else {
          if (!("command" in output)) throw new Error(`${command}: ${JSON.stringify(output)}`);
          expect(await bds.exec(output.command), command).toMatchObject({ ok: true });
        }
      }
      const actual = await bds.request<{ pos: Vec3; type: string }[]>("blocks", range);
      expect(actual.ok, c.name).toBe(true);
      const observed = actual.result!.map(({ pos, type }) => ({ pos, type }));
      if (c.name === "overlap move") {
        expect(observed).not.toEqual(expected.get(c.name));
        expect(observed.find(b => b.pos.join(",") === "1,-49,1")?.type).toBe(filterBlock);
        expect(expected.get(c.name)!.find(b => b.pos.join(",") === "1,-49,1")?.type).toBe("minecraft:air");
      } else expect(observed, c.name).toEqual(expected.get(c.name));
    }
  } finally { await bds.stop(); }
});
