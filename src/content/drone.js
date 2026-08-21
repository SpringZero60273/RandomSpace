/* ============================================================
 * 《随机空间》content — drone.js（探索无人机数值，M1-3）
 * ------------------------------------------------------------
 * 依据 Design §5.4-Lv.1 / §9.2：
 * 初始随舱 1 台探索无人机，不采集，而是"派出探索地图、标记
 * 资源点与矿脉"，提升资源搜索效率与发现稀有资源的概率。
 * 通过 SimData 注册；game.js 只消费。
 * 依赖：registry.js（需先加载）。
 * ============================================================ */
"use strict";

(globalThis.SimData = globalThis.SimData || {});
(function () {
  const DRONE = {
    count: 1,          // 初始随舱无人机数（逃生舱携带）
    speed: 150,        // 巡航速度（像素/秒）
    scanRadius: 255,   // 扫描半径：经过范围内即标记该资源点
    enrichMult: 2,     // 标记后该点采集量倍率（发现富矿/稀有）
    cooldownSec: 15,   // 派出一轮后的冷却时间（现实秒）
  };

  SimData.register("drone", { drone: DRONE });

  SimData.addValidator("drone", function (d) {
    const msgs = [];
    if (!d || !d.drone) return ["drone 缺失"];
    const g = d.drone;
    if (typeof g.count !== "number" || g.count < 1) msgs.push("drone.count 应>=1");
    if (typeof g.speed !== "number" || g.speed <= 0) msgs.push("drone.speed 应>0");
    if (typeof g.scanRadius !== "number" || g.scanRadius <= 0) msgs.push("drone.scanRadius 应>0");
    if (g.enrichMult < 1) msgs.push("drone.enrichMult 应>=1");
    if (typeof g.cooldownSec !== "number" || g.cooldownSec < 0) msgs.push("drone.cooldownSec 应>=0");
    return msgs;
  });

  // 独立自检：输出探索无人机配置，供启动验证
  SimData.selfTestDrone = function () {
    const d = SimData.get("drone");
    if (!d || !d.drone) { console.error("[SimData/drone] 探索无人机配置未注册"); return false; }
    const g = d.drone;
    console.info("[SimData/drone] 探索无人机配置通过: 数量=" + g.count + " 速度=" + g.speed
      + " 扫描=" + g.scanRadius + " 富集x" + g.enrichMult + " 冷却=" + g.cooldownSec + "s");
    return true;
  };
})();