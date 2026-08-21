/* ============================================================
 * 《随机空间》Sim — M0-2：相位 tick 结算器
 * ------------------------------------------------------------
 * 依据 Design §4.2/§4.3/§4.5 与 §9.1：
 *   1 相位 tick = 1 分钟现实 = 60 秒；1 天 = 24 tick。
 * 每个相位结算：Phase 推进 → 发电(受昼夜日照) → 电网态 → 设施出入库 → 生命体征。
 * 纯状态，不依赖 Phaser/DOM，可单测。
 * 依赖：Sim.core（三层资源模型）。加载顺序须在 core.js 之后。
 * ============================================================ */
"use strict";

var Sim = (typeof globalThis !== "undefined" ? globalThis : {}).Sim || (globalThis.Sim = {});
var SimTick = (globalThis.SimTick = {});
globalThis.SimTick = SimTick;

/* 单相位折算因子：把"X / 天"换算成"X / tick"
 * 例如 baseTick 是每天消耗，则每相位消耗 = baseTick / Sim.PHASES_PER_DAY  */
SimTick.PHASE_FRAC = function () { return 1 / Sim.PHASES_PER_DAY; };

/* ============================================================
 * 相位推进
 * ============================================================ */
// 返回当前相位名（由 phaseIndex 0..23 映射）
SimTick.phaseName = function (s) {
  const names = Sim.PHASE_NAMES;
  // 24 相位按 dawn/day/dusk/night 各占 6
  const cyc = Math.floor(s.phaseIndex / 6) % 4;   // 每小时一组，x4 循环
  return names[cyc];
};

// 当前日照系数（太阳能产出乘数）
SimTick.solarFactor = function (s) {
  return Sim.SOLAR_BY_PHASE[SimTick.phaseName(s)] != null
    ? Sim.SOLAR_BY_PHASE[SimTick.phaseName(s)] : 0.5;
};

// 推进一格相位（纯状态，推进 time/phase/day）
SimTick.advance = function (s) {
  s.timeSec += Sim.PHASE_SECONDS;
  s.phaseIndex = (s.phaseIndex + 1) % Sim.PHASES_PER_DAY;
  if (s.phaseIndex === 0) s.day += 1;  // 满 24 相位进一天
  return s;
};

/* ============================================================
 * 电网态结算（对应 Design §5.2）
 * 入参：produce 本相位各发电设施总和(kWh/tick)，demand 覆盖内总需求(kWh/tick)
 * 输出：写入 s.grid 的 producing/demand/battery/deficit
 * 规则：产出富余存电池；不足则电池放电顶替，仍缺则缺口比例计入 deficitRatio。
 * ============================================================ */
SimTick.gridStep = function (s, produce, demand) {
  const g = s.grid;
  g.producingKWh = produce;
  g.demandKWh = demand;
  // 富余 -> 充电
  if (produce >= demand) {
    const surplus = produce - demand;
    g.batteryKWh = clamp01c(g.batteryKWh + surplus, 0, g.batteryCap);
    g.deficitRatio = 0;
  } else {
    // 不足：先放电池
    const need = demand - produce;
    const fromBattery = clamp01c(g.batteryKWh - need, 0, g.batteryCap);
    if (fromBattery < need) {
      // 仍有缺口 -> 按缺电比例降级
      const stillShort = need - fromBattery;
      g.deficitRatio = clamp01c(stillShort / demand, 0, 1);
    } else {
      g.deficitRatio = 0;
    }
    g.batteryKWh = clamp01c(g.batteryKWh - need, 0, g.batteryCap);
  }
  return g;
};

// 按优先级算实际生效产出（仅示意分层；具体设施降级在 M1 阶段）
SimTick.applyPriority = function (g, produce) {
  // 覆盖内所有用电设施总需求,缺电比例下按优先级扣减（生命>生产>照明）
  return {
    lifeEff:  clamp01c(1 - g.deficitRatio, 0, 1),
    prodEff:  clamp01c(1 - g.deficitRatio > 0.5 ? 1 - g.deficitRatio : 0.4, 0, 1),
  };
};

/* ============================================================
 * 生命体征结算
 * 把各设施净供需映射到体征。M0-2 提供"净供给"参数接口：
 *   suppliers: { oxygen:+x(kg/tick), water:+x, food:+x(kJ/tick), heat:+x }
 *   信号由设施出入库驱动（Design §4.1：Life 由净供需驱动）
 * ============================================================ */
SimTick.lifeStep = function (s, suppliers) {
  const sup = suppliers || {};
  const def = Sim.LIFE_DEF;
  const frac = SimTick.PHASE_FRAC();

  // 基础消耗（每日 baseTick，转 /tick）叠加上设施供给（均按 /tick）
  const v = s.life;
  v.oxygen      = clamp01c(v.oxygen      + sup.oxygen      + def.oxygen.baseTick      * frac, 0, def.oxygen.max);
  v.water       = clamp01c(v.water       + sup.water       + def.water.baseTick       * frac, 0, def.water.max);
  v.food        = clamp01c(v.food        + sup.food        + def.food.baseTick        * frac, 0, def.food.max);
  v.temperature = clamp01c(v.temperature + (sup.heat || 0) + def.temperature.baseTick * frac, 0, def.temperature.max);
  v.fatigue     = clamp01c(v.fatigue     + def.fatigue.baseTick * frac, 0, def.fatigue.max);
  v.mental      = clamp01c(v.mental      + def.mental.baseTick  * frac, 0, def.mental.max);
  return v;
};

/* ============================================================
 * 一键结算：advance + grid + life + 时间（供 update 循环调用）
 * ============================================================ */
SimTick.tick = function (s, produceKWhPerTick, demandKWhPerTick, suppliers) {
  SimTick.gridStep(s, produceKWhPerTick, demandKWhPerTick);
  SimTick.lifeStep(s, suppliers);
  SimTick.advance(s);
  return s;
};

/* ============================================================
 * 自检（纯逻辑）
 * ============================================================ */
SimTick.selfTest = function () {
  const s = Sim.createState();
  // 模拟一个反对: 白天全日照, 提供充足氧水食
  for (let i = 0; i < 24; i++) {
    const solar = SimTick.solarFactor(s);
    const produce = 5 * solar;              // 发电源(太阳能板)受日照
    const demand = 3;                        // 负载(净水/氧/舱)
    SimTick.tick(s, produce, demand, { oxygen: 0.1, water: 0.1, food: 300 });
  }
  const errs = Sim.assertConsistent(s);
  if (errs.length) { console.error("[SimTick.selfTest] 回合后不一致:", errs); return false; }
  if (s.day !== 2) { console.error("[SimTick.selfTest] 天数推进错误 day=" + s.day); return false; }
  console.info("[SimTick.selfTest] 相位结算通过: day=" + s.day + " 相位=" + s.phaseIndex +
    " 电池=" + s.grid.batteryKWh.toFixed(1) + "/" + s.grid.batteryCap);
  return true;
};

function clamp01c(v, lo, hi) { v = Number(v); if (Number.isNaN(v)) v = 0; return v < lo ? lo : (v > hi ? hi : v); }