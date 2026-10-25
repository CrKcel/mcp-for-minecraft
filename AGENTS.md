# AGENTS.md

Fabric 客户端 mod（Java）+ 本地 MCP server（TypeScript）：让 AI 通过写 JavaScript 在 Minecraft 中建造。两端经 `ws://127.0.0.1:25585` 通信。

## 常用命令

```bash
# mod（Java 25；jar 输出到 build/libs/）
./gradlew build
./gradlew runClient          # 开发客户端
./gradlew runServer          # 需先放 run/eula.txt

# MCP server（Node 20+，需先 cd mcp-server && npm install）
cd mcp-server
npm run build                # 含 build:vendor（生成 vendor/three.iife.js 等沙箱/预览依赖）
npm run check                # tsc --noEmit，类型检查门禁
npm test                     # tsx --test test/*.test.ts（pretest 自动跑 build:vendor）
```

## 架构

**两端必须同步改、同步重建**：WebSocket 协议版本 10 同时钉在
`src/client/java/crkcel/mcpForMinecraft/client/net/McpWebSocketServer.java` 的 `PROTOCOL`
和 `mcp-server/src/modClient.ts` 的 `PROTOCOL`。改动线上消息格式时两边一起 bump；
README「MCP 工具」一节的 protocol 说明也要更新。

- **mod**（`src/client/java/crkcel/mcpForMinecraft/client/`，loom 分离 source set，逻辑全在 client 端）
  - `net/MessageRouter`：WS 消息分发（buildJob/exportJob/worldQuery/command/survival/session/…）
  - `jobs/`：JobExecutor 构建/撤销；`jobs/placement/` 三种策略——direct（单人直改服务端 8192/tick）、
    command（OP ≥2，/setblock + /fill 合并批次 256/tick）、StrategyDetector 自动选择；
    无 OP 时 server 端回退导出 litematic
  - `litematic/`、`survival/`、`session/`、`palette/`、`camera/`、`world/`：投影导出、生存工具、
    主界面世界会话（列存档/建世界/连服务器/退世界）、调色板、freecam 截图、地形采样
- **MCP server**（`mcp-server/src/`）
  - `tools.ts`（世界工具注册）、`survivalTools.ts`、`sessionTools.ts`、`disclosure.ts`（渐进式披露：
    初始只注册 `get_status`，主界面解锁会话工具集，进世界后按游戏模式解锁建造/生存工具，`MCP_MC_EAGER=1` 全量）
  - `dsl.ts`（建筑 DSL）、`opCodec.ts`（方块字典 + 整数数组编码）、`sandbox*.ts`
    （node:vm 沙箱 + worker_threads，默认 768 MB 堆）、`preview.ts`/`htmlPreview.ts`
- **可选依赖**：Litematica/Malilib 走 Modrinth maven `compileOnly`，运行期反射探测（版本在 `gradle.properties`）；
  Baritone 纯反射集成。升级 MC/Fabric 版本时改 `gradle.properties`。
