import type { ParsedNode } from "../../command/parser.ts";
import { acceptedGameRule, gameRuleValue } from "./command.ts";
import { gameRuleByJavaName, unsupportedGameRuleEffect } from "./rules.ts";

interface GameRuleEditor {
  replace(start: number, end: number, text: string): void;
  unsupported(message: string): void;
}

export function rewriteGameRule(nodes: ParsedNode[], ed: GameRuleEditor): void {
  const [name, value] = nodes;
  if (!name) return ed.unsupported("変換するゲームルール名を Java 側で指定する");

  const rule = gameRuleByJavaName(name.name)?.rule;
  const target = rule?.bedrock;
  const command = `gamerule ${name.name}`;
  if (!rule) return ed.unsupported(`${command}: BE の対応を確認できていないゲームルール。Java 側でこのルールに依存する処理を見直す`);
  if (!target) {
    const { effect, reason } = unsupportedGameRuleEffect(rule, gameRuleValue(value))!;
    // 値を返す照会と、進行に影響する設定は実行できない。ほかの設定はランタイムが受け取る（command.ts）。
    if (!value || effect === "action") return ed.unsupported(`${command}: ${reason}。Java 側でこのルールに依存する処理を見直す`);
    return ed.unsupported(effect === "same" ? `${command}: ${reason}。BE は設定しなくても同じ動作になる` : `${command}: ${acceptedGameRule(reason)}`);
  }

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

  ed.replace(name.start, name.end, target.name);
}
