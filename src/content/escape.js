/* ============================================================
 * 《随机空间》content — 逃生舱起点配置（M1-1）
 * ------------------------------------------------------------
 * 依据 Design §9.2 与 §1.3：
 * 主角是遇难开拓船队的幸存者，逃生舱自带"外星生存标准组件"、
 * 一台随舱探索无人机、以及工程资料库。
 * 本模块定义逃生舱带来的"初始设施/组件"清单，供 M1-1 起手接入。
 * 纯数据，不依赖 Phaser/DOM。
 * ============================================================ */
"use strict";

var Sim = (typeof globalThis !== "undefined" ? globalThis : {}).Sim || (globalThis.Sim = {});
var SimContent = (globalThis.SimContent = {});

// 逃生舱自带的外星生存标准组件（单个最小组合单元）
// 覆盖：供电(小)、净水、制氧、控温 —— 一个"能苟活的起点"
SimContent.ESCAPE_MODULES = [
  { id: "e_power",   name: "小型聚变电池组",   desc: "逃生舱自带能源，维持基础照明与生命设备。",  provides: { power: true } },
  { id: "e_water",   name: "内置净水器",        desc: "净化原水为可饮用水。",                    provides: { water:  true } },
  { id: "e_oxygen",  name: "制氧单元",           desc: "电解水产出氧气，维持呼吸。",              provides: { oxygen: true } },
  { id: "e_thermal", name: "温控护罩",           desc: "维持舱内温度在宜居区间。",                provides: { heat:   true } },
];

// 逃生舱组件在起手时的生效档位（克制，避免前期过松——Design §9.2 偏紧）
SimContent.ESCAPE_START = {
  modulesBuilt: 4,          // 起手即拥有这 4 个组件
  powerDelta:   { kwhPerDay: 4 },     // 小能源，勉强够支撑生命设备
  waterRate:    { kgPerDay: 2 },
  oxygenRate:   { kgPerDay: 1.2 },
  heatRate:     { perDay: 30 },       // 起手把温度拉到宜居
};

// 随舱探索无人机（初始 1 台，M1-3 使用）
SimContent.INIT_DRONE = { count: 1, name: "探索无人机", task: "探索地图/标注资源点" };

// 工程资料库（= 设施/配方图鉴依据）
SimContent.ENGINEERING_LIBRARY = { name: "工程资料库", note: "含全部设施与配方蓝图" };

// 把逃生舱起手效果应用到初始状态（s 为 Sim.createState() 结果）
SimContent.applyEscapeStart = function (s) {
  // 逃生舱自带组件标记：建筑里进一个"逃生舱"记录，设施列表后续据此接入
  if (!s.buildings.some((b) => b.id === "escape_pod")) {
    s.buildings.push({
      id: "escape_pod",
      name: "逃生舱",
      modules: SimContent.ESCAPE_START.modulesBuilt,
      escStart: true,
    });
  }
  // 初始生米煮成熟饭：仓库存入逃生舱携带的基础物资（数值来自数据层 balance.escape，Design §14）
  const esc = SimData.getKey("balance", "escape", {});
  s.stocks.metal    = Math.max(s.stocks.metal,    esc.salvageMetal    ?? 300);
  s.stocks.organics = Math.max(s.stocks.organics, esc.salvageOrganics ?? 200);
  s.stocks.rawWater = Math.max(s.stocks.rawWater, esc.rawWaterBoost   ?? 18);
  // 起点记录无人机
  if (!s.meta.drone) s.meta.drone = Object.assign({}, SimContent.INIT_DRONE);
  if (!s.meta.library) s.meta.library = Object.assign({}, SimContent.ENGINEERING_LIBRARY);
  return s;
};

SimContent.selfTest = function () {
  const s = Sim.createState();
  SimContent.applyEscapeStart(s);
  if (!s.buildings.some((b) => b.id === "escape_pod")) { console.error("[escape] 逃生舱未创建"); return false; }
  const errs = Sim.assertConsistent(s);
  if (errs.length) { console.error("[escape] 状态不一致:", errs); return false; }
  console.info("[SimContent/escape] 逃生舱起点配置加载通过: 组件=" + SimContent.ESCAPE_START.modulesBuilt
    + " 无人机=" + (s.meta.drone && s.meta.drone.count)
    + " 金属=" + s.stocks.metal + "/有机物=" + s.stocks.organics);
  return true;
};