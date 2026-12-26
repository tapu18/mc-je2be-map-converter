// コマンドのパーサと中間表現（design.md 5.2、#13）
export * from "./reader.ts";
export * from "./snbt.ts";
export * from "./arguments.ts";
export * from "./command-tree.ts";
export * from "./parser.ts";
export * from "./version.ts";
export * from "./grammar.ts";
export * from "./pack-format.ts";
export * from "../features/text/rawtext.ts";
export * from "./rewrite.ts";
export { placeTemplate, type PlaceTemplate } from "./place-template.ts";
export * from "./macro-template.ts";


export * from "./ir-codec.ts";

export * from "./normalize-26-3.ts";
export * from "./normalize-1-21-2.ts";
export * from "./normalize-26-2.ts";
export * from "./normalize-1-21-11.ts";
export * from "./normalize-26-1.ts";
export * from "./normalize-schedule-26-3.ts";
export * from "./normalize-1-21.ts";
export * from "./normalize-1-21-9.ts";
export { currentId, renamedAt } from "./renamed-ids.ts";
export { NAMED_EFFECTS_DATA_VERSION, upgrade1_20_2Data, upgrade1_20_2ItemTag, upgrade1_20_2Pattern } from "./normalize-1-20-2.ts";
export { upgrade1_20_3Data } from "./normalize-1-20-3.ts";
export { lenientJsonText } from "./lenient-text.ts";
export { normalize1_20_5ItemsAndText } from "./normalize-1-20-5.ts";
export { normalizeCommandIR, type CommandNormalization } from "./normalize-command.ts";
export { unconvertedLine, unconvertedOutcomes, type LineOutcome } from "./unconverted-line.ts";
