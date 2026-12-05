# 技术文档

本文档收录 mcp-for-minecraft 的技术细节：通信协议、按能力域组织的 MCP 工具参考、渐进式披露、事件流、放置策略、投影导出、地形、预览诊断、沙箱与构建发布。概念概述与快速上手见 [README](../README.md)；代码结构与开发约定见 [AGENTS.md](../AGENTS.md)；能力缺口与版本规划见 [ROADMAP](ROADMAP.md)。

- [通信与协议](#通信与协议)
- [MCP 工具](#mcp-工具)
- [渐进式披露](#渐进式披露)
- [会话与生存工具的运行约束](#会话与生存工具的运行约束)
- [反应式事件与聊天](#反应式事件与聊天)
- [查询与落地](#查询与落地)
- [脚本 DSL](#脚本-dsl)
- [装饰（方块实体与实体）](#装饰方块实体与实体)
- [放置策略与限制](#放置策略与限制)
- [投影导出（可选 Litematica 集成）](#投影导出可选-litematica-集成)
- [地形检查与整备](#地形检查与整备)
- [预览与诊断](#预览与诊断)
- [沙箱与调试](#沙箱与调试)
- [CI / CD](#ci--cd)

## 通信与协议

两端使用 **protocol 13**，必须同时重新构建/安装；版本不一致时世界工具会返回明确的协议错误。

- **角色**：mod 是 WebSocket server，绑定 `ws://127.0.0.1:25585`（仅本机、无鉴权）；MCP server 是 client。
- **握手**：client 连接后先发 `{type:"hello"}`，mod 回 `helloAck{protocol, mod, mc, port, capabilities}`；未握手的连接只接受
  `hello`，其他消息直接关闭连接。`capabilities` 声明 dataOps/entityOps/multiView/terrainQuery/survival/session/events/chat/clientSync。
- **请求-响应**：每条请求带 `requestId`，mod 在响应里原样回传，server 侧用 pending map 配超时（默认 15s）等待；
  出错时统一返回 `{type:"error", requestId, code, message}`。未知消息类型同样走这个错误信封（旧 mod 收到新消息会得到
  `unknown message type`）。
- **job 分帧流**：方块 op 压成 `blockTable`（方块状态字符串字典）+ `[x,y,z,index]` 整数数组，每帧最多 4000 个 op，
  `dataOps`/`entityOps` 挂在最后一帧。mod 侧 `JobIngestion` 累积后校验上限（方块实体 ≤ 2000、实体 ≤ 512、
  单条 SNBT ≤ 8192 字符），再经 `JobSafety` 提交给 `JobExecutor`。
- **推送型消息**（不占 `requestId`）：`jobQueued`/`jobAccepted`/`progress`/`jobDone`/`jobError`/`undoDone` 由 server 侧
  `JobTracker` 消费；`event` 由 `EventHub` 消费。
- **消息 type**：`playerState`|`status`、`buildJob`、`exportJob`、`cancelJob`、`undo`、`paletteQuery`、`screenshot`、
  `clientSync`、`worldQuery`、`command`、`survival`、`session`、`events`、`chat`、`jobHistory`、`ping`。
- **clientSync**：请求 `{type:"clientSync", ticks, pos?}`。mod 关闭暂停界面并临时关闭失焦暂停，等待 `ticks` 个客户端
  tick（默认 10），若传 `pos` 则同时等待该区块加载；返回 `clientSynced`、`waitedTicks`、`paused/serverPaused/
  windowActive/pauseSuppressed`、`chunkLoaded` 与 `note`。客户端被最小化/节流导致不 tick 时返回
  `clientSynced:false` 而不是挂起请求。
- **连接健壮性**：server 每 15s 发 ping 探测半开连接（游戏崩溃/静默断网不会触发 `close`）；断线后按 1s→30s 指数退避
  自动重连，只重连、不重放请求，`get_status` 返回 `lastError` 与 `reconnect` 状态。桥断开时 mod 停止在途工作但保留
  撤销/任务历史，离开世界才清空。

## MCP 工具

工具按能力域分组。默认渐进式披露：启动时只暴露 `get_status`，调用后按游戏状态解锁其余工具，规则见「渐进式披露」。

### 状态

| 工具 | 说明 |
|---|---|
| `get_status` | 首个调用；检查连接与世界状态，按当前状态解锁其余工具并返回摘要，规则见「渐进式披露」 |
| `get_player_state` | 坐标、维度、朝向、权限、暂停/焦点状态、FOV/aspect、渲染距离、任务进度、撤销深度 |
| `get_job_history` | 最近 50 个构建/撤销/导出任务：状态、bbox、跳过原因、警告、撤销深度 |

### 感知

| 工具 | 说明 |
|---|---|
| `query_blocks` | 查询长方体区域的方块；默认跳过空气，返回命中/截断统计与按方块 id 的计数；`summary:true` 额外给出完整状态计数；`filter` 支持 id、前缀和状态模式（如 `oak_stairs[shape=outer_*]`）；`compact:true` 返回 blockTable + `[x,y,z,index]` cells，适合大区域；`includeData:true` 附带告示牌/旗帜/容器等方块实体的 SNBT |
| `query_entities` | 查询区域内的装饰实体（物品展示框、盔甲架、画等），返回类型、UUID、坐标、朝向，可选 `includeNbt` |
| `get_heightmap` | 查询矩形区域每列高度与顶部方块：默认地表高度（原版高度图，可能是树冠/水面），`ground:true` 改为植被/雪层/流体之下的地面高度（地基用，最多 65,536 列）；聚合统计或找平地用 `inspect_terrain` |
| `inspect_terrain` | 地形报告 + 平地选址：高度统计/直方图、坡度与平整度、地表材质、水域深度、植被、生物群系；传 `site:{width,depth,tolerance,...}` 返回互不重叠的候选站点（地面高度、建议 Y、填挖量、评分）；大区域自动降采样并标注 |
| `get_palette` | 按 category/tag/id/idPrefix/idContains/idRegex 查询方块调色板（id、平均色、分类、tags）；`idPrefix:"minecraft:waxed_oxidized"` 可枚举整个方块族；传 `hex` 时改为 CIELAB 最近色查找（按距离排序，可配 `k`） |
| `validate_blocks` | 批量校验方块 id 与状态属性（一次最多 500 条）：非法 id 给前缀/词元相近的候选，非法属性列出允许值，避免用 dryRun 逐次试错 |
| `capture_view` | Freecam 离屏截图（不改变可见视角）；`mode` 选择取景方式：`camera`（默认，玩家视角或 pos/lookAt/yaw/pitch，lookAt 优先级更高）、`framing`（`bbox`+`view` 自动取景，`view:"inside"` 室内眼平视角）、`multi`（`views` 一次拍 1–6 个角度）；`width`/`height`（默认 1280×720，multi 960×540）、可选 `maxWidth` 降采样、`fov`、`settleTicks`、`syncTicks`（默认 3，截图前清暂停并等待客户端 tick）；取景距离自动限制在渲染距离内，相机区块未加载时直接报错 |

### 建造

| 工具 | 说明 |
|---|---|
| `run_build_script` | 执行 JS 建筑脚本并放置方块/装饰；支持 `anchor`；`worldSample.heightmap/blocks/terrain` 预取世界数据并注入 `world.*`；`mode` 选择交付方式：`place`（默认）放置、`dryRun` 输出统计、`preview` 返回等轴测 PNG（`previewView` iso/front/back/east/west/top 或 `previewYaw` 自定义方位角，无需 OP；`previewFocus` 放大细节区域，`previewContext` 默认以暗色画出周围已有方块，`previewHtml` 额外生成 three.js 交互预览，PNG 同时写入临时文件并在 `image.file` 返回路径）、`export` 导出投影文件（无需 OP，可选 `litematicName`）；`autoState` 默认自动补全楼梯 shape 与栏杆连接；默认返回精简摘要（`changed/placed/noop/invalid/warnings/clientSynced/summary`），`verbose:true` 才返回 samples/logs/worldSample 等完整明细；放置完成后自动等待客户端同步并在 `clientSynced` 报告结果 |
| `get_scripting_guide` | 返回 `run_build_script` 的完整 DSL 参考（全部 helper、材质、装饰、three.js）；工具描述内只带速查表 |
| `edit_terrain` | 参数化地形整备：`flatten` 平整到 `y`（或按 `target` mean/median/min/max 推导）、`smooth` 平滑、`paint` 换地表；支持分层材质、`edgeBlend` 区域外过渡、`clearAbove` 清植被、`skipWater`、与 `run_build_script` 相同的 `mode`（place/dryRun/preview/export）；自动取 step=1 地形并拒绝未加载区域/埋玩家 |
| `undo_last_job` | 撤销最近一次构建；可连续调用，或用 `count`（1–10）一次回滚多轮 pass，最多回滚最近 10 个任务，遇到 partial 即停止 |
| `cancel_job` | 取消当前/排队任务 |

### 生存

| 工具 | 说明 |
|---|---|
| `get_survival_state` | 生存状态：生命/饥饿/饱和/氧气/经验/游戏模式/护甲值/药水效果/手持物品/速度/当前动作/Baritone 可用性/已打开的界面 |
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
| `walk_to` | 控制真实玩家走到目标坐标；原生转向引擎（自动跳步/卡住检测）或 Baritone A*（`engine:"auto"` 且距离 > 48 格时优先）；返回 arrived/timeout/stuck |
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
| `subscribe_events` | 配置事件采集（**全量替换**，无参数恢复默认）：`events` 选择事件类型，`entityNear` 开启实体接近雷达（半径 ≤ 96、可选类型/hostile、重进冷却），`blockRegions` 开启方块区域 diff（最多 4 个区域、合计 ≤ 4096 方块）。默认采集 chat/system/health/hurt/death/player_join/player_leave/world_join/world_leave；`events:[]` 可完全关闭 |
| `read_events` | 带游标的事件增量读取：传上次结果的 `nextCursor` 作 `since` 只取更新事件；`types` 过滤类型；`limit` 默认 50、上限 200；结果含 `nextCursor`（已扫描水位）、`hasMore`、`continuous`/`gaps`（断线/溢出丢失）与 `streamReset`（游标来自旧 stream）。首次使用自动安装默认订阅 |
| `read_chat` | 聊天读取：默认只读玩家聊天，`includeSystem:true` 加系统/命令反馈消息；`since`/`limit` 同 `read_events`。每条含 `text`（展示文本）、`content`（原始内容）、`sender {name,uuid}` 或 null（未签名/插件消息）、`signed` |
| `send_chat` | 发送聊天：无 `target` 为公开聊天（原版签名路径），有 `target` 为私聊（`/msg`）。单行 ≤ 256 字符，前导 `/` 被拒绝（用 `run_command`）；`accepted:true` 仅表示客户端已发送，不承诺送达/目标在线/服务器接受 |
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

eager 模式下工具列表在连接时固定，断线不会重新隐藏，也不按游戏模式切换工具集；`get_status` 仍可用于检查游戏是否可达，返回值中 `toolMode` 为 `"eager"`（渐进模式为 `"progressive"`）。

工具在第一次解锁时一次性注册，之后按三组（会话 / 建造查询 / 生存）enable/disable 并发送 `notifications/tools/list_changed`：

| 调用 `get_status` 时的状态 | 行为 |
|---|---|
| 游戏未启动 / bridge 不可达 | 返回提示：启动带 mod 的游戏并进入世界；工具保持隐藏 |
| 游戏已启动但在主界面 | 启用**会话工具组**（`list_worlds`/`create_world`/`open_world`/`connect_server`，`menuToolkit` 为 `"enabled"`），AI 可自行创建/进入世界或连接服务器；建造/生存工具保持隐藏 |
| 已进入世界（生存/冒险） | 启用建造/查询工具（含反应式与聊天）**和**生存工具组，返回各工具的一句话摘要，`survivalToolkit` 为 `"enabled"`，会话工具组换出（`leave_world` 仍可用） |
| 已进入世界（创造/旁观） | 只启用建造/查询工具（含反应式与聊天）；生存工具组保持隐藏（`survivalToolkit` 为 `"hidden"`），提示 `/gamemode survival` 后再次调用可解锁 |
| 解锁后切换游戏模式 | 下次 `get_status` 自动重新披露（生存系模式启用生存工具组，否则禁用）；`stop_actions` 始终可用，保证切换时正在执行的动作总能急停 |
| 解锁后掉线（bridge 断开） | 会话/生存工具组隐藏，但**建造/查询工具保持注册**（避免客户端漏收 list_changed 或暂停期间连接抖动导致整组工具永久消失）；工具调用会返回明确的连接错误。重连后按当前状态恢复，下次 `get_status` 再校验 |
| 客户端工具列表过期 | 调用 `get_status` 并传 `resync:true` 会重发 `notifications/tools/list_changed`，让客户端重新拉取 tools/list；返回 `toolListResynced` |

客户端支持 tool list changed 通知时会立即看到新工具；不支持时重新连接 MCP server 也能获取解锁后的工具列表。建造工具在首次解锁后不会因暂停/断线被移除，执行时再按真实游戏状态门控并返回明确错误。

## 会话与生存工具的运行约束

各工具的参数见「MCP 工具」表，这里只记录代码里看不出来的运行约束。

**会话工具组**在主界面（游戏已启动、未进入世界）工作，让 AI 无需玩家操作即可进入游戏：

- 创建/打开/连接只负责启动原版异步流程，工具轮询等待进入完成并在结果中报告 `joined`；超时不代表失败——可能仍在加载，
  或游戏里弹出了错误/版本确认界面，调 `get_status` 复查。
- 完整切换循环：`leave_world` → `get_status`（启用会话工具组）→ `open_world`/`create_world`/`connect_server` →
  `get_status`（换回建造/生存工具）。
- eager 模式下 mod 对在世界内调用创建/打开/连接返回明确的 `in_world` 错误；版本不兼容/损坏的存档可能停在游戏内交互界面上，
  `list_worlds` 的健康标志用于提前避开。

**生存工具组**驱动真实玩家客户端：合成按键输入、原版容器点击、真实的攻击冷却与挖掘进度——一切遵循生存规则（没有免费方块，
摔落伤害、饥饿和敌对生物都是真的）。与建造工具互不干扰。

- 同一时间只允许一个持续动作（walk/follow/attack/dig/useItem/craft/containerOpen/containerTransfer/workstation/
  villager/equipmentAction），提交新动作会取消旧动作；`stop_actions` 立即全部停止并关闭工具打开的界面。
- 按游戏模式披露：仅在生存/冒险模式启用，`stop_actions` 例外。模式取自 playerState 的 `gameMode`；旧版 mod 未上报时退回
  `creative`/`spectator` 标志判断（生存与冒险不可区分，均保留工具组）。
- 容器/工作台/交易共用同一个菜单会话（`MenuSession` 状态机），失败时保留界面避免丢物品；`stop_actions` 只关闭工具自己
  打开的界面。
- Baritone 是可选前置：未安装时全部功能可用（`walk_to` 退回原生转向引擎，远距离会提示），安装后（fabric mod id
  `baritone`）自动启用 A*；集成为反射式，不挑小版本。

## 反应式事件与聊天

反应式能力把「盲轮询」升级为「事件驱动」：mod 采集游戏事件并按 WebSocket 连接推送，MCP server 保存最近 1000 条事件、提供游标读取与一次性等待。工具组在世界内所有游戏模式披露（与建造工具同组），无需 OP。

- **事件流模型**：每条订阅连接拥有独立 `streamId`；事件按 `seq` 从 1 连续递增（同一连接内重新配置订阅、切换世界/维度都不重置）。游标是不透明字符串 `<streamId>:<seq>`，`since` 为排他语义；`read_events` 的 `nextCursor` 是本次扫描的水位（含被过滤的事件），避免反复扫描无关事件。断线重连后新 `streamId`、`seq` 重新从 1 开始——旧游标被报告为 `streamReset`，`continuous:false` 与 `gaps` 表示丢失范围（at-most-once；mod 不保存历史）。
- **默认事件集**：`chat`、`system`、`health`、`hurt`、`death`、`player_join`、`player_leave`、`world_join`、`world_leave`。`entity_near` 与 `block_change` 为可选，需在 `subscribe_events` 中显式开启。
- **聊天**：接收端注册 `CHAT`、`GAME` 与 `GAME_CANCELED`——`GAME` 与 `GAME_CANCELED` 互斥触发同一条系统消息，二者合并记录一次（被 `run_command` 隐藏的反馈以 `visible:false` 出现）。sender/content 可能为 null（未签名/插件消息）。发送端公开聊天走原版签名路径（`ClientPacketListener.sendChat`），私聊走 `/msg`；`accepted` 仅代表客户端已发送。自己发的消息不会本地伪造，经服务器回显正常采集。
- **生命/受伤/死亡**：每 tick 对比血量/吸收值/受伤动画快照。血量变化发 `health`（`snapshot:true` 表示订阅时的即时快照）；有效生命下降或受伤动画开始发 `hurt`（`amount` 为有效下降量，可为 0）；死亡发一次 `death`。重生与维度切换会重建基线，不伪造事件；不报告攻击者（客户端归因不可靠）。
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

也可以让 `run_build_script` 在运行沙箱前预取世界数据（`worldSample`），脚本内用 `world.*` 贴合地形或复用已有结构；`world` API 与 `b.snapshotRegion` / `b.terrain.*` 的完整说明见 `get_scripting_guide`。要点：

- `worldSample.heightmap` → `world.height/topBlock/loaded`；`worldSample.blocks` → `world.getBlock/blocks/eachBlock`（默认跳过空气，超 `limit` 时结果标记 `truncated`）；`worldSample.terrain` → `world.groundY/surface/waterDepth/biome/terrainLoaded`。`world.height` 是地表高度（可能为树冠或水面），地基请用 `world.groundY`。
- `b.snapshotRegion` 把已有方块导入为本次任务的写入，`deriveStates` 默认剥离楼梯 `shape` 与栏杆连接状态，让它们在新位置重新推导。
- 未传 `worldSample` 时 `world` 为 `null`；采样范围外或未加载列为 `null`。

单人时查询直接读整合服务端，即使客户端画面暂停/失焦也返回权威数据；联机时回退到客户端世界，并在结果中标记 `source: "client"`。查询不会强制加载或生成区块，未加载区块会被跳过并报告。

## 脚本 DSL

**权威参考是 `get_scripting_guide`**：它返回全部 helper、材质、装饰、three.js 与 `world` API 的完整说明，`run_build_script` 的工具描述里只带速查表。本节只记录 guide 里没有的架构性约束。

- **执行模型**：脚本在 `node:vm` 上下文里同步执行，接触不到宿主对象（无 `require`/`process`）。默认跑在 `worker_threads` 中（768 MB 堆上限 + 硬超时，覆盖脚本本身与 DSL 提取/体素化）；`MCP_MC_SANDBOX_INLINE=1` 时退回当前线程（仅调试，没有堆隔离）。DSL 与 three.js 核心以预打包 IIFE 注入沙箱。
- **坐标**：`b.origin()` 是 `run_build_script` 传入的 `anchor`，未传时为脚本开始时的玩家位置快照；脚本内坐标均为绝对方块整数。
- **host 侧后处理**：脚本跑完后，MCP server 在 host 侧做三件事——按调色板携带的属性 schema 校验方块 id、属性名与值（未知属性/非法值/重复属性直接抛错并带坐标）；运行自动状态求解器补全楼梯 `shape`、栅栏/栅栏门/墙/玻璃板/铁栏杆连接、墙的 `up` 与栅栏门 `in_wall`（只补缺失属性，不覆盖显式状态，`autoState:false` 可关闭）；把结果交给交付层。预览、`dryRun` 与正式提交使用同一份最终状态。
- **边界**：求解器看不到任务范围外的邻居，边界上的连接状态建议配合 `worldSample.blocks`；剩余非法状态由游戏在提交任务时通过 `jobQueued.invalidSamples` 报告。
- **调色板**：`palette.*` 的最近色查找用 CIELAB；调色板在进入世界后由 mod 构建（tag 需要世界数据），缓存到 `config/mcp-for-minecraft/palette.json`，MCP server 侧另有 10 分钟内存缓存。

## 装饰（方块实体与实体）

`run_build_script` 除方块外还能记录方块实体数据和装饰实体（helper 参数见 `get_scripting_guide`）。约束：

- 装饰 op 在方块全部放好后（等待 1 tick）由 mod 应用。
- **实体（展示框/盔甲架/画）只在 direct（单人）策略可用**，command 策略会拒绝含实体的脚本；替代方案是在单人世界执行、用 `run_command /summon`，或传 `mode:"export"` 导出（实体一并写入投影文件）。方块实体装饰在两种策略都可用。
- 装饰 op 会跟随 `b.group` 的 90° 旋转/镜像变换位置与朝向；原始 NBT 内的朝向字段不会自动改写。
- `preview`/`dryRun` 会报告 `decor` 数量，但等轴测预览不渲染 NBT/实体；放置后用 `capture_view`、`query_blocks includeData` 或 `query_entities` 验证。
- 撤销顺序是先删除本次生成的实体、再恢复方块、最后回填方块实体 NBT；撤销移除新放置的容器时，内容可能以掉落物形式出现（原版方块破坏行为）。

## 放置策略与限制

| 策略 | 条件 | 速率 | 说明 |
|---|---|---|---|
| `direct` | 单人/整合服务端 | 8192 方块/tick | 直接调用 `ServerLevel.setBlock`；方块实体/实体装饰各 64 条/tick |
| `command` | 权限等级 ≥ 2 | 256 方块/tick | 每批先做 3D 长方体合并，再发 `/setblock`/`/fill`；方块实体用 `/data merge block`（32 条/tick），不支持实体 |
| `litematic`（导出） | 无需权限 | 即时 | 不放置方块，见下节 |

- 联机服务器必须拥有 OP 权限（等级 ≥ 2）才能建造；没有权限时自动回退为投影导出（见下节）。
- 建造/撤销任务会绑定提交时的维度；任务开始或执行中切换维度会以 `dimension_changed` 中止，剩余方块不会写入新维度。
- 建造条件不与创造模式绑定：单人和有 OP 的服务器均可在任意游戏模式下执行。
- `command` 策略的 `/setblock`、`/fill` 无法逐块确认结果，结果中会给出 `unverified` 数量，建议用 `query_blocks` 复核。需要精确回执或执行任意指令时用 `run_command`：单机直接走集成服务端命令栈，返回 `success`/`result` 并捕获消息，反馈只返回 MCP，不进入玩家聊天（`/tellraw @s` 等显式发往玩家聊天的指令仍会显示）；联机只能在客户端发送，并在 `waitTicks` 窗口内隐藏和抓取系统聊天反馈（可能混入其他系统消息，窗口内的其他非动作栏系统消息也会被一并隐藏；`/say`、`/me` 等玩家聊天不受此限制）。
- 窗口失焦时，构建/截图会临时关闭“失焦暂停”并在结束后恢复，保证服务端持续 tick、客户端收到方块更新；结果会返回 `pauseSuppressed`、`stalePossible` 等状态。建造完成后会调用 `clientSync` 清暂停界面、等待客户端 tick 并确认建筑区块已加载，结果带 `clientSynced`；截图前也会做同样同步（`syncTicks`）。`clientSynced:false` 表示客户端没有跟上（常见于窗口被最小化/节流），需点回游戏窗口或按 Esc 退出暂停菜单后重试；暂停/失焦期间建议用 `query_blocks` 做权威验证。
- 截图按离屏路径渲染，分辨率与游戏窗口大小无关：临时改逻辑 framebuffer 尺寸并 resize 主渲染目标，同步渲染数帧后抓取再恢复；这些帧不会呈现到屏幕，因此玩家视角不会被拉走，代价是截图瞬间有短暂卡顿。`view:"inside"` 的 `corner`/`eyeHeight`/`inset` 可调，多视角用 `maxTotalPixels` 限制总像素；相机在固体中时会自动尝试更大的 inset/下一个角落，仍失败则返回 `cameraWarnings`。
- 撤销最多保留最近 10 个任务（受总条目上限 200 万约束）；可连续调用 `undo_last_job`，跨维度撤销会被拒绝。partial undo 会保留记录以便重试。direct 模式在服务端写入前快照方块状态与 NBT，command 模式基于客户端快照，NBT 回填为 best effort。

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

选好站点后可用 `edit_terrain` 整备（脚本内的 `b.terrain.*` 与它共用同一实现，参数含义相同）：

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

- `y` 是最终地面**顶方块**的 Y；建筑地板从 `y+1` 开始。省略 `y` 时按 `mode`（默认 median）从区域内地面高度取目标。
- `edgeBlend` 在区域外侧加一圈平滑过渡，避免整齐的悬崖；`clearAbove` 清理目标上方植被，超过高度的列会计入 `unclearedColumns`。
- `skipWater` 默认 true，不修改水域；设为 false 时只填高于水面的目标，无法排水。
- `layers` 缺省时填方沿用每列采样到的地表方块；挖方默认不重铺顶层，需要新地表时显式给 `layers.top`。
- `smooth` 使用 `iterations`/`strength`；`paint` 只换地表、不改高度，需要 `material` 和可选 `depth`。
- 正式放置要求目标区域全部加载，并会拒绝把玩家埋进新地面；`dryRun`/`preview` 只给出警告。
- 区域 + `edgeBlend` 最多 65,536 列；地形任务 op 数可能较大，建议先 dryRun，必要时提高 `maxOps`。

## 预览与诊断

`run_build_script` 传 `mode:"preview"` 时只编译脚本并返回等轴测 PNG（默认 768×768），不放置方块；`previewView` 可选 `iso`（默认）、`front`（正南面正视图）、`back`、`east`、`west` 或 `top`（平面图），`previewYaw`（0=正面、45=iso、90=东、180=背面、270=西）可指定任意方位角。预览会剔除完全被包围的方块，按 `palette` 平均色上色（树叶/藤蔓等贴图是灰度并由生物群系染色的方块会套用固定绿色 tint，不再发灰），按当前方位角做背面剔除并用全局子方块深度排序做简单面明暗：楼梯支持全部 5 种 `shape` 和上下半梯，半砖、活板门、门、栅栏门、栅栏、墙（low/tall）、玻璃板、铁栏杆、梯子、火把、灯笼等使用真实比例的子方块几何。`previewFocus:{from,to}` 可以只渲染并自动取景一个细节区域；`previewContext` 默认开启，会预取周围已有方块并以暗色作为背景，便于判断新细节是否贴合原建筑（传 `previewContext:false` 关闭）；`previewHtml:true` 额外生成自包含 three.js HTML 文件（临时目录），返回 `htmlPreview.path`，同样使用子方块几何，可在浏览器里旋转/缩放查看。预览 PNG 同时写入系统临时目录，并在 `image.file` 返回路径（不能显示内联图片的客户端可直接打开）。

`mode:"preview"`、`"dryRun"` 和 `"export"` 都不要求 OP。`dryRun` 返回：

- `blocks / nonAir / air / distinct / duplicateWrites / internalOverwrites` 与按 base id 的 `counts`；`internalOverwrites` 是构件内部（窗框、屋顶楼梯等）的覆盖写入，不计入用户层面的 `duplicateWrites`；
- `maxOps / opsUsed / opsHeadroom`；
- `playerOverlap`（是否与玩家相交、盒内 op/空气 op 数）：按每个实际 op 判断，玩家飞在包围盒上方但脚下没有方块时不会误报；
- `warnings`（玩家重叠、空气 op 覆盖玩家、超大 clear 等）。

正式任务结果默认精简：顶层给出 `changed / placed / skipped / noop / invalid / warnings / clientSynced` 与
`summary{changed,placed,skipped,noop,invalid,warnings,clientSynced}`；`skipReasons` 保留计数，`skippedSamples`、
`invalidSamples`、`logs` 等明细仅在 `verbose:true` 时返回。完整字段：

- `skipReasons` / `skippedSamples`：`noop`、`out_of_world`、`rejected` 等；
- `unverified`：`command` 策略无法逐块验证的数量（不计入 skipped）；
- `warnings`：玩家/附近实体位于建造区内的安全提醒；
- `clientSynced`：放置结束后客户端是否完成恢复/区块加载，`false` 时附提示；
- `get_job_history` 可回看最近 50 个任务的完整终态（包括失败、取消、策略不可用）。

## 常见坑

- **铜家族 id**：氧化/打蜡不会合并成短名，完整前缀是 `minecraft:waxed_oxidized_*`（如
  `waxed_oxidized_cut_copper_slab`）；用 `get_palette` 的 `idPrefix:"minecraft:waxed_oxidized"` 可一次列出全部变体。
- **`b.group` 的局部坐标**：组内 helper 的坐标是相对组原点的局部坐标，旋转/镜像只作用于组内记录；跨组引用绝对坐标时
  要自己换算。
- **楼梯**：`half=bottom/top` 决定上下半梯，`facing` 是台阶正面朝向；`shape` 由 `autoState` 根据相邻楼梯推导，
  显式传入的 `shape` 不会被覆盖。
- **立式告示牌/旗帜**：`facing` 表示牌面朝向（不是文字朝向），`rotation` 属性只存在于 `*_sign` 的 16 向变体；
  写错方向时正面文字会朝墙。
- **暂停/失焦后画面不刷新**：建造与截图现在会自动 `clientSync`；若返回 `clientSynced:false`，点回游戏窗口或按 Esc
  退出暂停菜单后重试，权威数据仍可用 `query_blocks` 验证。

## 沙箱与调试

沙箱通过 `node:vm` 隔离，默认在 `worker_threads` 中执行，带堆上限和硬超时；调优与调试变量见下表。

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
