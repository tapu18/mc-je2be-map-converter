import { system } from "@minecraft/server";
import type { ProbeConfigs } from "../../../bridge/src/probe-contract.ts";
import { probeHooks } from "../main.js";
import { LineSkips } from "./line-skips.ts";

// 何も変えない関数の行を飛ばす切り替え（#1593）。BedrockServer の skipLines が、ほかのプローブの後に入れる。
declare const PROBE_CONFIG: ProbeConfigs["skip-lines"];
const {mode, mismatch, counts, request} = PROBE_CONFIG;

let skips: LineSkips | undefined, reports = 0;
probeHooks.skip = (state, roster) => skips = new LineSkips(state, {mode, list: hint => roster.select(hint), report: message => { if (reports++ < 20) console.warn(mismatch + message); }});
system.afterEvents.scriptEventReceive.subscribe(({id}) => { if (id === request) console.warn(counts + JSON.stringify(skips?.result() ?? {})); });
