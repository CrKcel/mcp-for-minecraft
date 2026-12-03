# mcp-for-minecraft

[![Build](https://github.com/CrKcel/mcp-for-minecraft/actions/workflows/build.yml/badge.svg)](https://github.com/CrKcel/mcp-for-minecraft/actions/workflows/build.yml)

Fabric mod + 本地 MCP server，让 AI 通过**写 JavaScript**在 Minecraft 中生成建筑。

AI 编写建筑脚本，MCP server 在 `node:vm` 沙箱中执行，DSL 把 `box/walls/sphere/line`、门窗屋顶等构件展开为方块操作列表，经 `ws://127.0.0.1:25585` 发给游戏内 mod，按 tick 执行。除了建造，AI 还能查询地形与方块、预览/截图验证、整备地形，以及在主界面自行创建/进入世界、用生存工具集移动、战斗和采集。

## 核心特性

- **代码驱动建造**：脚本化 DSL，涵盖基础形体、屋顶/窗/门/楼梯/栏杆/拱等构件，以及 three.js 网格体素化。
- **两级放置策略 + 投影导出回退**：单人直改整合服务端；联机需 OP 权限（等级 ≥ 2）用批量 `/setblock`、`/fill`；无 OP 时自动导出为 Litematica（投影）`.litematic` 文件。
- **先看后建**：`dryRun` 统计、等轴测 PNG 预览、three.js HTML 交互预览、Freecam 离屏截图验证。
- **地形与结构处理**：地形检查与平地选址、平整/平滑/换肤整备、已有结构采样与复用。
- **精细结构支持**：自动推导楼梯 `shape` 与栅栏/墙/玻璃板连接；预览按真实子方块几何渲染。
- **不仅仅是建造**：主界面世界会话（列表/创建/打开存档、连接服务器）与生存工具集（移动/战斗/背包/挖掘）。
- **运行时调色板**：从方块注册表 + 资源包图集取平均色，按创造物品栏/tag 分类，mod 方块自动包含。

## 环境要求

- Minecraft **26.2** + Fabric Loader 0.19.5 / Fabric API 0.161.0+26.2
- Java 25（编译与运行）
- Node.js 20+（MCP server）
- 可选：Litematica（投影）+ Malilib 26.2——安装后导出的投影文件会被自动加载并摆放到原位
- 可选：Baritone（生存寻路）——安装后 `walk_to`/`follow_entity` 远距离自动使用 A* 寻路；未安装时使用内置转向引擎

## 快速开始

### 1. 构建

```bash
# mod（jar 输出到 build/libs/）
./gradlew build

# MCP server
cd mcp-server
npm install
npm run build   # 同时生成 vendor/three.iife.js（沙箱核心）和 three-viewer.iife.js（HTML 预览，MIT）
```

### 2. 安装 mod

把 `build/libs/mcp-for-minecraft-1.0-SNAPSHOT.jar` 放进 `mods/`，或开发时直接 `./gradlew runClient`。

### 3. 在 MCP 客户端中注册 server

`args` 必须是绝对路径（stdio 启动不会展开 `~`）：

```json
{
  "mcpServers": {
    "minecraft": {
      "command": "node",
      "args": ["/绝对路径/mcp-for-minecraft/mcp-server/dist/index.js"]
    }
  }
}
```

支持 `MCP_MC_PORT`（WebSocket 端口）与 `MCP_MC_EAGER`（客户端收不到工具列表变更通知时设为 `1`，启动即全量注册）等环境变量，完整列表见[技术文档](docs/TECHNICAL.md#沙箱与调试)。

### 4. 进入世界

单人任意模式即可；联机服务器需要 OP 权限等级 ≥ 2。也可以交给 AI：在主界面调用 `get_status` 会解锁会话工具集，AI 可自行 `list_worlds` / `create_world` / `open_world` / `connect_server`，进入世界后再调一次 `get_status` 切换为建造工具。

### 5. 让 AI 开始建造

直接用自然语言描述需求，例如：

> 在坐标 (100, 70, 100) 建一座 12×8 的石头小屋，坡屋顶，带窗和一扇门。

推荐流程：`inspect_terrain` / `get_heightmap` 了解地形 → `run_build_script` 传 `mode:"dryRun"` 检查统计 → `mode:"preview"` 查看预览 → 正式放置 → 不满意时 `undo_last_job` 回滚。

## 工具一览

| 分类 | 工具 |
|---|---|
| 状态 | `get_status`、`get_player_state`、`get_job_history` |
| 主界面会话 | `list_worlds`、`create_world`、`open_world`、`connect_server`、`leave_world` |
| 查询 | `query_blocks`、`query_entities`、`get_heightmap`、`inspect_terrain`、`get_palette` |
| 建造 | `run_build_script`、`get_scripting_guide`、`edit_terrain`、`undo_last_job`、`cancel_job`、`run_command` |
| 预览验证 | `capture_view` |
| 生存 | `get_survival_state`、`scan_entities`、`manage_inventory`、`look_at`、`walk_to`、`follow_entity`、`attack_entity`、`use_item`、`interact_block`、`place_block`、`dig_block`、`stop_actions` |

默认采用渐进式披露：启动时只暴露 `get_status`，调用后按当前状态动态解锁其余工具。完整参数说明、脚本 DSL、放置策略、投影导出与协议细节见[技术文档](docs/TECHNICAL.md)。

## 文档

- [技术文档](docs/TECHNICAL.md)：MCP 工具详解、渐进式披露、脚本 DSL、装饰、地形、预览与诊断、放置策略、投影导出、沙箱、CI/CD、TODO
- [AGENTS.md](AGENTS.md)：开发命令与代码结构约定
