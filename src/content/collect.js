/* ============================================================
 * 《随机空间》content — collect.js（手动采集数值，M1-2）
 * ------------------------------------------------------------
 * 依据 Design §5.4-Lv.0（手动采集）：
 * 宇航员"走近资源点"才能采收，效率低、耗体能，体现前期求生之难。
 * 通过 SimData 注册；game.js 只消费。
 * 依赖：registry.js（需先加载）。
 * ============================================================ */
"use strict";

(globalThis.SimData = globalThis.SimData || {});
(function () {
  const MANUAL = {
    range: 90,       // 宇航员需靠近资源点的距离（像素），范围内才可采集
    fatigueCost: 3,  // 每次采集消耗体能（疲劳值上升，回基地主舱可恢复）
    amountMin: 20,   // 单次采集量下限（前期手动效率低）
    amountMax: 45,   // 单次采集量上限
  };

  SimData.register("collect", { manual: MANUAL });

  SimData.addValidator("collect", function (d) {
    const msgs = [];
    if (!d || !d.manual) return ["manual 缺失"];
    const m = d.manual;
    if (typeof m.range !== "number" || m.range <= 0) msgs.push("manual.range 应>0");
    if (typeof m.fatigueCost !== "number" || m.fatigueCost < 0) msgs.push("manual.fatigueCost 应>=0");
    if (typeof m.amountMin !== "number" || m.amountMin < 0) msgs.push("manual.amountMin 应>=0");
    if (m.amountMax < m.amountMin) msgs.push("manual.amountMax 应>=amountMin");
    return msgs;
  });

  // 独立自检：输出手动采集配置，供启动验证
  SimData.selfTestCollect = function () {
    const d = SimData.get("collect");
    if (!d || !d.manual) { console.error("[SimData/collect] 手动采集配置未注册"); return false; }
    const m = d.manual;
    console.info("[SimData/collect] 手动采集配置通过: 范围=" + m.range + " 疲劳耗=" + m.fatigueCost
      + " 单次=" + m.amountMin + "~" + m.amountMax);
    return true;
  };
})();