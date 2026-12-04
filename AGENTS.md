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
npm run build                # 含 build:vendor（生成 vendor/three.iife.js 与 vendor/dsl.iife.js 等沙箱/预览依赖）
npm run check                # tsc --noEmit，类型检查门禁
npm test                     # tsx --test test/*.test.ts（pretest 自动跑 build:vendor）
```

## 架构

**两端必须同步改、同步重建**：WebSocket 协议版本 12 同时钉在
`src/client/java/crkcel/mcpForMinecraft/client/net/McpWebSocketServer.java` 的 `PROTOCOL`
和 `mcp-server/src/core/bridge/constants.ts` 的 `PROTOCOL`。改动线上消息格式时两边一起 bump；
docs/TECHNICAL.md 的 protocol 说明也要更新。

- **mod**（`src/client/java/crkcel/mcpForMinecraft/client/`，loom 分离 source set，逻辑全在 client 端；
  编译任务为 `compileClientJava`，不是 `compileJava`）
  - `net/MessageRouter`：纯消息分发（buildJob/exportJob/worldQuery/command/survival/session/…）；
    `net/StatusResponder`（playerState/jobHistory 读模型）、`net/Responses`（协议 error 信封）
  - `jobs/`：JobExecutor 构建/撤销编排（`UndoPlanner` 纯排序规则、`JobStatus` 只读接口）；
    `JobIngestion`（流式任务接入：累积→校验→JobSafety→提交）、`JobProtocol`（任务事件 JSON 广播）、
    `RecentJobs`（历史，Entry 有 builder）、`EntitySpawnUtil`（实体生成 NBT 约定，exporter/strategy 共用）；
    `jobs/placement/` 三种策略——direct（单人直改服务端 8192/tick）、
    command（OP ≥2，/setblock + /fill 合并批次 256/tick）、StrategyDetector 自动选择；
    无 OP 时 server 端回退导出 litematic
  - `litematic/`、`survival/`、`session/`、`palette/`、`camera/`、`world/`：投影导出；生存工具拆为
    `SurvivalActions`（即时操作+瞄准/实体解析）、`SurvivalStatus`（状态/扫描）、`survival/task/`
    （Task 基类 + 六个持续动作，经 `TaskContext` 访问服务）、`survival/menu/`（`MenuSession` 单菜单
    状态机、`MenuReport` 槽位/roles/进度、`SlotPlan` 点击计划）、`survival/craft/`（配方查询与合成）、
    `survival/container/`（容器开关与搬运）、`survival/workstation/`（铁砧/附魔/砂轮）、
    `survival/trade/`（村民报价与交易）、`survival/equipment/`（装备评分与切换）、`JsonArgs`；主界面世界会话
    （列存档/建世界/连服务器/退世界）、调色板、freecam 截图（FreecamController 唯一写入者是
    ScreenshotService）、地形采样与查询（`world/QueryRequests` 独立承载请求解析）
  - `events/`：反应式事件流——`EventService`（按 WS 连接隔离的订阅配置/streamId/seq，事件用定向
    `server.send` 而非 broadcast）、`EventSubscription`（配置解析/区域校验）、`EventProtocol`（信封/游标）、
    `HealthTracker`/`PlayerPresenceTracker`/`ProximityTracker`（tick 快照纯逻辑）、`BlockSnapshotDiff`（区域 diff）；
    `chat/ChatService`（公开聊天 sendChat / 私聊 /msg）。事件不进 JobTracker，订阅按连接隔离，
    客户端事件为 at-most-once（mod 不存历史）
  - `util/`：`Format`（round/describe/chunkKey）、`ClientState`（serverPaused）、`Blocks`、`GamePauseGuard`
- **MCP server**（`mcp-server/src/`，按能力域分层）
  - `core/`：基础设施——`bridge/`（`constants.ts` PROTOCOL/帧大小、`connection.ts` WS 传输/心跳/重连/pending RPC/
    `onEvent` 推送分发、`jobs.ts` JobTracker：任务流/撤销、`events.ts` EventHub：有界事件缓冲 1000/游标/gap/
    watch waiter）、`modClient.ts`（领域门面 + palette 缓存 + Chat/Events 方法）、
    `disclosure.ts`（渐进式披露：初始只注册 `get_status`，主界面解锁会话工具集，进世界后按游戏模式
    解锁建造/生存工具，`MCP_MC_EAGER=1` 全量）、`domain.ts`/`protocol.ts`（数据模型 / wire 契约，
    `types.ts` 为兼容 barrel）、`opCodec.ts`
  - `shared/`：`toolkit.ts`/`toolResults.ts`——各能力域工具共用的叶子模块（无循环依赖；
    `ToolCallContext.signal` 传递客户端取消给 `watch_for`）
  - `capabilities/perception/`：感知工具（statusTool/queryTools/paletteTool/playerTool/captureTool）
  - `capabilities/build/`：建造工具（buildTool/guide/delivery/jobTools/terrainTool/terraform/
    worldSample/helpers）+ 建造运行时（`dsl/` 按序拼接为单 IIFE 的 26 个片段，
    `scripts/build-dsl.mjs` 生成 `vendor/dsl.iife.js`；`sandbox*.ts` node:vm 沙箱 + worker_threads，
    默认 768 MB 堆；`preview/`（png 编码 / 方块几何 / 等距渲染）、`htmlPreview.ts`、
    `blockSpec.ts`（共享方块规格解析）、`stateSolver.ts`、`color.ts`、`framing.ts`、`diagnostics.ts`、
    `terrain.ts`）；`register.ts`/`index.ts` 是全域工具注册装配点（同时引入 perception/session/survival/chat/events）
  - `capabilities/survival/`：`survivalTools.ts`；`capabilities/session/`：`sessionTools.ts`；
    `capabilities/chat/`：`chatTools.ts`（read_chat/send_chat）；`capabilities/events/`：`eventTools.ts`
    （subscribe_events/read_events/watch_for）
- **可选依赖**：Litematica/Malilib 走 Modrinth maven `compileOnly`，运行期反射探测（版本在 `gradle.properties`）；
  Baritone 纯反射集成。升级 MC/Fabric 版本时改 `gradle.properties`。
