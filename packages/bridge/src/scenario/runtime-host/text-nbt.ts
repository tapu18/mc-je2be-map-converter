// Shared input of the Java client and BDS comparison of nbt text components (#840).
import type { ScenarioDatapack } from "../types.ts";

export const textBot = "TextProbe";
const at = "probe:text";
const from = (path: string, more: object = {}) => ({nbt: path, storage: at, ...more});

/** SNBT of the probed storage. */
const values: Record<string, string> = {
  string: '"plain"', empty: '""', quote: `'a"b'`, multiline: '"a\\nb"',
  byte: "1b", short: "2s", int: "3", long: "4L",
  float: "1.5f", float_tenth: "0.1f", double: "2.5d", double_whole: "10d", double_big: "12345678.9d", double_small: "0.0001d",
  ints: "[1,2]", strings: '["a","b"]', mixed: '[1,"a"]', none: "[]", hollow: "{}",
  compound: `{b:1,a:"x","k k":2b,nested:{list:[{x:1.5f},{}]},quoted:'a"b'}`,
  int_array: "[I;1,2]", byte_array: "[B;1b,2b]", long_array: "[L;1L]",
  component: '{text:"T",color:"red"}', components: '[{text:"A",color:"red"},{text:"B"},"C"]',
  siblings: '["X",{text:"Y",bold:true}]', json: `'{"text":"J","color":"blue"}'`, broken: "{foo:1}",
  partly: '[{text:"A"},{foo:1},{text:"B"}]',
  score: '{score:{name:"#value",objective:"probe"}}', nested: '{nbt:"string",storage:"probe:text"}', spacer: '" / "',
};

/** One text per case, shown with `tellraw` to the bot. */
export const textCases: Record<string, unknown> = {
  ...Object.fromEntries(Object.keys(values).map(key => [`value_${key}`, from(key)])),
  ...Object.fromEntries(["string", "int", "float", "compound", "mixed"].map(key => [`plain_${key}`, from(key, {plain: true})])),
  ...Object.fromEntries(["string", "empty", "int", "component", "components", "siblings", "json", "broken", "partly", "score", "nested", "ints"].map(key => [`interpret_${key}`, from(key, {interpret: true})])),
  each: from("strings[]"),
  each_separator: from("strings[]", {separator: " | "}),
  each_separator_style: from("strings[]", {separator: {text: "/", color: "gold"}, color: "green"}),
  each_separator_nbt: from("strings[]", {separator: from("spacer")}),
  each_interpret: from("components[]", {interpret: true}),
  each_interpret_separator: from("components[]", {interpret: true, separator: " "}),
  each_interpret_broken: from("partly[]", {interpret: true}),
  each_compound: from("compound.nested.list[]"),
  root: from("{}.int"),
  missing_path: from("absent"),
  missing_storage: {nbt: "absent", storage: "probe:none"},
  style: from("string", {color: "red", bold: true}),
  style_number: from("int", {color: "red"}),
  style_compound: from("compound", {color: "red"}),
  style_interpret: from("component", {interpret: true, color: "blue", italic: true}),
  extra: from("string", {color: "red", extra: [from("int"), {text: "!", color: "white"}]}),
  array: ["<", from("string"), {text: "> ", color: "gray"}, from("int"), from("components", {interpret: true}), "end"],
  with_text: {translate: "%s-%s", with: [from("int"), from("strings[]", {separator: ","})]},
  with_interpret: {translate: "%s", with: [from("components[]", {interpret: true, separator: ", "})]},
  with_score: {translate: "%s", with: [from("strings[]")], extra: [{score: {name: "#value", objective: "probe"}}]},
  entity_name: {nbt: "CustomName", entity: "@e[tag=text_one]"},
  entity_name_interpret: {nbt: "CustomName", entity: "@e[tag=text_one]", interpret: true},
  entity_pos: {nbt: "Pos[0]", entity: "@e[tag=text_one]"},
  entity_pos_all: {nbt: "Pos", entity: "@e[tag=text_one]"},
  entity_many: {nbt: "Pos[0]", entity: "@e[tag=text_probe,sort=nearest]"},
  entity_none: {nbt: "Pos", entity: "@e[tag=absent]"},
  entity_self: {nbt: "Pos[1]", entity: "@s"},
  block_id: {nbt: "Items[0].id", block: "6 80 6"},
  block_count: {nbt: "Items[].count", block: "6 80 6"},
  block_relative: {nbt: "Items[0].count", block: "~ ~-1 ~"},
  block_missing: {nbt: "Items[5].id", block: "6 80 6"},
  block_plain: {nbt: "Items[0].id", block: "5 79 5"},
};

/** Displays of `title`. */
export const titleCases: Record<string, {display: "title" | "subtitle" | "actionbar"; text: unknown}> = {
  title: {display: "title", text: from("string", {color: "gold"})},
  subtitle: {display: "subtitle", text: [from("int"), "/", from("strings[]")]},
  actionbar: {display: "actionbar", text: {text: "left ", extra: [from("component", {interpret: true})]}},
};

/** Macro lines, instantiated with `{key:"string"}`. */
export const macroCases: Record<string, string> = {
  macro_path: `$tellraw @a ${JSON.stringify(from("$(key)"))}`,
  macro_text: `$tellraw @a ${JSON.stringify({text: "$(key)", color: "red"})}`,
};

/** Clickable texts whose label is static and whose other parts are read at run time. */
export const clickCases: Record<string, unknown> = {
  click: [{text: "count: "}, from("int", {color: "red"}), {text: " >", click_event: {action: "run_command", command: "/function probe:clicked"}}],
};

export const textSetup = [
  "fill 5 79 5 18 79 12 stone",
  "scoreboard objectives add probe dummy", "scoreboard players set #value probe 7",
];

export const textDatapack: ScenarioDatapack = {functions: {
  "probe:setup": [
    ...Object.entries(values).map(([key, value]) => `data modify storage ${at} ${key} set value ${value}`),
    'summon marker 8.5 80 8.5 {Tags:["text_probe","text_one"]}',
    'data merge entity @e[tag=text_one,limit=1] {CustomName:{text:"Named",color:"aqua"}}',
    'summon marker 10.25 80 8.5 {Tags:["text_probe"]}',
    'setblock 6 80 6 chest{Items:[{Slot:0b,id:"minecraft:diamond",count:3},{Slot:4b,id:"minecraft:stone",count:2}]}',
  ],
  "probe:clicked": ["say clicked"],
  ...Object.fromEntries(Object.entries({...textCases, ...clickCases}).map(([name, text]) =>
    [`probe:show_${name}`, [`execute as @e[tag=text_one] positioned 6 81 6 run tellraw @a ${JSON.stringify(text)}`]])),
  ...Object.fromEntries(Object.entries(titleCases).map(([name, {display, text}]) => [`probe:show_${name}`, [`title @a ${display} ${JSON.stringify(text)}`]])),
  ...Object.fromEntries(Object.entries(macroCases).map(([name, line]) => [`probe:show_${name}`, [line]])),
}};

/** SNBT of the values whose text is recorded per Java version through the text of a text display (RCON only). */
export const versionValues: Record<string, string> = {
  string: '"plain"', quote: `'a"b'`, both: `'a"b\\'c'`, backslash: '"a\\\\b"', byte: "1b", short: "2s", int: "3", long: "4L",
  strings: '["a","it\'s \\"b\\"","\\\\"]', none: "[]", hollow: "{}", objects: "[{a:1},{}]",
  numbers: "{a:1e10d,b:1e-5d,c:0.001d,d:9999999d,e:1e7d,f:1.1f,g:1e7f,h:123456789f,i:-1.5d,j:1e300d,k:4.9e-324d,l:0.3f,m:33554432f,n:1e23d,o:2e-3d,p:100d,q:-0.0d}",
  compound: `{b:1,a:"x","k k":2b,c:[1,2],n:{z:1L}}`,
  keys: `{"1a":0,"a-b":1,"-a":2,"+1":3,"true":4,"null":5,"a\\"b":6,"a'b":7,"a\\\\b":8,"a.b":9,"_x":10,"1":11,".5":12,"a+b":13,"NaN":14,"True":15}`,
  byte_array: "[B;1b,2b]", int_array: "[I;1,2]", long_array: "[L;1L]", empty_array: "[I;]",
  long_array_cut: `[I;${Array(130).fill("1").join(",")}]`, deep: "[".repeat(66) + "]".repeat(66),
};
/** Values read with `interpret`. Up to 1.21.4 they are JSON text, later the component itself. */
export const versionInterpreted: Record<string, string> = {
  ...Object.fromEntries(["hello world", "1 2", "a,b", " ", "x ", "", "あ", "true", "null", "12", "1.5", "1.5f", "-", "NaN", "§cabc", "a:b", "a/b", "a=b", "a]", "a{b",
    "[1,2]", "[a,b]", "[a,,b]", "[a]", "[]", "{}", "{text:x}", "{'text':'x'}", `{"text":"a`, `"a" b`, `"a\\"b"`, `"a\\u0041"`,
    `{"text":5}`, `{"text":"J","color":"blue","extra":["k"]}`, `{"text":"a","bold":true}`, `{"text":"a","bold":"true"}`, `{"text":"a","color":"nope"}`, `{"text":"a","zzz":1}`,
    `{"text":"a","extra":[]}`, `{"extra":["a"]}`, `{"translate":"a.b","with":[1,"x"]}`, `{"keybind":"key.jump"}`, `["X",{"text":"Y"}]`, `[{"text":"a"},{"q":1}]`, `{"text":"a","extra":[{"q":1}]}`,
  ].map((text, index) => [`text_${index}`, JSON.stringify(text)])),
  ...Object.fromEntries([`{text:"T",color:"red"}`, `{text:"a b"}`, `{text:"a",bold:1b}`, `{text:"a",bold:"true"}`, `{text:"a",bold:1.0d}`, `{text:5}`, `{text:"a",color:"nope"}`, `{text:"a",color:"#12345"}`, `{text:"a",zzz:1}`,
    `{text:"a",extra:[]}`, `{extra:["a"]}`, `{foo:1}`, `{translate:"a.b",with:["1","x"]}`, `{translate:"a.b",with:[1,2]}`, `{keybind:"key.jump"}`, `{text:"a",extra:[{q:1}]}`,
    `[{text:"a"},{text:"b",color:"red"}]`, `[["a"],["b"]]`, `[{text:"a"},{q:1}]`, `["a","b"]`, `[]`, `[1,2]`, `[B;1b]`, `[I;1]`, `3`, `1b`, `2.5d`, `{text:"a",translate:"b"}`, `{text:"",type:"translatable",translate:"b"}`,
    `{nbt:"string",storage:"probe:text"}`, `{nbt:"component",storage:"probe:text",interpret:1b}`,
  ].map((value, index) => [`tag_${index}`, value])),
};
/** Several matches and separators. `jsons` holds JSON texts. */
export const versionLists: Record<string, object> = {
  each: {nbt: "strings[]"}, each_separator: {nbt: "strings[]", separator: "|"},
  each_interpret: {nbt: "jsons[]", interpret: true}, each_interpret_separator: {nbt: "jsons[]", interpret: true, separator: "|"},
  style: {nbt: "string", color: "red"}, plain: {nbt: "compound", plain: true}, missing: {nbt: "absent"},
};
export const versionSetup: Record<string, string> = {
  ...versionValues, ...versionInterpreted, component: `'{"text":"C"}'`, jsons: `['{"text":"A","color":"red"}','"B"']`,
};
export const versionCases: Record<string, object> = {
  ...Object.fromEntries(Object.keys(versionValues).map(key => [key, from(key)])),
  ...Object.fromEntries(Object.keys(versionInterpreted).map(key => [key, from(key, {interpret: true})])),
  ...Object.fromEntries(Object.entries(versionLists).map(([key, value]) => [key, {...value, storage: at}])),
};

/** Adjacent pieces with the same style are one run: its text, and its color and formats. A translation is a run by itself. */
export type ShownRun = [text: string | {translate: string; with: ShownRun[][]}, style: string];
const colorNames = ["black", "dark_blue", "dark_green", "dark_aqua", "dark_red", "dark_purple", "gold", "gray", "dark_gray", "blue", "green", "aqua", "red", "light_purple", "yellow", "white"];
const formats: Record<string, string> = {k: "obfuscated", l: "bold", m: "strikethrough", n: "underlined", o: "italic"};
const styleText = (style: Record<string, unknown>) => ["color", ...Object.values(formats)].flatMap(key => style[key] ? [key === "color" ? String(style[key]) : key] : []).join(" ");
function join(runs: ShownRun[]): ShownRun[] {
  const out: ShownRun[] = [];
  for (const [text, style] of runs) {
    const last = out.at(-1);
    if (text === "") continue;
    if (last && typeof last[0] === "string" && typeof text === "string" && last[1] === style) last[0] += text;
    else out.push([text, style]);
  }
  return out;
}

/** The runs of a text with § codes. `reset` is the style after §r. */
function codeRuns(text: string, start: Record<string, unknown>, reset: Record<string, unknown>): {runs: ShownRun[]; style: Record<string, unknown>} {
  let style = start;
  const runs = text.split("§").map((piece, index): ShownRun => {
    const code = index ? piece[0]! : "";
    if (code === "r") style = reset;
    else if (code in formats) style = {...style, [formats[code]!]: true};
    else if (code) style = {...style, color: colorNames[parseInt(code, 16)]};
    return [index ? piece.slice(1) : piece, styleText(style)];
  });
  return {runs, style};
}

/** What a resolved Java component shows. */
export function javaRuns(component: unknown): ShownRun[] {
  const walk = (value: unknown, inherited: Record<string, unknown>): ShownRun[] => {
    if (typeof value !== "object" || !value) return codeRuns(String(value), inherited, inherited).runs;
    const part = value as Record<string, unknown>;
    if (Object.keys(part).length === 1 && "" in part) return walk(part[""], inherited);
    const style = {...inherited, ...Object.fromEntries(["color", ...Object.values(formats)].filter(key => key in part).map(key => [key, part[key]]))};
    const own: ShownRun[] = "translate" in part
      ? [[{translate: part.translate as string, with: (part.with as unknown[] ?? []).map(javaRuns)}, styleText(style)]]
      : codeRuns(String(part.text), style, style).runs;
    return [...own, ...(part.extra as unknown[] ?? []).flatMap(child => walk(child, style))];
  };
  return join(walk(component, {}));
}

type RawPart = {text?: string; translate?: string; with?: {rawtext: RawPart[]}; score?: {name: string; objective: string}};
/** What a delegated rawtext shows, with its scores read from `scores`. */
export function bedrockRuns(rawtext: RawPart[], scores: Record<string, number>): ShownRun[] {
  const runs: ShownRun[] = [];
  let style: Record<string, unknown> = {};
  for (const part of rawtext) {
    if (part.translate !== undefined) runs.push([{translate: part.translate, with: (part.with?.rawtext ?? []).map(arg => bedrockRuns([arg], scores))}, styleText(style)]);
    else if (part.score) runs.push([String(scores[part.score.name]), styleText(style)]);
    else {
      const read = codeRuns(part.text ?? "", style, {});
      runs.push(...read.runs);
      style = read.style;
    }
  }
  return join(runs);
}

/** The place and the rawtext of a delegated `tellraw` or `titleraw`. */
export function delegatedText(command: string): {place: string; rawtext: RawPart[]} {
  const match = /^(tellraw|titleraw) (?:@\w(?:\[[^\]]*\])?|"[^"]*") (?:(title|subtitle|actionbar) )?(\{.*\})$/s.exec(command);
  if (!match) throw new Error(`not a delegated text: ${command}`);
  return {place: match[2] ?? "chat", rawtext: (JSON.parse(match[3]!) as {rawtext: RawPart[]}).rawtext};
}
export const packetPlaces: Record<string, string> = {set_title_text: "title", set_subtitle_text: "subtitle", set_action_bar_text: "actionbar"};
