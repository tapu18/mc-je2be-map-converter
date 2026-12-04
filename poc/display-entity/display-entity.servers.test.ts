import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { BedrockServer, bridgeScriptApiVersion, JavaServer } from "@je2be/bridge";
import { jsonLines } from "../../packages/bridge/src/poc-kit.ts";
import { common, kinds, matrix, rootUpdate, specific, transform, translations } from "./fixtures.ts";

const here = dirname(fileURLToPath(import.meta.url));
const target = (tag: string) => `@e[tag=${tag},limit=1]`;

it("reads Java display fields and exercises the high-frequency root merge shape", async () => {
  const java = await JavaServer.start();
  try {
    await java.exec("tick freeze");
    for (const [index, kind] of kinds.entries()) {
      const initial = kind === "text_display" ? matrix : transform;
      const summoned = await java.exec(`summon ${kind} ${index + 1} 90 1 {Tags:["${kind}"],${common},${specific[kind]},transformation:${initial}}`);
      expect(summoned).toContain("Summoned");
    }

    const expectedTransformation = {
      translation: [1, 2, 3], left_rotation: [0, 0, 0, 1], scale: [2, 2, 2], right_rotation: [0, 0, 0, 1],
    };
    const dump = await java.dump({entities: true});
    for (const kind of kinds) {
      expect(dump.entities?.find(entity => entity.tags.includes(kind))?.nbt).toMatchObject({
        transformation: expectedTransformation,
        interpolation_duration: 6, teleport_duration: 4, brightness: {block: 7, sky: 12},
        height: 1.5, width: 2.5, view_range: 2, glow_color_override: 65280,
      });
      expect(await java.exec(`data get entity ${target(kind)} start_interpolation`)).toContain("no elements matching");
    }
    const read = (tag: string, path: string) => java.exec(`data get entity ${target(tag)} ${path}`);
    expect(await read("text_display", "text.extra[0].text")).toContain('"!"');
    for (const [path, value] of [["background", "1073807104"], ["shadow", "1b"], ["line_width", "64"], ["text_opacity", "96b"]] as const) {
      expect(await read("text_display", path)).toContain(`entity data: ${value}`);
    }
    expect(await read("item_display", 'item.components."minecraft:damage"')).toContain("entity data: 7");
    expect(await read("item_display", 'item.components."minecraft:custom_data".probe')).toContain("entity data: 7s");
    expect(await read("block_display", "block_state.properties.axis")).toContain('"x"');

    expect(await java.exec('summon interaction 5 90 1 {Tags:["click_probe"],height:1.5f,width:2.5f,response:1b}')).toContain("Summoned");
    expect(await read("click_probe", "width")).toContain("entity data: 2.5f");
    expect(await read("click_probe", "height")).toContain("entity data: 1.5f");
    expect(await read("click_probe", "view_range")).toContain("no elements matching");
    expect(await read("text_display", "response")).toContain("no elements matching");

    const overlaps = (tag: string, x: number) =>
      java.exec(`execute positioned ${x} 90 1 if entity @e[tag=${tag},dx=0,dy=0,dz=0]`);
    expect(await overlaps("text_display", 2)).toContain("Test failed");
    expect(await overlaps("click_probe", 6)).toContain("Test passed");
    expect(await java.exec(`data merge entity ${target("click_probe")} {width:0.5f}`)).toContain("Modified entity data");
    expect(await overlaps("click_probe", 6)).toContain("Test failed");

    const root = '{Tags:["text_display"]}';
    for (const x of translations) {
      expect(await java.exec(`data modify entity ${target("text_display")} ${root} merge value ${rootUpdate(x)}`)).toContain("Modified entity data");
      expect(await read("text_display", "transformation.translation[0]")).toContain(`entity data: ${x}.0f`);
    }
    expect(await read("text_display", "interpolation_duration")).toContain("entity data: 6");
    expect(await java.exec(`data modify entity ${target("text_display")} {Tags:["missing"]} merge value ${rootUpdate(3)}`)).toContain("Nothing changed");
    expect(await read("text_display", "transformation.translation[0]")).toContain("entity data: 1.0f");
  } finally {
    await java.stop();
  }
});

async function writePack(dir: string) {
  const put = (path: string, value: object) => {
    const filename = join(dir, path);
    mkdirSync(dirname(filename), {recursive: true});
    writeFileSync(filename, JSON.stringify(value));
  };
  put("manifest.json", {
    format_version: 2,
    header: {name: "Display entity PoC", description: "#383", uuid: "aaca652e-ca38-4c1d-b623-e2f8ac31a119", version: [1, 0, 0], min_engine_version: [1, 26, 60]},
    modules: [
      {type: "data", uuid: "7f22d27a-35ca-4a17-872a-3a9fc5f08411", version: [1, 0, 0]},
      {type: "script", language: "javascript", uuid: "33f7a959-6ff0-4658-ab3c-6cbd39f367c5", version: [1, 0, 0], entry: "scripts/main.js"},
    ],
    dependencies: [{module_name: "@minecraft/server", version: bridgeScriptApiVersion()}],
  });
  put("entities/display.json", {
    format_version: "1.21.0",
    "minecraft:entity": {
      description: {
        identifier: "probe:display", is_spawnable: true, is_summonable: true,
        properties: {"probe:x": {type: "float", range: [-8.5, 8.5], default: 0.5, client_sync: true}},
        animations: {timeline: "animation.probe.display"}, scripts: {animate: ["timeline"]},
      },
      components: {
        "minecraft:scale": {value: 1},
        "minecraft:collision_box": {width: 0, height: 0},
        "minecraft:physics": {has_gravity: false, has_collision: false},
        "minecraft:persistent": {},
      },
      component_groups: {scaled: {"minecraft:scale": {value: 2}}},
      events: {"probe:scaled": {add: {component_groups: ["scaled"]}}},
    },
  });
  put("animations/display.json", {
    format_version: "1.8.0",
    animations: {"animation.probe.display": {animation_length: 0.25, timeline: {"0.1": ["/tag @s add probe_timeline"]}}},
  });
  await build({
    entryPoints: [join(here, "probe.ts")], outfile: join(dir, "scripts/main.js"),
    bundle: true, format: "esm", external: ["@minecraft/server"],
  });
}

async function call(bds: BedrockServer, op: string): Promise<unknown> {
  const from = bds.log.length;
  bds.console(`scriptevent probe:display ${op}`);
  await bds.waitForLog(line => line.includes(`DISPLAY_PROBE {"op":"${op}"`), 30_000, op);
  const reply = jsonLines<{result?: unknown; error?: string}>(bds.log, "DISPLAY_PROBE", from)[0];
  if (!reply || reply.error) throw Error(reply?.error ?? "missing display probe response");
  return reply.result;
}

it("compares BDS display candidates and reloads typed virtual NBT", async () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-display-"));
  try {
    await writePack(dir);
    let bds = await BedrockServer.start({behaviorPacks: [dir]});
    try {
      const expected = JSON.parse(readFileSync(join(here, "results.json"), "utf8"));
      expect(await call(bds, "setup")).toEqual(expected.setup);
      expect(await call(bds, "frames")).toEqual(expected.frames);
      expect(await call(bds, "text")).toEqual(expected.text);
      bds = await bds.restart();
      expect(await call(bds, "snapshot")).toEqual(expected.setup.entities);
      expect(await call(bds, "textCount")).toBe(expected.textCountAfterRestart);
    } finally {
      await bds.stop();
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
