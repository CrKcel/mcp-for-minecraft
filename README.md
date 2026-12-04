# mcp-for-minecraft

[![Build](https://github.com/CrKcel/mcp-for-minecraft/actions/workflows/build.yml/badge.svg)](https://github.com/CrKcel/mcp-for-minecraft/actions/workflows/build.yml)

通用 LLM–Minecraft 工具集：Fabric mod + 本地 MCP server，让 AI 通过 MCP 全面**感知**与**操作** Minecraft——查询世界、建造结构、生存行动、管理会话、执行指令、截图验证。建造只是能力域之一。

两端经 `ws://127.0.0.1:25585` 通信：mod 作为游戏内代理接收操作并回报世界状态，MCP server 把能力以工具形式暴露给任何 MCP 客户端，并按当前游戏状态渐进式披露可用工具集。

## 核心特性（按能力域）

### 感知

- **世界查询**：方块区域查询（compact/状态过滤/方块实体 SNBT）、装饰实体查询、每列高度图、地形报告与平地选址、玩家状态。
- **运行时调色板**：从方块注册表 + 资源包图集取平均色，按创造物品栏/tag 分类，支持 CIELAB 最近色查找，mod 方块自动包含。
- **视觉验证**：Freecam 离屏截图（定点/自动取景/多角度），不改变可见视角。

### 建造

- **代码驱动建造**：AI 编写建筑脚本，MCP server 在 `node:vm` 沙箱中执行；DSL 涵盖基础形体、屋顶/窗/门/楼梯/栏杆/拱等构件，以及 three.js 网格体素化。
- **两级放置策略 + 投影导出回退**：单人直改整合服务端；联机需 OP 权限（等级 ≥ 2）用批量 `/setblock`、`/fill`；无 OP 时自动导出为 Litematica `.litematic` 文件。
- **先看后建**：`dryRun` 统计、等轴测 PNG 预览、three.js HTML 交互预览、截图验证；不满意可 `undo_last_job` 回滚。
- **精细结构支持**：自动推导楼梯 `shape` 与栅栏/墙/玻璃板连接；预览按真实子方块几何渲染。

### 生存

- **真实玩家控制**：移动（内置转向引擎，可选 Baritone A* 寻路）、跟随、近战战斗（接近/冷却/跳劈）、急停。
- **物品与交互**：背包读取与槽位操作、使用物品、右键方块、按生存规则放置与挖掘方块（`autoTool` 自动切最佳工具）。
- **生存闭环**：配方查询与 2×2/工作台 3×3 合成、箱子/熔炉等容器存取与熔炼进度、铁砧/附魔台/砂轮、村民交易、自动装备与最佳装甲/工具/武器切换。
- **状态雷达**：生命/饥饿/药水效果/护甲/手持物品/动作状态/打开的界面，附近生物扫描（类型/距离/生命值/敌对性）。

### 会话

- **主界面世界管理**：列出/创建/打开单人存档、连接多人服务器、保存退出回主界面——AI 可全程自行进出世界。

### 反应式与聊天

- **游戏事件流**：聊天、血量/受伤/死亡、玩家进出、实体接近、方块区域变化——mod 采集推送，MCP server 按游标增量读取。
- **聊天读写**：`read_chat` 游标读聊天（含系统消息可选）、`send_chat` 公开聊天或私聊。
- **一次性等待**：`watch_for` 等到首个匹配事件才返回——「被攻击就逃跑」「有人说话就回应」「怪物靠近告警」「指定玩家上线」不再靠盲轮询。

### 直通与地形

- **指令直通**：以玩家身份执行任意游戏指令并回收反馈。
- **地形整备**：平整/平滑/换肤，支持分层材质、区域外过渡、清植被、跳过水域，与建造相同的 dryRun/preview/export 流程。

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

单人任意模式即可；联机服务器需要 OP 权限等级 ≥ 2。也可以交给 AI：在主界面调用 `get_status` 会解锁会话工具集，AI 可自行 `list_worlds` / `create_world` / `open_world` / `connect_server`，进入世界后再调一次 `get_status` 切换为建造/生存工具。

### 5. 让 AI 开始工作

直接用自然语言描述需求，例如：

> 在坐标 (100, 70, 100) 建一座 12×8 的石头小屋，坡屋顶，带窗和一扇门。

> 走到 (200, 64, 200)，路上攻击靠近的僵尸。

> 被僵尸打就立刻跑回小屋，并在聊天里喊一声。

> 盯着聊天，有人提到我的名字就回复「在」。

> 空手开局：撸树 → 合成木板/木棍/工作台/木镐，然后用箱子存矿、熔炉烧铁、和村民换食物。

生存闭环推荐流程：`query_recipe` 找配方 → `craft_item` 合成 → `manage_equipment best tool/armor` 换装 → `dig_block autoTool:true` 采集 → `manage_container open` + `transfer_items` 存取 → `manage_container read` 看熔炉进度 → `trade_villager` 交易；任何时刻 `stop_actions` 急停并关闭工具打开的界面。

反应式用法：`watch_for` 默认只等待未来事件（传 `since` 可回放缓冲），适合「等待 → 反应 → 再等待」的循环；`read_events`/`read_chat` 用 `nextCursor` 增量读取。事件历史保存在 MCP server 内存（最近 1000 条），断线期间的事件会丢失并以 `gaps` 标注。

建造推荐流程：`inspect_terrain` / `get_heightmap` 了解地形 → `run_build_script` 传 `mode:"dryRun"` 检查统计 → `mode:"preview"` 查看预览 → 正式放置 → 不满意时 `undo_last_job` 回滚。

## 工具一览

| 能力域 | 工具 |
|---|---|
| 状态 | `get_status`、`get_player_state`、`get_job_history` |
| 感知 | `query_blocks`、`query_entities`、`get_heightmap`、`inspect_terrain`、`get_palette`、`capture_view` |
| 建造 | `run_build_script`、`get_scripting_guide`、`edit_terrain`、`undo_last_job`、`cancel_job` |
| 生存 | `get_survival_state`、`scan_entities`、`manage_inventory`、`manage_equipment`、`query_recipe`、`craft_item`、`manage_container`、`transfer_items`、`use_anvil`、`enchant_item`、`use_grindstone`、`trade_villager`、`look_at`、`walk_to`、`follow_entity`、`attack_entity`、`use_item`、`interact_block`、`place_block`、`dig_block`、`stop_actions` |
| 会话 | `list_worlds`、`create_world`、`open_world`、`connect_server`、`leave_world` |
| 反应式 | `subscribe_events`、`read_events`、`read_chat`、`send_chat`、`watch_for` |
| 直通 | `run_command` |

默认采用渐进式披露：启动时只暴露 `get_status`，调用后按当前状态动态解锁其余工具。完整参数说明、脚本 DSL、放置策略、投影导出与协议细节见[技术文档](docs/TECHNICAL.md)。

## 文档

- [技术文档](docs/TECHNICAL.md)：MCP 工具详解、渐进式披露、脚本 DSL、装饰、地形、预览与诊断、放置策略、投影导出、沙箱、CI/CD、TODO
- [路线图](docs/ROADMAP.md)：能力缺口分析、Todo List（P0–P3）与版本规划
- [AGENTS.md](AGENTS.md)：开发命令与代码结构约定
