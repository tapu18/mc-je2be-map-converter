import { CommandPermissionLevel, system, world, type Player } from "@minecraft/server";
import { clickCaption, clickText, deserializeCommandIR, isNoResult, entityTarget, selectRuntimeEntities, dimensionId, type ClickChoice, type CommandIR, type ExecutionContext } from "@je2be/core/host";
import type { RuntimeSession } from "./host.ts";
import { budgetFailure, launchDeadline } from "./tick-budget.ts";

export type FormPresenter = (player: Player, choices: readonly ClickChoice[]) => Promise<{canceled: boolean; selection?: number; cancelationReason?: string}>;

/** The choices one player received in one tick, by tellraw line. */
interface Menu { tick: number; lines: {caption: string; choices: readonly ClickChoice[]}[] }

/** A single line keeps its labels. The buttons of several lines name their line, by its number when it has no text. */
function menuChoices({lines}: Menu): readonly ClickChoice[] {
  if (lines.length === 1) return lines[0]!.choices;
  return lines.flatMap(({caption, choices}, i) => choices.map(choice => ({...choice, label: `${caption || i + 1}: ${choice.label}`})));
}

/** Each response is bound to one recipient and one immutable set of converted choices. */
export class ClickForms {
  private readonly pending = new Map<string, Menu>();
  private readonly runtime: RuntimeSession;
  private readonly show: FormPresenter;
  constructor(runtime: RuntimeSession, show: FormPresenter = async () => ({canceled: true})) { this.runtime = runtime; this.show = show; }

  display(ir: CommandIR, context: ExecutionContext) {
    const plan = clickText(ir), state = this.runtime.state;
    const target = entityTarget(ir.command?.nodes[0]?.value);
    if (!plan?.chat || !target || !state.host) return {success: false as const, error: "invalid click text target"};
    const recipients = selectRuntimeEntities(state, context, target);
    if (!Array.isArray(recipients)) return recipients;
    const players = recipients.map(e => world.getEntity(e.id)).filter((e): e is Player => e?.typeId === "minecraft:player" && e.isValid);
    if (!players.length) return {success: false as const, error: "no text recipients"};
    // The runtime has already evaluated execute modifiers. RewriteNativeCommand provides just the terminal.
    // Send separately to the captured recipients so @s in the original target is never reinterpreted later.
    for (const player of players) {
      const chat = plan.chat.replace(/^tellraw @s/, `tellraw ${JSON.stringify(player.name)}`);
      this.runtime.executeNativeNow(chat, {...(context.executor && {executor: context.executor}), position: context.position, rotation: context.rotation, dimension: context.dimension, anchor: context.anchor});
      // The lines a tick shows are one menu (#1392); a later tick replaces it.
      const shown = this.pending.get(player.id), tick = system.currentTick, line = {caption: clickCaption(ir), choices: plan.choices};
      if (shown?.tick === tick) { if (plan.choices.length) shown.lines.push(line); continue; }
      this.pending.delete(player.id);
      if (!plan.choices.length) continue;
      const menu: Menu = {tick, lines: [line]};
      this.pending.set(player.id, menu);
      void this.open(player, menu);
    }
    return {success: true as const, result: players.length};
  }

  private async open(player: Player, menu: Menu): Promise<void> {
    const valid = () => player.isValid && this.runtime.isConsistent && this.pending.get(player.id) === menu;
    try {
      // The rest of this tick may add lines.
      await system.waitTicks(1);
      const choices = menuChoices(menu);
      for (let attempt = 0; attempt < 200 && valid(); attempt++) {
        const response = await this.show(player, choices);
        if (!valid()) return;
        if (response.canceled && response.cancelationReason === "UserBusy") { await system.waitTicks(1); continue; }
        this.pending.delete(player.id);
        const index = response.selection;
        if (response.canceled || !Number.isInteger(index) || index! < 0 || index! >= choices.length) return;
        const choice = choices[index!]!;
        const decoded = deserializeCommandIR(choice.command);
        if (!decoded.ok) return;
        const ir = decoded.document.ir;
        // Conservative level mapping: trigger is available without OP, all other compiled choices require an operator.
        if (choice.permission === "operator" && player.commandPermissionLevel < CommandPermissionLevel.GameDirectors) {
          player.sendMessage("この操作にはオペレーター権限が必要です。");
          return;
        }
        const rotation = player.getRotation(), {x, y, z} = player.location;
        const context: ExecutionContext = {executor: player.id, position: [x, y, z], rotation: [rotation.y, rotation.x], dimension: dimensionId(player.dimension.id), anchor: "feet"};
        const result = this.runtime.execute(ir, context, choice.native ? new Map([[ir.source, choice.native]]) : undefined, {timeExpired: launchDeadline(Date.now())});
        const failure = result.status === "executed" ? budgetFailure(result.core) : undefined;
        if (failure !== undefined) console.warn(`[je2be] click form: ${ir.source}: ${failure}`);
        if (result.status !== "executed" || !result.core || ("success" in result.core && !result.core.success && !isNoResult(result.core))) {
          player.sendMessage("選択した操作を実行できませんでした。");
        }
        return;
      }
    } catch (error) { console.warn(`[je2be] click form: ${String(error)}`); }
    finally { if (this.pending.get(player.id) === menu) this.pending.delete(player.id); }
  }
}
