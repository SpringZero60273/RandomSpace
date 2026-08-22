/* ============================================================
 * 《随机空间》content — balancing.js（全局数值单一来源，Design §14.2）
 * ------------------------------------------------------------
 * 承载跨系统的全局常量 / 时间 / 起始档位 / 成本曲线。
 * 通过 SimData 注册，sim 与渲染层一律读这里，禁止硬编码。
 * 依赖：registry.js（需先加载）。
 * ============================================================ */
"use strict";

(globalThis.SimData = globalThis.SimData || {});
(function () {
  // ---- 时间常量（单一天源：1 天 = 24 分钟 = 24 相位）----
  const TIME = {
    dayRealSeconds: 24 * 60,          // 1 游戏天 = 24 分钟现实
    phaseRealSeconds: 60,             // 1 相位 = 1 分钟
    phasesPerDay: 24,                 // 1 天 24 tick
  };

  // ---- 起始档位（逃生舱开局，Design §9.2 偏紧）----
  // M5-3：生命改宇航员面板 % 制（氧/水/饱食/疲劳），以下与 life.js 的 init 对齐
  const START = {
    // M5-7 去除精神；舒适度初始 0（睡眠加成 1.0x，每点舒适 +0.01）
    life:   { oxygen: 80, water: 75, food: 75, fatigue: 0, hp:100, temperature: 60, comfort: 0 },
    // M5-10 去除"食物"资源；有机物/纯水 起始 20kg；氧气起始 7200000ml(liquidO2 为 sim 层示意)
    stocks: { metal: 600, organics: 100, rawWater: 12, pureWater: 20,
              liquidO2: 7200, fuel: 120, hydrogen: 0, rareOre: 0, propellant: 0 },
    grid:   { batteryCap: 300, batteryIgnite: 300, originRange: 400 },
  };

  // ---- 出生杂物（逃生舱拆解余料，escape.js 使用）----
  const ESCAPE = {
    salvageMetal: 300,
    salvageOrganics: 200,
    rawWaterBoost: 18,
  };

  // ---- 昼夜日照系数（Design §4.3；环境影响在 weather.js 叠加）----
  const PHASE = {
    names: ["dawn", "day", "dusk", "night"],
    solarByPhase: { dawn: 0.5, day: 1.0, dusk: 0.35, night: 0.15 },
  };

  // ---- 跃迁 / 燃料合成（原 game.js travelCost / addFuel 魔法数）----
  const TRAVEL = {
    costBase: 100,          // 跃迁基础能量
    costRichnessMult: 40,   // 富饶度对能量加成
    costGravityFuel: 90,    // 重力对燃料系数（乘 gravity）
    fuelSync: { metal: 80, organics: 30, gain: 90 },  // 燃料合成投入/产出
  };

  // ---- 飞船装载（M2-3，Design §6.1 / 附录A）----
  const CARGO = {
    maxLoad: 500,           // 飞船载重上限（kg 当量）
    // 可装载资源键及其单位重量
    items: [
      { key:'metal',    unitW:1.0, label:'金属',  emoji:'🟤' },
      { key:'organics', unitW:1.0, label:'有机物',emoji:'🌿' },
      { key:'fuel',     unitW:1.0, label:'燃料',  emoji:'⛽' },
      { key:'water',    unitW:1.0, label:'水',    emoji:'💧' },
      { key:'oxygen',   unitW:1.0, label:'氧气',  emoji:'🫧' },
    ],
  };

  // ---- 网格化落点建造（M1-4，Design §5.1）----
  const GRID = {
    cell: 70,        // 单格边长（像素）
    radius: 8,       // 基地以原点为中心 ±8 格
  };

  // ---- 无线电力网（M1-5，Design §5.2） ----
  // M5-8 覆盖范围为正方形（网格对齐）：基地半宽5格、电力塔半宽3格（格 cell=70）
  const POWER = {
    originRadius: 5 * 70,    // 主基地初始方形供电范围半径(像素)=5格
    towerRadius: 3 * 70,     // 每座无线电力塔方形半径(像素)=3格
    batteryCap: 300,         // 蓄电池容量上限
  };

  // ---- 天气事件表（M2-1，Design §4.3；M5-4 增雨/雪 + 风速）----
  // wind: 风速档位（用于风力发电机产出系数），clear 微风 / 阴云弱风 / 雷暴强风 / 沙暴烈风
  const WEATHER = {
    pool: [
      { key:'clear',    name:'晴空',   solar:1.0, dur:tauSecOfGameHr(2),   prob:0.40, windMs:2.0, desc:'万里无云，日照充足。' },
      { key:'overcast', name:'阴云',   solar:0.55,dur:tauSecOfGameHr(2),   prob:0.26, windMs:3.5, desc:'云层厚积，日照减弱。' },
      { key:'sand',     name:'沙暴',   solar:0.35,dur:tauSecOfGameHr(1.5),prob:0.13, windMs:15, desc:'尘沙蔽日，发电骤降、风力强劲。' },
      { key:'storm',    name:'雷暴',   solar:0.20,dur:tauSecOfGameHr(1),  prob:0.09, windMs:20, desc:'电闪雷鸣，几乎不见天日、狂风大作。' },
      { key:'rain',     name:'雨天',   solar:0.45,dur:tauSecOfGameHr(1.5),prob:0.08, windMs:7,  desc:'细雨绵绵，风力渐起。' },
      { key:'blizzard', name:'暴风雪', solar:0.15,dur:tauSecOfGameHr(1),  prob:0.04, windMs:18, desc:'寒风卷雪，能见度骤降、狂风呼啸。' },
    ],
  };

  // M5-7 风速：单位 m/s。按"游戏钟表 10 分钟"刷新（1 游戏分钟=1 现实秒 → 约 10 现实秒）。
  const WIND = {
    changeSec: 10,      // 风力刷新间隔(现实秒)：游戏钟表 10 分钟 ≈ 10 现实秒
    jitter: 1.5,        // 每档内随机扰动幅度(m/s)：风速在 weather.windMs ± jitter 内浮动
  };

  // M5-4 建造系统：交互式施工（宇航员逐次交互）与设施多台/升级上限
  const BUILD = {
    interactProgress: 0.1,   // 每次建造交互提升 10% 进度
    interactCount: 10,       // 10 次建成本设施
    interactHour: 1,         // 每次交互耗时 1 游戏小时
    dangerMargin: 0.12,      // 生命体征剩余 12% 视为危险，禁止交互
    maxInstances: 5,         // 每种设施最多 5 台
    maxLevel: 5,             // 每台最高 5 级（与 GRADE.maxLevel 一致）
  };

  function tauSecOfGameHr(h){ return TIME.dayRealSeconds * (h / 24); }

  // ---- 星门终局（M4-2，Design §5.5）----
  // 三段式大型工程：基础设施 → 核心环 → 点火校准（连接母星）。
  // 点火需消耗「硅岩燃料」——由硅岩精炼器产出的特殊硅岩在点火阶段注入。
  // 注意：能源消耗用「燃料fuel」（无限仓库、不受蓄电池 cap 限制），避免能量 cap=300 卡死大额需求。
  const STARMAP = {
    enabled: true,
    // 三段阶段定义：name/emoji/desc + 触发下一阶段需要投入的物资
    stages: [
      { key:'infra', name:'基础设施', emoji:'🧱', desc:'浇筑星门基座与承力支架，为巨型环形结构打地基。',
        cost:{ metal:2000, organics:800, fuel:600 }, reward:null },
      { key:'core',  name:'核心环',   emoji:'🔰', desc:'安装环绕母星坐标的超导核心环，汇聚稳定锚点。',
        cost:{ metal:4000, organics:1500, silicon:60, fuel:1200 }, reward:null },
      { key:'ignite',name:'点火校准', emoji:'⚡', desc:'注入硅岩燃料，点燃核心环，将航路校准至母星坐标。',
        cost:{ siliconFuel:400, fuel:3000 }, reward:{ win:true } },
    ],
    // 硅岩燃料配方：硅岩(silicon) 精炼合成硅岩燃料(siliconFuel)
    fuelRecipe: { silicon: 5, energy: 40, siliconFuel: 1 },
    // 终局胜利条件别名帧数后结算
    winDelay: 1600,
  };

  // ---- 舱室（初始家园：墙壁 + 出入口双门缓冲室 + 内部交互点）----
  const STATION = {
    w: 360, h: 250,          // 舱室矩形尺寸（像素，基点=舱中心 BASE_R）
    doorW: 120,              // 出入口（气闸缓冲室）缺口宽度
    airlockH: 72,            // 出入口外挂的小型"气闸缓冲室"（双层门）深度
    podUseRange: 90,         // 距交互点多大判定"可交互"
    podSpeedMult: 0.5,       // 舱内行走减速（营造"室内"感）
    wallTh: 12,              // 墙体厚度（视觉与碰撞）
    // M5-7 舱内交互点（相对舱中心偏移）：饮水机 / 食物合成机 / 无人机操控屏 / 休眠舱
    pods: {
      drink: { emoji:'💧', name:'饮水机',     x:-120, y:25,
        tip:'喝水（耗仓库水）' },
      eat:   { emoji:'🍖', name:'食物合成机', x:120,  y:25,
        tip:'进食（耗有机物）' },
      drone: { emoji:'🖥', name:'无人机操控屏', x:0,   y:-95,
        tip:'打开无人机界面（管理无人机站）' },
      sleep: { emoji:'🛏', name:'休眠舱',     x:108,  y:-95,   // M5-8 左移20px避开绿植
        tip:'睡眠恢复疲劳（时间流逝加快）' },
    },
    // M5-7 舱内家居装饰（相对舱中心偏移）：白条灯 / 换气扇 / 初始绿植
    decor: {
      stripLights: [ {x:-70,y:-112,w:120}, {x:70,y:-112,w:120} ],  // 顶壁白色条状灯
      fan:       { x:0,  y:-60 },                                  // 天花换气扇(中心)
      plants:    [ {x:-150,y:-80}, {x:150,y:-80}, {x:-150,y:90}, {x:150,y:90} ], // 四角绿植
    },
  };

  // M5-7 无人机站/无人机参数：每座无人机站含 1 台采集无人机(飞行器) + 1 台探索无人机(履带车)
  const DRONE_STATION = {
    chargePerHour: 10,      // 每小时充电 10%（10 小时充满）
    tripHours: 10,          // 每次外出 10 游戏小时
    drainPerHour: 10,       // 外出每小时耗电 10%（耗尽即返航）
    // 探索无人机：提高星球探索度
    exploreTripGain: 0.5,   // 初始每趟探索度 +0.5%
    exploreLevelMult: 0.3,  // 站台每级额外 +0.3% 探索度（升级提高探索范围/一次性探索度）
    takeoffReq: 2,          // 离开当前星球所需探索度(%)
    // 采集无人机：外出期间每小时事件判定
    collectChance: 0.7,     // 每小时发生事件概率(70%)
    collectMetalW: 0.45,    // 遇金属概率权重
    collectOrgW:   0.35,    // 遇有机物概率权重
    collectNoneW:  0.20,    // 无发现概率权重
    collectMetalAmt: 8,     // 遇金属基础量(kg)
    collectOrgAmt:   6,     // 遇有机物基础量(kg)
    collectLevelMult: 0.5,  // 站台每级事件量加成(+50%)
    // 手动操控：无人机界面操作，提高资源事件产出
    manualMult: 4,          // 手动操控产出倍率 ×4
    manualHours: 4,         // 手动操控持续(游戏小时)
  };

  // M5-10 休眠：本游戏 1 游戏小时 = 60 游戏秒。"现实1秒=游戏30分钟"即 1 现实秒推进 30 游戏秒(timeScale=30)。
  // 疲劳按每小时 12.5%×舒适系数 恢复；睡眠时长 = 当前疲劳/((1+舒适/100)×12.5)，向上取整游戏小时。
  const PROGRESS = {
    defaultSec: 5,          // 默认交互读条(现实秒)
    gatherSec: 10,          // 采集读条(现实秒)
    sleepRealSecPerGameSec: 30,   // 休眠时间加速：现实1秒 = 游戏30分钟 = 30 游戏秒
    sleepFatiguePerHour: 12.5,     // 休眠每游戏小时恢复疲劳(%)，乘舒适系数(1 + 舒适*0.01)
    sleepWakeThreshold: 10,        // 休眠中水/饱食任一低于该% → 强制醒来
  };

  // M5-10 氧气：单位 毫升(ml)。宇航员自带氧气瓶容量 120000ml。
  // 基础耗氧 250ml/分钟；运动/交互 ×2(500)，休眠 ×0.5(125)。
  // 基地初始氧库 7200000ml；绿植每盆产氧 15ml/分钟（远低于消耗）。
  const OXYGEN = {
    capML: 120000,          // 宇航员氧气瓶容量(ml)
    baseMLmin: 250,         // 基础耗氧(ml/分钟)
    plantMLmin: 15,         // 每盆绿植产氧(ml/分钟)
    plants: 4,              // 舱内初始绿植盆数
    prodMLunitDay: 800000,  // 每台"1 效能单位"氧气合成站每游戏天产氧(ml)
    initialML: 7200000,     // 起始基地氧库(ml)
  };

  // M5-10 水分/饱食 代谢基准：克容量 + 每小时基础消耗（面板条 % = 克容量占比）
  const METABOLISM = {
    water:{ capGram:1500, baseGperH:100 },  // 水分条总量 1500g，基础消耗 100g/h(≈6.67%/游戏小时)
    food: { capGram:1500, baseGperH:80  },  // 饱食条总量 1500g，基础消耗 80g/h(≈5.33%/游戏小时)
  };

  // M5-5 舱内/采集交互时长（单位分钟；1 游戏分钟 = 1 现实秒，推进 Core.time 并以生命体征演算推演）
  const INTERACT = {
    drinkMin: 1,       // 饮水交互时长(分钟)
    eatMin:   10,      // 进食交互时长(分钟)
    gatherMin:30,      // 采集交互时长(分钟，暂定)
    // M5-6 交互疲劳：建造/饮水/进食/采集等交互期间，疲劳按每游戏小时 6.25% 累积（默认值）
    fatiguePerHour: 6.25,
  };

  // M5-5 无人机远程操控：自动采集仅手动的 x0.25，操作操控屏后临时提升至手动倍率
  const DRONE_CTRL = {
    autoEff: 0.25,     // 无人采集机自动采集效率 = 手动的 x0.25
    ctrlEff: 1.0,      // 远程操控手动采集时效率（提升至 x1.0）
    ctrlSec: 600,      // 一次远程操控的效率增益持续(现实秒)=10 分钟
    workMin: 5,        // 一次远程操控交互耗时(分钟)
  };

  const BALANCE = SimData.register("balance", {
    time: TIME,
    start: START,
    escape: ESCAPE,
    phase: PHASE,
    travel: TRAVEL,
    cargo: CARGO,
    grid: GRID,
    power: POWER,
    weather: WEATHER,
    wind: WIND,
    oxygen: OXYGEN,
    metabolism: METABOLISM,
    interact: INTERACT,
    droneCtrl: DRONE_CTRL,
    droneStation: DRONE_STATION,
    progress: PROGRESS,
    build: BUILD,
    starmap: STARMAP,
    station: STATION,
  });

  // 校验器：时间常量为正、起始生命在合理范围
  SimData.addValidator("balance", function (data) {
    const msgs = [];
    if (!data || !data.time) return ["balance.time 缺失"];
    if (data.time.dayRealSeconds !== 24 * 60) msgs.push("time.dayRealSeconds 应=24*60");
    if (data.time.phasesPerDay !== 24) msgs.push("time.phasesPerDay 应=24");
    if (!data.start || !data.start.life) msgs.push("start.life 缺失");
    // M4-2 starmap 校验：三段式 + 点火阶段需 win 奖励 + fuelRecipe 存在
    if (data.starmap && data.starmap.enabled) {
      if (!data.starmap.stages || data.starmap.stages.length !== 3) msgs.push("starmap.stages 应为 3 段");
      if (!data.starmap.stages || !data.starmap.stages[2].reward || !data.starmap.stages[2].reward.win)
        msgs.push("starmap 点火阶段(stages[2])应含 reward.win");
      if (!data.starmap.fuelRecipe) msgs.push("starmap.fuelRecipe 缺失");
    }
    return msgs;
  });

  // 便捷读取入口（供 sim 层）
  SimData.balance = function (path, def) {
    return SimData.getKey("balance", path, def);
  };
})();