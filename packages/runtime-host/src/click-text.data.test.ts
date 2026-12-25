import { expect, it } from "vitest";
import { bedrockTriggerInput, triggerInputIR, CommandParser, defaultExecutionContext, deserializeCommandIR, executeCommand, normalizeCommandIR, prepareClickText, MappingLookup, RuntimeState, serializeCommandIR, toCommandIR } from "@je2be/core";
import { clickCaption } from "@je2be/core/host";
import { loadRewriteContext } from "@je2be/converter";
import { paths } from "../../bridge/src/paths.ts";
import { commitState, restoreState } from "./persistence.ts";

// Only trigger/function text is compiled here; the Node CI job intentionally has no downloaded mappings.
const mappings = new MappingLookup({schemaVersion:1,source:{repository:"",revision:"",javaVersion:"26.3",bedrockVersion:"1.26.60",sha256:{}},blocks:[],items:[]});
const ctx = loadRewriteContext({commandsJson: paths.commandsReport, blocksJson: paths.blocksReport, mappingsJson: "unused"}, "snbt", mappings);
const parse = (source: string, parser = ctx.parser) => {
  const parsed = parser.parse(source); if (!parsed.ok) throw Error(parsed.error.message);
  const normalized = normalizeCommandIR(toCommandIR(source, parsed.nodes), parser.options.version ?? "26.3");
  if (!normalized.ok) throw Error(normalized.reason); return normalized.ir;
};
it("compiles inherited and overridden click commands and reports non-executable actions", () => {
  const ir = parse(`tellraw @a [{text:'A',click_event:{action:'run_command',command:'/trigger t add -2'},extra:[{text:'B'},{text:'C',click_event:{action:'run_command',command:'/function probe:c'}}]},{text:'URL',click_event:{action:'open_url',url:'https://example.org'}},{text:'no',click_event:{action:'run_command',command:'/op @s'}}]`);
  const issues = prepareClickText(ir, ctx);
  expect(issues).toEqual([expect.stringContaining("open_url"), expect.stringContaining("権限")]);
  const value = ir.command!.nodes[1]!.value;
  if (value?.kind !== "text") throw Error("not text");
  expect(value.clicks!.choices.map(c => c.label)).toEqual(["A", "B", "C"]);
  expect(value.clicks!.choices.map(c => deserializeCommandIR(c.command))).toMatchObject([
    {ok:true, document:{ir:{source:"trigger t add -2"}}}, {ok:true, document:{ir:{source:"trigger t add -2"}}}, {ok:true, document:{ir:{source:"function probe:c"}}},
  ]);
  const roundtrip = deserializeCommandIR(serializeCommandIR({grammarVersion:"26.3",textFormat:"snbt",ir}));
  expect(roundtrip).toMatchObject({ok:true,document:{ir}});
});
it("names a menu line by its text before the first choice (#1392)", () => {
  const go = "click_event:{action:'run_command',command:'/trigger t'}";
  expect([
    `["",{text:'* Cellar '},{text:' ('},{text:'Hint 1',${go}},{text:') '},{text:'Hint 2',${go}}]`,
    `{text:'Tower: ',extra:['[',{text:'Go',${go}},' tail']}`,
    `[{text:'Go',${go}},' inherits']`,
    `{text:'',${go},extra:['Go']}`,
    `[{text:'(',color:red},{text:'Go',${go}},') tail']`,
  ].map(text => clickCaption(parse(`tellraw @a ${text}`)))).toEqual(["* Cellar", "Tower", "", "", ""]);
});
it("compiles legacy JSON clickEvent/value with its source grammar", () => {
  const parser = new CommandParser(ctx.parser.root,{textFormat:"json",version:"1.20.4"});
  const ir = parse('tellraw @a {"text":"old","clickEvent":{"action":"run_command","value":"/trigger t"}}',parser);
  expect(prepareClickText(ir,{...ctx,parser,sourceVersion:"1.20.4"})).toEqual([]);
  const value = ir.command!.nodes[1]!.value;
  expect(value?.kind === "text" && value.clicks?.choices).toHaveLength(1);
});
it("persists trigger enable flags and consumes only successful player triggers", () => {
  const player = {id:"p",type:"minecraft:player",name:"Probe",tags:[],position:[0,0,0] as [number,number,number],rotation:[0,0] as [number,number],dimension:"minecraft:overworld",eyeHeight:1.62};
  const host = {entities:()=>[player],readBlock:()=>undefined};
  let state = new RuntimeState(host);
  const context = {...defaultExecutionContext(),executor:player.id};
  const run = (line: string) => executeCommand(state,parse(line),undefined,context);
  expect(run("scoreboard objectives add t trigger")).toMatchObject({success:true});
  expect(run("trigger t")).toMatchObject({success:false});
  expect(run("scoreboard players enable @s t")).toMatchObject({success:true});
  const values = new Map<string,string>();
  const properties = {get:(key:string)=>values.get(key),set:(key:string,value?:string)=>{if(value===undefined)values.delete(key);else values.set(key,value);}};
  commitState(properties,state); state = restoreState(properties,host)!;
  expect(run("trigger t add -2")).toEqual({success:true,result:-2});
  expect(run("trigger t set 8")).toMatchObject({success:false});
  commitState(properties,state); state = restoreState(properties,host)!;
  expect(run("trigger t")).toMatchObject({success:false});
  expect(run("scoreboard players enable @s t")).toMatchObject({success:true});
  expect(run("trigger t set -2147483648")).toEqual({success:true,result:-2147483648});
  expect(run("scoreboard players enable @s t")).toMatchObject({success:true});
  expect(run("scoreboard players reset @s t")).toMatchObject({success:true});
  expect(run("trigger t")).toMatchObject({success:false});
});

it("builds the player /je2be:trigger input as the IR Java parses for trigger (#724)", () => {
  for (const [source, args] of [["trigger t", ["t"]], ["trigger t add -2", ["t", "add", -2]], ["trigger repr.ready_1 set 2147483647", ["repr.ready_1", "set", 2147483647]]] as const) {
    expect(triggerInputIR(...(args as unknown as [string]))).toEqual(parse(source));
    expect(bedrockTriggerInput(source)).toBe(`je2be:${source}`);
  }
  expect(triggerInputIR("a b")).toMatchObject({error: expect.any(String)});
  expect(triggerInputIR("t", "set")).toMatchObject({error: expect.any(String)});
  expect(triggerInputIR("t", "add", 2147483648)).toMatchObject({error: expect.any(String)});
  expect(bedrockTriggerInput("function a:b")).toBeUndefined();
});

it("requires OP for an execute wrapper even when its terminal is trigger", () => {
  const ir = parse(`tellraw @a {text:'wrapped',click_event:{action:'run_command',command:'/execute as @s run trigger t'}}`);
  expect(prepareClickText(ir,ctx)).toEqual([]);
  const value = ir.command!.nodes[1]!.value;
  expect(value?.kind === "text" && value.clicks?.choices[0]?.permission).toBe("operator");
});

it("routes a click command block to the writable runtime phase", async () => {
  const {compileRuntimeChain} = await import("../../converter/src/command-chains.ts");
  const source = `tellraw @a {text:'choose',click_event:{action:'run_command',command:'/trigger t'}}`;
  const result = compileRuntimeChain([{
    dimension:"minecraft:overworld",pos:[0,0,0],kind:"impulse",facing:"south",conditional:false,auto:true,trackOutput:false,command:source,
  }],ctx,"26.3","snbt",new RuntimeState(),new Map());
  expect(result).toMatchObject({deferred:"nbt",chain:{deferred:true}});
  if (!("chain" in result)) throw Error(result.reason);
  const decoded = deserializeCommandIR(result.chain.blocks[0]!.command!);
  expect(decoded).toMatchObject({ok:true});
});

it("reports unsupported click execution contexts instead of offering failing choices", () => {
  const ir = parse(`tellraw @a {text:'unavailable',click_event:{action:'run_command',command:'/execute if loaded ~ ~ ~ run function probe:a'}}`);
  expect(prepareClickText(ir,ctx)).toEqual([expect.stringContaining("文脈")]);
  const value = ir.command!.nodes[1]!.value;
  expect(value?.kind === "text" && value.clicks?.choices).toEqual([]);
});
