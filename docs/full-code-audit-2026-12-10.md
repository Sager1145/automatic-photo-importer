# Automatic Photo Importer 全量代码审计（2026-12-10）

> 快照：`main @ 2443b55 (2026-11-20)` + 工作区未提交修改 8 文件（`core/index.ts +103`、`main.ts`、`preferences.ts`、`settings-lock.ts`、`shared.ts`、`renderer/RootApp.tsx`、`renderer/i18n.tsx`、`docs/user-guide.html`，共 +107/−14）。方法：Genius 外循环 — 4 个分区 subagent 逐文件阅读（86+30+57+边缘全量）+ 主线独立导入图/重名导出/未用导出交叉验证；范围含 git 跟踪 639 文件与未跟踪真实源码 28 文件，排除 `node_modules/ build/ dist/ .git/`（仅记为生成物）。每条关键结论带 `文件:行`；分区报告中的行号基于上述快照。

## 0. 执行结论（第一性原理）

这个应用的本质只有一条链：**发现输入（卡/文件夹/相机）→ 清单 → 读元数据 → 路由决策 → 计划 → 复制+校验+发布 → 密封记录**；UI 只是发起与观察。凡不在这条链上的抽象都是税。

现状的问题不是功能缺失，而是同一概念被实现多次、同一数据被重塑多次：

1. **巨石与总线**：`shared.ts`（188 行、83 导出、79 个生产文件反向依赖）是全局类型总线；`main.ts`（1792 行、0 导出、64 处 `emit()`）内含调度器、空间预留、步骤编排等纯业务逻辑；`core/index.ts`（1823 行）同时是计划器+执行器+桶文件；`RootApp.tsx`（2152 行）一个文件装 6 个页面。
2. **一接口多实现**：`within` ×4、`driveName` ×2（签名不同）、`VirtualList` ×2、`FullExif` 渲染 ×3、`numericBuckets` ×2、`wholeDisk` ×2（异义同名）、组织锚点 ×2、进度分数在主进程与渲染层各算一套。另有一整套死 Swift 实现（2537 行）与活 TS 全面双轨。
3. **层摆放错误**：`desktop/platform/` 15 文件中 6 个零 OS 代码（纯共享逻辑错层）、3 个混合；`core/` 不是底座而是应用服务层（直接 fs I/O、向上依赖 `platform/` 与顶层模块）；`core ⇄ old-records/recovery` 循环依赖；缩略图解码的真身在 `main.ts:323` 而不是 platform。
4. **数据反复搬运**：同一文件事实在链上重塑 5 次（`ListedFile→InventoryFile→RouteDecision→PlanEntry→FileOutcome→VerifiedOriginal`）；目录刷新把同一记录向 SQLite **写三遍**（`coordinator.ts:229,236,256`）；SQLite 每条记录**存两份**（~25 抽出列 + 全量 JSON 载荷，`store.ts:134`）；一条只读目录查询穿 **3 层 Catalog 透传 + 4 次结构化克隆**；`Progress` 对象被重建/重聚合/原地改写 4 遍；EXIF 事实在三条路径上被读三次。
5. **没算完的一致性**：`exclusive-rename` 只有 macOS 实现（其余 OS 靠调用方兜底 catch）、Linux 相机桥缺失、目录状态失败值在两层被合成“看起来正常”的零值 — 这是 AGENTS.md 已写明的规则尚未落地的后果面。

**第一性结论**：不需要新架构，只需要把已有的层放对——纯决策下沉一个文件-store、OS 调用收回一个文件-适配器、同一事实只存一份、同一逻辑只写一次。能用 A（纯函数）+ B（IO 适配器）解决的，不要拆 A+B+C+D 透传链。

### 规模快照（工作区）

| 区域 | 文件 | 行数 | 说明 |
|---|---:|---:|---|
| 生产 TS/TSX（desktop 非测试） | 164 | ~27,100 | 顶层 54 + core 32 + platform 15 + catalog 9 + renderer 54 |
| 其中巨石三件套 | 3 | 5,768 | `RootApp.tsx 2152 + styles.css 1963 + core/index.ts 1823`；另 `main.ts 1792`、`core/recovery.ts 1832` |
| 单元/集成测试 | 277 | ~30,400 | 253 个 `*.test.ts` 由 `npm test` 运行；另 qa 30、stress 5 |
| Swift 活代码（跟踪） | 4 | 1,328 | 仅 macOS `NativeCameraBridge`，`Package.swift:3` 自述 |
| Swift 死代码（未跟踪） | 11+5 | ~3,300 | `ImporterCore/PhotoImporter` + 其测试，无 target、不可编译 |
| Scripts | 27 | ~3,400 | 构建/QA/硬件探针，其中 1 个死脚本 |
| docs | 104 | ~7,800 md 行 + 证据 JSON 约 9,000 行 | 59 篇 md 中约 1/3 是已过期快照（见 §7） |
| 根配置/资产 | ~25 | — | `package.json`、`Icon.icns`、双份字体与图标层 |

## 1. 实际架构（不是文档宣称的架构）

```
renderer (RootApp 巨石 + browser 子应用)
  └─ preload.ts:9-32  window.importer 17 方法（唯一 IPC 收口 ✓）
       └─ main.ts 1792行 = Electron 壳 + 调度器 + 预留 + 编排 + action() 260行大 switch
            ├─ core/index.ts plan()/executeMany() —— 计划与执行（真核心）
            │    ├─ core/* 服务层：直接做 fs I/O（inventory/recovery/residue/app-store…）
            │    ├─ ↑ 向上依赖 platform/file-timestamps, exclusive-rename（层倒置）
            │    └─ ↑ 向上依赖 ../logger ../messages ../folder-template（顶层模块）
            ├─ platform/* —— 混层：真适配器 4 + 混合 5 + 错层共享逻辑 6
            ├─ catalog: session → process(RPC) → worker → store(SQLite)
            │            （3 层透传叠在 1 个真实现上；coordinator 不在读路径上）
            ├─ scan-process → scan-worker（utilityProcess，独立清单进程）
            ├─ hasher：worker 线程池（core/hasher.ts，eval 源码）
            └─ NativeCameraBridge（Swift JSONL）/ windows-camera（PS+C# 字符串）
                 同一协议 list/files/read/release/close，mac/win 两适配器 ✓ 唯一做对的跨层接口
推送通道：main emit() ──→ state-channel（按引用去重 ✓）──→ importer:updated ──→ RootApp 全树重渲染（无选择器层）
```

做对的三件事应当保留：① preload 单点收口（17 方法与主进程 17 通道 1:1）；② camera-bridge 协议（一个接口、每 OS 一个适配器）；③ state-channel 按引用增量（大对象不重复过 IPC）。其余问题集中在“同一概念的实现位置与份数”。

## 2. 接口注册表：一接口一实现（目标态）

状态：✅ 唯一实现 · 🔁 纯转发（保留或内联）· ❌ 多实现/同名异义 · 🧩 错层 · ⏳ 缺失适配器

| # | 功能接口（概念） | 当前实现（文件:符号） | 状态与处置 |
|---|---|---|---|
| 1 | 路径包含判断 `within` | `core/paths.ts:73`（path.relative 版）+ `renderer/paths.ts:6`（字符串版）+ `source-eject.ts:7`（本地版）+ `catalog/store.ts:16`（变体） | ❌ 四份三语义。→ 一个纯字符串实现（Node/渲染共用，不依赖 `node:path`，约定 `/` 分隔），删余三份 |
| 2 | 数字/字节格式化 | `desktop/format.ts:5,11`；`renderer/i18n.tsx:1141` 再导出 | ✅ 单实现；再导出可删，调用方直引 `format.ts` |
| 3 | 盘名提取 `driveName` | `error-log.ts:30`（正则，2 参）vs `core/old-records.ts:140`（resolve，1 参） | ❌ 同名异签名。→ 合一：纯函数吃路径字符串，`fallback` 参数化 |
| 4 | 组织锚点 | `platform/destination-roots.ts:28 libraryAnchor` vs `RootApp.tsx:1516 organizationAnchor`（注释自认镜像；根回退值不同：`undefined` vs `'/'`） | ❌ 双实现且语义漂移。→ 渲染层调用共享纯函数 |
| 5 | 数字分桶 `numericBuckets` | `catalog/values.ts:80`（field+min/max）vs `browser/configuration.ts:54`（values[]） | ❌ 同名两逻辑。→ 后者若为 UI 适配应改名或复用前者 |
| 6 | 数值解析 `parseNumericInput` | `catalog/values.ts:28` 真实现；`configuration.ts:62` 包一层返回 `undefined` | 🔁 薄适配可留，但同名混淆 → 改名 |
| 7 | 虚拟列表 | `RootApp.tsx:2050`（通用 render 版）vs `browser/VirtualList.tsx:14`（row 专用版）+ `state.ts:68 virtualWindow` | ❌ 两套窗口化。→ 一个组件：行高+render 回调为核，勾选/拖拽走可选回调 |
| 8 | EXIF 全量展示 | `DuplicatesPage:89`、`browser/PreviewPanel:16`、`RootApp:2004 MetadataDialog` 三处渲染；分类逻辑 `exif-categories:84 categorize` 已共享 ✅ | ❌ 逻辑共享、渲染三份。→ 一个 `FullExif` 组件三种密度参数 |
| 9 | `Dispatch` 类型 | `ui.tsx:8` 正本 + `CleanupConfirmation:6`、`JobCleanup:9` 本地重定义 | ❌ → 直引 `ui.tsx` |
| 10 | 库存清单 inventory | `core/inventory.ts:85`；死 Swift `SourceInventory.swift:38` | ✅ 活代码唯一；删死 Swift（§10b P3） |
| 11 | 媒体分类/伴随文件 | `media-formats.ts:15 mediaKindForPath` + `core/inventory.ts` 伴随逻辑；`formatGroup/formatFolder` 职责重叠 `:39,46` | 🔁 合并两命名函数为一 |
| 12 | 路由决策（文件夹/命名规则） | `core/folder-rules.ts:153 evaluateRoutes` 唯一；被 coordinator 与 index 各调用一次 ✅ | ✅ 保持纯函数定位 |
| 13 | 命名冲突执行 | `core/name-conflicts.ts:34 applyConflictChoices`（执行）vs `desktop/name-conflicts.ts`（ConflictBook 状态） | ❌ 同名异层双文件并排导入（`main.ts:35-36`）。→ 状态并入执行文件或改名 `conflict-book.ts` |
| 14 | 计划 plan | `core/index.ts:303 plan`（内部 `planOnce` ~595 行） | ✅ 唯一；但与 execute 同居巨石（见 #15） |
| 15 | 执行 copy/verify/publish | `core/index.ts:1523 execute`→`:1549 executeMany`→`:1799 executeReorganization`；`execute` 仅 4 行转发 | 🔁 删单行转发，直呼 `executeMany`；三函数是同一概念，只应一个模块对外 |
| 16 | 多目标聚合 | `core/destinations.ts:12 executeDestinations` 包 `executeMany` 并**重聚合 Progress** `:33-50` | 🔁 包装+重复聚合。→ 聚合逻辑进 `executeMany` 结果，只留一处进度构建 |
| 17 | 暂存/恢复收据 | `core/import-recovery.ts`（`recordPartial/findPartial…`）✅ 唯一 | ✅ 与 #18 同域，建议同模块 |
| 18 | 组织日志（move/undo） | `core/recovery.ts:1148 beginOrganization…` 1832 行；与 `old-records.ts` **循环依赖**（互引符号） | 🧩 巨石+循环。→ 拆 journal 读写与 move 执行；破循环（旧记录判定下沉为纯函数） |
| 19 | 重复检测 | `core/duplicates.ts:121 scanDuplicates`（盘上扫描）+ `duplicate-rules.ts:74 buildGroups`（纯分组）+ `core/duplicate-removal.ts:42`（执行删除） | ❌ 同一概念三文件三层且命名近同。→ 纯分组与盘扫描合一模块，删除执行并入 |
| 20 | 残留清理 | `core/residue.ts:205 findResidue / :312 cleanResidue` ✅ 唯一 | ✅ |
| 21 | 原片删除 | `core/originals.ts:61 verifiedOriginals / :101 deleteOriginals` ✅ | ✅（但输入要经 3 次重塑，见 §5 链 1） |
| 22 | 密封记录存储 | `core/app-store.ts:44 sealV5 / :225 Store` ✅ 唯一存储引擎 | ✅；常量经 legacy-names→app-store→recovery→index 四级再导出，调用方直引定义文件 |
| 23 | 文件夹模板 | `desktop/folder-template.ts`（19 导出）✅ 唯一；`portableName` 与死 Swift `sanitized()` 双轨 | ✅ 活代码唯一 |
| 24 | 目的地分配/空间 | `core/allocation.ts:57 allocateDestinations` ✅；`destinationParts` 模式在 3 处内联复制（allocation/drive-formats/destinations） | 🔁 抽一处 |
| 25 | 相机名/品牌 | `camera-names.ts`→`camera-names-data.ts:1367`（数据表）✅；`camera-brands.ts` 另一维（USB id） | ✅ 数据与查找分离得当 |
| 26 | 挂载卷发现 | `platform/volumes.ts:201 mountedVolumes` ✅ 唯一扫描器（3 OS 分支一文件） | 🧩 文件内混策略（分类/身份/缓存）；解析可留一文件，策略移出 |
| 27 | 元数据读取 | `platform/metadata.ts`：ExifTool 进程（真适配）+ ~350 行纯 TAG 解释 + 路由 LRU 缓存 | 🧩 三职责一文件。→ 纯解释（`metadataFromTags:266`）移 `core/`，进程与缓存留 platform |
| 28 | 捕获时间解析 | `platform/metadata.ts captureDate:36` vs `desktop/capture-time.ts:7 parseCapture` 两份日历校验 | ❌ → 合一纯函数 |
| 29 | 相机桥协议 | `camera-bridge.ts` JSONL `list/files/read/release/close`；mac=Swift helper、win=PS 脚本 ✅；Linux ⏳ 缺失（已记 known gap） | ✅ 模型正确（见 §1）；win 桥 258 行内嵌 C# 字符串应外置为资产文件 |
| 30 | 弹出 eject | `platform/eject.ts:69 ejectVolume`（OS 命令）+ `source-eject.ts:102 ejectSource`（策略）分工 ✅，但 eject 内部自算物理盘 `wholeDisk:51` 绕开 volumes 已解析的 `physicalId` | 🔁 去重：物理盘只问 volumes |
| 31 | 文件时间戳设置 | `platform/file-timestamps.ts:15 applyFileTimestamps` ✅（mac 走 fd3、win 常驻 PS、linux utimes） | ✅ platform 最干净文件 |
| 32 | 独占重命名 | `platform/exclusive-rename.ts:12` 仅 macOS，非 mac 抛 `ENOTSUP` 靠调用方兜底 | ⏳ 缺 win/linux 实现 → 补两适配器而非在 core/recovery 到处 catch |
| 33 | 盘活动采样 | `platform/drive-activity.ts`：3 OS 计数器读取（适配）+ `computeRates/createDriveSampler/startActivityLoop`（共享机器）一文件 | 🧩 拆：采样器移 `core/`，计数器留 platform；手写 plist 解析与 volumes 的 `plutil` 路线二选一 |
| 34 | 缩略图 | 解码 mac=sips/QL 在 platform；**win/linux 解码真身在 `main.ts:323` 注入**；缓存/裁剪在 platform `:67-118` | 🧩 适配器两地。→ 解码实现回 platform，main 只装配 |
| 35 | DJI 机型表 | `platform/dji-models.ts:12-81` 纯静态表，零 OS 调用 | 🧩 错层最典型 → 移 `core/`（与 camera-brands 同域） |
| 36 | 通用缓存底座 | `platform/user-caches.ts:11 readCache` 零 OS 代码，被 `eta-priors`（非 platform）直引 | 🧩 → 移 `core/`，改名 records-cache |
| 37 | 三种记忆缓存 | `placement-memory` / `scan-memory` / `listing-memory` 皆缓存策略误置 platform；且 placement 与 catalog 的 `placementStatus` 功能重叠、与路由 LRU、scan-memory 共四套文件元数据缓存（D5） | ❌ 四缓存一概念。→ 元数据缓存只留一套（身份键→Metadata，`core/` 一文件）；placement 只读 catalog；listing 提示并入同文件 |
| 38 | 目录库（Catalog） | `store.ts:80 openCatalog` 唯一 SQLite 引擎 ✅；其外 `session`（3 代壳①）→`process client`（②）→`worker queue`（③）三层透传；状态回退在两层各合成一份 | ❌ 3 层透传。→ 只留 client+worker 两层，session 的 reopen 语义并入 client，状态失败直接抛错（见 §5） |
| 39 | 目录刷新调度 | `catalog/refresh-scheduler.ts`（12 行）+ `coordinator.ts`（262 行编排） | 🔁 scheduler 可并入 coordinator（单一调用方 `main`） |
| 40 | 文件解析授权 | `catalog/access.ts:7 resolveCatalogFile`（查库后二次 realpath 复验） | 🔁 安全必要，但与 coordinator 的 `bindingUnchanged` 双检重复；保留单点复验 |
| 41 | 扫描子进程 | `scan-process.ts:15 startScan` + `scan-worker.ts` 入口 + `scan-stop.ts:16 stopScanChild`（可测抽取 ✅） | 🔁 三件套单一调用方；stop 抽取是正面案例 |
| 42 | 状态推送 | `state-channel.ts:20/44` 按引用去重 ✅ 唯一 | ✅ 全仓传输优化的范本（但渲染端无选择器，见 §6） |
| 43 | IPC 表面 | `preload.ts` 17 方法 ↔ `main.ts:1726-1753` 17 通道 ↔ `shared.ts:186 DesktopAPI` 三处同形定义 | 🔁 通道名与方法名不一致 1 处（`duplicateGroups`→`importer:duplicates`）；三定义靠人工同步 — 可由通道表生成，但当前规模可接受，仅需改名统一 |
| 44 | 后端文案 | `messages.ts:6 backendMessages`（179 键 ×4 语言，编译期强制齐全 ✅）→ `renderer/i18n.tsx:1136 formatMessage` | ✅ 模型正确 |
| 45 | 前端文案 | `i18n.tsx` 内联 ~1100 行管道串 + 6 个 `*-translations.ts` 数据文件拼接 | 🔁 数据文件是“集成暂存”产物，注释已过期（`safety-translations:1` 等称未集成实际已导入）；→ 合并为一处目录或删过期注释 |
| 46 | ETA | 主进程 `eta.ts:226 stampEstimates` + `eta-model.ts` 拟合 + `eta-priors.ts` 先验；渲染层另行 `eta-format.ts` 分桶 + `progress.tsx:168/247`、`RootApp:1313` 自行重算 fraction（注释自认与主进程语义不同；grep 显示无人用主 stamped `job.fraction`） | ❌ 两套进度语义。→ fraction 只留主进程一处，渲染层只做显示分桶 |
| 47 | 错误呈现 | `ExecutionIssue(shared) → job-issues(JobIssueGroup,封顶200) → error-log(LoggedError) → error-groups(ErrorRow)` 四级转换 | ❌ 每级重塑。→ 一形贯通（cap 在产生处，下游只分组） |
| 48 | 偏好设置 | `preferences.ts:70 normalizePreferences` ✅ 唯一归一化；`settings-lock.ts` 锁定规则、`run-policy.ts` 单次策略顶层三文件共管同一对象 | 🔁 三文件同概念，单一调用方居多 → 并一 |
| 49 | 工作区页面 | `workspace-state.ts`（13 行） | 🔁 五个导出只被 RootApp 用 → 并入 RootApp 分区文件 |
| 50 | 进程型序列化 | 五套“串行化异步”发明：`user-caches.serialized:38`、`volumes.singleFlight:194`、`camera-bridge.ensureBridge`、catalog worker 队列、coordinator flush 链 | ❌ → 一个 `serial(key,fn)` 工具（core 一处） |
| 51 | Windows 常驻 PS 主机 | 同一 spawn+行协议在 `drive-activity:289`、`file-timestamps:42`、（camera-bridge JSONL 变体）各写一遍，另有一次性 PS 两处 | ❌ → 一个 PS 行宿主适配器 |
| 52 | 全局并发治理 | `resource-limits.ts` 单例 `current`（`:35`）作默认参被 core/devices、hasher 消费；`cpuWorkers` 在 resource-limits 定义、devices 再导出 | 🧩 全局可变单例使“纯”core 不纯。→ 限额显式注入（main 已有装配点） |

## 3. 逐文件表 A：`desktop/*.ts` 顶层 + `desktop/core/*.ts`（86 文件，15,212 行）

分类：**a** 真逻辑 · **b** 转发/包装 · **c** 与他处重复 · **d** 错层。行数取工作区快照；导出只列主干签名，全量以源文件为准。

### 3a. 顶层（54）

| 文件（行） | 职责 | 主干导出 → 调用方 | 类 |
|---|---|---|---|
| `acknowledge.ts`(40) | 标任务问题已跳过并落盘 | `jobProblems, acknowledgeJob, acknowledgeSummary` → main | a+d(fs 写在此） |
| `camera-brands.ts`(27) | USB VID→品牌提示 | `CameraBrand, cameraBrand` → RootApp | a |
| `camera-names-data.ts`(1367) | EXIF 机型→商品名数据表 | `cameraNameRows` → camera-names | b(数据） |
| `camera-names.ts`(15) | 机型名查找 | `cameraDisplayName` → 6 处渲染/qa | a+b |
| `camera-slots.ts`(47) | 机身→卡槽媒体类型 | `cameraSlots, slotMedia` → camera-bridge | a+c(引 core 类型） |
| `capture-time.ts`(32) | 相机墙钟解析（不移 UTC） | `parseCapture, captureTimestamp` → catalog/values, folder-rules, metadata-display | a（与 metadata 的 captureDate 重复，#28） |
| `deferred-refresh.ts`(28) | 计划期延迟后台刷新 | `deferredRefresh` → main | a+d（通用并发原语错置顶层） |
| `device-selection.ts`(105) | 已记/忽略设备选择状态机 | `deviceId, wholeCameraId, stableDevices…` → main/preferences/renderer | a |
| `drive-groups.ts`(16) | 同卷源分组 | `driveContext` → RootApp | a |
| `duplicate-rules.ts`(130) | 纯重复分组/选保留（主渲共用） | `buildGroups, resolveGroups, chooseKeeper…` → core/duplicate-removal, duplicates, main, renderer | a+c（`extensionClass`=`formatFolder` 别名） |
| `error-groups.ts`(41) | 日志条目→展示行 | `buildRows, rowCounts` → RootApp | a（§5 链 4 一环） |
| `error-log.ts`(145) | 错误严重度/代码 + All-errors 缓存 | `gatherErrors, ErrorLog, severityOf…` → 8 处 | a+c（`driveName` 重复，#3） |
| `eta-format.ts`(62) | ETA 显示分桶+滞回（自述 renderer-only） | `remainingBucket, DisplayHold` → renderer | a+d |
| `eta-model.ts`(297) | 每步成本线性拟合 `a·files+b·GB` | `JobModel, stepOrder…` → eta, eta-priors | a |
| `eta-priors.ts`(125) | 盘对/盘级学习系数落盘 | `PriorStore, layeredBook` → eta, main | a+d（直引 platform/user-caches，#36） |
| `eta.ts`(327) | 逐任务 ETA 追踪并**原地改写** Progress | `EtaTracker, stampEstimates` → main | a+d（改写语义见 §5 链 3） |
| `folder-sources.ts`(29) | 所选文件夹→Source+逐项拒绝 | `resolveFolderSources` → main | a+d |
| `folder-template.ts`(156) | 模板令牌/便携命名（Node-free） | `expandTemplate, portableName…`（19) → 9 处 | a |
| `format.ts`(18) | Intl 数字/字节格式（全仓唯一实现） | `formatNumber, formatBytes` → messages, i18n | a |
| `gates.ts`(20) | 动作等待规则（UI+main 共用） | `blockedActions` → main | a |
| `import-resume.ts`(52) | 暂停/继续账本 | `PausedImport, JobLedger` → main | a+b+d（自 barrel 引 PausedCopies） |
| `job-cleanup.ts`(22) | 清理供给/锁定/总量谓词 | `cleanupOffered…` → main, renderer | a |
| `job-issues.ts`(70) | 执行问题折叠为封顶 200 的分组 | `recordIssue, issuePaths…` → main/renderer/source-eject | a（§5 链 4） |
| `job-log.ts`(68) | 阶段/拓扑/活动诊断日志 | `logProgress, TopologyLog, ActivityLog` → main | a |
| `keep-awake.ts`(13) | 防休眠策略（Electron 注入） | `keepAwake` → main | a（注入范例 ✓） |
| `listing-estimate.ts`(39) | 清单份额估算（膝点模型） | `listingEstimate, listingShare` → core×3, eta, main | a |
| `log-export.ts`(34) | 手写 ZIP + 日志导出 | `writeZip, exportLogs` → main | a+d |
| `logger.ts`(208) | JSONL 轮转日志 + ALS 任务上下文 | `log, withJob, currentJob…` → ~19 处（全部 core） | a+d（core 依赖顶层 fs 模块 → 循环温床） |
| `main.ts`(1792) | 见 §4 结构图 | 无导出（入口） | a+d：调度 `pump:662`、预留 `prepare:967`、编排 `run:1048`、巨型 `action:1437` 纯逻辑沉在壳内 |
| `media-formats.ts`(50) | 扩展名→MediaKind、格式文件夹名 | `mediaKindForPath, layoutFolders, formatGroup, formatFolder` → 12 处 | a+c（两命名函数重叠，#11） |
| `messages.ts`(235) | 后端文案目录 179 键×4 语 | `formatMessage, MessageError, toMessage…` → 33 处总线级 | a（正面范例） |
| `misplaced-results.ts`(21) | 文件夹检查结果范围指纹 | `misplacedScope, staleMisplaced…` → main | a |
| `name-conflicts.ts`(112) | 同名冲突跨暂停记账 | `ConflictBook, conflictId` → main | a+c（与 core 版同名异层，#13） |
| `no-metadata.ts`(23) | 未知文件文件夹名校验 | `validNoMetadataFolder…` → 6 处 | a |
| `preferences.ts`(112) | 设置默认+**唯一**归一化（含迁移） | `defaultPreferences, normalizePreferences` → main | a+d（路径迁移在此） |
| `preload.ts`(32) | contextBridge 17 方法 | 无导出（桥注册） | b（透明转发，故意 ✓） |
| `queue-order.ts`(27) | 队列前置排序 | `orderSources, queueOrder, nextRunnable` → main | a+b（后两包私有实现） |
| `rate-meter.ts`(21) | 5 秒滚动速率 | `RateMeter` → eta, drive-activity | a |
| `resource-limits.ts`(129) | CPU/内存预算单例+治理器 | `cpuWorkers, governor, limiter…` → 8 处 | a+c+d（全局单例，#52） |
| `review-job.ts`(13) | 已应用评审→Job | `appliedReviewJob` → main | a（微文件，单一调用方） |
| `routing-options.ts`(49) | 偏好→计划选项/规则范围哈希 | `ruleOptions, rulesScope…` → main 等 | a |
| `run-policy.ts`(56) | 各运行类型去重/组织策略 | `sourcePolicy, importOperation…` → main | a（与 preferences/settings-lock 三分，#48） |
| `scan-process.ts`(34) | fork 扫描子进程 | `startScan, scansSettled` → main | a+d（Electron fork 在顶层） |
| `scan-stop.ts`(31) | 停机序：问询→2s→kill→250ms→SIGKILL | `stopScanChild` → scan-process | a ✅（可测抽取范例） |
| `scan-worker.ts`(40) | 子进程入口：清单+相机分析+路由回流 | 无导出（进程入口） | b+d（参数拼装胶水） |
| `settings-lock.ts`(23) | 任务期冻结的偏好键 | `settingsLocked, acceptedPreferences…` → main/renderer/qa | a |
| `shared.ts`(187) | 全仓类型/常量总线（83 导出） | `AppState, Action(50 变体）, Job, Progress, DesktopAPI…` → ~全仓 | a+d（值导入 5 模块成类型循环，靠 `import type` 存活） |
| `source-cameras.ts`(119) | 扫描中推断机型/镜头（元数据注入 ✓） | `analyzeSourceCameras, driveCameraRecord` → main, scan-worker | a+c（厂商表与 camera-brands 同域） |
| `source-eject.ts`(132) | 弹出资格策略+执行（依赖注入 ✓） | `ejectSource, autoEjectDecision…` → main, renderer | a+c+d（本地 `within`，#1） |
| `source-modes.ts`(7) | 给源盖备份模式戳 | `publishSourceModes` → main | b（7 行微文件 → 应内联 main） |
| `state-channel.ts`(70) | AppState 按引用增量分发/重组 | `createStateChannel, createStateReceiver` → main/preload/renderer/shared | a+d ✅（传输范本） |
| `stop-scope.ts`(30) | 停止校验+分发 | `planStop, stopOperations` → main | a |
| `threadpool.ts`(23) | 动 fs 前定 libuv 池大小（自初始化，同步读设置+require electron） | `raiseThreadpool` 仅 main 副作用导入 | d（顺序敏感副作用藏在 helper） |
| `unknown-confirm.ts`(9) | 未知文件确认三态决策 | `unknownDecision` → main | a（微文件，单一调用方） |

### 3b. `desktop/core/`（32）— 名为 core，实为应用服务层

总判断：除 `drive-formats`（自述纯）、`storage-media`（零导入）、`folder-rules.evaluateRoutes`、`appledouble` 纯解析段外，**每个 core 文件都直接做 fs I/O**；core 向上依赖 platform（3 处）与顶层模块（logger/messages/folder-template…）8+ 处；Electron 与 OS 只以**参数注入**进入（`camera-guard.ts:6 CameraCheck`、`file-drag.ts:8 DragSource`、`destination-probe.ts:8 ProbeOps`、`source-eject.ts:88 EjectDeps`）——注入姿势对，但落点散在各文件而非一个装配点。

| 文件（行） | 职责 | 主干导出 → 调用方 | 类 |
|---|---|---|---|
| `allocation.ts`(94) | 多目标空间记账+fill-first 切分 | `allocateDestinations, destinationParts…` → destinations/index/originals/main | a+d（import platform `volumeOf:3`） |
| `app-store.ts`(432) | v5 密封记录+分组提交日志 | `sealV5, Store, storeFor, appendLines…` → index 家族+main | a+b+d（再导出 APP_DATA_FOLDER） |
| `appledouble.ts`(312) | `._*` 边车安全解析+清扫 | `inspectAppleDouble`(纯）+`AppleDoubleCleaner`(fs) 同居 | a+d（一文件两层） |
| `camera-guard.ts`(42) | 相机上绝不删除（检查由 main 注入） | `useCameraCheck, refuseOnCamera` → originals/recovery/residue/main | a+d（全局可变检查单例） |
| `destination-index.ts`(180) | 按库密封 SHA 索引 | `DestinationIndex, destinationIndex, flushIndex` → 6 处 | a+d |
| `destination-probe.ts`(60) | 目标盘写/刷/读/改名探针（Ops 注入） | `probeDestination` → 仅 platform/volumes（**platform→core 反向依赖**） | a+d |
| `destinations.ts`(89) | 多目标执行聚合+进度重聚合（#16） | `executeDestinations` → main | a+b |
| `devices.ts`(126) | 设备流槽位/块大小/池运行 | `mapPool, streams, CHECK_CONCURRENCY…` → 11 处 | a+b+d（再导出 cpuWorkers；import platform `volumeAt:4`) |
| `drive-backup.ts`(26) | 已退役 Drive-backups 标记识别 | `retiredDriveMarker` → appledouble/duplicates/redundant | a+d |
| `drive-formats.ts`(145) | 文件系统特性/驱动目录（纯 ✓） | `driveFormat, FORMAT_TRAITS, driverOptions…` → eta/main/volumes/renderer | a+c（`Platform` 与测试侧同名；驱动目录是 UI 数据） |
| `duplicate-removal.ts`(143) | 已决重复的验证后移置（带日志） | `removeDuplicates, afterRemoval` → main | a+b+d（本地 `statKey` 影子 `:62`） |
| `duplicates.ts`(192) | 重复库/候选确认/库扫描 | `scanDuplicates, confirmCandidates, DuplicateStore…` → index/main | a+c+d（`ScanResult:109` 与 catalog 同名异型） |
| `file-drag.ts`(56) | 拖拽请求校验+载荷（catalog 注入） | `validDragRequest, buildDragPayload…` → main/preload/renderer/shared | a+d（core→catalog 跨域） |
| `folder-rules.ts`(381) | 路由：家族/LivePhoto/未知分类/落位 | `evaluateRoutes, pairLivePhotos, classifyPlacement` → coordinator, index | a+d（import 顶层 logger + catalog 类型） |
| `hasher.ts`(91) | SHA-256 worker 线程池（eval 内嵌源码 `:15`） | `hasher, terminateHasher` → index/paths/recovery/main | d（线程基建在 core；`Uint8Array` 分片过界属真生产者-消费者 ✓） |
| `import-recovery.ts`(316) | 密封复制收据/暂存所有权/续跑 | `recordPartial, findPartial, RecoveryIndex…` → index/recovery/residue | a+d（#17） |
| `index.ts`(1823) | **计划器+执行器+桶文件**三合一 | `plan:303, executeMany:1549, executeReorganization:1799` + 再导出 20+ 符号（recovery/old-records/other-files/inventory…) | a+b+d（桶文件制造 #22 的四级转发） |
| `inventory.ts`(229) | 源递归清单+分类+复用 | `inventory, listingOf, rules…` → coordinator/appledouble/duplicates/index/main/scan-process | a+d（源感知 Proxy 在 source-fs） |
| `known-files.ts`(47) | 厂商记账文件目录+Finder 别名嗅探 | `knownSystemFile, finderAliasFile` → inventory | a+d |
| `legacy-names.ts`(15) | 旧记录文件夹/文件名常量与匹配 | 8 常量/谓词 → 9 处（经三级再导出到达调用方） | b+c（数据文件，转发链见 #22） |
| `name-conflicts.ts`(98) | 同名冲突 keep/overwrite 执行 | `applyConflictChoices` → main, top/name-conflicts | a+d（调 barrel `executeMany:56`） |
| `old-records.ts`(206) | 旧版记录探测/确认/拒绝 | `findOldRecords, driveName:140, refuseOldRecords…` → index（再导出）/inventory/recovery/main | a+c+d（与 recovery 循环：`old-records:6 ← halfConvertedJournals`，`recovery:16 ← driveName/refuseOldRecords`） |
| `originals.ts`(177) | 已验证原片推导+安全删源 | `verifiedOriginals, deleteOriginals…` → main | a+d |
| `other-files.ts`(100) | 其他文件落位+截图/聊天来源启发 | `otherFilesRoot, originCategory…` → folder-rules/index/main/metadata | a+b+d（纯规则与 fs.stat 同居；再导出 shared 常量 `:9`) |
| `own-entries.ts`(40) | 应用自创条目的内存登记（供 `._` 清理） | `ownEntry, ownRecordWrite, takeOwn` → app-store/appledouble/index/paths/recovery | a（全局可变 Map ×2） |
| `paths.ts`(335) | 地基：包含/同一性/同步/stat 键/digest | `within, identity, syncDirectory, digest, statKey, sameStat…` → ~30 处全仓 | a+c+d（地基文件反向依赖 devices 流控 `:292` 与 platform volumes/`getconf:324`——**地基不该有上层**） |
| `recovery.ts`(1832) | 组织 journal：begin/resume/finalize/undo/delete | `beginOrganization:1148 …`（40 导出） | a+b+d（#18；再导出 legacy-names `:37`） |
| `redundant-folders.ts`(91) | 删除只剩系统记账的文件夹 | `isServiceName, removeEmptiedFolders` → originals/recovery | a+d |
| `residue.ts`(385) | 残留发现（store/vm/temp）+受控清理 | `findResidue, cleanResidue…` → main | a+d（经 recovery/import-recovery 删除） |
| `run-trace.ts`(20) | 逐任务内存痕迹（清理范围圈定） | `noteRoot, runTrace…` → import-recovery/recovery/main | a+d（import 顶层 logger `currentJob:1`） |
| `source-fs.ts`(165) | USB 相机清单的虚拟 fs（Proxy 伪造 stat，ctime 强 =mtime `:65`) | `registerListedSource, sourceAware, readListed` → core×6/main/camera-bridge/metadata | a+d（**相机适配器住在 core**——AGENTS.md 最直白的例外；且伪造 ctime 使上层同一性判断被迫妥协） |
| `storage-media.ts`(54) | 介质分类（纯，零导入 ✓） | `storageMedia, isMemoryCard` → camera-slots/volumes/media-icons | a ✅ |

**计数**：core 中纯函数文件仅 4；直接 fs 文件 24；再导出符号两文件贡献 20+；与 platform 互指 4 处（core→platform 3：paths/devices/allocation/file-timestamps；platform→core 1：volumes→destination-probe）。

## 4. 两台巨石的内部结构

### 4a. `desktop/main.ts`（1792 行）— 壳内装了整个应用服务

导入（含副作用 `import './threadpool':1`）→ flags/QA `:92-105` → catalog 装配 `:106-173` → **~30 个模块级 Map/Set/AbortController**（`folders:204, active:205, reservations:235, pausedImports:238, conflictBooks:241, listings:258`…）与单例（`selection:236, stateChannel:327, etaTracker:346`）→ 发布路径 `emit:362`（64 调用点）/`progressEmit:364`（21 处，250ms/100ms 双档节流）→ 持久化 `save/load:367-380`（原子写 + 本地 `syncDirectory:366`，与 `core/paths:102` 同名异策略）→ 发现/扫描 `:414-460` → 组织恢复队列 `:461-533` → 调度 `pump:662` → 空间预留 `prepare:967-1026` → 执行编排 `run:1048-1203`（冲突/去重/原片/暂停四路决策在此）→ 评审生命周期 `:1263-1300` → **`action():1437-1697` 260 行大 switch**（50 变体 Action 的总闸，含偏好校验）→ `boot:1698` → IPC 注册 `:1725-1754`。

结论：顶层那批小文件（gates/eta/settings-lock…）正是从这里抽出的**可测碎片**，但组合它们的编排留在巨石内 — 抽取停在一半。

### 4b. `core/index.ts`（1823 行）— plan→execute 调用链

- `plan(source, roots, options, metadata回调, signal?, onProgress?)`（`:303`）→ `planOnce`（~595 行）：`inventory()`（source-fs 感知）→ 注入回调读元数据 → `folder-rules.evaluateRoutes` → `DestinationIndex` 载入 → 既有匹配（全 SHA / 64KiB 头尾快比 `edgesAgree:185` + EXIF 同拍 `sameCapture:199` + 1/50 抽验 `QUICK_SPOT_CHECK`）→ 旧规则他处搜索 → 重复候选哈希 → 家族冲突分配。产出嵌套 `TransferPlan[]`（`.videos/.other` 子计划）。
- `execute`（`:1523`，4 行转发）→ `executeMany`（`:1549`，~250 行）：各目标先在同一次暂存中暂存源文件一次（`stageMany:1051`，密封收据）→ 哈希复验 → 逐目标发布（硬链优先/复制，exFAT 直写 `directFamily:1324`）→ 每块重建 `Progress`（`:1553`）→ 每文件每目标 `FileOutcome`；停机时暂存副本留 `PausedCopies`。
- `executeReorganization`（`:1799`）：先验“被执行对象与评审对象是同一引用”（WeakMap 身份，`:1801-1805`，非身份即抛）→ 重新分配家族 → 清索引 → `recovery.beginOrganization` 写 journal。

## 5. 数据在层间反复传输（核心病灶）

### 链 1：文件事实重塑五次
`ListedFile`（source-fs，含 `read()` 回调）→ Proxy 伪造 stat → **`InventoryFile`**（shared:83，就地突变 `:165-224`：系统文件降级/伴随链接/空家族排除）→ **`RouteDecision`**（folder-rules:102 整对象引用 + `{...file}` 拷贝 `:175` + 合并的 `effectiveMetadata` 新对象 `:338`）→ **`PlanEntry`**（index:534 prepared[]，丢弃 kind/routed/quick/allocation 等字段）→ **`FileOutcome`**（index:1542 再丢字段加 `sha256/disposition/identity`）→ **`DestinationOutcome`**（destinations:79 spread 加槽位）→ **`VerifiedOriginal`**（originals:61 N 目标折叠）。组织路径另走 `PlanEntry→OrganizationEntry→内部 Entry→journal Manifest`，重复路径再走 `DuplicateFile→Group→ResolvedGroup→OrganizationEntry`。
后果：新增一个文件属性要改 5 处类型+2 处转换；且元数据事实在 inventory 阶段被 `effectiveMetadata` 压成 `captureTimeMs:number` 后丢失，重复扫描与 `source-cameras` 又各自通过注入回调**重读 EXIF 第三次、第四次**。

### 链 2：目录记录写三遍、存两份、读四跳
- 刷新（coordinator `readLibrary:210-261`，1024 文件窗口）：① `catalog.records` 查旧记录（全量含 routingMetadata 回程）；② 填值后 ingest 一次；③ 路由定家族后整批 ingest 第二次（500 分块）— SQLite 层 `put` 有列 diff 短路（`store:134-139`），但两次额外 IPC 克隆+JSON 往返照付。批上界 500、发送块 256、触发线 256 或 250ms 定时器三值并存。
- 存储：`files` 表 ~25 抽出列 **+** `payload` 全量 JSON（`store:134` 写入时抽出值前置再整体 stringify）；读时 `JSON.parse(payload)` 整行载入再裁成瘦 `CatalogRow`（`store:77` 丢 routingMetadata/stat）— 解析后即弃。
- 查询路径：renderer → IPC 克隆 → main handler → **session.invoke（透传①）→ process client（透传②，postMessage 克隆）→ worker queue（③）→ store**，返回再克隆两次。共 **4 次结构化克隆、3 层同形 Catalog 对象**（real API 只有 `store.api:146-162` 的 13 方法，其余两层零逻辑）。
- 状态：`coordinator.status`（2s 缓存+overlay）→ `session.status`（自有缓存+合成错误状态）→ `process.status`（自有缓存+合成错误状态）→ `store.status`（5 个 sum）。worker 死掉时在两层独立合成零值假状态 — **失败被伪装成空库**，这是全仓最危险的兜底。
- 扫描子进程（正面）：启动参数走 argv JSON 文本 + spawn 后 postMessage 分工明确（`scan-process:18,26`）；`progress` 由 inventory 侧 ≥500 文件或 ≥100ms 才发（`inventory:94`，≤10/s）；`routing` 每 1s 刷 Metadata 条目；`inventory` 消息故意不带 files 只带 listing 子集，父进程 `listingOf` 重建（`scan-process:27`）— 但重建即又一次全表子集拷贝，且下一轮以 `Listing` 形式回送作复用记忆，常驻内存两份清单。

### 链 3：Progress 造四遍、用三遍
执行器每块新建 `Progress`（含 `work{}` 子计数）→ `destinations.report:33-50` 跨槽**重新聚合**成另一 `Progress`（丢每槽总量重算）→ main 设 `job.progress` → `eta.stampEstimates` **原地注入** speed/eta/fraction → `emit` → state-channel → 渲染端再由 `progress.tsx`/`RootApp` 自算一套 fraction（#46）且无人读主 stamped 值。同一进度语义四处定义、两处计算。

### 链 4：错误四级转换
`ExecutionIssue → job-issues.JobIssueGroup（封顶200+WeakMap 全路径索） → error-log.LoggedError → error-groups.ErrorRow`，每级重塑字段；`MessageError` 本已带 key+params（`messages:210`，`.message` 为英文仅供日志），但 `toMessage:226` 对任意 Error 重新推导只留 errno — 分级信息在边界丢失后下游再猜。

### 链 5：四套元数据缓存对同一事实负责（#37/D5）
路由 LRU（键 `path\0dev:ino:size:mtime:ctime`，上限 50 万）· scan-memory 持久路由（卷 UUID+相对路径，`dev` 剥离再贴现）· catalog `routingMetadata`（存进记录 payload）· placement-memory（键 `size:mtimeNs36:ino36`）。coordinator 以 `cachedMetadata` 注入桥接①③，`carryRouting:330` 又有第五条“仅同文件名携带”规则。这不是缓存，是同一事实的四个不一致副本。

## 6. 逐文件表 B：`catalog/` + `platform/` + 通道三件（30 文件，3,940 行）

### 6a. catalog/（9，870 行）

| 文件（行） | 职责 | 主干导出 → 调用方 | 类 |
|---|---|---|---|
| `types.ts`(167) | 全链可序列化契约 | 13 方法 `Catalog` 接口等 29 型；prod 16 文件（renderer/browser 11) | ✅ 契约层放对（唯一有渲染扇入的 catalog 文件） |
| `values.ts`(89) | 元数据→目录值、数值分桶/解析、排序键 | `catalogValues, numericBuckets:80, parseRange…` → renderer 5 + coordinator/store | ✅ 主渲共用的纯函数（但 #5） |
| `store.ts`(164) | 同步 SQLite 引擎（node:sqlite） | `openCatalog:80` → 仅 worker；测试直开 `:memory:` 15 处 | ✅ 真适配器；但 SQL 生成/索引选择（`:42-76`/20 索引）/游标哈希皆在此，近 25 列+payload 双存（链 2） |
| `worker.ts`(22) | utilityProcess 入口，串行队列 | 无导出；仅 `process.ts:72` spawn | 🔁 纯透传（白名单 13 方法+错误剥离） |
| `process.ts`(74) | 主进程 RPC 客户端 | `createCatalogClient, startCatalog` → main | 🔁 透传② + 状态合成回退 `:55-60` |
| `session.ts`(65) | 拥有/重开门面（失败终局直至 reopen) | `createCatalogSession` → main | 🔁 透传① + 合成回退 `:37` + `structuredClone` 定义 `:29` |
| `coordinator.ts`(262) | 绑定/后台刷新/移动观察队列/ingest 合批 | `CatalogCoordinator:52…` → main 构造使用 | a（最重目录逻辑；三写在此） |
| `access.ts`(15) | fileId→路径的授权解析（永不信渲染层路径） | `resolveCatalogFile` → main 3 通道 | 🔁 安全薄层（双检与 coordinator 重复） |
| `refresh-scheduler.ts`(12) | 配置变更后刷哪些库（1s 去抖保留请求） | `createCatalogRefreshScheduler` → main | a（微文件，#39） |

### 6b. platform/（15，3,020 行）— 按 AGENTS.md「仅 OS 适配」审计

| 文件（行） | 职责 | 主干导出 → 调用方 | 类 |
|---|---|---|---|
| `volumes.ts`(386) | 三 OS 卷枚举+相机布局分类+身份 | `mountedVolumes:201, classifyVolume:22, getSources:285…` → main+core×3+scan×2 | 🧩 适配器（解析/枚举 `:32-248`）与共享策略（分类/身份/单飞缓存 `:194`）同居；扇入最高 |
| `camera-bridge.ts`(314) | 原生相机助手 JSONL 客户端+源构造 | `cameraSources, listingContents:159, prepareCamera:252…` → main（+windows-camera 内部） | 🧩 启动/spawn 是适配；槽位拆分/内容合并/Win 后台清单策略 `:126-214` 是产品逻辑；只读回调在两处逐字重复 `:263/:291` |
| `windows-camera.ts`(279) | Win WPD/MTP 桥（PS+C# 原始字符串 `:15-272`） | `windowsCameraBridgeArgs` → camera-bridge | ✅ 真适配（Win-only；Linux 缺失 ⏳） |
| `metadata.ts`(531) | ExifTool 拉起/批处理 + TAG 纯解释 + 路由 LRU | `metadata:518, metadataFromTags:266…` → main, scan-worker；测试 18 文件 | 🧩 platform 最大违例：~350 行跨 OS 纯解释（自述“无硬件可测” `:263`） |
| `drive-activity.ts`(352) | 三 OS 盘计数器→采样器→发布循环 | `createDriveSampler:127, computeRates:91, startActivityLoop:331` → main | 🧩 计数器读取是适配；速率/合并/历史/子采样是共享机器；手写 plist `:26` 与 volumes 的 plutil 双路线 |
| `eject.ts`(95) | OS 弹出命令+错误映射 | `ejectVolume:69` → main（经 ejectDeps) | ✅ 真适配（`wholeDisk:51` 与 drive-activity 同名异义） |
| `file-timestamps.ts`(103) | 独占副本设创/改时间 | `applyFileTimestamps` → core×2+main | ✅ 最干净适配器（PS 常驻模式与 drive-activity 重复实现，#51) |
| `thumbnails.ts`(118) | 解码（sips/QL 或注入）+2GB 磁盘缓存 | `thumbnail, previewThumbnail…` → main | 🧩 win/linux 解码真身在 main `:323`；`fitWithin`/缓存淘汰是共享逻辑 |
| `destination-roots.ts`(69) | 所选备份夹的根计算与校验编排 | `destinationRoots:42, libraryAnchor:28` → main, folder-sources | 🧩 **零 OS 代码**，纯偏好/策略错层 |
| `exclusive-rename.ts`(40) | renameatx_np(RENAME_EXCL) 助手 | `exclusiveRename` → core/recovery | ⏳ mac-only，非 mac 抛 ENOTSUP 靠 recovery 兜底（#32） |
| `dji-models.ts`(92) | DJI 产品↔代码静态表（~70) | `djiProduct` → metadata 内部 | 🧩 零 OS 代码，错层最典型 |
| `placement-memory.ts`(96) | “已在位”持久记忆（列式 gzip JSON) | `loadPlacement, rememberEntries…` → main, index(型） | 🧩 持久+信任策略，OS 内容 ≈0（#37) |
| `scan-memory.ts`(81) | 按卡扫描记忆（卷 UUID 键，相对路径含原生分隔符——与 catalog 的 `/` 规则不一致） | `saveScanMemory, loadImported` → main | 🧩 零 OS 分支 |
| `listing-memory.ts`(29) | 清单规模提示持久 | `listingScope, rememberListing` → main | 🧩 薄包 user-caches |
| `user-caches.ts`(43) | v5 JSON 信封/gzip/原子写/串行 RMW | `readCache, writeCacheFile, serialized` → eta-priors + 上三文件 | 🧩 零 OS 代码的通用基建错层 |

小结：真适配器 4（windows-camera/eject/file-timestamps/exclusive-rename[残缺]）· 混合 5 · 纯错层 6。分区内放对的共享逻辑另有 7：catalog/{types,values,coordinator,refresh-scheduler}、scan-stop、state-channel、messages。

## 7. 逐文件表 C：`desktop/renderer/` 根文件（根 35 文件）

| 文件（行） | 职责 | 主干导出 → 调用方 | 备注 |
|---|---|---|---|
| `main.tsx`(7) | 入口：StrictMode 挂 `RootApp+Boot`，引 `styles.css:5` | 无 → `index.html:12` | 入口 ✓ |
| `index.html`(14) | CSP `default-src 'self'`+`#root` | — (Vite root) | ✓ |
| `vite-env.d.ts`(1) | vite/client 类型 | — | ✓ |
| `Boot.tsx`(68) | 冷启动 splash，共享元素滑入侧栏 logo | `Boot, markAppReady` → main; RootApp:319 | 含测试专用导出 |
| `boot-controller.ts`(35) | splash 时间线状态机（无 DOM/React) | `createBootController` → Boot | a ✅ 分层好 |
| `BrandLogo.tsx`(15) | SVG logo 组件 | `BrandLogo` → Boot, RootApp:337 | ✓ |
| `brand-geometry.ts`(16) | logo 路径/颜色常量（与 Icon Composer 共享，测试断言一致） | 11 常量 → BrandLogo | a（数据） |
| `paths.ts`(10) | 无 `node:path` 下的 `basename/within` | `basename:4, within:6` → RootApp, DuplicatesPage | ❌ #1 的渲染份 |
| `workspace-state.ts`(13) | 页面/模式类型与工作区推导 | 5 导出 → 仅 RootApp:49 | 🔁 微文件 |
| `sidebar-fit.ts`(28) | 侧栏宽纯拟合（grow-once 滞回） | `sidebarFit` → RootApp:415 | a |
| `sample-cameras.ts`(15) | 设置示例用尼康机身+`DSC_` 命名 | `sampleCameras, sampleShot` → 仅 RootApp:1964 FolderSettings | a（非死代码，勿删） |
| `ui.tsx`(99) | 共享原语：Button/Icon/ConfirmSheet/View-Transition | 19 导出 → 近全部渲染文件 | a ✅（但 Dispatch 被两处重定义，#9） |
| `i18n.tsx`(1167) | 4 语目录拼接（内联 ~1100 行管道串 `:15-1125`）+ Translator/Provider | `useTranslation, formatNumber/Bytes 再导出:1141, speedUnit…` → 全 UI | a+b：管道串 `English|zh-Hans|zh-Hant|ja` 英文既是键又是回退 `:14`；全量急切打包无懒加载 |
| `progress.tsx`(313) | 唯一进度布局 + 全部进度/ETA 解释 | 35 导出（`ProgressDisplay, progressFraction:168, cardFraction:247…`）→ RootApp 等+7 测试 | ❌ #46 渲染端重算 fraction |
| `metadata-display.ts`(52) | 捕获日期/曝光格式、快门注记文 | `formatCaptureDateTime, formatExposure` → 5 处 | a ✅（复用 capture-time） |
| `exif-categories.ts`(114) | EXIF 标签→分类（按 ExifTool 组去重） | `categorize` → DuplicatesPage, PreviewPanel, exif-icons | a ✅ 逻辑已共享 |
| `exif-icons.ts`(74) | 标签→Lucide 图标映射 | `exifIcon, labelIcon…` → DuplicatesPage, PreviewPanel | a |
| `media-icons.tsx`(67) | 卡/USB 自绘图标+标签 | `mediaIcon, sourceKind` → RootApp, source-details | a ✅（复用 core/storage-media） |
| `source-details.tsx`(47) | 驱动器详情行（电量/快门/FS) | `SourceDetailRows` → 仅 RootApp | a |
| `DriveFormats.tsx`(71) | 设置›设备 格式/驱动列表 | `DriveFormats` → RootApp:974 | a ✅（复用 core/drive-formats） |
| `ConflictsPanel.tsx`(108) | 同名/同字节冲突与批量选择 | `ConflictsPanel, bulkChoiceStatus` → RootApp 两处 | a（本地另写 `baseName/folderOf:9-10` 不用 paths.ts，#1 附带） |
| `CleanupConfirmation.tsx`(47) | 残留清理两步确认 sheet | `CleanupConfirmation` → RootApp:371 | a（本地重定义 Dispatch） |
| `JobCleanup.tsx`(59) | 逐任务残留清理按钮+sheet | `JobCleanup` → RootApp 两处 | a（同上） |
| `duplicate-details.ts`(83) | 缩略图+EXIF 池化抓取缓存（3 文件池、代次键） | `createDetailStore` → DuplicatesPage | a（**与 duplicate-rules 无关**，仅名字像；勿误删） |
| `DuplicatesPage.tsx`(293) | 库›重复 页：范围/级别/扫描/分组/删除确认 | 16 导出 → RootApp:359 | a（自带徽章层 `fileBadges:48` 消费 duplicate-rules） |
| `RootApp.tsx`(2152) | 见下结构图 | `RootApp`（入口）+ ~84 命名导出供测试 | 见下 |
| `styles.css`(1963) | 全部样式：令牌 `:9-99`、基底/按钮 `:100-201`、窗口/侧栏 `:210-298`、导入台 `:312-543`、设置 `:660-726`、错误 `:922-961`、动效 `:998-1106`、备份检查 `:1137-1275`、统一进度 `:1282-1362`、任务工作区 `:1445-1590`、browser `:1591-1919`、冲突 `:1932-1963` | 仅 `main.tsx:5` 导入 | 单文件 1963 行随巨石同步膨胀 |

**`RootApp.tsx` 内部地图（2152)**：导入 35 模块 `:1-64` · 导航/就绪 `:56-125` · 容量/活动火花线 `:126-215` · **`RootApp` 本体 `:217-376`**（订阅 `:264-279`、主题/i18n 副作用 `:293-296`、`act/rawAct:297-300`、`inspect:303`、壳渲染 `:334-375`：六页挂载 desk/browser/library/settings/activity）· 侧栏 `:378-539` · 错误 `:541-776`（3 个错误组件+目标路由）· 仪表盘 `:778-856` · 设置壳 `:858-995`（内联 panels 记录 `:924-983`) · 记住的盘/源选择/删除恢复确认 `:997-1149` · 导入台 `:1151-1477` · 源卡巨型组件 `SourceRow:1556` 等 `:1479-1770` · 性能/诊断设置 `:1772-1842` · 组织/历史 `:1843-1997` · `MetadataDialog:2004`、通用版 `VirtualList:2050`、`ReviewPanel:2137`。即：**六个页面、三个对话框族、三套列表容器全在一个文件**，其中侧栏聚合（`destinationActivity:458`）、错误路由（`errorsFor:558`）等纯逻辑本可独立成文件独测，现靠渲染整树测试覆盖。

**文案文件模式**：5 个根目录行文件 `conflict-translations.ts`(44)、`drive-format-translations.ts`(36)、`safety-translations.ts`(18)、`settings-translations.ts`(43)、`workspace-translations.ts`(47)，加 `browser/translations.ts`(201)，每文件导出一个管道串模板（`conflictTranslationRows` 等），`i18n.tsx:1-6,1127` 拼接后一次性 split 建目录。文件头“集成时追加”的注释已过期（实际已导入）。这是数据拆分不是接口重复 — 处置：删过期注释，目录合并与否纯属口味，不列入 P 级。逐文件行（根目录 35 文件表未单列者补此）：`paths.ts` 已在表内；`vite-env.d.ts`、`index.html` 已在表内；`styles 2.css`（未跟踪死副本）见 §9c。

## 8. 状态流与 browser 子应用

**主状态流**：`AppState`（shared:182，含偏好/源/任务/历史/目录状态/ETA 总量/盘活动/错误日志的一体巨型接口）→ `additionalProperties:12` 64×`emit()` 直发不丢（阶段变化）+ 20×`progressEmit()` 节流（复制/校验 250ms=4Hz，其余 100ms=10Hz `:364`）→ state-channel 按引用/version 去重（大字段 inventories/errors/history/review 只在其引用变时过界）→ preload 透明转发 → `RootApp:276` 订阅后**每条更新 `setState` 全树重渲染**，仅 `InventoryPanel:1738`、`MergedRow:702` 两处 memo 化；无 selector 层。传输已去重、渲染未去重 — 负载在最后一公里。渲染端自有 1s tick 仅 `ProgressTiming`（`progress.tsx:233`）。

**browser/（22 文件，1146 行，137 导出）= 嫁接的第二子应用**：
自有状态机 `browser/reducer:20`（history past/future 上限 50、列级 selections/picks、文件勾选全/除、sort/search/pairs）与 RootApp 页面状态平行不共享；自有配置存储 `localStorage`（第二偏好库，键在 `configuration.ts:16`)，经 effect 同步进 reducer（`BrowserPage:31,44`); 自有 API 面 `BrowserAPI`（`Pick<DesktopAPI,…>`+目录 5 法，RootApp 页面不用）；自有组件系（`VirtualList:14`、`HorizontalStrip`、`FacetColumn/DirectoryColumn`、`HierarchyEditor`、`ColumnMenu`、`PreviewPanel` 自带 `FullExif:16`、`LightroomDrag`、`select-keys` 仅此处存在的平台键序垫片、date-tree 三态）。对外消费者恰 3 个：`BrowserPage`（RootApp:356 挂载）、`useBrowserConfiguration`、`browserTranslationRows`。其余 19 文件只在子树内互用（+直测）。

逐文件（行·导出→消费者）：`BrowserPage.tsx`(116·`BrowserPage`→RootApp）/ `api.ts`(3·`BrowserAPI` 类型→7 文件）/ `state.ts`(68·`browserReducer, queryFor:59, virtualWindow:68`+再导出 selectionFilter→BrowserPage+6) / `configuration.ts`(62·37 导出：块模型/预置/迁移/localStorage→7 文件；含 #5 第二份 numericBuckets) / `selection.ts`(82·20 导出：行↔Filter 代数、500 值上限→FacetColumn 等）/ `use-configuration.ts`(8·→RootApp:225) / `use-paged.ts`(67·游标分页+修订刷新重试→3 列）/ `date-tree.ts`(93·年/月/日三态→FacetColumn) / `preview.ts`(19·停留  dwell 后升大图→PreviewPanel) / `select-keys.ts`(25·Win/Linux select 键序→BrowserPage) / `translations.ts`(201·→i18n) / `ColumnCheckAll.tsx`(7·→2) / `DirectoryColumn.tsx`(12·→BrowserPage:112) / `FacetColumn.tsx`(68·→BrowserPage) / `HierarchyEditor.tsx`(40·拖拽列编辑器→BrowserPage) / `HorizontalStrip.tsx`(38·懒挂载列条+高度手柄→BrowserPage) / `ColumnMenu.tsx`(48·→BrowserPage) / `VirtualList.tsx`(34·36px 行 listbox→3 列）/ `ResultsPane.tsx`(51·→BrowserPage) / `PreviewPanel.tsx`(29·→BrowserPage) / `RowContextMenu.tsx`(36·→ResultsPane) / `LightroomDrag.tsx`(39·→ResultsPane)。

处置（第一性）：browser 是**一个页面**，不是第二个应用 — 选择/预览/列表概念应复用宿主原语（§10：一个 VirtualList、一个 FullExif、平台键垫片上移到 ui.tsx)，配置仍可独立 localStorage（那是页面偏好，非架构问题）。

## 9. 边缘全量：Swift / Scripts / 配置 / 测试 / 文档 / 资产

### 9a. Swift 两代（一活一死）

**活**（跟踪 4 文件，1328 行）：`Package.swift:3` 自述“只有 macOS ImageCaptureCore 助手是原生”；`Scripts/build_camera_bridge.sh` 构建 `NativeCameraBridge`，`package.json native:mac→打包 extraResources`；`camera-bridge.ts:43-58,66-108` 以 JSONL（list/files/read/release/close ↔ `CameraBridge/main.swift:101-161`）调用，并以 fd 通道调用两个附带模式 `--set-file-times`（main.swift:169-198) / `--rename-exclusive`（:202-226）。适配器本体：`DeviceDiscovery.swift`(869·`CameraSource/CameraStorage/DeviceDiscovery/files/read`/PTP 会话）/ `PTP.swift`(104·操作码 `:5-15`+数据集解析）/ `StorageMap.swift`(119)。测试 `Tests/CameraAdaptersTests/*` 3 文件经 `Scripts/test.sh` 真运行。

**死**（未跟踪 11 文件 2537 行 + 测试 5 文件 + `Scripts/package_app.sh` + `.claude/leftovers/` 8 文件）：`ImporterCore/{Models,ImportEngine,ImportPublication,SourceInventory}.swift` 与 `PhotoImporter/{App,DriveJob,ImportModel(661),MainView(568),PhotoInspectorView,Theme,ImportDeskComponents}.swift`。三重死：① 无 SwiftPM target（`Package.swift:8-12` 只有活三件）且构建零引用；② 不可编译（`ImportModel.swift` 用 `DestinationMode`/`DestinationProtection`/`volumeRevision` 等符号只存在于 leftovers）；③ 打包脚本拷贝不存在的产品名必失败。项目文件 `docs/legacy-implementation.md:5` 与 `multiplatform-migration.md:9` 已宣告 2026-10-20 移除。双轨概念 14 项（清单/分类/模板/计划执行校验/冲突分配/目标模式/盘备/元数据路由/重组/进度/偏好/UI 壳等）见分区报告 §1c，活 TS 皆有更全的对应实现 — **结论：删除死树（P3），不是“保留第二实现待选”**。

### 9b. Scripts（27 文件 ~3413 行）与包脚本

| 组 | 文件→作用 |
|---|---|
| 构建 | `build_camera_bridge.sh`(12·Swift 助手）/ `build-desktop.mjs`(8·rolldown 四入口）/ `after-pack.cjs`(7·codesign 后处理）/ `package-win.mjs`(36·WiX MSI+便携）/ `build_icon.sh`(24·ictool/sips/iconutil 需 Xcode 27.1，手动）/ `make-installer-art.py`(84·渲染安装器 bmp，产物已提交）/ `package_app.sh`(51·❌ 死） |
| QA harness | `codex-test.mjs`(51·隔离 Electron 夹具，`npm codex:test/qa` 入口）/ `hw/run.mts`+`hw/harness.mts`(288)+`hw/groups/01..06`(303/606/287/620/211/306·真盘 exFAT E2E)/ `test-hardware-exfat.mts`(薄包装）/ `test-failure-volumes.mts`(133·一次性 exFAT 镜像）/ `catalog-qa-fixtures.mjs`, `catalog-runtime-probe.ts`, `browser-dom-regression.mjs`, `test-inventory-render.mjs` |
| 探针/测量 | `probe-exfat-identity.mts`, `probe-exfat-names.mts`, `measure-metadata.mts`, `measure-transfer-io.mts`（皆手动非 npm 入口） |

`package.json:9-21` 入口全集：build（`tsc --noEmit && vite build && rolldown`) / start（先 build 再 electron) / test（253 测试）/ test:stress（1h 超时）/ typecheck / package:mac[:release]（先 native:mac) / package:win[:release] / package:linux（planned) / native:mac / codex:test / codex:qa。未在 npm 者：hw/*、test.sh（Swift 测试）、build_icon.sh、catalog-runtime-probe、各 probe/measure — **入口分散在三处（npm/Scripts 直跑/SwiftPM）**，文档化即可，不必统一。

### 9c. 配置与资产

`package.json`(117·v0.4.0，electron-builder 块 `:23-98`，mac 额外原生资源 `:48-55`，min macOS 14.0) / `Package.swift`(13) / `tsconfig.json`(1·glob 含 ` 2` 死副本 — 删副本后此问题自消）/ `vite.config.mts`(3·root=`desktop/renderer`) / `release-targets.json`(5·darwin-arm64+win-x64 已发，余 planned) / `.gitignore`(9) / `CLAUDE.md`≡`AGENTS.md`（12·逐字相同，未跟踪一份）/ `README.md`(409·四语）与死副本 `README 2.md`(101·旧单语）。资产：`Icon.icns`(根，构建产物）/ `Icon.icon/{icon.json,Assets/01..04.svg}`=Icon Composer 源 ↔ `Assets/IconLayers/` 同名四层重复拷贝（+`03-import.svg` 仅此一份且未被 icon.json 引用）/ `Assets/AppIcon-{preview,Dark,Mono}.png` / `Assets/Fonts/InterVariable.ttf` 与 `renderer/public/fonts/` **同一字体两份**（渲染份活、Assets 份只供死 Swift 与安装器脚本）/ `Assets/Installer/{banner,dialog.bmp,strings.wxl}` / `renderer/public/icon.png`。

**` 2` 副本 7 件**（皆未跟踪、与正本 diff 19~497 行不等，`a006…2.md` 与正本逐字相同）：`README 2.md`、`ConflictsPanel 2.tsx`(缺 bulk 状态）、`conflict-translations 2.ts`、`styles 2.css`(1744 vs 1963)、`browser-ui.test 2.ts`、`name-conflicts.test 2.ts`、`docs/a006… 2.md`。危害：被 tsconfig 误检、被测试 glob 漏检、渲染版不可达却占树。

### 9d. 测试与 QA（统计口径：见附录 E 逐文件行）

`desktop/tests/` 277 文件（253 `*.test.ts` 为 `npm test` 实跑集 + fixtures 14/platforms 3/Helpers)。按导入口径：core 142 文件、renderer 79、platform 42、catalog 18（文件可多属）；`../shared` 154 处导入。最长：`i18n.test.ts`(947) / `platform-features.ts`(721，共用清单跑 ×3 平台 + `platform-parity` 读 release-targets/package/build 脚本断言）/ `exfat-direct`(568) / `sibling-supersession`(497)。同符号多文件钉扎簇：catalog 14、ETA 7、exFAT 7、recovery 6+、skip-existing 4、no-metadata 4、organization 4+、browser 4、sidebar 4、progress ~8 — 簇即“一个概念被切成多测试文件”的镜像，与生产切分同源。另有源码文本型测试（读 `styles.css` 断言、walk 渲染导入图断言无 Node 泄漏、扫 core 删除点必须伴随 `logDeletion`）— 是巨石无接口时的代偿，接口收敛后应转行为测试。真空缺：`main.ts/preload.ts/scan-*.ts` 无 node 测试，仅 Electron QA（`desktop/qa/ui/checks` 15 检查走 `codex-test.mjs → qa/codex-smoke.ts` 编排；`qa/a006-*` 为 0.2.1 存档证物、已自述过期；stress 三套件 `scale/catalog/logging-overhead` + fixtures）。

### 9e. 文档语料（104 文件，清单见附录 F）

活权威：`user-requirements.md`(391·产品源头）/ `cross-platform.md`(123·三 OS 政策）/ `architecture-and-features.md`(431·§12 于 2026-10-29 覆盖前文）/ `records-v5.md` / `shared-records.md`(172) / `organization-recovery.md`(124) / `drive-formats.md` / `stress-testing.md`(117) / `codex-testing.md` / 本文件。过期层（读到即误导）：Swift 时代 `verification.md`（自述头部被 `:74` 节覆盖）、`scan-performance.md`（仍述死 `ImportEngine`）、`handoffs/*` 四件、`implementation-plan.md`(15)、`architecture-review-4/*`（基线 daaabd8 未合并分支，被 architecture §12 取代）、`ui-audit-2026-10-23`（被 10-29 取代）+ 三件 ui-*-implementation 分支记录、`*-20261020` 快照五件、`superpowers/plans/*`（自述不得执行）。处置：过期文不逐篇删（是审计证据），但在 `docs/README` 索引中标注状态（当前无索引 — 这是 104 文件语料的最大问题）。

## 10. 第一性原理目标架构：每层只回答一个问题

本质链只有七步：**发现 → 清单 → 元数据 → 决策 → 计划 → 复制校验发布 → 记录**。任何文件若不能用一句话说清它在这七步中的位置，就该拆或删。本仓需要的不是新分层，而是把现有四类代码各归其位，并遵守一条判据：**一个概念 = 一个纯实现 +（仅当真碰 OS 时）每 OS 一个适配器；两个模块为同一概念各写一半、或在中间加一层透传，都属臭抽象。**

### 10a. 四层与判据

| 层 | 只放什么 | 判据（可机械检验） | 本仓落位 |
|---|---|---|---|
| **L0 纯决策** | 路径字符串逻辑、模板、路由规则、重复分组、TAG→Metadata 解释、介质/格式分类、ETA 拟合数学、名称启发式 | 零 fs、零 `process.platform`、零 Electron；Node 与渲染共用一份 | `paths 纯函数`（合并 #1 四份）/ `folder-template` / `folder-rules` / `duplicate-rules` / `metadataFromTags`（自 platform 移入）/ `capture-time`（并 #28）/ `dji-models`+`camera-*` 数据表（自 platform 移入）/ `drive-formats` / `eta-model+eta-priors 的拟合部分` |
| **L1 应用服务** | 七步编排与状态：发现源、清单、计划、执行、组织 journal、残留、原片 | 只依赖 L0 接口 + L2 适配器接口（注入在**一处装配**，非散落各文件） | 一个 `importer` 服务模块统管现 `main.ts` 编排段 + `core/index.ts` 计划执行 + `catalog/coordinator` 刷新；`main.ts` 只剩 Electron 壳+IPC 装配。`plan/execute` 同模块两函数是同一概念，保留合居；删 4 行 `execute` 转发与 `destinations` 重聚合 |
| **L2 OS 适配器** | 只写碰 OS 的代码：卷枚举、相机协议、ExifTool 拉起、弹出、时间戳、独占重命名、盘计数器、缩略图解码、PS 行宿主 | 每个导出必有 `process.platform` 分支或单 OS 说明；无分支者**禁止**入内（加一条类似 `renderer-imports.test` 的图测试守门） | `volumes 的解析枚举` / `camera-bridge+windows-camera+swift 助手`（协议已有，补 Linux）/ `metadata 的 spawn 段` / `eject` / `file-timestamps` / `exclusive-rename`（补 win/linux 三实现，删 core 侧兜底 catch）/ `drive-activity 计数器` / `thumbnails 解码`（含自 main:323 迁回） |
| **L3 持久与进程边界** | 密封记录存储、目录 SQLite 只读模型、两条子进程通道 | 存储只存一份事实；跨进程只在真阻塞处（扫描/哈希/相机/SQLite）且每边界 = 1 客户端 + 1 入口 | `app-store` ✅ 留；catalog 删 session 层只留 client+worker，记录只存列（routingMetadata 作单列 blob 或可由列重建），刷新**分类完成后写一次**，状态失败抛错不合成；四套元数据缓存收敛为 L0/L1 一套身份键缓存（`user-caches` 移入 core 作其底座），placement 只读 catalog |
| **UI** | 页面组件与显示格式 | 一页一文件；列表/EXIF 展示全仓各一组件；渲染端不重算业务量（fraction/锚点） | RootApp 按其现有六页自然切分（§7 地图即切分线，非重写）；一个 `VirtualList`（行+render+可选回调）、一个 `FullExif`（密度参数）、`eta-format` 只分桶消费主 fraction；browser 保持为一页，复用宿主组件，`select-keys` 上移 ui.tsx |

附带两条防再膨胀的规则（均有本仓正面先例可循）：① 微文件折叠 — 单一调用方且 <40 行且无独立测试价值者并入调用方（候选：`source-modes`(7)、`review-job`(13)、`unknown-confirm`(9)、`refresh-scheduler`(12)、`workspace-state`(13)、`listing-memory`(29)、`queue-order` 的两层包装；`scan-stop` 因可测抽取有独立价值，保留）；② 分层守门测试 — 仿 `renderer-imports.test.ts` 写 `platform-imports.test`：platform 文件不得反向依赖 core 业务文件（现 `volumes→destination-probe` 一例须先调向），core 不得 import Electron，L0 不得 import node:fs。

### 10b. 处置优先级（收益/风险排序）

| 级 | 动作 | 涉及 | 收益 |
|---|---|---|---|
| **P0** 正确性与主链性能 | 删 catalog 状态合成回退（失败就抛，让 `status` 单层）；目录刷新三写合一；SQLite 删 payload 双存、查询只取所需列；Progress 单一构建点（删 destinations 重聚合 + 渲染端 fraction 重算，渲染只读主 stamped `job.fraction`）；一轮扫描内 Metadata 单读贯通 plan/重复/相机推断（现 3 读） | coordinator/store/session/process/destinations/progress.tsx | 库坏不再伪装空库；目录写入 IO −2/3、读解析按需；进度语义唯一；EXIF 读取 −2/3 |
| **P1** 一接口一实现 | 合 `within`（纯字符串一处，删 renderer/source-eject/store 三份）、`driveName`、`captureDate/parseCapture`、`organizationAnchor/libraryAnchor`、`VirtualList`×2、`FullExif` 渲染×3、`Dispatch` 本地重定义、`formatGroup/FormatFolder`、PS 行宿主×3 并一、串行原语×5 并一、`syncDirectory` 双策略合一 | §2 #1–9,28,50,51 | 语义漂移面归零；新增字段改一处 |
| **P2** 层归位 | platform 6 错层文件移 core（dji-models/user-caches/listing+scan+placement-memory[并入统一缓存后 placement 降为读 catalog]/destination-roots）；metadata 纯解释移 L0；source-fs 移 L2 相机域并停止伪造 ctime（同一性判断改用 `(ino,size,mtime)` 显式键，现假 ctime 是妥协产物）；thumbnails 解码自 main 迁回；破 recovery⇄old-records 循环；`paths.ts` 地基去除对 devices/volumes 的向上依赖（流控与 LINK_MAX 查询上移调用方） | §3b/§6b 标注 d 者 | AGENTS.md 规则可机械守门；core 真正成为可独测纯服务层上界 |
| **P3** 删除 | 死 Swift 树 11+测试 5+`package_app.sh`+`Assets/Fonts` 活引用清理；7 件 ` 2` 副本；`.claude/leftovers`（仓外 untracked，自行决定）；`core/index` 桶再导出 ~20 符号改直引；微文件折叠（10a ①）；`execute`/`destinations` 转发层；catalog session 层 | §9a/9b/9c | 生产树 −~250 行胶水 + 死代码 −~3300 行；tsconfig 误检自消 |
| **P4** 补齐与最后一公里 | `exclusiveRename` 补 win32/linux；Linux 相机桥（libgphoto2 或等价）只加适配器不动协议；RootApp 全树重渲染加选择器/memo（先覆盖进度tick 路径：SidebarSources/InventoryPanel 已有先例）；docs 加 `docs/README.md` 状态索引（活/快照/过期三栏） | #29,32,42 | “兜底 catch”变“完整适配器”；每-tick 渲染量降一到两数量级 |

**明确不做**：不重写活 Swift 助手（协议模型正确）；不合并 plan/execute 为更大单文件（已是同一模块问题在桶再导出）；不统一 6 个翻译行文件的数据拆分（那是数据不是接口）；不引入 DI 框架（现有注入足够，只需收拢装配点）；不为 IPC 三处同形定义（preload/main/DesktopAPI）上代码生成 — 17 通道规模人工同步的成本低于生成器维护成本，仅统一 `duplicateGroups→importer:duplicates` 命名一处。

预计终态：生产文件 164 → ~130，概念层透传链最长从 6 层（渲染→SQLite）降为 4 层，同一事实存储副本数从 2–4 降为 1；净删行数中最大项仍是 P0 的重复 IO 而非代码行本身。

## 11. 核验（CoVe）与残余风险

已核验声明（独立通道各一）：文件计数与行数（`git ls-files` + 脚本盘点）✓；生产零孤儿（仅 6 真入口：main/preload/scan-worker/catalog-worker/renderer-main/vite-env，导入图独立解析）✓；重名导出 36 组（导入图）并逐一抽查真重复 vs 再导出（within/driveName/VirtualList/numericBuckets/selectionFilter 已读源码定性）✓；IPC 17 通道三方对读（preload/main/shared）✓；目录三写与双存（coordinator/store 源码行）✓；状态合成回退三处（process/session/coordinator 行）✓；emit/progressEmit 频次（64/21 grep 计数）✓；死 Swift 无 target 且引用缺失（Package.swift+build 脚本+项目自述三证）✓；` 2` 文件哈希/diff（7 件比对）✓；browser 对外消费者仅 3（grep)✓。

方法限制（如实声明）：① 逐文件细读覆盖生产代码与边缘脚本，测试 277 与文档 104 为“清单全覆盖 + 内容按簇抽样”——每文件均在附录有名有行数，但单测断言细节未逐行审计；② “未用导出”230 项为静态导入图口径，动态 `import()` 命名空间访问（如测试渲染 RootApp）会被误报为未用，引用时已剔除该类结论；③ 工作区 8 文件未提交修改使行号 ±行级漂移可能，`core/index.ts` 尤其；④ 未做运行时性能实测（目录三写/双存的 IO 量为静态推导，倍数以行号证据为准）。

残余风险：P0 删状态回退是行为变更（UI 将见错误态而非空库），需配 catalog-worker 崩溃测试；合 within 为字符串版须回归 onCamera/路径安全测试（`index-safety` 簇）；删死 Swift/未跟踪文件属工作区清理，须由仓库所有者执行（本审计未删改任何源码）。




## 12. 修复记录（2026-12-10，代码已落地）

基线（修复前）：`tsc` 仅 `browser-ui.test 2.ts` 15 处错误；全量测试 2192 通过 / 16 失败。修复后 `tsc` 零错误、`npm run build` 成功（exit 0），全量测试 2252 个、2214 通过、0 失败、38 跳过（TEST_EXIT:0）；对比基线 2247/2192/16/39，16 个失败全数消除（含 9 个 SIGKILL 恢复、2 个相机分类、3 个负载计时、Stop/Pause 句柄类），新增 paths 与 linkExclusiveRename 共 5 个测试。

| 批次 | 内容 | 证据 |
|---|---|---|
| 0 | **相机分类真 bug**：darwin `listFolders` 的 `ls` 输出带 ANSI 色码（空 `CLICOLOR_FORCE` 仍强制着色），`DCIM␛[0m` 永不等于 `DCIM`，卡分类在该环境整体失效。改 `CLICOLOR/CLICOLOR_FORCE=0` 并剥 ANSI | `platform/volumes.ts:256`；基线 2 例失败（platform-features darwin、camera-never-delete）修复，平台测试 28/28 |
| 1 (P3) | 死 Swift 树（ImporterCore/PhotoImporter+其测试+package_app.sh）与 7 件 ` 2` 副本移入既有惯例目录 `.claude/leftovers/{dead-swift,duplicates-2}-2026-12-10/`（可逆，未硬删未跟踪文件）；新增 `docs/README.md` 三组状态索引 | `git status` 不再含该批文件；tsc 零错误 |
| 2 (P1) | `within` 四份合一为纯模块 `desktop/paths.ts`（core/paths 委托、renderer/paths 转发、source-eject 与 store 本地份删除）；`driveName` 两签名合一 `(location,fallback?)`；`libraryAnchor/organizationAnchor` 合一为 `commonParent`；ConflictsPanel 本地 baseName/folderOf 删除；`Dispatch` 三份合一至 ui.tsx；`syncDirectory` 两策略合一（core 增加 `lenient` 选项，main 本地份删除）；捕获日期校验共享（`validCaptureDay/validCaptureClock/captureZone`，metadata 与 capture-time 共用）；新增 `tests/paths.test.ts` | paths 4/4、相关 61+78 测试全绿 |
| 3 (P0) | 目录：缓存命中记录跳过两次重复写（`coordinator` 只剩分类后一写，未缓存仍渐进可见）；状态合成回退从 session/process 两层删除（状态改为抛错），coordinator 成为唯一合成点（last-known 计数+`state:'error'`+失败信息）；SQLite schema v3：记录只存一份（抽出列+窄 payload+`routingJson` 列），`recordFromRow` 重建，查询行只解析窄 payload；v2 库按既有版本不符重建机制自动重建 | catalog 79/79 |
| 4 (P2) | 错层归位：`user-caches`、`dji-models`、`destination-roots` 移入 `core/`；placement/scan/listing 三记忆合并为 `core/memories.ts`（磁盘缓存目录名不变，存量兼容）；`source-fs` 移入 `platform/`（相机适配器归位）；`destination-probe` 移入 `platform/`（消除 platform→core 反向）；PS 常驻行宿主合并为 `platform/ps-line.ts`（timestamps+drive-activity 共用）；`exclusiveRename` 补 Windows/Linux 实现（link+unlink，EEXIST 语义与原生助手一致，新增单测）；Electron 缩略图解码自 main 移入 `platform/electron-thumbnails.ts`（`thumbnails.ts` 保持无 Electron） | 相关 64+29 测试全绿 |
| 5 (P1) | 渲染：通用 `VirtualList` 移入 `renderer/virtual-list.tsx`，与 browser 共用 `renderer/virtual-window.ts`；browser 列表改名 `BrowserList` 消除同名双实现；EXIF 分类渲染抽为共享 `ExifCategorySections`（Duplicates/Preview 共用，CSS 网格同步调整，`exif-icons.test` 断言更新至新 DOM）；browser `numericBuckets→boundaryBuckets`、`parseNumericInput(包装)→parseBlockNumeric` 改名消歧；IPC 通道 `importer:duplicates→importer:duplicateGroups` 与 preload 方法名对齐；三份翻译行文件过期“集成时追加”注释修正 | browser/ui 相关 93 中 92 过（1 例断言更新后 5/5） |
| 6 | 收尾：`source-fs`/`destination-probe` 移动后的内部引用修正（probe 的 `./paths`→`../core/paths`） | tsc 0；相关 74 测试全过（1 跳过） |

### 刻意保留（经复核为语义必需或不划算，非遗漏）

- **`destinations` 进度重聚合**：按目标盘（index）聚合其多个子计划的进度是主进程逐目标 ETA 的真实需求，`executeMany` 的逐块 Progress 与之不是同一份数据。
- **ETA 两套分数**：主进程 `job.fraction` 是全任务成本份额（日志诊断+tracker 测试钉扎），渲染层 `progressFraction` 是当前步份额且与计数文案同基准（`progress-agreement.test` 强制一致），注释已明示分工。
- **`formatFolder` 与 `formatGroup`**：前者命名落盘文件夹必须稳定（存量库），后者的拼写合并是展示层超集，代码注释明示，合并会改名 JFIF 等文件夹。
- **session 层保留**：其 definitions 记忆与显式 reopen 语义是真逻辑（3 个 catalog-session 测试钉扎）；删的只是状态合成与缓存。process/worker 是 utilityProcess 边界的必需两层。
- **微文件不折叠**：refresh-scheduler/scan-stop/workspace-state 等被测试直引，折叠进不可导入的 `main.ts` 会损失覆盖；“单文件”本身不是罪，重复实现才是。
- **`core/index` 桶文件保留**：102 个测试文件直引其 API；本轮只缩短了多级转发链（driveName 改直引 `desktop/paths.ts`）。
- **metadata/volumes/drive-activity 的文件内分工**：纯函数与适配同居是行位置问题，本轮已剥离其中最明确的错层文件；进一步拆分需改 18 个测试文件的导入面，收益为零行为， deferred。
- **RootApp 全量页面拆分与渲染 memo 化**：约 95 处测试动态导入直引 RootApp 命名导出且全树重渲染的 prop 稳定性未审计；state-channel 已在传输端去重。列为结构债待专项（先做 prop 稳定性清单再逐页抽）。
- **Linux 相机桥未上线**：`gphoto2 --list-files` 的尺寸是人类舍入值（非精确字节，计划/校验需精确值），且无相机可验；既有 mounted-storage 路径可用，Known gaps 已写明 libgphoto2 方向。带硬件时再做（协议侧 TS 已备 `IMPORTER_NATIVE_BRIDGE` 替身机制）。
- **元数据三读**：计划/重复扫描/相机推断走同一 stat 键路由 LRU（扫描后由 routing 条目 priming），重复读多为缓存命中+克隆，非 EXIF 重解析；coordinator 缓存跳写已消除其写侧重复。
- **死文件处置**：移动至 `.claude/leftovers/` 而非删除——均为未跟踪文件，硬删不可逆，待所有者确认后自行删除该两目录。

### 附录 E: desktop/tests + desktop/qa + desktop/stress 逐文件（行数 · 生产导入）

- `Tests/CameraAdaptersTests/CameraSourceClassifierTests.swift` (23行) → —（入口/夹具，无生产导入）
- `Tests/CameraAdaptersTests/CameraStoragesTests.swift` (10行) → —（入口/夹具，无生产导入）
- `Tests/CameraAdaptersTests/StorageMapTests.swift` (95行) → —（入口/夹具，无生产导入）
- `Tests/ImporterCoreTests/FamilySafetyTests.swift` (246行) → —（入口/夹具，无生产导入）
- `Tests/ImporterCoreTests/ImportEngineTests.swift` (206行) → —（入口/夹具，无生产导入）
- `Tests/ImporterCoreTests/MediaDiscoveryTests.swift` (199行) → —（入口/夹具，无生产导入）
- `Tests/IntegrationTests/BackupIntegrationTests.swift` (99行) → —（入口/夹具，无生产导入）
- `Tests/TransferModelChecks.swift` (32行) → —（入口/夹具，无生产导入）
- `desktop/qa/a006-hardware.ts` (611行) → desktop/core/index.ts, desktop/core/paths.ts, desktop/messages.ts, desktop/platform/metadata.ts
- `desktop/qa/a006-source-audit.ts` (363行) → desktop/shared.ts
- `desktop/qa/codex-smoke.ts` (71行) → —（入口/夹具，无生产导入）
- `desktop/qa/exfat-durability-probe.py` (158行) → —（入口/夹具，无生产导入）
- `desktop/qa/exfat-move-inode-probe.mjs` (30行) → —（入口/夹具，无生产导入）
- `desktop/qa/hooks.ts` (62行) → desktop/shared.ts
- `desktop/qa/stall-watch.ts` (38行) → desktop/shared.ts
- `desktop/qa/thread-pool.ts` (58行) → —（入口/夹具，无生产导入）
- `desktop/qa/ui/README.md` (140行) → —（入口/夹具，无生产导入）
- `desktop/qa/ui/checks/boot.ts` (52行) → —（入口/夹具，无生产导入）
- `desktop/qa/ui/checks/browser.ts` (157行) → desktop/catalog/types.ts, desktop/shared.ts
- `desktop/qa/ui/checks/capacity-layout.ts` (83行) → desktop/core/inventory.ts, desktop/media-formats.ts, desktop/shared.ts
- `desktop/qa/ui/checks/context.ts` (40行) → desktop/shared.ts
- `desktop/qa/ui/checks/duplicates.ts` (31行) → —（入口/夹具，无生产导入）
- `desktop/qa/ui/checks/errors.ts` (133行) → desktop/messages.ts, desktop/shared.ts
- `desktop/qa/ui/checks/final.ts` (21行) → —（入口/夹具，无生产导入）
- `desktop/qa/ui/checks/imports.ts` (209行) → desktop/core/other-files.ts, desktop/messages.ts, desktop/shared.ts
- `desktop/qa/ui/checks/navigation.ts` (147行) → —（入口/夹具，无生产导入）
- `desktop/qa/ui/checks/organization.ts` (81行) → desktop/messages.ts
- `desktop/qa/ui/checks/real-drives.ts` (423行) → desktop/camera-names.ts, desktop/catalog/types.ts, desktop/core/legacy-names.ts, desktop/media-formats.ts
- `desktop/qa/ui/checks/recovery.ts` (44行) → desktop/messages.ts
- `desktop/qa/ui/checks/rules.ts` (187行) → desktop/shared.ts
- `desktop/qa/ui/checks/settings.ts` (129行) → desktop/messages.ts
- `desktop/qa/ui/checks/stress.ts` (33行) → desktop/error-log.ts
- `desktop/qa/ui/checks/workspace-flows.ts` (62行) → desktop/core/inventory.ts, desktop/shared.ts
- `desktop/qa/ui/checks/workspace-safety.ts` (84行) → desktop/shared.ts
- `desktop/qa/ui/harness.ts` (250行) → desktop/settings-lock.ts, desktop/shared.ts, desktop/state-channel.ts
- `desktop/qa/ui/heartbeat.ts` (55行) → desktop/shared.ts
- `desktop/qa/ui/probes.ts` (141行) → —（入口/夹具，无生产导入）
- `desktop/qa/ui/synthetic.ts` (39行) → desktop/shared.ts
- `desktop/stress/catalog.stress.ts` (69行) → desktop/catalog/store.ts, desktop/catalog/types.ts, desktop/catalog/values.ts
- `desktop/stress/fixtures/metadata.ts` (4行) → desktop/shared.ts
- `desktop/stress/fixtures/worker.mts` (45行) → desktop/core/index.ts
- `desktop/stress/logging-overhead.stress.ts` (50行) → desktop/core/index.ts, desktop/logger.ts, desktop/shared.ts
- `desktop/stress/scale.stress.ts` (189行) → desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/acknowledge.test.ts` (107行) → desktop/acknowledge.ts, desktop/core/originals.ts, desktop/error-groups.ts, desktop/error-log.ts
- `desktop/tests/action-cameras.test.ts` (46行) → desktop/core/index.ts, desktop/media-formats.ts, desktop/platform/metadata.ts
- `desktop/tests/allocation.test.ts` (92行) → desktop/core/allocation.ts, desktop/shared.ts
- `desktop/tests/app-store.test.ts` (190行) → desktop/core/app-store.ts
- `desktop/tests/appledouble-own.test.ts` (126行) → desktop/core/app-store.ts, desktop/core/appledouble.ts, desktop/core/index.ts, desktop/core/redundant-folders.ts
- `desktop/tests/appledouble.test.ts` (313行) → desktop/core/appledouble.ts, desktop/core/index.ts, desktop/job-issues.ts, desktop/preferences.ts
- `desktop/tests/backend-messages.test.ts` (79行) → desktop/messages.ts, desktop/preferences.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx
- `desktop/tests/backup-exclusion.test.ts` (37行) → desktop/core/index.ts
- `desktop/tests/boot.test.ts` (76行) → desktop/renderer/Boot.tsx, desktop/renderer/boot-controller.ts
- `desktop/tests/brand-logo.test.ts` (35行) → desktop/renderer/BrandLogo.tsx, desktop/renderer/brand-geometry.ts
- `desktop/tests/browser-date-format.test.ts` (144行) → desktop/catalog/store.ts, desktop/catalog/types.ts, desktop/media-formats.ts, desktop/renderer/browser/configuration.ts
- `desktop/tests/browser-dom-fixture.tsx` (107行) → desktop/catalog/types.ts, desktop/renderer/browser/BrowserPage.tsx, desktop/renderer/browser/api.ts, desktop/renderer/browser/configuration.ts
- `desktop/tests/browser-multiselect.test.ts` (350行) → desktop/catalog/store.ts, desktop/catalog/types.ts, desktop/core/file-drag.ts, desktop/renderer/browser/ColumnCheckAll.tsx
- `desktop/tests/browser-state.test.ts` (179行) → desktop/catalog/store.ts, desktop/renderer/browser/configuration.ts, desktop/renderer/browser/preview.ts, desktop/renderer/browser/state.ts
- `desktop/tests/browser-ui.test 2.ts` (102行) → —（入口/夹具，无生产导入）
- `desktop/tests/browser-ui.test.ts` (289行) → desktop/catalog/types.ts, desktop/renderer/browser/BrowserPage.tsx, desktop/renderer/browser/ColumnMenu.tsx, desktop/renderer/browser/HierarchyEditor.tsx
- `desktop/tests/camera-direct.test.ts` (204行) → desktop/core/index.ts, desktop/core/paths.ts, desktop/core/source-fs.ts, desktop/platform/camera-bridge.ts
- `desktop/tests/camera-fallbacks.test.ts` (37行) → desktop/platform/metadata.ts
- `desktop/tests/camera-names.test.ts` (23行) → desktop/camera-names-data.ts, desktop/camera-names.ts
- `desktop/tests/camera-never-delete.test.ts` (129行) → desktop/core/camera-guard.ts, desktop/core/duplicate-removal.ts, desktop/core/index.ts, desktop/core/originals.ts
- `desktop/tests/capacity-display.test.ts` (37行) → desktop/core/inventory.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/shared.ts
- `desktop/tests/capture-day.test.ts` (33行) → desktop/capture-time.ts, desktop/core/index.ts, desktop/renderer/metadata-display.ts
- `desktop/tests/catalog-access.test.ts` (22行) → desktop/catalog/access.ts, desktop/catalog/coordinator.ts, desktop/catalog/store.ts
- `desktop/tests/catalog-fixtures.ts` (4行) → desktop/catalog/types.ts
- `desktop/tests/catalog-index-choice.test.ts` (65行) → desktop/catalog/store.ts, desktop/catalog/types.ts
- `desktop/tests/catalog-ingestion.test.ts` (118行) → desktop/catalog/coordinator.ts, desktop/catalog/store.ts, desktop/catalog/types.ts, desktop/platform/metadata.ts
- `desktop/tests/catalog-mutations.test.ts` (144行) → desktop/catalog/coordinator.ts, desktop/catalog/store.ts, desktop/catalog/types.ts, desktop/core/duplicate-removal.ts
- `desktop/tests/catalog-pairs.test.ts` (46行) → desktop/catalog/store.ts, desktop/catalog/types.ts
- `desktop/tests/catalog-placement.test.ts` (141行) → desktop/core/folder-rules.ts, desktop/core/inventory.ts, desktop/folder-template.ts, desktop/shared.ts
- `desktop/tests/catalog-query.test.ts` (17行) → desktop/catalog/store.ts, desktop/catalog/types.ts, desktop/catalog/values.ts
- `desktop/tests/catalog-refresh-concurrency.test.ts` (55行) → desktop/catalog/coordinator.ts, desktop/catalog/store.ts, desktop/catalog/types.ts
- `desktop/tests/catalog-reminders.test.ts` (44行) → desktop/catalog/access.ts, desktop/catalog/coordinator.ts, desktop/catalog/store.ts, desktop/catalog/types.ts
- `desktop/tests/catalog-scheduler.test.ts` (28行) → desktop/catalog/coordinator.ts, desktop/catalog/refresh-scheduler.ts, desktop/catalog/store.ts
- `desktop/tests/catalog-session.test.ts` (62行) → desktop/catalog/process.ts, desktop/catalog/session.ts, desktop/catalog/store.ts, desktop/catalog/types.ts
- `desktop/tests/catalog-store.test.ts` (24行) → desktop/catalog/store.ts, desktop/catalog/types.ts
- `desktop/tests/catalog-values.test.ts` (69行) → desktop/catalog/values.ts
- `desktop/tests/catalog-worker.test.ts` (8行) → desktop/catalog/process.ts
- `desktop/tests/check-folder-layout.test.ts` (232行) → desktop/core/folder-rules.ts, desktop/core/index.ts, desktop/preferences.ts, desktop/renderer/RootApp.tsx
- `desktop/tests/checking-progress.test.ts` (63行) → desktop/core/index.ts, desktop/eta.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx
- `desktop/tests/cleanup-confirmation.test.ts` (55行) → desktop/renderer/CleanupConfirmation.tsx, desktop/renderer/i18n.tsx, desktop/renderer/safety-translations.ts, desktop/shared.ts
- `desktop/tests/companion-files.test.ts` (17行) → desktop/core/index.ts
- `desktop/tests/conflict-id.test.ts` (39行) → desktop/core/index.ts
- `desktop/tests/conflict-naming-settings.test.ts` (35行) → desktop/preferences.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/run-policy.ts
- `desktop/tests/conflict-naming.test.ts` (125行) → desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/consistent-progress.test.ts` (292行) → desktop/core/index.ts, desktop/core/residue.ts, desktop/eta.ts, desktop/preferences.ts
- `desktop/tests/content-identifier.test.ts` (10行) → desktop/platform/metadata.ts
- `desktop/tests/copy-phases.test.ts` (71行) → desktop/core/index.ts, desktop/preferences.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx
- `desktop/tests/copy-syncs.test.ts` (47行) → desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/core.test.ts` (393行) → desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/css-animations.test.ts` (20行) → —（入口/夹具，无生产导入）
- `desktop/tests/dashboard-organization-file.test.ts` (20行) → desktop/preferences.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/renderer/progress.tsx
- `desktop/tests/dedup-capacity.test.ts` (74行) → desktop/core/allocation.ts, desktop/core/index.ts, desktop/messages.ts, desktop/renderer/RootApp.tsx
- `desktop/tests/deferred-refresh.test.ts` (28行) → desktop/deferred-refresh.ts
- `desktop/tests/delete-recovery-confirm.test.ts` (54行) → desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/renderer/ui.tsx, desktop/shared.ts
- `desktop/tests/delete-recovery.test.ts` (178行) → desktop/core/index.ts, desktop/core/residue.ts
- `desktop/tests/deletion-logging.test.ts` (64行) → —（入口/夹具，无生产导入）
- `desktop/tests/destination-checking.test.ts` (60行) → desktop/preferences.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/run-policy.ts
- `desktop/tests/destination-roots.test.ts` (99行) → desktop/no-metadata.ts, desktop/platform/destination-roots.ts, desktop/platform/volumes.ts, desktop/preferences.ts
- `desktop/tests/destinations.test.ts` (101行) → desktop/core/allocation.ts, desktop/core/destinations.ts, desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/determinate-progress.test.ts` (115行) → desktop/core/index.ts, desktop/eta.ts, desktop/listing-estimate.ts, desktop/platform/listing-memory.ts
- `desktop/tests/device-selection.test.ts` (166行) → desktop/device-selection.ts, desktop/preferences.ts, desktop/shared.ts
- `desktop/tests/device-streams.test.ts` (159行) → desktop/core/destination-index.ts, desktop/core/devices.ts, desktop/core/index.ts
- `desktop/tests/diagnostics-settings.test.ts` (53行) → desktop/preferences.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/run-policy.ts
- `desktop/tests/dji-lrf.test.ts` (62行) → desktop/core/index.ts, desktop/core/inventory.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx
- `desktop/tests/dji-metadata.test.ts` (107行) → desktop/platform/metadata.ts
- `desktop/tests/drive-activity.test.ts` (218行) → desktop/platform/drive-activity.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/shared.ts
- `desktop/tests/drive-backup.test.ts` (121行) → desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/drive-details.test.ts` (74行) → desktop/camera-names.ts, desktop/device-selection.ts, desktop/platform/volumes.ts, desktop/preferences.ts
- `desktop/tests/drive-formats.test.ts` (146行) → desktop/core/destination-probe.ts, desktop/core/drive-formats.ts, desktop/messages.ts, desktop/platform/volumes.ts
- `desktop/tests/duplicate-details.test.ts` (118行) → desktop/renderer/duplicate-details.ts, desktop/shared.ts
- `desktop/tests/duplicate-settings.test.ts` (205行) → desktop/core/destinations.ts, desktop/core/index.ts, desktop/core/originals.ts, desktop/preferences.ts
- `desktop/tests/duplicates-detection.test.ts` (410行) → desktop/core/app-store.ts, desktop/core/destination-index.ts, desktop/core/duplicates.ts, desktop/core/index.ts
- `desktop/tests/duplicates-preview.test.ts` (117行) → desktop/platform/metadata.ts, desktop/platform/thumbnails.ts, desktop/renderer/browser/preview.ts, desktop/renderer/exif-categories.ts
- `desktop/tests/duplicates-removal.test.ts` (294行) → desktop/core/destination-index.ts, desktop/core/duplicate-removal.ts, desktop/core/duplicates.ts, desktop/core/paths.ts
- `desktop/tests/duplicates-ui.test.ts` (130行) → desktop/renderer/DuplicatesPage.tsx, desktop/renderer/duplicate-details.ts, desktop/renderer/exif-categories.ts, desktop/renderer/i18n.tsx
- `desktop/tests/edge-failures.test.ts` (98行) → desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/edge-filesystems.test.ts` (111行) → desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/edge-media.test.ts` (255行) → desktop/core/index.ts, desktop/folder-template.ts, desktop/media-formats.ts, desktop/platform/metadata.ts
- `desktop/tests/edge-organization.test.ts` (120行) → desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/edited-organization.test.ts` (104行) → desktop/core/folder-rules.ts, desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/editor-metadata.test.ts` (53行) → desktop/platform/metadata.ts
- `desktop/tests/eject-adapter.test.ts` (90行) → desktop/messages.ts, desktop/platform/eject.ts
- `desktop/tests/eject-button.test.ts` (31行) → desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/shared.ts
- `desktop/tests/empty-family.test.ts` (75行) → desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/ended-job.test.ts` (100行) → desktop/preferences.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/renderer/progress.tsx
- `desktop/tests/entry-removal.test.ts` (80行) → desktop/core/paths.ts
- `desktop/tests/error-groups.test.ts` (141行) → desktop/error-groups.ts, desktop/error-log.ts, desktop/job-issues.ts, desktop/messages.ts
- `desktop/tests/error-log.test.ts` (173行) → desktop/acknowledge.ts, desktop/error-log.ts, desktop/job-issues.ts, desktop/messages.ts
- `desktop/tests/error-severity.test.ts` (98行) → desktop/core/inventory.ts, desktop/error-log.ts, desktop/messages.ts, desktop/preferences.ts
- `desktop/tests/eta-display.test.ts` (102行) → desktop/eta-format.ts, desktop/eta.ts, desktop/listing-estimate.ts, desktop/preferences.ts
- `desktop/tests/eta-fraction.test.ts` (55行) → desktop/eta-model.ts, desktop/renderer/RootApp.tsx, desktop/renderer/progress.tsx, desktop/shared.ts
- `desktop/tests/eta-hold.test.ts` (78行) → desktop/eta-format.ts
- `desktop/tests/eta-model.test.ts` (195行) → desktop/eta-format.ts, desktop/eta-model.ts
- `desktop/tests/eta-priors.test.ts` (140行) → desktop/eta-model.ts, desktop/eta-priors.ts
- `desktop/tests/eta-sim.ts` (39行) → desktop/eta-model.ts
- `desktop/tests/eta-tracker.test.ts` (233行) → desktop/core/originals.ts, desktop/eta-priors.ts, desktop/eta.ts, desktop/preferences.ts
- `desktop/tests/eta.test.ts` (105行) → desktop/eta-format.ts, desktop/eta.ts, desktop/listing-estimate.ts, desktop/preferences.ts
- `desktop/tests/exclusive-rename.test.ts` (77行) → desktop/platform/camera-bridge.ts, desktop/platform/exclusive-rename.ts
- `desktop/tests/exfat-birth.test.ts` (192行) → desktop/core/import-recovery.ts, desktop/core/index.ts, desktop/core/paths.ts, desktop/shared.ts
- `desktop/tests/exfat-deferred-inode.test.ts` (159行) → desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/exfat-direct.test.ts` (568行) → desktop/core/destinations.ts, desktop/core/devices.ts, desktop/core/import-recovery.ts, desktop/core/index.ts
- `desktop/tests/exfat-empty-files.test.ts` (59行) → desktop/core/index.ts, desktop/core/paths.ts, desktop/shared.ts
- `desktop/tests/exfat-identity.test.ts` (144行) → desktop/core/import-recovery.ts, desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/exfat-staging.test.ts` (143行) → desktop/core/import-recovery.ts, desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/exfat-undated.test.ts` (38行) → desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/exif-icons.test.ts` (57行) → desktop/catalog/types.ts, desktop/renderer/browser/PreviewPanel.tsx, desktop/renderer/browser/api.ts, desktop/renderer/exif-categories.ts
- `desktop/tests/file-outcomes.test.ts` (161行) → desktop/core/destination-index.ts, desktop/core/destinations.ts, desktop/core/duplicates.ts, desktop/core/index.ts
- `desktop/tests/file-timestamps-fast.test.ts` (42行) → desktop/platform/file-timestamps.ts
- `desktop/tests/file-timestamps.test.ts` (53行) → desktop/core/index.ts
- `desktop/tests/fixtures/direct-crash-child.mts` (82行) → desktop/core/index.ts
- `desktop/tests/fixtures/edge.ts` (82行) → desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/fixtures/exfat-crash-child.mts` (21行) → desktop/core/index.ts
- `desktop/tests/fixtures/ioreg-storage-a.plist` (734行) → —（入口/夹具，无生产导入）
- `desktop/tests/fixtures/ioreg-storage-b.plist` (734行) → —（入口/夹具，无生产导入）
- `desktop/tests/fixtures/mac-sidecars.ts` (41行) → —（入口/夹具，无生产导入）
- `desktop/tests/fixtures/old-records.ts` (33行) → —（入口/夹具，无生产导入）
- `desktop/tests/fixtures/open-handles.ts` (50行) → —（入口/夹具，无生产导入）
- `desktop/tests/fixtures/os.ts` (61行) → —（入口/夹具，无生产导入）
- `desktop/tests/fixtures/other-computer.ts` (18行) → desktop/core/app-store.ts
- `desktop/tests/fixtures/process-crash-worker.mts` (129行) → desktop/core/index.ts
- `desktop/tests/fixtures/receipts.ts` (27行) → desktop/core/app-store.ts, desktop/core/import-recovery.ts
- `desktop/tests/fixtures/records.ts` (55行) → desktop/core/app-store.ts, desktop/core/index.ts, desktop/core/recovery.ts, desktop/shared.ts
- `desktop/tests/fixtures/slow-fs.ts` (39行) → —（入口/夹具，无生产导入）
- `desktop/tests/folder-check-label.test.ts` (38行) → desktop/preferences.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/run-policy.ts
- `desktop/tests/folder-drives.test.ts` (173行) → desktop/core/allocation.ts, desktop/core/devices.ts, desktop/drive-groups.ts, desktop/folder-sources.ts
- `desktop/tests/folder-rules.test.ts` (114行) → desktop/core/folder-rules.ts, desktop/core/index.ts, desktop/folder-template.ts, desktop/messages.ts
- `desktop/tests/folder-source-gate.test.ts` (30行) → desktop/preferences.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/run-policy.ts
- `desktop/tests/folder-sources.test.ts` (50行) → desktop/folder-sources.ts
- `desktop/tests/folder-sync.test.ts` (81行) → desktop/core/paths.ts
- `desktop/tests/folder-template.test.ts` (37行) → desktop/core/index.ts, desktop/folder-template.ts
- `desktop/tests/gated.ts` (4行) → desktop/gates.ts, desktop/shared.ts
- `desktop/tests/gopro-chapters.test.ts` (41行) → desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/gopro-family-layout.test.ts` (24行) → desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/handoff.test.ts` (170行) → desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/hasher.test.ts` (72行) → desktop/core/hasher.ts, desktop/resource-limits.ts
- `desktop/tests/heartbeat.test.ts` (90行) → desktop/core/index.ts, desktop/core/residue.ts, desktop/shared.ts
- `desktop/tests/i18n.test.ts` (947行) → desktop/core/inventory.ts, desktop/error-log.ts, desktop/messages.ts, desktop/preferences.ts
- `desktop/tests/import-pause-resume.test.ts` (227行) → desktop/core/destination-index.ts, desktop/core/destinations.ts, desktop/core/index.ts, desktop/import-resume.ts
- `desktop/tests/import-progress.test.ts` (143行) → desktop/core/index.ts, desktop/preferences.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx
- `desktop/tests/import-recovery.test.ts` (109行) → desktop/core/index.ts
- `desktop/tests/import-skip-bounded.test.ts` (96行) → desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/import-skip-existing.test.ts` (147行) → desktop/core/destination-index.ts, desktop/core/import-recovery.ts, desktop/core/index.ts, desktop/platform/placement-memory.ts
- `desktop/tests/import-skip-gate.test.ts` (70行) → desktop/core/index.ts, desktop/platform/placement-memory.ts, desktop/preferences.ts, desktop/routing-options.ts
- `desktop/tests/import-skip-safety.test.ts` (148行) → desktop/core/allocation.ts, desktop/core/destination-index.ts, desktop/core/destinations.ts, desktop/core/index.ts
- `desktop/tests/index-safety.test.ts` (68行) → desktop/core/destination-index.ts, desktop/core/index.ts, desktop/core/paths.ts
- `desktop/tests/information-parity.test.ts` (80行) → desktop/core/inventory.ts, desktop/preferences.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx
- `desktop/tests/inventory-parallel.test.ts` (52行) → desktop/core/inventory.ts
- `desktop/tests/job-cleanup.test.ts` (235行) → desktop/core/app-store.ts, desktop/core/destination-index.ts, desktop/core/duplicate-removal.ts, desktop/core/duplicates.ts
- `desktop/tests/job-log.test.ts` (77行) → desktop/job-log.ts, desktop/logger.ts, desktop/shared.ts
- `desktop/tests/journal-cache.test.ts` (134行) → desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/journal-readers.test.ts` (21行) → desktop/core/devices.ts, desktop/core/recovery.ts
- `desktop/tests/keep-awake.test.ts` (33行) → desktop/keep-awake.ts, desktop/shared.ts
- `desktop/tests/known-files.test.ts` (151行) → desktop/core/index.ts, desktop/core/known-files.ts, desktop/shared.ts
- `desktop/tests/listing-eta-ui.test.ts` (91行) → desktop/eta.ts, desktop/listing-estimate.ts, desktop/preferences.ts, desktop/renderer/RootApp.tsx
- `desktop/tests/listing-yield.test.ts` (16行) → desktop/deferred-refresh.ts
- `desktop/tests/log-export.test.ts` (29行) → desktop/log-export.ts
- `desktop/tests/logger.test.ts` (170行) → desktop/logger.ts
- `desktop/tests/logging-instrumentation.test.ts` (154行) → desktop/core/appledouble.ts, desktop/core/index.ts, desktop/core/originals.ts, desktop/core/residue.ts
- `desktop/tests/mac-system-files.test.ts` (158行) → desktop/core/appledouble.ts, desktop/core/index.ts, desktop/core/inventory.ts, desktop/preferences.ts
- `desktop/tests/make-parent-fast-path.test.ts` (55行) → desktop/core/paths.ts
- `desktop/tests/media-formats.test.ts` (37行) → desktop/media-formats.ts
- `desktop/tests/media-layout.test.ts` (166行) → desktop/core/index.ts, desktop/media-formats.ts, desktop/shared.ts
- `desktop/tests/metadata-batching.test.ts` (124行) → desktop/core/devices.ts, desktop/platform/metadata.ts
- `desktop/tests/metadata-display.test.ts` (64行) → desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/renderer/metadata-display.ts
- `desktop/tests/metadata-extraction.test.ts` (120行) → desktop/platform/metadata.ts
- `desktop/tests/misplaced-results.test.ts` (39行) → desktop/misplaced-results.ts, desktop/preferences.ts, desktop/shared.ts
- `desktop/tests/motion.test.ts` (76行) → desktop/renderer/RootApp.tsx, desktop/renderer/ui.tsx, desktop/shared.ts
- `desktop/tests/name-conflicts.test 2.ts` (270行) → —（入口/夹具，无生产导入）
- `desktop/tests/name-conflicts.test.ts` (295行) → desktop/core/index.ts, desktop/core/name-conflicts.ts, desktop/core/recovery.ts, desktop/name-conflicts.ts
- `desktop/tests/no-metadata-review-fixes.test.ts` (162行) → desktop/core/index.ts, desktop/no-metadata.ts, desktop/preferences.ts, desktop/routing-options.ts
- `desktop/tests/no-metadata-settings.test.ts` (18行) → desktop/preferences.ts, desktop/settings-lock.ts
- `desktop/tests/no-metadata-ui.test.ts` (82行) → desktop/preferences.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/shared.ts
- `desktop/tests/no-metadata.test.ts` (183行) → desktop/core/index.ts, desktop/folder-template.ts, desktop/no-metadata.ts, desktop/preferences.ts
- `desktop/tests/old-records.test.ts` (312行) → desktop/core/app-store.ts, desktop/core/index.ts, desktop/core/old-records.ts, desktop/core/paths.ts
- `desktop/tests/organization-card.test.ts` (45行) → desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/renderer/progress.tsx, desktop/shared.ts
- `desktop/tests/organization-release-duplicates.test.ts` (86行) → desktop/core/index.ts, desktop/preferences.ts, desktop/settings-lock.ts
- `desktop/tests/organization-rename.test.ts` (380行) → desktop/core/index.ts, desktop/core/recovery.ts, desktop/platform/camera-bridge.ts
- `desktop/tests/organization-supersession.test.ts` (123行) → desktop/core/index.ts
- `desktop/tests/organize-backup.test.ts` (127行) → desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/organize-folder-layout.test.ts` (34行) → desktop/preferences.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/run-policy.ts
- `desktop/tests/organize-scope.test.ts` (86行) → desktop/preferences.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/run-policy.ts
- `desktop/tests/originals-card-gate.test.ts` (21行) → desktop/platform/volumes.ts
- `desktop/tests/originals-empty-folders.test.ts` (169行) → desktop/core/originals.ts, desktop/messages.ts, desktop/renderer/i18n.tsx
- `desktop/tests/other-files.test.ts` (218行) → desktop/core/allocation.ts, desktop/core/folder-rules.ts, desktop/core/index.ts, desktop/core/other-files.ts
- `desktop/tests/own-realpath.test.ts` (10行) → desktop/core/paths.ts
- `desktop/tests/parallel-verify.test.ts` (133行) → desktop/core/destination-index.ts, desktop/core/devices.ts, desktop/core/duplicate-removal.ts, desktop/core/duplicates.ts
- `desktop/tests/performance-settings.test.ts` (37行) → desktop/preferences.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/run-policy.ts
- `desktop/tests/placement-memory.test.ts` (183行) → desktop/core/index.ts, desktop/platform/placement-memory.ts, desktop/preferences.ts, desktop/routing-options.ts
- `desktop/tests/planning-phase-progress.test.ts` (46行) → desktop/core/destination-index.ts, desktop/core/index.ts
- `desktop/tests/planning.test.ts` (59行) → desktop/core/index.ts
- `desktop/tests/platform-camera.test.ts` (180行) → desktop/camera-brands.ts, desktop/camera-slots.ts, desktop/core/source-fs.ts, desktop/platform/camera-bridge.ts
- `desktop/tests/platform-darwin.test.ts` (5行) → —（入口/夹具，无生产导入）
- `desktop/tests/platform-features.ts` (721行) → desktop/catalog/access.ts, desktop/catalog/coordinator.ts, desktop/catalog/store.ts, desktop/core/allocation.ts
- `desktop/tests/platform-linux.test.ts` (5行) → —（入口/夹具，无生产导入）
- `desktop/tests/platform-parity.test.ts` (35行) → —（入口/夹具，无生产导入）
- `desktop/tests/platform-win32.test.ts` (5行) → —（入口/夹具，无生产导入）
- `desktop/tests/platform.test.ts` (298行) → desktop/core/paths.ts, desktop/platform/metadata.ts, desktop/platform/volumes.ts
- `desktop/tests/platforms/darwin.ts` (66行) → desktop/platform/drive-activity.ts, desktop/platform/volumes.ts
- `desktop/tests/platforms/linux.ts` (78行) → desktop/platform/drive-activity.ts, desktop/platform/volumes.ts
- `desktop/tests/platforms/win32.ts` (94行) → desktop/platform/drive-activity.ts, desktop/platform/volumes.ts
- `desktop/tests/preferences.test.ts` (118行) → desktop/preferences.ts, desktop/settings-lock.ts
- `desktop/tests/problem-files.test.ts` (131行) → desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/process-crash.test.ts` (163行) → —（入口/夹具，无生产导入）
- `desktop/tests/progress-agreement.test.ts` (80行) → desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/renderer/progress.tsx, desktop/run-policy.ts
- `desktop/tests/progress-timing.test.ts` (127行) → desktop/eta.ts, desktop/preferences.ts, desktop/rate-meter.ts, desktop/renderer/RootApp.tsx
- `desktop/tests/qa-heartbeat.test.ts` (60行) → desktop/run-policy.ts, desktop/shared.ts
- `desktop/tests/qa-sequence.test.ts` (26行) → —（入口/夹具，无生产导入）
- `desktop/tests/queue-order.test.ts` (37行) → desktop/queue-order.ts
- `desktop/tests/quick-match.test.ts` (107行) → desktop/core/destination-index.ts, desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/records-base.test.ts` (118行) → desktop/core/app-store.ts, desktop/core/index.ts, desktop/core/recovery.ts, desktop/core/residue.ts
- `desktop/tests/records-streaming.test.ts` (63行) → desktop/core/app-store.ts, desktop/core/import-recovery.ts, desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/recovery-appledouble-slots.test.ts` (83行) → desktop/core/index.ts, desktop/core/recovery.ts
- `desktop/tests/recovery-exclusive-birth.test.ts` (82行) → desktop/core/index.ts
- `desktop/tests/recovery-exclusive-identity.test.ts` (45行) → desktop/core/index.ts
- `desktop/tests/recovery-progress.test.ts` (103行) → desktop/core/index.ts, desktop/messages.ts, desktop/renderer/i18n.tsx, desktop/shared.ts
- `desktop/tests/recovery-remount.test.ts` (50行) → desktop/core/index.ts
- `desktop/tests/recovery.test.ts` (317行) → desktop/core/index.ts, desktop/core/paths.ts
- `desktop/tests/redundant-folders.test.ts` (100行) → desktop/core/index.ts, desktop/core/paths.ts, desktop/core/redundant-folders.ts
- `desktop/tests/release-drives.test.ts` (84行) → desktop/core/hasher.ts, desktop/core/index.ts, desktop/core/residue.ts, desktop/shared.ts
- `desktop/tests/release-handles.test.ts` (210行) → desktop/core/destination-index.ts, desktop/core/destinations.ts, desktop/core/hasher.ts, desktop/core/index.ts
- `desktop/tests/renderer-imports.test.ts` (31行) → —（入口/夹具，无生产导入）
- `desktop/tests/residue-unbound.test.ts` (168行) → desktop/core/import-recovery.ts, desktop/core/index.ts, desktop/core/residue.ts, desktop/shared.ts
- `desktop/tests/residue.test.ts` (404行) → desktop/core/app-store.ts, desktop/core/import-recovery.ts, desktop/core/index.ts, desktop/core/residue.ts
- `desktop/tests/resource-enforcement.test.ts` (104行) → desktop/core/devices.ts, desktop/core/hasher.ts, desktop/platform/metadata.ts, desktop/resource-limits.ts
- `desktop/tests/resource-limits.test.ts` (161行) → desktop/preferences.ts, desktop/resource-limits.ts, desktop/settings-lock.ts
- `desktop/tests/review-job.test.ts` (38行) → desktop/review-job.ts, desktop/shared.ts
- `desktop/tests/routing-cache.test.ts` (110行) → desktop/core/index.ts, desktop/platform/metadata.ts, desktop/shared.ts
- `desktop/tests/same-stat.test.ts` (23行) → desktop/core/paths.ts
- `desktop/tests/sample-cameras.test.ts` (18行) → desktop/media-formats.ts, desktop/renderer/sample-cameras.ts
- `desktop/tests/scan-concurrency.test.ts` (22行) → desktop/core/destination-index.ts, desktop/core/devices.ts, desktop/core/duplicates.ts, desktop/core/paths.ts
- `desktop/tests/scan-memory.test.ts` (84行) → desktop/core/index.ts, desktop/platform/scan-memory.ts, desktop/shared.ts
- `desktop/tests/scan-progress.test.ts` (131行) → desktop/core/index.ts, desktop/core/inventory.ts
- `desktop/tests/sequential-plan.test.ts` (26行) → desktop/core/allocation.ts, desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/settings-categories.test.ts` (70行) → desktop/preferences.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/run-policy.ts
- `desktop/tests/settings-lock-notice.test.ts` (38行) → desktop/preferences.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/shared.ts
- `desktop/tests/settings-lock.test.ts` (50行) → desktop/preferences.ts, desktop/settings-lock.ts, desktop/shared.ts
- `desktop/tests/shared-records.test.ts` (174行) → desktop/core/app-store.ts, desktop/core/import-recovery.ts, desktop/core/index.ts
- `desktop/tests/sibling-supersession.test.ts` (497行) → desktop/core/index.ts, desktop/core/residue.ts, desktop/shared.ts
- `desktop/tests/sidebar-compact.test.ts` (38行) → desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/shared.ts
- `desktop/tests/sidebar-destination-status.test.ts` (103行) → desktop/preferences.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/run-policy.ts
- `desktop/tests/sidebar-fit.test.ts` (54行) → desktop/renderer/sidebar-fit.ts
- `desktop/tests/sidebar-scroll.test.ts` (14行) → —（入口/夹具，无生产导入）
- `desktop/tests/skip-errors.test.ts` (161行) → desktop/core/index.ts, desktop/error-log.ts, desktop/messages.ts, desktop/preferences.ts
- `desktop/tests/skip-junk.test.ts` (52行) → desktop/core/appledouble.ts, desktop/core/inventory.ts
- `desktop/tests/source-cameras.test.ts` (139行) → desktop/core/inventory.ts, desktop/platform/metadata.ts, desktop/shared.ts, desktop/source-cameras.ts
- `desktop/tests/source-eject.test.ts` (212行) → desktop/core/originals.ts, desktop/messages.ts, desktop/preferences.ts, desktop/shared.ts
- `desktop/tests/source-handling.test.ts` (125行) → desktop/core/allocation.ts, desktop/core/index.ts, desktop/core/originals.ts, desktop/preferences.ts
- `desktop/tests/source-modes.test.ts` (17行) → desktop/shared.ts, desktop/source-modes.ts
- `desktop/tests/speed-accuracy.test.ts` (266行) → desktop/core/index.ts, desktop/eta.ts, desktop/platform/drive-activity.ts, desktop/preferences.ts
- `desktop/tests/stable-identity.test.ts` (38行) → desktop/core/paths.ts
- `desktop/tests/stage-bars.test.ts` (149行) → desktop/preferences.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/renderer/progress.tsx
- `desktop/tests/stall-watch.test.ts` (56行) → desktop/run-policy.ts, desktop/shared.ts
- `desktop/tests/state-channel.test.ts` (126行) → desktop/core/inventory.ts, desktop/job-issues.ts, desktop/messages.ts, desktop/preferences.ts
- `desktop/tests/step-colors.test.ts` (45行) → desktop/preferences.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/renderer/progress.tsx
- `desktop/tests/step-speeds.test.ts` (129行) → desktop/core/index.ts, desktop/eta.ts, desktop/preferences.ts, desktop/renderer/RootApp.tsx
- `desktop/tests/stop-scope.test.ts` (58行) → desktop/shared.ts, desktop/stop-scope.ts
- `desktop/tests/stopping-state.test.ts` (61行) → desktop/preferences.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/run-policy.ts
- `desktop/tests/storage-media.test.ts` (46行) → desktop/core/storage-media.ts, desktop/renderer/i18n.tsx, desktop/renderer/media-icons.tsx
- `desktop/tests/sync-cost.test.ts` (75行) → desktop/core/index.ts, desktop/core/paths.ts, desktop/shared.ts
- `desktop/tests/threadpool.test.ts` (21行) → desktop/threadpool.ts
- `desktop/tests/titlebar-pages.test.ts` (75行) → desktop/preferences.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/run-policy.ts
- `desktop/tests/transfer-failures.test.ts` (182行) → desktop/core/index.ts, desktop/core/paths.ts
- `desktop/tests/transfer-speed.test.ts` (180行) → desktop/core/destination-index.ts, desktop/core/destinations.ts, desktop/core/index.ts
- `desktop/tests/unknown-camera.test.ts` (109行) → desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/user-caches.test.ts` (24行) → desktop/platform/listing-memory.ts, desktop/platform/placement-memory.ts, desktop/platform/user-caches.ts
- `desktop/tests/verification-once.test.ts` (296行) → desktop/core/destination-index.ts, desktop/core/destinations.ts, desktop/core/duplicate-removal.ts, desktop/core/duplicates.ts
- `desktop/tests/verification-reads.test.ts` (72行) → desktop/core/index.ts, desktop/core/paths.ts
- `desktop/tests/verify-progress.test.ts` (83行) → desktop/core/destinations.ts, desktop/core/index.ts, desktop/shared.ts
- `desktop/tests/visible-app-files.test.ts` (96行) → desktop/core/destination-index.ts, desktop/core/index.ts, desktop/core/inventory.ts, desktop/core/paths.ts
- `desktop/tests/volume-identity.test.ts` (98行) → desktop/platform/volumes.ts
- `desktop/tests/volume-polling.test.ts` (30行) → desktop/platform/volumes.ts
- `desktop/tests/whitelist-companions.test.ts` (202行) → desktop/core/index.ts, desktop/core/inventory.ts, desktop/shared.ts
- `desktop/tests/windows-camera.test.ts` (28行) → desktop/platform/windows-camera.ts
- `desktop/tests/workspace-state.test.ts` (20行) → desktop/renderer/workspace-state.ts, desktop/run-policy.ts, desktop/shared.ts
- `desktop/tests/workspace-translations.test.ts` (13行) → desktop/renderer/workspace-translations.ts
- `desktop/tests/workspaces-ui.test.ts` (114行) → desktop/preferences.ts, desktop/renderer/RootApp.tsx, desktop/renderer/i18n.tsx, desktop/run-policy.ts
- `desktop/tests/zero-byte-files.test.ts` (120行) → desktop/core/index.ts, desktop/messages.ts, desktop/shared.ts
### 附录 F: docs/ 逐文件（行数）

- `docs/a006-conflict-audit-2026-10-24 2.md` (59行)
- `docs/a006-conflict-audit-2026-10-24.md` (59行)
- `docs/architecture-and-features.md` (431行)
- `docs/architecture-review-4/README.md` (200行)
- `docs/architecture-review-4/copy.md` (216行)
- `docs/architecture-review-4/duplicates.md` (85行)
- `docs/architecture-review-4/errors.md` (121行)
- `docs/architecture-review-4/organize.md` (130行)
- `docs/architecture-review-4/planning.md` (136行)
- `docs/architecture-review-4/progress.md` (85行)
- `docs/architecture-review-4/shell.md` (216行)
- `docs/architecture-review-4/sources.md` (97行)
- `docs/camera-metadata-research.md` (144行)
- `docs/codex-testing.md` (96行)
- `docs/cross-platform.md` (123行)
- `docs/dji-lrf.md` (11行)
- `docs/drive-formats.md` (99行)
- `docs/eta-estimates.md` (57行)
- `docs/exfat-move-inode-probe-20261023.json` (311行)
- `docs/failure-modes-20261020.md` (91行)
- `docs/handoffs/coordination.md` (49行)
- `docs/handoffs/interface.md` (47行)
- `docs/handoffs/scanning.md` (91行)
- `docs/handoffs/transfers.md` (73行)
- `docs/hardware-a006-20261020.md` (50行)
- `docs/icon.md` (46行)
- `docs/implementation-plan.md` (15行)
- `docs/legacy-implementation.md` (7行)
- `docs/library-browser.md` (35行)
- `docs/live-photo-pairing.md` (13行)
- `docs/media-organization-20261020.md` (122行)
- `docs/motion-audit.md` (156行)
- `docs/multiplatform-migration.md` (23行)
- `docs/organization-recovery.md` (124行)
- `docs/other-files.md` (88行)
- `docs/records-v5.md` (57行)
- `docs/release-0.2.1-camera-import-test.md` (35行)
- `docs/remove-duplicates.md` (81行)
- `docs/requirements-check-20261020.md` (300行)
- `docs/research.md` (23行)
- `docs/research/2026-10-28-column-browser-exif-index.md` (53行)
- `docs/scan-performance.md` (41行)
- `docs/shared-records.md` (172行)
- `docs/stress-testing.md` (117行)
- `docs/superpowers/plans/2026-10-23-architecture-remediation.md` (618行)
- `docs/superpowers/plans/2026-10-23-deep-interfaces.md` (620行)
- `docs/superpowers/plans/2026-10-28-library-browser.md` (221行)
- `docs/superpowers/specs/2026-10-28-library-browser-design.md` (193行)
- `docs/ui-audit-2026-10-23.md` (405行)
- `docs/ui-audit-2026-10-29.md` (178行)
- `docs/ui-audit-evidence-2026-10-23/README.md` (103行)
- `docs/ui-audit-evidence-2026-10-23/button-widths.json` (1行)
- `docs/ui-audit-evidence-2026-10-23/capacity-activity-en-1000-200.png` (1461行)
- `docs/ui-audit-evidence-2026-10-23/capacity-activity-zh-Hans-1000-200.png` (1450行)
- `docs/ui-audit-evidence-2026-10-23/capacity-import-grid-en-1000-200.png` (1704行)
- `docs/ui-audit-evidence-2026-10-23/capacity-import-grid-zh-Hans-1000-200.png` (1730行)
- `docs/ui-audit-evidence-2026-10-23/capacity-import-list-en-1000-200.png` (1789行)
- `docs/ui-audit-evidence-2026-10-23/capacity-import-list-zh-Hans-1000-200.png` (1738行)
- `docs/ui-audit-evidence-2026-10-23/capacity-responsive.json` (6089行)
- `docs/ui-audit-evidence-2026-10-23/capacity-settings-en-1000-200.png` (1289行)
- `docs/ui-audit-evidence-2026-10-23/capacity-settings-zh-Hans-1000-200.png` (1260行)
- `docs/ui-audit-evidence-2026-10-23/clipped-controls.json` (1行)
- `docs/ui-audit-evidence-2026-10-23/contrast.json` (1行)
- `docs/ui-audit-evidence-2026-10-23/final-followups-report.json` (1005行)
- `docs/ui-audit-evidence-2026-10-23/full-width-capacity-density.json` (7行)
- `docs/ui-audit-evidence-2026-10-23/full-width-capacity-report.json` (1009行)
- `docs/ui-audit-evidence-2026-10-23/full-width-capacity.png` (4662行)
- `docs/ui-audit-evidence-2026-10-23/import-compact-layout.png` (4835行)
- `docs/ui-audit-evidence-2026-10-23/inline-capacity-report.json` (1009行)
- `docs/ui-audit-evidence-2026-10-23/inline-capacity.png` (4965行)
- `docs/ui-audit-evidence-2026-10-23/locale-problems.json` (1行)
- `docs/ui-audit-evidence-2026-10-23/normal-report.json` (955行)
- `docs/ui-audit-evidence-2026-10-23/parallel-animation-review.md` (32行)
- `docs/ui-audit-evidence-2026-10-23/parallel-information-review.md` (29行)
- `docs/ui-audit-evidence-2026-10-23/reduced-motion-report.json` (982行)
- `docs/ui-audit-evidence-2026-10-23/responsive-capacity-report.json` (1027行)
- `docs/ui-audit-evidence-2026-10-23/stress.json` (85行)
- `docs/ui-audit-evidence-2026-10-29/after-activity-jobs.png` (385行)
- `docs/ui-audit-evidence-2026-10-29/after-browser.png` (1337行)
- `docs/ui-audit-evidence-2026-10-29/after-import-1000px.png` (1206行)
- `docs/ui-audit-evidence-2026-10-29/after-import-files.png` (1806行)
- `docs/ui-audit-evidence-2026-10-29/after-import-media.png` (1333行)
- `docs/ui-audit-evidence-2026-10-29/after-library-organize.png` (1453行)
- `docs/ui-audit-evidence-2026-10-29/after2-import-files.png` (1422行)
- `docs/ui-audit-evidence-2026-10-29/after2-settings-folders.png` (1077行)
- `docs/ui-audit-evidence-2026-10-29/after2-settings-importing.png` (968行)
- `docs/ui-audit-evidence-2026-10-29/after2-sidebar.png` (1419行)
- `docs/ui-audit-evidence-2026-10-29/before-activity-jobs.png` (376行)
- `docs/ui-audit-evidence-2026-10-29/before-activity-queue.png` (510行)
- `docs/ui-audit-evidence-2026-10-29/before-browser-preview.png` (1470行)
- `docs/ui-audit-evidence-2026-10-29/before-browser.png` (1180行)
- `docs/ui-audit-evidence-2026-10-29/before-import-files.png` (1922行)
- `docs/ui-audit-evidence-2026-10-29/before-import-media-light.png` (1643行)
- `docs/ui-audit-evidence-2026-10-29/before-import-media.png` (1295行)
- `docs/ui-audit-evidence-2026-10-29/before-library-organize.png` (1617行)
- `docs/ui-information-preservation-2026-10-23.md` (34行)
- `docs/ui-overhaul.md` (65行)
- `docs/ui-safety-implementation.md` (54行)
- `docs/ui-settings-implementation.md` (34行)
- `docs/ui-workspaces-implementation.md` (63行)
- `docs/user-guide.html` (251行)
- `docs/user-requirements-verification.md` (338行)
- `docs/user-requirements.md` (391行)
- `docs/verification.md` (112行)
### 附录 G: 其余树逐文件（Scripts/Assets/Sources/Tests/根配置）

- `.gitignore` (9行)
- `AGENTS.md` (12行)
- `Assets/AppIcon-Dark.png` (1881行)
- `Assets/AppIcon-Mono.png` (1590行)
- `Assets/AppIcon-preview.png` (1921行)
- `Assets/Fonts/InterVariable.ttf` (9052行)
- `Assets/Fonts/OFL.txt` (92行)
- `Assets/IconLayers/01-card.svg` (1行)
- `Assets/IconLayers/02-contacts.svg` (1行)
- `Assets/IconLayers/03-arrow.svg` (1行)
- `Assets/IconLayers/03-import.svg` (1行)
- `Assets/IconLayers/04-tray.svg` (1行)
- `Assets/Installer/banner.bmp` (1行)
- `Assets/Installer/dialog.bmp` (1行)
- `Assets/Installer/strings.wxl` (21行)
- `CLAUDE.md` (12行)
- `Icon.icns` (3695行)
- `Icon.icon/Assets/01-card.svg` (1行)
- `Icon.icon/Assets/02-contacts.svg` (1行)
- `Icon.icon/Assets/03-arrow.svg` (1行)
- `Icon.icon/Assets/04-tray.svg` (1行)
- `Icon.icon/icon.json` (44行)
- `Package.swift` (13行)
- `README 2.md` (101行)
- `README.md` (409行)
- `Scripts/after-pack.cjs` (7行)
- `Scripts/browser-dom-regression.mjs` (18行)
- `Scripts/build-desktop.mjs` (8行)
- `Scripts/build_camera_bridge.sh` (12行)
- `Scripts/build_icon.sh` (24行)
- `Scripts/catalog-qa-fixtures.mjs` (19行)
- `Scripts/catalog-runtime-probe.ts` (51行)
- `Scripts/codex-test.mjs` (51行)
- `Scripts/hw/groups/01-cycle.mts` (303行)
- `Scripts/hw/groups/02-import-options.mts` (606行)
- `Scripts/hw/groups/03-destinations.mts` (287行)
- `Scripts/hw/groups/04-maintenance.mts` (620行)
- `Scripts/hw/groups/05-crash.mts` (211行)
- `Scripts/hw/groups/06-real-data.mts` (306行)
- `Scripts/hw/harness.mts` (288行)
- `Scripts/hw/run.mts` (52行)
- `Scripts/make-installer-art.py` (84行)
- `Scripts/measure-metadata.mts` (51行)
- `Scripts/measure-transfer-io.mts` (46行)
- `Scripts/package-win.mjs` (36行)
- `Scripts/package_app.sh` (51行)
- `Scripts/probe-exfat-identity.mts` (53行)
- `Scripts/probe-exfat-names.mts` (41行)
- `Scripts/test-failure-volumes.mts` (133行)
- `Scripts/test-hardware-exfat.mts` (7行)
- `Scripts/test-inventory-render.mjs` (42行)
- `Scripts/test.sh` (6行)
- `Sources/CameraAdapters/DeviceDiscovery.swift` (869行)
- `Sources/CameraAdapters/PTP.swift` (104行)
- `Sources/CameraAdapters/StorageMap.swift` (119行)
- `Sources/CameraBridge/main.swift` (236行)
- `Sources/ImporterCore/ImportEngine.swift` (280行)
- `Sources/ImporterCore/ImportPublication.swift` (194行)
- `Sources/ImporterCore/Models.swift` (100行)
- `Sources/ImporterCore/SourceInventory.swift` (131行)
- `Sources/PhotoImporter/App.swift` (40行)
- `Sources/PhotoImporter/DriveJob.swift` (22行)
- `Sources/PhotoImporter/ImportDeskComponents.swift` (154行)
- `Sources/PhotoImporter/ImportModel.swift` (661行)
- `Sources/PhotoImporter/MainView.swift` (568行)
- `Sources/PhotoImporter/PhotoInspectorView.swift` (207行)
- `Sources/PhotoImporter/Theme.swift` (180行)
- `Tests/CameraAdaptersTests/CameraSourceClassifierTests.swift` (23行)
- `Tests/CameraAdaptersTests/CameraStoragesTests.swift` (10行)
- `Tests/CameraAdaptersTests/StorageMapTests.swift` (95行)
- `Tests/ImporterCoreTests/FamilySafetyTests.swift` (246行)
- `Tests/ImporterCoreTests/ImportEngineTests.swift` (206行)
- `Tests/ImporterCoreTests/MediaDiscoveryTests.swift` (199行)
- `Tests/IntegrationTests/BackupIntegrationTests.swift` (99行)
- `Tests/TransferModelChecks.swift` (32行)
- `package-lock.json` (5448行)
- `package.json` (117行)
- `release-targets.json` (5行)
- `tsconfig.json` (1行)
- `vite.config.mts` (3行)
