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
    // ---------- 宇航员属性面板（主四项）----------
    // 单位均用 %（0–100）；消耗量记作「/游戏天」，随活动倍率放大
    oxygen:{ init:80, max:100, label:'氧气',  unit:'%', color:'#58c4ff', mode:'min',
      // 舱室内不消耗并缓慢回升；出舱后以其速率消耗
      outConsume:22, inRecover:50 },
    water:{ init:75, max:100, label:'水分',  unit:'%', color:'#74c0fc', mode:'min',
      // 一直消耗（停止为基准），行走×1.5，采集×2；饮水机回补并消耗仓库水
      consume:10, walkMult:1.5, workMult:2.0, drinkRecovery:40, drinkCost:3 },
    food:{ init:75, max:100, label:'饱食度',unit:'%', color:'#ffce6b', mode:'min',
      // 消耗机制同水分；舱内食物合成机回补并消耗有机物
      consume:9, walkMult:1.5, workMult:2.0, eatRecovery:45, eatCost:4 },
    fatigue:{ init:0, max:100, label:'疲劳', unit:'%', color:'#9b8cff', mode:'max',
      // 恒定上升；M5-6 提升基准为 1%/游戏小时，交互(建造/采集等)期间另按 6.25%/小时加速
      rise:24, sleepHours:8 },
    // ---------- 次级（机制保留，不占主面板）----------
    mental:{ init:0, max:100, label:'精神', unit:'%', color:'#ff8fd0', tick:0.18, mode:'max' },
    temperature:{ init:60, max:100, label:'温度', unit:'°', min:0, color:'#ff922b', mode:'min' },
    comfort:{ init:50, max:100, label:'舒适度', unit:'%', color:'#ffd43b', mode:'min' },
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