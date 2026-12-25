import { system } from "@minecraft/server";
import type { ProbeConfigs } from "../../../bridge/src/probe-contract.ts";
import { probeHooks } from "../main.js";
import { reuseChecker } from "./reuse-compare.ts";

// 使い回しの検証モード（#1517）。BedrockServer の verifyReuse が、ほかのプローブの後に入れる。
declare const PROBE_CONFIG: ProbeConfigs["reuse-check"];
const {mismatch, counts: mark, request} = PROBE_CONFIG;

const {observer, counts} = reuseChecker(message => console.warn(mismatch + message));
probeHooks.reuse = observer;
system.afterEvents.scriptEventReceive.subscribe(({id}) => { if (id === request) console.warn(mark + JSON.stringify(counts)); });
