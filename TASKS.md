# 《随机空间》开发任务清单（Tasks）

> 对应设计文档：[DESIGN.md](file:///d:/Code_Files/HTML/game/随机空间/DESIGN.md) v1.3
> 本清单把设计拆成**可勾选、可验收**的开发任务，供逐项执行与跟踪。
> 图例：`[待办]` 未开始 ｜ `[进行中]` ｜ `[完成]`
> 依赖：每项标注所依赖的上游任务；无依赖标注的可并行。

---

## 进度跟踪（最近一次同步：2026-08-20）
| 任务 | 状态 | 落点文件 |
| --- | --- | --- |
| O1 目录迁移 | [完成] | `src/*` 骨架 + [index.html](file:///d:/Code_Files/HTML/game/随机空间/index.html) script 引入 |
| O2 配色规范 | [完成] | [assets/palette.json](file:///d:/Code_Files/HTML/game/随机空间/assets/palette.json) |
| O3 时间常量 | [完成] | 收敛于 [src/sim/core.js](file:///d:/Code_Files/HTML/game/随机空间/src/sim/core.js) |
| M0-1 三层资源模型 | [完成] | [src/sim/core.js](file:///d:/Code_Files/HTML/game/随机空间/src/sim/core.js) |
| M0-2 相位 tick 结算 | [完成] | [src/sim/tick.js](file:///d:/Code_Files/HTML/game/随机空间/src/sim/tick.js) |
| M0-3 存档序列化 | [完成] | [src/sim/save.js](file:///d:/Code_Files/HTML/game/随机空间/src/sim/save.js) |
| M0-4 分层骨架 | [完成] | `src/content|input|phaser|ui` README |
| M1-1 逃生舱起点 | [完成] | [src/content/escape.js](file:///d:/Code_Files/HTML/game/随机空间/src/content/escape.js) |
| M1-2 手动采集 | [完成] | [src/content/collect.js](file:///d:/Code_Files/HTML/game/随机空间/src/content/collect.js)（走近采集+耗体能），`gatherPoint` 改为距离判定 |
| M1-3 探索无人机 | [完成] | [src/content/drone.js](file:///d:/Code_Files/HTML/game/随机空间/src/content/drone.js) + `launchDrone`/`_updateDrone`（巡航扫描富集资源点，返航反馈+冷却） |
| M1-7 首批像素素材 | [完成] | [assets/palette.json](file:///d:/Code_Files/HTML/game/随机空间/assets/palette.json) + `pixelTex`/`makeTextures`（16×16 基准逐像素网格填充，首批贴图含宇航员/飞船/5设施/机器人/矿石/有机物） |
| M1-4 网格化落点建造 | [完成] | [src/sim/grid.js](file:///d:/Code_Files/HTML/game/随机空间/src/sim/grid.js) + 落点建造/拆除/移动（`requestPlace`/`confirmPlace`/`demolishFacility`）|
| M1-5 无线电力网 | [完成] | [src/sim/power.js](file:///d:/Code_Files/HTML/game/随机空间/src/sim/power.js)（主基地+电力塔覆盖并集）；无线电力塔设施；供电模型覆盖内计需求/产出、覆盖外停机提示 |
| M1-6 无限仓库直入 | [完成] | [src/sim/storage.js](file:///d:/Code_Files/HTML/game/随机空间/src/sim/storage.js)（无上限 add/take/不透支）；产物统一入库；📦 仓库概览新页面 |
| **D1 数据注册中心** | **[完成]** | [src/content/registry.js](file:///d:/Code_Files/HTML/game/随机空间/src/content/registry.js) |
| **D2 全局数值单一来源** | **[完成]** | [src/content/balancing.js](file:///d:/Code_Files/HTML/game/随机空间/src/content/balancing.js)（时间/起始档位/日照） |
| **D3 逻辑层改读数据源** | **[完成]** | core/tick/escape 已接入，杜绝魔法数字 |
| **D4 game.js 魔法数值迁移** | **[完成]** | `PLANET_POOL / FACILITIES / ROBOT_GATHER / LV_MULT` → `content/planets.facilities`（game.js 只消费数据） |
| **M1 playtest 验收** | **[完成]** | 本地 `http.server:8567` 运行；4 条模拟层自检通过、无 JS 报错；M1-1~M1-7 逐项冒烟+截图验证，覆盖外停机/塔扩展覆盖有效；375/1024 响应式无溢出（详见会议记录） |
| **M1-7 素材黑 bug 修复** | **[完成]** | [game.js:175](file:///d:/Code_Files/HTML/game/随机空间/game.js#L175) `pixelTex` 直接传字符串色给 `Graphics.fillStyle` 在 WebGL 下被渲染成纯黑；改为 `parseC(col)` 转数字色，一处修复全部 10 个素材，逐像素取样验证恢复彩色 |
| **M2-1 昼夜与天气** | **[完成]** | [src/content/balancing.js](file:///d:/Code_Files/HTML/game/随机空间/src/content/balancing.js) 新增 `weather` 天气池；[game.js](file:///d:/Code_Files/HTML/game/随机空间/game.js) 统一时间基准到 `DAY_SEC=1440`(24分钟/天)，太阳能接入 `phaseFactor`×`weatherFactor`，天气状态机+地表状态条；验证 phase 映射 0.5/1.0/0.35/0.15 精确定位 |
| **M2-2 温度与舒适度** | **[完成]** | [life.js](file:///d:/Code_Files/HTML/game/随机空间/src/content/life.js) 新增 temperature/comfort 体征；[facilities.js](file:///d:/Code_Files/HTML/game/随机空间/src/content/facilities.js) 新增 供暖器/起居舱(+像素图)；[game.js](file:///d:/Code_Files/HTML/game/随机空间/game.js) 温度无供暖向环境低温漂移(白52/夜42)失温死亡≤12，供暖回暖至62.8，舒适度反哺疲劳/精神；实测掉温/回暖/起居生效 |
| **D5 子资源缓存根治** | **[完成]** | [index.html](file:///d:/Code_Files/HTML/game/随机空间/index.html) 本地脚本改 `document.write` 动态注入统一 `?v=` 版本戳，改动 src/* 后只 bump V 一处；避免启发式缓存旧脚本 |
| **M2-3 飞船往返与装载** | **[完成]** | [balancing.js](file:///d:/Code_Files/HTML/game/随机空间/src/content/balancing.js) 新增 `cargo` 载重表(maxLoad 500 + 6 种资源)；[game.js](file:///d:/Code_Files/HTML/game/随机空间/game.js) 新增 `planetStash` 分片快照+`showCargoManifest` 装载清单+`confirmTravelWithCargo` 一次性跃迁(防重入锁 `_traveling`)；[index.html](file:///d:/Code_Files/HTML/game/随机空间/index.html) 新增装载清单 overlay；验证 A→B→A 往返设施恢复(solar+water)、载重限制(500kg)、超载拦截、无死循环 |
| **M2-4 跃迁消耗接入宿星系参数** | **[完成]** | [planets.js](file:///d:/Code_Files/HTML/game/随机空间/src/content/planets.js) 新增 5 类恒星表(红矮星 M=0.45 → 蓝巨星 M=2.50)；[game.js](file:///d:/Code_Files/HTML/game/随机空间/game.js) boot 随机选恒星，`travelCost` 燃料接入 `starMass^(-1/4)` 真实 B 口径，太阳能接入 `starSolarMult`，星系图中心绘制恒星+信息面板显示燃料系数；验证红矮星 fuel=126 vs 蓝巨星 fuel=82(比值 1.54)，矮恒星更费燃料效果可见 |
| **M3-1 无人采集机** | **[完成]** | [facilities.js](file:///d:/Code_Files/HTML/game/随机空间/src/content/facilities.js) 重命名为"无人采集机"并加 `needEnergy=1.5`，新增 `ROBOT_BONUS={perEnriched:0.15, maxMult:3.0}`；[game.js](file:///d:/Code_Files/HTML/game/随机空间/game.js) 采收接入覆盖/电网约束 + 富集点加成（无覆盖=停机），设施卡 UI 展示台数/断电标签/富集点加成；验证 4 台×3 富集点 enBonus=1.45、20 点夹紧为×3、覆盖外 robotPow=0 |

**验证方式**：浏览器打开 index.html（控制台有 4 条自检通过日志，原游戏不受影响）；或 node 加载模拟层执行自检：

```bash
node -e "require('./src/content/registry.js');require('./src/content/balancing.js');require('./src/sim/core.js');require('./src/sim/tick.js');require('./src/sim/save.js');require('./src/content/escape.js');"
```

> ⚠ 下一轮起点：M1-2 手动采集（属玩法/渲染整合层，需改动 game.js 的采集与世界交互，谨慎勿破坏存档兼容）。

## 0. 工程与基线约定
- **O1 目录迁移（可先做，低风险）**：保持现状 `index.html + game.js` 单页可运行前提，先规划新增 `src/` 分片并为后续逐步迁移留接口；**不做一次性重构**。验收：目录骨架建立且原游戏照常可玩。
- **O2 像素与配色规范落地**：建 `assets/palette.json`（统一调色板按 DESIGN §11）与 CSS glass 令牌（`--glass-blue/--glass-white/--glass-line/--glass-blur`，DESIGN §8）。验收：脚手架存在且变量可被引用。
- **O3 时间常量收敛**：把 `1 天 = 24 分钟 / 相位 tick = 1 分钟 / 1 天 24 tick` 抽为 `content/balancing` 单一常量源（DESIGN §4.5、§9.1）。验收：无散落硬编码。

---

## 阶段 M0 · 架构落地（三层资源模型 + 相位 tick + 存档）
对应 DESIGN §7、§12-M0。

- **M0-1 三层资源模型（核心）**
  - 拆分为 `Life / Stocks / Grid` 三张表（DESIGN §4.1）。
  - 语义断言：`Life` 不从库存直接加减；`Stocks` 增减只由"设施出入"决定；`Grid` 独立瞬时电网。
  - 依赖：无。验收：纯状态对象可在控制台/单元断言中读取与改写。
- **M0-2 相位 tick 结算器**
  - 每秒按相位推进，1 相位 = 1 分钟现实，1 天 24 相位；昼夜相位（白昼/黄昏/黑夜/黎明）影响 `solar`（DESIGN §4.3）。
  - 依赖：M0-1。验收：运行 1 相位后体征/库存/电网均有可见变化。
- **M0-3 存档边界与序列化**
  - `localStorage` 存槽；仅序列化 simulation 状态 + 存档版本号 + 星球分片 + 宿星系难度标签（DESIGN §7.3、附录A）。
  - 依赖：M0-1。验收：序列化/反序列化可无损往返；不含 Phaser 精灵。
- **M0-4 simulation/render/ui 骨架**
  - 按 DESIGN §7.1 建立命名的模块边界（sim / content / input / phaser / ui），供后续各任务汇入。
  - 依赖：M0-1、M0-2。验收：空壳模块可被加载且不报错。

---

## 阶段 M1 · 逃生舱开局 + 手动采集 + 探索无人机 + 无线电网
对应 DESIGN §5、§12-M1。这是"前期艰难生存"的主要落地面。

- **M1-1 逃生舱起点配置**
  - 起手：自带外星生存标准组件（氧气/净水/供电/温控最小单元）、`工程资料库`、初始体征与能源库存（DESIGN §9.2）。
  - 依赖：M0-1、M0-3。验收：开局既有生存能力又有紧迫感（缓冲偏紧）。
- **M1-2 手动采集**
  - 宇航员走近资源点手动采收（沿用现状 `gatherPoint`），效率低且耗体能（DESIGN §5.4-Lv.0）。
  - 依赖：M1-1。验收：可手动搜集金属/有机物并入库。
- **M1-3 探索无人机**
  - 初始随舱无人机，派去探索地图、标注资源点与矿脉，提升资源搜索效率/稀有发现概率（DESIGN §5.4-Lv.1）。
  - 依赖：M1-1。验收：无人机可派出、回程反馈标注结果。
- **M1-4 网格化落点建造**
  - 基地网格，设施占 1×1 / 2×1 / 2×2 格，可选位落座、移动/拆除（DESIGN §5.1）。
  - 依赖：M1-2。验收：可落点一座设施并占用对应格。
- **M1-5 无线电力网（核心简化）**
  - 主基地原点+初始蓄电池+基础传输半径；`无线电力传输塔`扩覆盖；重叠圆合并电网；覆盖内共享、超范围不可运行；缺电按优先级降级（生命>生产>装饰）（DESIGN §5.2）。
  - 依赖：M1-4。验收：塔覆盖内设施通电生产，覆盖外提示"超出范围"。
- **M1-6 无限仓库直入**
  - 设施产物直接写入无限仓库，不做物流/输送带（DESIGN §5.3）。
  - 依赖：M1-4。验收：产物即时入库且不排队不阻塞。
- **M1-7 首批像素素材**
  - 宇航员 + 逃生舱 + 太阳能/净水/制氧相关设施贴图，按 §11 像素规范（16/32 槽位、统一调色板）。
  - 依赖：O2。验收：像素观感统一，可在场景摆放。

---

## 阶段 M2 · 昼夜天气 + 温度/舒适度 + 飞船往返
对应 DESIGN §4.3/§4.4、§6.1、§12-M2。

- **M2-1 昼夜与天气**
  - 相位化昼夜影响太阳能；天气事件表（沙暴/冰封/雷电/极昼极夜）（DESIGN §4.3）。
  - 依赖：M0-2。验收：「攒电池过夜」为可玩策略。
- **M2-2 温度 / 舒适度**
  - `temperature` 体征由 baseTemp 与供暖/制冷演化；`comfort` 由起居/供暖提升并反哺疲劳/精神（DESIGN §4.4）。
  - 依赖：M1-5。验收：无供暖持续掉温；起居提升舒适生效。
- **M2-3 飞船往返与装载**
  - 星系图可往返、各星球可重复登录且设施按星球分片保留；起飞弹"装载清单"按载重选随船物资（DESIGN §6.1、附录A）。
  - 依赖：M0-3。验收：A↔B 往返，各自设施保留，装载受载重限制。
- **M2-4 跃迁消耗接入宿星系参数**
  - 跃迁消耗 = 燃料 + 能量；燃料系数按真实 B 口径 `M^(-1/4)`（DESIGN §10.1）。
  - 依赖：M2-3。验收：矮恒星跨星更费燃料效果可见。

---

## 阶段 M3 · 无人采集机 + 事件 + 星球门槛 + 宿星系难度
对应 DESIGN §5.4、§6.2、§10、§12-M3。

- **M3-1 无人采集机**
  - 可建造，替代手动自动采收，支持多台部署；产出直入仓库（DESIGN §5.4-Lv.2）。
  - 依赖：M1-5。验收：部署后自动产出，数量可叠加。
- **M3-2 随机事件池**
  - `EventPool` 按星球环境权重抽取，弹出决策卡片（新界面），多抉择带即时收益/副作用（DESIGN §6.2）。
  - 依赖：M0-2。验收：触发事件并完成一个决策分支。
- **M3-3 星球特色资源**
  - 风力/光照/油气/气态大行星（不可登录但可采气矿）等特色资源及对应系数（DESIGN §10.2）。
  - 依赖：M3-1。验收：不同星球具有可辨识的特色资源。
- **M3-4 宿星系四维度生成**
  - 恒星大小/行星数量/资源密度/行星大小 → 地图难度与生态（含产能与燃料系数）（DESIGN §10）。
  - 依赖：M2-4。验收：开局可选/可观察到不同星系参数。
- **M3-5 星球门槛与解锁引导**
  - 部分星球需宜居/科技门槛或信号塔解锁；随目标卡逐步引导（DESIGN §6.1、§8.4）。
  - 依赖：M3-4。验收：达成条件可解锁新星球。

---

## 阶段 M4 · 前难后易平衡 + 星门终局 + UI/打磨
对应 DESIGN §2、§5.5、§9、§8、§12-M4。

- **M4-1 前难后易数值平衡**
  - 分段难度：前期手采/缓冲小最紧张，中期自动化回落，后期舒适无忧（DESIGN §9.3）。
  - 依赖：各玩法就绪。验收：playtest 验证前期有张力、后期不劝退。
  - **完成**：起始生命缓冲收紧（氧 18→5 / 水 12→4 / 食 9000→4000kJ，无基建仅能撑约 3~4 个游戏天，求生期张力实）；基础每日消耗由数据层单一来源（life.js `daily`：氧 1.2 / 水 1.0 / 食 1300 kJ），替换 game.js 硬编码 0.25/0.20/260；首座净水/氧站/作物舱即可使净产出转正 → 舒适期回稳（后易）。在 127.0.0.1:8770 验证起手数值与自检通过、无报错。
- **M4-2 星门终局建筑**
  - 后期解锁分段工程：基础设施→核心环→点火校准（连接母星）；触发终局结算（DESIGN §5.5、§2.3）。
  - 依赖：M4-1。验收：集齐资源后可推进星门各阶段并终局。
- **M4-3 玻璃化像素 UI**
  - 半透明淡蓝/灰白玻璃面板统一封装，与像素世界分工（DESIGN §8）。响应式收叠（§8.3）。
  - 依赖：O2。验收：HUD/面板符合科技感，移动端可用。
- **M4-4 动效与特效**
  - 能量扫描线/辉光/粒子等克制化微特效（DESIGN §8.1、§11）。像素动效优先。
  - 依赖：O2。验收：特效不抢像素世界、性能稳定。
  - **完成**：纯 CSS 流光 sheen 扫过按钮/徽章、动态能量流光边框（`fx-flow`，用于胜利结算卡与星门当前阶段）、overlay/结算/地图极低透明度像素扫描线、临界体征文字呼吸；Phaser 世界层新增 `px`/`glowTex` 贴图与 `pixelBurst` 像素粒子系统，覆盖采集(银蓝/草绿)、建造落座(草绿)、无人机起飞&推进尾迹、跃迁摄影机闪光+粒子爆裂；无线电力覆盖以呼吸式淡蓝辉光圈可视化。已在 127.0.0.1:8770 浏览器验证，无控制台报错、性能稳定。

---

## 阶段 M5 · 收尾
- **M5-1 性能优化**：程序化纹理 + 避免实时 Canvas 重绘；存档迁移兼容（DESIGN §11.3、§13）。
  - **完成**：程序化纹理已满足（makeTextures 无外部资源）；HUD 体征卡刷新由每帧改为 ~10fps 节流。**存档续玩已接入**：Core 运行态序列化到 localStorage（`rs_game_save`，含星系四维/各星球 spec/建筑/资源/体征/星门/无人机/事件冷却/引导标记），每 30s 自动静默存档；菜单新增"↻ 继续上次"（有档才显示），读档后还原状态并重绘基地（网格占位防重叠）。浏览器验证：无档隐藏、可存档可回读、续档体征/疲劳/进度完整恢复、无报错。数据层 SimSave 本就带 CUR_VERSION/迁移/自检通过。
- **M5-2 全流程 playtest**：每里程碑后执行 `trae-remote-official:game-studio:game-playtest` 冒烟/截图/structured 缺陷报告（DESIGN §12）。
  - **完成**：全流程功能冒烟覆盖 开始界面/难度联动/HUD5体征/建造10设施/操作说明/手动采集/网格落座/无人机/星系图四维/仓库/事件日志/星门三阶段/目标卡进度，核心循环均正常、无阻塞级缺陷。**缺陷报告见对话**；本次修复 **中危：跨星球跃迁后网格占用残留**（`_buildBase` 每次进场景统一 `repopulateGrid` 重建占用，含开局/重开/跃迁/读档）——已验证重建后占用与建筑一致。净水器选点落座待人工实测复核（自动化光标限制）。
- **M5-3 外发试玩与打磨**：数据/美术/性能收尾。
  - **完成（重大优化重构）**：
    - **宇航员属性面板**（左上班/资源 下）：氧/水/饱食/疲劳 四项 % 条；温度/舒适/精神收敛为次级；当前行星·天数·时段随面板下方显示。
    - **生命模型重构**：舱内免氧并自动回氧、出舱耗氧；水分/饱食随活动消耗（行走×1.5、采集×2）；疲劳恒定；死亡判定按四主属性。
    - **舱室（应急舱）**：基地中央带墙矩形 + 前后双门缓冲室入口；舱内【饮水机/食物合成机/休息舱】可走近按空格交互（喝水耗仓库水、进食耗有机物、睡眠推进游戏内8h并清零疲劳）；舱内行走减速。
    - **资源显示**：左上直角材质（去圆角）资源条，含 金属/有机物/水/氧/食物/能量/燃料，不显示容量。
    - **行星地块多样化**：按 biome 渲染地表（启始星=草地、曜金尘/焦土=沙漠、冰川=雪原、潮汐海洋=蓝水+小岛、气态巨星=条状云带）；新增【潮汐海洋】（取水高效）与【气态巨星】（tech门槛，**不可登录只能环绕采集氢气燃料**，地图按钮切换"环绕采集"）。
    - **底部按钮栏**：改为左→右单行排布；新增【💾保存】（写入自动存档并导出 JSON 到本地浏览器下载）与【🚪退出】（保存后回主菜单）。
    - **目标卡**：可收起/展开。
  - 已在 127.0.0.1:8770 验证：drink/eat/rest 数值与上限、rest 推进 480 游戏秒、exitGame 回菜单、无控制台报错。

---

## 建议执行顺序
```
O1→O2→O3（并行）
 └► M0-1→M0-4 → M1-1→M1-7 → M2-1→M2-4 → M3-1→M3-5 → M4-1→M4-4 → M5-1→M5-3
每个阶段结束接一次 playtest。
```