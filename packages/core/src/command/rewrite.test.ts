import { describe, expect, it } from "vitest";
import type { NbtTag } from "../nbt/nbt.ts";
import { MappingLookup, type MappingTables } from "../mappings/mappings.ts";
import { readSelector } from "./arguments.ts";
import { CommandParser, toCommandIR, type CommandTreeNode } from "./parser.ts";
import { prepareSignPlacement } from "../features/text/prepare-sign.ts";
import { toRawText } from "../features/text/rawtext.ts";
import { signFacing } from "../features/text/sign-click.ts";
import { bedrockSignFacing, signSideFacing } from "../features/text/sign-click-table.ts";
import { StringReader } from "./reader.ts";
import { rewriteCommand, rewriteNativeCommand, rewriteSelector, type RewriteContext } from "./rewrite.ts";
import { rewriteRuntimeNative } from "./runtime-native.ts";
import { readSnbtValue } from "./snbt.ts";

const sel = (s: string) => rewriteSelector(readSelector(new StringReader(s)));
const text = (snbt: string): NbtTag => readSnbtValue(new StringReader(snbt));
const raw = (snbt: string) => toRawText(text(snbt), { selector: (s) => ({ ok: true, value: `<${s}>` }) });

describe("selector rewrite", () => {
  it("maps distance, limit/sort, level, gamemode and rotations to BE arguments", () => {
    expect(sel("@e[type=minecraft:armor_stand,distance=..3,limit=1,sort=nearest,tag=a]")).toEqual({ ok: true, value: "@e[type=armor_stand,r=3,tag=a,c=1]", warnings: [] });
    expect(sel("@e[distance=2..5.5,sort=furthest,limit=2]")).toMatchObject({ value: "@e[rm=2,r=5.5,c=-2]" });
    expect(sel("@a[level=3..,gamemode=!creative,x_rotation=-10..10,y_rotation=..90]")).toMatchObject({ value: "@a[lm=3,m=!creative,rxm=-10,rx=10,ry=90]" });
    expect(sel("@a[x=1,y=2,z=3,dx=4,dy=0,dz=5,scores={t=1..,u=..-1,v=3}]")).toMatchObject({ value: "@a[scores={t=1..,u=..-1,v=3},x=1.01,dx=3.98,y=1.99,dy=0,z=3.01,dz=4.98]", warnings: [] });
    expect(sel('@e[name="a b",tag=!x,type=!minecraft:pig]')).toMatchObject({ value: '@e[name="a b",tag=!x,type=!pig]' });
    expect(sel("@n[tag=t]")).toMatchObject({ value: "@e[tag=t,c=1]", warnings: [] });
    expect(sel("@s")).toMatchObject({ value: "@s" });
  });

  it("shrinks dx/dy/dz boxes so BE does not select entities that only touch a face (#580)", () => {
    // Java: [o+min(d,0), o+max(d,0)+1] per axis, strict overlap. BE: same box, but touching counts.
    expect(sel("@e[x=10,y=-60,z=5,dx=2,dy=1,dz=-3]")).toEqual({ ok: true, value: "@e[x=10.01,dx=1.98,y=-59.99,dy=0.98,z=2.01,dz=2.98]", warnings: [] });
    expect(sel("@e[x=10.5,y=64,z=5,dx=-1.5,dy=0,dz=1]")).toMatchObject({ value: "@e[x=9.01,dx=1.48,y=63.99,dy=0,z=5.01,dz=0.98]", warnings: [] });
    // 省略した軸は幅 1。起点がなければ実行位置から相対でずらす。
    expect(sel("@a[dy=2]")).toMatchObject({ value: "@a[dx=0,y=~0.01,dy=1.98,dz=0]", warnings: [expect.stringContaining("x・z 軸")] });
    expect(sel("@a[x=3,dx=0]")).toMatchObject({ value: "@a[x=3,dx=0,y=~-0.01,dy=0,dz=0]", warnings: [expect.stringContaining("x・z 軸")] });
    expect(sel("@a[x=3,y=4,z=5,dx=0,dy=0,dz=1]")).toMatchObject({ warnings: [expect.stringContaining("幅 1 の x 軸")] });
    expect(sel("@a[x=3,y=4,z=5,dx=2,distance=..4]")).toMatchObject({ value: "@a[r=4,x=3,y=4,z=5,dx=2]", warnings: [expect.stringContaining("distance")] });
    expect(sel("@a[x=3,y=4,z=5,distance=..4]")).toMatchObject({ value: "@a[r=4,x=3,y=4,z=5]", warnings: [] });
  });

  it("warns when the choice or order can change, and refuses what BE cannot select", () => {
    expect(sel("@e[limit=2]")).toMatchObject({ ok: true, value: "@e[c=2]", warnings: [expect.stringContaining("近い順")] });
    expect(sel("@e[sort=nearest]")).toMatchObject({ ok: true, value: "@e", warnings: [expect.stringContaining("sort=nearest")] });
    expect(sel("@r[limit=2,sort=random]")).toMatchObject({ value: "@r[c=2]", warnings: [] });
    expect(sel("@e[limit=1,sort=random]")).toMatchObject({ ok: false });
    expect(sel("@e[team=red]")).toMatchObject({ ok: false });
    expect(sel("@e[nbt={a:1b}]")).toMatchObject({ ok: false, message: expect.stringContaining("ランタイム") });
    expect(sel("@e[type=minecraft:marker]")).toMatchObject({ ok: true, value: "@e[type=je2be:marker]" });
    expect(sel("@e[type=!marker,tag=probe]")).toMatchObject({ ok: true, value: "@e[type=!je2be:marker,tag=probe]" });
    expect(sel("@e[type=#minecraft:skeletons]")).toMatchObject({ ok: false });
  });
});

describe("text to rawtext", () => {
  it("flattens strings, lists, extra, score and selector with § styles", () => {
    expect(raw('"hi"').rawtext).toEqual({ rawtext: [{ text: "hi" }] });
    expect(raw('[{"text":"A","color":"red"},"B",{"text":"C","bold":true}]').rawtext).toEqual({ rawtext: [{ text: "§cAB§r§c§lC" }] });
    expect(raw('{"text":"","extra":[{"score":{"name":"*","objective":"t"},"color":"gold"},{"selector":"@p"}]}').rawtext).toEqual({
      rawtext: [{ text: "§6" }, { score: { name: "*", objective: "t" } }, { text: "§r" }, { selector: "<@p>" }],
    });
    // SNBT の書き方（1.21.5 以降）でも同じ
    expect(raw("{text:'x',italic:1b,extra:[{text:'y',italic:false}]}").rawtext).toEqual({ rawtext: [{ text: "§ox§ry" }] });
    // 型の混ざったリストの先頭の文字列（SNBT では {"": …} に包まれる）を落とさない（#347）
    expect(raw("['Hi ',{text:'x',color:'red'}]")).toEqual({ rawtext: { rawtext: [{ text: "Hi §cx" }] }, issues: [] });
    expect(raw("['',{text:'x',bold:1b}]")).toEqual({ rawtext: { rawtext: [{ text: "§lx" }] }, issues: [] });
  });

  it("keeps translations with arguments and reports dropped or unsupported parts", () => {
    const t = raw('{"translate":"chat.type.text","with":["a",{"text":"b","color":"blue"}]}');
    expect(t.rawtext).toEqual({ rawtext: [{ translate: "chat.type.text", with: { rawtext: [{ text: "a" }, { text: "§9b" }] } }] });
    expect(t.issues).toEqual([{ severity: "warning", message: expect.stringContaining("翻訳キー") }]);
    expect(raw('{"text":"x","click_event":{"action":"run_command","command":"/say"}}').issues).toEqual([{ severity: "warning", message: expect.stringContaining("click_event") }]);
    expect(raw('{"text":"x","color":"#FF5050"}')).toMatchObject({ rawtext: { rawtext: [{ text: "§cx" }] }, issues: [{ severity: "warning" }] });
    expect(raw('{"nbt":"a","storage":"x:y"}').issues).toEqual([{ severity: "unsupported", message: expect.stringContaining("nbt") }]);
    expect(raw('{"keybind":"key.jump"}').issues[0]?.severity).toBe("unsupported");
  });
});

// commands.json と同じ形の小さな木（本物は Mojang のデータのため、Node のテストでは使わない。実物での確認は rewrite.servers.test.ts）
const arg = (parser: string, extra: Partial<CommandTreeNode> = {}): CommandTreeNode => ({ type: "argument", parser, ...extra });
const lit = (extra: Partial<CommandTreeNode> = {}): CommandTreeNode => ({ type: "literal", ...extra });
const entities = { type: "entities", amount: "multiple" };
const tail: Partial<CommandTreeNode> = { redirect: ["execute"] };
const tree: CommandTreeNode = {
  type: "root",
  children: {
    forceload: lit({ children: {
      add: lit({ children: { from: arg("minecraft:column_pos", { executable: true, children: { to: arg("minecraft:column_pos", { executable: true }) } }) } }),
      remove: lit({ children: { all: lit({ executable: true }), from: arg("minecraft:column_pos", { executable: true, children: { to: arg("minecraft:column_pos", { executable: true }) } }) } }),
      query: lit({ executable: true, children: { pos: arg("minecraft:column_pos", { executable: true }) } }),
    } }),
    say: lit({ children: { message: arg("minecraft:message", { executable: true }) } }),
    summon: lit({ children: { entity: arg("minecraft:resource", { executable: true, properties: { registry: "minecraft:entity_type" }, children: {
      pos: arg("minecraft:vec3", { executable: true, children: { nbt: arg("minecraft:nbt_compound_tag", { executable: true }) } }),
    } }) } }),
    kill: lit({ executable: true, children: { targets: arg("minecraft:entity", { executable: true, properties: entities }) } }),
    tag: lit({ children: { targets: arg("minecraft:entity", { properties: entities, children: {
      add: lit({ children: { name: arg("brigadier:string", { executable: true, properties: { type: "word" } }) } }),
      remove: lit({ children: { name: arg("brigadier:string", { executable: true, properties: { type: "word" } }) } }),
    } }) } }),
    tp: lit({ redirect: ["teleport"] }),
    teleport: lit({ children: { targets: arg("minecraft:entity", { properties: entities, children: {
      destination: arg("minecraft:entity", { executable: true, properties: { type: "entities", amount: "single" } }),
      location: arg("minecraft:vec3", { executable: true, children: {
        rotation: arg("minecraft:rotation", { executable: true }),
        facing: lit({ children: {
          entity: lit({ children: { facingEntity: arg("minecraft:entity", { executable: true, properties: { type: "entities", amount: "single" }, children: {
            facingAnchor: arg("minecraft:entity_anchor", { executable: true }),
          } }) } }),
          facingLocation: arg("minecraft:vec3", { executable: true }),
        } }),
      } }),
    } }) } }),
    tellraw: lit({ children: { targets: arg("minecraft:entity", { children: { message: arg("minecraft:component", { executable: true }) } }) } }),
    title: lit({
      children: {
        targets: arg("minecraft:entity", {
          children: {
            title: lit({ children: { title: arg("minecraft:component", { executable: true }) } }),
            times: lit({ children: { fadeIn: arg("minecraft:time", { children: { stay: arg("minecraft:time", { children: { fadeOut: arg("minecraft:time", { executable: true }) } }) } }) } }),
          },
        }),
      },
    }),
    fill: lit({ children: { from: arg("minecraft:block_pos", { children: { to: arg("minecraft:block_pos", { children: { block: arg("minecraft:block_state", { executable: true, children: {
      replace: lit({ executable: true, children: { filter: arg("minecraft:block_predicate", { executable: true }) } }) } }) } }) } }) } }),
    clone: lit({ children: { begin: arg("minecraft:block_pos", { children: { end: arg("minecraft:block_pos", { children: { destination: arg("minecraft:block_pos", { executable: true, children: {
      filtered: lit({ children: { filter: arg("minecraft:block_predicate", { executable: true, children: { move: lit({ executable: true }), normal: lit({ executable: true }), force: lit({ executable: true }) } }) } }),
      masked: lit({ executable: true, children: { normal: lit({ executable: true }), force: lit({ executable: true }) } }),
      replace: lit({ executable: true }),
    } }) } }) } }) } }),
    setblock: lit({ children: { pos: arg("minecraft:block_pos", { children: { block: arg("minecraft:block_state", { executable: true, children: { strict: lit({ executable: true }) } }) } }) } }),
    give: lit({
      children: {
        targets: arg("minecraft:entity", { children: { item: arg("minecraft:item_stack", { executable: true, children: { count: arg("brigadier:integer", { executable: true }) } }) } }),
      },
    }),
    scoreboard: lit({
      children: {
        objectives: lit({
          children: {
            add: lit({ children: { objective: arg("brigadier:string", { children: { criteria: arg("minecraft:objective_criteria", { executable: true, children: { displayName: arg("minecraft:component", { executable: true }) } }) } }) } }),
          },
        }),
      },
    }),
    execute: lit({
      children: {
        as: lit({ children: { targets: arg("minecraft:entity", { properties: entities, ...tail }) } }),
        in: lit({ children: { dimension: arg("minecraft:dimension", tail) } }),
        if: lit({ children: { block: lit({ children: { pos: arg("minecraft:block_pos", { children: { block: arg("minecraft:block_predicate", { executable: true, ...tail }) } }) } }) } }),
        unless: lit({ children: { block: lit({ children: { pos: arg("minecraft:block_pos", { children: { block: arg("minecraft:block_predicate", { executable: true, ...tail }) } }) } }) } }),
        store: lit({ children: { result: lit({ children: { score: lit({ children: { targets: arg("minecraft:score_holder", { children: { objective: arg("minecraft:objective", tail) } }) } }) } }) } }),
        run: lit(),
      },
    }),
    data: lit({ children: { get: lit({ children: { storage: lit({ children: { source: arg("minecraft:resource_location", { executable: true }) } }) } }) } }),
  },
};

const tables: MappingTables = {
  schemaVersion: 1,
  source: { repository: "test", revision: "test", javaVersion: "test", bedrockVersion: "test", sha256: {} },
  blocks: [
    { java: { id: "minecraft:stone", states: {} }, bedrock: { id: "minecraft:stone", states: {} } },
    ...["sand", "red_sand", "coarse_dirt", "dirt"].map((name) => ({ java: { id: `minecraft:${name}`, states: {} }, bedrock: { id: `minecraft:${name}`, states: {} } })),
    { java: { id: "minecraft:torch", states: {} }, bedrock: { id: "minecraft:torch", states: { torch_facing_direction: "top" } } },
    ...["east", "west"].map((facing) => ({ java: { id: "minecraft:wall_torch", states: { facing } }, bedrock: { id: "minecraft:torch", states: { torch_facing_direction: facing } } })),
    { java: { id: "minecraft:oak_sign", states: { rotation: "4" } },
      bedrock: { id: "minecraft:standing_sign", states: { ground_sign_direction: 4 } } },
    ...["east", "west"].flatMap((facing, d) =>
      ["false", "true"].map((waterlogged) => ({
        java: { id: "minecraft:oak_stairs", states: { facing, waterlogged } },
        bedrock: { id: "minecraft:oak_stairs", states: { weirdo_direction: d } },
      })),
    ),
  ],
  items: [
    { javaId: "minecraft:stone", bedrockId: "minecraft:stone" },
    { javaId: "minecraft:white_wool", bedrockId: "minecraft:wool", data: 0 },
    { javaId: "minecraft:red_wool", bedrockId: "minecraft:wool", data: 14 },
    { javaId: "minecraft:red_concrete", bedrockId: "minecraft:red_concrete", data: 14 },
    { javaId: "minecraft:stick", bedrockId: "minecraft:stick" },
    { javaId: "minecraft:debug_stick", bedrockId: "minecraft:stick" },
  ],
};

describe("command sign text", () => {
  const signContext = (textFormat: "json" | "snbt", version: string): RewriteContext => ({
    parser: new CommandParser(tree, { textFormat, version }),
    mappings: new MappingLookup(tables),
    blockDefaults: () => ({}),
  });
  const prepare = (nbt: string, ctx: RewriteContext) => {
    const source = `setblock ~ ~ ~ minecraft:oak_sign[rotation=4]${nbt}`;
    const parsed = ctx.parser.parse(source);
    if (!parsed.ok) throw parsed.error;
    return prepareSignPlacement(toCommandIR(source, parsed.nodes), ctx);
  };

  it("decodes the legacy front and the JSON-era two-faced text layouts", () => {
    const first = JSON.stringify({ text: "First", extra: [" line"] });
    const legacy = `{Text1:${JSON.stringify(first)},Text3:'"Third"'}`;
    expect(prepare(legacy, signContext("json", "1.19.4"))).toMatchObject({
      placement: { front: "First line\n\nThird\n", back: "\n\n\n", states: { ground_sign_direction: 4 } },
    });
    expect(prepare(legacy, signContext("json", "1.20.4"))).toMatchObject({ reason: expect.stringContaining("Text1〜Text4") });
    const messages = JSON.stringify([first, '""', '"Third"', '""']);
    expect(prepare(`{back_text:{messages:${messages}}}`, signContext("json", "1.20.4"))).toMatchObject({
      placement: { front: "\n\n\n", back: "First line\n\nThird\n" },
    });
  });

  it("compiles root run_command clicks of each face in line order (#589)", () => {
    const run = (command: string) => `{text:"x",click_event:{action:"run_command",command:${JSON.stringify(command)}}}`;
    const front = `[${run("/say one")},{text:"",extra:[${run("/say child")}]},{text:"u",click_event:{action:"open_url",url:"https://example.com"}},${run("kill @s")}]`;
    const nbt = (flag: string) => `{${flag}front_text:{messages:${front}},back_text:{messages:[${run("/say back")},"","",""]}}`;
    const flagged = prepare(nbt("allow_op_features:1b,"), signContext("snbt", "26.3"));
    expect(flagged).toMatchObject({ placement: { clicks: { id: "minecraft:standing_sign", yaw: 90, center: [0.5, 0.5],
      front: [{ command: expect.stringContaining("say one"), native: "say one" }, { command: expect.stringContaining("kill @s") }],
      back: [{ command: expect.stringContaining("say back") }] } } });
    expect(flagged && "warnings" in flagged && flagged.warnings).toEqual([expect.stringMatching(/front_text の 3 行目: クリック open_url/)]);
    // Java 26.3 refuses the clicks of a sign without the flag; earlier releases have no flag.
    const unflagged = prepare(nbt(""), signContext("snbt", "26.3"));
    expect(unflagged).not.toHaveProperty("placement.clicks");
    expect(unflagged && "warnings" in unflagged && unflagged.warnings).toContainEqual(expect.stringContaining("allow_op_features"));
    const legacy = JSON.stringify({ text: "a", clickEvent: { action: "run_command", value: "/say old" } });
    expect(prepare(`{front_text:{messages:${JSON.stringify([legacy, '""', '""', '""'])}}}`, signContext("json", "1.20.4")))
      .toMatchObject({ placement: { clicks: { front: [{ native: "say old" }], back: [] } } });
  });

  it("picks the facing side like Java's getSlotPlayerIsFacing", () => {
    const standing = { yaw: 0, center: [0.5, 0.5] as [number, number] };
    expect(signSideFacing(standing, [0, 64, 0], [0.5, 3])).toBe("front");
    expect(signSideFacing(standing, [0, 64, 0], [0.5, -3])).toBe("back");
    expect(signSideFacing({ yaw: 180, center: [0.5, 0.5] }, [0, 64, 0], [0.5, -3])).toBe("front");
    // A sign rotated by 90 degrees faces west; the boundary at 90 degrees is the front.
    expect(signSideFacing({ yaw: 90, center: [0.5, 0.5] }, [0, 64, 0], [-3, 0.5])).toBe("front");
    expect(signSideFacing(standing, [0, 64, 0], [3.5, 0.5])).toBe("front");
    expect(signFacing("minecraft:oak_wall_sign", { facing: "north" })).toEqual({ yaw: 180, center: [0.5, 0.9375] });
    expect(signFacing("minecraft:oak_sign", { rotation: "12" })).toEqual({ yaw: 270, center: [0.5, 0.5] });
    expect(signFacing("minecraft:stone", {})).toBeUndefined();
  });

  it("reads the same facing from the states of the Bedrock sign (#1348)", () => {
    const north = { yaw: 180, center: [0.5, 0.5] };
    expect(bedrockSignFacing({ ground_sign_direction: 12 })).toEqual(signFacing("minecraft:oak_sign", { rotation: "12" }));
    for (const [direction, facing] of [[2, "north"], [3, "south"], [4, "west"], [5, "east"]] as const) {
      expect(bedrockSignFacing({ facing_direction: direction })).toEqual(signFacing("minecraft:oak_wall_sign", { facing }));
      // The rotation of a hanging sign on the side of a block and the direction of one below a block mean nothing.
      expect(bedrockSignFacing({ hanging: false, attached_bit: false, facing_direction: direction, ground_sign_direction: 1 }))
        .toEqual(signFacing("minecraft:oak_wall_hanging_sign", { facing }));
      expect(bedrockSignFacing({ hanging: true, attached_bit: false, facing_direction: direction, ground_sign_direction: 8 })).toEqual(north);
    }
    expect(bedrockSignFacing({})).toBeUndefined();
    expect(bedrockSignFacing({ facing_direction: 0 })).toBeUndefined();
  });

  it("identifies the face, line and unsupported component in the conversion diagnostic", () => {
    const ctx = signContext("snbt", "26.3");
    const source = `setblock ~ ~ ~ oak_sign[rotation=4]{back_text:{messages:["",{"":""},{selector:"@s"},""]}}`;
    expect(rewriteCommand(source, ctx)).toMatchObject({ status: "unsupported",
      issues: [{ message: expect.stringMatching(/back_text.*3 行目.*selector/) }],
    });
  });
});

describe("command rewrite", () => {
  const ctx: RewriteContext = {
    parser: new CommandParser(tree, { textFormat: "json" }),
    mappings: new MappingLookup(tables),
    blockDefaults: (id) => (id === "minecraft:oak_stairs" ? { facing: "east", waterlogged: "false" } : undefined),
  };
  const rw = (c: string) => rewriteCommand(c, ctx);

  it("rewrites absolute forceload ranges and reports limitations", () => {
    expect(rw("forceload add -1 0 16 31")).toMatchObject({ status: "rewritten", command: "tickingarea add -16 0 0 31 0 31 je2be_fl_n1_p0_p1_p1", issues: [{ severity: "warning" }] });
    expect(rw("forceload remove 16 31 -1 0")).toMatchObject({ command: "tickingarea remove je2be_fl_n1_p0_p1_p1" });
    expect(rw("forceload add 1 1")).toMatchObject({ command: "tickingarea add 0 0 0 15 0 15 je2be_fl_p0_p0_p0_p0" });
    expect(rw("forceload remove 1 1")).toMatchObject({ command: "tickingarea remove je2be_fl_p0_p0_p0_p0" });
    expect(rw("execute in minecraft:the_nether run forceload add 1 1")).toMatchObject({ command: "execute in nether run tickingarea add 0 0 0 15 0 15 je2be_fl_p0_p0_p0_p0" });
    expect(rw("forceload remove all")).toMatchObject({ command: "tickingarea remove_all", issues: [{ severity: "warning" }] });
    expect(rw("forceload add 0 0 159 159")).toMatchObject({ status: "unsupported" });
    expect(rw("forceload add ~ ~")).toMatchObject({ status: "unsupported" });
    expect(rw("forceload query")).toMatchObject({ status: "unsupported" });
    const source = "execute in minecraft:the_nether run forceload add 1 1";
    const parsed = ctx.parser.parse(source);
    if (!parsed.ok) throw new Error(parsed.error.message);
    const command = toCommandIR(source, parsed.nodes).command;
    if (!command) throw new Error("missing command");
    expect(rewriteRuntimeNative(command, source)).toMatchObject({ command: "tickingarea add 0 0 0 15 0 15 je2be_fl_p0_p0_p0_p0" });
  });

  it("rewrites only the parts that differ and keeps the rest of the text", () => {
    expect(rw("/kill @e[type=minecraft:pig,distance=..5]")).toEqual({ status: "rewritten", command: "kill @e[type=pig,r=5]", issues: [] });
    expect(rw("kill @s")).toEqual({ status: "unchanged", command: "kill @s", issues: [] });
    expect(rw("say hi @e[distance=..2] and @alice")).toMatchObject({ command: "say hi @e[r=2] and @alice" });
    expect(rw('tellraw @a {"text":"x","color":"red"}')).toMatchObject({ command: 'tellraw @a {"rawtext":[{"text":"§cx"}]}' });
    expect(rw('title @a title "Hi"')).toMatchObject({ command: 'titleraw @a title {"rawtext":[{"text":"Hi"}]}' });
    expect(rw("title @a times 1s 2 0.5s")).toMatchObject({ command: "title @a times 20 2 10" });
  });

  it("explains unsupported lectern book versions, payloads and placement modes", () => {
    const source = "setblock 1 2 3 lectern[has_book=true]{Book:{}}";
    expect(rewriteCommand(source, { ...ctx, sourceVersion: "1.21.11" })).toMatchObject({
      status: "unsupported", issues: [{ message: expect.stringContaining("Java 26.3") }],
    });
    expect(rewriteCommand(source, { ...ctx, sourceVersion: "26.3" })).toMatchObject({
      status: "unsupported", issues: [{ message: expect.stringContaining("written_book") }],
    });
    expect(rewriteCommand(source + " strict", { ...ctx, sourceVersion: "26.3" })).toMatchObject({
      status: "unsupported", issues: [{ message: expect.stringContaining("配置モード strict") }],
    });
  });

  it("maps blocks with Java defaults, block predicates, items and dimensions", () => {
    expect(rw("setblock 1 2 3 minecraft:oak_stairs[facing=west]")).toMatchObject({ command: 'setblock 1 2 3 minecraft:oak_stairs ["weirdo_direction"=1]' });
    expect(rw("setblock 1 2 3 oak_stairs")).toMatchObject({ command: 'setblock 1 2 3 minecraft:oak_stairs ["weirdo_direction"=0]' });
    expect(rw("setblock 1 2 3 oak_stairs[waterlogged=true]")).toMatchObject({ status: "rewritten", issues: [{ severity: "warning", message: expect.stringContaining("水没") }] });
    expect(rw("execute if block ~ ~ ~ oak_stairs[facing=west] run kill @s")).toMatchObject({ command: 'execute if block ~ ~ ~ minecraft:oak_stairs ["weirdo_direction"=1] run kill @s' });
    expect(rw("execute if block ~ ~ ~ oak_stairs[waterlogged=true] run kill @s")).toMatchObject({ status: "unsupported" });
    expect(rw("execute in minecraft:the_nether run kill @s")).toMatchObject({ command: "execute in nether run kill @s" });
    expect(rw("execute in demo:room run kill @s")).toMatchObject({ status: "unsupported", issues: [{ message: "カスタムディメンション demo:room は BE にない" }] });
    expect(rw("give @a minecraft:red_wool 3")).toMatchObject({ command: "give @a minecraft:wool 3 14" });
    expect(rw("give @a minecraft:white_wool")).toMatchObject({ command: "give @a minecraft:wool" });
    expect(rw("give @a minecraft:red_concrete 2")).toMatchObject({ command: "give @a minecraft:red_concrete 2" });
    expect(rw("give @a minecraft:stick")).toMatchObject({ status: "unchanged" });
    expect(rw("give @a minecraft:debug_stick")).toMatchObject({
      status: "unsupported", issues: [{message: expect.stringContaining("minecraft:debug_stick")}],
    });
    expect(rw("give @a stone 2")).toMatchObject({ status: "unchanged", command: "give @a stone 2" });
    expect(rw("scoreboard objectives add t dummy {\"text\":\"Time\"}")).toMatchObject({ command: 'scoreboard objectives add t dummy "Time"' });
    expect(rw('scoreboard objectives add t dummy {"text":"Time","color":"red"}')).toMatchObject({ command: "scoreboard objectives add t dummy", issues: [{ severity: "warning" }] });
  });

  it("keeps a Bedrock block condition from matching blocks that once shared the ID (#1500)", () => {
    expect(rw("execute if block ~ ~-1 ~ sand run kill @s")).toMatchObject({ status: "rewritten",
      command: "execute if block ~ ~-1 ~ minecraft:sand unless block ~ ~-1 ~ minecraft:red_sand run kill @s" });
    expect(rw("execute if block 1 2 3 dirt")).toMatchObject({ command: "execute if block 1 2 3 minecraft:dirt unless block 1 2 3 minecraft:coarse_dirt" });
    expect(rw("execute unless block ~ ~-1 ~ sand run kill @s")).toMatchObject({ status: "unsupported", issues: [{ message: expect.stringContaining("red_sand") }] });
    // Only the type that kept the old ID matches others.
    for (const kind of ["if", "unless"]) {
      expect(rw(`execute ${kind} block ~ ~ ~ minecraft:red_sand run kill @s`)).toMatchObject({ status: "unchanged" });
    }
  });

  it("keeps a Bedrock block condition from matching another Java block of the same ID (#1568)", () => {
    const states = (direction: string) => `minecraft:torch ["torch_facing_direction"="${direction}"]`;
    expect(rw("execute if block ~ ~1 ~ wall_torch run kill @s")).toMatchObject({ status: "rewritten",
      command: `execute if block ~ ~1 ~ minecraft:torch unless block ~ ~1 ~ ${states("top")} run kill @s` });
    expect(rw("execute if block ~ ~1 ~ wall_torch[facing=east]")).toMatchObject({ command: `execute if block ~ ~1 ~ ${states("east")}` });
    const fill = "fill 0 0 0 1 0 0 stone replace", clone = "clone 0 0 0 1 0 0 5 0 0 filtered";
    for (const command of ["execute unless block ~ ~1 ~ wall_torch run kill @s", `${fill} wall_torch`, `${clone} wall_torch`]) {
      expect(rw(command), command).toMatchObject({ status: "unsupported", issues: [{ message: expect.stringContaining("別のブロック") }] });
    }
    // The runtime runs one command for each state.
    const each = (prefix: string) => ["east", "west"].map(direction => `${prefix} ${states(direction)}`).join("\n");
    expect(rewriteNativeCommand(`${fill} wall_torch`, ctx)).toMatchObject({ command: each("fill 0 0 0 1 0 0 minecraft:stone replace") });
    expect(rewriteNativeCommand(`${clone} wall_torch`, ctx)).toMatchObject({ command: each(`${clone} normal`) });
    expect(rewriteNativeCommand(`${clone} wall_torch move`, ctx)).toMatchObject({ command: each(`${clone} move`) });
    expect(rewriteNativeCommand("clone 0 0 0 1 0 0 1 0 0 filtered wall_torch force", ctx)).toMatchObject({ status: "unsupported" });
  });

  it("leaves a filtered clone that Bedrock would apply to other blocks to the runtime (#1547)", () => {
    const clone = "clone 0 0 0 1 0 0 5 0 0 filtered";
    expect(rw(`${clone} sand`)).toMatchObject({ status: "unsupported", issues: [{ message: expect.stringContaining("red_sand") }] });
    expect(rw(`${clone} red_sand move`)).toMatchObject({ status: "rewritten", command: "clone 0 0 0 1 0 0 5 0 0 filtered move minecraft:red_sand" });
    // The runtime checks the source before it runs this one.
    expect(rewriteNativeCommand(`${clone} sand`, ctx)).toMatchObject({ command: `${clone} normal minecraft:sand` });
  });

  it("leaves a filtered or masked clone onto itself, which Java refuses, to the runtime (#1587)", () => {
    for (const form of ["filtered red_sand", "filtered red_sand normal", "masked", "masked normal"]) {
      expect(rw(`clone 0 0 0 2 0 0 1 0 0 ${form}`), form).toMatchObject({ status: "unsupported", issues: [{ message: expect.stringContaining("重なる") }] });
      expect(rw(`clone 0 0 0 2 0 0 3 0 0 ${form}`).status, form).not.toBe("unsupported");
      expect(rw(`clone ~ ~ ~ ~2 ~ ~ 1 0 0 ${form}`), form).toMatchObject({ issues: [{ message: expect.stringContaining("重なる") }] });
      // The runtime compares the resolved areas.
      expect(rewriteNativeCommand(`clone 0 0 0 2 0 0 1 0 0 ${form}`, ctx).status, form).not.toBe("unsupported");
    }
    expect(rw("clone 0 0 0 2 0 0 1 0 0 masked force").status).not.toBe("unsupported");
    // Both editions refuse this one.
    expect(rw("clone 0 0 0 2 0 0 1 0 0 replace").status).not.toBe("unsupported");
  });

  it("maps summon types and rejects NBT and unmapped types", () => {
    expect(rw("summon minecraft:end_crystal 4 -60 8")).toMatchObject({ status: "rewritten", command: "summon ender_crystal 4 -60 8" });
    expect(rw("summon armor_stand")).toMatchObject({ status: "unchanged", command: "summon armor_stand" });
    expect(rw("execute as @s run summon minecraft:armor_stand ~ ~ ~")).toMatchObject({ command: "execute as @s run summon armor_stand ~ ~ ~" });
    for (const command of ["summon minecraft:area_effect_cloud", "summon minecraft:item", "summon minecraft:marker", "summon custom:entity", "summon armor_stand ~ ~ ~ {}", 'summon armor_stand ~ ~ ~ {Tags:["probe"]}']) {
      expect(rw(command), command).toMatchObject({ status: "unsupported" });
    }
  });

  it("keeps kill, tag and teleport, and drops entity and feet from tp facing entity (features/entity)", () => {
    expect(rw("tag @e[tag=a] add b")).toMatchObject({ status: "unchanged" });
    expect(rw("tag @e[tag=a] remove b")).toMatchObject({ status: "unchanged" });
    expect(rw("tp @e[tag=a] ~1 ~ ~ ~45 ~10")).toMatchObject({ status: "unchanged" });
    expect(rw("teleport @e[tag=a] @e[tag=b,limit=1]")).toMatchObject({ command: "teleport @e[tag=a] @e[tag=b,c=1]" });
    expect(rw("tp @e[tag=a] 1 2 3 facing 4 5 6")).toMatchObject({ status: "unchanged" });
    expect(rw("tp @e[tag=a] 1 2 3 facing entity @e[tag=b,limit=1]")).toMatchObject({ status: "rewritten", command: "tp @e[tag=a] 1 2 3 facing @e[tag=b,c=1]" });
    expect(rw("teleport @s 1 2 3 facing entity @e[tag=b,limit=1] feet")).toMatchObject({ command: "teleport @s 1 2 3 facing @e[tag=b,c=1]" });
    expect(rw("tp @s 1 2 3 facing entity @e[tag=b,limit=1] eyes")).toMatchObject({ status: "unsupported", issues: [{ message: expect.stringContaining("eyes") }] });
  });

  it("reports commands that need the runtime or have no BE form", () => {
    expect(rw("execute store result score @s t run kill @s")).toMatchObject({ status: "unsupported", issues: [{ message: expect.stringContaining("execute store") }] });
    expect(rw("data get storage a:b")).toMatchObject({ status: "unsupported", issues: [{ message: expect.stringContaining("data") }] });
    expect(rw("setblock 1 2 3 stone strict")).toMatchObject({ status: "unsupported" });
    expect(rw("scoreboard objectives add t minecraft.custom:minecraft.jump")).toMatchObject({ status: "unsupported" });
    expect(rw("kill @e[nbt={a:1b}]")).toMatchObject({ status: "unsupported" });
    expect(rw("give @a minecraft:diamond")).toMatchObject({ status: "unsupported" });
    expect(rw("kill @e[")).toMatchObject({ status: "invalid" });
  });
});
