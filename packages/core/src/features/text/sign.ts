import { readJsonText, type TextFormat } from "../../command/arguments.ts";
import { isEarlierJavaRelease } from "../../command/normalize-command.ts";
import type { CommandIR } from "../../command/parser.ts";
import { StringReader } from "../../command/reader.ts";
import type { RewriteIRContext as RewriteContext } from "../../command/rewrite-ir.ts";
import type { NbtTag } from "../../nbt/nbt.ts";
import { profileText } from "./components.ts";
import { toRawText } from "./rawtext.ts";

export interface SignPlacement {
  id: string;
  states: Record<string, string | number | boolean>;
  mode: "replace" | "keep" | "destroy";
  front: string;
  back: string;
  waxed: boolean;
}

type SignCompilation = { placement: SignPlacement; warnings: string[] } | { reason: string };

function signLine(input: NbtTag | undefined, format: TextFormat, warnings: Set<string>): string {
  if (!input || (input.type === "string" && !input.value)) return "";
  let text = input;
  if (format === "json") {
    if (input.type !== "string") throw Error("JSON テキストを格納した文字列が必要");
    if (input.value.trim() === "null") return "";
    const reader = new StringReader(input.value);
    text = readJsonText(reader);
    reader.skipWhitespace();
    if (reader.canRead()) throw Error("JSON テキストの後に余分な文字がある");
  }
  const kinds = [...profileText(text).kinds].filter(kind => kind !== "text" && kind !== "empty");
  if (kinds.length) throw Error(`看板ではテキスト成分 ${kinds.join("、")} を変換できない`);
  const { rawtext, issues } = toRawText(text, { selector: () => ({ ok: false, message: "看板ではセレクタを変換できない" }) });
  for (const issue of issues) {
    if (issue.severity === "unsupported") throw Error(issue.message);
    warnings.add(issue.message);
  }
  const line = rawtext.rawtext.map(part => part.text).join("");
  return line.includes("§") ? line + "§r" : line;
}

/** Compile static text against the grammar and block mappings used for the source world or pack. */
export function compileSignPlacement(command: CommandIR["command"], ctx: RewriteContext): SignCompilation | undefined {
  if (command?.name !== "setblock") return;
  const [, node, modeNode] = command.nodes;
  const block = node?.value;
  if (block?.kind !== "block" || !block.nbt || !/^minecraft:[a-z_]+_sign$/.test(block.id)) return;
  try {
    const mode = modeNode?.name ?? "replace";
    if (mode !== "replace" && mode !== "keep" && mode !== "destroy") throw Error(`配置モード ${mode} は未対応`);
    const mapped = ctx.mappings.block(block.id, { ...ctx.blockDefaults(block.id), ...block.states });
    if (mapped.status !== "mapped") throw Error(`BE に対応するブロック状態がない（${mapped.status}）`);
    if (mapped.waterlogged) throw Error("水没状態の配置は未対応");
    if (block.nbt.type !== "compound") throw Error("看板 NBT は compound が必要");
    const fields = block.nbt.value;
    const legacy = ["Text1", "Text2", "Text3", "Text4"];
    const hasLegacy = legacy.some(key => fields.has(key));
    if (hasLegacy && (fields.has("front_text") || fields.has("back_text"))) throw Error("旧形式と両面形式が混在している");
    const version = ctx.sourceVersion ?? ctx.parser.options.version;
    if (hasLegacy && (ctx.parser.options.textFormat !== "json" || (version && !isEarlierJavaRelease(version, "1.20")))) {
      throw Error("Text1〜Text4 は Java 1.20 より前の看板形式");
    }
    const warnings = new Set<string>();
    for (const key of fields.keys()) {
      if (key !== "front_text" && key !== "back_text" && key !== "is_waxed" && !legacy.includes(key)) {
        warnings.add(`看板 NBT の ${key} を省略した`);
      }
    }
    const side = (key: string): string => {
      const value = fields.get(key);
      if (value && value.type !== "compound") throw Error(`${key} は compound が必要`);
      const data = value?.value;
      const messages = data?.get("messages");
      if (messages && (messages.type !== "list" || messages.value.length !== 4)) throw Error(`${key}.messages は4行が必要`);
      for (const [field, tag] of data ?? []) {
        if (field === "messages" || (field === "color" && tag.type === "string" && tag.value === "black")
          || (field === "has_glowing_text" && tag.type === "byte" && tag.value === 0)) continue;
        warnings.add(`看板 NBT の ${key}.${field} を省略した`);
      }
      return Array.from({ length: 4 }, (_, i) => {
        const line = key === "front_text" && hasLegacy ? fields.get(legacy[i]!) : messages?.value[i];
        try {
          return signLine(line, hasLegacy ? "json" : ctx.parser.options.textFormat, warnings);
        } catch (error) {
          throw Error(`${key} の ${i + 1} 行目: ${String(error instanceof Error ? error.message : error)}`);
        }
      }).join("\n");
    };
    const front = side("front_text"), back = side("back_text");
    if (front.length > 512 || back.length > 512) throw Error("各面のテキストは512文字まで");
    const wax = fields.get("is_waxed");
    if (wax && (wax.type !== "byte" || (wax.value !== 0 && wax.value !== 1))) throw Error("is_waxed は真偽値が必要");
    return { placement: { ...mapped.target, mode, front, back, waxed: wax?.value === 1 }, warnings: [...warnings] };
  } catch (error) {
    return { reason: `看板の配置を変換できない: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export function prepareSignPlacement(ir: CommandIR, ctx: RewriteContext): SignCompilation | undefined {
  const result = ir.command?.run ? prepareSignPlacement(ir.command.run, ctx) : compileSignPlacement(ir.command, ctx);
  const block = ir.command?.nodes[1]?.value;
  if (result && "placement" in result) {
    if (ir.command?.name === "setblock" && block?.kind === "block") block.sign = result.placement;
    for (const step of ir.context) {
      if ((step.kind !== "if" && step.kind !== "unless") || step.nodes[0]?.name !== "block") continue;
      const predicate = step.nodes[2]?.value;
      if (predicate?.kind !== "block" || predicate.nbt || predicate.tag) continue;
      const mapped = ctx.mappings.blockPredicate(predicate.id, predicate.states);
      if (mapped.status === "mapped") predicate.bedrockPredicate = mapped.target;
    }
  }
  return result;
}
