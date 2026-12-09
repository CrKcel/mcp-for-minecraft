# 技术文档

本文档记录 mcp-for-minecraft 的通信协议、MCP 工具分组与各子系统的非显式运行约束；各工具的完整参数 schema 与默认值以代码中的 Zod 定义为准，脚本 DSL 完整 API 以 `get_scripting_guide` 为准。

- [通信与协议](#通信与协议)
- [MCP 工具一览](#mcp-工具一览)
- [渐进式披露](#渐进式披露)
- [会话与生存的运行约束](#会话与生存的运行约束)
- [反应式事件与聊天](#反应式事件与聊天)
- [建造、脚本与地形](#建造脚本与地形)
- [放置策略与投影导出](#放置策略与投影导出)
- [预览、诊断与常见坑](#预览诊断与常见坑)
- [沙箱与调试](#沙箱与调试)
- [CI / CD](#ci--cd)

## 通信与协议

- **角色与版本**：mod 是 WebSocket server，绑定 `ws://127.0.0.1:25585`（仅本机、无鉴权）；MCP server 是 client。
- **握手**：client 连接后先发 `{type:"hello"}`，mod 回 `helloAck{protocol, mod, mc, port, capabilities}`，随后立即向该连接推送初始 `playerStateChanged`；未握手的连接只接受 `hello`，其余直接关闭。`capabilities` 声明 `dataOps`/`entityOps`/`entityRemove`/`multiView`/`terrainQuery`/`spaceQuery`/`survival`/`session`/`events`/`chat`。
- **请求-响应**：请求携带 `requestId`，mod 原样回传，server 侧用 pending map + 超时（默认 15s）关联；错误（含未知消息类型）统一返回 `{type:"error", requestId, code, message}`。
- **job 分帧流**：方块 op 压缩为 `blockTable` + `[x,y,z,index]` 整数数组，每帧最多 4000 个 op，`dataOps`/`entityOps`/`removeEntities`（UUID 字符串列表，上限 512）附在最后一帧。mod 侧 `JobIngestion` 累积并校验上限（方块实体 ≤ 2000、实体/移除实体 ≤ 512、单条 SNBT ≤ 8192 字符），经 `JobSafety` 后提交 `JobExecutor`；普通 build job 按 `removeEntities` → `ops` → `dataOps` → `entityOps` 顺序执行，完成时在 `jobDone` 中回报 `entitiesRemoved` 与 `spawnedEntities`（UUID 列表）。
- **推送消息**（无 `requestId`）：`jobQueued`/`jobAccepted`/`progress`/`jobDone`/`jobError`/`undoDone` 交给 `JobTracker`；`event` 交给 `EventHub`；`playerStateChanged` 交给渐进式披露控制器。
- **消息 type**：`playerState`|`status`、`buildJob`、`exportJob`、`cancelJob`、`undo`、`paletteQuery`、`screenshot`（`PROTOCOL = 19` 支持 `source: "offscreen" | "player"`）、`worldQuery`、`command`、`survival`、`session`、`events`、`chat`、`jobHistory`、`ping`。
- **连接健壮性**：server 每 15s 发 ping 探测半开连接（mod 侧 `setConnectionLostTimeout(30)`）；断线后按 1s→30s 指数退避重连，不重放已发请求。bridge 断开时 mod 停止在途工作但保留撤销栈与任务历史，离开世界才清空。
- **失焦非暂停**：MCP 连接期间，`MinecraftPauseMixin` 屏蔽失焦自动暂停并允许单人暂停菜单打开时世界继续 tick，断连后自动恢复原版行为。

## MCP 工具一览

按能力域与披露分组（`always` = 世界内通用，`menu` = 主界面，`creative` = 创造，`survival` = 生存/冒险；旁观模式仅启用 `always`）：

| 域 | 工具 | 分组 | 用途 |
|---|---|---|---|
| 状态 | `get_status` | 常驻 | 连接/世界/游戏模式与工具组状态；`resync:true` 重发 `tools/list_changed` |
| 感知 | `get_player_state` | `always` | 位置、维度、权限、准星目标、渲染距离与任务/撤销状态（生存或 `includeVitals:true` 附带生命/饥饿/效果/界面） |
| 感知 | `query_blocks` | `always` | 方块区域查询：`boxes`（3D 长方体合并）、`slices`（2D ASCII 切片）、`structure`（楼层/立面/开口摘要）、`summary`、`raw`（可选方块实体 SNBT） |
| 感知 | `query_entities` | `always` | 半径内附近生物扫描，或指定长方体区域内的实体与装饰实体（可选 NBT） |
| 感知 | `inspect_terrain` | `always` | 地面高度报告、2D ASCII 地貌图与不重叠平地选址 |
| 感知 | `inspect_space` | `always` | 真 3D 可通行空间分析：`radar`（8 方位射线与 POI）或 `cavities`（连通洞厅/房间拓扑） |
| 感知 | `capture_view` | `always` | 创造/旁观：Freecam 离屏截图（`camera` / `framing` / `multi`）；生存/冒险：玩家当前视角直接截图 |
| 感知 | `palette` | `creative` | 调色板检索（含 CIELAB 最近色）与批量方块/状态校验 |
| 建造 | `run_build_script` | `creative` | 在沙箱中执行 JS 建筑脚本；支持 `place` / `dryRun` / `preview` / `export` |
| 建造 | `get_scripting_guide` | `creative` | 返回 `run_build_script` 的完整 DSL 参考 |
| 建造 | `edit_terrain` | `creative` | 参数化地形整备（`flatten` / `smooth` / `paint`），复用与建造相同的交付模式 |
| 建造 | `manage_jobs` | `creative` | 任务历史（最近 50 条）、连续撤销（`undo`）与取消（`cancel`） |
| 生存 | `manage_inventory` | `survival` | 背包读取、槽位操作与护甲/副手/最佳装备管理 |
| 生存 | `craft` | `survival` | 配方查询与 2×2 / 3×3 工作台合成 |
| 生存 | `manage_container` | `survival` | 箱子/木桶/熔炉等容器开关、状态读取与精确存取 |
| 生存 | `use_workstation` | `survival` | 铁砧、附魔台、砂轮操作 |
| 生存 | `trade_villager` | `survival` | 村民/流浪商人报价读取（含第二页）与按项交易 |
| 生存 | `move` | `survival` | 瞄准、行走（原生转向或 Baritone A*）、跟随实体 |
| 生存 | `attack_entity` | `survival` | 自动接近、按冷却挥击、可选跳劈的近战攻击 |
| 生存 | `use_item` | `survival` | 按住右键使用手持物品（进食/拉弓/举盾/桶等） |
| 生存 | `block_action` | `survival` | 右键交互、生存放置、生存挖掘（`autoTool` 自动切工具） |
| 生存 | `stop_actions` | `always` | 急停：取消持续动作、释放合成按键、停 Baritone、关闭工具打开的界面 |
| 会话 | `manage_session` | `menu` | 主界面列出/创建/打开单人存档或连接多人服务器 |
| 会话 | `leave_world` | `always` | 保存并退回主界面 |
| 反应式 | `events` | `always` | 按游标增量读取游戏事件，或全量重配采集订阅 |
| 反应式 | `watch_for` | `always` | 等待首个匹配条件的游戏事件返回 |
| 聊天 | `send_chat` | `always` | 发送公开聊天（原版签名路径）或私聊（`/msg`） |
| 直通 | `run_command` | `always` | 以玩家身份执行游戏指令并回收反馈 |

## 渐进式披露

server 启动时一次性注册全部工具，随后由 mod 推送的 `playerStateChanged` 驱动启用/隐藏（不轮询、不依赖 `get_status` 解锁）：

- **未连接**：保持 `always` 组暴露，调用时返回明确连接错误，连上后由握手初始推送接管。
- **主界面**：仅启用 `menu` 组（`manage_session`）。
- **世界内**：启用 `always` 组 + 按游戏模式附加对应组（创造 → `creative`，生存/冒险 → `survival`，旁观仅启用 `always` 组）。`stop_actions` 属于 `always`，确保切换模式时仍可急停。
- **断线**：保持断线前的工具组不闪烁，重连握手后按实时状态恢复。
- **客户端未刷新**：`get_status(resync:true)` 重发 `notifications/tools/list_changed`；若客户端完全不支持该通知，设置 `MCP_MC_EAGER=1` 改为启动即全量启用且固定（`toolMode: "eager"`）。工具调用始终按真实游戏状态做服务端门控。

## 会话与生存的运行约束

- **会话异步流程**：`manage_session` 的创建/打开/连接仅启动原版异步流程并轮询等待进入完成；超时可能是仍在加载或弹出了版本确认/错误界面，可用 `get_status` 复查。`action:"list"` 的健康标志用于提前避开损坏或版本不兼容存档。
- **单一持续动作**：生存模式下同一时间只允许一个持续任务（移动、攻击、挖掘、使用物品、合成、容器、工作台、交易、换装），提交新任务会自动取消旧任务。
- **统一菜单会话**：容器、工作台与交易共用 `MenuSession` 状态机；失败时保留界面避免丢物品，`stop_actions` 只关闭工具自己打开的界面。
- **Baritone 可选集成**：运行期反射探测（fabric mod id `baritone`），未安装时全部生存工具照常工作，`move(action:"walk")` 退回内置转向引擎。

## 反应式事件与聊天

mod 按 WebSocket 连接隔离订阅配置并定向推送事件（多客户端互不干扰）；MCP server 维护 1000 条有界缓冲（at-most-once，mod 不存历史）：

- **游标语义**：游标为 `<streamId>:<seq>`（排他语义，`nextCursor` 推进至本次扫描水位含被过滤项）。断线重连后 `streamId` 重置、旧游标返回 `streamReset`；缓冲溢出通过 `continuous:false` 与 `gaps` 报告。
- **默认采集与可选采集**：默认开启 `chat`、`system`、`health`、`hurt`、`death`、`player_join`、`player_leave`、`world_join`、`world_leave`；`entity_near`（每 5 tick，每轮最多 32 条，重进冷却默认 40 tick）与 `block_change`（每 10 tick，仅比方块状态不含 NBT，每轮合并最多 256 条）需显式订阅。
- **聊天边界**：接收端合并 `GAME` 与 `GAME_CANCELED` 避免重复，被 `run_command` 隐藏的系统反馈标记 `visible:false`；`send_chat` 拒绝前导 `/` 与超 256 字符，`accepted:true` 仅代表客户端已发出。
- **快照与基线**：重生、切维度或方块区域区块卸载恢复会重建基线（不伪造事件；`block_change` 的 `reset:true` 不触发 `watch_for`）。`watch_for` 自动把所需采集并入订阅且超时后**不自动回滚**（需用 `events(action:"subscribe")` 显式关闭）；`health_below` 与 `entity_near` 附带即时快照，已满足条件立即返回。

## 建造、脚本与地形

### 查询与数据来源

- 单人查询直接读整合服务端，联机回退客户端世界（结果标记 `source:"client"`）；查询不会强制加载区块，未加载列/区块会被跳过并报告。
- **地表 vs 地面**：`worldSample.heightmap`（`world.height`）是原版地表高度，可能落在树冠或水面；地基与找平应使用 `inspect_terrain` 或 `worldSample.terrain`（`world.groundY`，植被/雪层/流体之下的完整固体方块）。`worldSample.terrain.includeLayers:true` 额外提取悬崖/洞穴/桥梁等多层表面（`world.terrainLayers`）。

### 脚本沙箱与后处理

- **隔离模型**：脚本在 `node:vm` 中同步执行（无宿主对象），默认运行于 `worker_threads`（768 MB 堆上限 + 硬超时）；DSL 与 three.js 核心以预打包 IIFE 注入。
- **世界叠层与保护**（配合 `worldSample.blocks`）：脚本支持 `b.peek`/`b.withMask` 条件写入、`b.diffOnly`（默认开启，自动剔除与现有世界相同的无操作写入），以及默认开启的方块实体防误覆写保护（`includeBlockEntities:true` 时拒绝意外覆盖箱子/告示牌等，除非显式 `b.allowOverwriteBlockEntities(true)`）。
- **高级建造原语**：除基础形体/构件/细节与 three.js 体素化外，DSL 内置可组合高度场管线（`b.heightfield`）、3D SDF 布尔运算与隧道开挖（`b.sdf.*`/`b.carveTunnel`）、地形贴合与旧建筑改造（`b.foundation`/`b.onSurface`/`b.drapePath`/`b.retheme`/`b.cutOpening`/`world.selectConnected`/`world.analyzeStructure`），以及本地 `.nbt`/`.litematic` 预制件导入（`prefabs` + `b.placePrefab`）。
- **host 侧校验与自动状态求解**：脚本结束后按调色板 schema 严格校验方块 id 与属性（错误直接带坐标抛出），再运行状态求解器补全楼梯 `shape` 与栅栏/墙/玻璃板/铁栏杆/栅栏门连接（仅补缺失属性，不覆盖显式值，`autoState:false` 可关）。开启 `repairBoundary:true`（需 `worldSample.blocks`）还会顺带修复编辑区外 1 格邻居的连接态。
- **调色板缓存**：mod 进世界后从注册表与资源包图集构建调色板并缓存到 `config/mcp-for-minecraft/palette.json`，MCP server 侧另有 10 分钟内存缓存。
- **状态化迭代工程（`project` 模式）**：向 `run_build_script` 传入 `project` 即进入多轮迭代工程管线（默认持久化到 `~/.mcp-for-minecraft/projects/`，可用 `MCP_MC_PROJECTS_DIR` 覆盖）：
  - 支持共享只读 `params`、`prelude`、有序命名 `modules`（每次迭代仅传修改的模块）以及跨模块锚点 `b.mark()` 与构件归属 `b.part()`；
  - 每次成功编译生成不可变修订版本 `rev`，支持命名 `baseline`、`checkout`、`diff`、`inspect`（含源码读取）及版本间差异预览（`compareTo` + `previewDiff` + `onlyModules`）；
  - 首次落地与包围盒扩展时自动采样施工前世界方块作为 `worldBaseline`；增量同步（`place` / `apply`）与一键拆除（`teardown`）仅发送变更方块，并将旧版移除的坐标恢复为原始世界基线方块，同时经 `PROTOCOL = 18` 的 `removeEntities` / `spawnedEntities` 精准清理旧装饰实体。

### 装饰约束

- 装饰 op 在方块全部放置完毕后延迟 1 tick 应用，跟随 `b.group` 的 90° 旋转/镜像变换（原始 SNBT 内部朝向字段不自动改写）。
- **实体装饰（展示框/盔甲架/画）仅支持 `direct`（单人）与 `export`（投影导出）**，`command` 策略会拒绝含实体的脚本；方块实体装饰在全部策略可用。
- 撤销顺序：删本次生成实体 → 恢复方块 → 回填方块实体 NBT；移除新放置容器时原版可能掉落物品。

### 地形整备约束（`edit_terrain` / `b.terrain.*`）

- 两者共用同一实现：`y` 是最终地面**顶方块**的 Y（建筑地板从 `y+1` 开始）；省略 `y` 时 `edit_terrain` 按 `target`（默认 `median`）推导。
- `skipWater` 默认 `true`；设为 `false` 时仅填充高于水面的目标，无法排水。
- 正式放置要求主区域全部已加载且拒绝把玩家埋进新地面（`mode:"dryRun"`/`"preview"` 仅告警）；主区域 + `edgeBlend` 上限 65,536 列。

## 放置策略与投影导出

| 策略 | 适用条件 | 速率 | 说明 |
|---|---|---|---|
| `direct` | 单人 / 整合服务端 | 8192 方块/tick | 直写 `ServerLevel.setBlock`；方块实体/实体各 64/tick |
| `command` | 联机 OP ≥ 2 | 256 方块/tick | 批内 3D 长方体合并后发 `/setblock`、`/fill`；方块实体 `/data merge block`（32/tick），不支持实体 |
| `litematic` | 任意权限 / 无 OP 回退 | 即时 | 导出 `.litematic` 文件，不修改世界 |

- **维度绑定与撤销**：任务绑定提交时的维度，切维度以 `dimension_changed` 中止；撤销栈保留最近 10 个任务（总条目上限 200 万），跨维度撤销拒绝，`partial` 撤销保留记录供重试。`direct` 在服务端写入前快照状态与 NBT，`command` 基于客户端快照（NBT 回填 best-effort），且 `command` 无法逐块确认结果（通过 `unverified` 报告）。
- **指令直通差异（`run_command`）**：单机走集成服务端命令栈，反馈仅返回 MCP 不进聊天（`/tellraw @s` 等显式发往玩家聊天的指令除外）；联机经客户端发送并在 `waitTicks` 窗口内捕获并隐藏非动作栏系统消息（可能混入窗口内其他系统消息）。
- **投影导出（可选 Litematica 集成）**：联机无 OP 时自动回退导出（`exportReason:"no_permission"`），任意权限也可传 `mode:"export"` 主动导出（`exportReason:"requested"`）。mod 仅用原版 NBT API 写出 Litematica v7 格式到 `schematics/`（或 Litematica 配置目录），包含方块、方块实体与实体；若运行期探测到已安装 Litematica，则自动加载并摆放到原世界坐标。导出不进撤销栈，包围盒体积超 1 亿格或存储超限会被拒绝。
- **截图（`capture_view`）**：创造/旁观模式走离屏 Freecam（`source:"offscreen"`）——临时调整主渲染目标逻辑尺寸并同步离屏渲染，不拉走玩家视角（瞬间有轻微卡顿），渲染前自动等待少量 tick 让方块更新落地，相机位于固体中时自动退让；生存/冒险模式走玩家视角截图（`source:"player"`）——直接抓取主渲染目标的当前画面（不改动视角/分辨率/HUD，仅支持 `maxWidth` 缩放），mod 侧同步门控拒绝非创造/旁观的离屏请求。

## 预览、诊断与常见坑

- **预览渲染**：`mode:"preview"` 仅编译脚本，输出等轴测/多方位 PNG（同时落盘临时目录并在 `image.file` 返回路径），按调色板平均色与子方块几何渲染（树叶/藤蔓等灰度贴图自动套用绿色 tint）。支持 `previewContext`（默认暗色渲染周边世界）、`previewFocus`、`previewDiff`（`highlight`/`only` 标注新增/替换/删除）、`previewClip`（轴向剖面裁切）与 `previewHtml:true`（自包含 three.js 交互网页）。
- **诊断与精简输出**：`mode:"dryRun"` 返回 op 统计（`internalOverwrites` 与用户层 `duplicateWrites` 分离）、预算余量与按真实 op 判定的 `playerOverlap`。正式放置默认返回精简汇总，传 `verbose:true` 返回 `skippedSamples`、`invalidSamples` 与 `logs`。
- **常见坑**：
  - **铜家族 id**：打蜡与氧化不简写，完整前缀如 `minecraft:waxed_oxidized_*`，用 `palette` 按 `idPrefix` 查询。
  - **`b.group` 坐标**：组内坐标为相对组原点的局部坐标，跨组引用绝对坐标需自行换算。
  - **立式告示牌/旗帜**：`facing` 是牌面朝向而非文字朝向；`rotation` 仅用于 16 向立式变体。
  - **窗口最小化**：失焦不会暂停游戏，但被操作系统彻底最小化/挂起导致主循环节流时 tick 会变慢甚至超时，恢复窗口即可。

## 沙箱与调试

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `MCP_MC_PORT` | `25585` | WebSocket 端口 |
| `MCP_MC_EAGER` | 未设置 | `1`/`true` 时启动即全量启用工具且不再随状态切换 |
| `MCP_MC_SANDBOX_MAX_MB` | `768` | 沙箱 worker 堆上限（MB） |
| `MCP_MC_SANDBOX_INLINE` | 未设置 | `1` 时在当前线程运行沙箱（仅调试，无堆隔离） |
| `MCP_MC_PROJECTS_DIR` | `~/.mcp-for-minecraft/projects` | 状态化建筑工程（`project` 模式）的持久化存储目录 |

## CI / CD

GitHub Actions（[build.yml](../.github/workflows/build.yml)）在 `main` 分支 push 与 PR 时运行 `./gradlew build` 并上传 jar；推送 `v*` 标签时以标签名作为 `mod_version` 重新构建并自动发布 GitHub Release（含 `-` 标记为 prerelease）。
