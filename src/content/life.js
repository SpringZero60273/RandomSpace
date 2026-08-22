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
    // 单位均用 %（0–100）；水/饱食的 % 即 克容量占比（见 balance.metabolism），消耗随活动倍率×2/×0.5
    oxygen:{ init:80, max:100, label:'氧气',  unit:'%', color:'#58c4ff', mode:'min',
      // 氧气 = 蓝色瓶百分比：舱内从基地氧库呼吸恒回满；出舱用自带氧气瓶(容量 120000ml)，耗尽窒息
      capML:120000, baseMLmin:250, outConsume:12.5, inRecover:50 },
    water:{ init:75, max:100, label:'水分',  unit:'%', color:'#74c0fc', mode:'min',
      // 基础 100g/h(≈6.67%/h)；交互 ×2(200g/h)；休眠 ×0.5(50g/h)。饮水机按缺量补满并耗仓库水
      capGram:1500, consume:160, walkMult:1, workMult:2, drinkRecovery:null, drinkCost:null },
    food:{ init:75, max:100, label:'饱食度',unit:'%', color:'#ffce6b', mode:'min',
      // 基础 80g/h(≈5.33%/h)；运动/交互 ×2(160g/h)；休眠 ×0.5(40g/h)。食物合成机按缺量补满并耗仓库有机物
      capGram:1500, consume:128, walkMult:2, workMult:2, eatRecovery:null, eatCost:null },
    fatigue:{ init:0, max:100, label:'疲劳', unit:'%', color:'#9b8cff', mode:'max',
      // 恒定上升；M5-6 提升基准为 1%/游戏小时，交互(建造/采集等)期间另按 6.25%/小时加速
      rise:24, sleepHours:8 },
    hp:{ init:100, max:100, label:'生命', unit:'%', color:'#7dd3a8', mode:'min',
      // M5-10 健康值(HP)：总值 100。不满时每 5 分钟回复 1 点；
      // 饱食/水分=0、疲劳满、咽喉缺氧时每分钟 -1；仅 HP=0 才死亡（休眠时不因疲劳扣减）。
    },
    // ---------- 次级（机制保留，不占主面板）----------
    temperature:{ init:60, max:100, label:'温度', unit:'°', min:0, color:'#ff922b', mode:'min' },
    comfort:{ init:0, max:100, label:'舒适度', unit:'%', color:'#ffd43b', mode:'min' },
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