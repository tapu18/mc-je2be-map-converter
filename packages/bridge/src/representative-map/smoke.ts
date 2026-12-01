import type { PlaytestButton } from "../playtest.ts";
import type { Vec3 } from "../scenario/types.ts";
import type { RepresentativeMap, Section } from "./run.ts";

const button: PlaytestButton = { label: "開始", pos: [4, -60, 5], facing: "south" };
const goal: Vec3 = [8, -60, 4];
const observe = { scores: ["repr_stage"], blocks: [{ from: goal }] };
const required = ["scores.repr_stage.stage", "blocks.8,-60,4"];

export const smokeSection: Section = {
  id: "smoke",
  bounds: { from: [0, -61, 0], to: [15, -56, 15] },
  setup: ["fill 2 -61 2 10 -61 10 minecraft:smooth_stone"],
  datapack: {
    functions: {
      "representative:smoke/finish": [
        "scoreboard players add stage repr_stage 1",
        "setblock 8 -60 4 minecraft:gold_block",
      ],
    },
  },
  commandBlocks: [{
    pos: [4, -60, 4],
    kind: "impulse",
    facing: "south",
    alwaysActive: false,
    command: "execute if score stage repr_stage matches 0 run function representative:smoke/finish",
  }],
  buttons: [button],
  start: { id: "before-input", observe, required },
  steps: [
    { button, ticks: 25 },
    { checkpoint: { id: "after-input", observe, required } },
    { restart: true },
    { checkpoint: { id: "after-restart", observe, required } },
    { button, ticks: 25 },
  ],
  finish: { id: "after-repeat-input", observe, required },
};

export const smokeMap: RepresentativeMap = {
  spawn: [4, -60, 8],
  setup: ["scoreboard objectives add repr_stage dummy", "scoreboard players set stage repr_stage 0"],
  sections: [smokeSection],
};
