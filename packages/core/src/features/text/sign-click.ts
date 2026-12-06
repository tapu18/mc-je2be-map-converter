// Conversion only: compiles Java sign click commands into fixed runtime commands (#589).
import { readJsonText, type TextFormat } from "../../command/arguments.ts";
import { StringReader } from "../../command/reader.ts";
import type { RewriteContext } from "../../command/rewrite.ts";
import type { CommandIR } from "../../command/parser.ts";
import type { NbtTag } from "../../nbt/nbt.ts";
import { compileClickCommand } from "./prepare-click.ts";
import type { SignClickLine, SignClicks } from "./sign-click-table.ts";

/**
 * Java 26.3 (DataVersion 5023) runs sign click commands only when the block entity has allow_op_features; 26.2
 * (4903) has no such gate (measured, #589). A sign saved before the gate ran its commands in the release that saved
 * it. 5002 is the gate's DataFix version in the 26.3 server code (read, not measured).
 */
export const signOpFeaturesDataVersion = 5002;

/** Roots that need more than Java's gamemaster level (commands.json of the fixed 26.3 server). */
const aboveGamemaster = new Set([
  "ban", "ban-ip", "banlist", "debug", "deop", "kick", "op", "pardon", "pardon-ip", "setidletimeout", "tick", "transfer", "whitelist",
  "jfr", "perf", "publish", "save-all", "save-off", "save-on", "stop", "unpublish",
]);

const string = (t: NbtTag | undefined) => t?.type === "string" ? t.value : undefined;

/** Java SignBlock.getYRotationDegrees and getSignHitboxCenterPosition (x, z) for the block state. */
export function signFacing(javaId: string, states: Readonly<Record<string, string | number | boolean>>): {yaw: number; center: [number, number]} | undefined {
  const id = javaId.replace(/^minecraft:/, "");
  if (!/_sign$/.test(id)) return;
  const facingYaw: Record<string, number> = {south: 0, west: 90, north: 180, east: 270};
  if (id.endsWith("_wall_sign") && !id.endsWith("_wall_hanging_sign")) {
    const facing = String(states.facing);
    const yaw = facingYaw[facing];
    if (yaw === undefined) return;
    // WallSignBlock shapes: a 2-pixel plate against the block behind the front face.
    const center: Record<string, [number, number]> = {north: [0.5, 0.9375], south: [0.5, 0.0625], west: [0.9375, 0.5], east: [0.0625, 0.5]};
    return {yaw, center: center[facing]!};
  }
  if (id.endsWith("_wall_hanging_sign")) {
    const yaw = facingYaw[String(states.facing)];
    return yaw === undefined ? undefined : {yaw, center: [0.5, 0.5]};
  }
  const rotation = Number(states.rotation);
  if (!Number.isInteger(rotation) || rotation < 0 || rotation > 15) return;
  return {yaw: rotation * 22.5, center: [0.5, 0.5]};
}

function lineTag(input: NbtTag | undefined, format: TextFormat): NbtTag | undefined {
  if (!input || format !== "json") return input;
  if (input.type !== "string") return undefined;
  const reader = new StringReader(input.value);
  return readJsonText(reader);
}

/** Java uses only the root style of each line: a list starts with its first element; children keep their own style. */
function rootClick(tag: NbtTag | undefined): NbtTag | undefined {
  if (!tag) return;
  if (tag.type === "list") return rootClick(tag.value[0]);
  if (tag.type !== "compound") return;
  if (tag.value.size === 1 && tag.value.has("")) return rootClick(tag.value.get(""));
  return tag.value.get("click_event") ?? tag.value.get("clickEvent");
}

export type SignClickCompilation = {clicks?: Omit<SignClicks, "id" | "yaw" | "center">; issues: string[]};

/**
 * Collect click commands from sign NBT. Java runs the facing side's four lines in order as the player at the sign
 * center with rotation 0 0 and gamemaster permission, continuing after a failed line (#589).
 */
export function compileSignClicks(fields: ReadonlyMap<string, NbtTag>, format: TextFormat, ctx: RewriteContext, allowOpFeatures: boolean): SignClickCompilation {
  const issues: string[] = [];
  const legacy = ["Text1", "Text2", "Text3", "Text4"];
  const hasLegacy = legacy.some(key => fields.has(key));
  let any = false;
  const side = (key: "front_text" | "back_text"): SignClickLine[] => {
    const data = fields.get(key);
    const messages = data?.type === "compound" ? data.value.get("messages") : undefined;
    const lines: SignClickLine[] = [];
    for (let i = 0; i < 4; i++) {
      const raw = key === "front_text" && hasLegacy ? fields.get(legacy[i]!) : messages?.type === "list" ? messages.value[i] : undefined;
      let event: NbtTag | undefined;
      try { event = rootClick(lineTag(raw, hasLegacy ? "json" : format)); } catch { continue; }
      if (event?.type !== "compound") continue;
      const where = `${key} の ${i + 1} 行目`;
      const action = string(event.value.get("action"));
      const source = string(event.value.get("command")) ?? string(event.value.get("value"));
      if (action !== "run_command") {
        issues.push(`看板の ${where}: クリック ${action ?? "不明"} は再現できない`);
        continue;
      }
      any = true;
      if (!allowOpFeatures || !source) continue;
      const compiled = compileClickCommand(source, ctx, 0, name => !aboveGamemaster.has(name));
      if ("issues" in compiled) { issues.push(...compiled.issues.map(issue => `看板の ${where}: ${issue}`)); continue; }
      issues.push(...compiled.nested.map(issue => `看板の ${where}: ${issue}`));
      if (terminalAboveGamemaster(compiled.ir)) { issues.push(`看板の ${where}: 権限レベル2を超える命令は Java でも失敗する: ${source}`); continue; }
      lines.push({command: compiled.command, ...(compiled.native !== undefined ? {native: compiled.native} : {})});
    }
    return lines;
  };
  const front = side("front_text"), back = side("back_text");
  if (any && !allowOpFeatures) issues.push("allow_op_features のない看板のクリック命令は Java でも実行されないため登録しない");
  return front.length || back.length ? {clicks: {front, back}, issues} : {issues};
}

/** execute ... run <admin command> fails at parse time in Java; the line is skipped like Java's failed line. */
function terminalAboveGamemaster(ir: CommandIR): boolean {
  for (let current: CommandIR | undefined = ir; current?.command; current = current.command.run) {
    if (aboveGamemaster.has(current.command.name)) return true;
  }
  return false;
}
