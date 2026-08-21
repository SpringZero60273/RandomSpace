/* ============================================================
 * 《随机空间》Grid 网格模拟层 —— M1-4（Design §5.1）
 * ------------------------------------------------------------
 * 网格化落点建造：基地以 (originX, originY) 为原点铺平铺网格，
 * 设施占 w×h 格；规则（坐标→占位、越界/冲突校验、拆除）全部
 * 收敛在本层，Phaser 场景只负责把占用格渲染成"地基 + 设施精灵"。
 * 纯状态/纯函数，不依赖 Phaser/DOM，可自检。
 * 依赖：registry.js（读取网格尺寸参数）。
 * ============================================================ */
"use strict";
var SimGrid = (globalThis.SimGrid = globalThis.SimGrid || {});

(function () {
  // 网格参数（单一来源：读自数据层 balance.grid，缺省回退）
  function _gp(key, def) {
    const sd = typeof globalThis !== "undefined" ? globalThis.SimData : null;
    const g = sd && sd._store && sd._store.balance ? sd._store.balance.grid : null;
    return g && g[key] !== undefined ? g[key] : def;
  }
  const CELL = _gp("cell", 70);          // 单格边长（像素）
  const GRID_R = _gp("radius", 8);       // 以原点为中心半轴格数（±GRID_R）
  SimGrid.CELL = CELL;
  SimGrid.GRID_R = GRID_R;

  // 原点（基地主舱中心，由运行时注入）
  let _ox = 0, _oy = 0;
  SimGrid.setOrigin = (x, y) => { _ox = x; _oy = y; };
  SimGrid.origin = () => ({ x: _ox, y: _oy });

  // 世界坐标 → 格坐标（四舍五入取最近格）
  SimGrid.toCell = (wx, wy) => ({
    gx: Math.round((wx - _ox) / CELL),
    gy: Math.round((wy - _oy) / CELL),
  });
  // 格坐标 → 格中心世界坐标
  SimGrid.toWorld = (gx, gy) => ({ x: _ox + gx * CELL, y: _oy + gy * CELL });

  // 越界判定
  SimGrid.inBounds = (gx, gy) =>
    gx >= -GRID_R && gx <= GRID_R && gy >= -GRID_R && gy <= GRID_R;
  // 是否在主舱预留负格（视需要可占用），此处允许占满全部格

  // 占用表：key = "gx,gy" → 设施 key
  const occupy = new Map();
  SimGrid.isOccupied = (gx, gy) => occupy.has(gx + "," + gy);
  SimGrid.getAt = (gx, gy) => occupy.get(gx + "," + gy);
  SimGrid.clear = () => occupy.clear();

  // 给定设施左上角格(gx,gy)与其占地(w,h)，整块区域是否都空闲且在界内
  SimGrid.canPlace = (gx, gy, w, h) => {
    for (let dx = 0; dx < w; dx++)
      for (let dy = 0; dy < h; dy++) {
        const cx = gx + dx, cy = gy + dy;
        if (!SimGrid.inBounds(cx, cy)) return false;
        if (SimGrid.isOccupied(cx, cy)) return false;
      }
    return true;
  };

  // 放置：占用整块区域，返回是否成功
  SimGrid.place = (key, gx, gy, w, h) => {
    if (!SimGrid.canPlace(gx, gy, w, h)) return false;
    for (let dx = 0; dx < w; dx++)
      for (let dy = 0; dy < h; dy++) occupy.set((gx + dx) + "," + (gy + dy), key);
    return true;
  };

  // 拆除：释放整块区域，返回是否成功
  SimGrid.remove = (key, gx, gy, w, h) => {
    let found = false;
    for (let dx = 0; dx < w; dx++)
      for (let dy = 0; dy < h; dy++) {
        const kx = (gx + dx) + "," + (gy + dy);
        if (occupy.has(kx)) { occupy.delete(kx); found = true; }
      }
    return found;
  };

  // 就近找一个可放置落点（从原点向外螺旋 / 简单从原点向外扫描，供"一键落座"）
  SimGrid.findFreeSlot = (w, h) => {
    for (let r = 1; r <= GRID_R; r++) {
      for (let gx = -r; gx <= r; gx++) {
        for (let gy = -r; gy <= r; gy++) {
          if (Math.max(Math.abs(gx), Math.abs(gy)) !== r) continue; // 仅访问当前圈层
          if (SimGrid.canPlace(gx, gy, w, h)) return { gx, gy };
        }
      }
    }
    return null;
  };

  // 自检：放置→冲突→拆除 往返一致
  SimGrid.selfTest = function () {
    SimGrid.setOrigin(0, 0);
    occupy.clear();
    const ok1 = SimGrid.place("testing", 0, 0, 1, 1);
    const ok2 = !SimGrid.place("conflict", 0, 0, 1, 1);      // 冲突应失败
    const ok3 = SimGrid.getAt(0, 0) === "testing";
    const ok4 = SimGrid.remove("testing", 0, 0, 1, 1);
    const ok5 = !SimGrid.isOccupied(0, 0);
    occupy.clear();
    const pass = ok1 && ok2 && ok3 && ok4 && ok5;
    if (!pass) { console.error("[SimGrid] 网格自检失败"); return false; }
    console.info("[SimGrid] 网格模拟层校验通过: cell=" + CELL + " radius=" + GRID_R);
    return true;
  };
})();