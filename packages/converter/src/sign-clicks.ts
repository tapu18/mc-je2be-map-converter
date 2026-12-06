// Click commands of signs placed in the Java world (#589). Chunker keeps the text but drops the click events.
import {
  blockAt, blockEntities, child, compileSignClicks, signClickKey, signFacing, signOpFeaturesDataVersion, textFormatFor,
  type BlockDefaults, type NbtCompound, type RewriteContext, type SignClickTable,
} from "@je2be/core";

export interface SignClickReport {
  dimension: string;
  pos: [number, number, number];
  /** registered: at least one line runs in BE. skipped: no line can run. */
  status: "registered" | "skipped";
  issues: string[];
}

const SIGN_ENTITIES = new Set(["minecraft:sign", "minecraft:hanging_sign"]);
const num = (t: ReturnType<typeof child>): number => (t && typeof t.value === "number" ? t.value : NaN);

/** True when a line's root style may carry a click event, before parsing the text. */
function mayHaveClick(be: NbtCompound): boolean {
  let found = false;
  const visit = (tag: unknown): void => {
    if (found || !tag || typeof tag !== "object") return;
    const t = tag as {type?: string; value?: unknown};
    if (t.type === "string" && typeof t.value === "string") { if (/click_?[eE]vent/.test(t.value)) found = true; return; }
    if (t.value instanceof Map) for (const [key, value] of t.value) { if (key === "click_event" || key === "clickEvent") found = true; visit(value); }
    else if (Array.isArray(t.value)) t.value.forEach(visit);
  };
  visit(be);
  return found;
}

/**
 * Compile the click commands of signs in one chunk. Signs saved before DataVersion 5002 get allow_op_features from
 * Java 26.3's DataFix, so their commands ran in the source version; newer signs need the saved flag.
 */
export function signClicksInChunk(chunk: NbtCompound, dimension: string, ctx: RewriteContext | undefined, worldDataVersion: number | undefined, defaults?: BlockDefaults): {table: SignClickTable; report: SignClickReport[]} {
  const table: SignClickTable = [], report: SignClickReport[] = [];
  const chunkVersion = num(child(chunk, "DataVersion"));
  const dataVersion = Number.isFinite(chunkVersion) ? chunkVersion : worldDataVersion;
  for (const be of blockEntities(chunk)) {
    const id = child(be, "id");
    if (id?.type !== "string" || !SIGN_ENTITIES.has(id.value) || !mayHaveClick(be)) continue;
    const pos: [number, number, number] = [num(child(be, "x")), num(child(be, "y")), num(child(be, "z"))];
    if (!ctx) { report.push({dimension, pos, status: "skipped", issues: ["ワールドの版の文法がないため看板のクリック命令を変換できない"]}); continue; }
    const flag = child(be, "allow_op_features");
    const allow = dataVersion === undefined || dataVersion < signOpFeaturesDataVersion || (flag?.type === "byte" && flag.value !== 0);
    const compiled = compileSignClicks(be.value, textFormatFor(dataVersion), ctx, allow);
    const issues = [...compiled.issues];
    const state = blockAt(chunk, ...pos, defaults);
    const facing = state && signFacing(state.name, state.properties);
    const mapped = state && ctx.mappings.block(state.name, state.properties);
    if (compiled.clicks && facing && mapped?.status === "mapped") {
      table.push([signClickKey(dimension, pos), {id: mapped.target.id, ...compiled.clicks, ...facing}]);
      report.push({dimension, pos, status: "registered", issues});
    } else {
      if (compiled.clicks) issues.push("看板のブロックの向きまたは BE のブロックを特定できないためクリック命令を登録しない");
      if (issues.length) report.push({dimension, pos, status: "skipped", issues});
    }
  }
  return {table, report};
}
