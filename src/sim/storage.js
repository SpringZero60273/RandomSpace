/* ============================================================
 * 《随机空间》Storage 无限仓库模拟层 —— M1-6（Design §5.3）
 * ------------------------------------------------------------
 * 设施产物直接写入无限仓库，不做物流/输送带：
 *   - 仓库容量无限（add 不设上限，永不阻塞/排队）；
 *   - 产物只由"设施出入＝产线＋消耗"决定；
 *   - add/take 是唯一入口，禁止在逻辑层散落直接改库。
 * 本层不持有状态，操作调用方传入的仓库对象（如 game.js 的
 * Core.resources 或 sim 层的 stocks），保持与现状兼容。
 * 纯函数，不依赖 Phaser/DOM，可自检。
 * ============================================================ */
"use strict";
var SimStorage = (globalThis.SimStorage = {});

SimStorage.add = function (wh, key, amt) {
  // 无限仓库：直接累加，无容量上限
  if (amt === 0 || amt === undefined) return;
  if (wh[key] === undefined) wh[key] = 0;
  wh[key] += amt;
};

// 取出（带可用量校验）：不足时返回 false 且不透支；够则扣除返回 true
SimStorage.take = function (wh, key, amt) {
  const have = wh[key] || 0;
  if (have < amt) return false;
  wh[key] = have - amt;
  return true;
};

SimStorage.get = function (wh, key) {
  return wh[key] || 0;
};

SimStorage.snapshot = function (wh) {
  return Object.assign({}, wh);
};

// 自检：无限累加、取用校验、不透支
SimStorage.selfTest = function () {
  const wh = {};
  SimStorage.add(wh, "metal", 100);
  SimStorage.add(wh, "metal", 1e9);       // 无限仓库：超大入仓也不该溢出/报错
  const okAdd = wh.metal - 100 === 1e9;   // 累加正确
  const okTakeOk = SimStorage.take(wh, "metal", 50) === true && wh.metal - (100 + 1e9) === -50;
  const okTakeNo = SimStorage.take(wh, "organics", 10) === false;  // 不足不透支
  const okEmpty = SimStorage.take(wh, "metal", 1e12) === false;    // 超出存量也拒绝
  const pass = okAdd && okTakeOk && okTakeNo && okEmpty;
  if (!pass) { console.error("[SimStorage] 无限仓库自检失败"); return false; }
  console.info("[SimStorage] 无限仓库模拟层校验通过: 入仓/取用/不透支 符合契约");
  return true;
};