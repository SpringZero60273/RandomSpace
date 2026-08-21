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
    life:   { oxygen: 80, water: 75, food: 75, fatigue: 0, mental: 0, temperature: 60, comfort: 50 },
    stocks: { metal: 600, organics: 400, rawWater: 12, pureWater: 6,
              liquidO2: 15, food: 7000, fuel: 120, hydrogen: 0, rareOre: 0, propellant: 0 },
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
      { key:'food',     unitW:0.01,label:'食物',  emoji:'🍖' },
    ],
  };

  // ---- 网格化落点建造（M1-4，Design §5.1）----
  const GRID = {
    cell: 70,        // 单格边长（像素）
    radius: 8,       // 基地以原点为中心 ±8 格
  };

  // ---- 无线电力网（M1-5，Design §5.2） ----
  const POWER = {
    originRadius: 420,   // 主基地初始无线传输半径（像素）
    towerRadius: 300,    // 每座无线电力塔扩展半径（像素）
    batteryCap: 300,     // 蓄电池容量上限
  };

  // ---- 天气事件表（M2-1，Design §4.3；M5-4 增雨/雪 + 风速）----
  // wind: 风速档位（用于风力发电机产出系数），clear 微风 / 阴云弱风 / 雷暴强风 / 沙暴烈风
  const WEATHER = {
    pool: [
      { key:'clear',    name:'晴空',   solar:1.0, dur:tauSecOfGameHr(2),   prob:0.40, wind:1.0, desc:'万里无云，日照充足。' },
      { key:'overcast', name:'阴云',   solar:0.55,dur:tauSecOfGameHr(2),   prob:0.26, wind:1.2, desc:'云层厚积，日照减弱。' },
      { key:'sand',     name:'沙暴',   solar:0.35,dur:tauSecOfGameHr(1.5),prob:0.13, wind:3.2, desc:'尘沙蔽日，发电骤降、风力强劲。' },
      { key:'storm',    name:'雷暴',   solar:0.20,dur:tauSecOfGameHr(1),  prob:0.09, wind:2.2, desc:'电闪雷鸣，几乎不见天日。' },
      { key:'rain',     name:'雨天',   solar:0.45,dur:tauSecOfGameHr(1.5),prob:0.08, wind:1.5, desc:'细雨绵绵，地面泛起水花。' },
      { key:'blizzard', name:'暴风雪', solar:0.15,dur:tauSecOfGameHr(1),  prob:0.04, wind:3.0, desc:'寒风卷雪，能见度骤降。' },
    ],
  };

  // M5-4 风力发电：风速基准 + 随风速变动的随机扰动幅度（供 game.js 计算 wind 系数）
  const WIND = {
    base: 1.0,          // 基础风速系数
    jitter: 0.35,       // 每帧随机扰动幅度（风速在 weather.wind ± jitter 内浮动）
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
    // 舱内三处交互点（相对舱中心偏移）
    pods: {
      drink: { emoji:'💧', name:'饮水机',   x:-105, y:60,
        tip:'喝水（耗仓库水）' },
      eat:   { emoji:'🍖', name:'食物合成机', x:105,  y:60,
        tip:'进食（耗有机物）' },
      rest:  { emoji:'🛏', name:'休息舱',   x:0,    y:-85,
        tip:'睡眠恢复疲劳' },
    },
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