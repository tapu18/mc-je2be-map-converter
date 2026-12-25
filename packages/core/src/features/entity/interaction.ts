/** Names shared by generated component groups and the Script API host. */
export function interactionSizeEvent(width: number, height: number): string {
  return `je2be:size_${Math.fround(width)}_${Math.fround(height)}`.replaceAll(".", "p").replaceAll("-", "m");
}

export const interactionLimitations = "response の音・振りと実クライアントの右クリック通知は未検証。寸法は変換時の定数のみ投影";

export const interactionNbtFields = ["width", "height", "response", "interaction", "attack", "data"] as const;
/** `Pos` needs no warning: Java ignores it too (#1358). */
export const interactionSummonFields: readonly string[] = ["Tags", "Rotation", "UUID", "Pos", "OnGround", ...interactionNbtFields];
