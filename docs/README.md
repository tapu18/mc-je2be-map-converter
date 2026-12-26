# 文書の索引

- [設計の正本](design.md)、[初期の検討履歴](design-notes.md)、[ランタイム構造](runtime-architecture.md)
- 何が動くか: [対応状況の概要](feature-status.md)
- 細かい非対応と既知の誤差: [コマンド・データパック・NBT などの要素ごと](compatibility/README.md)
- 変換を使う: [変換だけに必要な準備](setup.md)
- 変換で残った未対応を AI エージェントで書き直す（Tier3）: [skill](../.claude/skills/tier3-rewrite/SKILL.md)、[設計 5.12](design.md#512-tier3-の書き直し)
- [実測結果の分類](findings.md)、[シナリオ](scenarios.md)、[PoC](poc.md)
- [役割（所有者・PM・worker）](roles.md)、[開発の進め方](workflow.md)、[agent-runner](agent-runner.md)
- コマンド: [検証と警告](command-validation.md)、[版別文法](command-versions.md)、[機械で作った命令による照合（#1494）](command-fuzz.md)
- 配布マップ: [静的出力可否](static-coverage.md)、[BDS 起動確認](smoke-corpus.md)、[許諾作品の使用状況（#1339）](findings/14-コーパス追加調査-15-保存データの静的計数/1339-permitted-works-usage.md)、[追加調査](corpus-survey.md)、[パターン](corpus-patterns.md)、[成否を後段が使う委譲（#168）](research/success-consumers.md)、[マクロ行の型紙化（#349）](research/macro-template-coverage.md)、[NBT 付きの summon のキー（#357）](research/summon-nbt.md)、[data entity の対象と NBT パス（#379）](research/data-entity-nbt.md)、[コマンドで置くブロックエンティティと data block（#483）](research/block-entity-nbt.md)、[許諾作品 1 本目の「要対応」の原因（#1342）](research/permitted-work-1-actions.md)
- 協力者のワールド: [許諾台帳](world-permissions.md)
- 互換性: [ID対応表の出典](id-mapping-sources.md)、[互換性台帳](compatibility-ledger.md)、[台帳の要約](compatibility-summary.md)、[tellraw・title のテキスト成分（#347）](text-components.md)
- [評価](evaluation.md)、[出力検証](output-validation.md)、[未承認の提案](proposals/)
