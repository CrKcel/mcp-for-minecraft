# AGENTS.md

Fabric 客户端 mod（Java 25）+ 本地 MCP server（TypeScript / Node 20+）：两端经 `ws://127.0.0.1:25585` 通信，让 AI 经 MCP 感知与操作 Minecraft。完整协议与运行约束见 `docs/TECHNICAL.md`。

## 常用命令

```bash
# mod（jar 输出到 build/libs/）
./gradlew build
./gradlew test               # JUnit 5 单测（src/test/java；依赖原版注册表的用例经 GameBootstrap 初始化）
./gradlew runClient          # 开发客户端
./gradlew runServer          # 需先放 run/eula.txt

# MCP server（需先 cd mcp-server && npm install）
cd mcp-server
npm run build                # 含 build:vendor（esbuild 打出 vendor/three*.iife.js 与 dsl.iife.js）
npm run check                # tsc --noEmit，类型检查门禁
npm test                     # tsx --test test/*.test.ts（pretest 自动跑 build:vendor）
```

## 协议同步约束

**线上协议改动必须两端同步修改、同步重建**：

- 同时 bump `src/client/java/crkcel/mcpForMinecraft/client/net/McpWebSocketServer.java` 与 `mcp-server/src/core/bridge/constants.ts` 中的 `PROTOCOL`（当前为 `17`）。
- 同步更新 `docs/TECHNICAL.md#通信与协议`。

## 代码骨架与关键约定

### mod（`src/client/java/crkcel/mcpForMinecraft/`）

采用 loom `splitEnvironmentSourceSets`，业务逻辑全在 client 端（编译任务是 `compileClientJava`，不是 `compileJava`）：

- **入口与网络**（`McpForMinecraftClient`、`client/net/`）：启动 WS server、装配 `MessageRouter`、挂接 client tick / 进退世界生命周期；`PlayerStateBroadcaster` 负责握手初始推送及世界/模式变更的 `playerStateChanged` 广播；错误统一走 `Responses.error`。
- **建造任务与导出**（`client/jobs/`、`client/litematic/`）：`JobIngestion` 累积并校验分帧 job → `JobExecutor` 按策略（`direct` / `command`）节流执行并维护绑定维度的撤销栈；`LitematicExporter` 仅用原版 NBT API 写 `.litematic`，`LitematicaCompat` 运行期反射加载 placement。
- **生存系统**（`client/survival/`）：`SurvivalService` 维护单一持续任务生命周期；`menu/MenuSession` 是容器、工作台（`workstation/`）、合成（`craft/`）与交易（`trade/`）共用的单菜单状态机；`BaritoneCompat` 纯反射集成。
- **反应式事件**（`client/events/`）：`EventService` 按 WS 连接隔离订阅与 `streamId`/`seq`，使用定向 `server.send` 而非广播（不进 `JobTracker`，mod 不存历史）。
- **其余服务**：`camera/`（`ScreenshotService` 是 `FreecamController` 的唯一写入者）、`world/`（服务端优先/客户端回退查询、地形与 3D 空间分析）、`palette/`（进世界后构建并缓存到 `config/mcp-for-minecraft/palette.json`）、`chat/`、`commands/`、`session/`、`util/`。
- **Mixin**（`mixin/client/`）：支撑离屏 Freecam 截图（`CameraMixin`、`GameRendererMixin`、`GuiMixin`、`SectionOcclusionGraphAccessor`）、连接期间失焦/暂停菜单非暂停（`MinecraftPauseMixin`）与贴图取色（`SpriteContentsAccessor`）。

### MCP server（`mcp-server/src/`）

- `core/`：`bridge/`（WS 传输/心跳/指数退避重连、`JobTracker`、`EventHub`）、`modClient.ts`（领域门面 + 调色板缓存）、`opCodec.ts`（方块表压缩与分帧）、`domain.ts`/`protocol.ts`。
- `shared/`：`toolkit.ts`（`defineTool` 与 `audience` 分组）与 `toolResults.ts`——各能力域共用的叶子模块，禁止引入循环依赖。
- `capabilities/`：`register.ts` 统一装配所有工具，`disclosure.ts` 跟随 `playerStateChanged` 控制 `menu`/`world`/`creative`/`survival` 四组显隐（详见 `docs/TECHNICAL.md#渐进式披露`）。
  - `perception/`：状态、玩家/指令、区域与空间查询（`spatial/`）、调色板、截图。
  - `build/`：建造/地形/任务/指南工具、沙箱（`node:vm` + `worker_threads`）、`dsl/`（入口 `dsl/index.js`，esbuild 打包为 `vendor/dsl.iife.js`）、`stateSolver.ts`、`prefab.ts`、`preview/`、`htmlPreview.ts`、`diagnostics.ts`。
  - `survival/`、`session/`、`chat/`、`events/`：对应能力域工具实现。

## MCP 工具描述规范

新增或修改 MCP 工具时必须遵守：

- **简洁精炼、面向调用**：工具 `description` 控制在 1–2 句，只写清用途、关键模式/动作与必要前提；参数 `.describe()` 短语化，仅补充 JSON Schema 未体现的默认值或互斥/前提约束。
- **禁止工程实现噪音**：不在描述中写内部实现细节；参数校验与边界错误由 handler 返回清晰报错，不在描述里罗列。
- **杜绝重复进入上下文**：`description` 不复述 `inputSchema` 已说明的参数，也不内嵌大段参考手册。
- **按模式最小暴露**：工具必须归入正确的 `audience` 分组（`menu` / `always` / `creative` / `survival`）。

## 可选依赖

Litematica / Malilib 通过 Modrinth maven `compileOnly` 引入（版本在 `gradle.properties`），运行期反射探测；Baritone 纯反射集成。升级 MC / Fabric 版本时同步更新 `gradle.properties`、`README.md`。
