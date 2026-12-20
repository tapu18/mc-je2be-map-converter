import type { ParsedNode } from "../../command/parser.ts";
import { acceptedGameRule, gameRuleValue } from "./command.ts";
import { bedrockGameRule, gameRuleByJavaName, unsupportedGameRuleEffect } from "./rules.ts";

interface GameRuleEditor {
  replace(start: number, end: number, text: string): void;
  unsupported(message: string): void;
}

export function rewriteGameRule(nodes: ParsedNode[], ed: GameRuleEditor): void {
  const [name, value] = nodes;
  if (!name) return ed.unsupported("変換するゲームルール名を Java 側で指定する");

  const rule = gameRuleByJavaName(name.name)?.rule;
  const command = `gamerule ${name.name}`;
  if (!rule) return ed.unsupported(`${command}: BE の対応を確認できていないゲームルール。Java 側でこのルールに依存する処理を見直す`);
  const mapped = bedrockGameRule(rule, gameRuleValue(value));
  if (!mapped) {
    if (rule.kept) return ed.unsupported(`${command}: 値の保持にはランタイムが必要`);
    const { effect, reason } = unsupportedGameRuleEffect(rule, gameRuleValue(value))!;
    // 値を返す照会と、進行に影響する設定は実行できない。ほかの設定はランタイムが受け取る（command.ts）。
    if (!value || effect === "action") return ed.unsupported(`${command}: ${reason}。Java 側でこのルールに依存する処理を見直す`);
    return ed.unsupported(effect === "same" ? `${command}: ${reason}。BE は設定しなくても同じ動作になる` : `${command}: ${acceptedGameRule(reason)}`);
  }

  const { target } = mapped;
  if (target.type === "integer" && value?.value?.kind === "number") {
    const { min, max } = target;
    if (value.value.value < min || value.value.value > max) {
      return ed.unsupported(`${command}: BE で設定できる値は ${min}〜${max}。Java 側で指定値をこの範囲に収める`);
    }
  }

  if (target.type === "waypoints") {
    if (value?.value?.kind !== "bool") {
      return ed.unsupported(`${command}: BE では対応するルールの値を名前指定で照会できない。Java 側でこの照会に依存する処理を見直す`);
    }
    ed.replace(value.start, value.end, value.value.value ? "everyone" : "off");
  }

  if (value && rule.partial) ed.replace(value.start, value.end, String(mapped.value));
  ed.replace(name.start, name.end, target.name);
}
