/* ============================================================
 * 《随机空间》content — 随机事件池（Design §6.2 / M3-2）
 * ------------------------------------------------------------
 * 纯数据。每个事件：
 *   - id / emoji / title / desc：玩家可见叙事
 *   - weights：抽取权重（base × 星球标签匹配项乘积）
 *   - cooldown：最短重复间隔（天）；0 无限制
 *   - tags："positive" | "negative" | "neutral" | "high"
 *   - unlock：解锁条件 {minRobots, minDay, needSignal}
 *   - mandatory：所有玩家必扣/必加的层叠改（可选）
 *   - choices：2-3 个选项
 *       label/hint 玩家可见；effect 层叠改（不展示具体数值）
 * ============================================================ */
"use strict";

(function () {
  const POOL = [
    /* ================= 正面资源类 ================= */
    {
      id: "E01", emoji: "💎", title: "稀有矿脉", tags: ["positive"], cooldown: 3,
      desc: "无人机在岩壁上扫描到一条从未见过的紫色晶脉，密度异常高，看起来能产出不少金属。",
      weights: { base: 1.0, byPlanetTag: { dust: 1.4, rock: 1.3, water: 0.8, eden: 0.6 } },
      unlock: {},
      mandatory: null,
      choices: [
        { label: "立刻手采", hint: "亲自下去挖，体力会有点吃不消",
          effect: { life:{ fatigue: 15 }, stock:{ metal: 350 } } },
        { label: "派无人机去挖", hint: "无人机顺便沿路多找些有机物",
          effect: { drone:{ cdReduce: 30 }, stock:{ metal: 180, organics: 40 } } },
        { label: "存档为科研样本", hint: "对信号塔进度有帮助",
          effect: { signal:{ progress: 10 } } },
      ],
    },
    {
      id: "E02", emoji: "☄️", title: "流星坠落", tags: ["positive"], cooldown: 3,
      desc: "一颗小型流星划破大气，落在不远的地方。金属碎片应该还能用。",
      weights: { base: 0.8, byPlanetTag: { thin: 1.8, eden: 0.5 } },
      unlock: {},
      mandatory: null,
      choices: [
        { label: "不要冒险", hint: "躲回舱里，别被砸到",
          effect: {} },
        { label: "冲过去捡拾", hint: "运气好能装一车，但也可能被碎皮擦伤",
          effect: { life:{ hp: -3 }, stock:{ metal: 260, organics: 80 } } },
      ],
    },
    {
      id: "E03", emoji: "🌿", title: "绿植丛大爆发", tags: ["positive"], cooldown: 4,
      desc: "一场短暂的晨雨过后，地表绿植突然像疯了一样往外冒，叶片绿得发亮。",
      weights: { base: 0.8, byPlanetTag: { water: 1.9, cold: 0.4, dust: 0.5 } },
      unlock: {},
      mandatory: null,
      choices: [
        { label: "全部采收", hint: "一次性装满仓库",
          effect: { stock:{ organics: 420, water: 60 } } },
        { label: "部分留种", hint: "近期这个星球会更富饶",
          effect: { stock:{ organics: 120 }, planet:{ richnessBuff: 1.2, days: 7 } } },
      ],
    },
    {
      id: "E04", emoji: "🚐", title: "路过商队", tags: ["positive"], cooldown: 6,
      desc: "一支小型商队的悬浮车停在基地不远处，他们愿意做一两笔小生意再走。",
      weights: { base: 0.5, byPlanetTag: { cold: 1.5, eden: 0.8 } },
      unlock: { minDay: 2 },
      mandatory: null,
      choices: [
        { label: "燃料换食物", hint: "他们的口粮压缩比真高",
          effect: { stock:{ fuel: -120, food: 200 } } },
        { label: "金属换净水", hint: "干净的饮用水，比金子还贵",
          effect: { stock:{ metal: -260, water: 200 } } },
        { label: "礼貌告别", hint: "下次再说",
          effect: {} },
      ],
    },

    /* ================= 负面生存类 ================= */
    {
      id: "E05", emoji: "🌠", title: "陨石雨", tags: ["negative"], cooldown: 5,
      desc: "雷达突然告警：数十枚小陨石正砸向基地半径，来不及全逃了！",
      weights: { base: 0.7, byPlanetTag: { dust: 1.8, thin: 1.5, eden: 0.3 } },
      unlock: { minDay: 3 },
      mandatory: { life:{ hp: -4 }, facilities:{ randomDowngrade: 1 } },
      choices: [
        { label: "紧急避难", hint: "就让设施坏吧",
          effect: {} },
        { label: "派人抢修", hint: "体力和耗材换设施不降级",
          effect: { life:{ fatigue: 20 }, stock:{ metal: -80 }, facilities:{ cancelDowngrade: 1 } } },
      ],
    },
    {
      id: "E06", emoji: "☢️", title: "辐射尘暴", tags: ["negative"], cooldown: 5,
      desc: "空气中开始扬起带电离的细尘，仪表滴滴作响，氧气循环系统已经报警。",
      weights: { base: 0.7, byPlanetTag: { thin: 1.6, bigStar: 1.6, eden: 0.2 } },
      unlock: { minDay: 3 },
      mandatory: { life:{ oxygen: -20, temperature: -10 } },
      choices: [
        { label: "关舱避险", hint: "耗能加压维持生命",
          effect: { life:{ comfort: -15 }, stock:{ energy: -40 } } },
        { label: "通风冲水除尘", hint: "舒适还好，但耗水量大",
          effect: { stock:{ water: -50 } } },
      ],
    },
    {
      id: "E07", emoji: "🌪", title: "沙尘封盖", tags: ["negative"], cooldown: 4,
      desc: "一阵风过，太阳能板被细细的沙尘盖了一层，效率明显下降。",
      weights: { base: 0.9, byPlanetTag: { dust: 1.8, smallStar: 1.6, eden: 0.1 } },
      unlock: {},
      mandatory: { planet:{ solarDebuff: 0.3, hours: 24 } },
      choices: [
        { label: "忍一忍", hint: "让风自己慢慢吹掉",
          effect: {} },
        { label: "人工清理", hint: "花点金属和体力，封盖时间缩短",
          effect: { stock:{ metal: -40 }, life:{ fatigue: 12 }, planet:{ solarDebuffHoursReduce: 16 } } },
      ],
    },
    {
      id: "E08", emoji: "⚙️", title: "系统故障", tags: ["negative"], cooldown: 6,
      desc: "无线电力塔主控板报出一堆红色错误，覆盖范围腰斩了。",
      weights: { base: 0.6, byPlanetTag: { eden: 0.5 } },
      unlock: { minDay: 3 },
      mandatory: { planet:{ gridHalfHours: 36 } },
      choices: [
        { label: "硬扛到恢复", hint: "什么都不做",
          effect: {} },
        { label: "换主控板零件", hint: "花金属，故障时间大减",
          effect: { stock:{ metal: -150 }, planet:{ gridHalfHoursReduce: 30 } } },
      ],
    },

    /* ================= 中性 / 抉择类 ================= */
    {
      id: "E09", emoji: "📡", title: "异常信号", tags: ["neutral"], cooldown: 4,
      desc: "通讯阵列突然捕捉到一串陌生的编码信号，方向在几十公里之外，来源未知。",
      weights: { base: 0.7, byPlanetTag: { habitable: 1.4, eden: 1.6 } },
      unlock: {},
      mandatory: null,
      choices: [
        { label: "派无人机调查", hint: "无人机顺路跑一趟",
          effect: { drone:{ cdAdd: 45 }, signal:{ progress: 15 } } },
        { label: "别管了", hint: "多一事不如少一事",
          effect: {} },
        { label: "直接功率响应", hint: "耗电大，但有额外回报，也可能捅娄子",
          effect: { stock:{ energy: -120 }, signal:{ progress: 30 }, roll:[{p:0.7,effect:{}},{p:0.3,effect:{_triggerNegative:true}}] } },
      ],
    },
    {
      id: "E10", emoji: "🌱", title: "异星种子", tags: ["neutral"], cooldown: 5,
      desc: "在采集点边上找到几颗形状怪异的种子，外壳像宝石一样。吃？种？还是留着？",
      weights: { base: 0.6, byPlanetTag: { eden: 1.7, water: 1.4, cold: 0.5 } },
      unlock: {},
      mandatory: null,
      choices: [
        { label: "拿去种", hint: "说不定会让作物长得更好",
          effect: { stock:{ organics: 80 }, roll:[{p:0.4,effect:{facilities:{cropPermanentBuff:0.15}}},{p:0.6,effect:{}}] } },
        { label: "咬一口尝尝", hint: "有人说这能当饭吃，也有人……",
          effect: { stock:{ food: 40 }, roll:[{p:0.8,effect:{}},{p:0.2,effect:{life:{hp:-15}}}] } },
        { label: "存档归档", hint: "给信号塔贡献一点进度",
          effect: { signal:{ progress: 5 } } },
      ],
    },
    {
      id: "E11", emoji: "❄️", title: "碎冰彗星", tags: ["neutral"], cooldown: 8,
      desc: "一块半米大的彗星冰块砸在基地边，冒着白气——里面是实打实的冰水。",
      weights: { base: 0.3 },
      unlock: { minDay: 2 },
      mandatory: { life:{ hp: -2 }, stock:{ water: 280 } },
      choices: [
        { label: "收入集水罐", hint: "扛着冷气把冰抬进净水器，稳稳入仓",
          effect: {} },
        { label: "连冰慢融", hint: "冰块放墙角吸热防燥，但要多耗点电",
          effect: { stock:{ energy: -35 }, life:{ comfort: 20 } } },
        { label: "凿开就地蒸化", hint: "直接架锅化水，费点体力但水收得最满",
          effect: { life:{ fatigue: 18 }, stock:{ water: 60 } } },
      ],
    },

    /* ================= 高阶（≥2 采集机） ================= */
    {
      id: "E12", emoji: "🤖", title: "矿工暴乱", tags: ["high","negative"], cooldown: 10,
      desc: "几台无人采集机的行为模型忽然跑偏，扎堆抢矿不干活。再不处理，生产线就瘫痪了。",
      weights: { base: 0.7 },
      unlock: { minRobots: 2, minDay: 5 },
      mandatory: null,
      choices: [
        { label: "加补给/保养", hint: "喂饱他们，接下来一周效率还会暴涨",
          effect: { stock:{ organics: -120, food: -40 }, facilities:{ robotBuff: 1.2, days: 7 } } },
        { label: "热更新程序", hint: "两台临时停机 48 小时重装",
          effect: { stock:{ metal: -60 }, facilities:{ robotDowntime: 2, hours: 48 } } },
        { label: "干脆不管", hint: "最省事，但永久损失一台",
          effect: { facilities:{ robotPermaBreak: 1, robotGlobalDebuff: 0.1 } } },
      ],
    },
  ];

  const RULE = {
    baseChance: 0.18,      // 每日结算触发概率（基础）
    dangerBoost: 0.08,     // dust/radiation 星再 +8%
    logCap: 20,            // 日志环形容量
    pickCooldownMin: 1,    // 任何事件触发后 1 天内不再触发
  };

  SimData.register("events", { pool: POOL, rule: RULE });

  // 结构校验
  SimData.addValidator("events", function (d) {
    const msgs = [];
    if (!d || !Array.isArray(d.pool) || d.pool.length === 0) msgs.push("pool 应为非空数组");
    if (!d.rule) msgs.push("rule 缺失");
    const ids = new Set();
    d.pool.forEach(function (e, i) {
      if (!e.id || !e.title) { msgs.push("events["+i+"] 缺 id/title"); return; }
      if (ids.has(e.id)) msgs.push("事件 id 重复: "+e.id);
      ids.add(e.id);
      if (!Array.isArray(e.choices) || e.choices.length < 2 || e.choices.length > 3)
        msgs.push(e.id + " choices 应为 2-3 个");
      e.choices.forEach(function (c, j) {
        if (!c.label) msgs.push(e.id + " 选项 "+j+" 缺 label");
      });
    });
    return msgs;
  });
})();
