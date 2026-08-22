/* ============================================================
 * 《随机空间》content — facilities.js（设施表 + 等级/采收数值，Design §14.2）
 * ------------------------------------------------------------
 * 设施定义 + 每级放大系数 + 机器人采收速率。通过 SimData 注册；game.js 只消费。
 * 依赖：registry.js（需先加载）。
 * ============================================================ */
"use strict";

(globalThis.SimData = globalThis.SimData || {});
(function () {
  const FACILITIES = {
    solar:  { key:'solar',  name:'太阳能板', emoji:'☀️', icon:'☀️', desc:'将恒星光照转化为电能。',
      base: { cost:{ metal:180, organics:0 }, energy:4 }, rateLabel:'发电', rateUnit:'kWh/天',
      grid:{ w:1, h:1 } },
    water:  { key:'water',  name:'净水器', emoji:'💧', icon:'💧', desc:'将原水净化，产出可饮用水分。',
      base: { cost:{ metal:220, organics:30 }, water:1.2 }, rateLabel:'产水', rateUnit:'kg/天',
      needEnergy:3.5, grid:{ w:1, h:1 } },
    oxygen: { key:'oxygen', name:'氧气合成站', emoji:'🫁', icon:'⭕', desc:'电解水分离氧气，维持生命。',
      base: { cost:{ metal:280, organics:50 }, oxygen:1.0 }, rateLabel:'产氧', rateUnit:'ml/天',
      needEnergy:5, needWater:0.9, grid:{ w:1, h:1 } },
    farm:   { key:'farm',   name:'作物舱', emoji:'🌱', icon:'🌾', desc:'水培种植作物，产出有机物，供宇航员进食。',
      base: { cost:{ metal:240, organics:160 }, organics:3 }, rateLabel:'产有机', rateUnit:'kg/天',
      needEnergy:2.5, needWater:0.8, grid:{ w:2, h:1 } },
    robot:  { key:'robot',  name:'无人机站', emoji:'🚁', icon:'🛸', desc:'部署无人机的母港：每座无人机站含 1 台采集无人机（飞行器，外出收集金属/有机物）与 1 台探索无人机（履带车，提高星球探索度）。电量每小时充 10%，外出 10 小时。需接电网。',
      base: { cost:{ metal:300, organics:40 }, robots:1 }, rateLabel:'增加', rateUnit:'采集机',
      needEnergy:1.5, grid:{ w:1, h:1 } },
    tower:  { key:'tower',  name:'无线电力塔', emoji:'📡', icon:'📡', desc:'扩大无线电力覆盖范围，向更远的设施输电。',
      base: { cost:{ metal:160, organics:0 }, power:{ radius:210 } }, rateLabel:'扩覆盖', rateUnit:'半径+',   // M5-8 塔方形半径3格=210px
      powerTower: true, grid:{ w:1, h:1 } },
    heater: { key:'heater', name:'供暖器', emoji:'🔥', icon:'🔥', desc:'维持舱内适宜温度，防止失温。',
      base: { cost:{ metal:180, organics:60 }, heat:2.4 }, rateLabel:'供暖', rateUnit:'° 温差/天',
      needEnergy:3, grid:{ w:1, h:1 } },
    living: { key:'living', name:'起居舱', emoji:'🛋️', icon:'🛋️', desc:'提供起居休整空间，提升舒适度。',
      base: { cost:{ metal:260, organics:120 }, comfort:1.8 }, rateLabel:'舒适', rateUnit:'% /天',
      needEnergy:1.5, grid:{ w:2, h:1 } },
    // M3-5 信号塔：向遥远星球发送星际信标，解锁具有「宜居/科技」门槛的高价值星球
    signal: { key:'signal', name:'信号塔', emoji:'📶', icon:'📶', desc:'向深空发射星际信标，解锁被宜居/科技门槛锁定的高价值星球。每级信号强度 +1，最多覆盖 5 级。',
      base: { cost:{ metal:360, organics:80 }, signal:1 }, rateLabel:'信号', rateUnit:'强度+',
      needEnergy:2, grid:{ w:1, h:1 } },
    // M4-2 硅岩精炼器：开采硅岩矿，产出星门点火所需的特殊燃料「硅岩」
    silicon: { key:'silicon', name:'硅岩精炼机', emoji:'🥽', icon:'🔧', desc:'将硅岩提纯为硅岩燃料的装置（硅岩燃料进入合成面板需先建造它）。待机不消耗电量，仅在合成硅岩燃料时一次性消耗。',
      base: { cost:{ metal:520, organics:160 }, silicon:1.2 }, rateLabel:'前置装置', rateUnit:'—',
      grid:{ w:1, h:1 } },
    // M5-17 风力发电机：产能随风速变化，基准 5m/s
    wind:   { key:'wind',   name:'风力发电机', emoji:'🌬️', icon:'🌬️', desc:'利用风速发电。基准风速 5m/s，每升高 1m/s 产能 +5%，每降低 1m/s 产能 -20%；风速为 0 时不发电。',
      base: { cost:{ metal:200, organics:0 }, energy:4 }, rateLabel:'发电', rateUnit:'kWh/天',
      grid:{ w:1, h:1 } },
    // M5-17 硅岩合成器：消耗金属/水/有机物/氧气合成硅岩，可手动开关
    siliconSynth: { key:'siliconSynth', name:'硅岩合成器', emoji:'⚗️', icon:'⚗️', desc:'消耗金属/水/有机物与氧气合成硅岩，可手动开关。每小时耗 1kg金属 + 10kg水 + 10kg有机物 + 100000ml氧气，产出 1kg 硅岩。',
      base: { cost:{ metal:300, organics:80 }, silicon:24 }, rateLabel:'产硅岩', rateUnit:'kg/天',
      grid:{ w:1, h:1 } },
  };

  // 每级放大系数
  const GRADE = {
    effMult: 1.5,      // 产出/负载随等级增长（原 LV_MULT_EFF）
    costMult: 1.8,     // 建造资源随等级指数增长（原 LV_MULT_COST）
    maxLevel: 5,       // 最高等级
    robotMax: 20,      // 机器人数量上限
  };

  // 机器人单位采收速率（kg/天/台）
  const ROBOT_GATHER = { metal:9, organics:6 };
  // M3-1 无人采集机额外加成：每访问/发现过的富集资源点给予 +15% 全局采收加成（上限）
  const ROBOT_BONUS = { perEnriched: 0.15, maxMult: 3.0 };

  SimData.register("facilities", { list: FACILITIES, grade: GRADE, robotGather: ROBOT_GATHER, robotBonus: ROBOT_BONUS });

  // 校验
  SimData.addValidator("facilities", function (d) {
    const msgs = [];
    if (!d || !d.list) return ["list 缺失"];
    Object.keys(d.list).forEach((k) => {
      const f = d.list[k];
      if (!f || !f.base || !f.base.cost) msgs.push("facility " + k + " 缺少 base.cost");
      if (f.key !== k) msgs.push("facility " + k + " 内部 key 不一致");
    });
    if (!d.grade || d.grade.effMult < 1) msgs.push("grade.effMult 应>=1");
    if (!d.grade || d.grade.costMult < 1) msgs.push("grade.costMult 应>=1");
    return msgs;
  });
})();