# mcp-for-minecraft
 
Fabric mod + 本地 MCP server，让 AI 通过**写 JavaScript**在 Minecraft 创造模式中生成建筑。

- **代码驱动**：MCP server 在 `node:vm` 沙箱里执行脚本，DSL 把 `box/walls/sphere/line` 等展开成方块操作列表，经 `ws://127.0.0.1:25585` 发给游戏内 mod，按 tick 执行。
- **三级放置策略**：单人直改整合服务端 → 有 OP 用批量 `/fill` → 无 OP 模拟创造模式玩家放置（仅限触及范围）。
- **运行时调色板**：从方块注册表 + 资源包图集取平均色，按创造物品栏/tag 分类，mod 方块自动包含。
- **Freecam 视觉验证**：独立相机渲染截图，HUD/菜单自动隐藏。

## 环境要求

- Minecraft **26.2** + Fabric Loader 0.19.5 / Fabric API 0.161.0+26.2
- Java 25（编译与运行）
- Node.js 20+（MCP server）

## 构建

```bash
# mod（jar 输出到 build/libs/）
./gradlew build

# MCP server
cd mcp-server
npm install
npm run build
```

## 使用

1. 把 `build/libs/mcp-for-minecraft-1.0-SNAPSHOT.jar` 放进 `mods/`，或开发时直接 `./gradlew runClient`。
2. 在 MCP 客户端中注册 server（`args` 必须是绝对路径，stdio 启动不会展开 `~`）：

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

可选环境变量：

- `MCP_MC_PORT`（默认 25585）
- `MCP_MC_EAGER`：设为 `1`/`true` 时在启动时注册全部工具，关闭渐进式披露。适用于不转发 `notifications/tools/list_changed` 的客户端（例如经 HTTP 代理接入的客户端）。

3. 进入创造模式世界（单人、联机均可）。默认模式下让 AI 先调用 `get_status`，再调用解锁后的工具；设置 `MCP_MC_EAGER=1` 时工具已全部注册，可直接调用。

### 渐进式披露

默认情况下，MCP server 启动时只暴露 `get_status`，其余工具在需要时才注册，避免把大量工具定义一次性塞进模型上下文。如果客户端收不到工具列表变更通知，设置 `MCP_MC_EAGER=1` 可改为启动即全量注册：

```json
{
  "mcpServers": {
    "minecraft": {
      "command": "node",
      "args": ["/绝对路径/mcp-for-minecraft/mcp-server/dist/index.js"],
      "env": { "MCP_MC_EAGER": "1" }
    }
  }
}
```

eager 模式下工具列表在连接时固定，断线不会重新隐藏；`get_status` 仍可用于检查游戏是否可达，返回值中 `toolMode` 为 `"eager"`。

渐进式披露的解锁行为：

| 调用 `get_status` 时的状态 | 行为 |
|---|---|
| 游戏未启动 / bridge 不可达 | 返回提示：启动带 mod 的游戏并进入世界；工具保持隐藏 |
| 游戏已启动但未进入世界 | 返回提示：加入单人世界或服务器；工具保持隐藏 |
| 已进入世界 | 动态注册其余工具（自动发送 `notifications/tools/list_changed`），并在结果中返回全部工具定义 |
| 解锁后掉线（bridge 断开） | 自动禁用其余工具并通知客户端隐藏；下次 `get_status` 检测到在线后重新解锁 |

客户端支持 tool list changed 通知时会立即看到新工具；不支持时重新连接 MCP server 也能获取解锁后的工具列表。

## MCP 工具

| 工具 | 说明 |
|---|---|
| `get_status` | 首个调用；检查连接与世界状态，在线时解锁其余工具并返回它们的完整定义 |
| `run_build_script` | 执行 JS 建筑脚本并放置方块；`dryRun` 只统计不放置 |
| `get_palette` | 按 category/tag 查询方块调色板（id、平均色、分类、tags） |
| `find_blocks_by_color` | CIELAB 最近色查找 |
| `get_player_state` | 坐标、维度、朝向、权限、当前放置策略、任务进度 |
| `capture_view` | Freecam 截图，支持 `lookAt`/`pos`/`yaw`/`pitch` |
| `undo_last_job` | 撤销最近一次构建（best effort） |
| `cancel_job` | 取消当前/排队任务 |

## 脚本 DSL

全局对象：`b`（builder）、`palette`、`player`、`console`。坐标均为绝对方块整数。

```js
const o = b.origin();                       // 玩家脚下方块坐标
const wall = palette.nearest('#d8c8a8', { category: 'planks' });

b.box(o, o.add(11, 0, 11), 'stone_bricks'); // 实心长方体
b.walls(o.add(2, 1, 2), o.add(9, 4, 9), wall); // 四周墙
b.clear(o.add(3, 1, 3), o.add(8, 3, 8));    // 掏空
b.sphere(o.add(6, 8, 6), 2, 'glass');       // 球体
b.set(o.add(6, 9, 6), 'minecraft:glowstone');
console.log(b.count());                     // 已记录方块数
```

- 区域/向量：`b.at(x,y,z)`、`.add(dx,dy,dz)`、`.above(n)`、`.below(n)`、`.north/south/east/west(n)`
- 形状：`b.box / b.fill / b.hollow / b.walls / b.line / b.sphere / b.cylinder / b.clear`
- 重着色：`b.replace(from, to, match, block)`，`match` 支持方块 id、`"minecraft:oak_*"`、数组或 `true`
- 带属性方块：`"oak_stairs[facing=north,half=bottom]"`
- 调色板：`palette.nearest(hex, {category|tag})`、`palette.find(hex, {k})`、`palette.byTag(tag)`、`palette.byCategory(name)`、`palette.categories()`、`palette.random(opts)`

## 放置策略与限制

| 策略 | 条件 | 速率 | 说明 |
|---|---|---|---|
| `direct` | 单人/整合服务端 | 8192 方块/tick | 直接调用 `ServerLevel.setBlock` |
| `command` | 权限等级 ≥ 2 | 256 方块/tick | 合并为 `/fill` 区间，单条上限 32768 |
| `emulated` | 创造模式、无 OP | ~5 方块/s | 切手持物品 + 发 use-on-block 包；仅限触及范围内；目标需有相邻支撑方块 |

- 无 OP 的联机服务器只能用 `emulated`：超出触及范围的方块会被跳过并在结果中报告。
- 撤销基于修改前的客户端世界状态，联机模式为 best effort。
- 调色板在进入世界后构建（tag 需要世界数据），结果缓存到 `config/mcp-for-minecraft/palette.json`。

## 开发

```bash
./gradlew runClient     # 开发客户端
./gradlew runServer     # 开发专用服务器（需 run/eula.txt）
cd mcp-server && npm run check   # 类型检查
```

沙箱通过 `node:vm` 隔离：DSL 在上下文内定义，用户代码接触不到宿主对象（无 `require/process`）。WebSocket 仅绑定 `127.0.0.1` 且不做鉴权，本机任意进程都可以连接并操作游戏。

## TODO

- 截图分辨率跟随窗口，未做自定义分辨率渲染。
- 模拟放置不移动玩家；大范围无 OP 建造需玩家自行移动或分区域施工。
