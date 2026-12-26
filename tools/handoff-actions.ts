import { readFileSync } from "node:fs";
import type { PlayerAction } from "../packages/bridge/src/probe-contract.ts";

const kinds = {
  move: ["to", "dimension", "land"], press: ["at"], stand: ["at", "hold"], right_click: ["at"], left_click: ["at"],
  break: ["at"], hold: ["item"], jump: [], expect: ["storage", "key", "value", "at", "block"], wait: [],
} as const;
const maxSteps = 1000;
const dimensions = ["overworld", "nether", "the_end"];
/** Ticks the runtime is watched after an action that does not say: a second, in which a button's function has run. */
const defaultTicks = 20;

/** The operations of one work (docs/output-validation.md「操作の手順」, #1520). Errors name the step, not the file, whose path may tell the work. */
export function parseActions(text: string): PlayerAction[] {
  let root: unknown;
  try { root = JSON.parse(text); } catch { throw new Error("操作の手順が JSON ではありません"); }
  const steps = (root as { actions?: unknown } | null)?.actions;
  if (!Array.isArray(steps) || !steps.length || steps.length > maxSteps) throw new Error(`操作の手順は { "actions": [1〜${maxSteps} 件] } の形で書いてください`);
  return steps.map((step: unknown, i): PlayerAction => {
    const fail = (reason: string): never => { throw new Error(`操作の手順 ${i + 1} 件目: ${reason}`); };
    if (!step || typeof step !== "object" || Array.isArray(step)) return fail("オブジェクトではありません");
    const fields = step as Record<string, unknown>, kind = fields.do;
    if (typeof kind !== "string" || !Object.hasOwn(kinds, kind)) return fail(`do は ${Object.keys(kinds).join("・")} のどれか`);
    const allowed: readonly string[] = ["do", "label", "ticks", ...kinds[kind as keyof typeof kinds]];
    const unknown = Object.keys(fields).find((key) => !allowed.includes(key));
    if (unknown) return fail(`${kind} に使えない項目があります: ${unknown}`);
    const whole = (key: string, value: unknown) =>
      Number.isInteger(value) && Number(value) >= 1 && Number(value) <= 12_000 ? Number(value) : fail(`${key} は 1〜12000 の整数`);
    const position = (key: string, block: boolean) => {
      const value = fields[key];
      if (!Array.isArray(value) || value.length !== 3 || !value.every((v) => block ? Number.isInteger(v) : Number.isFinite(v))) {
        return fail(`${key} は [x, y, z]${block ? "（ブロックの座標、整数）" : ""}`);
      }
      return value as [number, number, number];
    };
    const text = (key: string) => typeof fields[key] === "string" && fields[key] ? fields[key] as string : fail(`${key} は空でない文字列`);
    const { label, dimension, land } = fields;
    if (label !== undefined && (typeof label !== "string" || /[\r\n]/.test(label))) return fail("label は 1 行の文字列");
    if (dimension !== undefined && !dimensions.includes(dimension as string)) return fail(`dimension は ${dimensions.join("・")} のどれか`);
    if (land !== undefined && typeof land !== "boolean") return fail("land は true か false");
    if (kind === "wait" && fields.ticks === undefined) return fail("wait には ticks が必要です");
    const common = { ...(label !== undefined && { label }), ticks: fields.ticks === undefined ? defaultTicks : whole("ticks", fields.ticks) };
    switch (kind as keyof typeof kinds) {
      case "move": return { ...common, do: "move", to: position("to", false), ...(dimension !== undefined && { dimension: dimension as "overworld" }), ...(land && { land }) };
      case "press": case "break": return { ...common, do: kind as "press" | "break", at: position("at", true) };
      case "hold": return { ...common, do: "hold", item: text("item") };
      case "expect": {
        const block = fields.block !== undefined;
        if (["storage", "key", "value"].some((key) => (fields[key] !== undefined) === block) || (fields.at !== undefined) !== block) {
          return fail("expect は storage・key・value か、at・block の組");
        }
        if (block) return { ...common, do: "expect", at: position("at", true), block: text("block") };
        const { value } = fields;
        if (typeof value !== "number" && typeof value !== "string") return fail("value は数値か文字列");
        return { ...common, do: "expect", storage: text("storage"), key: text("key"), value };
      }
      case "stand": return { ...common, do: "stand", at: position("at", true), hold: whole("hold", fields.hold) };
      case "wait": case "jump": return { ...common, do: kind as "wait" | "jump" };
      default: return { ...common, do: kind as "right_click" | "left_click", at: position("at", false) };
    }
  });
}

export const readActions = (path: string): PlayerAction[] => parseActions(readFileSync(path, "utf8"));

/** One line for a person: what the step did, or its label. */
export function describeAction(action: PlayerAction): string {
  const names = {
    move: "移動", press: "ボタン・レバー", stand: "感圧板", right_click: "右クリック", left_click: "左クリック",
    break: "壊す", hold: "持つ", jump: "跳ぶ", expect: "判定", wait: "待つ",
  };
  const details = (): string => {
    switch (action.do) {
      case "wait": return `${action.ticks} tick`;
      case "jump": return "";
      case "hold": return action.item;
      case "move": return action.to.join(" ") + (action.land ? "（着地を確かめる）" : "");
      case "stand": return `${action.at.join(" ")}（${action.hold} tick）`;
      case "expect": return "block" in action ? `${action.at.join(" ")} = ${action.block}` : `${action.storage} ${action.key} = ${action.value}`;
      default: return action.at.join(" ");
    }
  };
  return `${names[action.do]} ${details()}`.trimEnd() + (action.label ? `：${action.label}` : "");
}
