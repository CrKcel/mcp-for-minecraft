# AGENTS.md

Fabric 客户端 mod（Java）+ 本地 MCP server（TypeScript）：通用 LLM–Minecraft 工具集，AI 经 MCP 全面感知与操作 Minecraft（查询、建造、生存、会话、指令、截图）。两端经 `ws://127.0.0.1:25585` 通信。

## 常用命令

```bash
# mod（Java 25；jar 输出到 build/libs/）
./gradlew build
./gradlew test               # JUnit 5 单元测试（src/test/java；注册表相关用例经 GameBootstrap 启动原版注册表）
./gradlew runClient          # 开发客户端
./gradlew runServer          # 需先放 run/eula.txt

# MCP server（Node 20+，需先 cd mcp-server && npm install）
cd mcp-server
npm run build                # 含 build:vendor（esbuild 生成 vendor/three.iife.js、three-viewer.iife.js、dsl.iife.js）
npm run check                # tsc --noEmit，类型检查门禁
npm test                     # tsx --test test/*.test.ts（pretest 自动跑 build:vendor）
```

## 架构

**两端必须同步改、同步重建**：WebSocket 协议同时在
`src/client/java/crkcel/mcpForMinecraft/client/net/McpWebSocketServer.java` 的 `PROTOCOL`
和 `mcp-server/src/core/bridge/constants.ts` 的 `PROTOCOL`。改动线上消息格式时两边一起 bump；
docs/TECHNICAL.md 的协议说明也要更新。

### 线上协议

- mod 是 WS server，MCP server 是 client。握手：client 发 `hello`，mod 回
  `helloAck{protocol, mod, mc, port, capabilities}`；未握手的连接只接受 `hello`，其余直接关闭。
- 请求-响应用 `requestId` 关联（server 侧 `connection.ts` 的 pending map + 超时）；mod 侧错误统一走
  `Responses.error(requestId, code, message)`。
- job 走分帧流：`opCodec.ts` 把方块压成 `blockTable` + `[x,y,z,index]`，每帧 `CHUNK_SIZE`（4000）个 op，
  `dataOps`/`entityOps` 挂在最后一帧；mod 侧 `JobIngestion` 累积、校验后提交。
- 推送型消息不占 `requestId`：`jobQueued/jobAccepted/progress/jobDone/jobError/undoDone` 交给 `JobTracker`，
  `event` 交给 `EventHub`，`playerStateChanged` 交给渐进式披露控制器（握手后发初始快照，进/退世界或切换游戏模式时广播）。
- 消息 type：`playerState|status`、`buildJob`、`exportJob`、`cancelJob`、`undo`、`paletteQuery`、`screenshot`、
  `worldQuery`、`command`、`survival`、`session`、`events`、`chat`、`jobHistory`、`ping`。
- 连接健壮性：server 每 15s ping 探测半开连接，断线后 1s→30s 指数退避重连（只重连、不重放请求），请求默认
  15s 超时；mod 侧 `setConnectionLostTimeout(30)`。

### mod

`src/client/java/crkcel/mcpForMinecraft/client/`（loom `splitEnvironmentSourceSets`，逻辑全在 client 端，编译任务是
`compileClientJava`，不是 `compileJava`）

- 入口 `McpForMinecraftClient`：起 WS server、装配 `MessageRouter`，注册 `END_CLIENT_TICK`（`router.tick()`）、
  `JOIN`（重建调色板）、`DISCONNECT`/`CLIENT_STOPPING`（全量复位）
- `net/`：`McpWebSocketServer`（握手、已认证连接集合、send/broadcast）、`MessageRouter`（纯分发 + 各 service 的
  构造与 tick/断线/离世界复位）、`Responses`（requestId 与错误信封）、`StatusResponder`（playerState/jobHistory 读模型）、
  `PlayerStateBroadcaster`（握手初始状态 + 世界/游戏模式变化的 `playerStateChanged` 推送，驱动 server 端工具披露）
- `jobs/`：`JobIngestion`（分帧累积 → 上限校验 → `JobSafety` → 提交；导出走 `LitematicExporter`）、
  `JobExecutor`（排队/执行/撤销编排，按策略 `opsPerTick`/`decorPerTick` 节流，任务绑定维度）、
  `JobProtocol`（任务事件 JSON 广播）、`JobSafety`/`JobBounds`/`DecorAllowlist`、
  `SkipReason`/`SkipStats`/`SkipSample`、`RecentJobs`（50 条）、
  撤销栈 `UndoHistory`（深度 10、总条目 200 万）/`UndoJournal`/`UndoRecord`/`UndoPlanner`（纯排序规则）、
  快照 `BlockSnapshot`/`BeSnapshot`、`ResolvedOp`/`ResolvedDataOp`/`ResolvedEntityOp`、`EntitySpawnUtil`；
  `jobs/placement/` 三种策略——direct（单人直改整合服务端，8192 op/tick）、command（OP ≥ 2，`/setblock`+`/fill`
  批内长方体合并，256 op/tick、装饰 32/tick）、`StrategyDetector` 自动选择；无 OP 时由 server 侧回退导出 litematic
- `litematic/`：`LitematicExporter`（只用原版 NBT API 写 `.litematic`）+ `LitematicaCompat`（反射探测、导出后加载为 placement）
- `survival/`：`SurvivalService`（op 分发 + 单一持续任务生命周期，实现 `TaskContext`）、`SurvivalActions`
  （即时操作与瞄准/实体解析）、`SurvivalStatus`（状态/扫描）、`InventoryAdapter`、`JsonArgs`、`BaritoneCompat`；
  `task/` 六个任务（Walk/Baritone/Follow/Attack/Dig/UseItem）+ `MovementKeys`；`menu/`（`MenuSession` 单菜单状态机、
  `MenuReport` 槽位/roles/进度、`SlotPlan` 点击计划、`MenuKind`）；`craft/`、`container/`、`workstation/`、
  `trade/`、`equipment/` 各自带 Task/Service/Planner
- `events/`：反应式事件流——`EventService`（按 WS 连接隔离的订阅配置/streamId/seq，事件用定向 `server.send`
  而非 broadcast；presence/proximity 每 5 tick、block diff 每 10 tick）、`EventSubscription`（配置解析/区域校验，
  纯逻辑可单测）、`EventProtocol`（信封/游标）、`HealthTracker`/`PlayerPresenceTracker`/`ProximityTracker`
  （tick 快照纯逻辑）、`BlockSnapshotDiff`（区域 diff）。事件不进 JobTracker，客户端事件为 at-most-once（mod 不存历史）
- 其余 service：`chat/ChatService`（公开聊天走原版签名路径，私聊走 `/msg`）、`commands/CommandService`、
  `session/SessionService`（主界面列存档/建世界/连服务器/退世界）、`palette/PaletteService`（进世界后构建，
  缓存到 `config/mcp-for-minecraft/palette.json`）、`camera/`（`ScreenshotService` 是 `FreecamController` 的唯一
  写入者，`GlobalSettingsAccess` 供 mixin 回写渲染设置）、`world/`（`WorldQueryService`、`TerrainSampler`、`SpaceAnalyzer`、
  `QueryRequests` 纯请求解析）、`util/`（`Format`、`ClientState`、`Blocks`、`PauseSuppression`）
- `mixin/client/`（离屏截图、无感非暂停与调色板取色依赖它们）：`CameraMixin`（在裁剪视锥构建前套用 freecam 位姿，禁用第三人称缩放与相机位移）、`GameRendererMixin`（freecam 下隐藏手持物，离屏渲染时刷新相机世界位置）、`GuiMixin`
  （freecam 下不画 HUD）、`MinecraftPauseMixin`（MCP 连接期间屏蔽失焦自动暂停且不因暂停菜单冻结世界 tick）、
  `SectionOcclusionGraphAccessor`（等待可见性图更新完成）、`SpriteContentsAccessor`（取贴图原图算平均色）
- 测试在 `src/test/java`：纯逻辑类直接单测，依赖原版注册表的用例经 `testutil/GameBootstrap`

### MCP server

`mcp-server/src/`，按能力域分层

- `core/`：基础设施——`bridge/`（`constants.ts` PROTOCOL/CHUNK_SIZE、`connection.ts` WS 传输/心跳/重连/pending RPC/
  `onEvent` 推送分发、`jobs.ts` JobTracker：任务流/撤销、`events.ts` EventHub：有界缓冲 1000/游标/gap/watch waiter）、
  `modClient.ts`（领域门面 + 调色板缓存 + 各能力域请求方法）、`domain.ts`/`protocol.ts`（数据模型 / wire 契约）、
  `opCodec.ts`（op 打包与分帧）
- `shared/`：`toolkit.ts`（`defineTool`/`ToolDefinition`/audience 分组）/`toolResults.ts`——各能力域工具共用的叶子模块
  （无循环依赖；`ToolCallContext.signal` 把客户端取消传给 `watch_for`）
- `capabilities/`：`disclosure.ts`（渐进式披露：启动即注册全部工具，跟随 mod 推送的 `playerStateChanged` 按
  `menu` / `world` / `creative` / `survival` 四组 enable/disable，世界/游戏模式变化自动切换，无轮询、无需 `get_status` 解锁；
  bridge 不可达时保留共享 `world` 通用感知/交互组作为默认集，掉线保持当前组避免工具闪烁，`get_status` 的 `resync`
  可重发 tools/list_changed；主界面启用 `menu` 会话组，进世界启用 `world` 通用感知/交互组，创造/旁观启用 `creative`
  建造组（指令/脚本建造、地形编辑、DSL 指南、任务历史/撤销/取消、调色板/校验，不对生存/冒险模式启用），生存/冒险启用
  `survival` 生存组，`stop_actions` 归属 `world` 始终启用；`MCP_MC_EAGER=1` 全量启用且固定）、
  `register.ts`/`index.ts`（全域工具注册装配点）
  - `perception/`：statusTool/queryTools（含 `spatial/` 3D 长方体合并、ASCII 切片、地形图、3D 空间格式化）/paletteTool/playerTool（含 `run_command`）/captureTool
  - `build/`：buildTool/guide/delivery/jobTools/terrainTool/terraform/worldSample/helpers + 建造运行时
    （`dsl/` 由 esbuild 打成单 IIFE `vendor/dsl.iife.js`，入口 `dsl/index.js`；`sandbox.ts`/`sandboxCore.ts`/
    `sandboxWorker.ts` node:vm 沙箱 + worker_threads，默认 768 MB 堆；`preview/`（png 编码 / 方块几何 / 等距渲染）、
    `htmlPreview.ts`、`blockSpec.ts`（共享方块规格解析）、`stateSolver.ts`、`color.ts`、`framing.ts`、
    `diagnostics.ts`、`terrain.ts`）
  - `survival/`：survivalTools（核心动作）+ containerTools/craftTools/equipmentTools/tradeTools/workstationTools
    + survivalShared
  - `session/sessionTools.ts`、`chat/chatTools.ts`、`events/eventTools.ts`

### MCP 工具描述规范

新增或修改 MCP 工具时，必须遵守以下上下文效率与描述质量要求：

- **简洁精炼、面向调用**：工具 `description` 控制在 1–2 句，只写清工具用途、关键模式/动作与必要调用前提；参数
  `.describe()` 保持短语化，仅补充 JSON Schema（类型、枚举、范围）未体现的默认值或互斥/前提约束。
- **禁止工程实现噪音**：不在工具描述中写入内部实现细节；参数校验和边界错误由 handler 返回清晰报错，不在描述里罗列。
- **杜绝重复进入上下文**：工具 `description` 不复述 `inputSchema` 已说明的参数，也不内嵌大段参考手册。
- **按模式最小暴露**：工具须归入正确的 `audience` 分组（`menu` / `always` / `creative` / `survival`）。

### 可选依赖

Litematica/Malilib 走 Modrinth maven `compileOnly`，运行期反射探测（版本在 `gradle.properties`）；Baritone 纯反射集成。升级 MC/Fabric 版本时改 `gradle.properties`。
