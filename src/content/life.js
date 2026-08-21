/* ============================================================
 * 《随机空间》content — life.js（生命体征展示定义，Design §14.2）
 * ------------------------------------------------------------
 * HUD/玩法对生命体征的展示与推进基调（mode/tick/color/unit）。
 * 通过 SimData 注册；game.js 只消费。
 * 依赖：registry.js（需先加载）。
 * 注：temperature 尚未在旧玩法启用，保留在定义中供后续接入。
 * ============================================================ */
"use strict";

(globalThis.SimData = globalThis.SimData || {});
(function () {
  const VITALS = {
    oxygen:  { init:18,  max:40,  label:'氧气',   unit:'kg',  color:'#58c4ff', tick:-0.16, mode:'min' },
    water:   { init:12,  max:30,  label:'水分',   unit:'kg',  color:'#74c0fc', tick:-0.14, mode:'min' },
    food:    { init:9000,max:22000,label:'食物能量',unit:'kJ', color:'#ffce6b', tick:-260,  mode:'min' },
    fatigue: { init:0,   max:100, label:'疲劳',   unit:'%',   color:'#9b8cff', tick:0.45,  mode:'max' },
    mental:  { init:0,   max:100, label:'精神',   unit:'%',   color:'#ff8fd0', tick:0.18,  mode:'max' },
    // M2-2：温度(舒适带中心~60，无供暖向环境低温漂移)、舒适度(起居舱提升，反哺疲劳/精神)
    temperature:{ init:60, max:100, label:'温度', unit:'°', min:0, color:'#ff922b', mode:'min' },
    comfort:    { init:50, max:100, label:'舒适度',unit:'%', color:'#ffd43b', mode:'min' },
  };

  SimData.register("life", { vitals: VITALS });

  SimData.addValidator("life", function (d) {
    const msgs = [];
    if (!d || !d.vitals) return ["vitals 缺失"];
    Object.keys(d.vitals).forEach((k) => {
      const v = d.vitals[k];
      if (typeof v.max !== "number" || v.max <= 0) msgs.push("vital " + k + " max 非法");
      if (!["min", "max"].includes(v.mode)) msgs.push("vital " + k + " mode 非法");
    });
    return msgs;
  });
})();