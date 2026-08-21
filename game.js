/* ============================================================
 * 《随机空间 · RandomSpace》 游戏逻辑
 * 架构：系统层(state) 与 Phaser 渲染层(场景) 分离
 *      待处置：CORE 为纯状态系统，Phaser 场景只负责显示与输入
 * ============================================================ */
"use strict";

/* ---------------- 全局工具 ---------------- */
const $ = (id) => document.getElementById(String(id).replace(/^#/,''));
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const fmt = (v, d = 1) => (v >= 1000 ? (v / 1000).toFixed(1) + 'k' : v.toFixed(d));
const rand = (a, b) => a + Math.random() * (b - a);

// M3-5：引导目标卡每秒刷新计数器（全局，PlayScene.update 内累加；避免每帧 DOM 写入）
let _goalTick = 0;
// M5-1 性能：HUD 体征卡刷新节流(~10fps)，避免每帧 DOM 写入拖慢主循环
let _hudStatsT = 0;
// M5-1 存档续玩：自动存档节流（每 30s 静默写一次）
let _saveTick = 0;

/* ---------------- 资源与数学常量（全部来自数据层 content/*，Design §14） ---------------- */
/* 数据层读取辅助：给定分区与提取函数，缺数据时抛错提示（由启动自检保证数据完整） */
function _cfg(section, pick) {
  const d = globalThis.SimData && globalThis.SimData.get(section);
  if (!d) throw new Error("[cfg] 数据分区未注册: " + section);
  return pick(d);
}
const PLANET_POOL = _cfg("planets", (d) => d.pool);
const START_PLANET = _cfg("planets", (d) => d.start);
const STAR_POOL = _cfg("planets", (d) => d.stars);  // M2-4 宿恒星类型表
const DIFF_PRESETS = _cfg("planets", (d) => d.diffPresets); // M3-4 难度预设
const SPEC_LABEL  = _cfg("planets", (d) => d.specLabel);    // M3-3 特色资源标签
const UNLOCK_LABEL = _cfg("planets", d => d.unlockLabel);   // M3-5 门槛文案
const GOALS        = _cfg("planets", d => d.goals);         // M3-5 引导目标卡
const WORLD_W = _cfg("planets", (d) => d.world.width);
const WORLD_H = _cfg("planets", (d) => d.world.height);
const BASE_R  = _cfg("planets", (d) => d.world.baseR);
const RES_DIRECT = _cfg("planets", (d) => d.world.resDirect);

const FACILITIES = _cfg("facilities", (d) => d.list);
const LV_MULT_EFF = _cfg("facilities", (d) => d.grade.effMult);
const LV_MULT_COST = _cfg("facilities", (d) => d.grade.costMult);
const MAX_LEVEL = _cfg("facilities", (d) => d.grade.maxLevel);
const ROBOT_GATHER = _cfg("facilities", (d) => d.robotGather);
const ROBOT_BONUS = _cfg("facilities", (d) => d.robotBonus);  // M3-1 富集点加成

const VITALS_DEF = _cfg("life", (d) => d.vitals);
const ROBOT_MAX = _cfg("facilities", (d) => d.grade.robotMax);
const START_LIFE = _cfg("balance", (d) => d.start.life);   // M4-1 起始生命缓冲（前难后易）
const STATION = _cfg("balance", (d) => d.station);          // M5-3 舱室几何与交互点

/* 是否"在舱室内"：处于舱室矩形内即视为室内（免氧耗/减速）
 * 舱室中心=基地原点 BASE_R */
function isInCabin(wx, wy){
  return Math.abs(wx-BASE_R) <= STATION.w/2 && Math.abs(wy-BASE_R) <= STATION.h/2;
}
// 舱室交互点世界坐标（相对舱中心偏移）
function podPos(key){
  const p=STATION.pods[key];
  return { x: BASE_R + p.x, y: BASE_R + p.y };
}

/* M5-3 行星生物群系（决定地表渲染与可否登录）：
 * 显式 biome 优先；否则按 tags 推导；气态 gas 不可登录 */
function planetBiome(p){
  if(!p) return 'rock';
  if(p.biome) return p.biome;
  const t=p.tags||[];
  if(t.includes('cold')) return 'snow';
  if(t.includes('hot')||t.includes('dust')) return 'desert';
  if(t.includes('water')) return 'ocean';
  if(t.includes('eden')||t.includes('organic')||t.includes('habitable')) return 'grass';
  return 'rock';
}
function planetLandable(p){ return !p || planetBiome(p)!=='gas'; }

// 更新"靠近哪个舱内交互点"提示（节流调用）
function updatePodHint(scene){
  let near=null, best=STATION.podUseRange;
  const px=scene.player.x, py=scene.player.y;
  for(const k in scene.pods){
    const p=scene.pods[k], dd=Math.hypot(px-p.x, py-p.y);
    if(dd<best){ best=dd; near=k; }
  }
  scene._nearPodKey = near;
  const el=$('podHint');
  if(el){
    if(near){ el.style.display='block'; el.textContent = `${scene.pods[near].emoji} ${scene.pods[near].name} · 空格 = ${scene.pods[near].tip}`; }
    else { el.style.display='none'; el.textContent=''; }
  }
}

// 执行舱内交互：喝水/进食/睡眠
function doPodAction(key){
  const scene=game && game.scene.getScene('Play');
  if(!scene || !scene.pods || !scene.pods[key]) return;
  const V=VITALS_DEF;
  if(key==='drink'){
    if((Core.resources.water||0) < V.water.drinkCost){ toast('⚠ 仓库没水，先造【净水器】'); return; }
    Core.resources.water -= V.water.drinkCost;
    Core.vitals.water = clamp(Core.vitals.water + V.water.drinkRecovery, 0, V.water.max);
    pixelBurst(scene, scene.player.x, scene.player.y, { n:8, colors:[0x74c0fc,0xa5d8ff], up:true, spread:60, depth:18 });
    toast(`💧 喝了口水，水分 +${V.water.drinkRecovery}`);
  } else if(key==='eat'){
    if((Core.resources.organics||0) < V.food.eatCost){ toast('⚠ 没有有机物，先采集或造【作物舱】'); return; }
    Core.resources.organics -= V.food.eatCost;
    Core.vitals.food = clamp(Core.vitals.food + V.food.eatRecovery, 0, V.food.max);
    pixelBurst(scene, scene.player.x, scene.player.y, { n:8, colors:[0xffce6b,0xffa94d], up:true, spread:60, depth:18 });
    toast(`🍖 吃过合成食物，饱食度 +${V.food.eatRecovery}`);
  } else if(key==='rest'){
    if(Core.vitals.fatigue < 3){ toast('⚠ 你还不困'); return; }
    Core.time += V.fatigue.sleepHours*60;            // 游戏内 8 小时
    Core.day = Math.floor(Core.time/DAY_SEC)+1;
    Core.vitals.fatigue = 0;
    Core.vitals.mental = Math.max(0, Core.vitals.mental-15);
    pixelBurst(scene, scene.player.x, scene.player.y, { n:10, colors:[0x9b8cff,0xb197fc], up:true, spread:70, depth:18 });
    toast(`🛏 在床铺睡了一觉（游戏内 ${V.fatigue.sleepHours} 小时），疲劳清零`);
  }
}

/* 手动采集数值（M1-2，Design §5.4-Lv.0） */
const GATHER = _cfg("collect", (d) => d.manual);

/* 网格落点建造（M1-4，Design §5.1 —— 基地平铺网格） */
const GRID_CELL = _cfg("balance", (d) => d.grid.cell);

/* 探索无人机数值（M1-3，Design §5.4-Lv.1） */
const DRONE = _cfg("drone", (d) => d.drone);

/* 昼夜与天气（M2-1，Design §4.3 —— 日照随相位变化，天气事件叠加影响日照） */
const DAY_SEC = _cfg("balance", (d) => d.time.dayRealSeconds); // 1 天 = 24 分钟 = 1440 游戏秒
const PHASE_C = _cfg("balance", (d) => d.phase);
const WEATHER_C = _cfg("balance", (d) => d.weather);

// 当前相位名：一天四段(黎明/白昼/黄昏/夜)循环
function phaseNameNow(){
  const seg = DAY_SEC / 4;
  return PHASE_C.names[Math.floor((Core.time % DAY_SEC) / seg)] || 'day';
}
// 相位图标（供 HUD / 地表状态条）
function phaseIcon(){
  const n=phaseNameNow();
  return ({ dawn:'🌅', day:'☀️', dusk:'🌇', night:'🌙' })[n] || '☀️';
}
// 当前相位日照系数（太阳能产出乘数）
function phaseFactor(){
  const s = PHASE_C.solarByPhase[phaseNameNow()];
  return s != null ? s : 0.5;
}
// 当前天气日照乘数（晴=1，多云/沙暴/雷暴衰减）
function weatherFactor(){
  if(!Core.weather) return 1;
  const w = WEATHER_C.pool.find(p => p.key === Core.weather.key);
  return w ? w.solar : 1;
}
// 当前天气观察（名/描述，供 HUD 提示）
function weatherObs(){
  if(!Core.weather) return null;
  return WEATHER_C.pool.find(p => p.key === Core.weather.key) || null;
}
// 按池内概率加权抽取一个天气事件
function rollWeather(){
  const pool = WEATHER_C.pool;
  let r = Math.random(), acc = 0;
  for(const w of pool){ acc += w.prob; if(r < acc) return w; }
  return pool[0];
}

/* 跃迁 / 燃料合成 数值 → 读平衡数据 */
const _travelBal = _cfg("balance", (d) => d.travel);
const TRAVEL_COST = { base: _travelBal.costBase, richnessMult: _travelBal.costRichnessMult, gravityFuel: _travelBal.costGravityFuel };
const FUEL_SYNC = _travelBal.fuelSync;

/* M3-2：monkey patch SimPower.isCovered 支持 gridHalfHours>0 时覆盖减半（不改 sim 层）*/
(function(){
  function wrap(){
    if(!window.SimPower || !window.SimPower._origIsCovered){
      const orig = window.SimPower && window.SimPower.isCovered;
      if(!orig || !window.SimPower) return setTimeout(wrap, 16);
      window.SimPower._origIsCovered = orig;
      const storeP = window.SimPower;
      // 确定性哈希（位置→0-1，不随帧抖动）
      function h2(x, y){
        const n = Math.sin(Math.floor(x)*374.761 + Math.floor(y)*91.137) * 43758.5453;
        return n - Math.floor(n);
      }
      window.SimPower.isCovered = function(x, y){
        const halve = (window.Core && window.Core.gridHalfHours > 0);
        const cover = storeP._origIsCovered(x, y);
        if(!halve || !cover) return cover;
        const dx = x - BASE_R, dy = y - BASE_R;
        if(dx*dx + dy*dy <= 200*200) return true;  // 核心地带始终覆盖
        return h2(x, y) < 0.5;                      // 边缘确定性 50% 失活
      };
    }
  }
  wrap();
})();

/* M2-3 飞船装载 → 读平衡数据 */
const _cargoBal = _cfg("balance", (d) => d.cargo);
const CARGO_MAX = _cargoBal.maxLoad || 500;
const CARGO_ITEMS = _cargoBal.items || [];

/* ============================================================
 * CORE —— 纯游戏状态与逻辑（无 Phaser 依赖）
 * ============================================================ */
const Core = {
  running:false, died:false, won:false,
  time:0, day:1, dayStart:0,        // 秒
  planet:null,                      // 当前星球对象
  star:null,                        // M2-4 宿恒星（含 mass/solarMult）
  visitedPlanets:new Set(),         // 已访问
  resources:{ metal:600, organics:400, energy:20, fuel:120, water:6, oxygen:15, food:7000, silicon:0, siliconFuel:0 },
  vitals:Object.assign({}, START_LIFE),   // M4-1 前难后易：起始生命缓冲来自数据层
  buildings:{},                     // key -> { level, built, gx, gy, w, h }
  planetStash:{},                   // M2-3 各星球分片快照 { name -> { buildings, resources } }
  cargoManifest:null,               // M2-3 当前装载清单临时状态 { target, loads:{key->amount} }
  robots:3,
  starmap:{ stage:-1, finished:false },   // M4-2 星门状态机：-1 未启动，0/1/2 阶段，finish=已点火连接母星
  /* 探索无人机状态（M1-3）：
   * idle=待命  flying=巡航  backToBase=返航  cooldown=冷却
   * tx/ty 为巡航目标点；记录已富集的资源点避免重复 */
  drone:{ state:'idle', tx:0, ty:0, cd:0, found:0, enriched:new Set() },
  rng:12345,
  seed(planets){ this.planets=planets; },

  // 指标单位换算显示
  vitalUnit(k){ return VITALS_DEF[k].unit; },
  vitalPct(k){
    const d=VITALS_DEF[k];
    if(d.mode==='min') return clamp(this.vitals[k]/d.max*100,0,100);
    return clamp((d.max-this.vitals[k])/d.max*100,0,100); // max 型：越满越健康(显示剩余空间为安全度)
  },

  // 设施有效等级（未建造为 0）
  lvl(k){ return (this.buildings[k]&&this.buildings[k].built)?this.buildings[k].level:0; },
  count(k){ return this.lvl(k); },

  // 设施实际每项产出 = base * 等级 * 1.5^(lvl-1)
  eff(k){
    const L=this.lvl(k); if(!L) return {};
    const m=LV_MULT_EFF, base=FACILITIES[k].base, out={};
    for(const p in base){
      if(p==='cost'||!this.isRateKey(k,p)) continue;
      out[p]= +(base[p] * L * Math.pow(m, L-1)).toFixed(2);
    }
    return out;
  },
  isRateKey(k,p){
    const base=FACILITIES[k].base;
    return !('cost' in base) || (p!=='cost' && p!=='robots' && p!=='power');
  },

  // 当前每项总产出/消耗（kg 或 kJ 每天）
  totals(){
    const t={ energy:0, water:0, oxygen:0, food:0 };
    for(const k in FACILITIES){
      if(!this.lvl(k)) continue;
      const e=this.eff(k);
      for(const p in e){ if(t[p]!==undefined) t[p]+=e[p]; }
    }
    // 机器人采收（受星球富饶度加成）
    const rich=this.planet.richness;
    t.metalGain=this.robots*ROBOT_GATHER.metal*rich;
    t.organicsGain=this.robots*ROBOT_GATHER.organics*rich;
    return t;
  },

  // 太阳能需按光照折减
  solarOutput(){ return this.lvl('solar') ? this.eff('solar').energy * this.planet.solar : 0; },

  // 判定设施是否可达产出（满足负载资源）
  canProduce(k, t){
    const f=FACILITIES[k]; if(!this.lvl(k)) return false;
    if(f.needEnergy && t.energy < f.needEnergy*LV_MULT_EFF*(this.lvl(k))) return false;
    if(f.needWater  && t.water  < f.needWater*LV_MULT_EFF*(this.lvl(k))) return false;
    return true;
  },

  consumptions(){
    // 设施的能量/水负载（随等级提升）
    let needE=0, needW=0;
    for(const k in FACILITIES){
      if(this.lvl(k) && FACILITIES[k].needEnergy!==undefined){
        needE += FACILITIES[k].needEnergy*LV_MULT_EFF*(this.lvl(k));
      }
      if(this.lvl(k) && FACILITIES[k].needWater!==undefined){
        needW += FACILITIES[k].needWater*LV_MULT_EFF*(this.lvl(k));
      }
    }
    needE = Math.max(0, needE - this.solarOutput()); // 太阳能优先供应
    return { needE, needW };
  },
};

/* ============================================================
 * Phaser 场景
 * ============================================================ */
// 注意：config 必须在 BootScene / PlayScene 类声明之后定义，
// 否则 class 声明（不提升，存在 TDZ 死区）被提前访问会抛
// "Cannot access 'X' before initialization"，中断 game.js 执行。
let game;
window.addEventListener('resize',()=>{ if(game) game.scale.resize(window.innerWidth,window.innerHeight); });

/* ============================================================
 * BootScene —— 程序化生成纹理
 * ============================================================ */
class BootScene extends Phaser.Scene {
  constructor(){ super('Boot'); }
  preload(){ this.load.json('palette', 'assets/palette.json'); }
  create(){
    // 从调色板数据生成首批像素贴图（M1-7）
    makeTextures(this, this.cache.json.get('palette'));
    this.scene.start('Play');
  }
}

/* ---------- 像素网格绘制辅助（M1-7，Design §11） ----------
 * 用 16×16 基准字符画 + 逐像素 fillRect 得到统一像素观感。
 * rows：等宽字符串数组；legend：字符→颜色；scale：放大倍数。
 * pad：贴图四周留空；统一锚点=底中（生成时加 pad 顶部留白）。 */
function pixelTex(scene, palette, rows, legend, key, scale=3, pad=3){
  const h=rows.length, w=rows[0].length;
  const gw=w*scale+pad*2, gh=h*scale+pad*2;
  const g=scene.make.graphics({x:0,y:0});
  for(let y=0;y<h;y++){
    for(let x=0;x<w;x++){
      const ch=rows[y][x];
      if(ch==='.'||ch===' ') continue;
      const col=legend[ch];
      if(!col) continue;
      g.fillStyle(parseC(col)).fillRect(pad+x*scale, pad+y*scale, scale, scale); // M1-7 修复：字符串色在 WebGL 渲染为黑，须转数字色
    }
  }
  g.generateTexture(key, gw, gh); g.destroy();
}

/* 首批像素素材（M1-7，Design §11.1/11.2）：全部逐像素网格绘制、用色取自 palette.json */
function makeTextures(scene, palette){
  const P=palette;
  // 全局字符→调色板色映射（所有贴图共用一张字符表）
  const pl={
    // 宇航服
    A:P.astro.suit_hi, B:P.astro.suit_lo, C:P.astro.suit_dark, V:P.astro.visor, D:P.astro.accent,
    // 设施金属/结构
    H:P.facility.metal_hi, L:P.facility.metal_lo, K:P.facility.metal_dark,
    G:P.facility.glass_line, Z:P.facility.hull,
    // 能源
    U:P.energy.blue_dim, E:P.energy.blue_hi, e:P.energy.blue_lo,
    // 状态色
    W:P.danger_success.warn, R:P.danger_success.danger, O:P.danger_success.success,
    // 植被/矿物
    g:P.nature.plant_hi, n:P.nature.plant_lo, N:P.nature.plant_dark, s:P.nature.plant_stem, y:P.nature.crystal,
    // 飞船
    S:P.ship.hull_hi, p:P.ship.hull_dark, c:P.ship.cockpit, F:P.ship.flame,
    // 世界
    t:P.world.crater, d:P.world.space_deep,
  };

  // 星空平铺贴片（48×48 像素点，两帧内随机，作 tileSprite）
  {
    const g=scene.make.graphics({x:0,y:0});
    g.fillStyle(parseC(P.world.space_deep)).fillRect(0,0,48,48);
    for(let i=0;i<30;i++){
      const dim=Math.random()<0.6;
      g.fillStyle(parseC(dim?P.world.space_mid:P.energy.blue_lo), dim?0.8:1);
      g.fillRect(Math.floor(rand(0,47)), Math.floor(rand(0,47)), 1, 1);
    }
    g.generateTexture('starsTex',48,48); g.destroy();
  }

  // M4-4 像素特效贴图：1) 单像素点(白色，供粒子爆发 tint) 2) 柔和径向辉光(ADD 混合用)
  {
    const g=scene.make.graphics({x:0,y:0});
    g.fillStyle(0xffffff,1).fillRect(0,0,3,3);
    g.generateTexture('px',3,3); g.destroy();
  }
  {
    const c=scene.textures.createCanvas('glowTex',64,64);
    if(c){
      const ctx=c.getContext(), R=32;
      const grad=ctx.createRadialGradient(R,R,0,R,R,R);
      grad.addColorStop(0,'rgba(155,198,255,1)');
      grad.addColorStop(.5,'rgba(88,196,255,.45)');
      grad.addColorStop(1,'rgba(88,196,255,0)');
      ctx.fillStyle=grad; ctx.fillRect(0,0,64,64);
      c.refresh();
    }
  }

  // —— 宇航员（待机正面：头盔+护目镜+太空服）—— 16×16 → ×3
  const astro=[
    '....AAAA....',
    '...AAAAAA...',
    '...AVVVVVA...',
    '...AVVVVVA...',
    '....AVVVA...',
    '....AAAA....',
    'AA..AAAA..AA',
    'AAAAAAAAAAA',
    'AABBBBBBBAA',
    'AABBBBBBBAA',
    '.ABBBBBBBA.',
    '.ABBBBBBBA.',
    '.ABBBBBBBA.',
    '.ABBBBBBBA.',
    '.ACBBBBBBA.',
    '.ACBBBBBCA.',
  ];
  pixelTex(scene,P,astro,pl,'astro',3,3);

  // —— 阿瑞斯号飞船 —— 12×12 → ×4
  const ship=[
    '.....SS.....',
    '....SSSS....',
    '...SSSSSS...',
    '..SSScSSSS..',
    '.SSScccSSSS.',
    '.SSScSSSSSS.',
    '..SSSSSSSS..',
    '..SSSSSSSS..',
    '...SSSSSS...',
    '....SSSS....',
    '...FF..FF...',
    '...FF..FF...',
  ];
  pixelTex(scene,P,ship,pl,'ship',4,6);

  // —— 设施图标（每处 12×12 → ×2.5）——
  const facilityIcons={
    solar:[
      '.....GG.....',
      '....GWWG....',
      '..GWEUEWG...',
      '..GEEEEWG...',
      '..GEEEEEG...',
      '...GEEEG....',
      '....GEG.....',
      '.....GG.....',
      '....ZZZZ....',
      '...ZZ..ZZ...',
    ],
    water:[
      '....GGGG....',
      '...GEEEEG...',
      '..GEEEEEEG..',
      '..GEEEEEEG..',
      '..GEEEEEEG..',
      '...GEEEEG...',
      '....GEEG....',
      '.....GG.....',
    ],
    oxygen:[
      '....GGGG....',
      '..GGEEEEGG..',
      '.GEEEEEEEEG.',
      '.GEEEEEEEEG.',
      '.GEEEEEEEEG.',
      '.GEEEEEEEEG.',
      '.GEEEEEEEEG.',
      '.GEEEEEEEEG.',
      '..GGEEEEGG..',
      '....GGGG....',
    ],
    farm:[
      '............',
      '.....ss.....',
      '....sss.....',
      '...ssssss...',
      '..gnssssng..',
      '..gnnnnnng..',
      '...gnnnng...',
      '....gnng....',
      '.....gg.....',
    ],
    robot:[
      '..KKKKKKKK..',
      '.KLLLLLLLLK.',
      '.KLEEEEEELK.',
      '.KKEEEEEEKK.',
      '..KLLLLLLK..',
      '..KLLLLLLK..',
      '...KLLLLK...',
      '..KLLKLLK...',
      '..KZK..KZK..',
    ],
    tower:[
      '....GGGG....',
      '...GEEEEG...',
      '...GEEEEG...',
      '...GEEEEG...',
      '...GEEEEG...',
      '..GGGEEGGG..',
      '..GLLGLLG...',
      '...GEEG.....',
      '....GGG.....',
      '...GEEEG....',
      '...GEEEG....',
      '..GGLLLGG...',
    ],
    heater:[
      '.....RR.....',
      '....RWRR....',
      '...RWWWWR...',
      '...RWWWWWR..',
      '...RWWWWWR..',
      '....RWWWR...',
      '.....RR.....',
      '...KKKKKK...',
      '.KKLLLLLLKK.',
      'KLLLLLLLLLLK',
      'KLLLLLLLLLKK',
      'KKKKKKKKKK..',
    ],
    living:[
      '.....GG.....',
      '....GLLG....',
      '...GLLLLG...',
      '..GLLLLLLG..',
      '.GLLLLLLLLG.',
      '.GLWEEEEWLG.',
      '.GLLEEEELLG.',
      '.GLLLLLLLLG.',
      '..KKKKKKKK..',
      '..KKKKKKKK..',
    ],
    silicon:[
      '...GGGGGG...',
      '..GEEEEEEG..',
      '.GEEEyyGEEG.',
      '.GEyKGyyGEG.',
      '.GyyyKKGEG..',
      '.GEyKGGyEG..',
      '.GEEKyyGEG..',
      '.GEEGKGGEG..',
      '..GEEEEEEG..',
      '..GGGGGGGG..',
      '...KKKKKK...',
      '..KLLLLLLK..',
    ],
  };
  for(const k in facilityIcons){
    pixelTex(scene,P,facilityIcons[k],pl,k+'Tex',3,4);
  }

  // —— 采矿机器人（fectB，无人机/机器人小精灵）—— 16×10 → ×3
  const fectB=[
    '.....KK.....',
    '.....KK.....',
    '.KKKKKKKKKKK',
    'KLLLLLLLLLLK',
    'KLEEEEEEKLEK',
    'KLLLLLLLLLLK',
    '.KKKKKKKKKKK',
    'KK.LL.LL.KK.',
    'KK.LL..LL.KK',
  ];
  pixelTex(scene,P,fectB,pl,'fectB',3,3);

  // —— 资源点：矿石堆（紫晶）—— 12×7 → ×3
  const ore=[
    '.y.y..y.y..',
    'yyKyy.yyKyy',
    'yKyyKyKyyKy',
    'KyyyyyyyyyK',
    'KKyyyyyyyKK',
    '.KKyKKyKKK.',
    '..KKKKKKK..',
  ];
  pixelTex(scene,P,ore,pl,'ore',3,4);

  // —— 资源点：有机物（植物丛）—— 12×9 → ×3
  const organics=[
    '...gg..gg...',
    '..gNng.gNng.',
    '.ngNNngnNNg.',
    '.nNNNNNnNNn.',
    '..nNNNNnNn..',
    '..snNnssNn..',
    '...ss.sss...',
    '....s..s....',
    '.....ss.....',
  ];
  pixelTex(scene,P,organics,pl,'organics',3,4);
}

/* 解析 "#rrggbb" → Phaser 直接可用的颜色值 */
function parseC(hex){
  if(!hex) return 0xffffff;
  if(hex[0]==='#') return parseInt(hex.slice(1),16);
  return hex;
}

/* ============================================================
 * PlayScene —— 星球表面探索
 * ============================================================ */
class PlayScene extends Phaser.Scene {
  constructor(){ super('Play'); }

  create(){
    const scene=this;
    // 星球迁移：若 _picked 存在则使用（避免重置建筑等全局状态），用后即清
    if(Core._picked){ Core.planet=Core._picked; Core._picked=null; }
    else if(!Core.planet){ Core.planet=START_PLANET; }
    if(!Core.visitedPlanets.has(Core.planet.name)) Core.visitedPlanets.add(Core.planet.name);

    // ---- 世界容器（星球地面） ----
    this.worldLayer=scene.add.container(0,0);
    this._buildBackground();
    this._buildBase();
    this._buildResources();
    this._buildCabin();

    // ---- 宇航员 ----
    scene.player=scene.add.image(BASE_R, BASE_R, 'astro');
    scene.player.setDepth(20);
    scene.physics.add.existing(scene.player);
    scene.player.body.setCircle(9, 15, 4);
    scene.playerSpeed=170;

    // ---- 探索无人机精灵（M1-3） ----
    scene.droneSpr=scene.add.image(BASE_R, BASE_R, 'fectB').setScale(0.9).setDepth(19);
    scene.droneSpr.setVisible(Core.drone.state!=='idle');   // 待命时隐藏（停靠舱内）

    // ---- 飞船精灵（表示跃迁入口，点击进入星系地图） ----
    scene.ship=scene.add.image(WORLD_W-140, WORLD_H-120, 'ship').setScale(1.6).setDepth(20);
    scene.ship.setInteractive({useHandCursor:true});
    scene.ship.on('pointerdown',()=>enterMap());

    // 摄像机跟随宇航员，限制在世界内
    scene.cameras.main.startFollow(scene.player,true,0.1,0.1);
    scene.cameras.main.setBounds(0,0,WORLD_W,WORLD_H);
    scene.cameras.main.setZoom( Math.max(1, Math.min(window.innerWidth,window.innerHeight)/760) );

    // 按键
    scene.cursors=scene.input.keyboard.createCursorKeys();
    scene.keys=scene.input.keyboard.addKeys('W,A,S,D,ESC');
    scene.input.on('pointerup',()=>{ if(Core._placing) scene._clickJustPressed=true; });
    // 机器人实例数组（避免原型共享跨场景残留）
    scene.robots=[];
    // M4-4 电力覆盖辉光圈 + 无人机尾迹节流
    scene._pwr=[]; scene._pwrT=0; scene._drfT=0;
    // M5-3 舱室交互：采集活动倍率计时 + 睡眠计时 + 当前可用交互点
    scene._gatherWorkT=0; scene._restT=0; scene._nearPodKey=null;

    hudShow();
    Core.running=true; Core.died=false; Core.won=false;
    renderHudStats();
    // M3-5：初次进入场景刷新 HUD 引导目标卡
    renderGoalCard();
  }

  update(time,dt){
    if(!Core.running) return;
    const scene=this;
    const d=dt/1000;
    _goalTick += d;
    if(_goalTick >= 1.0){ _goalTick = 0; try{ renderGoalCard(); }catch(e){} }

    // ===== 宇航员移动（WASD / 方向键）=====
    const cursors=scene.cursors, keys=scene.keys;
    let vx=0, vy=0;
    if(cursors.left.isDown||keys.A.isDown) vx-=1;
    if(cursors.right.isDown||keys.D.isDown) vx+=1;
    if(cursors.up.isDown||keys.W.isDown) vy-=1;
    if(cursors.down.isDown||keys.S.isDown) vy+=1;
    if(vx||vy){
      const len=Math.hypot(vx,vy);
      // 舱内减速（营造室内感）
      const inCabinMov = isInCabin(scene.player.x, scene.player.y);
      const sp = scene.playerSpeed * (inCabinMov? STATION.podSpeedMult : 1);
      scene.player.x+=vx/len*sp*d;
      scene.player.y+=vy/len*sp*d;
      // 世界边界
      scene.player.x=clamp(scene.player.x,30,WORLD_W-30);
      scene.player.y=clamp(scene.player.y,30,WORLD_H-30);
      scene.player.flipX=vx<0;
    }

    // ===== M1-4 落点建造：指针跟随 ghost，空格/点击落座，Esc 取消 =====
    if(Core._placing){
      const ptr=scene.input.activePointer;
      const wx=scene.cameras.main.getWorldPoint(ptr.x, ptr.y).x;
      const wy=scene.cameras.main.getWorldPoint(ptr.x, ptr.y).y;
      scene._moveGhostTo(wx, wy);
      // Esc 取消
      if(scene._escJustPressed){ scene._escJustPressed=false; cancelPlaceHook(false); }
      // 点击落座
      if(scene._clickJustPressed){ scene._clickJustPressed=false; confirmPlace(); }
    }
    if(Phaser.Input.Keyboard.JustDown(scene.keys.ESC)) scene._escJustPressed=true;
    if(Phaser.Input.Keyboard.JustDown(Phaser.Input.Keyboard.KeyCodes.SPACE) && Core._placing) confirmPlace();
    // M5-3 舱内交互：靠近交互点提示更新 + 空格触发
    if(!Core._placing && Phaser.Input.Keyboard.JustDown(Phaser.Input.Keyboard.KeyCodes.SPACE) && scene._nearPodKey){
      doPodAction(scene._nearPodKey);
    }

    // ===== 实时逻辑更新（每天细分） =====
    // M2-1 统一时间基准：1 天 = DAY_SEC(1440) 游戏秒 ≈ 24 现实分钟，与 content/balancing 一致
    const dayRate = d / DAY_SEC;   // 本帧经过的游戏天数
    const prevDay = Core.day;
    Core.time += d;
    Core.day = Math.floor(Core.time/DAY_SEC)+1;
    tickPlanetBuffs(d);  // M3-2：推进临时 buff/debuff 计时
    if(Core.day !== prevDay){
      // 每日推进一次：事件冷却扣减 + 抽取新事件
      maybeTriggerDailyEvent();
      // 资源结算接富饶度 buff：把 richnessBuffMult 应用于 richness（下一帧计算会生效，临时乘子已在 Core 上）
    }
    // 地表右上状态条：当前星球 / 时段 / 天气  (M3-3 追加特色资源徽章)
    if(scene.statusText){
      const w=weatherObs();
      const b = planetSpecBadges(Core.planet).map(x=>x.emoji+'×'+x.mult.toFixed(1)).join(' ');
      scene.statusText.setText(`☀ ${Core.planet.name}${b?' · '+b:''} · ${phaseIcon()} ${phaseNameNow()} · ${w?w.name:'—'} · ${Math.round(Core.vitals.temperature)}°`);
    }

    // ===== M2-1 天气状态机：剩余时间走完则重新掷天气（叠加影响日照） =====
    if(!Core.weather) Core.weather={ key:'clear', remain:0 };
    Core.weather.remain -= d;
    if(Core.weather.remain <= 0){
      const w=rollWeather();
      const changed = Core.weather.key !== w.key;
      Core.weather.key=w.key; Core.weather.remain=w.dur;
      if(changed) toast(changed && w.key!=='clear'
        ? `⛅ 天气：${w.name} — ${w.desc}`
        : '🌤 天空放晴，日照恢复');
    }

    // ===== M1-5 无线电力网：重建覆盖源（主基地 + 各塔），计算设施是否带电 =====
    rebuildPowerSources();
    // 覆盖内耗电设施才计入需求；覆盖外设施停机（不计需求、不产出）
    let needE=0, warnOut=false;
    for(const k in FACILITIES){
      if(!Core.lvl(k)) continue;
      if(FACILITIES[k].powerTower) continue;               // 塔自身不耗电
      const covered=facilityCovered(k);
      if(!covered){ warnOut=true; continue; }              // 超出无线范围 → 停机并提示
      if(FACILITIES[k].needEnergy!==undefined){
        needE += FACILITIES[k].needEnergy*LV_MULT_EFF*Core.lvl(k);
      }
    }
    if(warnOut){ maybeWarnOutOfRange(); }

    // 太阳能：仅当覆盖内才按光照发电（太阳能板也须接入电网）
    const solarCovered = facilityCovered('solar');
    // M2-1：太阳能需叠加 星球日照 × 昼夜相位 × 天气事件 三折扣
    const solarOut = (solarCovered && Core.lvl('solar'))
      ? Core.eff('solar').energy * Core.planet.solar * (Core.star?Core.star.solarMult:1) * phaseFactor() * weatherFactor() * (Core.solarDebuff!=null?Core.solarDebuff:1) : 0;
    const solarNet = solarOut - needE;                    // 太阳能覆盖设施后的净能量
    Core.resources.energy = clamp(Core.resources.energy + solarNet*dayRate, 0, window.SimPower? SimPower.batteryCap : 5000); // 蓄电池上限

    // ===== 缺电时按优先级降级：生命设备(氧/水)优先，生产(作物/电力载)后断 =====
    // 需灯塔（覆盖内但产能不足）时：先保证氧/水，再评估作物与通用负载
    const sunny = needE<=solarOut;                        // 太阳能是否充分
    const hasBank = Core.resources.energy>1;              // 蓄电池是否有余量
    const powOK = sunny ? 1 : (hasBank ? 0.6 : 0.35);     // 电力充足比例（沿用）
    const watOK  = Core.resources.water>0.01 ? 1 : 0.5;   // 原水存量支撑
    // 覆盖内设施才产出（超出范围=停机）
    const effW = (Core.lvl('water') && facilityCovered('water')) ? Core.eff('water').water : 0;
    const effO = (Core.lvl('oxygen')&& facilityCovered('oxygen'))? Core.eff('oxygen').oxygen: 0;
    const effF = (Core.lvl('farm')   && facilityCovered('farm'))  ? Core.eff('farm').food   : 0;
    const oxyProd = effO*powOK*watOK;   // 氧气合成站实际产氧 kg/天
    const watProd = effW*powOK;         // 净水器实际产水 kg/天
    const fooProd = effF*powOK*watOK;   // 作物舱实际产能 kJ/天
    // 储备资源同样累加（供跃迁/交易/展示）——M1-6 无限仓库直入
    // M3-3：星球特色系数接入——水 × spec.waterFuel，产氧/产食 × spec.waterFuel（有机物体系）
    const specW = planetSpec('waterFuel'), specR = planetSpec('metal'), specO = planetSpec('organics');
    storeAdd('water',  watProd*dayRate * specW);
    storeAdd('oxygen', oxyProd*dayRate * specW);
    storeAdd('food',   fooProd*dayRate * specO);
    // M3-1 无人采集机：接入电网才运行；每访问过一个富集资源点给予 +15% 全局采收加成（上限×3）
    const robotLive = facilityCovered('robot');
    const enCount = (Core.drone && Core.drone.enriched)? Core.drone.enriched.size : 0;
    const enBonus = clamp(1 + enCount*ROBOT_BONUS.perEnriched, 1, ROBOT_BONUS.maxMult);
    const robotPow = robotLive ? powOK : 0;                          // 缺电/无覆盖 → 停机
    // M3-2：富饶度 buff × 采集机 buff × 全局 debuff × 临时停机扣减
    // M3-3：再 × 特色系数 spec.metal / spec.organics，差异化星球产出
    const richMult = (Core.planet.richness||1) * (Core.richnessBuffMult||1);
    const robotMult  = (Core.robotBuffMult||1) * (Core.robotGlobalDebuff!=null?Core.robotGlobalDebuff:1);
    const robotRun   = Math.max(0, Core.robots - (Core.robotDowntimeUnits||0));
    storeAdd('metal',    robotRun*ROBOT_GATHER.metal   * richMult * enBonus * robotMult * robotPow * dayRate * specR);
    storeAdd('organics', robotRun*ROBOT_GATHER.organics* richMult * enBonus * robotMult * robotPow * dayRate * specO);

    // M4-2 硅岩精炼器：接入电网才产出硅岩矿（星门点火燃料前驱）；无覆盖/缺电=停机
    const silLive = facilityCovered('silicon');
    const silPow  = silLive ? powOK : 0;
    if(Core.lvl('silicon') && silPow>0){
      storeAdd('silicon', Core.eff('silicon').silicon * powOK * dayRate);
    }


    // ===== 宇航员属性面板（M5-3）：舱内免氧、出舱耗氧；水分/饱食随活动消耗；疲劳恒定 =====
    const V=VITALS_DEF;
    const inCabin = isInCabin(scene.player.x, scene.player.y);
    // 活动倍率：行走×1.5，采集×2，停止×1
    let actMult = 1;
    if(vx!==0 || vy!==0){ actMult = V.water.walkMult; }   // 行走
    if(scene._gatherWorkT>0){ scene._gatherWorkT-=d; if(scene._gatherWorkT<0) scene._gatherWorkT=0; actMult=Math.max(actMult, V.water.workMult); } // 采集
    // 氧气：舱内缓慢回升，出舱按 outConsume 消耗
    if(inCabin){ Core.vitals.oxygen = clamp(Core.vitals.oxygen + V.oxygen.inRecover*dayRate, 0, V.oxygen.max); }
    else       { Core.vitals.oxygen = clamp(Core.vitals.oxygen - V.oxygen.outConsume*dayRate, 0, V.oxygen.max); }
    // 水分 / 饱食度：一直消耗 × 活动倍率
    Core.vitals.water = clamp(Core.vitals.water - V.water.consume*actMult*dayRate, 0, V.water.max);
    Core.vitals.food  = clamp(Core.vitals.food  - V.food.consume *actMult*dayRate, 0, V.food.max);
    // 疲劳：恒定上升（舒适度反哺、舱内稍慢）；床上睡眠清零
    const comfortK = clamp(1.25 - Core.vitals.comfort/100*0.6, 0.65, 1.25);
    Core.vitals.fatigue = clamp(Core.vitals.fatigue + V.fatigue.rise*dayRate*comfortK*(inCabin?0.6:1), 0, V.fatigue.max);
    // 次级精神（不占主面板）
    Core.vitals.mental += V.mental.tick * dayRate * (2 - comfortK);
    // 睡眠进行中：delta 期间疲劳持续清零
    if(scene._restT>0){
      scene._restT -= d;
      Core.vitals.fatigue=0;
      if(scene._restT<=0){ scene._restT=0; toast('🛏 一觉醒来，精神焕发'); }
    }

    // ===== M2-2 温度演化：无供暖持续向环境低温漂移(失温)，供暖器提回舒适带 =====
    const heatNow = (Core.lvl('heater') && facilityCovered('heater')) ? Core.eff('heater').heat : 0;
    const night = phaseNameNow()==='night' || phaseNameNow()==='dusk';
    const envTemp = night ? 42 : 52;                       // 无供暖时环境低温(白/夜冷暖不同)
    const tempTarget = (heatNow>0) ? (58 + Math.min(heatNow,3)*2) : envTemp;
    Core.vitals.temperature += (tempTarget - Core.vitals.temperature) * (1 - Math.exp(-dayRate*2.2));

    // ===== M2-2 舒适度演化：起居舱提升，无线则向低漂移 =====
    const comfortProd = (Core.lvl('living') && facilityCovered('living')) ? Core.eff('living').comfort : 0;
    const comfortTarget = comfortProd>0 ? Math.min(100, 55 + comfortProd*6) : 40;
    Core.vitals.comfort += (comfortTarget - Core.vitals.comfort) * (1 - Math.exp(-dayRate*1.5));
    // M3-5：引导目标：舒适度 >= 55 标记
    if(Core.vitals.comfort >= 55) Core.everComfort = true;

    // 在基地（靠近主舱）恢复疲劳/精神（起居舱舒适进一步加成）
    const dist=Math.hypot(scene.player.x-BASE_R, scene.player.y-BASE_R);
    if(dist<160){
      const boost=1 + Core.vitals.comfort/100;             // 舒适越高，回舱休整恢复越快
      Core.vitals.fatigue=clamp(Core.vitals.fatigue-3.2*dayRate*boost,0,100);
      Core.vitals.mental=clamp(Core.vitals.mental-1.2*dayRate*boost,0,100);
    }

    // 资源/球温取整
    clampVitals();

    // 死亡判定（任一指标触底或过载）
    if(Core.running){
      if(Core.vitals.oxygen<=0||Core.vitals.water<=0||Core.vitals.food<=0
        ||Core.vitals.temperature<=12               // M2-2 失温死亡
        ||Core.vitals.fatigue>=100||Core.vitals.mental>=100){
        Core.running=false; Core.died=true;
        showEnd('dead');
      }
    }

    // 机器人动画漫游
    this._wanderRobots(d);

    // 无人机飞行 / 冷却结算
    this._updateDrone(d);

    // ===== M4-4 动效：电力覆盖辉光（节流 150ms）+ 无人机推进尾迹 =====
    scene._pwrT += d;
    if(scene._pwrT >= 0.15){ scene._pwrT = 0; syncPowerFx(scene, d); }
    if(scene.droneSpr && scene.droneSpr.visible && Core.drone.state!=='idle'){
      scene._drfT += d;
      if(scene._drfT >= 0.13){
        scene._drfT = 0;
        pixelBurst(scene, scene.droneSpr.x+rand(-5,5), scene.droneSpr.y+rand(-5,5),
          { n:1, colors:[0x58c4ff,0x9bc6ff], up:false, spread:26, depth:15 });
      }
    }

    // M5-1 性能：HUD 体征卡节流到 ~10fps（100ms），降低每帧 DOM 压力
    _hudStatsT += d;
    if(_hudStatsT >= 0.1){ _hudStatsT = 0; renderHudStats(d); }
    // M5-1 续玩：每 30 现实秒自动存档（仅在存活/未结算时）
    _saveTick += d;
    if(_saveTick >= 30){ _saveTick = 0; if(Core.running && !Core.died && !Core.won) saveGame(); }
    // M5-3 舱内交互提示（节流 250ms）
    scene._podHintT = (scene._podHintT||0)+d;
    if(scene._podHintT>=0.25){ scene._podHintT=0; updatePodHint(scene); }
    renderHudResources();
  }

  _buildBackground(){
    const scene=this;
    const S=Core.planet.surface, SO=Core.planet.soil, CX=WORLD_W/2, CY=WORLD_H/2;
    const bio=planetBiome(Core.planet);
    // 星空平铺
    scene.stars=scene.add.tileSprite(0,0,WORLD_W,WORLD_H,'starsTex').setOrigin(0,0);

    if(bio==='gas'){
      // 气态巨行星：横向条状云带（仅环绕，不可登录故一般不会进入此场景）
      scene.add.rectangle(CX,CY,WORLD_W,WORLD_H,0x2b2366).setOrigin(0.5);
      const cols=[0x4d3f8f,0x6a52b0,0x8a72c8,0x5a44a4,0x7a62b8];
      for(let i=-11;i<11;i++){
        scene.add.rectangle(CX, CY+i*46, WORLD_W+220, 22+Math.random()*20, cols[(i+20)%cols.length], i%2?0.5:0.66);
      }
      // 大气扰动
      for(let i=0;i<26;i++) scene.add.rectangle(rand(0,WORLD_W),rand(0,WORLD_H),rand(60,220),rand(6,16),0xffffff,0.05);
    } else if(bio==='ocean'){
      // 海洋行星：蓝水为主 + 中央小岛（少量陆地）
      scene.add.rectangle(CX,CY,WORLD_W,WORLD_H,0x1862ab,0.6).setOrigin(0.5);
      for(let i=0;i<30;i++) scene.add.circle(rand(0,WORLD_W),rand(0,WORLD_H),rand(6,22),0x74c0fc,0.25); // 波光
      scene.add.circle(CX,CY,620,SO,0.6);   // 中央岛
      scene.add.circle(CX,CY,430,S,0.5);
      scene.add.circle(CX,CY,250,0x2f9e44,0.35); // 岸上植被
    } else {
      // 固体地表（圆盘基底）
      scene.add.circle(CX,CY,1200,S,0.35);
      scene.add.circle(CX,CY,900,SO,0.55);
      scene.add.circle(CX,CY,640,SO,0.4);
      // 坑洼 / 地表细节按生物群系着色
      const cr = bio==='grass'?0x2f7a3c : bio==='desert'?0x8a5a2b : bio==='snow'?0xe7ecff : 0x000000;
      if(cr){
        for(let i=0;i<40;i++){
          const x=rand(200,WORLD_W-200),y=rand(200,WORLD_H-200);
          scene.add.circle(x,y,rand(6,22),cr, bio==='grass'?0.14:0.10);
        }
      }
      if(bio==='grass'){ for(let i=0;i<70;i++) scene.add.rectangle(rand(0,WORLD_W),rand(0,WORLD_H),rand(4,12),rand(2,5),0x63e6be,0.5); }
      else if(bio==='desert'){ for(let i=0;i<30;i++) scene.add.circle(rand(0,WORLD_W),rand(0,WORLD_H),rand(12,30),0xfab005,0.12); }
      else if(bio==='snow'){ for(let i=0;i<60;i++){ const x=rand(0,WORLD_W),y=rand(0,WORLD_H); scene.add.circle(x,y,rand(2,7),0xffffff,0.7); } }
      // 山丘剪影
      scene.add.polygon(WORLD_W/2, 480, [[-1400,0],[-800,-260],[-200,0]], bio==='desert'?0x8a5a2b:(bio==='snow'?0x9fb3d4:0x1a2a5e), 1);
      scene.add.polygon(WORLD_W/2, 600, [[-200,0],[400,-180],[900,0]], bio==='desert'?0x7a4e22:(bio==='snow'?0x89a0c4:0x1e2f68), 1);
    }
    scene.statusText=scene.add.text(120,120,'',{fontSize:'15px',color:'#a9b6e6',fontFamily:'inherit'}).setScrollFactor(0);
  }

  _buildBase(){
    const scene=this;
    scene.facilities={};
    // 网格原点 = 基地主舱中心（M1-4）
    SimGrid.setOrigin(BASE_R, BASE_R);
    // 无线电力覆盖源初始化（M1-5）
    if(window.SimPower) SimPower.clear();
    if(window.SimPower) SimPower.setOrigin(BASE_R, BASE_R);
    // M5-2 playtest 缺陷修复：每次进场景统一重建网格占用（开局/重开/跃迁/读档），
    // 避免跨星球 scene.start 时残留上一星球占用导致放置冲突
    if(window.SimGrid) repopulateGrid();

    // 网格地基（平铺可见格线，作为落点参考与视觉基底）
    const GR=SimGrid.GRID_R, CELL=SimGrid.CELL;
    const gline=0x4a5bbf, galpha=0.20;
    for(let gx=-GR; gx<=GR; gx++){
      for(let gy=-GR; gy<=GR; gy++){
        if(gx===0 && gy===0) continue; // 主舱格
        const c=SimGrid.toWorld(gx,gy);
        scene.add.rectangle(c.x,c.y,CELL,CELL,0x1c2a63,0.16).setDepth(1);
        scene.add.rectangle(c.x,c.y,CELL,CELL,0xffffff,0).setStrokeStyle(1,gline,galpha).setDepth(1);
      }
    }
    // 主舱位（原点）
    scene.add.circle(BASE_R,BASE_R,46,0x9b8cff,0.4);
    scene.add.text(BASE_R,BASE_R-4,'⛺ 舱',{fontSize:'18px',color:'#fff'}).setOrigin(0.5);

    // 按 Core.buildings 坐标渲染已建设施
    for(const k in Core.buildings){
      const b=Core.buildings[k];
      if(!b.built) continue;
      const f=FACILITIES[k];
      const w=b.w||(f.grid? f.grid.w:1), h=b.h||(f.grid? f.grid.h:1);
      const c=SimGrid.toWorld(b.gx, b.gy);
      // 设施精灵居中于占地块（2×1 占用时水平居中）
      const cx=c.x + (w-1)*CELL/2, cy=c.y + (h-1)*CELL/2;
      const spr=scene.add.sprite(cx,cy, k+'Tex');
      spr.setScale(1.6).setDepth(5);
      spr.setInteractive({useHandCursor:true});
      scene.facilities[k]=spr;
      // 点击设施 -> 打开建造界面并高亮该设施（支持拆除/移动）
      spr.on('pointerdown',()=>{ Core._focus=k; enterBuild(k); });
    }
  }

  /* M5-3 舱室：基地中央有墙矩形 + 出入口缓冲双门 + 三个回补交互点 */
  _buildCabin(){
    const scene=this;
    const cx=BASE_R, cy=BASE_R, halfW=STATION.w/2, halfH=STATION.h/2;
    scene.pods={};
    // 底板
    scene.add.rectangle(cx,cy,STATION.w,STATION.h,0x1c2a63,0.32).setDepth(2);
    // 顶部/左右墙体
    const wall=0x9b8cff, wa=0.85, th=12;
    scene.add.rectangle(cx, cy-halfH, STATION.w, th, wall, wa).setDepth(4);
    scene.add.rectangle(cx-halfW, cy, th, STATION.h, wall, wa).setDepth(4);
    scene.add.rectangle(cx+halfW, cy, th, STATION.h, wall, wa).setDepth(4);
    // 底部墙（出入口缺口）
    const segL=(STATION.w-STATION.doorW)/2;
    scene.add.rectangle(cx-halfW+segL/2, cy+halfH, segL, th, wall, wa).setDepth(4);
    scene.add.rectangle(cx+halfW-segL/2, cy+halfH, segL, th, wall, wa).setDepth(4);
    // 出入口缓冲双门（两段发光的门）
    const dW=STATION.doorW/2, dY=cy+halfH;
    scene.add.rectangle(cx-dW/2, dY, dW, 18, 0x58c4ff, 0.35).setDepth(4);
    scene.add.rectangle(cx+dW/2, dY, dW, 18, 0x58c4ff, 0.35).setDepth(4);
    scene.add.text(cx, dY+24, '▼ 入口（前后双门缓冲室）', {fontSize:'11px',color:'#a9b6e6',fontFamily:'inherit'}).setOrigin(0.5).setDepth(5);
    scene.add.text(cx, cy-halfH-16, '■ 应急舱 · 回氧/供水/供食/睡眠', {fontSize:'12px',color:'#cfd8ff',fontFamily:'inherit'}).setOrigin(0.5).setDepth(5);
    // 三个交互点（饮水机/食物合成机/休息舱）
    for(const key in STATION.pods){
      const p=STATION.pods[key], pos=podPos(key);
      const ring=scene.add.circle(pos.x,pos.y,26,0x58c4ff,0.14).setDepth(6);
      scene.add.text(pos.x,pos.y-6,p.emoji,{fontSize:'26px',fontFamily:'inherit'}).setOrigin(0.5).setDepth(7);
      scene.add.text(pos.x,pos.y+22,p.name,{fontSize:'11px',color:'#eaf0ff',fontFamily:'inherit'}).setOrigin(0.5).setDepth(7);
      scene.pods[key]={ x:pos.x, y:pos.y, key:key, name:p.name, emoji:p.emoji, tip:p.tip };
      scene.tweens.add({targets:ring, scale:0.85, yoyo:true, repeat:-1, duration:1100, ease:'Sine.inOut'});
    }
    scene.add.text(cx, dY+44, '(舱内靠近并按 空格 交互)', {fontSize:'11px',color:'#7a8cc9',fontFamily:'inherit'}).setOrigin(0.5).setDepth(5);
  }

  /* M1-4：切换"落点建造"态，渲染一个可跟随的投影像 */
  _placeGhost(k,w,h){
    const scene=this;
    if(scene._ghost){ scene._ghost.destroy(); scene._ghost=null; }
    const c=SimGrid.toWorld(0,2); // 初始落点（远离主舱一格）
    scene._ghost=scene.add.sprite(c.x,c.y, k+'Tex').setScale(1.6).setAlpha(0.6).setDepth(15);
    scene._ghost._w=w; scene._ghost._h=h; scene._ghost._k=k;
  }
  _moveGhostTo(wx,wy){
    const g=this._ghost; if(!g) return;
    const CELL=SimGrid.CELL;
    const cell=SimGrid.toCell(wx,wy);
    const c=SimGrid.toWorld(cell.gx, cell.gy);
    const w=g._w,h=g._h;
    // 是否可放置：格内全部空闲
    g.setData('valid', SimGrid.canPlace(cell.gx,cell.gy,w,h));
    g.setPosition(c.x+(w-1)*CELL/2, c.y+(h-1)*CELL/2);
    g.setTint(g.getData('valid')? 0xffffff : 0xff7a9c);
    g._cell=cell;
  }
  _dropGhost(){ const g=this._ghost; if(g) g.destroy(); this._ghost=null; }

  _buildResources(){
    const scene=this;
    scene.resPoints=[];
    const MAR=420, N=RES_DIRECT;
    for(let i=0;i<N;i++){
      const ang=i/N*Math.PI*2 + rand(-0.2,0.2);
      const r=rand(MAR,MAR+420);
      const x=BASE_R+Math.cos(ang)*r, y=BASE_R+Math.sin(ang)*r;
      const type=i%2===0?'metal':'organics';
      const spr=scene.add.image(x,y, type==='metal'?'ore':'organics');
      spr.setScale(1.8).setDepth(3);
      spr.setData('type',type).setData('amount',rand(GATHER.amountMin,GATHER.amountMax));
      spr.setInteractive({useHandCursor:true});
      spr.on('pointerdown',()=>gatherPoint(scene, spr));
      scene.resPoints.push(spr);
      scene.add.circle(x,y,type==='metal'?26:24,0x000000,0.2).setDepth(2);
    }
  }

  /* 机器人漫游（简单正弦游走） */
  _wanderRobots(dT){
    const scene=this, R=Core.robots;
    // 维持机器人对象数量
    while(this.robots.length<R){
      const r=scene.add.sprite(BASE_R+rand(-60,60), BASE_R+rand(-60,60), 'fectB');
      r.setScale(1.3).setDepth(18);
      r._tx=BASE_R+rand(-200,200); r._ty=BASE_R+rand(-200,200);
      this.robots.push(r);
    }
    while(this.robots.length>R){ const r=this.robots.pop(); r.destroy(); }
    for(const r of this.robots){
      // 朝目标缓慢移动，到达后换目标
      const dx=r._tx-r.x, dy=r._ty-r.y, dist=Math.hypot(dx,dy);
      if(dist<10){ r._tx=BASE_R+rand(-260,260); r._ty=BASE_R+rand(-260,260); }
      else{ const sp=70*dT; r.x+=dx/dist*sp; r.y+=dy/dist*sp; r.angle=Math.atan2(dy,dx)*180/Math.PI; }
    }
  }

  /* 探索无人机（M1-3）：巡航 → 扫描富集资源点 → 返航 → 冷却 */
  _updateDrone(dT){
    const scene=this, dr=Core.drone, spr=scene.droneSpr;
    if(!spr) return;
    // 冷却倒计时（不占用无人机，仅 HUD 显示用）
    if(dr.cd>0){
      dr.cd-=dT;
      if(dr.cd<=0) renderDroneBtn();
    }
    if(dr.state==='flying'){
      // 朝巡航目标点直线飞行，沿途扫描资源点
      const dx=dr.tx-spr.x, dy=dr.ty-spr.y, dist=Math.hypot(dx,dy);
      const sp=DRONE.speed*dT;
      if(dist<sp){
        spr.x=dr.tx; spr.y=dr.ty;
        // 到达后返航（回基地主舱）
        dr.state='backToBase'; dr.tx=BASE_R; dr.ty=BASE_R;
      }else{
        spr.x+=dx/dist*sp; spr.y+=dy/dist*sp;
        spr.angle=Math.atan2(dy,dx)*180/Math.PI;
        // 扫描：覆盖范围内且未富集过的资源点 → 标记（amount 提升）
        this._droneScan();
      }
    }else if(dr.state==='backToBase'){
      const dx=BASE_R-spr.x, dy=BASE_R-spr.y, dist=Math.hypot(dx,dy);
      const sp=DRONE.speed*1.5*dT;   // 返航略快
      if(dist<sp){
        spr.x=BASE_R; spr.y=BASE_R; spr.angle=0;
        // 返航反馈
        dr.state='idle'; dr.cd=DRONE.cooldownSec;
        spr.setVisible(false);
        toast(dr.found>0 ? `🛰 无人机返航，勘探到 ${dr.found} 处富集资源（采集量提升）` : '🛰 无人机返航，未发现额外资源');
        dr.found=0; dr.enriched.clear();
        renderDroneBtn();
      }else{
        spr.x+=dx/dist*sp; spr.y+=dy/dist*sp;
      }
    }
  }

  /* 无人机扫描：富集 scanRadius 内的未探索资源点（metal/organics amount 提升） */
  _droneScan(){
    const dr=Core.drone;
    const res=this.resPoints||[];
    for(const p of res){
      if(dr.enriched.has(p)) continue;
      const amt=p.getData('amount');
      if(amt===undefined||amt===null) continue;
      const d=Math.hypot(p.x-this.droneSpr.x, p.y-this.droneSpr.y);
      if(d<=DRONE.scanRadius){
        dr.enriched.add(p);
        p.setData('amount', amt*DRONE.enrichMult);
        dr.found++;
        renderDroneBtn();
      }
    }
  }
}

/* ============================================================
 * Phaser 场景配置（在场景类定义之后，避免 TDZ 提前访问）
 * ============================================================ */
const config = {
  type:Phaser.AUTO,
  parent:'app',
  backgroundColor:'#0a1233',
  width:window.innerWidth,
  height:window.innerHeight,
  scene:[BootScene, PlayScene],
  physics:{ default:'arcade', arcade:{ debug:false } },
};

/* ============================================================
 * 场景内辅助逻辑
 * ============================================================ */
function gravityFactor(){ return Math.max(0.35, 1/Core.planet.gravity); } // 高重力->疲劳累积慢

/* ---- M1-5 无线电力辅助 ---- */
let _powerWarnT=0;
/* ---- M1-6 无限仓库统一入口 ---- */
// 产物入库统一走 SimStorage（若加载）；否则直接累加。Energy/Fuel 有上限仍按旧逻辑
function storeAdd(key, amt){
  if(window.SimStorage) SimStorage.add(Core.resources, key, amt);
  else if(Core.resources[key]!==undefined) Core.resources[key]+=amt;
}
// 重建覆盖源：主基地原点 + 每座已建塔
function rebuildPowerSources(){
  if(!window.SimPower) return;
  SimPower.clear();
  SimPower.setOrigin(BASE_R, BASE_R);
  for(const k in Core.buildings){
    const b=Core.buildings[k];
    if(!b.built) continue;
    if(FACILITIES[k] && FACILITIES[k].powerTower){
      const c=SimGrid.toWorld(b.gx, b.gy);
      const rad=(FACILITIES[k].base.power.radius*LV_MULT_EFF*(b.level||1));
      SimPower.addTower(c.x+(b.w-1)*SimGrid.CELL/2, c.y+(b.h-1)*SimGrid.CELL/2, rad);
    }
  }
}
// 设施是否被无线电力覆盖（未建/主舱视为覆盖）
function facilityCovered(k){
  const b=Core.buildings[k];
  if(!b || !b.built) return true;
  if(FACILITIES[k] && FACILITIES[k].powerTower) return true; // 塔自身即电源
  if(!window.SimPower) return true;
  const c=SimGrid.toWorld(b.gx, b.gy);
  return SimPower.isCovered(c.x+(b.w-1)*SimGrid.CELL/2, c.y+(b.h-1)*SimGrid.CELL/2);
}
// 限频提示"超出无线范围"
function maybeWarnOutOfRange(){
  const now=performance.now();
  if(now-_powerWarnT>6000){ _powerWarnT=now; toast('⚠ 有设施超出无线电力范围，无法运行'); }
}

/* ---- M4-4 像素粒子爆发（克制化能量/资源微特效，纯 Phaser 轻量实现）---- */
// 在 (x,y) 爆发 n 个像素粒子，ADD 混合获得能量辉光观感，自动 tween 消亡回收
function pixelBurst(scene,x,y,opt){
  if(!scene || !scene.add) return;
  opt=opt||{};
  const n=opt.n||8, spread=opt.spread||70, up=opt.up!==false;
  const colors=opt.colors||[0x58c4ff,0x9bc6ff];
  for(let i=0;i<n;i++){
    const p=scene.add.image(x,y,'px')
      .setScale(rand(0.5,1.1)).setTint(colors[(Math.random()*colors.length)|0])
      .setBlendMode(Phaser.BlendModes.ADD)
      .setDepth(opt.depth!=null?opt.depth:30);
    const a=Math.random()*Math.PI*2, rad=rand(spread*0.3,spread);
    const vx=Math.cos(a)*rad, vy=Math.sin(a)*rad - (up? rand(40,110):0);
    scene.tweens.add({targets:p,x:p.x+vx,y:p.y+vy,alpha:0,scale:0.05,
      duration:rand(420,820),ease:'Quad.easeOut',onComplete:()=>p.destroy()});
  }
}
// 无线电力覆盖可视化：为每个覆盖源的辉光圈标定到位，呼吸式淡蓝光晕（M4-4 展示无线电网）
function syncPowerFx(scene, d){
  if(!window.SimPower || !scene._pwr) return;
  const srcs=SimPower.coverage;
  while(scene._pwr.length<srcs.length){
    scene._pwr.push(scene.add.image(0,0,'glowTex')
      .setBlendMode(Phaser.BlendModes.ADD).setAlpha(0.09).setDepth(1));
  }
  while(scene._pwr.length>srcs.length){ const g=scene._pwr.pop(); g.destroy(); }
  const t=Core.time;
  for(let i=0;i<srcs.length;i++){
    const s=srcs[i], g=scene._pwr[i];
    g.setPosition(s.x,s.y);
    g.setScale(clamp(s.r||300,30,460)/32);                    // glowTex 半径=32
    g.setAlpha(0.06 + 0.045*Math.sin(t*0.7 + i*1.9));          // 呼吸
    g.setVisible(true);
  }
}

function clampVitals(){
  for(const k in VITALS_DEF){
    const d=VITALS_DEF[k];
    Core.vitals[k]=clamp(Core.vitals[k],0,d.max);
  }
  Core.resources.energy=clamp(Core.resources.energy,0,5000);
  Core.resources.fuel=clamp(Core.resources.fuel,0,1000);
}

// 点击资源点采集（M1-2：须走近资源点；采集耗体能=疲劳上升，回基地可恢复）
// M3-3：接入特色资源系数 spec.metal/organics 差异化产出
function gatherPoint(scene, spr){
  // 距离校验：只有宇航员靠近到 GATHER.range 内才可采收，体现"前期徒手求生的艰难"
  const px=scene.player.x, py=scene.player.y;
  if(Math.hypot(px-spr.x, py-spr.y) > GATHER.range){
    toast('⚠ 距离太远，走近资源点再采集');
    return;
  }
  const type=spr.getData('type'), rawAmt=spr.getData('amount');
  // M3-3：特色系数加成（金属 × spec.metal，有机物 × spec.organics）
  const specK = type==='metal' ? 'metal' : 'organics';
  const amt = rawAmt * planetSpec(specK);
  storeAdd(type==='metal'?'metal':'organics', amt);   // M1-6 无限仓库入库
  // 体能消耗（疲劳值上升）
  Core.vitals.fatigue=clamp(Core.vitals.fatigue+GATHER.fatigueCost, 0, VITALS_DEF.fatigue.max);
  // M3-5：引导目标：手动采集标记
  Core.everGathered = true;
  toast(`采集到 ${type==='metal'?'金属':'有机物'} ${amt.toFixed(0)} kg`);
  // M5-3：采集后进入"劳作"状态几秒，水分/饱食按×2 消耗
  if(scene && scene.add) scene._gatherWorkT = 6;
  // M4-4：采集瞬间像素粒子升腾（金属银蓝 / 有机物草绿）
  pixelBurst(scene, spr.x, spr.y, {
    n:10,
    colors: type==='metal' ? [0xd8e2ff,0x9bc6ff] : [0x9befb6,0x6fe0a8],
    up:true, spread:82, depth:10 });
  // 重新生成（采集量来自数据层）
  spr.setData('amount',rand(GATHER.amountMin,GATHER.amountMax));
}

/* ---------- DOM 包装 ---------- */

// ============================================================
//  界面控制
// ============================================================
function hudShow(){ $('hud').classList.remove('hidden'); }
function hudHide(){ $('hud').classList.add('hidden'); }

// 宇航员主属性（M5-3 面板四项）
const PANEL_KEYS=['oxygen','water','food','fatigue'];
function buildAstroDom(){
  const box=$('astroContent'); if(!box) return; box.innerHTML='';
  for(const k of PANEL_KEYS){
    const d=VITALS_DEF[k];
    const row=document.createElement('div'); row.className='astro-row'; row.dataset.k=k;
    row.innerHTML=`<span class="lbl">${d.label}</span>
      <div class="astro-bar"><i style="background:${d.color}"></i></div>
      <span class="val"></span>`;
    box.appendChild(row);
  }
}
function renderHudStats(){
  if(!$('astroContent').children.length) buildAstroDom();
  for(const k of PANEL_KEYS){
    const d=VITALS_DEF[k], row=$('astroContent').querySelector(`[data-k="${k}"]`);
    if(!row) continue;
    const val=Core.vitals[k]||0;
    row.querySelector('.val').textContent=val.toFixed(0)+'%';
    const fill=row.querySelector('.astro-bar i');
    fill.style.width=clamp(val,0,100)+'%';
    let color=d.color;
    if(d.mode==='min' && val<d.max*0.25) color='var(--danger)';
    else if(d.mode==='min' && val<d.max*0.5) color='var(--warn)';
    if(d.mode==='max' && val>d.max*0.75) color='var(--danger)';
    else if(d.mode==='max' && val>d.max*0.5) color='var(--warn)';
    fill.style.background=color;
    const dangerTh=(d.mode==='max')? d.max*0.75 : d.max*0.25;
    row.classList.toggle('crit', Core.running && ((d.mode==='max')? val>dangerTh : val<dangerTh));
  }
  // 次级（温度/舒适/精神）
  const v=Core.vitals;
  $('astroSub').textContent=`温度 ${(v.temperature||0).toFixed(0)}° · 舒适 ${(v.comfort||0).toFixed(0)}% · 精神 ${(v.mental||0).toFixed(0)}%`;
  // 当前行星 / 时间（挂在宇航员面板下方）
  const w=weatherObs();
  $('astroMeta').innerHTML=`🪐 ${Core.planet?Core.planet.name:'—'} · 第${Core.day}天 · ${phaseIcon()}${phaseNameNow()}`+(w?` · ${w.name}`:'');
}

function statHelp(k){
  const tips={
    oxygen:'氧气：在舱室/基地内自动回满，出舱后缓慢消耗。耗尽会窒息。',
    water:'水分：一直消耗，行走/采集更快。在舱内【饮水机】喝水恢复（消耗仓库水）。',
    food:'饱食度：一直消耗，行走/采集更快。在舱内【食物合成机】进食恢复（消耗有机物）。',
    fatigue:'疲劳：恒速上升。在舱内床上睡眠（游戏内8小时）即可清空。',
  };
  toast(tips[k]||'');
}

let toastTimer;
function toast(msg,color){
  const box=$('toast'); const el=document.createElement('div');
  el.className='toast-msg'; if(color) el.style.borderColor=color;
  el.textContent=msg; box.appendChild(el);
  setTimeout(()=>{ el.style.transition='opacity .4s'; el.style.opacity='0'; setTimeout(()=>el.remove(),400); },2600);
}

/* ---------- 资源顶栏（建造/地图界面） ---------- */
function renderBuildResTop(){
  const r=Core.resources;
  $('buildResTop').innerHTML=`
    <span>🟤 <b>${fmt(r.metal,0)}</b> kg</span>
    <span>🌿 <b>${fmt(r.organics,0)}</b> kg</span>
    <span>⚡ <b>${fmt(r.energy)}</b> kWh</span>
    <span>⛽ <b>${Math.floor(r.fuel)}</b> kg</span>
    <span>🗓 <b>第 ${Core.day} 天</b> · ${phaseIcon()}${phaseNameNow()}</span>`;
}

// M5-3 资源显示（直角框，不显示容量——仓库无限）
const RES_KEYS=[
  ['metal','🟤','金属'],['organics','🌿','有机物'],['water','💧','水'],
  ['oxygen','🫁','氧'],['food','🍖','食物'],['energy','⚡','能量'],['fuel','⛽','燃料'],
];
function renderHudResources(){
  const box=$('resContent'); if(!box) return;
  if(!box.children.length){
    for(const [k,em,lb] of RES_KEYS){
      const row=document.createElement('div'); row.className='res-line'; row.dataset.r=k;
      row.innerHTML=`<span>${em} ${lb}</span><b></b>`;
      box.appendChild(row);
    }
  }
  for(const [k,em,lb] of RES_KEYS){
    const row=box.querySelector(`[data-r="${k}"]`); if(!row) continue;
    const v=Core.resources[k]||0;
    row.querySelector('b').textContent = fmt(v,0);
  }
}

/* ---------- 建造界面 ---------- */
function enterBuild(focusKey){
  hudHide(); $('buildScreen').classList.remove('hidden');
  renderBuildResTop(); renderBuildList(focusKey);
}
function exitBuild(){
  $('buildScreen').classList.add('hidden'); hudShow();
}

/* ---------- 无限仓库界面（M1-6） ---------- */
// 仓库展示的资源（含单位与图标），来自 STOCK_DEF 类似表，但用本游戏 Core.resources 键
const STORAGE_VIEW=[
  {k:'metal',    icon:'🟤', label:'金属',   unit:'kg'},
  {k:'organics', icon:'🌿', label:'有机物', unit:'kg'},
  {k:'water',    icon:'💧', label:'水分',   unit:'kg'},
  {k:'oxygen',   icon:'🫁', label:'氧气',   unit:'kg'},
  {k:'food',     icon:'🌾', label:'食物',   unit:'kJ'},
  {k:'fuel',     icon:'⛽', label:'燃料',   unit:'kg'},
  {k:'energy',   icon:'⚡', label:'能量',   unit:'kWh'},
  {k:'silicon',  icon:'💠', label:'硅岩',   unit:'kg'},
  {k:'siliconFuel', icon:'🔥', label:'硅岩燃料', unit:'kg'},
];
function enterStorage(){
  hudHide(); $('storageScreen').classList.remove('hidden');
  renderStorage();
}
function exitStorage(){
  $('storageScreen').classList.add('hidden'); hudShow();
}
function renderStorage(){
  const body=$('storageBody'); body.innerHTML='';
  for(const s of STORAGE_VIEW){
    const v=Core.resources[s.k]||0;
    const card=document.createElement('div');
    card.className='facility-card';
    card.innerHTML=`<div class="facility-name"><span style="font-size:22px">${s.icon}</span>
      ${s.label}<span class="facility-lv">∞ 无限</span></div>
      <div class="facility-desc" style="font-size:20px;font-weight:800;color:#fff">${fmt(v,0)} <span style="font-size:12px;color:var(--ink-dim)">${s.unit}</span></div>`;
    body.appendChild(card);
  }
}

function renderBuildList(focus){
  const body=$('buildBody'); body.innerHTML='';
  // 落点模式提示条（M1-4）
  if(Core._placing){
    const p=Core._placing;
    const tip=document.createElement('div');
    tip.className='facility-card';
    tip.style.borderColor='var(--accent)';
    tip.innerHTML=`<div class="facility-name" style="color:var(--accent)">🟦 正在选点建造：${FACILITIES[p.k].name}</div>
      <div class="facility-desc">回到基地网格，用鼠标对准空位，<b style="color:#fff">空格 / 点击</b> 落座；<b style="color:#fff">Esc</b> 取消。</div>`;
    body.appendChild(tip);
  }
  for(const k in FACILITIES){
    const f=FACILITIES[k]; const lvl=Core.lvl(k);
    const card=document.createElement('div');
    card.className='facility-card';
    card.style.borderColor = focus===k ? 'var(--accent)' : 'var(--line)';
    // 成本计算（下一级）
    const nextLv=lvl+1, mult=Math.pow(LV_MULT_COST, lvl);
    const cost={};
    for(const c in f.base.cost){ cost[c]=Math.ceil(f.base.cost[c]*mult); }
    let html=`
      <div class="facility-name"><span class="facility-icon">${f.icon}</span>
        ${f.name}<span class="facility-lv">${lvl?('Lv.'+lvl+' / '+MAX_LEVEL):'未建造'}</span></div>
      <div class="facility-desc">${f.desc}</div>
      <div class="facility-stats">${facilityStatsLine(k,lvl)}</div>`;
    const affordable = Object.keys(cost).every(c=>Core.resources[c]>=cost[c]);
    const maxed = lvl>=MAX_LEVEL;
    let btn='';
    if(!maxed || lvl>0){
      const costHtml=Object.entries(cost).map(([c,v])=>`<span class="chip ${Core.resources[c]>=v?'':'no'}">${resIcon(c)} ${Math.floor(v)} ${resUnit(c)}</span>`).join('');
      btn=`<div class="facility-actions">
        <button class="panel-btn ${affordable?'':'soft'}" data-k="${k}" ${affordable?'':'disabled'}>${lvl?('升级 → Lv.'+nextLv):('建造（选点落座）')}</button>
        ${lvl>0?`<button class="panel-btn soft" data-demolish="${k}">🗑 拆除</button>`:''}
      </div>
      <div class="cost" style="margin-top:8px">${costHtml}</div>`;
    }else{
      btn=`<div class="facility-actions"><button class="panel-btn soft" disabled>已达最高等级</button></div>`;
    }
    html+=btn;
    card.innerHTML=html;
    body.appendChild(card);
  }
  // 绑定建造/升级
  body.querySelectorAll('[data-k]').forEach(btn=>{
    btn.addEventListener('click',()=>{
      buildOrUpgrade(btn.dataset.k);
      renderBuildResTop(); renderBuildList(Core._focus);
    });
  });
  // 绑定拆除（M1-4）
  body.querySelectorAll('[data-demolish]').forEach(btn=>{
    btn.addEventListener('click',(e)=>{
      e.stopPropagation();
      demolishFacility(btn.dataset.demolish);
      renderBuildResTop(); renderBuildList(Core._focus);
    });
  });
}
function resIcon(c){ return {metal:'🟤',organics:'🌿',energy:'⚡',fuel:'⛽',water:'💧',oxygen:'🫁',silicon:'💠',siliconFuel:'🔥'}[c]||c; }
function resUnit(c){ return {metal:'kg',organics:'kg',fuel:'kg',water:'kg',oxygen:'kg',energy:'kWh',silicon:'kg',siliconFuel:'kg'}[c]||''; }

function facilityStatsLine(k,lvl){
  const f=FACILITIES[k]; if(!lvl) return f.rateLabel? `（尚未建造，构建后可持续产出）`: '';
  const e=Core.eff(k); const lines=[];
  if(e.energy!==undefined) lines.push(`⚡ 发电 ${e.energy} kWh/天`);
  if(e.water!==undefined) lines.push(`💧 产水 ${e.water} kg/天`);
  if(e.oxygen!==undefined) lines.push(`🫁 产氧 ${e.oxygen} kg/天`);
  if(e.food!==undefined) lines.push(`🌾 产能 ${e.food} kJ/天`);
  if(e.silicon!==undefined) lines.push(`💠 产硅岩 ${e.silicon} kg/天（星门点火燃料前驱）`);
  if(e.robots!==undefined){
    const rich=(Core.planet&&Core.planet.richness)||1;
    const enCount=((Core.drone&&Core.drone.enriched)?Core.drone.enriched.size:0);
    const bonus=clamp(1+enCount*ROBOT_BONUS.perEnriched,1,ROBOT_BONUS.maxMult);
    const liveTag = facilityCovered('robot')?'⚡':'🔌断电';
    // M3-3：特色加成系数 spec.metal/organics 展示
    const sR=planetSpec('metal'), sO=planetSpec('organics');
    const specTag = (sR!==1||sO!==1) ? ` · 特色🟤×${sR.toFixed(1)} 🌿×${sO.toFixed(1)}` : '';
    const metalDay=(ROBOT_GATHER.metal*Core.robots*rich*bonus*sR).toFixed(0);
    const orgDay=(ROBOT_GATHER.organics*Core.robots*rich*bonus*sO).toFixed(0);
    lines.push(`🤖 无人采集机 ${Core.robots} 台｜${liveTag}｜🟤${metalDay}/🌿${orgDay} kg/天（富集点${enCount}，加成×${bonus.toFixed(1)}${specTag}）`);
  }
  if(f.powerTower) lines.push(`📡 覆盖半径 +${(f.base.power.radius*LV_MULT_EFF*lvl).toFixed(0)} px`);
  if(f.needEnergy) lines.push(`⚠ 耗能 ${(f.needEnergy*LV_MULT_EFF*lvl).toFixed(1)} kWh/天`);
  if(f.needWater) lines.push(`⚠ 耗水 ${(f.needWater*LV_MULT_EFF*lvl).toFixed(1)} kg/天`);
  return lines.map(L=>`<div>${L}</div>`).join('');
}

function buildOrUpgrade(k){
  const lvl=Core.lvl(k);
  if(lvl>=MAX_LEVEL){ toast('已达最高等级'); return; }
  // 未建设施 → 需要先选点落座（M1-4）
  if(lvl===0){ requestPlace(k); return; }
  // 已建 → 原地升级
  const b=Core.buildings[k]; if(!b || b.gx===undefined || b.gy===undefined){ toast('设施坐标缺失'); return; }
  const mult=Math.pow(LV_MULT_COST, lvl), f=FACILITIES[k];
  const cost={}; for(const c in f.base.cost){ cost[c]=Math.ceil(f.base.cost[c]*mult); }
  for(const c in cost){ if(Core.resources[c]<cost[c]){ toast(`资源不足：缺少 ${resIcon(c)} ${Math.floor(cost[c])} ${resUnit(c)}`); return; } }
  for(const c in cost){ Core.resources[c]-=cost[c]; }
  b.level++;
  if(k==='robot'){ Core.robots=Core.robots<ROBOT_MAX? Core.robots+1 : ROBOT_MAX; }
  toast(`⬆️ ${FACILITIES[k].name} 升级至 Lv.${b.level}`);
}

/* ---- M1-4 落点建造 / 移动 / 拆除 ---- */
// 请求把设施 k 落座到网格（进入放置模式，空格确认）
function requestPlace(k){
  const f=FACILITIES[k];
  const w=(f.grid&&f.grid.w)||1, h=(f.grid&&f.grid.h)||1;
  // 校验材料（建造首级成本）
  const cost={}; for(const c in f.base.cost){ cost[c]=Math.ceil(f.base.cost[c]); }
  for(const c in cost){ if(Core.resources[c]<cost[c]){ toast(`资源不足：${resIcon(c)} ${Math.floor(cost[c])} ${resUnit(c)}`); return; } }
  hudHide(); $('buildScreen').classList.add('hidden');
  const scene=game.scene.getScene('Play');
  scene._placeGhost(k,w,h);
  Core._placing={ k, w, h, cost };
  toast('🟦 移动鼠标对准空位，空格/点击落座（Esc 取消）');
}
// 确认落座（当前 ghost 格 → 校验 → 扣材料 → 占地 → 渲染）
function confirmPlace(){
  const st=Core._placing, g=(game.scene.getScene('Play'))._ghost;
  if(!st||!g) return;
  const cell=g._cell;
  if(!SimGrid.canPlace(cell.gx, cell.gy, st.w, st.h)){ toast('⚠ 该位置已被占用或超出范围'); return; }
  for(const c in st.cost){ Core.resources[c]-=st.cost[c]; }
  Core.buildings[st.k]={ level:1, built:true, gx:cell.gx, gy:cell.gy, w:st.w, h:st.h, placed:true };
  SimGrid.place(st.k, cell.gx, cell.gy, st.w, st.h);
  if(st.k==='robot'){ Core.robots=Math.min(Core.robots+1, ROBOT_MAX); }
  cancelPlaceHook(true);
  toast(`🔨 ${FACILITIES[st.k].name} 已落座 (${cell.gx},${cell.gy})`);
  // M4-4：落座成功像素粒子庆祝（清爽草绿）
  try{
    const sc=game.scene.getScene('Play');
    const c=SimGrid.toWorld(cell.gx,cell.gy);
    pixelBurst(sc, c.x+(st.w-1)*SimGrid.CELL/2, c.y+(st.h-1)*SimGrid.CELL/2,
      { n:12, colors:[0x6fe0a8,0x9befb6,0xffffff], up:true, spread:90, depth:30 });
  }catch(e){}
  refreshPlayRender();
}
// 结束放置模式（null=确认落座；false=取消）
let _cancelHook=null;
function cancelPlaceHook(confirmed){
  Core._placing=null;
  const scene=game.scene.getScene('Play');
  if(scene._ghost){ scene._dropGhost(); }
  hudShow();
  if(!confirmed) renderBuildList(''); 
}
// 拆除：返还 60% 材料，释放网格
function demolishFacility(k){
  const b=Core.buildings[k]; if(!b||!b.built) return;
  SimGrid.remove(k, b.gx, b.gy, b.w||1, b.h||1);
  const f=FACILITIES[k], lvl=Core.lvl(k);
  const refund={};
  // 返还各级建造成本的 60%（累计）
  for(let L=0;L<lvl;L++){
    const m=Math.pow(LV_MULT_COST, L);
    for(const c in f.base.cost){
      const v=Math.ceil(f.base.cost[c]*m);
      refund[c]=(refund[c]||0)+Math.floor(v*0.6);
    }
    if(k==='robot' && L===0){ Core.robots=Math.max(Core.robots-1,3); } // 保留初始3台
  }
  for(const c in refund){ Core.resources[c]=(Core.resources[c]||0)+refund[c]; }
  delete Core.buildings[k];
  toast(`🗑 ${f.name} 已拆除，返还部分材料`);
  refreshPlayRender();
}
// 落座/拆除/移动后重刷一次世界（重建场景保持精灵一致）
function refreshPlayRender(){
  if(!game) return;
  const scene=game.scene.getScene('Play');
  if(!scene||!scene.facilities) return;
  // 简单方式：销毁场景内全部设施精灵对象再按 buildings 重建（避免全场景重建影响玩家/相机）
  for(const k in scene.facilities){ scene.facilities[k].destroy(); }
  scene.facilities={};
  // 复用 _buildBase 的设施渲染（重建网格+设施太重型，直接手动挂）
  for(const k in Core.buildings){
    const b=Core.buildings[k]; if(!b.built) continue;
    const f=FACILITIES[k];
    const w=b.w||1,h=b.h||1;
    const c=SimGrid.toWorld(b.gx,b.gy);
    const spr=scene.add.sprite(c.x+(w-1)*SimGrid.CELL/2, c.y+(h-1)*SimGrid.CELL/2, k+'Tex');
    spr.setScale(1.6).setDepth(5); spr.setInteractive({useHandCursor:true});
    scene.facilities[k]=spr;
    spr.on('pointerdown',()=>{ Core._focus=k; enterBuild(k); });
  }
  renderBuildResTop();
}

/* ---------- 星系地图 ---------- */
let mapCtx=null, mapW=0, mapH=0, selPi=0, trailLayer=null;
function enterMap(){
  hudHide(); $('mapScreen').classList.remove('hidden');
  mapW=$('mapCanvas').clientWidth||($('mapCanvas').parentElement.clientWidth||800);
  mapH=$('mapCanvas').parentElement.clientHeight||500;
  $('mapCanvas').style.width=mapW+'px'; $('mapCanvas').style.height=mapH+'px';
  selPi = Core.planets.findIndex(p=>p.name===Core.planet.name);
  initMapCanvas();
  // M3-4：渲染星系四维信息条（恒星/行星数/密度/大小）
  renderGalaxyDimBar();
  renderMap();
}
function exitMap(){ $('mapScreen').classList.add('hidden'); hudShow(); }

function initMapCanvas(){
  const cv=$('mapCanvas'); cv.innerHTML='';
  if(cv._cv){ cv._cv.remove(); }
  const c=document.createElement('canvas'); cv.appendChild(c);
  c.width=mapW; c.height=mapH; c.style.width=mapW+'px'; c.style.height=mapH+'px';
  mapCtx=c.getContext('2d');
  cv._cv=c;
  // 点击选星球
  c.addEventListener('click',(e)=>{
    const rect=c.getBoundingClientRect();
    const px=e.clientX-rect.left, py=e.clientY-rect.top;
    const cx=mapW/2, cy=mapH/2, R=Math.min(mapW,mapH)/2.6;
    const N=Core.planets.length;
    for(let i=0;i<N;i++){
      const x=cx+Math.cos(i/N*Math.PI*2-Math.PI/2)*R;
      const y=cy+Math.sin(i/N*Math.PI*2-Math.PI/2)*R;
      if(Math.hypot(px-x,py-y)<34){ selPi=i; renderMap(); return; }
    }
  });
}

function renderMap(){
  const ctx=mapCtx; ctx.clearRect(0,0,mapW,mapH);
  const cx=mapW/2, cy=mapH/2, R=Math.min(mapW,mapH)/2.6;
  // 背景星尘
  ctx.fillStyle='rgba(88,196,255,0.05)';
  for(let i=0;i<80;i++){ const x=(i*173)%mapW, y=(i*97)%mapH; ctx.beginPath(); ctx.arc(x,y,1.5,0,7); ctx.fill(); }
  // M2-4 中心恒星
  if(Core.star){
    ctx.beginPath(); ctx.arc(cx,cy,16,0,7);
    ctx.fillStyle='rgba(255,210,80,0.3)'; ctx.fill();
    ctx.beginPath(); ctx.arc(cx,cy,9,0,7);
    ctx.fillStyle='rgba(255,230,120,0.9)'; ctx.fill();
    ctx.fillStyle='rgba(255,220,100,0.6)'; ctx.font='10px sans-serif'; ctx.textAlign='center';
    ctx.fillText(Core.star.emoji+' '+Core.star.name, cx, cy-22);
  }
  // 轨道环
  ctx.strokeStyle='rgba(88,196,255,0.15)'; ctx.lineWidth=1;
  ctx.beginPath(); ctx.arc(cx,cy,R,0,7); ctx.stroke();
  // 星球坐标
  const N=Core.planets.length;
  const pts=Core.planets.map((p,i)=>({ x:cx+Math.cos(i/N*Math.PI*2-Math.PI/2)*R, y:cy+Math.sin(i/N*Math.PI*2-Math.PI/2)*R }));
  // 访问轨迹线（按数组顺序，仅连接已访问）
  const visitedIdx=Core.planets.map((p,i)=>Core.visitedPlanets.has(p.name)?i:-1).filter(i=>i>=0);
  if(visitedIdx.length>=2){
    ctx.strokeStyle='rgba(126,232,255,0.4)'; ctx.lineWidth=2;
    ctx.beginPath(); ctx.moveTo(pts[visitedIdx[0]].x,pts[visitedIdx[0]].y);
    for(let k=1;k<visitedIdx.length;k++) ctx.lineTo(pts[visitedIdx[k]].x,pts[visitedIdx[k]].y);
    ctx.stroke();
  }
  // 绘制每颗星球
  pts.forEach((p,i)=>{
    const pl=Core.planets[i];
    const isCur=pl.name===Core.planet.name;
    const unlocked = planetUnlocked(pl);
    const rad=isCur?27:20;
    // 外圈光晕（未解锁星：偏红灰/暗）
    ctx.beginPath(); ctx.arc(p.x,p.y,rad*1.5,0,7);
    ctx.fillStyle= !unlocked ? 'rgba(255,110,140,0.18)'
                  : (isCur?'rgba(126,232,255,0.28)':'rgba(126,232,255,0.08)');
    ctx.fill();
    // 星体
    ctx.beginPath(); ctx.arc(p.x,p.y,rad,0,7);
    ctx.fillStyle=CSScolor(pl.color);
    if(!unlocked) ctx.globalAlpha = 0.45;   // 未解锁星：半透明灰暗
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.lineWidth=isCur?3:1.5;
    ctx.strokeStyle= !unlocked ? 'rgba(255,120,150,0.7)'
                  : (isCur?'#fff':'rgba(255,255,255,0.4)');
    ctx.stroke();
    // 选中光圈
    if(selPi===i){ ctx.beginPath(); ctx.arc(p.x,p.y,rad+5,0,7); ctx.lineWidth=2; ctx.strokeStyle='#7ce0ff'; ctx.stroke(); }
    // 未解锁星：🔒 浮在星体上
    if(!unlocked){
      ctx.fillStyle='#fff'; ctx.font='16px sans-serif'; ctx.textAlign='center';
      ctx.fillText('🔒', p.x, p.y+6);
    }
    // 未访问/已访问标记（仅解锁星显示，未解锁不显示✻，避免混淆）
    else if(!Core.visitedPlanets.has(pl.name)){
      ctx.fillStyle='rgba(255,255,255,0.85)'; ctx.font='11px sans-serif'; ctx.textAlign='center';
      ctx.fillText('✻',p.x,p.y-6);
    }
    // 名称
    ctx.fillStyle= !unlocked ? '#ff9cb1' : (isCur?'#fff':'#a9b6e6');
    ctx.font=isCur?'bold 13px sans-serif':'12px sans-serif'; ctx.textAlign='center';
    ctx.fillText(pl.emoji+' '+pl.name, p.x, p.y+rad+18);
  });
  // 当前选中信息（绘制在画布左上角）
  drawMapInfo();
  $('#mapEnergy').textContent=fmt(Core.resources.energy,1);
  $('#mapFuel').textContent=Math.floor(Core.resources.fuel);
  const cur=Core.planets[selPi];
  $('#mapCur').textContent=cur?cur.name:(Core.planet.name||'—');
  // M5-3 气态巨行星：按钮改为"环绕采集"
  const selGas=Core.planets[selPi];
  $('#btnTravel').textContent = (selGas && !planetLandable(selGas)) ? '🛰 环绕采集氢气燃料' : '🚀 跃迁至选中星球';
}
function CSScolor(c){ const h=c>>16&255, m=c>>8&255, l=c&255; return `rgb(${h},${m},${l})`; }

function drawMapInfo(){ // 在画布左上角绘制选中星球概况
  const ctx=mapCtx, p=Core.planets[selPi]; if(!p) return;
  const x=14, y=14, w=Math.min(240,mapW-28);
  // M3-5：若未解锁，卡片底部增加门槛提示条高度
  const unlocked = planetUnlocked(p);
  const cardH = 190;
  // 底板
  ctx.fillStyle='rgba(11,18,50,0.82)';
  ctx.beginPath(); ctx.roundRect?ctx.roundRect(x,y,w,cardH,14):ctx.rect(x,y,w,cardH); ctx.fill();
  ctx.strokeStyle= unlocked ? 'rgba(74,91,191,0.6)' : 'rgba(255,94,128,0.7)';
  ctx.lineWidth=1; ctx.stroke();
  ctx.fillStyle='#fff'; ctx.font='14px sans-serif'; ctx.textAlign='left';
  ctx.fillText(`${p.emoji} ${p.name}`, x+12, y+24);
  ctx.fillStyle= unlocked ? (p.name===Core.planet.name?'#7ce0ff':'#a9b6e6') : '#ff7a9c';
  ctx.font='11px sans-serif';
  ctx.fillText(p.name===Core.planet.name?'● 当前所在':(unlocked?'✻ 可跃迁前往':'🔒 未解锁'), x+12, y+42);
  const rows=[['光照',p.solar],['重力',p.gravity/2],['富饶',p.richness],['大气',p.atmosphere]];
  const colr=['#58c4ff','#9b8cff','#6fe0a8','#ffce6b'];
  rows.forEach((r,i)=>{
    const yy=y+58+i*20;
    ctx.fillStyle='#a9b6e6'; ctx.font='11px sans-serif';
    ctx.fillText(r[0], x+12, yy);
    ctx.fillStyle='rgba(255,255,255,0.14)'; ctx.fillRect(x+52, yy-5, w-66, 6);
    ctx.fillStyle=colr[i]; ctx.fillRect(x+52, yy-5, (w-66)*clamp(r[1],0,1), 6);
    ctx.fillStyle='#fff'; ctx.textAlign='right';
    ctx.fillText(r[1]===p.gravity?(p.gravity.toFixed(1)+'g'):Math.round(r[1]*100)+'%', x+w-12, yy);
    ctx.textAlign='left';
  });
  // 描述换行(最多两行)
  ctx.fillStyle='#c6d0f0'; ctx.font='10px sans-serif';
  wrapText(ctx, p.desc, x+12, y+148, w-24, 14);
  // M3-3：特色资源 emoji 徽章
  const badges = planetSpecBadges(p);
  if(badges.length){
    ctx.font='11px sans-serif';
    let bx = x+12;
    badges.forEach(b=>{
      ctx.fillStyle='rgba(255,255,255,0.08)';
      ctx.fillRect(bx, y+130, 36, 14);
      ctx.fillStyle='#fff';
      ctx.fillText(b.emoji+Math.round(b.mult*100)+'%', bx+2, y+141);
      bx += 40;
    });
  }
  // M3-5：门槛提示条（卡片顶部下方追加一行）
  const u = p.unlock, L = (u && UNLOCK_LABEL && UNLOCK_LABEL[u.type]) ? UNLOCK_LABEL[u.type] : null;
  if(L && u && u.type!=='none'){
    ctx.font='10px sans-serif';
    const hint = planetUnlockHint(p);
    ctx.fillStyle = unlocked ? 'rgba(111,224,168,0.14)' : 'rgba(255,100,120,0.14)';
    ctx.fillRect(x+12, y+cardH-22, w-24, 18);
    ctx.fillStyle = unlocked ? '#6fe0a8' : '#ff7a9c';
    ctx.fillText(`${L.emoji} ${unlocked?'✔ 已解锁':'🔒 '+L.name+' '+u.level+'级'} · ${hint}`, x+18, y+cardH-9);
  }
  // M2-4 恒星信息与燃料系数（底部追加，因卡片加高后下移）
  if(Core.star){
    const tc=travelCost(p);
    ctx.fillStyle='#ffd43b'; ctx.font='10px sans-serif';
    ctx.fillText(`恒星 ${Core.star.emoji}${Core.star.name} M=${Core.star.mass}☉ 燃料系数×${tc.starFuelFactor.toFixed(2)}`, x+12, y+cardH+4);
  }
}

function wrapText(ctx,text,x,y,maxW,lh){
  let line='', yy=y;
  for(const ch of text){
    const t=line+ch;
    if(ctx.measureText(t).width>maxW){ ctx.fillText(line,x,yy); line=ch; yy+=lh; if(yy-y>24) return; }
    else line=t;
  }
  if(line) ctx.fillText(line,x,yy);
}

// 跃迁费用（M2-4：燃料接入宿恒星 M^(-1/4) 系数）
function travelCost(p){
  const base=TRAVEL_COST.base + Math.round(p.richness*TRAVEL_COST.richnessMult);
  // 真实 B 口径：starFuelFactor = starMass^(-1/4)，矮恒星更费燃料
  const starMass = (Core.star && Core.star.mass) || 1.0;
  const starFuelFactor = Math.pow(starMass, -0.25);
  return {
    fuel: Math.round(TRAVEL_COST.gravityFuel * p.gravity * starFuelFactor),
    energy: base,
    starFuelFactor: starFuelFactor,  // 供 UI 展示
  };
}

/* ---------- M4-2 星门终局系统 ---------- */
const STARMAP_CFG = _cfg("balance", d=>d.starmap) || { stages:[], fuelRecipe:null, winDelay:1600 };
const STARMAP_STAGES = (STARMAP_CFG.stages || []).map((s,i)=>({...s, idx:i}));

// 能否支付一组资源花费（跨无限仓库读当前 Core.resources）
function canPay(cost){
  for(const k in cost){ if((Core.resources[k]||0) < cost[k]) return false; }
  return true;
}
// 扣除一组资源花费（调用前应先 canPay 校验）
function payCost(cost){
  for(const k in cost){
    if(Core.resources[k]!==undefined) Core.resources[k] -= cost[k];
    else Core.resources[k] = -cost[k]; // 安全兜底
  }
}
// 硅岩燃料合成：5 硅岩 + 40 能量 → 1 硅岩燃料
function starmapSynthFuel(){
  const rec=STARMAP_CFG.fuelRecipe; if(!rec) return;
  if(!canPay({ silicon:rec.silicon, energy:rec.energy })) { toast('⚠ 硅岩/能量不足，无法合成硅岩燃料'); return; }
  payCost({ silicon:rec.silicon, energy:rec.energy });
  storeAdd('siliconFuel', rec.siliconFuel);
  toast(`🔥 合成硅岩燃料 +${rec.siliconFuel} kg`);
  renderStarmap();
}
// 推进星门阶段：index = 当前待建设的阶段下标（0/1/2）
function starmapAdvance(idx){
  const sg=STARMAP_STAGES[idx]; if(!sg) return;
  if(!canPay(sg.cost)) { toast('⚠ 资源不足，无法推进该阶段'); renderStarmap(); return; }
  payCost(sg.cost);
  Core.starmap.stage=idx;                     // 完成该阶段
  toast(`✦ 星门「${sg.name}」建成！`);
  if(sg.reward && sg.reward.win && !Core.starmap.finished){
    Core.starmap.finished=true;
    Core.won=true;
    setTimeout(()=>showEnd('win'), (STARMAP_CFG.winDelay||1600));
  }
  renderStarmap();
}
function enterStarmap(){
  hudHide(); $('starmapScreen').classList.remove('hidden');
  renderStarmap();
}
function exitStarmap(){ $('starmapScreen').classList.add('hidden'); hudShow(); }
function renderStarmap(){
  const body=$('starmapBody'); if(!body) return;
  // 顶栏资源
  const r=Core.resources;
  $('starmapRes').innerHTML=`
    <span>🟤 <b>${fmt(r.metal,0)}</b></span>
    <span>🌿 <b>${fmt(r.organics,0)}</b></span>
    <span>⚡ <b>${fmt(r.energy)}</b></span>
    <span>💠 <b>${fmt(r.silicon||0,1)}</b> 硅岩</span>
    <span>🔥 <b>${fmt(r.siliconFuel||0,1)}</b> 硅岩燃</span>`;
  const cur=Core.starmap.stage;
  body.innerHTML='';
  // 硅岩燃料合成块
  const rec=STARMAP_CFG.fuelRecipe;
  if(rec){
    const synth=document.createElement('div');
    synth.className='facility-card';
    synth.innerHTML = `
      <div class="facility-name">🔥 硅岩燃料合成</div>
      <div class="facility-desc">将硅岩精炼器产出的硅岩与能量合成为星门点火燃料。当前：💠${fmt(r.silicon||0,1)}/${rec.silicon}·${fmt(r.energy)}/${rec.energy}kWh</div>
      <div class="facility-actions">
        <button class="panel-btn" id="synthFuelBtn">合成 ${rec.siliconFuel} kg 硅岩燃料</button>
      </div>`;
    body.appendChild(synth);
    synth.querySelector('#synthFuelBtn').addEventListener('click',starmapSynthFuel);
  }
  // 星门阶段卡片
  STARMAP_STAGES.forEach((sg)=>{
    const done = cur>=sg.idx || Core.starmap.finished;   // 已建成
    const locked = sg.reward && sg.reward.win && cur<sg.idx; // 点火卡未达前置
    const active = !done && cur===sg.idx-1;              // 当前可建设（上一阶段刚完成）
    const afford = canPay(sg.cost);
    const card=document.createElement('div');
    card.className='facility-card';
    if(active) card.classList.add('fx-flow');   // M4-4：当前可建设阶段套动态流光边框
    card.style.borderLeft = done?'4px solid #6fe0a8':(afford?'4px solid #58c4ff':'4px solid #ff9cb1');
    card.style.opacity = done?'0.75':'1';
    // 成本列表
    const costHtml = Object.keys(sg.cost).map(k=>
      `<span>${resIcon(k)} ${fmt(sg.cost[k],1)} ${resUnit(k)}</span>`).join(' ');
    card.innerHTML=`
      <div class="facility-name" style="display:flex;align-items:center;gap:8px">
        <span style="font-size:16px">${sg.emoji}</span>
        <span>${sg.name}${done?' <span style="color:#6fe0a8">✓</span>':''}</span>
        ${done?'':`<span style="margin-left:auto;font-size:12px;color:${afford?'#6fe0a8':'#ff9cb1'}">${active?'可建设':'未满足'}</span>`}
      </div>
      <div class="facility-desc">${sg.desc}</div>
      <div style="margin:6px 0;font-size:12px;color:var(--ink-dim)">需求：${costHtml}</div>
      <div class="facility-actions">
        ${done ? `<span style="color:#6fe0a8;font-size:13px">已建成</span>`
          : (locked && !canPay(sg.cost)) ? `<span style="color:#ff9cb1;font-size:13px">请先完成上一阶段</span>`
          : `<button class="panel-btn" data-sg="${sg.idx}">${sg.reward&&sg.reward.win?'⚡ 点火连接母星':'建设 '+(sg.idx+1)+'/3'}</button>`}
      </div>`;
    body.appendChild(card);
  });
  body.querySelectorAll('[data-sg]').forEach(btn=>{
    btn.addEventListener('click',()=>starmapAdvance(parseInt(btn.dataset.sg,10)));
  });
}

/* ---------- 结算 ---------- */
function showEnd(type){
  Core.running=false;
  hudHide(); $('endScreen').classList.add('show');
  $('endTitle').className='end-title '+(type==='win'?'win':'dead');
  $('endTitle').textContent=type==='win'?'星门打通，成功回归母星！':'生存失败';
  // M4-4：胜利结算卡套上动态能量流光边框
  $('endScreen').querySelector('.end-card').classList.toggle('fx-flow', type==='win');
  $('endSub').textContent=type==='win'?'你点起星门核心环，航路校准至母星坐标，阿瑞斯号踏上归途。':'生命体征崩溃，阿瑞斯号与你的远征就此终结。';
  const r=Core.resources, v=Core.vitals;
  $('endStats').innerHTML=`
    <div>存活天数<b>${Core.day} 天</b></div>
    <div>金属储量<b>${Math.floor(r.metal)} kg</b></div>
    <div>硅岩燃料<b>${Math.floor(r.siliconFuel||0)} kg</b></div>
    <div>机器人<b>${Core.robots} 台</b></div>
    <div>已造设施<b>${Object.keys(Core.buildings).filter(k=>Core.lvl(k)>0).length} 座</b></div>
    <div>抵达星球<b>${Core.visitedPlanets.size}/${Core.planets.length}</b></div>
    <div>溢满能量<b>${fmt(r.energy)} kWh</b></div>`;
}
function restartGame(){
  $('endScreen').classList.remove('show');
  // 重置状态
  Core.running=false; Core.died=false; Core.won=false;
  Core.time=0; Core.day=1; Core._picked=null; Core.planet=START_PLANET;
  // M3-4：按选中的难度预设重建四维
  rebuildGalaxyFromDiff();
  Core.resources={ metal:600, organics:400, energy:20, fuel:120, water:6, oxygen:15, food:7000, silicon:0, siliconFuel:0 };
  Core.vitals=Object.assign({}, START_LIFE);   // M4-1 起始生命缓冲来自数据层
  Core.buildings={}; Core.robots=3; Core.visitedPlanets.clear();
  Core.planetStash={}; Core.cargoManifest=null;  // M2-3 分片/装载复位
  Core.starmap={ stage:-1, finished:false };      // M4-2 星门状态机：-1 未启动，0/1/2 阶段，finish=已点火
  Core.eventLog=[]; Core._pendingEvent=null; // M3-2 事件日志
  Core.solarDebuff=1; Core.solarDebuffHours=0;
  Core.gridHalfHours=0;
  Core.richnessBuffMult=1; Core.richnessBuffTimer=0;
  Core.robotBuffMult=1; Core.robotBuffTimer=0;
  Core.robotDowntimeUnits=0; Core.robotDowntime=0;
  Core.robotGlobalDebuff=1; Core.cropBuff=1;
  Core.signalTower=0;
  // M3-5 引导目标进度标记
  Core.everGathered=false; Core.everDrone=false; Core.everComfort=false;
  for(const k in EVENT_CD) delete EVENT_CD[k];
  Core.drone={ state:'idle', tx:0, ty:0, cd:0, found:0, enriched:new Set() };
  Core.weather={ key:'clear', remain:0 };  // M2-1 天气状态复位
  Core._placing=null;
  if(window.SimGrid) SimGrid.clear();
  if(window.SimPower) SimPower.clear();
  Core.visitedPlanets.add(START_PLANET.name);
  launchPlayScene();
}

// 切换到/启动 Play 场景（隐藏菜单；首建 Phaser 实例由 Boot→Play 自动进入）
function launchPlayScene(){
  $('menuScreen').classList.add('hidden');
  $('loadScreen').classList.add('hidden');
  if(!game){ game=new Phaser.Game(config); return; }
  const ps=game.scene.getScene('Play');
  if(!ps){ return; }
  if(ps.scene.isActive()){ game.scene.stop('Play'); game.scene.start('Play'); }
  else { game.scene.start('Play'); Core.running=true; }
}

/* ============================================================
 * M5-1 存档续玩：序列化/还原 Core 运行态到 localStorage
 * （独立于 sim 层 SimSave；Core 才是实际运行态）
 * ============================================================ */
const SAVE_KEY='rs_game_save';
function serializeSave(){
  return {
    v:1, ts:Date.now(), diffKey:SELECTED_DIFF_KEY,
    galaxyDim: Core.galaxyDim || null,
    planets: Core.planets || [],
    planetName: Core.planet ? Core.planet.name : (Core.planets && Core.planets[0] ? Core.planets[0].name : START_PLANET.name),
    time: Core.time, day: Core.day,
    resources: Core.resources,
    vitals: Core.vitals,
    buildings: Core.buildings || {},
    robots: Core.robots,
    planetStash: Core.planetStash || {},
    starmap: Core.starmap || { stage:-1, finished:false },
    visited: Core.visitedPlanets ? [...Core.visitedPlanets] : [],
    drone: Object.assign({}, Core.drone, { enriched:[...(Core.drone&&Core.drone.enriched?Core.drone.enriched:[])] }),
    weather: Core.weather || { key:'clear', remain:0 },
    flag: {
      everGathered:Core.everGathered, everDrone:Core.everDrone, everComfort:Core.everComfort,
      solarDebuff:Core.solarDebuff??1, solarDebuffHours:Core.solarDebuffHours||0,
      gridHalfHours:Core.gridHalfHours||0,
      richnessBuffMult:Core.richnessBuffMult??1, richnessBuffTimer:Core.richnessBuffTimer||0,
      robotBuffMult:Core.robotBuffMult??1, robotBuffTimer:Core.robotBuffTimer||0,
      robotDowntimeUnits:Core.robotDowntimeUnits||0, robotDowntime:Core.robotDowntime||0,
      robotGlobalDebuff:Core.robotGlobalDebuff??1, cropBuff:Core.cropBuff??1,
      signalTower:Core.signalTower||0,
    },
    eventCd: Object.assign({}, EVENT_CD),
  };
}
function saveGame(){   // 自动存档（静默，失败仅告警不断玩）
  try{ localStorage.setItem(SAVE_KEY, JSON.stringify(serializeSave())); return true; }
  catch(e){ console.warn('[存档/续玩] 保存失败', e); return false; }
}
function hasSave(){ try{ return !!localStorage.getItem(SAVE_KEY); }catch(e){ return false; } }
function loadSave(){
  try{
    const raw=localStorage.getItem(SAVE_KEY); if(!raw) return null;
    const d=JSON.parse(raw); if(!d || d.v!==1) return null;   // 版本不兼容则视为无档
    return d;
  }catch(e){ console.warn('[存档/续玩] 读档失败', e); return null; }
}
function clearSave(){ try{ localStorage.removeItem(SAVE_KEY); }catch(e){} }

// 读档后把既有设施重新铺回网格（占位防重叠），再绘基地
function repopulateGrid(){
  if(!window.SimGrid) return;
  SimGrid.clear();
  for(const k in Core.buildings){
    const b=Core.buildings[k]; if(!b || !b.built || b.gx==null) continue;
    const f=FACILITIES[k];
    const w=b.w||(f&&f.grid?f.grid.w:1), h=b.h||(f&&f.grid?f.grid.h:1);
    SimGrid.place(k, b.gx, b.gy, w, h);
  }
}

// 把存档数据套回 Core（纯状态，不触场景；之后走 launchPlayScene 渲染）
function restoreSession(d){
  SELECTED_DIFF_KEY = d.diffKey || 'normal';
  Core.running=false; Core.died=false; Core.won=false;
  Core.galaxyDim = d.galaxyDim || null;
  Core.planets = d.planets || [];
  Core.star = (d.galaxyDim && d.galaxyDim.star) || null;
  Core.planet = Core.planets.find(p=>p.name===d.planetName) || Core.planets[0] || null;
  Core.time=d.time||0; Core.day=d.day||1; Core.dayStart=0;
  Core.resources = Object.assign({ metal:0, organics:0, energy:0, fuel:0, water:0, oxygen:0, food:0, silicon:0, siliconFuel:0 }, d.resources||{});
  Core.vitals = Object.assign({}, d.vitals||{});
  Core.buildings = d.buildings || {};
  Core.robots = (d.robots!=null)?d.robots:3;
  Core.planetStash = d.planetStash || {};
  Core.starmap = d.starmap || { stage:-1, finished:false };
  Core.visitedPlanets = new Set(d.visited||[]);
  Core.drone = Object.assign({ state:'idle', tx:0, ty:0, cd:0, found:0, enriched:new Set() }, d.drone||{}, { enriched:new Set((d.drone&&d.drone.enriched)||[]) });
  Core.weather = d.weather || { key:'clear', remain:0 };
  const f=d.flag||{};
  Core.everGathered=f.everGathered||false; Core.everDrone=f.everDrone||false; Core.everComfort=f.everComfort||false;
  Core.solarDebuff=(f.solarDebuff!=null)?f.solarDebuff:1; Core.solarDebuffHours=f.solarDebuffHours||0;
  Core.gridHalfHours=f.gridHalfHours||0;
  Core.richnessBuffMult=(f.richnessBuffMult!=null)?f.richnessBuffMult:1; Core.richnessBuffTimer=f.richnessBuffTimer||0;
  Core.robotBuffMult=(f.robotBuffMult!=null)?f.robotBuffMult:1; Core.robotBuffTimer=f.robotBuffTimer||0;
  Core.robotDowntimeUnits=f.robotDowntimeUnits||0; Core.robotDowntime=f.robotDowntime||0;
  Core.robotGlobalDebuff=(f.robotGlobalDebuff!=null)?f.robotGlobalDebuff:1; Core.cropBuff=(f.cropBuff!=null)?f.cropBuff:1;
  Core.signalTower=f.signalTower||0;
  for(const k in EVENT_CD) delete EVENT_CD[k];
  if(d.eventCd) Object.assign(EVENT_CD, d.eventCd);
  Core.cargoManifest=null;
  // 兜底：存档缺星系信息时重建
  if(!Core.planet || !Core.planets.length){ rebuildGalaxyFromDiff(); Core.planet = Core.planets.find(p=>p.name===d.planetName) || Core.planets[0] || null; }
  if(window.SimPower) SimPower.clear();
  repopulateGrid();
}

// 续玩入口：读档→还原→进场景（带 via 参数供 HUD 提示）
function continueGame(){
  const d=loadSave();
  if(!d){ $('btnContinue').style.display='none'; toast('⚠ 暂无历史存档'); return; }
  restoreSession(d);
  hudShow(); renderHudStats(); renderGoalCard();
  launchPlayScene();
  toast('↻ 已读取上次进度，继续生存');
}

// M5-3 保存：写入自动存档并导出 JSON 文件到本地（浏览器下载）
function exportSaveFile(){
  try{ saveGame(); }catch(e){}
  try{
    const data=JSON.stringify(serializeSave(), null, 2);
    const blob=new Blob([data], {type:'application/json'});
    const url=URL.createObjectURL(blob);
    const a=document.createElement('a');
    a.href=url; a.download='randomspace_save.json';
    document.body.appendChild(a); a.click();
    document.body.removeChild(a);
    setTimeout(()=>URL.revokeObjectURL(url), 1000);
    toast('💾 已保存并导出存档文件到本地');
  }catch(e){ toast('⚠ 导出失败'); }
}
// M5-3 退出：保存后返回主菜单
function exitGame(){
  try{ saveGame(); }catch(e){}
  Core.running=false;
  $('hud').classList.add('hidden');
  $('endScreen').classList.remove('show');
  $('menuScreen').classList.remove('hidden');
  $('btnContinue').style.display = hasSave() ? '' : 'none';
  if(game){
    try{ const ps=game.scene.getScene('Play'); if(ps && ps.scene.isActive()) game.scene.stop('Play'); }catch(e){}
  }
  toast('已保存并退出到主菜单');
}

// ============================================================
// M3-4：宿星系四维度生成（恒星 + 行星数 + 资源密度 + 行星大小）
// ============================================================
let SELECTED_DIFF_KEY = 'normal';  // 菜单中选中的难度预设 key

// 根据难度预设重建整个星系：恒星、行星数、密度乘子、行星大小乘子
// 并把密度/大小乘子应用到各星球 richness/地图尺寸/起飞燃料
function rebuildGalaxyFromDiff(){
  const preset = (DIFF_PRESETS||[]).find(p=>p.key===SELECTED_DIFF_KEY) ||
                 (DIFF_PRESETS&&DIFF_PRESETS[1]) || { starKey:'sun-like', planetCountBase:4, densityBase:1, sizeBase:1 };
  // 1) 恒星（按 preset.starKey，缺失则回退）
  const star = (STAR_POOL.find(s=>s.key===preset.starKey)) ||
               STAR_POOL[Math.floor(Math.random()*STAR_POOL.length)] ||
               STAR_POOL[0];
  Core.star = star;
  // 2) 四维参数写入 Core（供星系图和 HUD 展示）
  Core.galaxyDim = {
    presetKey: preset.key,
    presetName: preset.name,
    star: { key: star.key, name: star.name, emoji: star.emoji, mass: star.mass, solarMult: star.solarMult },
    planetCount: Math.max(3, Math.round(preset.planetCountBase + rand(-0.6, 0.6))),  // 行星数（±随机化）
    densityMult: clamp(preset.densityBase * rand(0.92, 1.08), 0.5, 1.6),             // 资源密度系数
    sizeMult:    clamp(preset.sizeBase    * rand(0.92, 1.08), 0.7, 1.3),             // 行星大小系数
  };
  // 3) 生成星系行星：从星球池挑选 planetCount-1 颗 + 启始星
  const pool = PLANET_POOL.map(p => {
    // 应用四维：资源密度系数 × richness，行星大小系数 × gravity（影响起飞燃料）× 特色 spec
    const densityMult = Core.galaxyDim.densityMult;
    const sizeMult    = Core.galaxyDim.sizeMult;
    return Object.assign({}, p, {
      richness: clamp(p.richness * densityMult, 0.4, 2.4),
      gravity:  clamp(p.gravity  * (0.8 + 0.2*sizeMult), 0.6, 2.0),
      // 特色系数同步按密度放大（特色×densityMult 更能体现密度对稀有资源的作用）
      spec: {
        metal:     p.spec.metal     * densityMult,
        organics:  p.spec.organics  * densityMult,
        waterFuel: p.spec.waterFuel * densityMult,
        rare:      p.spec.rare      * Math.pow(densityMult, 1.25),
        wind:      p.spec.wind      * (0.9 + 0.1*sizeMult),
      }
    });
  });
  // 洗牌 + 选择 N = min(planetCount, pool.length)
  for(let i=pool.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); [pool[i],pool[j]]=[pool[j],pool[i]]; }
  const N = Math.min(Core.galaxyDim.planetCount, pool.length);
  const planets = [START_PLANET].concat(pool.slice(0, N-1 < 0 ? 0 : N-1));
  // 若池内不够，则复制若干并改名
  let extra = Math.max(0, Core.galaxyDim.planetCount - planets.length);
  let k = 0;
  while(extra-- > 0){
    const tpl = pool[k++ % Math.max(1,pool.length)];
    planets.push(Object.assign({}, tpl, { name: tpl.name + '·' + (String.fromCharCode(65 + k%26)) }));
  }
  // 伊甸绿洲/或曜金注入一个作为目标星（若未包含）
  const wantNames = ['伊甸绿洲','曜金尘区','幽暗深渊'];
  for(const wn of wantNames){
    if(planets.some(p=>p.name===wn)) break;
    const cand = PLANET_POOL.find(p=>p.name===wn);
    if(cand && planets.length < 8){
      planets.push(Object.assign({}, cand, {
        richness: clamp(cand.richness * Core.galaxyDim.densityMult, 0.4, 2.4),
        gravity:  clamp(cand.gravity  * (0.8 + 0.2*Core.galaxyDim.sizeMult), 0.6, 2.0),
        spec: {
          metal: cand.spec.metal * Core.galaxyDim.densityMult,
          organics: cand.spec.organics * Core.galaxyDim.densityMult,
          waterFuel: cand.spec.waterFuel * Core.galaxyDim.densityMult,
          rare: cand.spec.rare * Math.pow(Core.galaxyDim.densityMult, 1.25),
          wind: cand.spec.wind * (0.9 + 0.1*Core.galaxyDim.sizeMult),
        }
      }));
      break;
    }
  }
  Core.planets = planets;
  Core.seed(planets);
  Core.visitedPlanets = new Set([START_PLANET.name]);
  return Core.galaxyDim;
}

// M3-4：菜单难度选择 UI（安逸/标准/严酷 三档按钮 + 四维观察）
function renderDiffSelector(){
  const row = $('diffRow');
  const detail = $('diffDetail');
  const stats = $('diffStats');
  if(!row || !detail || !stats) return;
  row.innerHTML='';
  (DIFF_PRESETS||[]).forEach(p=>{
    const btn=document.createElement('button');
    btn.className='panel-btn soft';
    btn.style.padding='8px 18px';
    btn.style.fontSize='14px';
    btn.textContent=p.name;
    if(p.key===SELECTED_DIFF_KEY){
      btn.style.background='linear-gradient(135deg,#7ce0ff,#58c4ff)';
      btn.style.color='#061030';
      btn.style.border='1px solid #7ce0ff';
    }
    btn.onclick=()=>{
      SELECTED_DIFF_KEY=p.key;
      renderDiffSelector();
    };
    row.appendChild(btn);
  });
  const preset = (DIFF_PRESETS||[]).find(p=>p.key===SELECTED_DIFF_KEY) || DIFF_PRESETS[1];
  const star = STAR_POOL.find(s=>s.key===preset.starKey) || STAR_POOL[2];
  detail.textContent = preset.desc;
  const starFuelFactor = Math.pow(star.mass, -0.25);
  const rows4 = [
    { k:'恒星', v:`${star.emoji}${star.name}`, sub:`M=${star.mass}☉ 光×${star.solarMult.toFixed(2)} 燃×${starFuelFactor.toFixed(2)}` },
    { k:'行星数', v:`${preset.planetCountBase}`, sub:'星系内可探索行星' },
    { k:'资源密度', v:`${Math.round(preset.densityBase*100)}%`, sub:'富饶度与特色系数' },
    { k:'行星大小', v:`${Math.round(preset.sizeBase*100)}%`, sub:'重力/起飞燃料相关' },
  ];
  stats.innerHTML='';
  rows4.forEach(r=>{
    const d=document.createElement('div');
    d.style.background='rgba(255,255,255,.06)';
    d.style.border='1px solid var(--line)';
    d.style.borderRadius='10px';
    d.style.padding='10px';
    d.style.textAlign='center';
    d.innerHTML=`<div style="font-size:11px;color:var(--ink-dim)">${r.k}</div>
                 <div style="font-size:15px;font-weight:800;color:#fff;margin:2px 0">${r.v}</div>
                 <div style="font-size:10px;color:var(--ink-dim)">${r.sub}</div>`;
    stats.appendChild(d);
  });
}

// M3-4：星系图内四维信息条（开局难度决定，进入星系图可观察）
function renderGalaxyDimBar(){
  const bar = $('galaxyDimBar');
  if(!bar) return;
  const dim = Core.galaxyDim;
  const star = (dim && dim.star) || Core.star || STAR_POOL[2];
  const starFuel = Math.pow((star.mass||1), -0.25);
  const rows4 = dim ? [
    { k:`宿恒星 · ${dim.presetName||''}`,
      v:`${star.emoji||''}${star.name}`,
      sub:`M=${star.mass}☉ · 光×${(star.solarMult||1).toFixed(2)} · 燃×${starFuel.toFixed(2)}` },
    { k:'行星数', v:`${Core.planets.length}`, sub:`已抵达 ${Core.visitedPlanets.size}` },
    { k:'资源密度', v:`${Math.round((dim.densityMult||1)*100)}%`, sub:'富饶度与特色系数放大' },
    { k:'行星大小', v:`${Math.round((dim.sizeMult||1)*100)}%`, sub:'重力/起飞燃料相关' },
  ] : [
    { k:'宿恒星', v:`${star.emoji||''}${star.name}`, sub:`M=${star.mass}☉` },
    { k:'行星数', v:`${Core.planets.length}`, sub:`已抵达 ${Core.visitedPlanets.size}` },
    { k:'资源密度', v:`—`, sub:'—' },
    { k:'行星大小', v:`—`, sub:'—' },
  ];
  bar.innerHTML='';
  rows4.forEach(r=>{
    const d=document.createElement('div');
    d.style.background='rgba(28,42,99,.5)';
    d.style.border='1px solid var(--line)';
    d.style.borderRadius='12px';
    d.style.padding='10px 12px';
    d.innerHTML=`<div style="font-size:11px;color:var(--ink-dim);letter-spacing:.08em">${r.k}</div>
                 <div style="font-size:15px;font-weight:800;color:#fff;margin:2px 0">${r.v}</div>
                 <div style="font-size:11px;color:var(--ink-dim)">${r.sub}</div>`;
    bar.appendChild(d);
  });
}

// ============================================================
// M3-5：引导目标卡渲染（HUD 悬浮卡 + 全部面板）
// ============================================================
let _lastGoalDone = -1;  // 上一次"最近已完成目标索引"，用于 toast 提示新完成
function renderGoalCard(){
  const box = $('goalContent');
  if(!box) return;
  const g = nextGoal();
  if(!g){
    box.innerHTML = `<div style="color:#6fe0a8">🎉 已完成所有引导目标！<br>接下来：建造星门，回归母星文明。</div>`;
  } else {
    box.innerHTML = `<div style="color:#fff;font-weight:700;margin-bottom:2px">${g.title}</div>
                     <div style="color:#c6d0f0">${g.desc}</div>`;
  }
  // 检查是否有新完成的目标 -> toast 反馈
  const status = allGoalsStatus();
  const lastDone = status.reduceRight((acc,s,i)=> s.done && acc<0 ? i : acc, -1);
  if(lastDone > _lastGoalDone){
    const done = status.slice(_lastGoalDone+1, lastDone+1).filter(s=>s.done);
    done.forEach(s=>toast(`✅ 目标达成：${s.title}`, '#6fe0a8'));
    _lastGoalDone = lastDone;
  } else if(lastDone < _lastGoalDone){
    _lastGoalDone = lastDone;
  }
}
function enterGoal(){
  hudHide(); $('goalScreen').classList.remove('hidden');
  const all = allGoalsStatus();
  const doneCount = all.filter(s=>s.done).length;
  $('goalProgress').innerHTML = `<span>进度 <b style="color:#6fe0a8">${doneCount}/${all.length}</b></span>`;
  const body = $('goalBody');
  body.style.gridTemplateColumns='1fr';
  body.innerHTML='';
  all.forEach((s,i)=>{
    const card = document.createElement('div');
    card.className='facility-card';
    card.style.opacity = s.done ? '0.7' : '1';
    card.style.borderLeft = s.done ? '4px solid #6fe0a8' : '4px solid #58c4ff';
    card.innerHTML = `
      <div class="facility-name" style="display:flex;align-items:center;gap:8px">
        <span style="font-size:15px">${s.done?'✅':'🎯'}</span>
        <span style="color:#fff">${String(i+1).padStart(2,'0')}. ${s.title}</span>
        <span style="margin-left:auto;font-size:12px;color:${s.done?'#6fe0a8':'#ffce6b'}">${s.done?'已完成':'未完成'}</span>
      </div>
      <div class="facility-desc">${s.desc}</div>`;
    body.appendChild(card);
  });
}
function exitGoal(){ $('goalScreen').classList.add('hidden'); hudShow(); }

/* ---------- 事件绑定 ---------- */

/* ============================================================
 * 启动
 * ============================================================ */
(function boot(){
  // M3-4：按默认难度预设（standard）初始化整个星系
  rebuildGalaxyFromDiff();
  // M3-4：渲染菜单难度选择 UI（开局即可观察四维）
  renderDiffSelector();

  // 星空背景（菜单）
  spawnStars($('menuStars'), 90);

  // 事件
  // M5-1 续玩：有存档时显示"继续上次"
  $('btnContinue').style.display = hasSave() ? '' : 'none';
  $('btnContinue').addEventListener('click',()=>continueGame());
  $('btnStart').addEventListener('click',()=>{
    clearSave();                                          // M5-1：新开局清掉旧档，腾出续玩位
    $('menuScreen').classList.add('hidden');
    $('loadScreen').classList.add('hidden');
    if(!game){ game=new Phaser.Game(config); }           // 首次：Boot→Play 自动进入
    else{ restartGame(); }                                // 重开：安全重启
  });
  $('btnSettings').addEventListener('click',()=>{ $('helpScreen').classList.remove('hidden'); });
  $('btnHelpBack').addEventListener('click',()=>{ $('helpScreen').classList.add('hidden'); });
  // M5-3 目标卡收起/展开
  $('btnGoalToggle').addEventListener('click',()=>{
    const c=$('goalCard'); c.classList.toggle('collapsed');
    $('btnGoalToggle').textContent = c.classList.contains('collapsed') ? '展开' : '收起';
  });
  // M5-3 保存（导出本地文件）与退出（回主菜单）
  $('btnSave').addEventListener('click',exportSaveFile);
  $('btnExit').addEventListener('click',exitGame);

  $('btnBuild').addEventListener('click',()=>enterBuild());
  $('btnMap').addEventListener('click',()=>enterMap());
  $('btnDrone').addEventListener('click',launchDrone);
  $('btnStorage').addEventListener('click',enterStorage);
  $('btnLog').addEventListener('click',openEventLog);
  $('btnLogBack').addEventListener('click',()=>$('logOverlay').classList.add('hidden'));
  // M3-5：引导目标面板
  $('btnGoalAll').addEventListener('click',enterGoal);
  $('btnGoalBack').addEventListener('click',exitGoal);
  // M4-2：星门终局
  $('btnStarmap').addEventListener('click',enterStarmap);
  $('btnStarmapBack').addEventListener('click',exitStarmap);
  $('btnBuildBack').addEventListener('click',exitBuild);
  $('btnStorageBack').addEventListener('click',exitStorage);
  $('btnMapBack').addEventListener('click',exitMap);
  $('btnTravel').addEventListener('click',()=>doTravel());
  $('btnTravelQuick').addEventListener('click',()=>addFuel());
  $('btnAutoFuel').addEventListener('click',()=>addFuel());
  $('btnRestart').addEventListener('click',restartGame);

  // 初始化无人机按钮文案
  renderDroneBtn();

  // 预建 mapInfo
  setTimeout(()=>{ /* */ },50);
})();

function addFuel(){
  // 用有机物 + 金属 合成燃料（数值来自 FUEL_SYNC 数据）
  const needM=FUEL_SYNC.metal, needO=FUEL_SYNC.organics, gain=FUEL_SYNC.gain;
  if(Core.resources.metal<needM||Core.resources.organics<needO){ toast(`燃料合成需要 🟤${needM}kg 金属 + 🌿${needO}kg 有机物`); return; }
  Core.resources.metal-=needM; Core.resources.organics-=needO;
  storeAdd('fuel', gain);   // M1-6 燃料入无限仓库
  toast('⛽ 合成燃料 +'+gain+' kg');
  renderBuildResTop(); updateMapFuel();
}
function updateMapFuel(){ const e=$('mapFuel'); if(e) e.textContent=Math.floor(Core.resources.fuel); }

/* ---------- 探索无人机（M1-3） ---------- */
// 更新无人机按钮文案（剩余无人机 / 冷却倒计时）
function renderDroneBtn(){
  const b=$('btnDrone'); if(!b) return;
  const dr=Core.drone;
  if(dr.cd>0){ b.textContent=`🛰 冷却 ${Math.ceil(dr.cd)}s`; b.classList.add('soft'); }
  else if(dr.state!=='idle'){ b.textContent='🛰 探索中…'; b.classList.add('soft'); }
  else{ b.textContent=`🛰 探索无人机 ×${DRONE.count}`; b.classList.add('soft'); }
}
// 派出探索无人机：飞向随机远处，沿途扫描富集资源点
function launchDrone(){
  if(Core.drone.cd>0){ toast(`🛰 无人机仍在冷却（${Math.ceil(Core.drone.cd)}s）`); return; }
  if(Core.drone.state!=='idle'){ toast('🛰 无人机正在探索中'); return; }
  const scene=game && game.scene.getScene('Play');
  if(!scene || !scene.droneSpr){ toast('🛰 游戏场景未就绪'); return; }
  // 从基地起飞 → 随机巡航目标
  Core.drone.state='flying';
  Core.drone.tx=BASE_R+ rand(-WORLD_W/2+300, WORLD_W/2-300);
  Core.drone.ty=BASE_R+ rand(-WORLD_H/2+300, WORLD_H/2-300);
  Core.drone.found=0;
  // M3-5：引导目标：派出过无人机标记
  Core.everDrone = true;
  scene.droneSpr.setVisible(true);
  scene.droneSpr.setPosition(BASE_R, BASE_R);
  // M4-4：起飞瞬间像素爆裂
  pixelBurst(scene, BASE_R, BASE_R, { n:14, colors:[0x58c4ff,0x9bc6ff], up:true, spread:110, depth:18 });
  toast('🛰 探索无人机已起飞，正在扫描资源……');
  renderDroneBtn();
}

function doTravel(){
  const p=Core.planets[selPi]; if(!p) return;
  if(p.name===Core.planet.name){ toast('你已在该星球'); return; }
  // M5-3 气态巨行星：无法登录，只能环绕采集氢气燃料
  if(!planetLandable(p)){ cycleGas(p); return; }
  // M3-5：星球门槛拦截（未解锁不给跃迁）
  if(!planetUnlocked(p)){
    const hint = planetUnlockHint(p);
    toast('🔒 该星球尚未解锁：' + (hint||'请建造信号塔/提升生存能力'));
    return;
  }
  const c=travelCost(p);
  if(Core.resources.fuel<c.fuel || Core.resources.energy<c.energy){ toast(`跃迁需要 ⛽${c.fuel}kg 燃料 + ⚡${c.energy}kWh 能量`); return; }
  // M2-3：弹装载清单，确认后执行实际跃迁（不在此时直接 travel）
  showCargoManifest(p, c);
}

// M5-3 环绕气态巨行星：消耗能量，采集氢气并合成为燃料
function cycleGas(p){
  const ENERGY=20, GAIN=60;
  if(Core.resources.energy < ENERGY){ toast(`⚠ 环绕采集需 ⚡${ENERGY}kWh，能量不足`); return; }
  Core.resources.energy -= ENERGY;
  Core.resources.fuel = (Core.resources.fuel||0) + GAIN;
  toast(`🪐 环绕${p.name}完成一圈，氮氢分离 → ⛽+${GAIN}kg 燃料`);
  try{ renderMap(); }catch(e){}
}

/* ---------- M2-3 装载清单 ---------- */
// 渲染装载 overlay：显示当前星球地面资源，滑块选随船物资，受载重限制
function showCargoManifest(target, cost){
  const overlay=$('cargoOverlay');
  const rowsEl=$('cargoRows');
  $('cargoDest').textContent=`前往 ${target.emoji} ${target.name} · 消耗 ⛽${cost.fuel}kg 燃料 + ⚡${cost.energy}kWh 能量`;
  rowsEl.innerHTML='';
  // 临时装载状态：每种资源默认 0
  const loads={};
  CARGO_ITEMS.forEach(it=>{ loads[it.key]=0; });
  Core.cargoManifest={ target, cost, loads };

  // 为每种可装载资源生成一行：名称 + 当前量 + range 滑块 + 数值
  CARGO_ITEMS.forEach(it=>{
    const have=Core.resources[it.key]||0;
    if(have<=0){ return; }  // 没有的资源不显示行
    loads[it.key]=0;
    const row=document.createElement('div');
    row.style.cssText='display:flex;align-items:center;gap:8px;font-size:13px';
    const max=Math.floor(have); // 该资源最多能带走的量
    row.innerHTML=`
      <span style="min-width:64px">${it.emoji} ${it.label}</span>
      <span style="min-width:50px;color:var(--ink-dim)">地面 ${fmt(have,0)}</span>
      <input type="range" min="0" max="${max}" value="0" step="1" style="flex:1;accent-color:var(--accent)">
      <span class="cargo-amt" style="min-width:40px;text-align:right;font-weight:bold">0</span>
    `;
    rowsEl.appendChild(row);
    const input=row.querySelector('input');
    const amtEl=row.querySelector('.cargo-amt');
    input.addEventListener('input',()=>{
      loads[it.key]=parseInt(input.value,10)||0;
      amtEl.textContent=input.value;
      updateCargoWeight();
    });
  });
  if(rowsEl.children.length===0){
    rowsEl.innerHTML='<p style="font-size:13px;color:var(--ink-dim);margin:0">当前星球地面无多余资源可装载。</p>';
  }
  updateCargoWeight();
  overlay.classList.remove('hidden');
  // 确认/取消按钮用 onclick 赋值（一次性，防累积监听导致重复触发）
  $('btnCargoConfirm').onclick=confirmTravelWithCargo;
  $('btnCargoCancel').onclick=()=>{ overlay.classList.add('hidden'); Core.cargoManifest=null; };
}

// 计算当前装载清单总重量并更新提示
function updateCargoWeight(){
  const m=Core.cargoManifest; if(!m) return;
  let w=0;
  CARGO_ITEMS.forEach(it=>{ w += (m.loads[it.key]||0) * it.unitW; });
  $('cargoWeight').textContent=`${Math.round(w)} / ${CARGO_MAX} kg`;
  const warn=$('cargoWarn');
  if(w>CARGO_MAX){ warn.textContent='⚠ 超载！请减少装载量。'; warn.style.color='#ff6b6b'; }
  else if(w>CARGO_MAX*0.9){ warn.textContent='接近载重上限。'; warn.style.color='#ffd43b'; }
  else{ warn.textContent=''; }
}

// 确认跃迁：执行分片保存/恢复 + 装载 + 场景重启（一次性，无循环风险）
let _traveling=false;  // 防重入标志
function confirmTravelWithCargo(){
  if(_traveling) return;  // 防重入
  const m=Core.cargoManifest;
  if(!m || !m.target){ return; }
  // 校验载重
  let w=0;
  CARGO_ITEMS.forEach(it=>{ w += (m.loads[it.key]||0) * it.unitW; });
  if(w>CARGO_MAX){ toast('⚠ 超载，无法跃迁！'); return; }

  _traveling=true;  // 加锁
  const target=m.target, cost=m.cost;
  // 1. 扣跃迁消耗（燃料+能量从当前星球地面资源扣）
  Core.resources.fuel -= cost.fuel;
  Core.resources.energy -= cost.energy;

  // 2. 存当前星球分片：设施 + 剩余地面资源（深拷贝，防引用串扰）
  const oldName=Core.planet.name;
  Core.planetStash[oldName]={
    buildings: JSON.parse(JSON.stringify(Core.buildings)),
    resources: JSON.parse(JSON.stringify(Core.resources)),
  };

  // 3. 从当前星球地面扣除装载的资源（留在原地的不带走）
  CARGO_ITEMS.forEach(it=>{
    Core.resources[it.key] = (Core.resources[it.key]||0) - (m.loads[it.key]||0);
  });

  // 4. 恢复目标星球分片（或初始化空基地）
  const stash=Core.planetStash[target.name];
  if(stash){
    Core.buildings = JSON.parse(JSON.stringify(stash.buildings));
    Core.resources = JSON.parse(JSON.stringify(stash.resources));
  } else {
    // 首次抵达新星球：空基地 + 基础起始资源
    Core.buildings = {};
    Core.resources = { metal:0, organics:0, energy:0, fuel:0, water:0, oxygen:0, food:0, silicon:0, siliconFuel:0 };
  }

  // 5. 飞船装载的资源卸到目标星球地面
  CARGO_ITEMS.forEach(it=>{
    Core.resources[it.key] = (Core.resources[it.key]||0) + (m.loads[it.key]||0);
  });

  // 6. 切换星球
  Core.planet=target;
  Core.visitedPlanets.add(target.name);
  Core._picked=target;
  Core.cargoManifest=null;

  toast(`🚀 跃迁成功，抵达 ${target.emoji} ${target.name}！`);

  // M4-4：跃迁瞬间摄影机闪光 + 飞船处像素爆裂
  try{
    const pscene=game.scene.getScene('Play');
    if(pscene && pscene.cameras){
      pscene.cameras.main.flash(500, 120, 196, 255);
      pixelBurst(pscene,
        pscene.ship? pscene.ship.x : WORLD_W-140,
        pscene.ship? pscene.ship.y : WORLD_H-120,
        { n:26, colors:[0x58c4ff,0x9bc6ff,0xffffff], up:true, spread:190, depth:20 });
    }
  }catch(e){}

  // 7. 一次性场景重启（setTimeout 确保不在当前帧内触发，避免 Phaser 状态机冲突）
  setTimeout(()=>{
    $('cargoOverlay').classList.add('hidden');
    $('mapScreen').classList.add('hidden');
    hudShow();
    if(game){ game.scene.stop('Play'); game.scene.start('Play'); }
    _traveling=false;  // 解锁
  }, 800);
}

/* ---------- M3-2 随机事件引擎 ---------- */
const EVENT_POOL = _cfg("events", d=>d.pool);
const EVENT_RULE = _cfg("events", d=>d.rule);
const EVENT_CD = {};    // 单事件冷却：eventId -> 剩余天数
const EVENT_GLOBAL_CD = 0; // 全局冷却

// 取当前星球的 tag 集（M3-3 优先读 p.tags，缺时按 richness/gravity/environment 做映射）
function planetTags(){
  const s = new Set();
  const p = Core.planet, st = Core.star;
  if(!p) return s;
  // M3-3：优先使用数据层显式 tags
  if(Array.isArray(p.tags)) p.tags.forEach(t => s.add(t));
  else {
    if(p.richness < 0.85) s.add('dust');
    if(p.environment && p.environment.includes('砂')) s.add('dust');
    if(p.gravity < 0.85) s.add('thin');
    if(p.environment && p.environment.includes('绿洲')) s.add('eden');
    if(p.environment && p.environment.includes('水')) s.add('water');
    if(p.environment && p.environment.includes('宜居')) s.add('habitable');
    if(p.environment && p.environment.includes('极寒')) s.add('cold');
  }
  if(st){
    if(st.mass <= 0.55) s.add('smallStar');
    if(st.mass >= 1.8)  s.add('bigStar');
  }
  return s;
}

// M3-3：取当前星球特色资源系数（缺省按 1.0 回退）
function planetSpec(key){
  const p = Core.planet;
  if(!p || !p.spec) return 1.0;
  const v = p.spec[key];
  return (typeof v==='number' && v>0) ? v : 1.0;
}

// M3-3：生成特色资源 emoji 标签（用于 HUD/星系图）
function planetSpecBadges(p){
  if(!p || !p.spec || !SPEC_LABEL) return [];
  const badges = [];
  for(const k in SPEC_LABEL){
    const cfg = SPEC_LABEL[k];
    const v = p.spec[k];
    if(typeof v !== 'number') continue;
    if(v >= cfg.minShow) badges.push({ key:k, emoji:cfg.emoji, label:cfg.label, mult:v });
  }
  // 按乘子从高到低排序，最多展示 3 个
  badges.sort((a,b)=>b.mult-a.mult);
  return badges.slice(0, 3);
}

// ============================================================
// M3-5：星球门槛解锁判定
// ============================================================
// habitable 门槛（宜居）：生存天数 ≥ 要求 × 2，且当前 5 项生命体征 >= 30% 且疲劳/精神 <= 70%
// tech 门槛（科技）：信号塔强度（Core.signalTower）>= 要求等级
function planetUnlocked(p){
  if(!p || !p.unlock) return true;
  const u = p.unlock;
  if(!u || u.type==='none' || u.level===0) return true;
  if(u.type==='habitable'){
    const needDays = u.level * 3;
    if(Core.day < needDays) return false;
    const V = Core.vitals;
    if(!V) return false;
    // 5 项体征健康：氧/水/食 >= 30%上限，疲劳/精神 <= 70%
    const vitOK = V.oxygen>=VITALS_DEF.oxygen.max*0.30
              && V.water >=VITALS_DEF.water.max *0.30
              && V.food  >=VITALS_DEF.food.max  *0.30
              && V.fatigue<=VITALS_DEF.fatigue.max*0.70
              && V.mental <=VITALS_DEF.mental.max *0.70;
    return vitOK;
  }
  if(u.type==='tech'){
    const sig = typeof Core.signalTower==='number' ? Core.signalTower : (Core.lvl? Core.lvl('signal') : 0);
    return sig >= u.level;
  }
  return true;
}
// 取某星球门槛的人类可读提示（用于星系图按钮禁用与提示）
function planetUnlockHint(p){
  if(!p || !p.unlock) return '';
  const u=p.unlock, L=UNLOCK_LABEL[u.type]||UNLOCK_LABEL.none;
  if(u.type==='none') return '';
  if(u.type==='habitable'){
    const need=u.level*3;
    const daysOK = Core.day>=need;
    const V=Core.vitals||{};
    const vitPct = `${L.emoji} 生存${daysOK?'✔':'✗'}${Core.day}/${need}天 · 生命体征`;
    return vitPct + (planetUnlocked(p)?' 已达标':' 未达标');
  }
  if(u.type==='tech'){
    const sig = typeof Core.signalTower==='number' ? Core.signalTower : (Core.lvl? Core.lvl('signal') : 0);
    return `📶 信号塔强度 ${sig}/${u.level} 级` + (sig>=u.level?' 已解锁':' 待建造/升级');
  }
  return '';
}

// ============================================================
// M3-5：引导目标卡 - 收集一次当前状态的进度快照（供 goals.check 使用）
// ============================================================
function collectGoalState(){
  const lvl_of = (k)=> Core.lvl? Core.lvl(k) : 0;
  return {
    everGathered: !!Core.everGathered,
    everDrone:    !!Core.everDrone,
    everComfort:  !!Core.everComfort,
    lvl_solar:    lvl_of('solar'),
    lvl_water:    lvl_of('water'),
    lvl_oxygen:   lvl_of('oxygen'),
    lvl_tower:    lvl_of('tower'),
    lvl_robot:    lvl_of('robot'),
    lvl_living:   lvl_of('living'),
    lvl_heater:   lvl_of('heater'),
    lvl_signal:   lvl_of('signal'),
    visitedCount: Core.visitedPlanets ? Core.visitedPlanets.size : 1,
    comfort:      (Core.vitals&&Core.vitals.comfort)||0,
    day:          Core.day||1,
  };
}
// 返回当前"下一个未完成目标"，若全部完成返回 null
function nextGoal(){
  const g = collectGoalState();
  for(let i=0;i<GOALS.length;i++){
    try{ if(!GOALS[i].check(g)) return GOALS[i]; }catch(e){}
  }
  return null;
}
// 返回所有目标及完成状态（供目标面板渲染）
function allGoalsStatus(){
  const g = collectGoalState();
  return GOALS.map(o=>{
    let ok=false; try{ ok = !!o.check(g); }catch(e){ ok=false; }
    return Object.assign({}, o, { done:ok });
  });
}

// 按权重挑一个可解锁事件；可能返回 null（都在冷却/不满足解锁）
function rollEvent(){
  const tags = planetTags();
  const danger = (tags.has('dust') || tags.has('thin') || tags.has('smallStar'));
  const chance = EVENT_RULE.baseChance + (danger ? EVENT_RULE.dangerBoost : 0);
  if(Math.random() > chance) return null;
  const avail = EVENT_POOL.filter(e=>{
    if(EVENT_CD[e.id] > 0) return false;
    const u = e.unlock || {};
    if(u.minRobots && Core.robots < u.minRobots) return false;
    if(u.minDay    && Core.day    < u.minDay)    return false;
    if(u.needSignal && !(Core.signalTower && Core.signalTower>0)) return false;
    return true;
  });
  if(avail.length === 0) return null;
  // 按权重抽
  let total=0; const ws = avail.map(e=>{
    let w = (e.weights && e.weights.base!=null) ? e.weights.base : 1.0;
    if(e.weights && e.weights.byPlanetTag) for(const t of tags){
      const m = e.weights.byPlanetTag[t];
      if(m != null) w *= m;
    }
    total += w; return w;
  });
  let r = Math.random()*total, i=0;
  for(;i<avail.length;i++){ r -= ws[i]; if(r<=0) break; }
  return avail[Math.min(i, avail.length-1)];
}

// 执行层叠改 DSL
function applyEffect(eff, ctx){
  ctx = ctx || {};
  if(!eff) return '';
  const lines = [];
  // 1) Life 层
  if(eff.life){
    for(const k in eff.life){
      const v = eff.life[k];
      // k 与现 life.js 对应：fatigue/hp/oxygen/temperature/comfort/hunger（非 hp 走 Core.life）
      if(k==='hp'){ Core.life.hp = clamp((Core.life.hp||100)+v,0,Core.life.max||100); lines.push(`生命体征${v>0?'+':''}${v}`); }
      else if(k==='fatigue'){ Core.life.fatigue = clamp((Core.life.fatigue||0)+v,0,Core.life.maxFatigue||100); lines.push(v>=0?`疲劳+${v}`:`精力恢复${-v}`); }
      else if(Core.life[k] != null){
        const maxKey = (k==='comfort'||k==='temperature'||k==='oxygen'||k==='hunger') ? Core.life : {};
        const max = (Core.life.max && typeof Core.life.max==='object' && Core.life.max[k]) || (k==='temperature'?100:k==='comfort'?100:Core.life.max||100);
        Core.life[k] = clamp((Core.life[k]||0)+v,0,max);
        lines.push(`${lifeLabel(k)}${v>0?'+':''}${v}`);
      }
    }
  }
  // 2) Stock 层
  if(eff.stock){
    for(const k in eff.stock){
      const v = eff.stock[k];
      if(Core.resources[k] == null) Core.resources[k]=0;
      Core.resources[k] = Math.max(0, (Core.resources[k]||0)+v);
      const name = ({metal:'金属',organics:'有机物',fuel:'燃料',water:'水',energy:'能量',oxygen:'氧气',food:'食物'})[k]||k;
      lines.push(`${name}${v>0?'+':''}${fmt(v,0)}`);
    }
  }
  // 3) Drone
  if(eff.drone){
    if(eff.drone.cdReduce != null && Core.drone){
      Core.drone.cooldown = Math.max(0, (Core.drone.cooldown||0) - eff.drone.cdReduce);
      lines.push(`无人机冷却 -${eff.drone.cdReduce}s`);
    }
    if(eff.drone.cdAdd != null && Core.drone){
      Core.drone.cooldown = Math.max(0, (Core.drone.cooldown||0) + eff.drone.cdAdd);
      lines.push(`无人机冷却 +${eff.drone.cdAdd}s`);
    }
  }
  // 4) Signal tower
  if(eff.signal && eff.signal.progress){
    Core.signalTower = (Core.signalTower||0) + eff.signal.progress;
    lines.push(`信号塔进度 +${eff.signal.progress}%`);
  }
  // 5) Facilities
  if(eff.facilities){
    const f = eff.facilities;
    if(f.randomDowngrade && !ctx._skipDowngrade){
      const built = Object.keys(Core.buildings).filter(k=>Core.buildings[k] && Core.buildings[k].built);
      if(built.length){
        const pick = built[Math.floor(Math.random()*built.length)];
        Core.buildings[pick].level = Math.max(0, (Core.buildings[pick].level||1)-1);
        lines.push(`设施 ${FACILITIES[pick]?FACILITIES[pick].name:pick} -1 级`);
      }
    }
    if(f.cancelDowngrade){ ctx._skipDowngrade = true; lines.push('抢修完成，设施无损'); }
    if(f.cropPermanentBuff){
      Core.cropBuff = (Core.cropBuff||1)*(1+f.cropPermanentBuff);
      lines.push(`作物设施永久 +${Math.round(f.cropPermanentBuff*100)}% 产出`);
    }
    if(f.robotBuff){
      Core.robotBuffTimer = Math.max(Core.robotBuffTimer||0, (f.days||5)*DAY_SEC);
      Core.robotBuffMult = f.robotBuff;
      lines.push(`采集机 ${(f.days||5)} 天 ×${f.robotBuff}`);
    }
    if(f.robotDowntime){
      Core.robotDowntime = Math.max(Core.robotDowntime||0, f.hours||48*60); // h → 秒？先简单 48 小时=2 天 * DAY_SEC / 24
      Core.robotDowntimeUnits = Math.min(Core.robots, f.robotDowntime||2);
      lines.push(`${Core.robotDowntimeUnits||2} 台采集机临时停机`);
    }
    if(f.robotPermaBreak){
      Core.robots = Math.max(0, Core.robots - (f.robotPermaBreak||1));
      if(Core.buildings.robot && Core.robots<=0 && Core.buildings.robot.level>=1){
        Core.buildings.robot.level = Math.max(0, Core.buildings.robot.level-1);
      }
      lines.push(`采集机被拆毁 ${f.robotPermaBreak||1} 台`);
    }
    if(f.robotGlobalDebuff){
      Core.robotGlobalDebuff = (Core.robotGlobalDebuff||1) * (1-f.robotGlobalDebuff);
      lines.push(`采集机整体效率 ×${(1-f.robotGlobalDebuff).toFixed(2)}`);
    }
  }
  // 6) Planet buff/debuff（太阳封盖、电网覆盖减半、富饶度 buff）
  if(eff.planet){
    const P = eff.planet;
    if(P.solarDebuff){
      Core.solarDebuffHours = (Core.solarDebuffHours||0) + (P.hours||24);
      Core.solarDebuff = Math.min(Core.solarDebuff!=null?Core.solarDebuff:1, P.solarDebuff);
      lines.push(`太阳能产出 ×${P.solarDebuff} 持续 ${P.hours||24}h`);
    }
    if(P.solarDebuffHoursReduce){
      Core.solarDebuffHours = Math.max(0, (Core.solarDebuffHours||0) - P.solarDebuffHoursReduce);
      lines.push(`封盖缩短 ${P.solarDebuffHoursReduce}h`);
    }
    if(P.gridHalfHours){
      Core.gridHalfHours = (Core.gridHalfHours||0) + P.gridHalfHours;
      lines.push(`电网覆盖减半 ${P.gridHalfHours}h`);
    }
    if(P.gridHalfHoursReduce){
      Core.gridHalfHours = Math.max(0, (Core.gridHalfHours||0) - P.gridHalfHoursReduce);
      lines.push(`故障缩短 ${P.gridHalfHoursReduce}h`);
    }
    if(P.richnessBuff){
      Core.richnessBuffTimer = Math.max(Core.richnessBuffTimer||0, (P.days||7)*DAY_SEC);
      Core.richnessBuffMult = P.richnessBuff;
      lines.push(`星球富饶度 ×${P.richnessBuff} 持续 ${P.days||7} 天`);
    }
  }
  // 7) 概率 roll（只取命中条目；_triggerNegative 特殊：再抽一次负面事件立即触发）
  if(Array.isArray(eff.roll)){
    const rnd = Math.random(); let cum=0, hit=null;
    for(const entry of eff.roll){ cum += (entry.p||0); if(rnd<=cum){ hit=entry; break; } }
    if(!hit && eff.roll.length) hit = eff.roll[eff.roll.length-1];
    if(hit){
      if(hit.effect){
        if(hit.effect._triggerNegative){
          // 立即抽负面事件（忽略冷却，但仍然只抽 unlock 满足的）
          const neg = EVENT_POOL.filter(e=>e.tags&&e.tags.includes('negative') && (!e.unlock||!e.unlock.minRobots||Core.robots>=e.unlock.minRobots))[Math.floor(Math.random()*4)];
          if(neg){
            lines.push('… 响应捅了娄子！');
            setTimeout(()=>presentEvent(neg, { forceMandatoryOnly: true }), 800);
          }
        } else {
          const sub = applyEffect(hit.effect, ctx);
          if(sub) lines.push(sub);
        }
      }
    }
  }
  return lines.join(' · ');
}
function lifeLabel(k){ return ({fatigue:'疲劳',hp:'生命',oxygen:'氧气',temperature:'体温',comfort:'舒适',hunger:'饥饿'})[k]||k; }

// 核心：弹出决策卡片
let _eventLock = false;
function presentEvent(ev, opt){
  if(_eventLock) return;
  if(!ev) return;
  _eventLock = true;
  Core._pendingEvent = ev;

  const ov = $('eventOverlay');
  $('evEmoji').textContent = ev.emoji||'📜';
  $('evTitle').textContent = ev.title;
  $('evMeta').textContent  = `第 ${Core.day} 天 · ${Core.planet.emoji} ${Core.planet.name}`;
  $('evDesc').textContent  = ev.desc;

  // Mandatory 提示（玩家可见但不展示数值）
  const mandEl = $('evMandatory');
  if(ev.mandatory){
    const tips=[];
    if(ev.mandatory.life) tips.push('⚠ 生命体征受到影响');
    if(ev.mandatory.facilities && ev.mandatory.facilities.randomDowngrade) tips.push('⚠ 有设施会受到损坏');
    if(ev.mandatory.stock) tips.push('⚠ 仓库物资会有变化');
    if(ev.mandatory.planet) tips.push('⚠ 星球环境会临时变化');
    mandEl.textContent = tips.join('；');
  } else mandEl.textContent = '';

  const cs = $('evChoices'); cs.innerHTML='';
  ev.choices.forEach((c, idx)=>{
    const b = document.createElement('button');
    b.className = 'panel-btn';
    b.style.cssText = 'text-align:left;padding:14px 16px;font-size:14px;border-left:3px solid var(--accent)';
    b.innerHTML = `<div style="font-weight:bold">${String.fromCharCode(65+idx)}. ${c.label}</div>` +
                  (c.hint ? `<div style="font-size:12px;color:var(--ink-dim);margin-top:4px">${c.hint}</div>` : '');
    b.onclick = () => resolveEventChoice(idx, opt||{});
    cs.appendChild(b);
  });
  ov.classList.remove('hidden');
}

// 玩家选了一个选项
function resolveEventChoice(idx, opt){
  const ev = Core._pendingEvent; if(!ev){ _eventLock=false; return; }
  const ch = ev.choices[idx];
  const ctx = {};
  const parts = [];
  // mandatory（forceMandatoryOnly 用于 E09 触发负面：提示玩家，但仍可以跳过决策直接强制应用）
  if(ev.mandatory){ const s = applyEffect(ev.mandatory, ctx); if(s) parts.push(s); }
  // choice
  if(ch && ch.effect){ const s = applyEffect(ch.effect, ctx); if(s) parts.push(s); }
  // 写入日志
  Core.eventLog = Core.eventLog || [];
  Core.eventLog.unshift({
    day: Core.day, planet: Core.planet.name,
    emoji: ev.emoji, title: ev.title,
    desc: ev.desc, picked: (ch?`${String.fromCharCode(65+idx)}. ${ch.label}`:'—'),
    result: parts.join('；')||'无变化',
  });
  if(Core.eventLog.length > EVENT_RULE.logCap) Core.eventLog.pop();

  // 冷却
  EVENT_CD[ev.id] = (ev.cooldown!=null)? ev.cooldown : 2;
  // toast 简洁提示
  toast(`${ev.emoji} ${ch?ch.label:'事件'}：${parts.join('；')||'无变化'}`.slice(0,80));
  // 关闭
  $('eventOverlay').classList.add('hidden');
  Core._pendingEvent = null;
  _eventLock = false;
  // 触发后续重绘
  if(game){ game.events.emit('hudRefresh'); }
}

// 每日结算末调用 rollEvent
function maybeTriggerDailyEvent(){
  if(_eventLock) return;
  // 全局 tick 内冷却推进：每推进 1 天扣一次（调用方保证 1 天 1 次）
  for(const k in EVENT_CD) EVENT_CD[k] = Math.max(0, EVENT_CD[k]-1);
  const e = rollEvent();
  if(e) presentEvent(e);
}

// 日志面板
function openEventLog(){
  const list = $('logList'); list.innerHTML='';
  const arr = (Core.eventLog||[]);
  if(arr.length===0){ list.innerHTML='<p style="font-size:13px;color:var(--ink-dim)">还没有发生过事件。</p>'; }
  arr.forEach(log=>{
    const el = document.createElement('div');
    el.style.cssText='border:1px solid var(--line);border-radius:12px;padding:12px;background:var(--panel-soft)';
    el.innerHTML = `
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">
        <span style="font-size:22px">${log.emoji||'📜'}</span>
        <div style="flex:1">
          <div style="font-weight:bold;font-size:14px">${log.title} <span style="color:var(--ink-dim);font-weight:400;font-size:12px;margin-left:6px">第 ${log.day} 天 · ${log.planet}</span></div>
          <div style="font-size:12px;color:var(--accent);margin-top:2px">选择：${log.picked}</div>
        </div>
      </div>
      <p style="margin:6px 0 4px;font-size:13px;color:#d6ddff;line-height:1.5">${log.desc}</p>
      <div style="font-size:12px;color:var(--good);line-height:1.6">结果：${log.result||'无变化'}</div>
    `;
    list.appendChild(el);
  });
  $('logOverlay').classList.remove('hidden');
}

// 把 planet buff 接到结算（solarDebuffHours 等）：在 updateHud 开头推进
function tickPlanetBuffs(dt){
  // dt 秒
  if(Core.solarDebuffHours > 0){
    Core.solarDebuffHours = Math.max(0, Core.solarDebuffHours - dt/3600);
    if(Core.solarDebuffHours===0) Core.solarDebuff = 1;
  }
  if(Core.gridHalfHours > 0){
    Core.gridHalfHours = Math.max(0, Core.gridHalfHours - dt/3600);
  }
  if(Core.richnessBuffTimer > 0){
    Core.richnessBuffTimer = Math.max(0, Core.richnessBuffTimer - dt);
    if(Core.richnessBuffTimer===0) Core.richnessBuffMult = 1;
  }
  if(Core.robotBuffTimer > 0){
    Core.robotBuffTimer = Math.max(0, Core.robotBuffTimer - dt);
    if(Core.robotBuffTimer===0) Core.robotBuffMult = 1;
  }
  if(Core.robotDowntime > 0){
    Core.robotDowntime = Math.max(0, Core.robotDowntime - dt/3600);
    if(Core.robotDowntime===0) Core.robotDowntimeUnits = 0;
  }
}
// 太阳能产出接 solarDebuff（覆盖 planet 结算），在 solarOut 公式位置叠加
// 电网减半接入：在 rebuildPowerSources 时以 Core.gridHalfHours>0 作为 coverage×0.5

/* ---------- 星空装饰 ---------- */
function spawnStars(el, n){
  el.innerHTML='';
  for(let i=0;i<n;i++){
    const s=document.createElement('div'); s.className='star';
    const size=rand(1,2.6);
    s.style.left=rand(0,100)+'%'; s.style.top=rand(0,100)+'%';
    s.style.width=size+'px'; s.style.height=size+'px';
    s.style.animationDelay=rand(0,3)+'s';
    el.appendChild(s);
  }
}

/* 每帧运行时也同步少量 DOM（资源在 HUD） */
window.renderMap=renderMap; window.Core=Core;