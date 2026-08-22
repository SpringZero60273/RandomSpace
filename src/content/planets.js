/* ============================================================
 * 《随机空间》content — planets.js（星球表，Design §14.2 / §10 / §10.2）
 * ------------------------------------------------------------
 * 星球池 + 起始星球 + 世界尺寸 + 特色资源系数。通过 SimData 注册；game.js 只消费。
 * 依赖：registry.js（需先加载）。
 * 特色资源说明（M3-3）：
 *   tags: 星球环境标签，用于事件权重、特色识别
 *   spec: 特色资源产出系数 { metal, organics, waterFuel, rare, wind }，>1 为加成，<1 为折减
 *   desc 中会体现特色资源的文字描述，HUD 和星系图会显示特色 emoji 标签。
 * ============================================================ */
"use strict";

(globalThis.SimData = globalThis.SimData || {});
(function () {
  // 星球池（原 game.js PLANET_POOL，M3-3 新增 tags/spec 特色资源，M3-5 新增 unlock 门槛）
  const POOL = [
    { name:'焦土之星', emoji:'🔴', color:0xff6b6b, surface:0xd94f4f, soil:0xffcece,
      solar:1.05, gravity:1.15, richness:1.0, atmosphere:0.6,
      tags:['dust','hot','solarRich'],
      spec:{ metal:1.2, organics:0.7, waterFuel:0.5, rare:0.9, wind:0.6 },
      unlock:{ type:'none', level:0 },  // 无门槛，开局可去
      desc:'炎热荒芜，日照充足但物资贫瘠。【特色】光照强、金属多，适合太阳能布局。' },
    { name:'冰川之域', emoji:'💧', color:0x74c0fc, surface:0x4dabf7, soil:0xd0ebff,
      solar:0.65, gravity:0.9, richness:1.15, atmosphere:0.4,
      tags:['water','cold','windRich'],
      spec:{ metal:0.9, organics:0.85, waterFuel:1.8, rare:1.1, wind:1.5 },
      unlock:{ type:'habitable', level:1 },  // 宜居门槛 1 级（生命体征稳定可过）
      desc:'寒冷冰封，光照弱但水资源丰饶。【特色】水冰/风力富余，燃料合成成本低。' },
    { name:'翠野之星', emoji:'🌿', color:0x6fe0a8, surface:0x51cf66, soil:0xd3f9d8,
      solar:0.9, gravity:1.0, richness:1.3, atmosphere:0.75,
      tags:['eden','habitable','organicRich'],
      spec:{ metal:0.9, organics:1.7, waterFuel:1.2, rare:0.8, wind:1.0 },
      unlock:{ type:'habitable', level:2 },  // 宜居门槛 2
      desc:'生机盎然，有机物产出极高。【特色】植物繁茂，作物与有机物采集事半功倍。' },
    { name:'曜金尘区', emoji:'🟡', color:0xffd43b, surface:0xfab005, soil:0xfff3bf,
      solar:1.3, gravity:1.3, richness:1.45, atmosphere:0.25,
      tags:['dust','metalRich','thin'],
      spec:{ metal:1.9, organics:0.5, waterFuel:0.4, rare:1.4, wind:0.7 },
      unlock:{ type:'tech', level:1 },  // 科技门槛 1：信号塔强度 ≥1
      desc:'金属富集，光照强烈但空气稀薄。【特色】矿脉遍地，金属与稀有矿产出极高。' },
    { name:'幽暗深渊', emoji:'🟣', color:0xb197fc, surface:0x9775fa, soil:0xe5dbff,
      solar:0.3, gravity:1.6, richness:1.7, atmosphere:0.15,
      tags:['rareRich','dark','thin'],
      spec:{ metal:1.1, organics:0.6, waterFuel:0.7, rare:2.3, wind:1.2 },
      unlock:{ type:'tech', level:2 },  // 科技门槛 2：信号塔强度 ≥2
      desc:'重力庞大，光照微弱，却蕴藏罕见资源。【特色】稀有矿富集度为全星系之最。' },
    { name:'伊甸绿洲', emoji:'🌟', color:0xffa8a8, surface:0xff8787, soil:0xffe3e3, biome:'grass',
      solar:1.2, gravity:0.8, richness:1.6, atmosphere:1.0,
      tags:['eden','habitable','balanced'],
      spec:{ metal:1.2, organics:1.4, waterFuel:1.3, rare:1.2, wind:1.1 },
      unlock:{ type:'tech', level:3 },  // 科技门槛 3：终极目标星，信号塔强度 ≥3
      desc:'宜居传说之地，光照、水、大气俱佳。【特色】各项资源均衡，适合建造核心基地。' },
    // M5-3 新行星：海洋（大量取水） / 气态巨行星（只能环绕采集氢气燃料）
    { name:'潮汐海洋', emoji:'🌊', color:0x4dabf7, surface:0x339af0, soil:0xa5d8ff, biome:'ocean',
      solar:0.75, gravity:0.95, richness:1.1, atmosphere:0.9,
      tags:['water','eden'],
      spec:{ metal:0.7, organics:0.9, waterFuel:2.8, rare:1.0, wind:1.3 },
      unlock:{ type:'none', level:0 },
      desc:'大部分被海洋覆盖，陆地稀少。【特色】取水效率极高，适合建造净水/制氧基地。' },
    { name:'气态巨星', emoji:'🪐', color:0xb197fc, surface:0x9775fa, soil:0xcdb4ff, biome:'gas',
      solar:0.4, gravity:1.9, richness:1.2, atmosphere:1.0,
      tags:['gas','solarRich'],
      spec:{ metal:0.6, organics:0.4, waterFuel:0.3, rare:1.5, wind:3.0 },
      unlock:{ type:'tech', level:1 },
      desc:'无固体表面的气态巨行星。【特色】无法登录，只能环绕采集氢气合成燃料。' },
  ];

  // 起始星球（原 game.js START_PLANET）
  const START = { name:'启始星', emoji:'🟢', color:0x63e6be, surface:0x38d9a9, soil:0xc3fae8, biome:'grass',
    solar:1.0, gravity:1.0, richness:1.0, atmosphere:0.8,
    tags:['balanced','habitable'],
    spec:{ metal:1.0, organics:1.0, waterFuel:1.0, rare:1.0, wind:1.0 },
    unlock:{ type:'none', level:0 },
    desc:'你的迫降之地，资源勉强够用。【特色】资源均衡，适合新手起步。' };

  // 世界尺寸（原 game.js 常量）：M5-13 加长地图(左侧开阔，基地不再贴左上被 HUD 遮挡)
  const WORLD = { width: 3600, height: 2600, baseR: 1300, resDirect: 4 };

  // ---- 宿恒星类型表（M2-4 / Design §10.1）----
  // mass 以太阳质量 M☉ 为单位；solarMult 为全星系太阳能产能系数
  // 燃料系数 = mass^(-1/4)（真实 B 口径）：矮恒星更费燃料
  const STARS = [
    { key:'red-dwarf',  name:'红矮星', emoji:'🔴', mass:0.45, solarMult:0.72,
      desc:'低质量矮星，产能弱且跨星燃料更贵。难度↑' },
    { key:'orange',     name:'橙矮星', emoji:'🟠', mass:0.70, solarMult:0.85,
      desc:'温和橙矮星，产能与燃料适中。' },
    { key:'sun-like',   name:'类日星', emoji:'☀️', mass:1.00, solarMult:1.00,
      desc:'与太阳相仿，产能与燃料基准。' },
    { key:'yellow-giant',name:'黄巨星', emoji:'🟡', mass:1.60, solarMult:1.18,
      desc:'大质量恒星，产能高、跨星省燃料。' },
    { key:'blue-giant', name:'蓝巨星', emoji:'🔷', mass:2.50, solarMult:1.45,
      desc:'炽热蓝巨星，产能极强但行星炙热。难度↓' },
  ];

  // ---- M3-4 宿星系难度预设档位（开局提供安逸/标准/严酷，可观察四维）----
  // difficulty 影响 行星数/资源密度/行星大小 的基数；恒星由预设或随机
  const DIFF_PRESETS = [
    { key:'easy',   name:'安逸', starKey:'yellow-giant', planetCountBase:5, densityBase:1.25, sizeBase:0.9,
      desc:'恒星产能高、行星较多、资源密度高，适合初次体验。' },
    { key:'normal', name:'标准', starKey:'sun-like',     planetCountBase:4, densityBase:1.00, sizeBase:1.0,
      desc:'中恒星+中等行星+标准密度，默认游戏体验。' },
    { key:'hard',   name:'严酷', starKey:'red-dwarf',    planetCountBase:3, densityBase:0.75, sizeBase:1.15,
      desc:'红矮星产能弱，行星少、资源密度低，前期生存紧张。' },
  ];

  // 特色资源 label 表（用于 HUD/星系图显示）
  const SPEC_LABEL = {
    metal:     { label:'金属',    emoji:'🟤', minShow:1.15 },
    organics:  { label:'有机物',  emoji:'🌿', minShow:1.15 },
    waterFuel: { label:'水/燃料', emoji:'💧', minShow:1.15 },
    rare:      { label:'稀有矿',  emoji:'💎', minShow:1.20 },
    wind:      { label:'风力',    emoji:'🌬', minShow:1.15 },
  };

  // M3-5：星球门槛显示表（解锁条件提示文案）
  const UNLOCK_LABEL = {
    none:       { emoji:'🟢', name:'无门槛', tip:'开局即可跃迁前往' },
    habitable:  { emoji:'🏠', name:'宜居门槛', tip:'维持五项生命体征在安全水平，并持续生存若干天' },
    tech:       { emoji:'📶', name:'科技门槛', tip:'建造并升级【信号塔】，向深空发射星际信标' },
  };

  // M3-5：引导目标卡（Design §8.4，逐步引导新手完成生存基础→自动化→开星）
  const GOALS = [
    { id:'g_survive1', title:'生存第一课', desc:'走到任一资源点附近，手动采集一次金属或有机物。', check:(g)=>g.everGathered },
    { id:'g_solar',    title:'拥抱阳光',   desc:'建造第一块【太阳能板】，开启永续能源。',         check:(g)=>g.lvl_solar>=1 },
    { id:'g_water',    title:'生命之源',   desc:'建造【净水器】，每天稳定获得洁净水源。',         check:(g)=>g.lvl_water>=1 },
    { id:'g_oxygen',   title:'呼吸自由',   desc:'建造【氧气合成站】，保证不再窒息。',             check:(g)=>g.lvl_oxygen>=1 },
    { id:'g_tower',    title:'电网延伸',   desc:'建造一座【无线电力塔】，扩展供电范围。',         check:(g)=>g.lvl_tower>=1 },
    { id:'g_robot',    title:'自动化起步', desc:'建造【无人采集机】，让机器人替代手动采集。',     check:(g)=>g.lvl_robot>=1 },
    { id:'g_drone',    title:'穹顶之眼',   desc:'派出一次【探索无人机】，扫描周边资源富集点。',   check:(g)=>g.everDrone },
    { id:'g_comfort',  title:'舒适生活',   desc:'建造【起居舱】或【供暖器】，把舒适度提升至 55 以上。', check:(g)=>g.everComfort },
    { id:'g_signal',   title:'星际信标',   desc:'建造【信号塔】（强度≥1），解锁部分科技门槛星球。', check:(g)=>g.lvl_signal>=1 },
    { id:'g_travel2',  title:'首次跃迁',   desc:'让阿瑞斯号飞船飞到除启始星外的任意一颗星球。',   check:(g)=>g.visitedCount>=2 },
    { id:'g_signal3',  title:'深空之门',   desc:'把【信号塔】升至 3 级（强度≥3），准备迎接伊甸绿洲。', check:(g)=>g.lvl_signal>=3 },
  ];

  const PLANETS = SimData.register("planets", {
    pool: POOL, start: START, world: WORLD, stars: STARS,
    diffPresets: DIFF_PRESETS, specLabel: SPEC_LABEL,
    unlockLabel: UNLOCK_LABEL, goals: GOALS,
  });

  // 校验：行星数>0，世界尺寸为正，恒星表非空，特色系数结构合法
  SimData.addValidator("planets", function (d) {
    const msgs = [];
    if (!d || !Array.isArray(d.pool) || d.pool.length === 0) msgs.push("pool 应为非空数组");
    if (!d.start) msgs.push("start 缺失");
    if (!d.world || d.world.width < 1 || d.world.baseR < 1) msgs.push("world 尺寸非法");
    if (!Array.isArray(d.stars) || d.stars.length === 0) msgs.push("stars 恒星表缺失");
    // 特色系数 & 门槛字段校验
    [d.start, ...d.pool].forEach(p => {
      if (!p.spec) msgs.push(`星球 ${p.name} 缺少 spec 字段`);
      else ['metal','organics','waterFuel','rare','wind'].forEach(k=>{
        if (typeof p.spec[k]!=='number' || p.spec[k]<=0) msgs.push(`${p.name}.spec.${k} 应为正数`);
      });
      if (!Array.isArray(p.tags)) msgs.push(`星球 ${p.name} tags 应为数组`);
      if (!p.unlock) msgs.push(`星球 ${p.name} 缺少 unlock 字段`);
      else {
        if (!['none','habitable','tech'].includes(p.unlock.type)) msgs.push(`${p.name}.unlock.type 非法`);
        if (typeof p.unlock.level!=='number' || p.unlock.level<0) msgs.push(`${p.name}.unlock.level 应>=0`);
      }
    });
    if (!Array.isArray(d.goals) || d.goals.length===0) msgs.push('goals 引导目标卡应为非空数组');
    return msgs;
  });
})();