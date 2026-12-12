import { copyFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** 第三者の許諾表示の一覧。Geyser と、ブロック対応の補正に使う Chunker の表示を含む。 */
export const THIRD_PARTY_NOTICES = fileURLToPath(new URL("../../../THIRD_PARTY_NOTICES.md", import.meta.url));

/** 対応表を使った変換で、ワールド直下と生成パックに置く許諾表示（出力名と複写元）。 */
export function mappingNoticeFiles(mappingsJson: string): { name: string; source: string }[] {
  const dir = dirname(mappingsJson);
  return [
    { name: "LICENSE.geyser.txt", source: join(dir, "LICENSE.geyser.txt") },
    { name: "NOTICE.geyser.txt", source: join(dir, "NOTICE.txt") },
    { name: "THIRD_PARTY_NOTICES.md", source: THIRD_PARTY_NOTICES },
  ];
}

/** 許諾表示のない対応表は使わない。時間のかかる地形変換の前に呼ぶ。 */
export function assertMappingNotices(mappingsJson: string): void {
  for (const { source } of mappingNoticeFiles(mappingsJson)) {
    if (!existsSync(source)) throw new Error(`対応表の許諾表示がありません: ${source}。npm run setup:mappings を実行してください`);
  }
}

/** 許諾表示の出力はここだけで行う。 */
export function writeMappingNotices(mappingsJson: string, directories: readonly string[]): void {
  for (const { name, source } of mappingNoticeFiles(mappingsJson)) {
    for (const directory of directories) copyFileSync(source, join(directory, name));
  }
}
