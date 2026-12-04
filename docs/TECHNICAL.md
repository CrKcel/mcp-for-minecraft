# 技术文档

本文档收录 mcp-for-minecraft 的技术细节：通信协议、按能力域组织的 MCP 工具参考（感知/建造/生存/会话/直通）、脚本 DSL、装饰与地形、预览、放置策略、投影导出、沙箱与构建发布。概念概述与快速上手见 [README](../README.md)；代码结构与开发约定见 [AGENTS.md](../AGENTS.md)。

- [通信与协议](#通信与协议)
- [MCP 工具](#mcp-工具)
- [渐进式披露](#渐进式披露)
- [主界面世界会话工具（会话域）](#主界面世界会话工具)
- [生存模式工具（生存域）](#生存模式工具)
- [反应式事件与聊天](#反应式事件与聊天)
- [查询与落地（感知域）](#查询与落地)
- [脚本 DSL（建造域）](#脚本-dsl)
- [装饰（方块实体与实体）](#装饰方块实体与实体)
- [放置策略与限制](#放置策略与限制)
- [投影导出（可选 Litematica 集成）](#投影导出可选-litematica-集成)
- [地形检查与整备](#地形检查与整备)
- [预览与诊断](#预览与诊断)
- [沙箱与调试](#沙箱与调试)
- [CI / CD](#ci--cd)
- [TODO](#todo)

## 通信与协议

两头通信使用 **protocol 12**，必须同时重新构建/安装；版本不一致时世界工具会返回明确的协议错误。两端职责与代码结构见 [AGENTS.md](../AGENTS.md)。

protocol 迭代记录：

- protocol 4：job 数据使用方块字典 + 整数数组编码
- protocol 5：新增 `run_command`
- protocol 6：新增装饰用的 `dataOps`（方块实体 SNBT）与 `entityOps`（实体），并扩展方块实体/实体查询
- protocol 7：新增 compact 方块查询、状态过滤与 palette `full` 元数据
- protocol 8：新增 terrain 世界查询（地面/水域/植被/生物群系）与地形统计/整备
- protocol 9：新增 `survival` 消息族（行走/战斗/背包/挖掘/物品使用的生存工具集）
- protocol 10：新增 `session` 消息族（主界面世界会话：列出/创建/打开世界、连接服务器、退出世界）
- protocol 11：新增 `event` 事件流（每连接独立 streamId/seq）、`events` 订阅消息族与 `chat` 发送消息族（read_chat/send_chat/subscribe_events/read_events/watch_for）
- protocol 12：`survival` 消息族扩展生存闭环 op（recipeQuery/craft/containerOpen/Read/Close/Transfer/workstation/villager/equipmentState/equipmentAction），`state` 增加 `openMenu`、`stop` 增加 `closedScreen`、`dig` 增加 `autoTool`

`exportJob`（litematic 投影导出）是 protocol 8 的向后兼容扩展：新 server 对旧 mod 调用导出会得到明确的 unknown message type 错误。

## MCP 工具

工具按能力域分组。默认渐进式披露：启动时只暴露 `get_status`，调用后按游戏状态解锁其余工具，规则见「渐进式披露」。

### 状态

| 工具 | 说明 |
|---|---|
| `get_status` | 首个调用；检查连接与世界状态，按当前状态解锁其余工具并返回摘要，规则见「渐进式披露」 |
| `get_player_state` | 坐标、维度、朝向、权限、暂停/焦点状态、FOV/aspect、任务进度、撤销深度 |
| `get_job_history` | 最近 50 个构建/撤销/导出任务：状态、bbox、跳过原因、警告、撤销深度 |

### 感知

| 工具 | 说明 |
|---|---|
| `query_blocks` | 查询长方体区域的方块；默认跳过空气，返回命中/截断统计与按方块 id 的计数；`summary:true` 额外给出完整状态计数；`filter` 支持 id、前缀和状态模式（如 `oak_stairs[shape=outer_*]`）；`compact:true` 返回 blockTable + `[x,y,z,index]` cells，适合大区域；`includeData:true` 附带告示牌/旗帜/容器等方块实体的 SNBT |
| `query_entities` | 查询区域内的装饰实体（物品展示框、盔甲架、画等），返回类型、UUID、坐标、朝向，可选 `includeNbt` |
| `get_heightmap` | 查询矩形区域每列高度与顶部方块：默认地表高度（原版高度图，可能是树冠/水面），`ground:true` 改为植被/雪层/流体之下的地面高度（地基用，最多 65,536 列）；聚合统计或找平地用 `inspect_terrain` |
| `inspect_terrain` | 地形报告 + 平地选址：高度统计/直方图、坡度与平整度、地表材质、水域深度、植被、生物群系；传 `site:{width,depth,tolerance,...}` 返回互不重叠的候选站点（地面高度、建议 Y、填挖量、评分）；大区域自动降采样并标注 |
| `get_palette` | 按 category/tag 查询方块调色板（id、平均色、分类、tags）；传 `hex` 时改为 CIELAB 最近色查找（按距离排序，可配 `k`） |
| `capture_view` | Freecam 离屏截图（不改变可见视角）；`mode` 选择取景方式：`camera`（默认，玩家视角或 pos/lookAt/yaw/pitch）、`framing`（`bbox`+`view` 自动取景，`view:"inside"` 室内眼平视角）、`multi`（`views` 一次拍 1–6 个角度）；`width`/`height`（默认 1280×720，multi 960×540）、可选 `maxWidth` 降采样、`fov`、`settleTicks`；返回相机/区块编译警告 |

### 建造

| 工具 | 说明 |
|---|---|
| `run_build_script` | 执行 JS 建筑脚本并放置方块/装饰；支持 `anchor`；`worldSample.heightmap/blocks` 预取高度图或已有方块并注入 `world.*`；`mode` 选择交付方式：`place`（默认）放置、`dryRun` 输出统计、`preview` 返回等轴测 PNG（iso/back/top，无需 OP；`previewFocus` 放大细节区域，`previewContext` 默认以暗色画出周围已有方块，`previewHtml` 额外生成 three.js 交互预览）、`export` 导出投影文件（无需 OP，可选 `litematicName`）；`autoState` 默认自动补全楼梯 shape 与栏杆连接 |
| `get_scripting_guide` | 返回 `run_build_script` 的完整 DSL 参考（全部 helper、材质、装饰、three.js）；工具描述内只带速查表 |
| `edit_terrain` | 参数化地形整备：`flatten` 平整到 `y`（或按 `target` mean/median/min/max 推导）、`smooth` 平滑、`paint` 换地表；支持分层材质、`edgeBlend` 区域外过渡、`clearAbove` 清植被、`skipWater`、与 `run_build_script` 相同的 `mode`（place/dryRun/preview/export）；自动取 step=1 地形并拒绝未加载区域/埋玩家 |
| `undo_last_job` | 撤销最近一次构建，可连续调用，最多回滚最近 10 个任务 |
| `cancel_job` | 取消当前/排队任务 |

### 生存

| 工具 | 说明 |
|---|---|
| `get_survival_state` | 生存状态：生命/饥饿/饱和/氧气/经验/游戏模式/护甲值/药水效果/手持物品/速度/当前动作/Baritone 可用性 |
| `scan_entities` | 附近生物雷达（按距离排序）：UUID、类型、名称、坐标、距离、生命值、是否敌对；供 attack/follow/look_at 引用 |
| `manage_inventory` | 读取背包（快捷栏/主背包/盔甲/副手/物品计数/打开的容器，含 kind/roles/progress）并执行 select/swap/move/drop/dropAll 槽位操作 |
| `manage_equipment` | 读取当前装备；穿/脱护甲与副手；`best` 自动穿最佳护甲、按目标方块选最佳工具、选最佳武器（dryRun 只报告候选） |
| `query_recipe` | 查询配方：产物/材料/工作站/是否已解锁与可合成；单人查服务端全量，多人只含配方书已解锁条目 |
| `craft_item` | 按配方书合成：2×2 背包或 3×3 工作台，支持数量、dryRun、tablePos、keepOpen；缺材料返回 `missing_materials` |
| `manage_container` | 打开/读取/关闭箱子、木桶、潜影盒、熔炉类等容器；返回槽位 roles 与熔炉 burn/cook 进度 |
| `transfer_items` | 在打开的容器与背包间精确存取（direction 或显式槽位、item/count/dryRun）；自动跳过结果槽并清理光标 |
| `use_anvil` | 铁砧合并/修复/重命名，返回等级消耗并取回产物；等级不足不误取 |
| `enchant_item` | 附魔台读取 3 个报价（等级/青金石/线索/可用）并执行指定 option；缺等级/青金石返回业务状态 |
| `use_grindstone` | 砂轮去魔/修复并取回产物；不可处理返回 `no_result` |
| `trade_villager` | 读取村民/流浪商人的完整报价（含第二页）并按 index 交易；缺货/缺钱/报价变化返回明确状态 |
| `look_at` | 视角对准坐标、实体或绝对 yaw/pitch |
| `walk_to` | 控制真实玩家走到目标坐标；原生转向引擎（自动跳步/卡住检测）或 Baritone A*（超过 48 格自动选用）；返回 arrived/timeout/stuck |
| `follow_entity` | 跟随实体一段时间（保持指定距离），目标消失自动结束 |
| `attack_entity` | 近战攻击：自动接近、等攻击冷却、可选跳跃暴击；到挥击次数/目标死亡/超时结束 |
| `use_item` | 按住右键使用手中物品（吃食物/喝药水/举盾/拉弓/桶/珍珠） |
| `interact_block` | 右键方块（门/箱子/拉杆/工作台/床等）；可选 sneak |
| `place_block` | 以生存规则从手持物品放置方块到指定面（搭路/搭塔核心原语） |
| `dig_block` | 生存挖掘单个方块（真实挖掘进度与工具规则），`autoTool:true` 自动切最佳工具，掉落物需走近拾取 |
| `stop_actions` | 急停：取消当前持续动作、释放所有合成按键、停止 Baritone、关闭工具自己打开的容器/工作台界面 |

### 会话

| 工具 | 说明 |
|---|---|
| `list_worlds` | 【主界面】列出单人存档：目录 id（`levelId`，供 `open_world` 用）、名称、游戏模式、版本、最后游玩时间，以及损坏/锁定/需手动转换/不兼容等健康标志 |
| `create_world` | 【主界面】创建并进入新世界：`worldType` 普通/超平坦/大型生物群系/放大器，`gameType`（默认创造）+ `hardcore`、`difficulty`、`allowCommands`（默认开）、`seed`、`generateStructures`、`bonusChest`；等待进入完成后返回结果 |
| `open_world` | 【主界面】打开已有存档并进入：传 `levelId` 或显示名（自动经存档列表反查）；等待进入完成 |
| `connect_server` | 【主界面】连接多人服务器（`host` 或 `host:port`，SRV 解析同游戏内菜单）；等待加入完成，失败时游戏会显示错误界面并返回 `joined:false` |
| `leave_world` | 保存并退出当前世界回主界面；之后调 `get_status` 重新启用会话工具集，即可切换存档/服务器 |

### 反应式与聊天

| 工具 | 说明 |
|---|---|
| `subscribe_events` | 配置事件采集（**全量替换**，无参数恢复默认）：`events` 选择事件类型，`entityNear` 开启实体接近雷达（半径 ≤96、可选类型/hostile、重进冷却），`blockRegions` 开启方块区域 diff（最多 4 个区域、合计 ≤4096 方块）。默认采集 chat/system/health/hurt/death/player_join/player_leave/world_join/world_leave；`events:[]` 可完全关闭 |
| `read_events` | 带游标的事件增量读取：传上次结果的 `nextCursor` 作 `since` 只取更新事件；`types` 过滤类型；结果含 `nextCursor`（已扫描水位）、`hasMore`、`continuous`/`gaps`（断线/溢出丢失）与 `streamReset`（游标来自旧 stream）。首次使用自动安装默认订阅 |
| `read_chat` | 聊天读取：默认只读玩家聊天，`includeSystem:true` 加系统/命令反馈消息；`since`/`limit` 同 `read_events`。每条含 `text`（展示文本）、`content`（原始内容）、`sender {name,uuid}` 或 null（未签名/插件消息）、`signed` |
| `send_chat` | 发送聊天：无 `target` 为公开聊天（原版签名路径），有 `target` 为私聊（`/msg`）。单行 ≤256 字符，前导 `/` 被拒绝（用 `run_command`）；`accepted:true` 仅表示客户端已发送，不承诺送达/目标在线/服务器接受 |
| `watch_for` | 一次性等待：`condition` 为预定义条件（`chat` 子串/正则/sender、`health_below`、`hurt`、`death`、`entity_near`、`player_join`/`player_leave`、`block_change` 区域），命中首条事件即返回 `{status:"matched", event, nextCursor}`。默认只等未来事件，传 `since` 先回放缓冲；`health_below`/`entity_near` 会触发即时快照，已满足的条件立即完成。`timeoutSeconds` 默认 30、上限 300，超时是正常结果；断线/离开世界/客户端取消/失效游标为错误 |

### 直通

| 工具 | 说明 |
|---|---|
| `run_command` | 以玩家身份执行游戏指令并返回反馈，反馈不回显到玩家聊天；前导 `/` 可省略。单机走集成服务端，联机在客户端发送并抓取聊天反馈；单机/联机的差异与限制见「放置策略与限制」 |

## 渐进式披露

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

eager 模式下工具列表在连接时固定，断线不会重新隐藏，也不按游戏模式切换工具集；`get_status` 仍可用于检查游戏是否可达，返回值中 `toolMode` 为 `"eager"`。

渐进式披露的解锁行为：

| 调用 `get_status` 时的状态 | 行为 |
|---|---|
| 游戏未启动 / bridge 不可达 | 返回提示：启动带 mod 的游戏并进入世界；工具保持隐藏 |
| 游戏已启动但在主界面 | 动态注册**会话工具集**（`list_worlds`/`create_world`/`open_world`/`connect_server`，`menuToolkit` 为 `"enabled"`），AI 可自行创建/进入世界或连接服务器；建造/生存工具保持隐藏 |
| 已进入世界（生存/冒险） | 切换为建造/查询工具（含反应式与聊天）**和** 生存工具集（自动发送 `notifications/tools/list_changed`），返回各工具的一句话摘要，`survivalToolkit` 为 `"enabled"`，会话工具集换出（`leave_world` 仍可用） |
| 已进入世界（创造/旁观） | 只注册建造/查询工具（含反应式与聊天）；生存工具集保持隐藏（`survivalToolkit` 为 `"hidden"`），提示 `/gamemode survival` 后再次调用可解锁 |
| 解锁后切换游戏模式 | 下次 `get_status` 自动重新披露（生存系模式启用生存工具集，否则禁用）；`stop_actions` 始终可用，保证切换时正在执行的动作总能急停 |
| 解锁后掉线（bridge 断开） | 自动禁用其余工具并通知客户端隐藏；重连后按当前状态恢复（主界面恢复会话工具集，在世界内恢复建造/生存工具），下次 `get_status` 再校验 |

客户端支持 tool list changed 通知时会立即看到新工具；不支持时重新连接 MCP server 也能获取解锁后的工具列表。

## 主界面世界会话工具

会话工具集在**主界面**（游戏已启动、未进入世界）工作，让 AI 无需玩家操作即可进入游戏，各工具参数见「MCP 工具」表。创建/打开/连接只负责启动原版异步流程，工具会轮询等待进入完成并在结果中报告 `joined`；超时不代表失败——可能仍在加载或游戏里弹出了错误/版本确认界面，调 `get_status` 复查。

`leave_world` 在世界内保存并退回主界面，与会话工具形成闭环。切换的完整循环：`leave_world` → `get_status`（解锁会话工具）→ `open_world`/`create_world`/`connect_server` → `get_status`（切换回建造/生存工具）。

eager 模式下 mod 端对在世界内调用创建/打开/连接返回明确的 `in_world` 错误。版本不兼容/损坏的存档可能停在游戏内交互界面上，`list_worlds` 的标志位用于提前避开。

## 生存模式工具

生存工具集驱动**真实玩家客户端**：合成按键输入、原版容器点击、真实的攻击冷却与挖掘进度——一切遵循生存规则（没有免费方块，摔落伤害、饥饿和敌对生物都是真的）。与建造工具互不干扰；同一时间只允许一个持续动作（walk/follow/attack/dig/useItem/craft/containerOpen/containerTransfer/workstation/villager/equipmentAction），提交新动作会取消旧动作，`stop_actions` 立即全部停止并关闭工具打开的界面。

工具按游戏模式披露（规则见「渐进式披露」）：仅在生存/冒险模式注册，`stop_actions` 除外。模式取自 playerState 的 `gameMode` 字段；旧版 mod 未上报时退回 `creative`/`spectator` 标志判断（生存与冒险不可区分，均保留工具集）。

- **移动**：`walk_to` 的 `engine:"native"` 朝目标转身前进、自动跳单格台阶，约 4 秒无进展报告 `stuck`；`engine:"baritone"`（或 `auto` 且距离 > 48 格）在安装 Baritone 后使用 A* 寻路（可爬梯、挖掘、搭桥）。`follow_entity` 的目标消失后自动结束。
- **战斗**：`attack_entity` 自动接近、等攻击冷却、可选跳跃暴击；敌对生物会反击，先看 `get_survival_state` 并备好装备与食物。
- **物品与容器**：`manage_inventory` 的槽位操作用 raw 槽位号，打开的容器槽位会列在查询结果里；`manage_container` 打开/读取/关闭容器并给出 roles 与熔炉进度，`transfer_items` 按方向或显式槽位搬运（结果槽自动跳过、光标结束前清空）；`use_item` 按住右键使用（吃/喝/举盾/拉弓）。
- **合成与工作台**：`query_recipe` 查配方与材料，`craft_item` 通过原版配方书 `handlePlaceRecipe` 填入 2×2/3×3 网格并逐 tick 取回产物，结束后清理网格；`use_anvil`/`enchant_item`/`use_grindstone` 复用同一菜单会话，失败保留界面避免丢物品。
- **交易与装备**：`trade_villager` 读取完整报价（含分页）并按 index 交易，每次交易前重读成本与库存；`manage_equipment` 支持穿脱、最佳护甲、按目标方块选最佳工具与最佳武器，`dig_block autoTool` 复用工具评分。
- **方块交互**：`place_block` 以生存规则从手持物品放置（`face` 指定贴合面），`dig_block` 受工具等级与挖掘时间影响，掉落物需走近拾取。
- **Baritone 是可选前置**：未安装时全部功能可用（`walk_to` 退回原生引擎，远距离会提示），安装后（fabric mod id `baritone`）自动启用 A*；集成为反射式，不挑小版本。

典型生存闭环：`query_recipe` 找木板/工作台 → `craft_item` 合成工具 → `manage_equipment best tool` 换装 → `dig_block autoTool:true` 采集 → `manage_container open` + `transfer_items` 存矿 → `manage_container read` 看熔炉进度并取回产物 → `trade_villager` 换食物 → `scan_entities` + `attack_entity` 清理威胁 → 危险时 `stop_actions` 急停。

## 反应式事件与聊天

反应式能力把「盲轮询」升级为「事件驱动」：mod 采集游戏事件并按 WebSocket 连接推送，MCP server 保存最近 1000 条事件、提供游标读取与一次性等待。工具集在世界内所有游戏模式披露（与建造工具同组），无需 OP。

- **事件流模型**：每条订阅连接拥有独立 `streamId`；事件按 `seq` 从 1 连续递增（同一连接内重新配置订阅、切换世界/维度都不重置）。游标是不透明字符串 `<streamId>:<seq>`，`since` 为排他语义；`read_events` 的 `nextCursor` 是本次扫描的水位（含被过滤的事件），避免反复扫描无关事件。断线重连后新 `streamId`、`seq` 重新从 1 开始——旧游标被报告为 `streamReset`，`continuous:false` 与 `gaps` 表示丢失范围（at-most-once；mod 不保存历史）。
- **默认事件集**：`chat`、`system`、`health`、`hurt`、`death`、`player_join`、`player_leave`、`world_join`、`world_leave`。`entity_near` 与 `block_change` 为可选，需在 `subscribe_events` 中显式开启。
- **聊天**：接收端注册 `CHAT`、`GAME` 与 `GAME_CANCELED`——`GAME` 与 `GAME_CANCELED` 互斥触发同一条系统消息，二者合并记录一次（被 `run_command` 隐藏的反馈以 `visible:false` 出现）。sender/content 可能为 null（未签名/插件消息）。发送端公开聊天走原版签名路径（`ClientPacketListener.sendChat`），私聊走 `/msg`；`accepted` 仅代表客户端已发送。自己发的消息不会本地伪造，经服务器回显正常采集。
- **生命/受伤/死亡**：每 tick 对比血量/吸收值/受伤动画快照。血量变化发 `health`（`snapshot:true` 表示订阅时的即时快照）；有效生命下降或受伤动画开始发 `hurt`（`amount` 为有效下降量，可为 0）；死亡发一次 `death`。重生与维度切换会重建基线，不伪造事件；P0 不报告攻击者（客户端归因不可靠）。
- **实体接近**：`entityNear` 开启后每 5 tick 扫描一次半径内生物（只算客户端可见实体），新进入的实体发一次 `enter`（按距离优先，每轮最多 32 条，重进冷却默认 40 tick）；持续在范围内不重复。订阅快照（`snapshot:true`）以 `transition:"snapshot"` 报告当前范围内实体且不触发重进冷却。
- **玩家进出**：每 5 tick 对比在线玩家列表，新 UUID 发 `player_join`、消失发 `player_leave`（带最后已知名称）；改名只更新名称；首次进世界只建基线。
- **方块区域**：每 10 tick 对订阅区域做快照 diff（只比较方块状态，不含容器/告示牌 NBT）。`block_change` 事件合并一轮内的多个变化，`changes` 最多 256 条（`truncated:true` 表示更多）、`changeCount` 为真实数量。区块未加载时跳过本轮并把未知当未知（不当作空气），基线与维度不匹配或区块卸载恢复时发 `reset:true` 事件（不触发 `watch_for(block_change)`）。
- **watch_for**：在 MCP server 的事件流上按条件等待，命中首条匹配事件即返回；默认只等待未来事件（传 `since` 先回放缓冲）。条件所需的采集（事件类型、雷达参数、方块区域）会自动并入订阅；`health_below` 与 `entity_near` 会附带快照，因此「当前已满足」的条件立即完成。超时是正常结果（`status:"timeout"`）；bridge 断线、离开世界、客户端取消与失效游标是错误。取消信号来自 MCP 客户端的请求取消；watch 超时后订阅保持不自动回滚——用 `subscribe_events` 全量重配来停止不需要的采集。
- **多连接**：订阅配置、stream 与 seq 按连接隔离（事件用定向 send，不走 job 式广播），多个 MCP server 可同时连接互不干扰。

## 查询与落地

推荐先查询再建造：

1. `get_heightmap` 获取目标区域每列高度：默认是**地表高度**（原版高度图，`ys` 是最上层方块的 Y，可能是树冠或水面），地面建筑从 `ys + 1` 开始；传 `ground:true` 改为**地面高度**（植被、雪层、流体之下的完整固体方块，与 `inspect_terrain`/`edit_terrain` 同一定义），地基/找平用这个。未加载列为 `null`。
2. `query_blocks` 检查区域内已有方块或结构。
3. 调用 `run_build_script` 时传 `anchor: [x, y, z]`，脚本里的 `b.origin()` 就是该坐标；`player.block` 始终是玩家的真实脚下方块。未传 `anchor` 时，`b.origin()` 退化为脚本开始时的玩家位置快照。

也可以让 `run_build_script` 在运行沙箱前直接预取高度图或方块，脚本内用 `world.height(x,z)` / `world.topBlock(x,z)` / `world.loaded(x,z)` 贴合地形，或用 `world.getBlock(x,y,z)` / `world.blocks(from,to)` / `world.eachBlock(from,to,fn)` 读取已有结构：

```js
{
  anchor: [x, y, z],
  worldSample: {
    heightmap: { from: [x1, z1], to: [x2, z2], includeTopBlock: true },
    blocks: { from: [x1, y1, z1], to: [x2, y2, z2], limit: 65536 }
  },
  script: `
    const o = b.origin();
    for (let dx = 0; dx < 8; dx++) {
      const h = world.height(o.x + dx, o.z);
      if (h !== null) b.set([o.x + dx, h + 1, o.z], 'stone');
    }
    // 读取后复用已有楼梯/栏杆
    if (world.getBlock(o.x, o.y, o.z)?.startsWith('minecraft:oak_stairs')) {
      b.snapshotRegion(o, o.add(5, 4, 5), { offset: [10, 0, 0], rotate: 90 });
    }
  `
}
```

`world.getBlock` 返回完整状态字符串，采样范围外或未包含的方块返回 `null`；`world.blocks` 返回 `{x,y,z,block}` 列表。`worldSample.blocks` 默认跳过空气，设置 `includeAir:true` 才会包含。方块采样超过 `limit` 时结果会标记 `truncated`，建议只取需要改造/复制的范围。

`b.snapshotRegion(from,to,{offset,rotate,mirror,match,includeAir,deriveStates,overwrite})` 会把已有方块导入为本次任务的写入；`deriveStates` 默认剥离楼梯 `shape` 与栏杆连接状态，让它们在新位置重新推导；`deriveStates:false` 可保留原状态。

`worldSample.terrain` 预取地形地面数据（忽略树叶、原木、雪层、植物和流体），注入 `world.groundY(x,z)`、`world.surface(x,z)`、`world.waterDepth(x,z)`、`world.biome(x,z)` 和 `world.terrainLoaded(x,z)`。`world.height` 仍是地表高度（可能为树冠或水面），地基请用 `world.groundY`。`b.terrain.*` 使用绝对 `[x,z]` 坐标，要求地形采样 `step=1`，且只能在脚本顶层调用：

```js
const stats = b.terrain.flatten({
  from: [o.x - 8, o.z - 8], to: [o.x + 20, o.z + 20],
  y: o.y, edgeBlend: 4, clearAbove: 6,
  layers: { top: 'grass_block', filler: 'dirt', deep: 'stone' }
});
console.log(stats.modified);   // 返回 columns/loaded/modified/filled/carved/cleared/skipped/ops/warnings
```

`b.terrain.smooth({...})` 先对邻域高度做平均，再按同一套填挖规则落地；`b.terrain.paint({from,to,material,depth,skipWater})` 只替换地表方块、不改变高度。它们与 `edit_terrain` 使用同一实现；不传 `worldSample.terrain` 或 step>1 会明确报错。

未传 `worldSample` 时 `world` 为 `null`；采样范围外或未加载列为 `null`。

单人时查询直接读整合服务端，即使客户端画面暂停/失焦也返回权威数据；联机时回退到客户端世界，并在结果中标记 `source: "client"`。查询不会强制加载或生成区块，未加载区块会被跳过并报告。

## 脚本 DSL

全局对象：`b`（builder）、`mat`（材质）、`palette`、`player`、`world`（传入 `worldSample` 时可用）、`console`、`rng/noise2/noise3/fbm2`、`THREE`（three.js 核心）。坐标均为绝对方块整数。

```js
const o = b.origin();                       // run_build_script 传入的 anchor；未传时为脚本开始时的玩家位置
const stone = mat.family('stone_bricks');   // 自动带 stairs/slab/wall 形式
const roofMat = mat.family('dark_oak_planks');

b.box(o, o.add(11, 4, 9), stone);           // 实心主体
b.clear(o.add(2, 1, 2), o.add(9, 3, 8));    // 掏空
b.window({ at: o.add(3, 1, 0), facing: 'south', width: 2, height: 2,
           glass: 'glass_pane', frame: 'dark_oak_planks' });
b.roof({ base: o.add(-1, 5, -1), size: [13, 11], height: 4,
         type: 'hip', material: roofMat }); // 坡屋顶，转角 shape 自动推导
b.cornice({ at: o.add(-1, 4, 0), face: 'south', length: 13, material: roofMat });
b.stair({ at: o.add(12, 0, 0), facing: 'west', material: stone }); // 缺少 shape 时自动推导
b.balustrade({ from: o.add(0, 1, -1), to: o.add(11, 1, -1),
               material: roofMat, postEvery: 4 });
b.set(o.add(6, 9, 6), 'minecraft:glowstone');
console.log(b.count());                     // 已记录方块数
```

- 区域/向量：`b.at(x,y,z)`、`.add(dx,dy,dz)`、`.above(n)`、`.below(n)`、`.north/south/east/west(n)`
- 形状：`b.box / b.fill / b.hollow / b.walls / b.line / b.sphere / b.cylinder / b.cone / b.clear / b.each`
- 几何构件：`b.roof`（gable/hip/shed/pyramid/flat）、`b.window`、`b.door`、`b.stairsRun`、`b.railing`、`b.column`
  - 屋顶自动使用材质的 stairs 形式；`gableEnds` 可指定山墙端面材质，`shell:true` 生成空心屋顶（省 op）
  - `hip` 会在矩形底座上形成短屋脊；`pyramid` 按比例收缩到中心，二者不再等价
  - 窗会挖开 1 块厚的墙并放置玻璃/窗框；玻璃板连接在脚本结束时由最终布局推导
  - `b.door` 一次放置上下两格，支持 facing/hinge/open
- 精细结构 helper：
  - `b.stair({at, facing?, half?, shape?, material})`、`b.slab({at, type?, material})`、`b.trapdoor({at, on?, facing?, half?, open?, material})`、`b.fenceGate({at, facing?, open?, material})`
  - `b.stairPath({from, points?, to?, width?, rise?, material})`：L 形/多次转向的楼梯；`b.slabRun({from, to, width, type, material})`
  - `b.sill` / `b.trim` / `b.cornice` / `b.shutter` / `b.hatch` / `b.louver` / `b.balustrade` / `b.pergola` / `b.trellis` / `b.arch`
  - `b.arch` 是方块化的圆拱/平拱/弧拱开口或贴面，`at` 是开口左下角，宽度 7 以上弧线更自然；需要更精细的弧线时用 `b.stamp` 或手动楼梯
  - `b.mount({at, face}, fn)`：局部坐标 `x=右、y=上、z=外`，回调内方块状态会随墙面旋转
  - `b.stamp(patternRows, {at, face, legend, mirror?})`：用字符矩阵写立面；空格/`.` 跳过，`_` 放空气
  - 朝向约定：楼梯 `facing` 是高侧/上行方向；`half=bottom|top`；半砖用 `type=bottom|top|double`；`b.trapdoor` 的 `on` 是支撑面法线方向
- 自动状态：`autoState` 默认开启，自动补全楼梯 `shape`、栏杆/墙连接与 `in_wall`（细节见「预览与诊断」）；显式属性优先，`autoState:false` 可关闭
- 区域编辑：`b.copyRegion(from, to, {offset, rotate?, mirror?, match?, includeAir?})`、`b.moveRegion(...)`
  - 对已提交的方块做复制/移动/旋转/镜像，适合“造一半再镜像”；返回处理的方块数
  - `moveRegion` 会先删除源区域，再写入目标区域
- 世界读取与复用：传入 `worldSample.blocks` 后可用 `world.getBlock(x,y,z)`、`world.blocks(from,to)`、`world.eachBlock(from,to,fn)`；`b.snapshotRegion(...)` 导入已有结构（使用世界坐标，建议在脚本顶层调用，不要放进 `b.group` 回调；`deriveStates` 行为见「查询与落地」）
- 地形：传入 `worldSample.terrain` 后可用 `world.groundY/surface/waterDepth/biome/terrainLoaded`；`b.terrain.flatten/smooth/paint` 支持平整、平滑和换地表，返回统计对象；参数含义见「地形检查与整备」，需要 `step=1` 且不要放进 `b.group`
- 材质：`mat.family(id, opts?)` 按名称查找同族的 `_stairs/_slab/_wall/_fence/_fence_gate/_pane/_trapdoor/_door`；`mat({block, variants, stairs, slab, wall, fence, fence_gate, pane, trapdoor, door, seed})`
  - `variants` 支持 `[block, weight]`、`{block, weight}` 或字符串；权重总和 ≤1 时剩余部分用主方块，>1 时按权重归一化
  - 变体按坐标确定，固定 `seed` 可复现；`group` 默认在局部坐标选取变体，重复副本花纹一致
- 变换/重复：`b.group({at, rotate, mirror, variantSpace, repeat:{count, step}}, fn)`，`rotate` 必须是 90 的倍数
  - 回调内坐标相对 group 原点；方块状态（facing/axis/shape/hinge/连接）会随旋转/镜像重映射
  - `repeat.step` 是世界坐标方向；`variantSpace:"world"` 让每个副本按世界坐标取变体
  - `b.array` 是 `b.group` 的别名；`copyRegion` 看不到 group 回调内尚未提交的方块
  - `b.mount` 用于把立面细节挂到 north/east/south/west 四个墙面；`b.stamp` 基于它工作
- 模式/噪声：`b.each(from, to, (pos, ix, iy, iz) => blockSpec)`；`rng(seed)`、`noise2/3`、`fbm2`
- three.js 网格：沙箱内注入了真实 `THREE` 核心，可写
  `const m = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, {depth:12}), new THREE.MeshStandardMaterial({color:0x8b5a2b})); m.position.set(...); b.mesh(m, {thickness:0.75})`
  - `THREE.Group` 的变换会生效；`InstancedMesh` 会按实例矩阵展开；`visible:false` 的节点会被跳过
  - 1 单位 = 1 方块；任意旋转通过体素化近似；`local:true` 忽略 root 自身变换，便于在 `b.group` 内使用
  - 材质颜色自动映射到最接近的调色板方块，也可传 `{material}` 覆盖；材质数组 + geometry groups 会按分组取材质
  - `mode:"shell"`（默认）生成空心壳；`mode:"solid"` 对封闭网格做内部 flood fill（开放网格会警告且不填充），可用 `interiorMaterial` 指定内部材质
  - 支持 `thickness`（默认 0.75）、`maxCells`（默认 400000）、`maxGridCells`（默认 8000000）；`b.mesh` 返回体素格数
  - 大网格可通过 `run_build_script` 的 `scriptTimeoutSeconds` 放宽沙箱时间
- 锥体：`b.cone({base, height, radius, topRadius?, block, hollow?})`，`topRadius` 缺省 0 形成尖端，`hollow` 为 1 块厚壳
- 重着色：`b.replaceRecorded(from, to, match, block)` **只修改已记录的方块**；`match` 支持 base id、完整状态（属性顺序无关）、`"minecraft:oak_*"`、数组或 `true`
- 未知方块 id、未知属性、非法属性值会在脚本阶段抛错；自动推导的状态由求解器在提交前补全，剩余非法状态在提交任务后通过 `invalidSamples` 报告
- 带属性方块：`"oak_stairs[facing=north,half=bottom,shape=inner_left]"`；`shape` 省略时会自动推导
- 调色板：`palette.nearest(hex, {category|tag})`、`palette.find(hex, {k})`、`palette.byTag(tag)`、`palette.byCategory(name)`、`palette.categories()`、`palette.random(opts)`（支持 `seed` 固定序列）
- 材质族依赖方块注册表；`mat.family` 只按命名查找存在的形式，找不到时回退到主方块（例如混凝土没有楼梯）
- 自动状态求解器在 MCP server host 侧运行，预览、dryRun 和实际提交使用同一份最终状态；求解器只补缺失属性，不会覆盖显式状态

## 装饰（方块实体与实体）

`run_build_script` 除方块外还能记录方块实体数据和装饰实体；它们会在方块全部放好后（等待 1 tick）由 mod 应用。常用 helper：

```js
const o = b.origin();
b.sign(o.add(1, 1, 0), ['WELCOME', '', 'to the', 'library'],
       { kind: 'wall', facing: 'north', wood: 'oak', color: 'black', glowing: false });
b.itemFrame(o.add(2, 2, 0), { facing: 'north', item: 'minecraft:filled_map', rotation: 0 });
b.armorStand(o.add(3, 1, 2), { facing: 'east', arms: true, pose: { head: [0, 20, 0] } });
b.banner(o.add(0, 1, 0), { kind: 'wall', facing: 'north', color: 'red',
                           patterns: [{ pattern: 'stripe_top', color: 'white' }] });
b.container(o.add(4, 1, 0), { block: 'chest', facing: 'south',
                              items: [{ slot: 0, item: 'minecraft:book', count: 3 }] });
b.flowerPot(o.add(5, 1, 0), 'oak_sapling');
```

- `b.sign` 支持 standing / wall / hanging / wall_hanging；文字最多 4 行，helper 按 26.2 的 Component 规则写入纯文本，可设置颜色、发光和上蜡，`backLines` 设置背面。手写原始 NBT 时，`messages` 应使用组件/纯文本，而不是旧的 JSON 字符串。
- `b.itemFrame` 支持六个朝向、物品旋转 0–7、发光展示框（`glow:true`）、隐形和固定；展示框/画需要反方向的支撑方块。
- `b.armorStand` 支持 Pose 各部位、ShowArms/Small/Invisible/Marker/NoBasePlate、自定义名和基础装备。
- `b.container` 支持箱子、木桶、潜影盒和雕纹书架；`items` 的 `slot` 从 0 开始，物品支持 `components`。
- `b.flowerPot` 在 26.2 通过 `potted_<plant>` 方块实现。
- 原始逃生口：`b.blockData(pos, snbt)` 与 `b.entity(type, pos, {facing, yaw, pitch, nbt})`；用于讲台书、画、架子等版本相关结构，NBT 由游戏校验。
- 装饰 op 会跟随 `b.group` 的 90° 旋转/镜像变换位置与朝向；原始 NBT 内的朝向字段不会自动改写。
- **实体（展示框/盔甲架/画）只在 direct（单人）策略可用**，方块实体装饰在两种策略都可用；限制与替代方案见「放置策略与限制」。
- `preview`/`dryRun` 会报告 `decor` 数量，但等轴测预览不渲染 NBT/实体；放置后用 `capture_view`、`query_blocks includeData` 或 `query_entities` 验证。
- 撤销会删除本次生成的实体并回填方块实体 NBT（快照与回填策略见「放置策略与限制」）；撤销移除新放置的容器时，内容可能以掉落物形式出现（原版方块破坏行为）。

## 放置策略与限制

| 策略 | 条件 | 速率 | 说明 |
|---|---|---|---|
| `direct` | 单人/整合服务端 | 8192 方块/tick | 直接调用 `ServerLevel.setBlock`；方块实体/实体装饰各 64 条/tick |
| `command` | 权限等级 ≥ 2 | 256 方块/tick | 每批先做 3D 长方体合并，再发 `/setblock`/`/fill`；方块实体用 `/data merge block`（32 条/tick），不支持实体 |
| `litematic`（导出） | 无需权限 | 即时 | 不放置方块，见下节 |

- 联机服务器必须拥有 OP 权限（等级 ≥ 2）才能建造；没有权限时自动回退为投影导出（见下节）。直接向 mod 提交的任务（旧版 server）仍会以 `no_strategy` 失败，不会回退到客户端模拟放置。
- 建造/撤销任务会绑定提交时的维度；任务开始或执行中切换维度会以 `dimension_changed` 中止，剩余方块不会写入新维度。
- 建造条件不再与创造模式绑定：单人和有 OP 的服务器均可在任意游戏模式下执行。
- 含实体的脚本（物品展示框/盔甲架/画）在 command 策略下会被拒绝；请在单人世界执行，改用 `run_command /summon`，或传 `mode:"export"` 导出（实体一并写入投影文件）。
- `command` 策略的 `/setblock`、`/fill` 无法逐块确认结果，结果中会给出 `unverified` 数量，建议用 `query_blocks` 复核。需要精确回执或执行任意指令时用 `run_command`：单机直接走集成服务端命令栈，返回 `success`/`result` 并捕获消息，反馈只返回 MCP，不进入玩家聊天（`/tellraw @s` 等显式发往玩家聊天的指令仍会显示）；联机只能在客户端发送，并在 `waitTicks` 窗口内隐藏和抓取系统聊天反馈（可能混入其他系统消息，窗口内的其他非动作栏系统消息也会被一并隐藏；`/say`、`/me` 等玩家聊天不受此限制）。
- 窗口失焦时，构建/截图会临时关闭“失焦暂停”并在结束后恢复，保证服务端持续 tick、客户端收到方块更新；结果会返回 `pauseSuppressed`、`stalePossible` 等状态。暂停/失焦期间建议用 `query_blocks` 做权威验证。
- 截图按离屏路径渲染，分辨率与游戏窗口大小无关：临时改逻辑 framebuffer 尺寸并 resize 主渲染目标，同步渲染数帧后抓取再恢复；这些帧不会呈现到屏幕，因此玩家视角不会被拉走，代价是截图瞬间有短暂卡顿。`view:"inside"` 的 `corner`/`eyeHeight`/`inset` 可调，多视角用 `maxTotalPixels` 限制总像素；相机在固体中时会自动尝试更大的 inset/下一个角落，仍失败则返回 `cameraWarnings`。
- 装饰任务的撤销顺序是先删除本次生成的实体、再恢复方块、最后回填方块实体 NBT；direct 模式在服务端写入前快照方块状态与 NBT，command 模式基于客户端快照，NBT 回填为 best effort。撤销最多保留最近 10 个任务（受总条目上限约束）；可连续调用 `undo_last_job`，跨维度撤销会被拒绝。partial undo 会保留记录以便重试。
- MCP 连接断开后会自动重连（1s→30s 指数退避，仅重连不重放请求）；`get_status` 返回 `lastError` 与 `reconnect` 状态。桥断开保留撤销/任务历史，离开世界才清空。
- 调色板在进入世界后构建（tag 需要世界数据），结果缓存到 `config/mcp-for-minecraft/palette.json`。

## 投影导出（可选 Litematica 集成）

建筑结构可以导出为 Litematica（投影）`.litematic` 文件，两种触发方式：

1. **无权限自动回退**：联机且无 OP（策略 `none`）时调用 `run_build_script` / `edit_terrain`，MCP server 不再报错，而是自动导出投影文件，结果带 `exportReason:"no_permission"`。
2. **主动导出**：任意权限下传 `mode:"export"`（可选 `litematicName`），适合先给玩家预览、或把设计交付给其他人手工建造；结果带 `exportReason:"requested"`。

- 文件由 mod 写到游戏目录的 `schematics/`（安装了 Litematica 时使用其配置的投影目录），文件名自动合法化并避免覆盖已有文件。
- **安装了 Litematica 时**，导出完成会自动把投影加载为当前选中的 placement 并摆放到建筑的原世界坐标，开启投影渲染即可看到；未安装时只写文件，可在之后安装 Litematica + Malilib 再从 Load Schematics 菜单加载，或把文件拷走。
- 方块、方块实体（告示牌/箱子等 NBT）和装饰实体（展示框/盔甲架等，含朝向）都会写入投影文件；粘贴时由 Litematica 应用，方块实体数据走与 direct 策略相同的 `loadWithComponents` 路径。
- 导出不进入 JobExecutor 的撤销体系；结果记录在 `get_job_history`（kind `export`）中。
- 过度稀疏的结构（包围盒体积超 1 亿格或打包存储超限）会被拒绝并提示缩小范围/分块导出。
- mod 对 Litematica 是**可选依赖**：编译期通过 Modrinth maven 以 `compileOnly` 引入（版本见 `gradle.properties`），运行期用 `isModLoaded` 探测，未安装时所有功能退化为"只写文件"；`fabric.mod.json` 声明 `recommends: litematica`。`.litematic` 写入器只使用原版 NBT API，格式按 Litematica 26.2 的 v7 读取逻辑实现并经过离线解码校验。

## 地形检查与整备

先 `inspect_terrain` 了解区域，需要选址时传 `site`：

```json
{
  "from": [0, 0], "to": [127, 127],
  "maxSamples": 65536,
  "site": { "width": 32, "depth": 24, "tolerance": 3, "maxWater": 0, "maxVegetation": 0.1 }
}
```

- 地面高度取“植被、雪层、流体之下的完整固体方块”，不是树叶或水面；报告同时给出地表材质、`waterDepth` 和植被 `clearance`。建筑屋顶/平台会被当作地面，必要时先 `query_blocks` 核实。
- 大区域按 `maxSamples` 自动降采样，`region.step > 1` 时结果标记为近似；需要精确列数据时缩小区域或提高 `maxSamples`。
- 选址返回互不重叠的候选矩形，包含 `groundY{min,max,mean,median}`、`suggestedGroundY`、`buildBaseY`、`estimatedFillBlocks/estimatedCutBlocks`、评分和地表统计；`near` 默认玩家位置，评分越低越好。
- 只读已加载区块；联机时 `source:"client"`，结果可能缺少未加载区块或存在延迟。

选好站点后可用 `edit_terrain` 整备：

```json
{
  "operation": "flatten",
  "from": [32, 48], "to": [63, 79],
  "y": 64,
  "edgeBlend": 4,
  "clearAbove": 6,
  "layers": { "top": "grass_block", "filler": "dirt", "deep": "stone" },
  "dryRun": true
}
```

推荐流程：`inspect_terrain` → 选站点 → `edit_terrain mode:"dryRun"` 查看填挖量 → `mode:"preview"`（默认绘制周围方块）→ 正式放置 → 如需回滚用 `undo_last_job`。

- `y` 是最终地面**顶方块**的 Y；建筑地板从 `y+1` 开始。省略 `y` 时按 `mode`（默认 median）从区域内地面高度取目标。
- `edgeBlend` 在区域外侧加一圈平滑过渡，避免整齐的悬崖；`clearAbove` 清理目标上方植被，超过高度的列会计入 `unclearedColumns`。
- `skipWater` 默认 true，不修改水域；设为 false 时只填高于水面的目标，无法排水。
- `layers` 缺省时填方沿用每列采样到的地表方块；挖方默认不重铺顶层，需要新地表时显式给 `layers.top`。
- `smooth` 使用 `iterations`/`strength`；`paint` 只换地表、不改高度，需要 `material` 和可选 `depth`。
- 正式放置要求目标区域全部加载，并会拒绝把玩家埋进新地面；`dryRun`/`preview` 只给出警告。
- 区域 + `edgeBlend` 最多 65,536 列；地形任务 op 数可能较大，建议先 dryRun，必要时提高 `maxOps`。

## 预览与诊断

`run_build_script` 传 `mode:"preview"` 时只编译脚本并返回等轴测 PNG（默认 768×768），不放置方块；`previewView` 可选 `iso`（默认）、`back`（另一侧）或 `top`（平面图）。预览会剔除完全被包围的方块，按 `palette` 平均色上色，并用全局子方块深度排序做简单面明暗：楼梯支持全部 5 种 `shape` 和上下半梯，半砖、活板门、门、栅栏门、栅栏、墙（low/tall）、玻璃板、铁栏杆、梯子、火把、灯笼等使用真实比例的子方块几何。`previewFocus:{from,to}` 可以只渲染并自动取景一个细节区域；`previewContext` 默认开启，会预取周围已有方块并以暗色作为背景，便于判断新细节是否贴合原建筑（传 `previewContext:false` 关闭）；`previewHtml:true` 额外生成自包含 three.js HTML 文件（临时目录），返回 `htmlPreview.path`，现在同样使用子方块几何，可在浏览器里旋转/缩放查看。

装饰脚本在 `preview`/`dryRun` 中会返回 `decor` 统计（`dataOps`、`entityOps`、类型/样本）；等轴测预览只画方块，验证方式见「装饰」。

`autoState` 默认开启：脚本结束后由 host 侧状态求解器扫描最终布局，补全楼梯 `shape`（straight/inner/outer、混合材质、上下半梯）、栅栏/栅栏门/墙/玻璃板/铁栏杆连接、墙的 `up` 与栅栏门 `in_wall`。显式写出的属性不会被覆盖；结果中的 `autoState` 会给出 `shapes`、`connections`、`boundarySensitive` 与警告。需要完全手写状态时传 `autoState:false`。边界上的状态建议配合 `worldSample.blocks`，否则求解器看不到任务范围外的邻居。

`mode:"preview"`、`"dryRun"` 和 `"export"` 都不要求 OP。`dryRun` 返回：

- `blocks / nonAir / air / distinct / duplicateWrites / internalOverwrites` 与按 base id 的 `counts`；`internalOverwrites` 是构件内部（窗框、屋顶楼梯等）的覆盖写入，不计入用户层面的 `duplicateWrites`；
- `maxOps / opsUsed / opsHeadroom`；
- `playerOverlap`（bbox 是否与玩家相交、盒内空气 op 数）；
- `warnings`（玩家重叠、空气 op 覆盖玩家、超大 clear 等）。

脚本编译阶段会按调色板携带的属性 schema 校验方块 id、属性名和值（未知属性、非法值、重复属性会直接抛错并带坐标）；构件自动生成的连接/楼梯状态仍由游戏在提交任务时确认，剩余非法项会出现在 `jobQueued.invalidSamples`。正式任务结果还会给出：

- `skipReasons` / `skippedSamples`：`noop`、`out_of_world`、`rejected` 等；
- `unverified`：`command` 策略无法逐块验证的数量（不计入 skipped）；
- `warnings`：玩家/附近实体位于建造区内的安全提醒；
- `get_job_history` 可回看最近 50 个任务的完整终态（包括失败、取消、策略不可用）。

## 沙箱与调试

沙箱通过 `node:vm` 隔离：DSL 在上下文内定义，用户代码接触不到宿主对象（无 `require/process`）。脚本默认在 `worker_threads` 中执行，带 768 MB 堆上限和硬超时；调优与调试变量见下表。

环境变量一览：

| 变量 | 默认 | 说明 |
|---|---|---|
| `MCP_MC_PORT` | `25585` | WebSocket 端口 |
| `MCP_MC_EAGER` | 未设置 | 设为 `1`/`true` 时启动即全量注册工具，关闭渐进式披露 |
| `MCP_MC_SANDBOX_MAX_MB` | `768` | 沙箱 worker 的堆上限 |
| `MCP_MC_SANDBOX_INLINE` | 未设置 | 设为 `1` 时在当前线程直接执行沙箱（调试用；没有堆隔离） |

## CI / CD

GitHub Actions 会在 push 与 PR 时运行 `./gradlew build`，并把 jar 作为构建产物上传。推送 `v*` 标签时，会以标签名作为模组版本重新构建，并自动创建附带模组 jar 的 GitHub Release：

```bash
git tag v1.0.0
git push origin v1.0.0
```

## TODO

以下为工程层面的未完事项；能力缺口与版本规划见 [ROADMAP](ROADMAP.md)。

- 截图使用 `renderLevel` 离屏路径，不包含屏幕空间后处理/overlay；需要 HUD 或后处理效果的场景请用游戏内截图。
- three.js 网格暂未实现骨骼/形态键、贴图采样和 glTF/OBJ 加载；加载需要异步素材预加载，而沙箱无网络/文件加载能力。
- 预览使用子方块近似几何和平均色，仍不渲染方块实体/实体；最终效果以 `capture_view` 为准。
- command 策略目前只在每个 256-op 批次内做长方体合并；跨批次合并需要重构进度/撤销模型。传输已改为方块字典 + 整数数组（protocol 4 起），但每个 op 仍单独参与进度和撤销记录。
- 自动状态求解器目前覆盖楼梯、栅栏/栅栏门/墙/玻璃板/铁栏杆；活板门支撑、方块更新顺序和 mod 方块的特殊连接规则仍需按需扩展。
- prefab 目录和结构文件导入（.nbt/.litematic **导入**为脚本素材）尚未实现（导出已支持，见"投影导出"）；按需文档已实现为 `get_scripting_guide`；当前用 `b.stamp` / `b.snapshotRegion` 复用细节。
