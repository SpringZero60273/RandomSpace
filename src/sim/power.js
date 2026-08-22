/* ============================================================
 * 《随机空间》Power 无线电力模拟层 —— M1-5（Design §5.2）
 * ------------------------------------------------------------
 * 参考《戴森球计划》的全局无线电网（简化）：
 *   - 电力在"覆盖范围"内全局共享，不铺管线；
 *   - 主基地为电力原点（自带初始覆盖半径）；
 *   - 无线电力传输塔作为额外覆盖源，扩大覆盖圆；
 *   - 覆盖内设施带电运行，覆盖外设施无法运行（停机/提示）。
 * 规则全部收敛在本层，Phaser 场景只负责接入判定与提示。
 * 纯状态/纯函数，不依赖 Phaser/DOM，可自检。
 * 依赖：registry.js（读取 balance.power 参数）。
 * ============================================================ */
"use strict";
var SimPower = (globalThis.SimPower = globalThis.SimPower || {});

(function () {
  // 读取数据层 balance.power，缺省回退
  function _pp(key, def) {
    const sd = typeof globalThis !== "undefined" ? globalThis.SimData : null;
    const p = sd && sd._store && sd._store.balance ? sd._store.balance.power : null;
    return p && p[key] !== undefined ? p[key] : def;
  }

  SimPower.originRadius = _pp("originRadius", 400);  // 主基地初始覆盖半径（像素）
  SimPower.towerRadius = _pp("towerRadius", 260);    // 每座塔扩展半径（像素）
  SimPower.batteryCap = _pp("batteryCap", 300);      // 蓄电池容量上限

  // 覆盖源列表：每个源 = { x, y, r }；主基地 + 每座塔
  const sources = [];
  SimPower.reset = () => { sources.length = 0; }
  SimPower.setOrigin = (x, y) => { sources.push({ x, y, r: SimPower.originRadius }); };
  // addTower(x, y, r?)：r 缺省用 towerRadius；可传实际半径（随设施等级放大）
  SimPower.addTower = (x, y, r) => { sources.push({ x, y, r: r || SimPower.towerRadius }); };

  // 电流电网集（供 HUD/统计使用）：所有覆盖圆并集，互不重复判定
  SimPower.coverage = sources;   // 引用，供外部展示

  // 某点是否任一覆盖源覆盖（即"带电"）—— M5-8 改为正方形范围（网格对齐），半边长=半径
  SimPower.isCovered = (x, y) => {
    for (let i = 0; i < sources.length; i++) {
      const s = sources[i];
      const dx = Math.abs(x - s.x), dy = Math.abs(y - s.y);
      if (dx <= s.r && dy <= s.r) return true;   // 正方形 λ 覆盖：|dx|≤r 且 |dy|≤r
    }
    return false;
  };

  // 清除所有源（重建用）
  SimPower.clear = () => { sources.length = 0; };

  // 自检：主基地在原点覆盖 true，远点 false；加塔后扩大覆盖
  SimPower.selfTest = function () {
    sources.length = 0;
    SimPower.setOrigin(0, 0);
    const c1 = SimPower.isCovered(0, 0);                       // 原点应带电
    const c2 = !SimPower.isCovered(SimPower.originRadius + 10, 0); // 超范围应不带电
    // 在原点覆盖外、但可被塔覆盖的位置建一座塔
    const tx = SimPower.originRadius + 10;
    SimPower.addTower(tx, 0);
    const c3 = SimPower.isCovered(tx, 0);                      // 塔覆盖内应带电
    sources.length = 0;
    const pass = c1 && c2 && c3;
    if (!pass) { console.error("[SimPower] 无线电力自检失败"); return false; }
    console.info("[SimPower] 无线电力模拟层校验通过: originR=" + SimPower.originRadius
      + " towerR=" + SimPower.towerRadius + " battCap=" + SimPower.batteryCap);
    return true;
  };
})();