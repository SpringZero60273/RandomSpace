/* ============================================================
 * 《随机空间》Sim 模拟层 —— M0-1：三层资源模型
 * ------------------------------------------------------------
 * 依据 Design §4.1（三层资源模型）与 §7.1（simulation/render/ui 分离）。
 *
 * 三层约束：
 *   Life（生命体征）：只由"净供需 + 环境压力"驱动，永不直接从库存加减。
 *   Stocks（物料库存）：仓库无限大，产物直接入库；增减只由"设施出入"决定。
 *   Grid（能源网格）：无线全局电网的瞬时可量（产需）与蓄电池存储。
 * 三者唯一连接点是"设施"。
 * ------------------------------------------------------------
 * 本模块为纯状态（不依赖 Phaser/DOM），可单测、可序列化。
 * ============================================================ */
"use strict";

/* ---------------- 时间常量（单一来源 —— 从数据层读取，Design §14） ---------------- */
// 以浏览器全局命名空间暴露 Sim，保持单页可运行
var Sim = (typeof globalThis !== "undefined" ? globalThis : {}).Sim || (globalThis.Sim = {});

/* 读取数据层 balance.time（若 SimData 未加载则回退内联默认，保证各测试环境可跑） */
function _bal(p, def) {
  const sd = typeof globalThis !== "undefined" ? globalThis.SimData : null;
  const t = sd && sd._store && sd._store.balance ? sd._store.balance.time : null;
  if (t && t[p] !== undefined) return t[p];
  return def;
}

// 1 游戏天 = 24 分钟现实 = 1440 秒；1 相位 tick = 1 分钟 = 60 秒
Sim.DAY_SECONDS = _bal("dayRealSeconds", 24 * 60);
Sim.PHASE_SECONDS = _bal("phaseRealSeconds", 60);
Sim.PHASES_PER_DAY = Math.round(Sim.DAY_SECONDS / Sim.PHASE_SECONDS); // 24

// 昼夜相位名（顺序循环）
Sim.PHASE_NAMES = _bal("names") || ["dawn", "day", "dusk", "night"];
// 各相位日照系数（太阳能产出乘数）；夜间偏低迫使攒电池过夜
Sim.SOLAR_BY_PHASE = _bal("solarByPhase") || { dawn: 0.5, day: 1.0, dusk: 0.35, night: 0.15 };

/* ---------------- 生命体征定义（对应 Design §4.1-A） ---------------- */
// mode: 'min' 表示触底危险（存量越低越危险）；'max' 表示过载危险（值越高越危险）
Sim.LIFE_DEF = {
  oxygen:      { label: "氧气",      unit: "kg", max: 40,    baseTick: -0.16, mode: "min" },
  water:       { label: "水分",      unit: "kg", max: 30,    baseTick: -0.14, mode: "min" },
  food:        { label: "食物能量",  unit: "kJ", max: 22000, baseTick: -260,   mode: "min" },
  temperature: { label: "温度",      unit: "℃",  max: 100,   baseTick: 0,     mode: "min" },
  fatigue:     { label: "疲劳",      unit: "%",  max: 100,   baseTick: 0.45,  mode: "max" },
  mental:      { label: "精神",      unit: "%",  max: 100,   baseTick: 0.18,  mode: "max" },
};

/* ---------------- 物料库存定义（对应 Design §4.1-B） ---------------- */
Sim.STOCK_DEF = {
  metal:      { label: "金属",  unit: "kg" },
  organics:   { label: "有机物",unit: "kg" },
  rawWater:   { label: "原水",  unit: "kg" },
  pureWater:  { label: "纯水",  unit: "kg" },
  liquidO2:   { label: "液氧",  unit: "kg" },
  food:       { label: "食物",  unit: "kJ" },
  fuel:       { label: "燃料",  unit: "kg" },
  hydrogen:   { label: "氢",    unit: "kg" },
  rareOre:    { label: "稀有矿",unit: "kg" },
  propellant: { label: "推进剂",unit: "kg" },
};

/* ---------------- 断电优先级（对应 Design §5.2） ---------------- */
Sim.POWER_PRIORITY = ["life", "production", "lighting"];

/* ============================================================
 * 状态创建与克隆
 * ============================================================ */
// 生成初始状态（逃生舱起手配置对应 Design §9.2，M1-1 会接入）
Sim.createState = function (opts) {
  opts = opts || {};
  const state = {
    version: 1,            // 存档结构版本
    timeSec: 0,            // 累计现实秒
    day: 1,                // 当前游戏天数
    phaseIndex: 0,         // 当前相位索引（0..23）
    // ---- 三层 ----
    life:   {},            // Life
    stocks: {},            // Stocks（无限仓库）
    grid: {
      producingKWh: 0,     // 当前发电（kWh/相位）
      demandKWh: 0,        // 当前总需求（kWh/相位）
      batteryKWh:  0,      // 蓄电池剩余
      batteryCap: 0,       // 蓄电池容量
      deficitRatio: 0,     // 缺电比例 0..1
      originRange: 0,      // 主基地无线传输半径（格）
      towers: [],          // 无线塔列表 [{x,y,range,alive}]
      coverage:[],
    },
    planet:      null,     // 当前星球 key
    planets:     {},       // 各星球分片 {key:{...}}
    visited:     [],       // 已访问星球 key
    buildings: [],          // 已建/部署设施（按星球分片）
    meta: { starParams: null }, // 宿星系四维度（§10 后续接入）
  };

  // ---- 起始数据从数据层读取（Design §14；未加载时回退内联默认）----
  const sd = globalThis.SimData;
  const bal = sd && sd._store && sd._store.balance ? sd._store.balance : null;
  const defStart = {
    life:   { oxygen: 18, water: 12, food: 9000, temperature: 60, fatigue: 0, mental: 0 },
    stocks: { metal: 600, organics: 400, rawWater: 12, pureWater: 6,
              liquidO2: 15, food: 7000, fuel: 120, hydrogen: 0, rareOre: 0, propellant: 0 },
    grid:   { batteryCap: 300, batteryIgnite: 300, originRange: 400 },
  };
  const S = bal && bal.start ? bal.start : defStart;

  // 生命体征初始化（沿用数据层起始档位，可被 opts.life 覆盖）
  const defLife = S.life || defStart.life;
  const L = opts.life || defLife;
  Object.keys(Sim.LIFE_DEF).forEach((k) => { state.life[k] = clampNum((L[k] ?? defLife[k]), 0, Sim.LIFE_DEF[k].max); });

  // 库存初始化（逃生舱带来的基础物资）
  const D = opts.stocks || S.stocks || defStart.stocks;
  Object.keys(Sim.STOCK_DEF).forEach((k) => { state.stocks[k] = clampNum(D[k] ?? 0, 0, Infinity); });

  // 电网初值
  state.grid.batteryCap  = opts.batteryCap  ?? (S.grid && S.grid.batteryCap)  ?? 300;
  state.grid.batteryKWh  = opts.batteryIgnite ?? state.grid.batteryCap;
  state.grid.originRange = opts.originRange ?? (S.grid && S.grid.originRange) ?? 400;

  return state;
};

// 深拷贝一份状态（脱离引用，便于存档/回滚）
Sim.cloneState = function (s) {
  return JSON.parse(JSON.stringify(s));
};

/* ============================================================
 * 三层一致性断言（核心约束，对应 Design 附录A-2）
 * ============================================================ */
// 校验 Life 的合法性（值域与危险态判断）
Sim.lifeStatus = function (life) {
  const bad = [];
  Object.keys(Sim.LIFE_DEF).forEach((k) => {
    const d = Sim.LIFE_DEF[k];
    const v = life[k];
    if (typeof v !== "number" || Number.isNaN(v)) bad.push(k + "非数字");
    if (v < 0 || v > d.max) bad.push(k + "越界(" + v + ")");
  });
  return bad;
};

// 校验 Stocks 非负
Sim.stockStatus = function (stocks) {
  const bad = [];
  Object.keys(Sim.STOCK_DEF).forEach((k) => {
    const v = stocks[k];
    if (typeof v !== "number" || Number.isNaN(v) || v < 0) bad.push(k + "越界(" + v + ")");
  });
  return bad;
};

// 校验电网非负、蓄电池不超容量、缺电比例 0..1
Sim.gridStatus = function (grid) {
  const bad = [];
  if (grid.batteryKWh < 0) bad.push("batteryKWh<0");
  if (grid.batteryCap < 0) bad.push("batteryCap<0");
  if (grid.deficitRatio < 0 || grid.deficitRatio > 1) bad.push("deficitRatio越界");
  if (grid.producingKWh < 0 || grid.demandKWh < 0) bad.push("产需为负");
  return bad;
};

// 通用完整性检查：返回错误列表，空数组表示通过
Sim.assertConsistent = function (s) {
  const errs = []
    .concat(Sim.lifeStatus(s.life))
    .concat(Sim.stockStatus(s.stocks))
    .concat(Sim.gridStatus(s.grid));
  // 关键不变式：Life 取值不得引用 Stocks（本模型强制分表，校验字段集独立）
  const lifeKeys = Object.keys(Sim.LIFE_DEF).sort().join(",");
  const stockKeys = Object.keys(Sim.STOCK_DEF).sort().join(",");
  if (Object.keys(s.life).sort().join(",") !== lifeKeys) errs.push("life字段与定义不一致");
  if (Object.keys(s.stocks).sort().join(",") !== stockKeys) errs.push("stocks字段与定义不一致");
  return errs;
};

/* ============================================================
 * 三层间唯一入口：通过"设施"读写
 * （M0-1 只定义契约与占位，设施内容由 M1 及 content 阶段填充）
 * ============================================================ */
// 设施对三层的作用描述（仅示例签名；具体设施表后续接入）
Sim.JOBS_SIGN = {
  deposit:   { from: "stock",  to: "stock",  note: "产出直接入库" },
  consume:   { from: "stocks+grid", to: "life", note: "净供需驱动生命体征" },
};

// 统一出/入库接口（确保唯一路径）
Sim.deposit = function (s, key, amount) {
  if (!(key in Sim.STOCK_DEF)) throw new Error("无效库存键: " + key);
  if (amount < 0) throw new Error("deposit 不允许负数: " + amount);
  s.stocks[key] = clampNum((s.stocks[key] || 0) + amount, 0, Infinity);
  return s.stocks[key];
};
Sim.withdraw = function (s, key, amount) {
  if (!(key in Sim.STOCK_DEF)) throw new Error("无效库存键: " + key);
  if (amount < 0) throw new Error("withdraw 不允许负数: " + amount);
  const have = s.stocks[key] || 0;
  const real = Math.min(have, amount);
  s.stocks[key] = clampNum(have - real, 0, Infinity);
  return real; // 返回实际扣除量
};

// 工具
function clampNum(v, lo, hi) { v = Number(v); if (Number.isNaN(v)) v = 0; return v < lo ? lo : (v > hi ? hi : v); }

/* ============================================================
 * 自检（纯逻辑，不依赖 Phaser）
 * ============================================================ */
Sim.selfTest = function () {
  const s = Sim.createState();
  const errs = Sim.assertConsistent(s);
  if (errs.length) {
    console.error("[Sim.selfTest] 初始状态不一致:", errs);
    return false;
  }
  // 走唯一入口操作库存，再校验
  Sim.deposit(s, "metal", 50);
  Sim.withdraw(s, "fuel", 40);
  const errs2 = Sim.assertConsistent(s);
  if (errs2.length) {
    console.error("[Sim.selfTest] 操作后不一致:", errs2);
    return false;
  }
  console.info("[Sim.selfTest] 三层资源模型校验通过");
  return true;
};