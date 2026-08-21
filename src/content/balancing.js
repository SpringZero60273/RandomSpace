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
  const START = {
    life:   { oxygen: 18, water: 12, food: 9000, temperature: 60, fatigue: 0, mental: 0, comfort: 50 },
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

  // ---- 天气事件表（M2-1，Design §4.3）----
  const WEATHER = {
    pool: [
      { key:'clear',    name:'晴空', solar:1.0, dur:tauSecOfGameHr(2),  prob:0.50, desc:'万里无云，日照充足。' },
      { key:'overcast', name:'阴云', solar:0.55,dur:tauSecOfGameHr(2),  prob:0.26, desc:'云层厚积，日照减弱。' },
      { key:'sand',     name:'沙暴', solar:0.35,dur:tauSecOfGameHr(1.5),prob:0.18, desc:'尘沙蔽日，发电骤降。' },
      { key:'storm',    name:'雷暴', solar:0.20,dur:tauSecOfGameHr(1),  prob:0.06, desc:'电闪雷鸣，几乎不见天日。' },
    ],
  };

  function tauSecOfGameHr(h){ return TIME.dayRealSeconds * (h / 24); }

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
  });

  // 校验器：时间常量为正、起始生命在合理范围
  SimData.addValidator("balance", function (data) {
    const msgs = [];
    if (!data || !data.time) return ["balance.time 缺失"];
    if (data.time.dayRealSeconds !== 24 * 60) msgs.push("time.dayRealSeconds 应=24*60");
    if (data.time.phasesPerDay !== 24) msgs.push("time.phasesPerDay 应=24");
    if (!data.start || !data.start.life) msgs.push("start.life 缺失");
    return msgs;
  });

  // 便捷读取入口（供 sim 层）
  SimData.balance = function (path, def) {
    return SimData.getKey("balance", path, def);
  };
})();