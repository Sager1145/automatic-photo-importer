# docs 索引：先读哪份

语料共 104 文件。按状态分三组，读错组会误导（过期层把已删代码写成现行）。全量逐文件审计（含每一行的结论与行号证据）见 [full-code-audit-2026-12-10.md](full-code-audit-2026-12-10.md)。

## 活权威（现行，冲突时以此为准）

| 文件 | 一句话 |
|---|---|
| `user-requirements.md` | 产品需求源头（391 行） |
| `cross-platform.md` | 三 OS 政策与验收清单；新 OS 行为与 Known gaps 表在此 |
| `architecture-and-features.md` | 架构与功能总览；**§12（2026-10-29）覆盖前文**，与前文冲突以 §12 为准 |
| `full-code-audit-2026-12-10.md` | 逐文件全量审计：接口注册表、重复实现、层间传输链、目标架构与修复优先级 |
| `records-v5.md` | 每盘 `Photo Importer Data` 记录 v5 布局 |
| `shared-records.md` | 跨电脑密封记录共享 |
| `organization-recovery.md` | 组织/恢复 journal 语义 |
| `drive-formats.md` | 各文件系统能力矩阵（exFAT/FAT/APFS/NTFS…） |
| `remove-duplicates.md` | 重复检测与删除设计 |
| `other-files.md` · `live-photo-pairing.md` · `dji-lrf.md` | Other files 落位规则、Live Photo 配对、DJI LRF 伴随说明 |
| `camera-metadata-research.md` · `eta-estimates.md` · `scan-performance.md` | EXIF 字段调研、ETA 显示理由、扫描性能（§9 注：scan-performance 混有已删 Swift 段落，仅取 TS 规划段） |
| `library-browser.md` · `user-guide.html` | 资料库浏览器用户指南；后者随 DMG 发行（`package.json` dmg contents） |
| `stress-testing.md` · `codex-testing.md` | 硬件/压力测试与 Electron 夹具 QA 指南 |
| `icon.md` | 图标管线（Icon Composer 层 + `Scripts/build_icon.sh`) |

## 快照证据（按日期留存，不当现行规范）

`a006-conflict-audit-2026-10-24.md` · `failure-modes-20261020.md` · `hardware-a006-20261020.md` · `media-organization-20261020.md`（注：同名文件上方活权威组以现行规则节为准） · `requirements-check-20261020.md` · `release-0.2.1-camera-import-test.md` · `motion-audit.md` · `user-requirements-verification.md` · `ui-information-preservation-2026-10-23.md` · `exfat-move-inode-probe-20261023.json` · `ui-audit-evidence-2026-10-23/`（27 证据文件）· `ui-audit-evidence-2026-10-29/`（18 PNG）。

## 已过期（仅历史价值，读前先看取代者）

| 文件 | 取代者 / 死因 |
|---|---|
| `legacy-implementation.md` · `multiplatform-migration.md` | 本身是“已移除”声明：SwiftUI/ImporterCore 于 2026-10-20 移除，两文为权威追溯 |
| `verification.md` | 头部 Swift 段已被其 `:74` “Shared Electron app verification” 节取代 |
| `implementation-plan.md` | 原 SwiftUI macOS 计划，已废 |
| `handoffs/{coordination,interface,scanning,transfers}.md` | 2026-10-20 Swift 时代三聊分工记录；scanning 述死 `ImporterCore` |
| `architecture-review-4/*`（9） | 基线 `daaabd8` 未合并分支审计，被 `architecture-and-features.md` §12 取代 |
| `ui-audit-2026-10-23.md` · `ui-overhaul.md` · `ui-safety-implementation.md` · `ui-settings-implementation.md` · `ui-workspaces-implementation.md` | 被 `ui-audit-2026-10-29.md`（现行）取代；三件 implementation 为 10-23 分支记录 |
| `superpowers/plans/*` · `superpowers/specs/*` · `research/2026-10-28-column-browser-exif-index.md` · `research.md` | 预授权计划/调研存档，自述不得直接执行或仅作研究 |
| `ui-audit-2026-10-29.md` | **现行** UI 审计（归入活权威组按审计类阅读） |
