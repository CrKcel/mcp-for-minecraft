# mcp-for-minecraft

LLM–Minecraft 工具集：Fabric 客户端 mod + 本地 MCP server，让 AI 通过 MCP **感知**与**操作** Minecraft——查询世界、建造结构、生存行动、管理会话、执行指令、事件监听与截图验证。

两端经 `ws://127.0.0.1:25585` 通信：mod 作为游戏内代理执行操作并回报世界状态，MCP server 向任意 MCP 客户端暴露工具，并随当前游戏状态自动渐进式披露可用工具集。

## 核心能力

- **感知**：方块区域查询（3D 长方体合并、2D ASCII 切片、楼层/立面结构摘要、方块实体 SNBT）、实体与装饰扫描、地形报告与平地选址、真 3D 可通行空间分析（8 方位射线雷达与连通洞厅/房间拓扑）、运行时调色板（含 mod 方块与 CIELAB 最近色）、Freecam 离屏多视角截图。
- **建造与地形**：`node:vm` 沙箱执行 JS 建筑脚本；DSL 涵盖形体/构件/细节、three.js 网格体素化、可组合高度场管线、3D SDF 与隧道开挖、地形贴合/旧建筑改造（`foundation`/`retheme`/`cutOpening`）、本地 `.nbt`/`.litematic` 预制件导入、世界叠层/遮罩/最小 diff 与方块实体防误覆写、楼梯与连接态自动求解及边界修复；另提供参数化地形整备（`flatten`/`smooth`/`paint`）。支持 `dryRun`、等轴测 PNG（含 diff 高亮与剖面裁切）/交互式 HTML 预览与撤销；单人直写、联机 OP 批量指令、无 OP 自动导出 `.litematic` 投影。
- **生存**：真实玩家控制（原生转向或可选 Baritone A* 寻路、跟随、近战战斗、急停）、背包/装备、配方与 2×2/3×3 合成、箱子/熔炉等容器存取、铁砧/附魔台/砂轮、村民交易、生存规则放置与自动切工具挖掘。
- **会话**：主界面列出/创建/打开单人存档、连接多人服务器、保存退回主界面，AI 可全程自主进出世界。
- **反应式事件与聊天**：游戏事件流（聊天、血量/受伤/死亡、玩家进出、实体接近、方块变化），支持游标增量读取、公开/私聊发送与 `watch_for` 一次性事件等待。
- **指令直通**：以玩家身份执行任意游戏指令并回收反馈。

## 环境要求

- Minecraft **26.2** + Fabric Loader 0.19.5 / Fabric API 0.161.0+26.2
- Java 25（编译与运行）
- Node.js 20+（MCP server）
- 可选：Litematica + Malilib 26.2（导出投影后自动加载并摆放到原位）
- 可选：Baritone（`move` 远距离自动使用 A* 寻路，未安装时退回内置转向引擎）

## 快速开始

### 1. 构建

```bash
# mod（输出到 build/libs/）
./gradlew build

# MCP server
cd mcp-server && npm install && npm run build
```

### 2. 安装 mod

将 `build/libs/mcp-for-minecraft-1.0-SNAPSHOT.jar` 放入 `mods/`，或开发时直接运行 `./gradlew runClient`。

### 3. 在 MCP 客户端中注册 server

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

端口（`MCP_MC_PORT`）、全量工具模式（`MCP_MC_EAGER`）等环境变量见 [技术文档](docs/TECHNICAL.md#沙箱与调试)。

### 4. 开始使用

启动游戏即可。主界面自动启用 `manage_session`（用于进存档或连服务器），进入世界后自动切换为通用感知/事件工具 + 对应模式工具（创造启用建造组，生存/冒险启用生存组，旁观仅启用通用感知/事件工具）。

## 文档

- [技术文档](docs/TECHNICAL.md)：通信协议、MCP 工具一览、渐进式披露与各子系统运行约束
- [AGENTS.md](AGENTS.md)：开发命令、协议同步约定、代码骨架与 MCP 工具描述规范
