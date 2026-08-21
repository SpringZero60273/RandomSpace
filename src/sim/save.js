/* ============================================================
 * 《随机空间》Sim — M0-3：存档序列化
 * ------------------------------------------------------------
 * 依据 Design §7.3 与附录A-6：
 *   仅序列化 simulation 状态（不含 Phaser 精灵/tween）；
 *   localStorage 多槽位；按版本迁移；每颗星球分片保存其布局。
 * 依赖：Sim.core。加载顺序在 core.js 之后。
 * storage 可注入（浏览器默认 localStorage；node 测试可注入 mock）。
 * ============================================================ */
"use strict";

var Sim = (typeof globalThis !== "undefined" ? globalThis : {}).Sim || (globalThis.Sim = {});
var SimSave = (globalThis.SimSave = {});

// 存档 key 前缀
SimSave.KEY_PREFIX = "rs_save_";
SimSave.CUR_VERSION = 1;

// 解析版本号（兼容旧档）
function parseVersion(raw) {
  try { const o = JSON.parse(raw); return o && typeof o.version === "number" ? o.version : 0; }
  catch (e) { return 0; }
}

// 获取 storage（默认浏览器 localStorage；node 下为 undefined）
SimSave.getStorage = function () {
  try {
    if (globalThis.localStorage) return globalThis.localStorage;
  } catch (e) { /* 隐私模式可能抛错 */ }
  return null;
};

/* ============================================================
 * 序列化 / 反序列化
 * ============================================================ */
// 把 simulation 状态序列化为可存 JSON（剥离运行时字段，仅存数据层）
SimSave.serialize = function (s) {
  return {
    version: SimSave.CUR_VERSION,
    savedAt: Date.now(),
    // 三层
    timeSec: s.timeSec,
    day: s.day,
    phaseIndex: s.phaseIndex,
    life: s.life,
    stocks: s.stocks,
    grid: {
      batteryKWh: s.grid.batteryKWh,
      batteryCap: s.grid.batteryCap,
      originRange: s.grid.originRange,
      towers: s.grid.towers,
    },
    planet: s.planet,
    planets: s.planets,         // 各星球分片
    visited: s.visited,
    buildings: s.buildings,
    meta: s.meta,               // 宿星系难度标签等
  };
};

// 由存档数据构建可运行状态（幂等；迁移在 deserialize 里做）
SimSave.buildFromData = function (d) {
  const s = Sim.createState();
  s.version = d.version || 1;
  s.timeSec = d.timeSec || 0;
  s.day = d.day || 1;
  s.phaseIndex = d.phaseIndex || 0;
  Object.assign(s.life, d.life || {});
  Object.assign(s.stocks, d.stocks || {});
  if (d.grid) {
    s.grid.batteryKWh = d.grid.batteryKWh ?? s.grid.batteryKWh;
    s.grid.batteryCap = d.grid.batteryCap;
    s.grid.originRange = d.grid.originRange;
    s.grid.towers = d.grid.towers || [];
  }
  s.planet = d.planet ?? null;
  s.planets = d.planets || {};
  s.visited = (d.visited || []).slice();
  s.buildings = (d.buildings || []).slice();
  s.meta = d.meta || { starParams: null };
  return s;
};

/* ============================================================
 * 存档 / 读档 / 删档（多槽位 slot：0/1/2/auto）
 * ============================================================ */
SimSave.save = function (s, slot, storage) {
  const st = storage || SimSave.getStorage();
  if (!st) return false;
  const key = SimSave.KEY_PREFIX + (slot || "auto");
  try { st.setItem(key, JSON.stringify(SimSave.serialize(s))); return true; }
  catch (e) { console.warn("[SimSave] 保存失败", e); return false; }
};

SimSave.load = function (slot, storage) {
  const st = storage || SimSave.getStorage();
  if (!st) return null;
  const key = SimSave.KEY_PREFIX + (slot || "auto");
  const raw = st.getItem(key);
  if (!raw) return null;
  try { return SimSave.buildFromData(JSON.parse(raw)); }
  catch (e) { console.warn("[SimSave] 读档失败", e); return null; }
};

SimSave.remove = function (slot, storage) {
  const st = storage || SimSave.getStorage();
  if (!st) return;
  try { st.removeItem(SimSave.KEY_PREFIX + (slot || "auto")); } catch (e) { /* noop */ }
};

SimSave.exists = function (slot, storage) {
  const st = storage || SimSave.getStorage();
  if (!st) return false;
  return !!st.getItem(SimSave.KEY_PREFIX + (slot || "auto"));
};

// 列出所有普通档
SimSave.listSlots = function (storage) {
  const st = storage || SimSave.getStorage();
  if (!st) return [];
  const out = [];
  const n = st.length;
  for (let i = 0; i < n; i++) {
    const k = st.key(i);
    if (k && k.indexOf(SimSave.KEY_PREFIX) === 0) {
      const slot = k.slice(SimSave.KEY_PREFIX.length);
      try {
        const ver = parseVersion(st.getItem(k));
        out.push({ slot, version: ver, exists: ver > 0 });
      } catch (e) { out.push({ slot, version: 0, exists: false }); }
    }
  }
  return out;
};

/* ============================================================
 * 星球分片存/取
 * 每个星球独立保存其布局数据（Design §6.1：可重复登录且各自保留）。
 * 实现：存到 s.planets[key] = { buildings, seed, ... } 并随主档序列化。
 * ============================================================ */
SimSave.getPlanetData = function (s, key) {
  return s.planets[key] || null;
};
SimSave.setPlanetData = function (s, key, data) {
  s.planets[key] = data;
  return s;
};
SimSave.touchPlanet = function (s, key) {
  if (!s.planets[key]) s.planets[key] = { visitedAt: Date.now(), buildings: [], grid: simGridSnapshot(s) };
  if (s.visited.indexOf(key) < 0) s.visited.push(key);
  return s;
};

function simGridSnapshot(s) {
  return { towers: (s.grid.towers || []).map((t) => Object.assign({}, t)) };
}

/* ============================================================
 * 自检（注入 mock storage，保证 node 可跑）
 * ============================================================ */
// 简易内存 storage mock
SimSave.mockStorage = function () {
  const m = {};
  return {
    getItem: (k) => (k in m ? m[k] : null),
    setItem: (k, v) => { m[k] = String(v); },
    removeItem: (k) => { delete m[k]; },
    key: () => null,
    get length() { return Object.keys(m).length; },
  };
};

SimSave.selfTest = function () {
  const st = SimSave.mockStorage();
  const s = Sim.createState();
  SimSave.touchPlanet(s, "start");
  SimSave.setPlanetData(s, "start", { buildings: [{ id: "solar", lvl: 1 }], visitedAt: 1 });
  if (!SimSave.save(s, 0, st)) { console.error("[SimSave.selfTest] 保存失败"); return false; }
  const s2 = SimSave.load(0, st);
  if (!s2) { console.error("[SimSave.selfTest] 读档失败"); return false; }
  const errs = Sim.assertConsistent(s2);
  if (errs.length) { console.error("[SimSave.selfTest] 读档后不一致:", errs); return false; }
  if (JSON.stringify(s2.planets) !== JSON.stringify(s.planets)) { console.error("[SimSave.selfTest] 星球分片未保留"); return false; }
  if (!SimSave.exists(0, st)) { console.error("[SimSave.selfTest] exists 判断失败"); return false; }
  console.info("[SimSave.selfTest] 存档/读档/分片通过: slot=0 " + JSON.stringify(SimSave.serialize(s)).length + "B");
  return true;
};