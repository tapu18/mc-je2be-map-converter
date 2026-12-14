// 変換の出力先 BE の固定版。版を上げるときは docs/workflow.md の「サーバー・API の版上げ」に従う。
// ほかの固定版（runtime-host の依存、tools/servers.json、検証パック）との整合は tools/version-series.test.ts が検査する（#844）。

/** 初期化パックが使う @minecraft/server の安定版。runtime-host の依存と揃える。 */
export const SCRIPT_API_VERSION = "2.11.0";
/** 初期化パックが使う @minecraft/server-ui の安定版。runtime-host の依存と揃える。 */
export const SCRIPT_UI_VERSION = "2.0.0";
/** 生成するパックの min_engine_version。固定した BDS の系列（機能版）と揃える。 */
export const MIN_ENGINE_VERSION = [1, 26, 70] as const;
/** Chunker の出力形式の既定値。固定した Chunker 1.21.0 は 1.26.60 形式までしか書けず、BDS 1.26.70 が読み込み時に更新する（#850）。 */
export const DEFAULT_CHUNKER_FORMAT = "BEDROCK_R26_60";
