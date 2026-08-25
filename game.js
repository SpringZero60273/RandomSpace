/* ============================================================
 * 《随机空间 · RandomSpace》 游戏逻辑
 * 架构：系统层(state) 与 Phaser 渲染层(场景) 分离
 *      待处置：CORE 为纯状态系统，Phaser 场景只负责显示与输入
 * ============================================================ */
"use strict";

/* 全局纯工具（$ / clamp / fmt / rand / parseC）已抽取至 src/game/util.js，
 * 本文件自类声明等逻辑起直接使用，加载顺序须保证 util.js 先行。 */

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
const WIND_CFG = _cfg("balance", (d) => d.wind);            // M5-5 风速刷新(m/s)
const OXYGEN = _cfg("balance", (d) => d.oxygen);            // M5-5 氧气(cm³，真实数值)
const METAB = _cfg("balance", (d) => d.metabolism);         // M5-10 水/饱食克代谢基准
const INTERACT = _cfg("balance", (d) => d.interact);        // M5-5 舱内/采集交互时长
const DRONE_CTRL = _cfg("balance", (d) => d.droneCtrl);     // M5-5 无人机远程操控效率
const DRONE_STATION = _cfg("balance", (d) => d.droneStation); // M5-7 无人机站/无人机参数
const PROGRESS = _cfg("balance", (d) => d.progress);         // M5-7 交互读条(现实秒)
const BUILD_CFG = _cfg("balance", (d) => d.build);          // M5-4 建造系统(交互施工/多台/升级)
/* M5-4 设施多台：返回某类型的实例数组（兼容旧单实例对象），供 Core.lvl/eff/遍历使用 */
function buildsOf(k){
  const arr=Core.buildings[k];
  if(!arr) return [];
  return Array.isArray(arr) ? arr : [arr];
}
// M5-4 已建成设施总台数
function sumInstances(){
  let n=0;
  for(const k in Core.buildings){ for(const b of buildsOf(k)) if(b&&b.built) n++; }
  return n;
}
/* 单事件冷却表：提前以 var 提升声明，避免 boot 期自动存档访问 EVENT_CD 触发 TDZ */
var EVENT_CD = {};

/* ============================================================
 * M5-7 无人机站系统：每座已建成的"无人机站"(robot 设施)内含
 * 1 台采集无人机(飞行器) + 1 台探索无人机(履带车)。
 * 电量：空闲充电 10%/游戏小时；外出任务 10 游戏小时、耗 10%/小时，耗尽返航。
 * ============================================================ */
// 确保 Core.stations 与已建成无人机站一一对应（建造/拆除/读档后调用）
function syncStations(){
  Core.stations = Core.stations||{};
  const ids = new Set();
  for(const b of buildsOf('robot')){
    if(!b || !b.built) continue;
    ids.add(b.id);
    if(!Core.stations[b.id]){
      Core.stations[b.id]={
        level: b.level||1,
        collect:{ battery:0, state:'idle', tripH:0, manualH:0, eventAcc:0 },
        explore:{ battery:0, state:'idle', tripH:0 },
      };
    } else {
      Core.stations[b.id].level = b.level||1;
    }
  }
  for(const id in Core.stations){ if(!ids.has(id)) delete Core.stations[id]; }
  Core.robots = ids.size;   // 采集无人机总数 = 无人机站数
}
// 探索无人机返航：结算本趟探索度
function finishExploreTrip(st){
  const gain = DRONE_STATION.exploreTripGain + (st.level-1)*DRONE_STATION.exploreLevelMult;
  if(Core.planet && Core.planet.explored==null) Core.planet.explored=0;
  if(Core.planet){ Core.planet.explored = clamp((Core.planet.explored||0)+gain, 0, 100); }
  toast(`🗺 探索无人机返航，探索度 +${gain.toFixed(2)}%（当前 ${(Core.planet?Core.planet.explored:0).toFixed(1)}%）`);
  logEvent('🗺','探索无人机返航', `探索度 +${gain.toFixed(2)}%`, `当前 ${(Core.planet?Core.planet.explored:0).toFixed(1)}%`);
}
// 采集无人机外出期间：每小时事件判定（金属/有机物/无发现）
function collectDroneEvent(st){
  const r=Math.random(), c=DRONE_STATION;
  if(r >= c.collectChance) return;                 // 70% 概率无事发生
  const rr=Math.random();
  let type=null, gain=0;
  const lvlMul = 1 + (st.level-1)*c.collectLevelMult;
  if(rr < c.collectMetalW){ type='metal'; gain=c.collectMetalAmt*lvlMul; }
  else if(rr < c.collectMetalW+c.collectOrgW){ type='organics'; gain=c.collectOrgAmt*lvlMul; }
  // 20% 权重：什么也没遇到
  if(!type) return;
  const manual = (st.collect.manualH>0);
  if(manual) gain *= c.manualMult;                 // 手动操控 ×4
  storeAdd(type, gain);
  // 后台执行：仅记日志，不打断游戏
  logEvent(type==='metal'?'🪙':'🌿', `采集无人机收获${type==='metal'?'金属':'有机物'}`,
    `+${gain.toFixed(1)} kg`, manual?'手动×4':'自动');
}
// 无人机站每帧结算：充电 / 外出耗电与返航 / 采集事件 / 手动时效
function tickStations(dayRate){
  if(!Core.stations) return;
  const gHours = dayRate*24;                        // 本帧经过的游戏小时
  if(gHours<=0) return;
  for(const id in Core.stations){
    const st=Core.stations[id];
    // 探索无人机
    const ex=st.explore;
    if(ex.state==='out'){
      ex.battery = clamp(ex.battery - DRONE_STATION.drainPerHour*gHours, 0, 100);
      ex.tripH -= gHours;
      if(ex.tripH<=0 || ex.battery<=0){ ex.state='idle'; ex.tripH=0; finishExploreTrip(st); }
    } else {
      ex.battery = clamp(ex.battery + DRONE_STATION.chargePerHour*gHours, 0, 100);
      if(ex.battery>=100){ ex.state='out'; ex.tripH=DRONE_STATION.tripHours; }   // 充满即自动出勤
    }
    // 采集无人机
    const col=st.collect;
    if(col.manualH>0) col.manualH = Math.max(0, col.manualH - gHours);
    if(col.state==='out'){
      col.battery = clamp(col.battery - DRONE_STATION.drainPerHour*gHours, 0, 100);
      col.tripH -= gHours;
      col.eventAcc = (col.eventAcc||0) + gHours;
      while(col.eventAcc>=1){ col.eventAcc-=1; collectDroneEvent(st); }
      if(col.tripH<=0 || col.battery<=0){ col.state='idle'; col.tripH=0; }
    } else {
      col.battery = clamp(col.battery + DRONE_STATION.chargePerHour*gHours, 0, 100);
      if(col.battery>=100){ col.state='out'; col.tripH=DRONE_STATION.tripHours; }
    }
  }
}

/* 手动墙体碰撞（M5-4 修复穿墙）：玩家命中墙体矩形则返回 true（阻止进入该点） */
function resolveWallCollision(scene, px, py){
  const R=8;   // 玩家碰撞半径（贴合 setCircle 视觉）
  for(const w of (scene._wallBodies||[])){
    // 墙体矩形（Phaser Rectangle 有 x/y/width/height，原点居中）
    const hw=w.width/2, hh=w.height/2;
    const minX=w.x-hw-R, maxX=w.x+hw+R, minY=w.y-hh-R, maxY=w.y+hh+R;
    if(px>minX && px<maxX && py>minY && py<maxY) return true;
  }
  return false;
}
// M5-17 野外障碍（资源点/树/石/湖）碰撞：玩家半宽 8px，障碍为矩形箱
function hitsObstacle(scene, px, py){
  const R=8;
  for(const o of (scene._obstacles||[])){
    if(px>o.cx-o.hw-R && px<o.cx+o.hw+R && py>o.cy-o.hh-R && py<o.cy+o.hh+R) return true;
  }
  return false;
}

/* 是否"在舱室内"：处于主舱矩形 或 出入口气闸缓冲室 内即视为室内（免氧耗/减速）
 * 舱室中心=基地原点 BASE_R */
function isInCabin(wx, wy){
  if(Math.abs(wx-BASE_R)<=STATION.w/2 && Math.abs(wy-BASE_R)<=STATION.h/2) return true;
  // 出入口外挂的小型"气闸缓冲室"
  const ax=BASE_R, ay=BASE_R+STATION.h/2+STATION.airlockH/2;
  return Math.abs(wx-ax)<=STATION.doorW/2 && Math.abs(wy-ay)<=STATION.airlockH/2;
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

// M6-3 当前脚下地表材质 → 步音 key（草/泥/沙/冰/石）；草地内随机出现泥地斑块
function surfaceStepKey(){
  const bio = planetBiome(Core.planet);
  if(bio==='grass') return Math.random()<0.35 ? 'dirt' : 'grass';
  if(bio==='desert') return 'sand';
  if(bio==='snow')   return 'ice';
  if(bio==='ocean')  return 'dirt';
  return 'rock';
}

/* M5-3 像素风格地表：二维 value noise（平滑插值 + 无缝平铺）
 * 返回函数 (x,y) → [0,1] 连续噪声值，用于决定结晶颜色（草地/泥土等） */
function makeValueNoise(seed){
  const size=128, grid=new Float32Array(size*size);
  let s=seed>>>0;
  const rnd=()=>{ s=(s*16807)%2147483647; return s/2147483647; };
  for(let i=0;i<grid.length;i++) grid[i]=rnd();
  const lerp=(a,b,t)=>a+(b-a)*t, smooth=t=>t*t*(3-2*t);
  const at=(x,y)=>grid[((x%size)+size)%size + ((y%size)+size)%size*size];
  return function(x,y){
    const xi=Math.floor(x), yi=Math.floor(y), xf=x-xi, yf=y-yi;
    const sx=smooth(xf), sy=smooth(yf);
    return lerp(lerp(at(xi,yi),at(xi+1,yi),sx), lerp(at(xi,yi+1),at(xi+1,yi+1),sy), sy);
  };
}
// 用噪声把 0..1 值分段成"表地块色阶"（草↔泥 过渡）
function groundBlock(bio, v, d, cx, cy){
  // v=低频主地块（grass 决定草/泥），d=高频细节决定明暗；cx/cy 为全局像素坐标
  // 舱室矩形（中心 BASE_R，半宽半高+边沿余量）内 → 铺夯实地坪色
  const nearBase = Math.abs(cx-BASE_R)<=STATION.w/2+24 && Math.abs(cy-BASE_R)<=STATION.h/2+24;
  if(bio==='grass'){
    if(nearBase) return [0x8a6a3b,0xa57c4f][d<0.5?0:1];          // 舱室地坪
    if(v<0.30){ const c=[0x7a5230,0x9a6b3f,0xb0865a]; return c[Math.floor(d*3)%3]; }  // 裸露泥土
    const c=[0x2b8a3e,0x2f9e44,0x37b24d,0x40c057,0x51cf66];      // 草地色阶
    return c[Math.floor(d*5)%5];
  }
  if(bio==='desert'){ const c=[0xe0c07a,0xedd4a0,0xd9b26b]; return c[Math.floor(d*3)%3]; }
  if(bio==='snow'){   const c=[0xdce6f5,0xffffff,0xc3d4ec]; return c[Math.floor(d*3)%3]; }
  const c=[0x5a6a7a,0x6b7b8c,0x778899]; return c[Math.floor(d*3)%3];
}

/* M5-3 像素地块贴图：以建筑网格为"大方块"，每大方块内部再细分 16×16 微块着色。
 * 生成一张离屏 Canvas 作为 Phaser 纹理，再以单个贴图 sprite 平铺，避免上万矩形拖慢渲染。 */
function layoutPixelGround(scene, bio, seed){
  const CELL = (window.SimGrid && SimGrid.CELL) ? SimGrid.CELL : 70;  // 建筑网格边长
  const SUB = 16;                    // 每个建筑网格大方块内细分 16×16 像素微块
  const ms = CELL / SUB;             // 微块世界边长(≈4.375px)
  const wc = Math.ceil(WORLD_W / ms), hc = Math.ceil(WORLD_H / ms);   // 画布微块数
  const cv = document.createElement('canvas'); cv.width = wc; cv.height = hc;
  const ctx = cv.getContext('2d');
  const nV = makeValueNoise(seed), nD = makeValueNoise(seed * 31 + 7);
  const kBase = 1 / (CELL * 3);      // 低频主地块：约每 3 格（212px）一个草/泥档
  const kDet  = 1 / (CELL * 0.55);   // 高频细节：单格内多档明暗
  for (let my = 0; my < hc; my++) {
    for (let mx = 0; mx < wc; mx++) {
      const x = mx * ms, y = my * ms;              // 该微块的世界坐标（与建筑网格同原点）
      const v = nV(x * kBase, y * kBase);
      const d = nD(x * kDet + 3.1, y * kDet + 3.1);
      const col = groundBlock(bio, v, d, x, y);
      ctx.fillStyle = '#' + col.toString(16).padStart(6, '0');
      ctx.fillRect(mx, my, 1, 1);
    }
  }
  const key = 'ground_' + bio + '_' + seed;
  if (scene.textures.exists(key)) scene.textures.remove(key);
  const tex = scene.textures.addCanvas(key, cv);
  tex.setFilter(Phaser.Textures.FilterMode.NEAREST);   // 像素风：微块边缘硬切不模糊
  const t = scene.add.image(0, 0, key).setOrigin(0).setDepth(1);
  t.setScale(WORLD_W / wc, WORLD_H / hc);              // 每微块放大为 ms 世界像素
  t.setPosition(0, 0);
}

/* M5-16 湖泊 64×64 像素贴图：淡蓝水体 + 铁约束在水面内的白色浪条，岸环浪白/土色交错。
 * 生成 3 个变体共享缩放铺放，避免浪条越出湖面 */
let _lakeKeys=[];
function lakePixelTex(scene){
  if(_lakeKeys.length && scene.textures.exists(_lakeKeys[0])) return _lakeKeys;
  const S=64;
  const build=(seed)=>{
    const cv=document.createElement('canvas'); cv.width=cv.height=S; const g=cv.getContext('2d');
    let st=(seed>>>0)||1; const rnd=()=>{ st=(st*1103515245+12345)>>>0; return st/0xffffffff; };
    const cx=31.5, cy=31.5, img=g.createImageData(S,S), d=img.data;
    const set=(x,y,c)=>{ const i=(y*S+x)*4; d[i]=c>>16&255; d[i+1]=c>>8&255; d[i+2]=c&255; d[i+3]=255; };
    for(let y=0;y<S;y++) for(let x=0;x<S;x++){
      const dx=x-cx, dy=y-cy, dist=Math.sqrt(dx*dx+dy*dy);
      if(dist<=27){
        let col;
        if(dist<=11) col=0x8fd5e0;
        else if(dist<=17) col=0xa9e0ea;
        else if(dist<=22) col=0xc4e9ee;
        else if(dist<=24.5) col=0xd8eef0;
        else col = (((x^y)&3)<2) ? 0xe8f7f9 : 0x8a744f;   // 岸环：浪白/土色像素交错
        if(rnd()<0.22) col = col - 0x0a0a08;              // 微弱噪点
        set(x,y,col);
      }
    }
    // 浪花白条：约束水面内 dist<=19.5
    for(let i=0;i<9;i++){
      const ang=rnd()*Math.PI*2, rr=Math.sqrt(rnd())*18;
      const wx=cx+Math.cos(ang)*rr, wy=cy+Math.sin(ang)*rr*0.82;
      const y0=Math.round(wy), len=6+((rnd()*8)|0);
      for(let k=0;k<len;k++){ const xx=Math.round(wx-len/2+k);
        if(Math.hypot(xx-31.5,y0-31.5)<=19.5) set(xx,y0,0xf4ffff); }
    }
    // 岸沿碎白条（约束 ri 22~27.5，不越出水域外）
    for(let i=0;i<8;i++){ const ang=rnd()*Math.PI*2, rr=23+rnd()*3;
      const w=Math.round(cy+Math.sin(ang)*rr*0.82), len=5+((rnd()*6)|0);
      const x0=Math.round(cx+Math.cos(ang)*rr-len/2);
      for(let k=0;k<len;k++){ const xx=x0+k, dd=Math.hypot(xx-cx,w-cy);
        if(dd>=22 && dd<=27.5) set(xx,w,0xeffbff); } }
    g.putImageData(img,0,0);
    return cv;
  };
  _lakeKeys=[];
  for(let i=0;i<3;i++){ const nm='lake_px'+i; scene.textures.addCanvas(nm, build(i*17+5)); _lakeKeys.push(nm); }
  return _lakeKeys;
}
function placeLake(scene,x,y,size){
  const keys=lakePixelTex(scene); const key=keys[(Math.random()*keys.length)|0];
  scene.add.image(x,y,key).setScale(size/64, size*0.72/64).setDepth(1.6);
  scene._obstacles.push({ cx:x, cy:y, hw:size*0.62, hh:size*0.45 });   // M5-17 湖泊碰撞箱（椭圆近似）
}

/* M5-13 地表装饰：按生物群系点缀岩石/树木/灌木/湖泊等，
 * 沙漠为沙色岩石+枯萎灌木+干涸河床，极寒为苔藓+冰块+雪堆。
 * 用单个 graphics 绘制置于地表(1)与设施(3)之间，并避开基地主舱区。
 * 种子派生确定性随机，重进星球装饰保持稳定。 */
function addBiomeProps(scene, bio, seed){
  if(!scene._obstacles) scene._obstacles=[];   // M6-2 兜底：防止任何早期调用路径仍未初始化
  let s=(seed>>>0)||7;
  const rnd=()=>{ s=((s*1103515245)+12345)>>>0; return s/0xffffffff; };
  const spot=()=>{ const a=rnd()*Math.PI*2, r=300+rnd()*950;   // 距基地中心分布带
    return [BASE_R+Math.cos(a)*r, BASE_R+Math.sin(a)*r]; };
  const g=scene.add.graphics().setDepth(1.6);
  // 预制形状（M5-14 精细化像素风：矩形取块堆叠/多层同心环，全部不透明）
  const tree=(x,y,size)=>{ const tr=size*0.32;
    // 树干 + 根影
    g.fillStyle(0x6f4a26,1).fillRect(x-3, y-size*0.9, 6, size*1.1);
    g.fillStyle(colorFade(0x6f4a26,-0.35),1).fillRect(x-tr*0.5, y+size*0.12, tr+3, 5);
    // 树冠：下→上 深→浅，像素块逐层收窄成"针叶尖塔"
    g.fillStyle(0x2c5f2c,1).fillRect(x-size*0.9, y-size*1.6, size*1.8, size*0.62);
    g.fillStyle(0x46853b,1).fillRect(x-size*0.66,y-size*2.15,size*1.32,size*0.58);
    g.fillStyle(0x5f9e48,1).fillRect(x-size*0.36,y-size*2.68,size*0.74,size*0.56);
    // 顶部高光
    g.fillStyle(0x7db859,1).fillRect(x-size*0.14,y-size*2.96,size*0.28,size*0.28); };
  const rock=(x,y,size,col)=>{ const r=size;
    // 形状不规则：多块错位矩形拼出棱角
    g.fillStyle(colorFade(col,0.34),1).fillRect(x-r*(1+rnd()*0.6), y-r*(0.5+rnd()*0.3), r*(1.8+rnd()*0.8), r*(1.1+rnd()*0.3)); // 受光
    g.fillStyle(col,1).fillRect(x-r*(0.6+rnd()*0.3), y-r*(0.35+rnd()*0.25), r*(1.3+rnd()*0.5), r*(0.8+rnd()*0.3));         // 主体
    g.fillStyle(colorFade(col,-0.4),1).fillRect(x-r*(0.2+rnd()*0.2), y+r*0.1, r*(0.6+rnd()*0.3), r*0.5);                    // 底部阴影
    g.fillStyle(colorFade(col,0.62),1).fillRect(x-r*0.55, y-r*0.7, r*(0.2+rnd()*0.15), r*0.12);                            // 高光
    if(rnd()<0.4){ g.fillStyle(colorFade(col,0.2),1).fillRect(x+r*0.3, y-r*0.2, r*0.4, r*0.18); }                           // 偶尔附块
  };
  const bush=(x,y,size,col)=>{ g.fillStyle(colorFade(col,-0.28),1).fillRect(x-size, y-size*0.6, size*2, size*1.2);
    g.fillStyle(col,1).fillRect(x-size*0.8, y-size*0.75, size*1.6, size*1.05);
    g.fillStyle(colorFade(col,0.38),1).fillRect(x-size*0.45, y-size*0.85, size*0.9, size*0.62); };
  const moss=(x,y)=>{ for(let a=0;a<6;a++) g.fillStyle(colorFade(0x5a7a4a,rnd()*0.3),0.85)
      .fillCircle(x+(rnd()-0.5)*34,y+(rnd()-0.5)*30,5+rnd()*5); };
  const K=12+Math.floor(rnd()*8);
  if(bio==='grass'){
    for(let i=0;i<K;i++){ const [x,y]=spot(); const t=rnd();
      if(t<0.34){ const sz=20+rnd()*13; tree(x,y,sz); scene._obstacles.push({cx:x,cy:y-sz*0.4,hw:sz*0.7,hh:sz*1.15}); }
      else if(t<0.55){ const sz=8+rnd()*10; rock(x,y,sz, rnd()<0.5?0x9a8a6a:0x8a7a5c); scene._obstacles.push({cx:x,cy:y,hw:sz*1.15,hh:sz*0.85}); }
      else if(t<0.78){ const sz=11+rnd()*9; bush(x,y,sz, rnd()<0.4?0x3fae5a:0x2f9e44); scene._obstacles.push({cx:x,cy:y,hw:sz*0.9,hh:sz*0.9}); }
      else { placeLake(scene,x,y,150+rnd()*70); }
    }
  } else if(bio==='rock'){
    for(let i=0;i<K;i++){ const [x,y]=spot(); const sz=10+rnd()*12; rock(x,y,sz, rnd()<0.5?0x8a8f9c:0x767b8a); scene._obstacles.push({cx:x,cy:y,hw:sz*1.15,hh:sz*0.85}); }
  } else if(bio==='desert'){
    for(let i=0;i<K;i++){ const [x,y]=spot();
      if(rnd()<0.55){ const sz=9+rnd()*11; rock(x,y,sz, 0xcf9c4e+((rnd()*0x30303)|0)); scene._obstacles.push({cx:x,cy:y,hw:sz*1.15,hh:sz*0.85}); }
      else { const sz=7+rnd()*7; bush(x,y,sz, 0xad8a4a); scene._obstacles.push({cx:x,cy:y,hw:sz*0.9,hh:sz*0.9}); }
    }
    // 干涸河床：一条蜿蜒沙沟穿过地表
    let px=BASE_R-760, py=BASE_R+rnd()*240;
    for(let k=0;k<16;k++){ g.fillStyle(0xc9a24b,0.5); g.fillEllipse(px,py,240,32);
      g.fillStyle(0x8a6a2a,0.25); g.fillEllipse(px,py,240,8);
      px+=95+(rnd()-0.5)*40; py+=(rnd()-0.5)*120; }
  } else if(bio==='snow'){
    for(let i=0;i<K;i++){ const [x,y]=spot(); const t=rnd();
      if(t<0.4){ moss(x,y); }
      else if(t<0.66){ g.fillStyle(0xbfe8ff,0.78); g.fillRect(x-10,y-6,22+rnd()*16,12+rnd()*10); }
      else { g.fillStyle(0xffffff,0.95); g.fillEllipse(x,y,52+rnd()*34,22+rnd()*16); }
    }
  }
  return g;
}
// M5-13 颜色明暗辅助：在 base 色上按 f 向白色偏移（高光），供装饰高光/阴影
function colorFade(base,f){
  const r=(base>>16)&255, g=(base>>8)&255, b=base&255;
  const m=(c)=>Math.min(255, c+(255-c)*f);
  return (m(r)<<16)|(m(g)<<8)|m(b);
}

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
    if(near){ el.style.display='block'; el.textContent = `${scene.pods[near].emoji} ${scene.pods[near].name} · 点击 = ${scene.pods[near].tip}`; }
    else { el.style.display='none'; el.textContent=''; }
  }
}

// M5-10 活动倍率 → 氧/水/饱食 消耗倍数：
//   氧：运动或交互 ×2，休眠 ×0.5；水：交互 ×2，休眠 ×0.5；饱食：运动或交互 ×2，休眠 ×0.5
function metabMult(sleeping, moving, interacting){
  return {
    o2:    sleeping?0.5 : ((moving||interacting)?2:1),
    water: sleeping?0.5 : (interacting?2:1),
    food:  sleeping?0.5 : ((moving||interacting)?2:1),
  };
}
// 某体征每游戏小时的百分比消耗（由每小时克/毫升基准 ÷ 容量换算）
function metabPctPerHour(key, mult){
  if(key==='oxygen') return (OXYGEN.baseMLmin*60 / OXYGEN.capML) * 100 * mult;   // ml/min→ml/h → 瓶%
  const m = METAB[key];
  return (m.baseGperH / m.capGram) * 100 * mult;                                  // g/h → 容量%
}

// M5-5 推进交互时长：Core.time 前进 mins 分钟(1 分钟=60 游戏秒)，并按该时段生命体征演算推演
// M5-10 使用新代谢模型：交互倍率，氧按瓶/库，水食按克→%
function advanceInteractionTime(mins){
  const V=VITALS_DEF, hours=mins/60;            // 交互时长(游戏小时)
  Core.time += mins*60;                         // 游戏时间前进 mins*60 秒
  Core.day = Math.floor(Core.time/DAY_SEC)+1;
  const scene=game && game.scene.getScene('Play');
  const inCab=scene && scene.player ? isInCabin(scene.player.x, scene.player.y) : false;
  const m = metabMult(false, false, true);      // 交互中(采集)：水 ×2，氧/饱食 ×(运动或交互)=×2
  // 氧：舱内从基地氧库呼吸/瓶回满；出舱只用自带瓶（不耗基地氧库）
  const o2pct = metabPctPerHour('oxygen', m.o2) * hours;
  if(inCab){
    const o2ml = o2pct/100 * OXYGEN.capML, st = Core.resources.oxygen||0;
    if(st >= o2ml){ Core.resources.oxygen = st - o2ml; Core.vitals.oxygen = V.oxygen.max; }
    else { Core.resources.oxygen = 0; Core.vitals.oxygen = clamp(Core.vitals.oxygen - o2pct, 0, V.oxygen.max); }
  } else {
    Core.vitals.oxygen = clamp(Core.vitals.oxygen - o2pct, 0, V.oxygen.max);
  }
  // 水分 / 饱食：按交互倍率消耗
  Core.vitals.water = clamp(Core.vitals.water  - metabPctPerHour('water', m.water) * hours, 0, V.water.max);
  Core.vitals.food  = clamp(Core.vitals.food   - metabPctPerHour('food',  m.food )  * hours, 0, V.food.max);
  // M5-6 交互疲劳：交互期间按 6.25%/游戏小时 快速累积（+被动基准）
  Core.vitals.fatigue= clamp(Core.vitals.fatigue + (INTERACT.fatiguePerHour + V.fatigue.rise)*hours, 0, V.fatigue.max);
}

// M5-7 交互读条 UI：现实倒计时进度条（update 每帧调用刷新）
function showProgress(remain, totalSec, label){
  const wrap=$('progressWrap'); if(!wrap) return;
  wrap.classList.remove('hidden');
  if(label!=null && $('progressLabel')) $('progressLabel').textContent = label;
  if($('progressFill')) $('progressFill').style.width = (totalSec>0 ? (1-Math.max(0,remain)/totalSec)*100 : 100)+'%';
  if($('progressPct')) $('progressPct').textContent = Math.max(0, Math.ceil(remain))+'s';
}
function hideProgress(){
  const wrap=$('progressWrap'); if(wrap) wrap.classList.add('hidden');
}

// M5-8 休眠状态显示：progressBars 展示剩余睡眠时长
function sleepShow(fatigue, hide){
  const wrap=$('progressWrap'); if(!wrap) return;
  if(hide){ wrap.classList.add('hidden'); return; }
  wrap.classList.remove('hidden');
  const scene=game && game.scene.getScene('Play');
  const remain = scene && scene._sleepTargetHr!=null
    ? Math.max(0, (scene._sleepTargetHr - (scene._sleepElapsedHr||0))).toFixed(1)
    : Math.max(0, (fatigue||0)).toFixed(0);
  const rest = scene && scene._sleepTargetHr!=null
    ? (100 - clamp((scene._sleepElapsedHr||0) / Math.max(1,scene._sleepTargetHr) * 100, 0, 100))
    : (100-(fatigue||0));
  if($('progressLabel')) $('progressLabel').textContent = `🛏 睡眠中 · 剩余 ${remain} 游戏小时`;
  if($('progressFill')) $('progressFill').style.width = rest + '%';
  if($('progressPct')) $('progressPct').textContent = `现实1s=游戏30分钟`;
}

// M5-7 唤醒：结束休眠（移动 / Esc / 读条结束 / 疲劳清空均触发）
function wakeUp(){
  const scene=game && game.scene.getScene('Play');
  if(!scene) return;
  const wasSleeping = scene._sleeping;
  scene._sleeping=false; scene._interact=null; hideProgress();
  // M5-14 醒来恢复站姿
  if(scene.player && scene.textures && scene.textures.exists('astro')) scene.player.setTexture('astro');
  if(wasSleeping){ toast('☀️ 已醒来'); logEvent('🌅', '醒来', '结束休眠，回到现实时间流速', '睡眠可快速消除疲劳'); }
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

// 当前相位名（M5-15 按自定义时段）：5-7 清晨 / 7-17 白天 / 17-20 黄昏 / 20-次日5 黑夜
function phaseNameNow(){
  const hr = (Core.time % DAY_SEC) / 60;   // 当日游戏小时（1 游戏小时 = 60 游戏秒）
  if(hr>=5 && hr<7)  return 'dawn';
  if(hr>=7 && hr<17) return 'day';
  if(hr>=17 && hr<20)return 'dusk';
  return 'night';                            // 20~24 与 0~5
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

/* M5-3 昼夜光照：根据相位+天气返回叠加遮罩参数（MULTIPLY 混合） */
function lightingParams(){
  let color=0xffffff, a=0;
  const ph=phaseNameNow();
  if(ph==='dawn'){ color=0x4a3a7a; a=0.10; }      // 黎明：淡紫
  else if(ph==='dusk'){ color=0x7a3012; a=0.20; } // 黄昏：橙红
  else if(ph==='night'){ color=0x10245a; a=0.46; }// 黑夜：深蓝
  const w=Core.weather && Core.weather.key;
  if(w==='overcast'){ a+=0.05; }
  else if(w==='sand'){ a+=0.10; color=0x6a4a1e; }
  else if(w==='storm'){ a+=0.18; color=0x1a1a3a; }
  return { color:color, alpha:Math.min(a,0.62) };
}
function updateLighting(scene){
  if(!scene || !scene.lightOverlay) return;
  const p=lightingParams();
  // M5-13 修复：遮罩 alpha 由 setAlpha 统一控制（创建时 setAlpha(0) 曾使遮罩永远不可见）
  scene.lightOverlay.setAlpha(p.alpha);
  scene.lightOverlay.setFillStyle(p.color, 1);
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
  resources:{ metal:600, organics:100, energy:20, fuel:120, water:20, oxygen:OXYGEN.initialML, silicon:0, siliconFuel:0 },
  // M5-10 资源展示单位（可点击循环切换）
  resUnit:{ metal:'kg', organics:'kg', water:'kg', oxygen:'l', energy:'MJ', fuel:'l' },
  vitals:Object.assign({}, START_LIFE),   // M4-1 前难后易：起始生命缓冲来自数据层
  buildings:{},                     // key -> { level, built, gx, gy, w, h }
  planetStash:{},                   // M2-3 各星球分片快照 { name -> { buildings, resources } }
  cargoManifest:null,               // M2-3 当前装载清单临时状态 { target, loads:{key->amount} }
  robots:0,                         // M5-7 采集无人机总数（= 无人机站数），不再有环绕漫游
  stations:{},                      // M5-7 无人机站表：id -> { level, collect, explore }
  showPowerRange:false,             // M5-8 电力范围显示开关（默认关闭）
  starmap:{ stage:-1, finished:false },   // M4-2 星门状态机：-1 未启动，0/1/2 阶段，finish=已点火连接母星
  /* 探索无人机状态（M1-3 旧系统，M5-7 已改为无人机站内探索无人机，保留字段兼容存档） */
  drone:{ state:'idle', tx:0, ty:0, cd:0, found:0, enriched:new Set() },
  wind:1.0,                     // M5-4 当前风速系数（随风速变化，供风力发电机）
  weather:null,                 // 当前天气 { key, remain }
  rng:12345,
  seed(planets){ this.planets=planets; },

  // 指标单位换算显示
  vitalUnit(k){ return VITALS_DEF[k].unit; },
  vitalPct(k){
    const d=VITALS_DEF[k];
    if(d.mode==='min') return clamp(this.vitals[k]/d.max*100,0,100);
    return clamp((d.max-this.vitals[k])/d.max*100,0,100); // max 型：越满越健康(显示剩余空间为安全度)
  },

  // 设施有效等级（多台合计，未建为 0；用于电耗/门槛/产出权重）
  lvl(k){ let s=0; for(const u of buildsOf(k)) if(u&&u.built) s+=(u.level||0); return s; },
  count(k){ let n=0; for(const u of buildsOf(k)) if(u&&u.built) n++; return n; },

  // 设施实际每项产出 = Σ 各台 (base * 等级 * 1.5^(lvl-1))
  eff(k){
    const m=LV_MULT_EFF, base=FACILITIES[k].base, out={};
    for(const u of buildsOf(k)){
      if(!u||!u.built) continue;
      const L=u.level||0; if(!L) continue;
      for(const p in base){
        if(p==='cost'||!this.isRateKey(k,p)) continue;
        out[p]=(out[p]||0)+ base[p]*L*Math.pow(m,L-1);
      }
    }
    for(const p in out) out[p]=+(out[p].toFixed(2));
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


/* ============================================================
 * PlayScene —— 星球表面探索
 * ============================================================ */
class PlayScene extends Phaser.Scene {
  constructor(){ super('Play'); }

  create(){
    const scene=this;
    // 星球迁移：若 _picked 存在则使用（避免重置建筑等全局状态），用后即清
    if(Core._picked){ Core.planet=Core._picked; Core._picked=null; }
    else if(!Core.planet){ Core.planet = (Core.planets&&Core.planets[0]) || START_PLANET; }
    // M5-7 探索度初始化：新星球（首次开局/跃迁新星）缺省 0（Core.planet 须为可扩展副本）
    if(Core.planet && Core.planet.explored==null) Core.planet.explored=0;
    if(!Core.visitedPlanets.has(Core.planet.name)) Core.visitedPlanets.add(Core.planet.name);
    // M5-3 每次进入场景重掷地表噪声种子（同一星球重访地貌可再随机）
    Core._sceneSeed = (Core._sceneSeed+137)%100000 + (Math.random()*10000|0);

    // ---- 世界容器（星球地面） ----
    this.worldLayer=scene.add.container(0,0);
    scene._obstacles=[];            // M5-17 野外障碍（资源点/树/石/湖）碰撞箱——须先于 _buildBackground 初始化
    this._buildBackground();
    this._buildBase();
    this._buildResources();

    // ---- 宇航员 ----
    scene.player=scene.add.image(BASE_R, BASE_R, 'astro');
    scene.player.setDepth(20);
    scene.physics.add.existing(scene.player);
    scene.player.body.setCircle(9, 15, 4);
    scene.playerSpeed=170;
    // 舱室建于玩家物理体就绪后（墙体碰撞需绑定玩家 body）
    this._buildCabin();

    // M5-7 渲染各无人机站内的采集/探索无人机（开局/重开/跃迁/读档后）
    syncStations();
    this._buildStationDrones();

    // M5-7 移除旧环绕探索无人机：无人机仅存在于各"无人机站"内（见 _buildStationDrones）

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
    scene.keys=scene.input.keyboard.addKeys('W,A,S,D,ESC,SPACE');
    scene.input.on('pointerup',()=>{
      // 建造落点：点击落座
      if(Core._placing){ scene._clickJustPressed=true; return; }
      // M5-4 舱内交互（饮水/进食/睡眠）+ 建造交互：走近交互点/待建位后点击触发
      try{ scene._tryPointerInteract(); }catch(e){}
    });
    // 机器人实例数组（避免原型共享跨场景残留）
    scene.robots=[];
    // M4-4 电力覆盖辉光圈 + 无人机尾迹节流
    scene._pwr=[]; scene._pwrT=0; scene._drfT=0;
    // M5-3 舱室交互：采集活动倍率计时 + 睡眠计时 + 当前可用交互点
    scene._gatherWorkT=0; scene._restT=0; scene._nearPodKey=null;
    // M5-7 交互读条：现实倒计时进度（remain 现实秒）+ 休眠状态标记
    scene._interact=null; scene._sleeping=false;
    // M5-4 建造交互：待施工设施表 + 最近待建位
    scene._pendingBuilds={}; scene._nearestPending=null;
    Core._pending=null;   // { key, gx, gy, w, h, prog, instance } 当前放置后未建成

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
    if(window.Sfx) Sfx.update(d);          // M6-2 音频帧推进（步音节流 / 雷暴雷声定时）
    _goalTick += d;
    if(_goalTick >= 1.0){ _goalTick = 0; try{ renderGoalCard(); }catch(e){} }

    // ===== 宇航员移动（WASD / 方向键）=====
    const cursors=scene.cursors, keys=scene.keys;
    let vx=0, vy=0;
    if(cursors.left.isDown||keys.A.isDown) vx-=1;
    if(cursors.right.isDown||keys.D.isDown) vx+=1;
    if(cursors.up.isDown||keys.W.isDown) vy-=1;
    if(cursors.down.isDown||keys.S.isDown) vy+=1;
    // M5-13 互动(读条)中不可移动：一旦尝试移动即打断当前互动
    if(scene._interact && (vx!==0 || vy!==0)){
      scene._interact=null; hideProgress();
      toast('⚠ 移动打断了当前操作');
      logEvent('✋','中断','移动打断了当前交互','操作未完成');
    }
    if(vx||vy){
      const len=Math.hypot(vx,vy);
      // 舱内减速（营造室内感）
      const inCabinMov = isInCabin(scene.player.x, scene.player.y);
      const sp = scene.playerSpeed * (inCabinMov? STATION.podSpeedMult : 1);
      // M5-4 手动墙体碰撞：直接位移动用 AABB 推回，避免直接写坐标绕过 arcade 碰撞
      const nx = scene.player.x + vx/len*sp*d;
      const ny = scene.player.y + vy/len*sp*d;
      // M5-17 墙 + 野外障碍（资源点/树/石/湖）均阻挡
      const blocked=(x,y)=> resolveWallCollision(scene,x,y) || hitsObstacle(scene,x,y);
      if(!blocked(nx, ny)){
        scene.player.x=nx; scene.player.y=ny;
      } else {
        // 碰撞：尝试分离轴滑动（先 X 再 Y，保留沿墙滑动）
        if(!blocked(nx, scene.player.y)) scene.player.x=nx;
        if(!blocked(scene.player.x, ny)) scene.player.y=ny;
      }
      // 世界边界
      scene.player.x=clamp(scene.player.x,30,WORLD_W-30);
      scene.player.y=clamp(scene.player.y,30,WORLD_H-30);
      scene.player.flipX=vx<0;
      // M6-3 脚步：舱内金属 / 舱外按星球地表材质（草/泥/沙/冰/石），由 Sfx.step 内部合成音色
      if(window.Sfx) Sfx.step( inCabinMov ? 'cabin' : surfaceStepKey() );
    }

    // ===== M6-2 进出舱室：检测舱内/舱外切换，触发气闸排气声 =====
    {
      const nowCab = isInCabin(scene.player.x, scene.player.y);
      if(scene._wasInCab !== nowCab){
        if(window.Sfx && scene._wasInCab!==undefined) Sfx.play('airlock', { vol:0.8 });
        scene._wasInCab = nowCab;
      }
    }

    // ===== M1-4 落点建造：指针跟随 ghost，空格/点击落座，Esc 取消 =====
    if(Core._placing){
      const ptr=scene.input.activePointer;
      const wx=scene.cameras.main.getWorldPoint(ptr.x, ptr.y).x;
      const wy=scene.cameras.main.getWorldPoint(ptr.x, ptr.y).y;
      scene._moveGhostTo(wx, wy);
      // Esc 取消
      if(scene._escJustPressed){ scene._escJustPressed=false; cancelPlaceHook(false); }
      // 点击落座 / 空格落座
      if(scene._clickJustPressed){ scene._clickJustPressed=false; confirmPlace(); }
      else if(Phaser.Input.Keyboard.JustDown(scene.keys.SPACE)) confirmPlace();
    }
    if(Phaser.Input.Keyboard.JustDown(scene.keys.ESC)) scene._escJustPressed=true;

    // ===== 实时逻辑更新（每天细分） =====
    // M2-1 统一时间基准：1 天 = DAY_SEC(1440) 游戏秒 ≈ 24 现实分钟，与 content/balancing 一致
    // M5-8 休眠：现实 1s = 游戏 30 分钟（时间流逝加快），其余 1:1
    const sleeping = !!scene._sleeping;
    const timeScale = sleeping ? PROGRESS.sleepRealSecPerGameSec : 1;
    const effD = d * timeScale;             // 本帧有效游戏秒
    const dayRate = effD / DAY_SEC;         // 本帧经过的游戏天数
    const prevDay = Core.day;
    Core.time += effD;
    Core.day = Math.floor(Core.time/DAY_SEC)+1;
    tickPlanetBuffs(d);  // M3-2：推进临时 buff/debuff 计时
    if(Core.day !== prevDay){
      // 每日推进一次：事件冷却扣减 + 抽取新事件
      maybeTriggerDailyEvent();
      // M6-5 每日 0:00 补足采集点（有机物 3 个、金属 2 个，数量不足时随机刷新）
      if(scene._refreshCollect) scene._refreshCollect();
      // 资源结算接富饶度 buff：把 richnessBuffMult 应用于 richness（下一帧计算会生效，临时乘子已在 Core 上）
    }
    // 地表右上状态条：当前星球 / 时段 / 天气  (M3-3 追加特色资源徽章)
    if(scene.statusText){
      const w=weatherObs();
      const b = planetSpecBadges(Core.planet).map(x=>x.emoji+'×'+x.mult.toFixed(1)).join(' ');
      scene.statusText.setText(`☀ ${Core.planet.name}${b?' · '+b:''} · ${phaseIcon()} ${phaseNameNow()} · ${w?w.name:'—'} · ${Math.round(Core.vitals.temperature)}°`);
    }
    // ===== M5-3 昼夜光照：相位+天气叠加遮罩，每帧刷新（白天接近无色，夜/黄昏变暗）=====
    updateLighting(scene);

    // ===== M5-17 风力发电机扇叶旋转：风速越大转得越快，风速 0 不转 =====
    if(scene._windBlades && scene._windBlades.length){
      const spd = 2.4 * Math.max(0, Core.wind||0);   // rad/s，基准 5m/s 约转 12rad/s
      for(const bl of scene._windBlades){
        if(bl && bl.active) bl.rotation += spd*d;
      }
    }

    // ===== M2-1 天气状态机：剩余时间走完则重新掷天气（叠加影响日照） =====
    if(!Core.weather) Core.weather={ key:'clear', remain:0 };
    Core.weather.remain -= d;
    if(Core.weather.remain <= 0){
      const w=rollWeather();
      const changed = Core.weather.key !== w.key;
      Core.weather.key=w.key; Core.weather.remain=w.dur;
      if(changed){
        logEvent(w.key==='clear'?'🌤':'⛅', `天气：${w.name}`,
          w.desc, changed && w.key!=='clear' ? '日照变化' : '天空放晴');
        toast(changed && w.key!=='clear'
          ? `⛅ 天气：${w.name} — ${w.desc}`
          : '🌤 天空放晴，日照恢复');
        if(window.Sfx) Sfx.setWeather(w.key);   // M6-2 切换环境音（雨/雷暴/沙暴/暴风雪/晴空）
      }
    }
    // ===== M5-5 风速演化：单位 m/s。每 changeSec(5 分钟=300 现实秒) 刷新一次，档位随风速天气 =====
    {
      const wNow = WEATHER_C.pool.find(p=>p.key===Core.weather.key);
      const base = wNow && wNow.windMs!=null ? wNow.windMs : 2.0;   // 当前天气的风速档位(m/s)
      if(Core.wind==null) Core.wind = base;
      Core.windT = (Core.windT==null) ? WIND_CFG.changeSec : Core.windT - d;
      if(Core.windT <= 0){                          // 到点刷新
        Core.windT = WIND_CFG.changeSec;
        Core.wind = base + (Math.random()-0.5)*WIND_CFG.jitter*2;   // ±jitter 扰动
        Core.wind = Math.max(0.5, Core.wind);
      } else if(Math.abs(Core.wind-base) > WIND_CFG.jitter+2){     // 换天气兜底：快速回归新档位
        Core.wind += (base-Core.wind)*Math.min(1,d*0.5);
      }
    }
    // M5-4 云影 + 天气粒子（雨/雪/沙）
    if(scene._updateWeatherFx) scene._updateWeatherFx(d);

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
    // M5-17 风力发电：基准 5m/s；每 +1m/s +5%，每 -1m/s -20%，0 不发电
    let windOut=0;
    if(Core.lvl('wind') && facilityCovered('wind') && (Core.wind||0)>0){
      const w=Core.wind, fac = w>=5 ? 1+(w-5)*0.05 : 1-(5-w)*0.20;
      windOut = Core.eff('wind').energy * Math.max(0,fac);
    }
    const genTotal = solarOut + windOut;
    const solarNet = genTotal - needE;                    // 总发电覆盖设施后的净能量
    Core.resources.energy = clamp(Core.resources.energy + solarNet*dayRate, 0, window.SimPower? SimPower.batteryCap : 5000); // 蓄电池上限
    // M5-8 电网统计（供"电网网络"面板）：按游戏时间 1 分钟=1/24 天换算速率
    Core._gridStats = {
      producePerMin: genTotal/24,        // 每分钟发电(kWh)
      consumePerMin: needE/24,           // 每分钟耗电(kWh)
      battery: Core.resources.energy,    // 蓄电池当前电量(kWh)
      batteryCap: window.SimPower ? SimPower.batteryCap : 300,
      coveredCnt: (window.SimPower && SimPower.coverage) ? SimPower.coverage.length : 1,
    };

    // ===== 缺电时按优先级降级：生命设备(氧/水)优先，生产(作物/电力载)后断 =====
    // 需灯塔（覆盖内但产能不足）时：先保证氧/水，再评估作物与通用负载
    const sunny = needE<=genTotal;                        // 发电（太阳能+风能）是否充分
    const hasBank = Core.resources.energy>1;              // 蓄电池是否有余量
    const powOK = sunny ? 1 : (hasBank ? 0.6 : 0.35);     // 电力充足比例（沿用）
    const watOK  = Core.resources.water>0.01 ? 1 : 0.5;   // 原水存量支撑
    // 覆盖内设施才产出（超出范围=停机）
    const effW = (Core.lvl('water') && facilityCovered('water')) ? Core.eff('water').water : 0;
    const effO = (Core.lvl('oxygen')&& facilityCovered('oxygen'))? Core.eff('oxygen').oxygen: 0;
    const effF = (Core.lvl('farm')   && facilityCovered('farm'))  ? Core.eff('farm').organics: 0;
    // M5-10 氧气改用 ml：氧站效能×每效能产氧(ml/天)，绿植按 15ml/分 恒产（速率当作产氧源补充氧库）
    const plantO2 = OXYGEN.plantMLmin*60*24 * (OXYGEN.plants||0);
    const oxyProd = (effO*OXYGEN.prodMLunitDay + plantO2)*powOK*watOK;  // 氧气合成站+绿植实际产氧 ml/天
    const watProd = effW*powOK;         // 净水器实际产水 kg/天
    const orgProd = effF*powOK*watOK;   // 作物舱实际产有机物 kg/天（供进食）
    // 储备资源同样累加（供跃迁/交易/展示）——M1-6 无限仓库直入
    // M3-3：星球特色系数接入——水 × spec.waterFuel，产氧/产有机 × spec.waterFuel/spec.organics
    const specW = planetSpec('waterFuel'), specR = planetSpec('metal'), specO = planetSpec('organics');
    storeAdd('water',  watProd*dayRate * specW);
    storeAdd('oxygen', oxyProd*dayRate * specW);   // M5-10 单位 ml
    storeAdd('organics', orgProd*dayRate * specO); // M5-10 作物舱转产有机物（kg/天）
    // M5-7 采集资源改由"无人机站"的采集无人机外出事件产出（见 tickStations），
    // 已移除"环绕基地漫游的无人采集机"自动产出。
    tickStations(dayRate);

    // M5-17 硅岩合成器：可手动开关。每小时耗 1kg 金属 + 10kg 水 + 10kg 有机物 + 100000ml 氧，产出 1kg 硅岩
    if(Core.siliconSynthOn==null) Core.siliconSynthOn = true;
    if(Core.lvl('siliconSynth') && Core.siliconSynthOn){
      const H = dayRate*24;                      // 本帧游戏小时
      const nM=1*H, nW=10*H, nOrg=10*H, nO2=100000*H;
      if((Core.resources.metal||0)>=nM && (Core.resources.water||0)>=nW
        && (Core.resources.organics||0)>=nOrg && (Core.resources.oxygen||0)>=nO2){
        Core.resources.metal-=nM; Core.resources.water-=nW;
        Core.resources.organics-=nOrg; Core.resources.oxygen-=nO2;
        storeAdd('silicon', 1*H);
      }
    }


    // ===== 宇航员属性面板（M5-3/M5-10）：舱内耗库呼吸、出舱耗自带瓶；水/饱食/疲劳随活动 =====
    const V=VITALS_DEF;
    const inCabin = isInCabin(scene.player.x, scene.player.y);
    // 活动标记：行走 / 交互（采集为劳作）
    const moving = (vx!==0 || vy!==0);
    const interacting = scene._gatherWorkT>0;
    if(scene._gatherWorkT>0){ scene._gatherWorkT-=d; if(scene._gatherWorkT<0) scene._gatherWorkT=0; }
    const m = metabMult(sleeping, moving, interacting);
    const gh = effD/60;                                      // 本帧游戏小时（本游戏 1 游戏小时 = 60 游戏秒）
    // M5-10 氧气：基础 250ml/分(=15000ml/h)，倍率→瓶%
    const o2pct = metabPctPerHour('oxygen', m.o2) * gh;
    const o2ml  = o2pct/100 * OXYGEN.capML;
    // 舱内：从基地氧库呼吸，库足则瓶回满(100%)，库缺则瓶下泻(窒息风险)；出舱：只耗自带瓶，不耗基地氧库（修复bug）
    if(inCabin){
      const stock = Core.resources.oxygen||0;
      // 进舱充能：瓶未满时，将瓶回满所需氧气量一并从基地氧库扣除（瓶满后 fillDiff=0）
      const fillDiff = Math.max(0, (V.oxygen.max - (Core.vitals.oxygen||0))/100 * OXYGEN.capML);
      const total = o2ml + fillDiff;                       // 本帧需氧 = 呼吸 + 充能
      if(stock >= total){
        Core.resources.oxygen = stock - total;
        Core.vitals.oxygen = V.oxygen.max;
      } else {
        // 库不足：优先供给呼吸，呼吸缺口由瓶弥补；充能暂停
        Core.resources.oxygen = 0;
        const breathShort = Math.max(0, o2ml - stock);
        Core.vitals.oxygen = clamp(Core.vitals.oxygen - breathShort/OXYGEN.capML*100, 0, V.oxygen.max);
      }
    } else {
      Core.vitals.oxygen = clamp(Core.vitals.oxygen - o2pct, 0, V.oxygen.max);
    }
    // 水分(基础100g/h) / 饱食(基础80g/h) → %：水交互×2，饱食运动或交互×2，休眠均×0.5
    Core.vitals.water = clamp(Core.vitals.water - metabPctPerHour('water', m.water) * gh, 0, V.water.max);
    Core.vitals.food  = clamp(Core.vitals.food  - metabPctPerHour('food',  m.food )  * gh, 0, V.food.max);
    // M5-10 疲劳：休眠按固定时长恢复，时间加速；否则恒定上升
    if(sleeping){
      scene._sleepElapsedHr = (scene._sleepElapsedHr||0) + gh;
      const sleepBonus = 1 + (Core.vitals.comfort||0)*0.01;  // 舒适越高恢复越快
      Core.vitals.fatigue = clamp(Core.vitals.fatigue - PROGRESS.sleepFatiguePerHour*sleepBonus*gh, 0, V.fatigue.max);
      // 睡够预设时长 或 水/饱食过低 → 自动醒来，防止"一觉睡死"
      const woke = (scene._sleepElapsedHr >= (scene._sleepTargetHr||0))
        || Core.vitals.water < PROGRESS.sleepWakeThreshold
        || Core.vitals.food  < PROGRESS.sleepWakeThreshold;
      if(woke){
        if(Core.vitals.water < PROGRESS.sleepWakeThreshold || Core.vitals.food < PROGRESS.sleepWakeThreshold){
          toast('⚠ 水分/饱食过低，被迫醒来补充');
          logEvent('⚠','休眠中断','水分或饱食过低（<10%），被迫醒来', '先饮水/进食再继续');
        } else {
          toast('☀️ 睡眠时长已足，精神饱满地醒来');
        }
        sleepShow(null, true);  // 隐藏睡眠进度
        wakeUp();
      } else {
        sleepShow(Core.vitals.fatigue, false);
      }
    } else {
      const comfortK = clamp(1.25 - Core.vitals.comfort/100*0.6, 0.65, 1.25);
      Core.vitals.fatigue = clamp(Core.vitals.fatigue + V.fatigue.rise*dayRate*comfortK*(inCabin?0.6:1), 0, V.fatigue.max);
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

    // 在基地（靠近主舱）恢复疲劳（起居舱舒适进一步加成）
    const dist=Math.hypot(scene.player.x-BASE_R, scene.player.y-BASE_R);
    if(dist<160){
      const boost=1 + Core.vitals.comfort/100;             // 舒适越高，回舱休整恢复越快
      Core.vitals.fatigue=clamp(Core.vitals.fatigue-3.2*dayRate*boost,0,100);
    }

    // 资源/球温取整
    clampVitals();

    // ===== M5-10 健康值(HP)：唯一死亡条件 =====
    if(Core.vitals.hp==null) Core.vitals.hp=100;
    // 伤害来源：饱食/水分=0、咽喉缺氧；疲劳满（休眠时不因疲劳扣血）
    const hpDmgSrc = (Core.vitals.food<=0) || (Core.vitals.water<=0) || (Core.vitals.oxygen<=0)
      || (!sleeping && Core.vitals.fatigue>=100);
    if(hpDmgSrc && Core.vitals.hp>0){
      Core.hpDmgAcc = (Core.hpDmgAcc||0) + effD;            // 每分钟扣 1（本游戏 1 分钟 = 1 游戏秒）
      if(Core.hpDmgAcc>=1){ Core.hpDmgAcc=0; Core.vitals.hp=Math.max(0, Core.vitals.hp-1); }
    } else {
      Core.hpDmgAcc = 0;
    }
    if(Core.vitals.hp<100 && !hpDmgSrc && (Core.vitals.water||0)>50 && (Core.vitals.food||0)>50){
      Core.hpRepAcc = (Core.hpRepAcc||0) + effD;            // 仅水/饱食皆>50%时恢复，每分钟回不到（每 5 分钟 +1）
      if(Core.hpRepAcc>=5){ Core.hpRepAcc-=5; Core.vitals.hp=Math.min(100, Core.vitals.hp+1); }
    } else {
      Core.hpRepAcc = 0;
    }

    // 死亡判定：仅当 健康值(HP) 归零才游戏失败。（修复 hp=0 时 `||100` 误判导致的不死 bug）
    if(Core.running && Core.vitals.hp!==null && Core.vitals.hp<=0){
      Core.running=false; Core.died=true;
      showEnd('dead');
    }

    // 交互读条进度（M5-7：现实读条完成后跳跃交互时间）
    if(scene._interact){
      scene._interact.remain -= d;
      const it=scene._interact;
      if(it.remain<=0){
        scene._interact=null;
        hideProgress();
        try{ it.done(); }catch(e){}
      } else {
        showProgress(it.remain, it.totalSec, it.label);
      }
    }

    // 休眠中：Esc / 移动 → 起床
    if(scene._sleeping){
      if(scene._escJustPressed || vx!==0 || vy!==0){ wakeUp(); }
    }

    // 无人机站推进（采集无人机返回时若有站台重绘，由 tickStations 内部完成）

    // ===== M4-4 动效：电力覆盖辉光（节流 150ms）+ 无人机站内无人机动画 =====
    scene._pwrT += d;
    if(scene._pwrT >= 0.15){ scene._pwrT = 0; syncPowerFx(scene, d); }

    // M5-1 性能：HUD 体征卡节流到 ~10fps（100ms），降低每帧 DOM 压力
    _hudStatsT += d;
    if(_hudStatsT >= 0.1){ _hudStatsT = 0; renderHudStats(d); }
    // M5-1 续玩：每 30 现实秒自动存档（仅在存活/未结算时）
    _saveTick += d;
    if(_saveTick >= 30){ _saveTick = 0; if(Core.running && !Core.died && !Core.won) saveGame(); }
    // M5-3 舱内交互提示（节流 250ms）
    scene._podHintT = (scene._podHintT||0)+d;
    if(scene._podHintT>=0.25){
      scene._podHintT=0;
      updatePodHint(scene);
      // M5-4 同步寻"待施工设施"最近位（复用同一节流）
      if(scene._findNearestPending) scene._findNearestPending();
    }
    renderHudResources();
    tickResMonitor(d);            // M5-10 资源变化监测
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
      // ---- 像素风格地表：用噪声生成色块贴图（草/泥/沙/雪/岩），取代椭圆土堆 ----
      const seed = (Core.planet.name||'p').split('').reduce((a,c)=>a+c.charCodeAt(0)*7, 7) ^ (Core._sceneSeed||1234);
      layoutPixelGround(scene, bio, seed);
      // M5-13 地表装饰（岩石/树/灌木/湖泊；沙漠/雪地变体）
      addBiomeProps(scene, bio, seed);
      // 远景丘陵剪影（压低，不覆盖地面操作区；草地用绿色远丘，其余星用深色剪影）
      const hillColor = bio==='grass' ? 0x2b8a3e
                     : bio==='desert' ? 0xd9a441
                     : bio==='snow'   ? 0xbcc9e0
                     : 0x0e1a3a;
      scene.add.polygon(CX, 300, [[-1500,260],[-1500,160],[-900,40],[-300,130],[300,60],[900,150],[1500,40],[1500,260]], hillColor, bio==='grass'?0.5:1);
    }
    // 昼夜/黄昏光照遮罩（M5-3 视觉，由 updateLighting 每帧刷色；跟随世界相机覆盖整块地表）
    scene.lightOverlay=scene.add.rectangle(0,0,WORLD_W,WORLD_H,0x000018,1)
      .setOrigin(0).setDepth(40).setAlpha(0).setBlendMode(Phaser.BlendModes.MULTIPLY);
    // M5-4 云层系统（地面云影 + 天气粒子）
    this._buildClouds();
    scene.statusText=scene.add.text(120,120,'',{fontSize:'15px',color:'#a9b6e6',fontFamily:'inherit'}).setScrollFactor(0);
  }

  /* M5-4 云层：数朵半透明云影在地面上缓慢漂移（影子围绕基地飘动） */
  _buildClouds(){
    const scene=this;
    if(scene._clouds){ scene._clouds.forEach(c=>c && c.destroy()); }
    scene._clouds=[];
    scene._cloudT=0;
    const n=8+Math.floor(Math.random()*4);   // 8~11 朵云
    for(let i=0;i<n;i++){
      const cloud=scene.add.image(
        rand(-WORLD_W*0.2, WORLD_W*1.2),
        rand(60, WORLD_H*1.0),
        'cloudTex');
      cloud.setAlpha(rand(0.14,0.32));
      cloud.setScale(rand(1.2,3.0));
      cloud.setDepth(1.2);                    // 略高于地表，低于设施/玩家
      cloud.setData('spd', rand(8,22));       // 漂移速度(px/s)
      scene._clouds.push(cloud);
    }
  }
  /* M5-4 云影漂移 + 天气粒子（雨/雪/沙） */
  _updateWeatherFx(d){
    const scene=this;
    const wKey = (Core.weather&&Core.weather.key)||'clear';
    // —— 云影漂移：围绕基地水平移动，出界回绕 ——
    if(scene._clouds){
      scene._cloudT += d;
      for(const c of scene._clouds){
        // M5-5 风速单位为 m/s：映射到云影漂移系数（0.5~2 m/s=微风，18~20 m/s=狂风）
      const wf = Math.max(0.3, Math.min(2.4, (Core.wind||1)*0.12));
      c.x += c.getData('spd')*d*wf;
        if(c.x > WORLD_W*1.25) c.x = -WORLD_W*0.25;
        if(c.x < -WORLD_W*0.25) c.x = WORLD_W*1.25;
        c.setAlpha( scene._cloudT%20<1 ? rand(0.14,0.3) : c.alpha );
      }
    }
    // —— 天气粒子系统 ——
    const cap = wKey==='blizzard'? 220 : wKey==='rain'? 170 : wKey==='sand'? 130 : 0;
    if(!scene._wParts) scene._wParts=[];
    // 按当前云量决定粒子数（阴天少、暴风雪/沙暴多），此处按天气直接决定
    const targetN = cap;
    const POOL=scene._wParts;
    const make=()=>{
      let tex='rainTex', spdY=320, spdX=-60, depth=8, a=0.7;
      const px=rand(-WORLD_W*0.1, WORLD_W*1.1), py=rand(-WORLD_H*0.1, WORLD_H*1.1);
      if(wKey==='rain'){ tex='rainTex'; spdY=rand(300,420); spdX=-rand(40,80); a=rand(0.5,0.9); }
      else if(wKey==='blizzard'){ tex='snowTex'; spdY=rand(90,150); spdX=-rand(60,130); a=rand(0.6,1); depth=9; }
      else { tex='sandTex'; spdY=rand(120,220); spdX=-rand(140,260); a=rand(0.4,0.7); depth=6; }
      const p=scene.add.image(px,py,tex).setAlpha(a).setDepth(depth);
      p.setData('sx',spdX).setData('sy',spdY);
      p.setScale(wKey==='sand'? rand(0.8,1.6) : 1);
      return p;
    };
    while(POOL.length<targetN) POOL.push(make());
    while(POOL.length>targetN){ const p=POOL.pop(); if(p) p.destroy(); }
    for(const p of POOL){
      if(!p.active) continue;
      if(wKey==='sand'){ p.x+=p.getData('sx')*d; p.y+=p.getData('sy')*d;
        if(p.x<-80) p.x=WORLD_W+80; if(p.y>WORLD_H+30) p.y=-30;
      } else {
        p.x+=p.getData('sx')*d; p.y+=p.getData('sy')*d;
        if(p.y>WORLD_H+30) p.y=-30;
        if(p.x<-80) p.x=WORLD_W+80;
      }
    }
  }

  // M5-17 风力发电机扇叶：在设施精灵上方叠加可旋转扇叶，登记到 _windBlades 供 update 每帧旋转
  attachWindBlade(scene, cx, cy){
    if(!scene._windBlades) scene._windBlades=[];
    const blade=scene.add.image(cx, cy-3, 'windBlade');
    blade.setOrigin(0.5,0.5).setScale(1.6).setDepth(6);
    scene._windBlades.push(blade);
    return blade;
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

    // 按 Core.buildings 坐标渲染已建设施 + 施工中脚手架（M5-4 多台）
    scene._pendingBuilds = scene._pendingBuilds||{};
    for(const k in Core.buildings){
      for(const b of buildsOf(k)){
        if(!b || !b.built) continue;
        const f=FACILITIES[k];
        const w=b.w||(f.grid? f.grid.w:1), h=b.h||(f.grid? f.grid.h:1);
        const c=SimGrid.toWorld(b.gx, b.gy);
        const cx=c.x + (w-1)*CELL/2, cy=c.y + (h-1)*CELL/2;
        const spr=scene.add.sprite(cx,cy, k+'Tex');
        spr.setScale(1.6).setDepth(5);
        spr.setInteractive({useHandCursor:true});
        scene.facilities[b.id]=spr;
        if(k==='wind') this.attachWindBlade(scene, cx, cy);   // M5-17 风叶叠加
        spr.on('pointerdown',()=>{ Core._focus=k; enterBuild(k); });
        // 等级徽章
        if((b.level||1)>1){
          scene.add.text(cx, cy-h/2-10, 'Lv.'+b.level,
            {fontSize:'11px',color:'#ffd43b',fontFamily:'inherit',fontStyle:'bold'}).setOrigin(0.5).setDepth(6);
        }
      }
    }
    // 重建待施工表（读档/跃迁后仍需施工）
    if(window.SimGrid) repopulatePending();
    // M6-3 读档修复：_buildBase 只画已建成设施，施工中脚手架依赖 refreshPlayRender；
    // 开局/重开/跃迁/读档进场景时统一重建一次，避免"在建设施读档后消失、无法继续施工"
    refreshPlayRender();
  }

  /* M5-3 舱室：基地中央有墙矩形 + 出入口缓冲双门 + 三个回补交互点 */
  /* M5-4 点击交互：靠近舱内交互点→执行；靠近"待施工设施"→执行建造交互 */
  _tryPointerInteract(){
    const scene=this;
    if(!scene.player || !Core.running) return;
    // 优先级1：舱内交互点（喝水/进食/睡眠）
    if(scene._nearPodKey){ doPodAction(scene._nearPodKey); return; }
    // 优先级2：待施工设施（施工进度未满 → 建造交互）
    const PID=scene._nearestPending;   // 由 update 中周期性寻找
    if(PID && scene._pendingBuilds && scene._pendingBuilds[PID]){
      interactBuild(PID);
    }
  }
  /* M5-4 寻最近"待施工"设施位（每 250ms） */
  _findNearestPending(){
    const scene=this;
    if(!scene._pendingBuilds) return;
    let best=null, bd=120;                       // 交互距离阈值
    const px=scene.player.x, py=scene.player.y;
    for(const id in scene._pendingBuilds){
      const pb=scene._pendingBuilds[id];
      const c=SimGrid.toWorld(pb.gx, pb.gy);
      const cx=c.x+(pb.w-1)*SimGrid.CELL/2, cy=c.y+(pb.h-1)*SimGrid.CELL/2;
      const dd=Math.hypot(px-cx, py-cy);
      if(dd<bd){ bd=dd; best=id; }
    }
    scene._nearestPending=best;
    const el=$('podHint');
    if(el){
      if(best && scene._pendingBuilds[best]){
        el.style.display='block';
        el.textContent=`🔨 ${FACILITIES[scene._pendingBuilds[best].key].name} 施工中 ${(scene._pendingBuilds[best].prog*100).toFixed(0)}% · 走近点击 = 继续施工`;
      } else if(!scene._nearPodKey){ el.style.display='none'; el.textContent=''; }
    }
  }

  _buildCabin(){
    const scene=this;
    const cx=BASE_R, cy=BASE_R, halfW=STATION.w/2, halfH=STATION.h/2, th=STATION.wallTh;
    scene.pods={}; scene._wallBodies=[];
    const wall=0xb0b7cc, wa=0.9;               // M5-4 墙体：浅灰白金属
    const mk=(x,y,w,h)=>{ const g=scene.add.rectangle(x,y,w,h,wall,wa); scene._wallBodies.push(g); return g; };
    // 底板：灰白金属材质（M5-4），按压纹
    const flr=scene.add.rectangle(cx,cy,STATION.w,STATION.h,0x9aa0b3,0.5).setDepth(2);
    flr.fillColor=0x9aa0b3;
    const fg=scene.add.graphics().setDepth(2);
    fg.fillStyle(0x8b92a6,0.8).fillRoundedRect(cx-halfW,cy-halfH,STATION.w,STATION.h,4);
    fg.lineStyle(2,0x6b7287,0.7).strokeRoundedRect(cx-halfW,cy-halfH,STATION.w,STATION.h,4);
    // 压脚线条（金属拼接缝）
    for(let i=1;i<6;i++){
      const xx=cx-halfW+i*STATION.w/6;
      fg.lineStyle(1,0x8b92a6,0.6); fg.lineBetween(xx,cy-halfH+4,xx,cy+halfH-4);
    }
    // 主舱墙体：顶 / 左 / 右 / 底两段（留出入口缺口）
    const segL=(STATION.w-STATION.doorW)/2;
    mk(cx, cy-halfH, STATION.w, th);                 // 顶
    mk(cx-halfW, cy, th, STATION.h);                 // 左
    mk(cx+halfW, cy, th, STATION.h);                 // 右
    mk(cx-halfW+segL/2, cy+halfH, segL, th);         // 底左
    mk(cx+halfW-segL/2, cy+halfH, segL, th);         // 底右
    for(const g of scene._wallBodies){ g.setDepth(4); g.setFillStyle(0xb0b7cc,0.92); }
    // 顶/侧墙加高光层
    scene.add.rectangle(cx, cy-halfH, STATION.w, 3, 0xdde1ea,0.7).setDepth(5);
    // ===== 出入口缓冲室（气闸）：双门小舱，金属地层 =====
    const ay=cy+halfH+STATION.airlockH/2, aw=STATION.doorW;
    const ag=scene.add.graphics().setDepth(2);
    ag.fillStyle(0x8b92a6,0.8).fillRoundedRect(cx-aw/2, ay-STATION.airlockH/2, aw, STATION.airlockH,3);
    ag.lineStyle(2,0x6b7287,0.7).strokeRoundedRect(cx-aw/2, ay-STATION.airlockH/2, aw, STATION.airlockH,3);
    // M5-5 缓冲室金属地板：加拼接缝压纹（与主舱同质感）
    ag.lineStyle(1,0x80889c,0.6);
    for(let i=1;i<3;i++){ ag.lineBetween(cx-aw/2+i*aw/3, ay-STATION.airlockH/2+2, cx-aw/2+i*aw/3, ay+STATION.airlockH/2-2); }
    ag.lineBetween(cx-aw/2+2, ay, cx+aw/2-2, ay);
    const alL=scene.add.rectangle(cx-aw/2, ay, th, STATION.airlockH, wall, wa).setDepth(4); scene._wallBodies.push(alL);
    const alR=scene.add.rectangle(cx+aw/2, ay, th, STATION.airlockH, wall, wa).setDepth(4); scene._wallBodies.push(alR);
    scene._airlock={ x:cx, y:ay, w:aw, h:STATION.airlockH };
    // 内门外框（主舱→气闸 的"第1道门"，留空供通行）
    scene.add.rectangle(cx, cy+halfH, aw, 14, 0x58c4ff, 0.28).setDepth(5);
    scene.add.text(cx, ay-STATION.airlockH/2-8, '◤ 气闸 · 双门缓冲室 ◢', {fontSize:'10px',color:'#a9b6e6',fontFamily:'inherit'}).setOrigin(0.5).setDepth(5);
    scene.add.text(cx, ay+STATION.airlockH/2+12, '▼ 出口', {fontSize:'10px',color:'#7a8cc9',fontFamily:'inherit'}).setOrigin(0.5).setDepth(5);
    scene.add.text(cx, cy-halfH-16, '■ 应急舱 · 走近点击交互', {fontSize:'12px',color:'#cfd8ff',fontFamily:'inherit'}).setOrigin(0.5).setDepth(5);
    // h3 交互设备（饮水机/食物合成机/休息舱）：实体金属方块 + 状态灯
    for(const key in STATION.pods){
      const p=STATION.pods[key], pos=podPos(key);
      if(key==='drone'){
        // M5-7 无人机操控屏：黑色电视屏幕纹理 + 支架，屏幕带微弱荧光
        const fr=scene.add.graphics().setDepth(6);
        fr.fillStyle(0x262b3a,0.98).fillRoundedRect(pos.x-30,pos.y-24,60,46,4);   // 黑色机身
        fr.fillStyle(0x11151f,1).fillRoundedRect(pos.x-26,pos.y-20,52,38,2);      // 内黑屏
        fr.lineStyle(2,0x4b5161,0.9).strokeRoundedRect(pos.x-30,pos.y-24,60,46,4);
        fr.fillStyle(0x8b92a6,0.9).fillRect(pos.x-6,pos.y+22,12,5);               // 底座
        fr.fillRect(pos.x-14,pos.y+27,28,3);
        const tv=scene.add.image(pos.x,pos.y-1,'droneScreen').setScale(1.7).setDepth(7);  // 电视屏纹理
        scene.tweens.add({targets:tv, alpha:0.82, yoyo:true, repeat:-1, duration:1600, ease:'Sine.inOut'});
        scene.add.rectangle(pos.x,pos.y-1,44,26,0x58c4ff,0.06).setDepth(7);        // 屏幕微荧光
        scene.add.text(pos.x,pos.y+36,p.emoji+' '+p.name,{fontSize:11,color:'#cfd8ff',fontFamily:'inherit'}).setOrigin(0.5).setDepth(7);
        const ring=scene.add.circle(pos.x,pos.y-1,34,0x58c4ff,0.12).setDepth(5);
        scene.tweens.add({targets:ring, scale:0.85, yoyo:true, repeat:-1, duration:1100, ease:'Sine.inOut'});
        scene.pods[key]={ x:pos.x, y:pos.y, key:key, name:p.name, emoji:p.emoji, tip:p.tip };
        continue;
      }
      // 设备底座（实体方块，金属质感）
      const box=scene.add.graphics().setDepth(6);
      box.fillStyle(0x6b7287,0.95).fillRoundedRect(pos.x-22,pos.y-16,44,34,4);
      box.fillStyle(0xcfd4e0,0.5).fillRect(pos.x-22,pos.y-16,44,8);
      box.fillStyle(0x8b92a6,0.8).fillRect(pos.x-22,pos.y-8,44,26);
      box.lineStyle(2,0x4b5161,0.8).strokeRoundedRect(pos.x-22,pos.y-16,44,34,4);
      // 设备顶灯（对应颜色）
      const ledCol = key==='drink'?0x74c0fc : key==='eat'?0xffce6b : 0x58c4ff;
      scene.add.circle(pos.x-14,pos.y-10,3,ledCol).setDepth(7);
      scene.add.circle(pos.x+14,pos.y-10,3,ledCol).setDepth(7);
      // 设备名称
      scene.add.text(pos.x,pos.y-2,p.emoji+'\n'+p.name,{fontSize: key==='drone'?10:11,color:'#eaf0ff',fontFamily:'inherit',align:'center',lineSpacing:-2}).setOrigin(0.5).setDepth(7);
      // 发光交互圈（点击提示）
      const ring=scene.add.circle(pos.x,pos.y,30,0x58c4ff,0.12).setDepth(5);
      scene.tweens.add({targets:ring, scale:0.85, yoyo:true, repeat:-1, duration:1100, ease:'Sine.inOut'});
      scene.pods[key]={ x:pos.x, y:pos.y, key:key, name:p.name, emoji:p.emoji, tip:p.tip };
    }
    // ===== M5-5 家居装饰：白条灯 / 换气扇 / 初始绿植（绿植产氧但速率不够消耗）=====
    const D=(STATION.decor||{});
    // 白色条状灯（顶壁内缘）
    if(D.stripLights) for(const sl of D.stripLights){
      scene.add.rectangle(cx+sl.x, cy+sl.y, sl.w, 6, 0xf2f6ff, 0.9).setDepth(5);
      scene.add.rectangle(cx+sl.x, cy+sl.y+3, sl.w, 3, 0xffffff, 0.35).setDepth(5);
    }
    // 天花换气扇（旋转叶片）
    if(D.fan){
      const fx=cx+D.fan.x, fy=cy+D.fan.y;
      const fan=scene.add.graphics().setDepth(5);
      fan.fillStyle(0xcfd4e0,0.9).fillRoundedRect(fx-16,fy-16,32,32,6);
      fan.lineStyle(1,0x8b92a6,0.7).strokeRoundedRect(fx-16,fy-16,32,32,6);
      scene._fanBlades=scene.add.graphics().setDepth(5);
      scene.tweens.add({targets:scene._fanBlades, angle:360, duration:1200, repeat:-1, ease:'Linear'});
      scene.time.addEvent({delay:50, loop:true, callback:()=>{ if(scene._fanBlades){ scene._fanBlades.clear(); scene._fanBlades.fillStyle(0x9aa0b3,0.9); scene._fanBlades.slice(fx, fy, 9, 0, 2.4); scene._fanBlades.slice(fx, fy, 9, 2.4, 4.8); scene._fanBlades.slice(fx, fy, 9, 4.8, 6.28); scene._fanBlades.fillStyle(0x4b5161,0.9); scene._fanBlades.fillCircle(fx,fy,3); } }});
    }
    // 初始绿植（四角盆栽）
    scene._plantCount=0;
    if(D.plants) for(const pl of D.plants){
      const px=cx+pl.x, py=cy+pl.y;
      scene.add.rectangle(px, py+4, 26, 10, 0x5a5f74, 0.9).setDepth(5);      // 花盆
      const plant=scene.add.image(px, py-12, 'organics');                     // 复用有机材质做叶簇
      plant.setScale(0.7).setDepth(5).setTint(0x6fe0a8);
      scene._plantCount++;
    }
    scene._plantCount = scene._plantCount||(OXYGEN.plants||0);
    // 墙体碰撞：玩家不可穿墙（气闸两侧亦挡，门洞留空）；同时保留 arcade coloodr 做兜底
    for(const g of scene._wallBodies){ try{ scene.physics.add.existing(g, true); }catch(e){} }
    if(scene.player && scene.player.body){
      try{ this.physics.add.collider(scene.player, scene._wallBodies); }catch(e){}
    }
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

  /* M6-5 采集点系统：每个采集点带库存(stock)，采集完消失；每日0:00补足 3 有机物 + 2 金属。
   * 数据存 Core.collectNodes（{organics:[],metal:[]}，node={x,y,stock}），随星球/存档保持不变。 */
  _seedCollect(){
    const scene=this;
    // 以当前星球为维度：已存在则复用（开局/读档保留），否则生成默认 3 有机物 + 2 金属
    if(Core.collectNodes && Core.collectNodes.organics && Core.collectNodes.metal) return;
    Core.collectNodes={ organics:[], metal:[] };
    const spawn=(type,n)=>{
      for(let i=0;i<n;i++){
        const p=scene._randCollectPos(type, Core.collectNodes);
        Core.collectNodes[type].push({ x:p.x, y:p.y, stock:rand(GATHER.amountMin*3, GATHER.amountMax*4) });
      }
    };
    spawn('organics', 3); spawn('metal', 2);
  }
  // 在世界边缘环带随机取一个点位，尽量避开已有点（至少间隔 90px）
  _randCollectPos(type, nodes){
    const MAR=420, RMAX=840;
    let x=0,y=0,tries=0;
    do{
      const ang=rand(0, Math.PI*2), r=rand(MAR, RMAX);
      x=BASE_R+Math.cos(ang)*r; y=BASE_R+Math.sin(ang)*r; tries++;
    } while(tries<80 && this._collideCollect(x,y,nodes));
    return {x,y};
  }
  _collideCollect(x,y,nodes){
    for(const t of ['organics','metal']){
      for(const n of (nodes[t]||[])){ if(n && Math.hypot(n.x-x,n.y-y)<90) return true; }
    }
    return false;
  }
  // 为一个采集点数据创建场景内的 sprite + 阴影圆 + 碰撞箱
  _spawnCollectPoint(type, node){
    const scene=this;
    if(!node || (node._spr && node._spr.active)) return;
    const spr=scene.add.image(node.x,node.y, type==='metal'?'ore':'organics');
    spr.setScale(1.8).setDepth(3);
    spr.setData('type',type).setData('node',node);
    spr.setInteractive({useHandCursor:true});
    spr.on('pointerdown',()=>gatherPoint(scene, spr));
    node._spr=spr;
    scene.resPoints.push(spr);
    node._obsCircle=scene.add.circle(node.x,node.y,type==='metal'?26:24,0x000000,0.2).setDepth(2);
    scene._obstacles.push({ cx:node.x, cy:node.y, hw:type==='metal'?30:26, hh:type==='metal'?28:24, _node:node }); // M5-17 资源点碰撞箱
  }
  // M6-5 每日0:00刷新：有机物补到 3 个、金属补到 2 个（采集点数量不足时随机补充）
  _refreshCollect(){
    const scene=this;
    scene._seedCollect();
    const target={ organics:3, metal:2 };
    let added=0;
    for(const type in target){
      const arr=Core.collectNodes[type];
      const need=Math.max(0, target[type] - (arr?arr.length:0));
      for(let i=0;i<need;i++){
        const p=scene._randCollectPos(type, Core.collectNodes);
        const node={ x:p.x, y:p.y, stock:rand(GATHER.amountMin*3, GATHER.amountMax*4) };
        Core.collectNodes[type].push(node);
        scene._spawnCollectPoint(type, node);
        added++;
      }
    }
    if(added>0) toast('🌱 星球各处刷新出新的采集点');
    return added;
  }
  _buildResources(){
    const scene=this;
    scene.resPoints=[];
    scene._seedCollect();
    for(const type of ['organics','metal']){
      for(const node of (Core.collectNodes[type]||[])){
        if(!node || node.stock<=0) continue;
        scene._spawnCollectPoint(type, node);
      }
    }
  }

  /* M5-7 无人机站内无人机：渲染每座站台的采集无人机(飞行器)与探索无人机(履带车)小精灵 */
  _buildStationDrones(){
    const scene=this;
    if(scene._stationDrones){ scene._stationDrones.forEach(s=>s&&s.destroy()); }
    scene._stationDrones=[];
    for(const id in (Core.stations||{})){
      const st=Core.stations[id];
      // 站台中心坐标
      const b=buildsOf('robot').find(x=>x&&x.id===id);
      if(!b) continue;
      const c=SimGrid.toWorld(b.gx, b.gy);
      const cx=c.x, cy=c.y;
      // 采集无人机（飞行器，蓝）—— 站台左上方
      const col=scene.add.image(cx-26, cy-20, 'droneFly').setScale(1.1).setDepth(6).setTint(0x9bc6ff);
      // 探索无人机（履带车，绿）—— 站台右下方
      const ex=scene.add.image(cx+26, cy+14, 'droneTank').setScale(1.1).setDepth(6).setTint(0x9befb6);
      scene._stationDrones.push(col, ex);
      // 状态小点：外出(亮) / 充电(暗)
      const cDot=scene.add.circle(cx-26, cy-30, 3, st.collect.state==='out'?0x58c4ff:0x3a4a7a, 0.9).setDepth(7);
      const eDot=scene.add.circle(cx+26, cy+24, 3, st.explore.state==='out'?0x6fe0a8:0x3a4a7a, 0.9).setDepth(7);
      scene._stationDrones.push(cDot, eDot);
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
// ===== M5-10 资源变化监测：记录过去 1 游戏小时内的产出/消耗/净变化 =====
const RES_MONITOR_KEYS=['metal','organics','water','oxygen','fuel','energy','silicon'];
const _resPrev={}, _resBuckets=[];
let _resBucketSec=0, _resAcc=null;
function initResMonitor(){
  _resBuckets.length=0; _resAcc=null; _resBucketSec=0;
  for(const k of RES_MONITOR_KEYS) _resPrev[k]=Core.resources[k]||0;
}
// 每帧累计各资源增减 → 按 1 现实秒分桶（桶带游戏时间戳，用于"过去1小时"窗口）
function tickResMonitor(d, sleeping){
  if(!Core.running) return;
  if(!_resAcc){ _resAcc={ in:{}, out:{} }; }
  for(const k of RES_MONITOR_KEYS){
    const cur=Core.resources[k]||0, prev=_resPrev[k]||0, diff=cur-prev;
    _resPrev[k]=cur;
    if(diff>0) _resAcc.in[k]=(_resAcc.in[k]||0)+diff;
    else if(diff<0) _resAcc.out[k]=(_resAcc.out[k]||0)-diff;
  }
  _resBucketSec += d;
  if(_resBucketSec >= 1){
    _resBucketSec = 0;
    _resBuckets.push({ t:Core.time, in:_resAcc.in, out:_resAcc.out });
    _resAcc = null;
    while(_resBuckets.length>240) _resBuckets.shift();   // 留存约 4 分钟现实时间，足够覆盖 1 游戏小时（含休眠加速）
  }
}
// 汇总"过去 1 游戏小时(=60 游戏秒)"窗口内的产出/消耗
function resChangeLastHour(){
  const w0 = Core.time - 60, agg={ in:{}, out:{} };
  for(const b of _resBuckets){
    if(b.t < w0) continue;
    for(const k in b.in) agg.in[k]=(agg.in[k]||0)+b.in[k];
    for(const k in b.out) agg.out[k]=(agg.out[k]||0)+b.out[k];
  }
  return agg;
}
// 资源监测面板（新界面；灰色半透明主题）
function enterResMonitor(){
  hudHide(); $('resMonitorScreen').classList.remove('hidden');
  renderResMonitor();
}
function exitResMonitor(){
  $('resMonitorScreen').classList.add('hidden'); hudShow();
}
function renderResMonitor(){
  const body=$('resMonBody'); if(!body) return;
  const agg=resChangeLastHour();
  const header=$('resMonHead');
  if(header) header.innerHTML = `过去 <b>1 游戏小时</b> 资源变化`;
  const rows=[];
  let maxAbs=0;
  // 先算净变化用于排序与前缀
  const net={};
  for(const k of RES_MONITOR_KEYS){
    const tin=agg.in[k]||0, tout=agg.out[k]||0;
    net[k]=tin-tout;
    maxAbs=Math.max(maxAbs, Math.abs(tin), Math.abs(tout));
  }
  // 按总体活跃度降序展示
  const order=[...RES_MONITOR_KEYS].sort((a,b)=> (Math.abs(net[b])-Math.abs(net[a])));
  for(const k of order){
    const tin=agg.in[k]||0, tout=agg.out[k]||0;
    const width = maxAbs>0 ? Math.max(2, Math.abs(net[k])/maxAbs*100) : 0;
    const ic = {metal:'🟤',organics:'🌿',water:'💧',oxygen:'🫁',fuel:'⛽',energy:'⚡',silicon:'💠'}[k]||k;
    const netStr = net[k]>=0 ? `+${fmtResVal(k,net[k])}` : `-${fmtResVal(k,-net[k])}`;
    rows.push(`<div class="rm-row">
      <div class="rm-top"><span class="rm-name">${ic} ${RES_LABEL[k]||k}</span>
        <span class="rm-net ${net[k]>=0?'up':'down'}">${netStr} ${Core.resUnit[k]||''}</span></div>
      <div class="rm-bar"><i class="${net[k]>=0?'up':'down'}" style="width:${width}%;"></i></div>
      <div class="rm-sub">产 <b class="up">+${fmtResVal(k,tin)}</b> · 耗 <b class="down">-${fmtResVal(k,tout)}</b> · 净 ${netStr}</div>
    </div>`);
  }
  body.innerHTML = rows.join('') || '<div class="drone-empty">暂无数据</div>';
}
const RES_LABEL={ metal:'金属', organics:'有机物', water:'水分', oxygen:'氧气', fuel:'燃料', energy:'能量', silicon:'硅岩' };

// 重建覆盖源：主基地原点 + 每座已建塔
function rebuildPowerSources(){
  if(!window.SimPower) return;
  SimPower.clear();
  SimPower.setOrigin(BASE_R, BASE_R);
  for(const k in Core.buildings){
    if(!FACILITIES[k] || !FACILITIES[k].powerTower) continue;
    for(const b of buildsOf(k)){
      if(!b || !b.built) continue;
      const c=SimGrid.toWorld(b.gx, b.gy);
      const rad=(FACILITIES[k].base.power.radius*LV_MULT_EFF*(b.level||1));
      SimPower.addTower(c.x+(b.w-1)*SimGrid.CELL/2, c.y+(b.h-1)*SimGrid.CELL/2, rad);
    }
  }
}
// 设施是否被无线电力覆盖（未建/主舱视为覆盖）
function facilityCovered(k){
  const arr=buildsOf(k);
  if(!arr.length) return true;
  if(FACILITIES[k] && FACILITIES[k].powerTower) return true; // 塔自身即电源
  if(!window.SimPower) return true;
  // 只要有一台已建且在覆盖内，视为该类型整体覆盖
  let anyCovered=false, anyBuilt=false;
  for(const b of arr){
    if(!b || !b.built) continue;
    anyBuilt=true;
    const c=SimGrid.toWorld(b.gx, b.gy);
    if(SimPower.isCovered(c.x+(b.w-1)*SimGrid.CELL/2, c.y+(b.h-1)*SimGrid.CELL/2)) anyCovered=true;
  }
  return anyBuilt ? anyCovered : true;
}
// 限频提示"超出无线范围"
function maybeWarnOutOfRange(){
  const now=performance.now();
  if(now-_powerWarnT>6000){ _powerWarnT=now; toast('⚠ 有设施超出无线电力范围，无法运行'); }
}

function clampVitals(){
  for(const k in VITALS_DEF){
    const d=VITALS_DEF[k];
    Core.vitals[k]=clamp(Core.vitals[k],0,d.max);
  }
  Core.resources.energy=clamp(Core.resources.energy,0,5000);
  Core.resources.fuel=clamp(Core.resources.fuel,0,1000);
}

/* ---------- DOM 包装 ---------- */

// ============================================================
//  界面控制
// ============================================================
function hudShow(){ $('hud').classList.remove('hidden'); }
function hudHide(){ $('hud').classList.add('hidden'); }

// 宇航员主属性（M5-3 面板四项；M5-10 增补 HP）
const PANEL_KEYS=['hp','oxygen','water','food','fatigue'];
// M5-10 状态条悬浮浮窗：鼠标移入属性条在旁边显示详细数据
function astroTipHtml(k){
  const V=VITALS_DEF[k], now=Core.vitals[k]||0;
  if(k==='hp'){
    const fa=Core.vitals.fatigue||0, wa=Core.vitals.water||0, fo=Core.vitals.food||0, o2=Core.vitals.oxygen||0;
    const dmg=[];
    if(fo<=0) dmg.push('饱食为0');
    if(wa<=0) dmg.push('水分为0');
    if(o2<=0) dmg.push('缺氧');
    if(fa>=100) dmg.push('疲劳满');
    return `生命 <b>${now.toFixed(0)}/100</b><br>`+
      `&#8987 每 5 分钟回复 1 点（不满时）<br>`+
      `&#10060 ${dmg.length? ('正在扣血：'+dmg.join('、')):'暂无伤害来源 · 每分钟-1'}；(HP=0 才死亡，休眠时不因疲劳扣血)`;
  }
  if(k==='oxygen'){
    const stock=Core.resources.oxygen||0;
    return `氧气（自带瓶）<b>${now.toFixed(0)}%</b> = ${(now/100*OXYGEN.capML).toFixed(0)} ml / ${OXYGEN.capML} ml<br>`+
      `基地氧库 <b>${fmtResVal('oxygen',stock)}</b> ${Core.resUnit.oxygen||'ml'}<br>`+
      `消耗：基础 250ml/分，运动/交互×2，休眠×0.5<br>舱内呼吸氧库恒回满，出舱只用自带瓶`;
  }
  if(k==='water'){
    return `水分 <b>${now.toFixed(1)}%</b> = ${(now/100*METAB.water.capGram).toFixed(0)} g / ${METAB.water.capGram} g<br>`+
      `消耗：基础 100g/h，交互×2，休眠×0.5<br>饮水按缺量补满并耗仓库水`;
  }
  if(k==='food'){
    return `饱食 <b>${now.toFixed(1)}%</b> = ${(now/100*METAB.food.capGram).toFixed(0)} g / ${METAB.food.capGram} g<br>`+
      `消耗：基础 80g/h，运动/交互×2，休眠×0.5<br>食物合成机直接耗有机物补满`;
  }
  if(k==='fatigue'){
    const cmf=Core.vitals.comfort||0;
    const est=Math.ceil((now||0)/((1+cmf/100)*PROGRESS.sleepFatiguePerHour));
    return `疲劳 <b>${now.toFixed(0)}%</b>（满值触发扣血）<br>`+
      `休眠预计 <b>${est}</b> 游戏小时（疲劳÷[12.5%×(1+舒适/100)]向上取整）<br>休眠时时间×加速，水/饱食<10%强制醒来`;
  }
  return V?`${V.label} ${now.toFixed(0)}%`:'';
}
function buildAstroDom(){
  const box=$('astroContent'); if(!box) return; box.innerHTML='';
  for(const k of PANEL_KEYS){
    const d=VITALS_DEF[k];
    const row=document.createElement('div'); row.className='astro-row'; row.dataset.k=k;
    row.innerHTML=`<span class="lbl">${d.label}</span>
      <div class="astro-bar"><i style="background:${d.color}"></i></div>
      <span class="val"></span>`;
    // M5-10 悬浮浮窗
    row.addEventListener('mouseenter',()=>showAstroTip(row,k));
    row.addEventListener('mousemove',(e)=>moveAstroTip(e));
    row.addEventListener('mouseleave',hideAstroTip);
    box.appendChild(row);
  }
}
function showAstroTip(row,k){ const t=$('astroTip'); if(!t) return; t.innerHTML=astroTipHtml(k); t.style.display='block'; }
function moveAstroTip(e){ const t=$('astroTip'); if(!t) return; const pad=14; t.style.left=(e.clientX+pad)+'px'; t.style.top=(e.clientY+pad)+'px'; }
function hideAstroTip(){ const t=$('astroTip'); if(t) t.style.display='none'; }
function renderHudStats(){
  if(Core.vitals.hp==null) Core.vitals.hp=100;
  if(!$('astroContent').children.length) buildAstroDom();
  for(const k of PANEL_KEYS){
    const d=VITALS_DEF[k], row=$('astroContent').querySelector(`[data-k="${k}"]`);
    if(!row) continue;
    let val=Core.vitals[k]||0;
    if(k==='hp' && val==null) val=100;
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
  // 次级（温度/舒适）
  const v=Core.vitals;
  $('astroSub').textContent=`温度 ${(v.temperature||0).toFixed(0)}° · 舒适 ${(v.comfort||0).toFixed(0)}%`;
  // M5-6 时间独立为圆盘 UI；宇航员面板下方仅保留行星/相位/风速
  const w=weatherObs();
  $('astroMeta').innerHTML=`🪐 ${Core.planet?Core.planet.name:'—'} · ${phaseIcon()}${phaseNameNow()}<br>🍃 风速 ${Core.wind!=null?Core.wind.toFixed(1):'0'} m/s${w?` · ${w.name}`:''}`;
  renderClock();
}

// M5-6 独立时间圆盘：背景色指示昼夜相位，指针旋转指示时刻，下方显示具体时间
// M5-7 加小时刻度(24格) + 昼夜图标(☀️/🌇/🌙)
function renderClock(){
  const dial=$('clockDial'), wrap=$('clockHandWrap'), txt=$('clockText'), ic=$('clockIcon');
  if(!dial || !wrap || !txt) return;
  // 首次：生成 24 个小时刻度（3/6/9/12 点为大刻度）
  if(!dial._ticksDone){
    dial._ticksDone=true;
    const tk=$('clockTicks'); if(tk){
      tk.innerHTML='';
      for(let h=0;h<24;h++){
        const i=document.createElement('i');
        if(h%6===0) i.className='major';
        i.style.transform='rotate('+(h*15)+'deg) translateY(-33px)';   // M5-8 刻度绕盘心铺满一圈
        tk.appendChild(i);
      }
    }
  }
  const phase=phaseNameNow();
  const col = phase==='dawn'  ? '#8f7fd0'
            : phase==='day'   ? '#58b8ff'
            : phase==='dusk'  ? '#ff8f3d'
            : '#1e2a5e';                 // night 深蓝
  dial.style.background = col;
  // 昼夜图标：白天☀️ / 黎明与黄昏🌇 / 夜晚🌙
  if(ic){
    ic.textContent = phase==='day'  ? '☀️'
                   : phase==='night' ? '🌙'
                   : '🌇';               // dawn / dusk
  }
  const frac=(Core.time%DAY_SEC)/DAY_SEC;
  wrap.style.transform = 'rotate('+(frac*360)+'deg)';
  const hours=((Core.time%DAY_SEC)/DAY_SEC)*24;
  const hh=Math.floor(hours), mm=Math.floor((hours-hh)*60);
  const pad=n=>String(n).padStart(2,'0');
  txt.textContent=`第 ${Core.day} 天 ${pad(hh)}:${pad(mm)}`;
}

function statHelp(k){
  const tips={
    oxygen:'氧气：自带氧气瓶(120L)，舱内呼吸基地氧库并恒回满，出舱用瓶、耗尽窒息。绿植产氧极慢，造【氧气合成站】补氧库。',
    water:'水分：总量 1500g，基础耗 100g/h，交互×2、休眠×0.5。舱内【饮水机】按缺量补满（消耗仓库水）。',
    food:'饱食度：总量 1500g，基础耗 80g/h，运动/交互×2、休眠×0.5。舱内【食物合成机】直接消耗有机物补满。',
    fatigue:'疲劳：恒速上升。休眠舱可在一段时间内快速消除（睡眠时长=疲劳÷[12.5%×(1+舒适/100)]，向上取整游戏小时）。',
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

// M5-3 资源显示（直角框，不显示容量——仓库无限）；M5-6 加单位显示
// M5-8 各资源警示阈值：低于 warn 变黄、低于 crit 变红（"接近枯竭"）
// M5-10 去除"食物"资源；内部基准：金属/有机物/水=kg，氧气=ml；可点击切换单位
const RES_KEYS=[
  ['metal','🟤','金属',  80, 20],['organics','🌿','有机物', 15, 5],
  ['water','💧','水',    5, 1],['oxygen','🫁','氧',  400000,150000],
  ['energy','⚡','能量', 50, 15],['fuel','⛽','燃料', 40, 15],
];
// M5-10 可切换单位序列（内储基准：kg / ml）
const RES_UNIT_CHOICES={ metal:['kg','t'], organics:['g','kg','t'], water:['g','kg','t'], oxygen:['ml','l'] };
// 内部基准值 → 当前单位数值
function resValInUnit(k,v){
  const u=Core.resUnit[k]||'kg';
  if(k==='oxygen') return u==='l' ? v/1000 : v;   // 内储 ml
  if(u==='g') return v*1000;
  if(u==='t') return v/1000;
  return v;                                        // 'kg'
}
// 按当前单位格式化资源数值（不带单位后缀）
function fmtResVal(k,v){
  const d=resValInUnit(k,v);
  if(!isFinite(d)) return '0';
  if(Math.abs(d)>=100000) return Math.round(d).toLocaleString('zh-CN');
  if(Math.abs(d)>=100) return Math.round(d)+'';
  if(Math.abs(d)>=10) return d.toFixed(1).replace(/\.0$/,'');
  if(Math.abs(d)>=1) return d.toFixed(2).replace(/\.?0+$/,'');
  return d.toFixed(2);
}
// 点击资源行循环切换显示单位
function cycleResourceUnit(k){
  const arr=RES_UNIT_CHOICES[k]; if(!arr) return;
  let i=arr.indexOf(Core.resUnit[k]); i=(i+1)%arr.length;
  Core.resUnit[k]=arr[i];
  renderHudResources();
}
function renderHudResources(){
  const box=$('resContent'); if(!box) return;
  if(!box.children.length){
    for(const [k,em,lb] of RES_KEYS){
      const row=document.createElement('div'); row.className='res-line'; row.dataset.r=k;
      row.innerHTML=`<span>${em} ${lb}</span><b></b><em class="res-unit"></em>`;
      row.onclick=()=>cycleResourceUnit(k);
      row.title='点击切换单位';
      box.appendChild(row);
    }
  }
  for(const [k,em,lb,warn,crit] of RES_KEYS){
    const row=box.querySelector(`[data-r="${k}"]`); if(!row) continue;
    const v=Core.resources[k]||0;
    row.querySelector('b').textContent = fmtResVal(k, v);
    // M5-10 单位随切换实时刷新；氧气需贴终态单位
    const rowUnit = row.querySelector('.res-unit');
    rowUnit.textContent = Core.resUnit[k] || '';
    // M5-8 资源警示色：接近枯竭→红，较低→黄，其余正常（与当前展示单位无关，基于内储值）
    let level='';
    if(typeof crit==='number' && v<=crit) level='crit';
    else if(typeof warn==='number' && v<=warn) level='warn';
    row.classList.toggle('crit', level==='crit');
    row.classList.toggle('warn', level==='warn');
  }
}
// M5-10 仓库数值格式化：按当前单位换算（数值主值，单位由调用方给出）
function fmtStockVal(k,v){ return fmtResVal(k,v); }

/* ---------- 建造界面 ---------- */
function enterBuild(focusKey){
  hudHide(); $('buildScreen').classList.remove('hidden');
  renderBuildResTop(); renderBuildList(focusKey);
}
function exitBuild(){
  $('buildScreen').classList.add('hidden'); hudShow();
}

/* ---------- 无限仓库界面（M1-6） ---------- */
// 仓库展示的资源（含单位与图标），M5-10 去除"食物"，单位随切换实时刷新
const STORAGE_VIEW=[
  {k:'metal',    icon:'🟤', label:'金属'},
  {k:'organics', icon:'🌿', label:'有机物'},
  {k:'water',    icon:'💧', label:'水分'},
  {k:'oxygen',   icon:'🫁', label:'氧气'},
  {k:'fuel',     icon:'⛽', label:'燃料'},
  {k:'energy',   icon:'⚡', label:'能量'},
  {k:'silicon',  icon:'💠', label:'硅岩'},
  {k:'siliconFuel', icon:'🔥', label:'硅岩燃料'},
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
      <div class="facility-desc" data-r="${s.k}" style="font-size:20px;font-weight:800;color:#fff">${fmtStockVal(s.k, v)} <span style="font-size:12px;color:var(--ink-dim)">${Core.resUnit[s.k]||''}</span></div>`;
    // 可切换单位：点击数值即循环
    const desc=card.querySelector('.facility-desc');
    desc.style.cursor='pointer'; desc.title='点击切换单位';
    desc.addEventListener('click', ()=>{ cycleRawUnit(s.k, v); });
    body.appendChild(card);
  }
}
// 仓库卡片点击切换单位并局部刷新数值（避免整面板重建的绑定丢失）
function cycleRawUnit(k){
  const arr=RES_UNIT_CHOICES[k]; if(!arr) return;
  let i=arr.indexOf(Core.resUnit[k]); i=(i+1)%arr.length;
  Core.resUnit[k]=arr[i];
  const desc=$('storageBody').querySelector(`.facility-desc[data-r="${k}"]`);
  if(desc){
    desc.innerHTML=`${fmtStockVal(k, Core.resources[k]||0)} <span style="font-size:12px;color:var(--ink-dim)">${Core.resUnit[k]||''}</span>`;
  }
}

/* ---------- M5-8 电网网络面板：发电/耗电/蓄电统计 ---------- */
function enterPower(){
  hudHide(); $('powerScreen').classList.remove('hidden');
  renderPowerPanel();
}
function exitPower(){
  $('powerScreen').classList.add('hidden'); hudShow();
}
function renderPowerPanel(){
  const body=$('powerBody'); if(!body) return;
  const st=Core._gridStats||{ producePerMin:0, consumePerMin:0, battery:0, batteryCap:300, coveredCnt:1 };
  const solarLv = Core.lvl('solar');
  const net = st.producePerMin - st.consumePerMin;
  const pct = (st.batteryCap>0)? (st.battery/st.batteryCap*100) : 0;
  // 覆盖内设施清单
  const live=[], dead=[];
  for(const k in FACILITIES){
    if(!Core.lvl(k) || FACILITIES[k].powerTower) continue;
    if(facilityCovered(k)) live.push(`${FACILITIES[k].emoji}${FACILITIES[k].name}`);
    else dead.push(`${FACILITIES[k].emoji}${FACILITIES[k].name}`);
  }
  const res=$('powerRes');
  if(res) res.innerHTML = `⚡ 蓄电池 <b>${st.battery.toFixed(1)}</b> / ${st.batteryCap} kWh`;
  body.innerHTML = `
    <div class="drone-station-card">
      <div class="drone-station-head"><span style="font-size:20px">⚡</span> 电网状态
        <span class="facility-lv" style="margin-left:auto">${solarLv?('太阳能×'+solarLv):'未建太阳能'}</span></div>
      <div class="power-grid">
        <div class="power-cell"><div class="pc-icon">⚡</div><div class="pc-name">每分钟发电</div><div class="pc-val" style="color:var(--good)">+${st.producePerMin.toFixed(2)} kWh/m</div></div>
        <div class="power-cell"><div class="pc-icon">🔌</div><div class="pc-name">每分钟耗电</div><div class="pc-val" style="color:var(--danger)">-${st.consumePerMin.toFixed(2)} kWh/m</div></div>
        <div class="power-cell"><div class="pc-icon">${net>=0?'🟢':'🔴'}</div><div class="pc-name">净速率</div><div class="pc-val">${net>=0?'+':''}${net.toFixed(2)} kWh/m</div></div>
        <div class="power-cell"><div class="pc-icon">🔋</div><div class="pc-name">电网总电量</div><div class="pc-val">${st.battery.toFixed(1)} / ${st.batteryCap} kWh</div></div>
      </div>
      <div class="di-sub" style="margin-top:8px">蓄电 <b>${pct.toFixed(0)}%</b> · 覆盖源 <b>${st.coveredCnt}</b> 处</div>
      <div style="height:7px;background:rgba(255,255,255,.1);border-radius:5px;overflow:hidden;margin-top:6px">
        <i style="display:block;height:100%;width:${clamp(pct,0,100)}%;background:linear-gradient(90deg,#58c4ff,#7ce0ff);border-radius:5px"></i>
      </div>
    </div>
    <div class="drone-station-card">
      <div class="drone-station-head"><span style="font-size:20px">🏭</span> 接入电网设施</div>
      <div class="di-sub" style="line-height:1.9">
        ${live.length? ('<span style="color:var(--good)">带电运行：</span>'+live.join(' · ')) : '<span style="color:var(--ink-dim)">暂无设施</span>'}
        ${dead.length? '<br><span style="color:var(--danger)">⚠ 断电停机：</span>'+dead.join(' · ') : ''}
      </div>
    </div>`;
}
// M5-8 电力范围显示切换：默认关闭，点击叠加/取消淡蓝正方形供电范围
function togglePowerRange(){
  Core.showPowerRange = !Core.showPowerRange;
  const sc=game && game.scene.getScene('Play');
  if(sc && sc._pwrGfx) sc._pwrGfx.setVisible(Core.showPowerRange);
  // M5-13 开启时按钮绿框高亮，关闭恢复
  const btn=$('btnRange'); if(btn) btn.classList.toggle('on', Core.showPowerRange);
  toast(Core.showPowerRange? '📡 已显示无线供电范围（淡蓝方块）' : '📡 已隐藏无线供电范围');
}
/* ---------- M5-7 无人机管理界面：查看/手动操控各无人机站 ---------- */
function enterDrone(){
  syncStations();
  hudHide(); $('droneScreen').classList.remove('hidden');
  renderDronePanel();
}
function exitDrone(){
  $('droneScreen').classList.add('hidden'); hudShow();
}
function renderDronePanel(){
  const body=$('droneBody'); body.innerHTML='';
  const res=$('droneRes');
  const explored = (Core.planet&&Core.planet.explored)||0;
  const req = DRONE_STATION.takeoffReq;
  if(res) res.innerHTML = `📍 探索度 <b>${explored.toFixed(1)}%</b> / ${req}%`;
  const ids = Object.keys(Core.stations||{});
  if(!ids.length){
    body.innerHTML = `<div class="drone-empty">尚未建造「无人机站」设施。<br>每座无人机站将配备 <b>1 台采集无人机</b>（飞行器）与 <b>1 台探索无人机</b>（履带车）。<br>探索度达 <b>${req}%</b> 后，飞船方可跃迁离开当前星球。</div>`;
    return;
  }
  const gainPer = (lvl)=> DRONE_STATION.exploreTripGain + (lvl-1)*DRONE_STATION.exploreLevelMult;
  const multPer = (lvl)=> 1 + (lvl-1)*DRONE_STATION.collectLevelMult;
  ids.forEach((id, idx)=>{
    const st=Core.stations[id];
    const b=buildsOf('robot').find(x=>x&&x.id===id);
    const lvl=st.level||1;
    const card=document.createElement('div'); card.className='drone-station-card';
    const head=document.createElement('div'); head.className='drone-station-head';
    head.innerHTML = `<span style="font-size:20px">🛠</span> 无人机站 ${b?`#${idx+1}`:''}
      <span class="facility-lv">Lv.${lvl}</span>
      <span style="font-size:11px;color:#64759a;font-weight:400;margin-left:auto">采集 ×${multPer(lvl).toFixed(1)} · 探索 +${gainPer(lvl).toFixed(2)}%/趟</span>`;
    card.appendChild(head);
    card.appendChild(renderCollectRow(st, id));
    card.appendChild(renderExploreRow(st, id));
    body.appendChild(card);
  });
}
// 采集无人机（飞行器）信息行
function renderCollectRow(st, id){
  const c=st.collect, out=c.state==='out';
  const barCol = out?'#58c4ff':'#ffce6b';
  const stTxt = out?'<span class="st out">外出中</span>':'<span class="st charge">充电中</span>';
  const hours = out?(DRONE_STATION.tripHours-c.tripH).toFixed(1):'0';
  const row=document.createElement('div'); row.className='drone-row';
  row.innerHTML = `
    <div class="drone-emoji">🚁</div>
    <div class="drone-info">
      <div class="di-name">采集无人机 <span style="font-size:10px;color:#8494b8">飞行器</span> ${stTxt}</div>
      <div class="di-bar"><i style="width:${c.battery.toFixed(0)}%;background:${barCol}"></i></div>
      <div class="di-sub"><span>电量 <b>${c.battery.toFixed(0)}%</b></span>
        <span>外出 <b>${hours}/${DRONE_STATION.tripHours}h</b></span>
        <span>事件产出 <b>×${c.manualH>0?DRONE_STATION.manualMult:1}</b></span></div>
      <div class="drone-manual">
        <button class="panel-btn ${c.manualH>0?'on':''}" data-manual="${id}">${c.manualH>0?`⚡ 手动操控中 ${c.manualH.toFixed(1)}h (点击取消)`:'🎮 手动操控 ×4'}</button>
      </div>
    </div>`;
  row.querySelector('[data-manual]').addEventListener('click',()=>manualCollect(id));
  return row;
}
// 探索无人机（履带车）信息行
function renderExploreRow(st, id){
  const e=st.explore, out=e.state==='out';
  const barCol = out?'#6fe0a8':'#ffce6b';
  const stTxt = out?'<span class="st out">外出探索</span>':'<span class="st charge">充电中</span>';
  const hours = out?(DRONE_STATION.tripHours-e.tripH).toFixed(1):'0';
  const gain = (DRONE_STATION.exploreTripGain+(st.level-1)*DRONE_STATION.exploreLevelMult).toFixed(2);
  const row=document.createElement('div'); row.className='drone-row';
  row.innerHTML = `
    <div class="drone-emoji">🚜</div>
    <div class="drone-info">
      <div class="di-name">探索无人机 <span style="font-size:10px;color:#8494b8">履带车</span> ${stTxt}</div>
      <div class="di-bar"><i style="width:${e.battery.toFixed(0)}%;background:${barCol}"></i></div>
      <div class="di-sub"><span>电量 <b>${e.battery.toFixed(0)}%</b></span>
        <span>外出 <b>${hours}/${DRONE_STATION.tripHours}h</b></span>
        <span>本趟可加 <b>+${gain}%</b></span></div>
    </div>`;
  return row;
}
// 手动操控采集无人机：临时把资源事件产出 ×4（持续 manualHours 游戏小时）
function manualCollect(id){
  const st = Core.stations && Core.stations[id];
  if(!st) return;
  const c=st.collect;
  if(c.manualH>0){ c.manualH=0; toast('🖥 已取消手动操控'); renderDronePanel(); return; }
  if(c.state!=='out'){ toast('⚠ 采集无人机未在外出中，无法手动操控'); return; }
  c.manualH = DRONE_STATION.manualHours;
  toast(`🎮 手动操控采集无人机 ${DRONE_STATION.manualHours} 游戏小时，资源事件产出 ×${DRONE_STATION.manualMult}`);
  logEvent('🎮','手动操控采集', `采集无人机资源事件产出 ×${DRONE_STATION.manualMult}`, `持续 ${DRONE_STATION.manualHours} 小时`);
  renderDronePanel();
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
    const f=FACILITIES[k];
    const arr=buildsOf(k);
    const builtArr=arr.filter(b=>b&&b.built);
    const cnt=builtArr.length;
    const lvlSum=Core.lvl(k);
    const card=document.createElement('div');
    card.className='facility-card';
    card.style.borderColor = focus===k ? 'var(--accent)' : 'var(--line)';
    let html=`
      <div class="facility-name"><span class="facility-icon">${f.icon}</span>
        ${f.name}<span class="facility-lv">${cnt?('×'+cnt+' 台 · Lv '+lvlSum+' / '+(MAX_LEVEL*cnt)):'未建造'}</span></div>
      <div class="facility-desc">${f.desc}</div>
      <div class="facility-stats">${facilityStatsLine(k, cnt)}</div>`;
    // 每台实例的升级/拆除（M5-4 每台独立升级至 5 级）
    if(cnt>0){
      html+=`<div class="facility-instances">`;
      for(const b of builtArr){
        const maxed=b.level>=BUILD_CFG.maxLevel;
        const mult=Math.pow(LV_MULT_COST, b.level-1);
        const cost={}; for(const c in f.base.cost){ cost[c]=Math.ceil(f.base.cost[c]*mult); }
        const aff=Object.keys(cost).every(c=>Core.resources[c]>=cost[c]);
        html+=`<div class="inst-row"><span>#${b.id} Lv.${b.level}</span>`;
        if(!maxed){
          const ch=Object.entries(cost).map(([c,v])=>`<span class="chip ${Core.resources[c]>=v?'':'no'}">${resIcon(c)}${Math.floor(v)}</span>`).join('');
          html+=`<button class="panel-btn ${aff?'':'soft'}" data-up="${k}|${b.id}" ${aff?'':'disabled'}>⬆ Lv.${b.level+1}</button> ${ch}`;
        } else html+=`<em style="opacity:.6;font-style:normal">满级</em>`;
        html+=`<button class="panel-btn soft" data-how="${k}|${b.id}">🗑</button></div>`;
      }
      html+=`</div>`;
    }
    // 新建按钮（达上限/有在建则提示）
    const reqIns = arr.filter(b=>b&&!b.built).length;
    if(cnt<BUILD_CFG.maxInstances){
      const cost2={}; const mult2=Math.pow(LV_MULT_COST,0);
      for(const c in f.base.cost){ cost2[c]=Math.ceil(f.base.cost[c]*mult2); }
      const aff2=Object.keys(cost2).every(c=>Core.resources[c]>=cost2[c]);
      const ch2=Object.entries(cost2).map(([c,v])=>`<span class="chip ${Core.resources[c]>=v?'':'no'}">${resIcon(c)}${Math.floor(v)}</span>`).join('');
      html+=`<div class="facility-actions"><button class="panel-btn ${aff2?'':'soft'}" data-k="${k}" ${aff2?'':'disabled'}>🔨 建造（施工，10次建成）</button></div>
        <div class="cost" style="margin-top:8px">${ch2}</div>`;
    } else {
      html+=`<div class="facility-actions"><button class="panel-btn soft" disabled>已达上限 ${BUILD_CFG.maxInstances} 台</button></div>`;
    }
    if(reqIns>0) html+=`<div style="margin-top:6px;color:var(--warn);font-size:12px">🚧 ${reqIns} 台施工中，走近点击施工</div>`;
    card.innerHTML=html;
    body.appendChild(card);
  }
  // 绑定建造
  body.querySelectorAll('[data-k]').forEach(btn=>{
    btn.addEventListener('click',()=>{
      buildOrUpgrade(btn.dataset.k);
      renderBuildResTop(); renderBuildList(Core._focus);
    });
  });
  // 绑定单台升级 / 拆除
  body.querySelectorAll('[data-up]').forEach(btn=>{
    btn.addEventListener('click',()=>{
      const [k,bid]=btn.dataset.up.split('|');
      upgradeInstance(k,bid);
      renderBuildResTop(); renderBuildList(Core._focus);
    });
  });
  body.querySelectorAll('[data-how]').forEach(btn=>{
    btn.addEventListener('click',(e)=>{
      e.stopPropagation();
      const [k,bid]=btn.dataset.how.split('|');
      demolishFacility(k,bid);
      renderBuildResTop(); renderBuildList(Core._focus);
    });
  });
}
function resIcon(c){ return {metal:'🟤',organics:'🌿',energy:'⚡',fuel:'⛽',water:'💧',oxygen:'🫁',silicon:'💠',siliconFuel:'🔥'}[c]||c; }
function resUnit(c){ return {metal:'kg',organics:'kg',fuel:'kg',water:'kg',oxygen:'ml',energy:'kWh',silicon:'kg',siliconFuel:'kg'}[c]||''; }

function facilityStatsLine(k,lvl){
  const f=FACILITIES[k]; if(!lvl) return f.rateLabel? `（尚未建造，构建后可持续产出）`: '';
  const e=Core.eff(k); const lines=[];
  if(e.energy!==undefined) lines.push(`⚡ 发电 ${e.energy} kWh/天`);
  if(e.water!==undefined) lines.push(`💧 产水 ${e.water} kg/天`);
  if(e.oxygen!==undefined) lines.push(`🫁 产氧 ${(e.oxygen*OXYGEN.prodMLunitDay).toFixed(0)} ml/天`);
  if(e.organics!==undefined) lines.push(`🌱 产有机物 ${e.organics} kg/天（供进食）`);
  if(e.silicon!==undefined) lines.push(`💠 产硅岩 ${e.silicon} kg/天（星门点火燃料前驱）`);
  if(e.robots!==undefined){
    // M5-7 无人采集机 = 无人机站：每台含 1 采集无人机(飞行器) + 1 探索无人机(履带车)
    const liveTag = facilityCovered('robot')?'⚡':'🔌断电';
    const expGain = DRONE_STATION.exploreTripGain;   // 基础每趟探索度
    const colAmt  = DRONE_STATION.collectMetalAmt;   // 基础每事件金属量
    lines.push(`🚁 无人机站 ${Core.robots} 座｜${liveTag}`);
    lines.push(`　· 每站：1 台采集无人机 + 1 台探索无人机（电量 10 小时充满，出勤 10 小时）`);
    lines.push(`　· 探索无人机每趟 +${expGain}% 探索度（慢探索后飞船方可跃迁离开）`);
    lines.push(`　· 采集无人机每小时事件判定：🟤${colAmt}kg / 🌿${DRONE_STATION.collectOrgAmt}kg（手动操控 ×${DRONE_STATION.manualMult}）`);
  }
  if(f.powerTower) lines.push(`📡 覆盖半径 +${(f.base.power.radius*LV_MULT_EFF*lvl).toFixed(0)} px`);
  if(f.needEnergy) lines.push(`⚠ 耗能 ${(f.needEnergy*LV_MULT_EFF*lvl).toFixed(1)} kWh/天`);
  if(f.needWater) lines.push(`⚠ 耗水 ${(f.needWater*LV_MULT_EFF*lvl).toFixed(1)} kg/天`);
  return lines.map(L=>`<div>${L}</div>`).join('');
}

function buildOrUpgrade(k){
  // 未建 → 选点建造（M5-4 交互式施工）
  const arr=buildsOf(k);
  if(!arr.length){ requestPlace(k); return; }
  // 已建 → 默认升级第一台（界面里已提供逐台升级）
  if(arr[0] && arr[0].built) upgradeInstance(k, arr[0].id);
}

// M5-4 升级某台实例（每台最高 5 级）
function upgradeInstance(k, bid){
  const arr=buildsOf(k);
  const b=arr.find(x=>x.id===bid)||arr[0];
  if(!b || !b.built){ toast('该设施仍在施工中'); return; }
  if(b.level>=BUILD_CFG.maxLevel){ toast(`已达最高等级 Lv.${BUILD_CFG.maxLevel}`); return; }
  const mult=Math.pow(LV_MULT_COST, b.level-1), f=FACILITIES[k];
  const cost={}; for(const c in f.base.cost){ cost[c]=Math.ceil(f.base.cost[c]*mult); }
  for(const c in cost){ if(Core.resources[c]<cost[c]){ toast(`资源不足：缺少 ${resIcon(c)} ${Math.floor(cost[c])} ${resUnit(c)}`); return; } }
  for(const c in cost){ Core.resources[c]-=cost[c]; }
  b.level++;
  if(k==='robot' && Core.robots<ROBOT_MAX){ Core.robots++; }
  toast(`⬆️ ${FACILITIES[k].name} #${b.id} 升级至 Lv.${b.level}`);
  if(window.Sfx) Sfx.play('upgrade');   // M6-4 升级音效（用户 machineUpgrade.mp3 优先，缺用合成）
  refreshPlayRender();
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
// 确认落座（当前 ghost 格 → 校验料 → 建施工点 → 由宇航员交互施工（M5-4））
let _buildSeq=0;
function confirmPlace(){
  const st=Core._placing, g=(game.scene.getScene('Play'))._ghost;
  if(!st||!g) return;
  const cell=g._cell;
  if(!SimGrid.canPlace(cell.gx, cell.gy, st.w, st.h)){ toast('⚠ 该位置已被占用或超出范围'); return; }
  // M5-4 每种设施上限
  const instCount = Array.isArray(Core.buildings[st.k]) ? Core.buildings[st.k].length : (Core.buildings[st.k]?1:0);
  if(instCount >= BUILD_CFG.maxInstances){ toast(`⚠ ${FACILITIES[st.k].name} 已达上限 ${BUILD_CFG.maxInstances} 台`); return; }
  for(const c in st.cost){ Core.resources[c]-=st.cost[c]; }
  // 建一台"施工中"实例（built=false, prog=0），占用网格，需交互施工 10 次建成
  const id = st.k+'_'+(++_buildSeq);
  const inst={ id, level:1, built:false, prog:0, gx:cell.gx, gy:cell.gy, w:st.w, h:st.h, key:st.k, constructTime:0 };
  if(!Array.isArray(Core.buildings[st.k])) Core.buildings[st.k]=[];
  Core.buildings[st.k].push(inst);
  SimGrid.place(id, cell.gx, cell.gy, st.w, st.h);
  // 登记到待施工表，供"走近点击"继续施工
  const scene=game.scene.getScene('Play');
  if(scene) scene._pendingBuilds[id]=inst;
  cancelPlaceHook(true);
  toast(`🔨 ${FACILITIES[st.k].name} 施工点已立，走近它点击施工（10 次建成）`);
  try{
    const sc=game.scene.getScene('Play');
    const c=SimGrid.toWorld(cell.gx,cell.gy);
    pixelBurst(sc, c.x+(st.w-1)*SimGrid.CELL/2, c.y+(st.h-1)*SimGrid.CELL/2,
      { n:10, colors:[0xffd43b,0xf59f00,0xfff3bf], up:true, spread:80, depth:30 });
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
// 拆除某台实例：返还 60% 材料，释放网格
function demolishFacility(k, bid){
  const arr=buildsOf(k);
  const b = bid!=null ? arr.find(x=>x.id===bid) : arr[0];
  if(!b || !b.built) return;
  SimGrid.remove(b.built? k:b.id, b.gx, b.gy, b.w||1, b.h||1);
  const f=FACILITIES[k];
  const refund={};
  // 返还该台各级建造成本的 60%（累计）
  for(let L=0;L<b.level;L++){
    const m=Math.pow(LV_MULT_COST, L);
    for(const c in f.base.cost){
      const v=Math.ceil(f.base.cost[c]*m);
      refund[c]=(refund[c]||0)+Math.floor(v*0.6);
    }
    if(k==='robot' && L===0){ Core.robots=Math.max(Core.robots-1,3); } // 保留初始3台
  }
  for(const c in refund){ Core.resources[c]=(Core.resources[c]||0)+refund[c]; }
  // 从数组中移除该实例；清空则删 key
  const idx=arr.findIndex(x=>x.id===b.id);
  if(idx>=0) arr.splice(idx,1);
  if(arr.length===0) delete Core.buildings[k];
  const sc=game && game.scene.getScene('Play');
  if(sc && sc._pendingBuilds) delete sc._pendingBuilds[b.id];
  toast(`🗑 ${f.name} 已拆除，返还部分材料`);
  refreshPlayRender();
}
// 落座/拆除/移动后重刷一次世界（重建场景保持精灵一致）
function refreshPlayRender(){
  if(!game) return;
  const scene=game.scene.getScene('Play');
  if(!scene||!scene.facilities) return;
  // M5-8 重建前：一并销毁上次刷新的辅助文本（Lv 徽章 + 待建百分比），防止重叠/残留
  if(scene._scaffoldGfx){ for(const g of scene._scaffoldGfx){ if(g) g.destroy(); } scene._scaffoldGfx=[]; }
  if(scene._hintTexts){ for(const t of scene._hintTexts){ if(t) t.destroy(); } scene._hintTexts=[]; }
  scene._hintTexts = scene._hintTexts||[];
  for(const k in scene.facilities){ scene.facilities[k].destroy(); }
  scene.facilities={};
  // 重建已建设施 + 施工脚手架（M5-4 多台）
  const CELL=SimGrid.CELL;
  scene._scaffoldGfx = scene._scaffoldGfx||[];
  for(const k in Core.buildings){
    for(const b of buildsOf(k)){
      const f=FACILITIES[k]; if(!f) continue;
      const w=b.w||1,h=b.h||1;
      const c=SimGrid.toWorld(b.gx,b.gy);
      const cx=c.x+(w-1)*CELL/2, cy=c.y+(h-1)*CELL/2;
      if(b.built){
        const spr=scene.add.sprite(cx,cy, k+'Tex');
        spr.setScale(1.6).setDepth(5); spr.setInteractive({useHandCursor:true});
        scene.facilities[b.id]=spr;
        if(k==='wind' && scene.attachWindBlade) scene.attachWindBlade(scene, cx, cy); // M5-17 风叶叠加
        spr.on('pointerdown',()=>{ Core._focus=k; enterBuild(k); });
        if((b.level||1)>1){ const lt=scene.add.text(cx, cy-h/2-12,'Lv.'+b.level,
          {fontSize:'11px',color:'#ffd43b',fontFamily:'inherit'}).setOrigin(0.5).setDepth(6); scene._hintTexts.push(lt); }
      } else {
        // 施工脚手架（未建成）—— 登记到 _scaffoldGfx 供下次刷新销毁
        const fs=scene.add.graphics().setDepth(5);
        fs.fillStyle(0xffd43b,0.22).fillRect(cx-w*CELL/2, cy-h*CELL/2, w*CELL, h*CELL);
        fs.lineStyle(1.5,0xffd43b,0.7).strokeRect(cx-w*CELL/2, cy-h*CELL/2, w*CELL, h*CELL);
        scene._scaffoldGfx.push(fs);
        // M5-8 百分比文本登记到 _hintTexts：刷新时随之一并销毁，避免重叠残留
        const pt=scene.add.text(cx, cy-4, '🔨 '+(Math.floor((b.prog||0)*100))+'%',
          {fontSize:'15px',color:'#ffd43b',fontFamily:'inherit'}).setOrigin(0.5).setDepth(6);
        scene._hintTexts.push(pt);
      }
    }
  }
  renderBuildResTop();
  // M5-7 同步无人机站表并重绘站内无人机（建造/升级/拆除/读档后）
  syncStations();
  if(scene._buildStationDrones) scene._buildStationDrones();
}

/* ---------- 星系地图 ---------- */
let mapCtx=null, mapW=0, mapH=0, selPi=0, trailLayer=null;
// M5-15 星系公转：行星绕恒星做不同半径轨道匀速公转，外圈更慢
let _orb=null, _mapRaf=null;
const _mapT=()=>performance.now()/1000;
function orbitFor(N){
  if(_orb && _orb.n===N) return _orb;
  const R=Math.min(mapW,mapH)/2.6;
  _orb={ n:N, r:[], ph:[] };
  for(let i=0;i<N;i++){
    // 内→外：轨道半径从 0.55R 到 1.7R，初始相位错开
    _orb.r[i]= R*(0.55 + (N>1? i/(N-1):0)*1.15);
    _orb.ph[i]= (i/N)*Math.PI*2 + (i*1.3);
  }
  return _orb;
}
function mapPlanetXY(i){
  const o=orbitFor(Core.planets.length), cx=mapW/2, cy=mapH/2;
  const w=0.9/o.r[i];                      // 角速度 ∝ 1/轨道半径 → 外圈慢
  const a=o.ph[i]+_mapT()*w;
  return { x:cx+Math.cos(a)*o.r[i], y:cy+Math.sin(a)*o.r[i], r:o.r[i] };
}
// M5-16 星图视图：平移(拖动) + 缩放(右下角按钮)
let _view={ox:0,oy:0,scale:1}, _drag=null;
function _pScreen(i){
  const o=orbitFor(Core.planets.length), cx=mapW/2, cy=mapH/2, s=_view.scale;
  const w=0.9/o.r[i], a=o.ph[i]+_mapT()*w;
  return { x:cx+_view.ox+Math.cos(a)*o.r[i]*s, y:cy+_view.oy+Math.sin(a)*o.r[i]*s, r:o.r[i]*s };
}
function scaleMap(f){ _view.scale=clamp(_view.scale*f, 0.5, 3); }
// M5-16 星图背景：随机像素星星 + 行星 64×64 像素贴图
let _bgStars=null, _ptex=null;
function uiRnd(n){ let s=(n>>>0)||1; return ()=>{ s=(s*1664525+1013904223)>>>0; return s/0xffffffff; }; }
function makePlanetTex(pl, idx){
  const S=64, cv=document.createElement('canvas'); cv.width=cv.height=S; const g=cv.getContext('2d');
  const rnd=uiRnd(idx*7919+(pl.name?pl.name.length:0)*37+5);
  const img=g.createImageData(S,S), d=img.data, cx=31.5, cy=31.5, R=29;
  const br=pl.color>>16&255, bg=pl.color>>8&255, bb=pl.color&255;
  const sA=rnd()*100;
  const n1=(x,y)=>Math.sin(x*0.2+sA)*Math.cos(y*0.18+sA*1.3);
  const n2=(x,y)=>Math.sin(x*0.06+sA*2.7)*Math.cos(y*0.05+sA*0.9);
  for(let y=0;y<S;y++) for(let x=0;x<S;x++){
    const dx=x-cx, dy=y-cy, dist=Math.sqrt(dx*dx+dy*dy);
    if(dist<=R){
      const edge=dist/R, terr=n1(x,y)*0.5+n2(x,y)*0.5;
      let f=1-edge*0.32+terr*0.18 + (-(dx/R)*0.18 - (dy/R)*0.10);  // 顶部高光/底部阴影
      const i=(y*S+x)*4; d[i]=clamp(br*f,0,255); d[i+1]=clamp(bg*f,0,255); d[i+2]=clamp(bb*f,0,255); d[i+3]=255;
    }
  }
  g.putImageData(img,0,0);
  g.globalCompositeOperation='destination-over';     // 外围淡光晕
  g.beginPath(); g.arc(cx,cy,R+2,0,7); g.strokeStyle='rgba(180,220,255,0.18)'; g.lineWidth=5; g.stroke();
  g.globalCompositeOperation='source-over';
  g.beginPath(); g.arc(cx-R*0.3, cy-R*0.42, R*0.16,0,7); g.fillStyle='rgba(255,255,255,0.5)'; g.fill();  // 镜面高光
  return cv;
}
function enterMap(){
  hudHide(); $('mapScreen').classList.remove('hidden');
  mapW=$('mapCanvas').clientWidth||($('mapCanvas').parentElement.clientWidth||800);
  mapH=$('mapCanvas').parentElement.clientHeight||500;
  $('mapCanvas').style.width=mapW+'px'; $('mapCanvas').style.height=mapH+'px';
  selPi = Core.planets.findIndex(p=>p.name===Core.planet.name);
  initMapCanvas();
  // M3-4：渲染星系四维信息条（恒星/行星数/密度/大小）
  renderGalaxyDimBar();
  _orb=null;                                     // 重建轨道参数（画布尺寸可能变化）
  if(_mapRaf) cancelAnimationFrame(_mapRaf);
  const loop=()=>{ renderMap(); _mapRaf=requestAnimationFrame(loop); };
  _mapRaf=requestAnimationFrame(loop);           // 行星公转动画
}
function exitMap(){ if(_mapRaf) cancelAnimationFrame(_mapRaf); _mapRaf=null; $('mapScreen').classList.add('hidden'); hudShow(); }

function initMapCanvas(){
  const cv=$('mapCanvas'); cv.innerHTML='';
  if(cv._cv){ cv._cv.remove(); }
  const c=document.createElement('canvas'); cv.appendChild(c);
  c.width=mapW; c.height=mapH; c.style.width=mapW+'px'; c.style.height=mapH+'px';
  mapCtx=c.getContext('2d');
  cv._cv=c;
  // M5-16 生成背景像素星空 + 各行星 64×64 贴图
  _bgStars=[];
  for(let i=0;i<170;i++){ _bgStars.push({ sx:Math.random()*1.5-0.2, sy:Math.random()*1.5-0.2, r:Math.random()*1.7+0.5, a:0.15+Math.random()*0.7 }); }
  _ptex=Core.planets.map((pl,i)=>makePlanetTex(pl,i));
  // M5-16 交互：长按左/右键拖动平移；单击(=少于拖拽阈值)选择行星
  _view={ox:0,oy:0,scale:1};
  c.addEventListener('contextmenu', e=>e.preventDefault());
  c.addEventListener('mousedown', e=>{
    if(e.button===1) return;                 // 忽略中键
    _drag={ sx:e.clientX, sy:e.clientY, ox:_view.ox, oy:_view.oy, moved:false };
  });
  window.addEventListener('mousemove', e=>{
    if(!_drag) return;
    const dx=e.clientX-_drag.sx, dy=e.clientY-_drag.sy;
    if(!_drag.moved && Math.hypot(dx,dy)>4) _drag.moved=true;
    if(_drag.moved){ _view.ox=_drag.ox+dx; _view.oy=_drag.oy+dy; }
  });
  window.addEventListener('mouseup', e=>{
    if(!_drag) return;
    const d=_drag; _drag=null;
    if(d.moved){ _view.ox=d.ox+(e.clientX-d.sx); _view.oy=d.oy+(e.clientY-d.sy); return; }
    // 未拖动 = 点击：按行星屏幕位置命中
    const rect=c.getBoundingClientRect();
    const px=e.clientX-rect.left, py=e.clientY-rect.top;
    for(let i=0;i<Core.planets.length;i++){ const q=_pScreen(i); if(Math.hypot(px-q.x,py-q.y)<44){ selPi=i; return; } }
  });
}

function renderMap(){
  const ctx=mapCtx; ctx.clearRect(0,0,mapW,mapH);
  const cx=mapW/2, cy=mapH/2, R=Math.min(mapW,mapH)/2.6;
  // 视图变换后的恒星中心（平移 apply）
  const vcx=cx+_view.ox, vcy=cy+_view.oy, S=_view.scale;
  // 背景星空（随机像素星，随视图缩放/平移）
  if(_bgStars){
    for(const st of _bgStars){
      const x=(st.sx*mapW-cx)*S+vcx, y=(st.sy*mapH-cy)*S+vcy;
      if(x<-8||x>mapW+8||y<-8||y>mapH+8) continue;
      ctx.globalAlpha=st.a; ctx.fillStyle='#fff';
      ctx.beginPath(); ctx.arc(x,y,st.r,0,7); ctx.fill();
    }
    ctx.globalAlpha=1;
  }
  // M2-4 中心恒星
  if(Core.star){
    ctx.beginPath(); ctx.arc(vcx,vcy,16,0,7);
    ctx.fillStyle='rgba(255,210,80,0.3)'; ctx.fill();
    ctx.beginPath(); ctx.arc(vcx,vcy,9,0,7);
    ctx.fillStyle='rgba(255,230,120,0.9)'; ctx.fill();
    ctx.fillStyle='rgba(255,220,100,0.6)'; ctx.font='10px sans-serif'; ctx.textAlign='center';
    ctx.fillText(Core.star.emoji+' '+Core.star.name, vcx, vcy-22);
  }
  // 轨道环（每颗行星一条轨道，随缩放）
  const N=Core.planets.length;
  const o=orbitFor(N);
  ctx.strokeStyle='rgba(88,196,255,0.18)'; ctx.lineWidth=1;
  for(let i=0;i<N;i++){ ctx.beginPath(); ctx.arc(vcx,vcy,o.r[i]*S,0,7); ctx.stroke(); }
  // 星球坐标（按公转动态位置，不同半径/角速度，随缩放）
  const pts=Core.planets.map((p,i)=>{ const q=_pScreen(i); return { x:q.x, y:q.y }; });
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
    // 星体（64×64 像素贴图）
    if(_ptex && _ptex[i]){
      ctx.globalAlpha = !unlocked ? 0.45 : 1;
      ctx.drawImage(_ptex[i], p.x-rad, p.y-rad, rad*2, rad*2);
      ctx.globalAlpha = 1;
    } else {
      ctx.beginPath(); ctx.arc(p.x,p.y,rad,0,7); ctx.fillStyle=CSScolor(pl.color); ctx.fill();
    }
    // 选中描边
    if(isCur || selPi===i){
      ctx.lineWidth=isCur?2:1; ctx.strokeStyle= isCur?'#fff':'rgba(255,255,255,0.35)';
      ctx.beginPath(); ctx.arc(p.x,p.y,rad+2,0,7); ctx.stroke();
    }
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
  // M5-7 当前星球探索度：慢探索完成后飞船方可跃迁离开
  if(p.name===Core.planet.name){
    const ex=clamp((p.explored||0)/DRONE_STATION.takeoffReq,0,1);
    ctx.fillStyle='rgba(255,255,255,0.14)'; ctx.fillRect(x+52, y+34, w-66, 6);
    ctx.fillStyle='#6fe0a8'; ctx.fillRect(x+52, y+34, (w-66)*ex, 6);
    ctx.fillStyle='#a9e6c9'; ctx.textAlign='right'; ctx.font='10px sans-serif';
    ctx.fillText(`探索度 ${(p.explored||0).toFixed(1)}/${DRONE_STATION.takeoffReq}%`, x+w-12, y+46);
    ctx.textAlign='left';
  }
  const rows=[['光照',p.solar],['重力',p.gravity/2],['富饶',p.richness],['大气',p.atmosphere]];
  const colr=['#58c4ff','#9b8cff','#6fe0a8','#ffce6b'];
  const bw=Math.max(56, w-112);                // M5-15 缩短数据条，避免遮住右侧数值
  rows.forEach((r,i)=>{
    const yy=y+58+i*20;
    ctx.fillStyle='#a9b6e6'; ctx.font='11px sans-serif';
    ctx.fillText(r[0], x+12, yy);
    ctx.fillStyle='rgba(255,255,255,0.14)'; ctx.fillRect(x+52, yy-5, bw, 6);
    ctx.fillStyle=colr[i]; ctx.fillRect(x+52, yy-5, bw*clamp(r[1],0,1), 6);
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
// M5-17 燃料合成面板
function enterSynth(){ hudHide(); $('synthScreen').classList.remove('hidden'); renderSynth(); }
function exitSynth(){ $('synthScreen').classList.add('hidden'); hudShow(); }
// 硅岩合成器开关（可手动开/关）
function toggleSiliconSynth(){
  Core.siliconSynthOn = !Core.siliconSynthOn;
  toast(Core.siliconSynthOn ? '⚗️ 硅岩合成器已开启' : '⚗️ 硅岩合成器已关闭');
  renderSynth();
}
// 普通燃料合成：10kWh 电 + 10kg 有机物 + 10000ml 氧 → 10L 燃料
// M6-5 合成需现实读条 10s，读条结束后才扣除资源并结算产出
function synthFuelNormal(){
  const scene=game && game.scene.getScene('Play');
  if(scene && (scene._interact || scene._sleeping)){ toast('⚠ 正在处理其他操作，请稍候'); return; }
  if((Core.resources.energy||0)   < 10){ toast('⚠ 电量不足 10 kWh'); return; }
  if((Core.resources.organics||0) < 10){ toast('⚠ 有机物不足 10 kg'); return; }
  if((Core.resources.oxygen||0)   < 10000){ toast('⚠ 氧气不足 10000 ml'); return; }
  const commit=()=>{
    Core.resources.energy-=10; Core.resources.organics-=10; Core.resources.oxygen-=10000;
    storeAdd('fuel', 10);
    toast('⛽ 普通燃料 +10 L');
    logEvent('⛽','燃料合成',`耗 10kWh电+10kg有机+10000ml 氧`, '产出 10L 燃料');
    renderSynth();
  };
  if(scene){
    scene._interact={ remain:10, totalSec:10, label:'⛽ 普通燃料合成中…', done:commit };
    showProgress(scene._interact.remain, scene._interact.totalSec, scene._interact.label);
  } else commit();
}
// 硅岩燃料合成：需先建造【硅岩精炼机】；100kWh 电 + 100kg 有机 + 10kg 金属 + 10kg 硅岩 → 1 单元
// M6-5 硅岩燃料合成需现实读条 30s
function synthFuelSilicon(){
  if(!Core.lvl('silicon')){ toast('⚠ 需先建造【硅岩精炼机】'); renderSynth(); return; }
  const scene=game && game.scene.getScene('Play');
  if(scene && (scene._interact || scene._sleeping)){ toast('⚠ 正在处理其他操作，请稍候'); return; }
  const need={ energy:100, organics:100, metal:10, silicon:10 };
  for(const k in need){ if((Core.resources[k]||0)<need[k]){ toast('⚠ 需 100kWh 电 + 100kg 有机 + 10kg 金属 + 10kg 硅岩'); renderSynth(); return; } }
  const commit=()=>{
    for(const k in need) Core.resources[k]-=need[k];
    storeAdd('siliconFuel', 1);
    toast('🔥 合成硅岩燃料单元 +1');
    logEvent('🔥','硅岩燃料合成',`耗 100kWh+100kg有机+10kg金属+10kg硅岩`, '产出 1 个硅岩燃料单元');
    renderSynth();
  };
  if(scene){
    scene._interact={ remain:30, totalSec:30, label:'🔥 硅岩燃料合成中…（30s）', done:commit };
    showProgress(scene._interact.remain, scene._interact.totalSec, scene._interact.label);
  } else commit();
}
function renderSynth(){
  const r=Core.resources, box=$('synthActions'); if(!box) return;
  const res=$('synthRes'); if(res) res.innerHTML =
    `⚡${fmt(r.energy)} · 🌿${fmt(r.organics,1)} · 🟤${fmt(r.metal)} · 💠${fmt(r.silicon||0,1)} · ⛽${fmt(r.fuel||0)} L 燃料 · 🔥${fmt(r.siliconFuel||0,1)}单元`;
  box.innerHTML='';
  const card=(name,dsc,btns,extraClass)=>{
    const d=document.createElement('div'); d.className='facility-card'+(extraClass?' '+extraClass:'');
    d.innerHTML=`<div class="facility-name">${name}</div><div class="facility-desc">${dsc}</div>
      <div class="facility-actions" style="display:flex;flex-wrap:wrap;gap:8px">${btns}</div>`;
    box.appendChild(d); return d;
  };
  card('⛽ 普通飞船燃料','消耗 10 kWh 电 + 10kg 有机物 + 10000ml 氧气，合成 10 L 燃料。',
    `<button class="panel-btn" id="snNormal">合成 10 L</button>`);
  box.querySelector('#snNormal').addEventListener('click',synthFuelNormal);
  const hasRef = Core.lvl('silicon');
  card('🔥 硅岩燃料单元','需【硅岩精炼机】；消耗 100 kWh 电 + 100kg 有机物 + 10kg 金属 + 10kg 硅岩，合成 1 个硅岩燃料单元（星门点火需 24 个）。',
    `<button class="panel-btn" id="snSil" ${hasRef?'':'disabled'}>${hasRef?'合成 1 单元':'未建造精炼机'}</button>`);
  const sn=box.querySelector('#snSil'); if(sn) sn.addEventListener('click',synthFuelSilicon);
  card('⚗️ 硅岩合成器','每小时耗 1kg 金属 + 10kg 水 + 10kg 有机物 + 100000ml 氧气，产出 1kg 硅岩。',
    `<button class="panel-btn" id="snTog">${Core.siliconSynthOn!==false?'关闭合成器':'开启合成器'}</button>`);
  box.querySelector('#snTog').addEventListener('click',toggleSiliconSynth);
}
// 硅岩燃料合成（星门面板旧入口沿用同一配方）
function starmapSynthFuel(){ synthFuelSilicon(); }
// 推进星门阶段：index = 当前待建设的阶段下标（0/1/2）
function starmapAdvance(idx){
  const sg=STARMAP_STAGES[idx]; if(!sg) return;
  if(!canPay(sg.cost)) { toast('⚠ 资源不足，无法推进该阶段'); renderStarmap(); return; }
  // M5-17 点火需消耗 24 个硅岩燃料单元
  if(sg.reward && sg.reward.win){
    if((Core.resources.siliconFuel||0) < 24){ toast('⚠ 点火需 24 个硅岩燃料单元（当前 '+Math.floor(Core.resources.siliconFuel||0)+'）'); renderStarmap(); return; }
    Core.resources.siliconFuel -= 24;
  }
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
  // 硅岩燃料合成移至独立面板（见 #synthScreen）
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
    <div>已造设施<b>${sumInstances()} 座</b></div>
    <div>抵达星球<b>${Core.visitedPlanets.size}/${Core.planets.length}</b></div>
    <div>溢满能量<b>${fmt(r.energy)} kWh</b></div>`;
}
function restartGame(){
  $('endScreen').classList.remove('show');
  // 重置状态
  Core.running=false; Core.died=false; Core.won=false;
  Core.time=0; Core.day=1; Core._picked=null;
  // M3-4：按选中的难度预设重建四维（重建后 Core.planets[0] 为可扩展的起始星副本）
  rebuildGalaxyFromDiff();
  Core.planet = (Core.planets&&Core.planets[0]) || START_PLANET;
  Core.resources={ metal:600, organics:100, energy:20, fuel:120, water:20, oxygen:OXYGEN.initialML, silicon:0, siliconFuel:0 };
  Core.vitals=Object.assign({}, START_LIFE);   // M4-1 起始生命缓冲来自数据层
  Core.hpDmgAcc=0; Core.hpRepAcc=0;                // M5-10 HP 累积复位
  initResMonitor();                                 // M5-10 资源变化监测复位
  Core.wind=2.0; Core.windT=WIND_CFG.changeSec;      // M5-5 风速(m/s)复位
  Core.robotCtrlT=0;                                  // M5-5 无人采集机远程操控增益复位
  Core.buildings={}; Core.robots=0; Core.stations={}; Core.visitedPlanets.clear();
  Core.planetStash={}; Core.cargoManifest=null;  // M2-3 分片/装载复位
  Core.starmap={ stage:-1, finished:false };      // M4-2 星门状态机：-1 未启动，0/1/2 阶段，finish=已点火
  Core.collectNodes=null;                          // M6-5 重开时重新生成采集点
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
  if(Core.planet){ Core.planet.explored = 0; }  // M5-7 探索度复位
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
    stations: Core.stations || {},
    planetStash: Core.planetStash || {},
    starmap: Core.starmap || { stage:-1, finished:false },
    visited: Core.visitedPlanets ? [...Core.visitedPlanets] : [],
    drone: Object.assign({}, Core.drone, { enriched:[...(Core.drone&&Core.drone.enriched?Core.drone.enriched:[])] }),
    weather: Core.weather || { key:'clear', remain:0 },
    collectNodes: Core.collectNodes || null,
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
    eventLog: Core.eventLog || [],
    wind: Core.wind!=null?Core.wind:2.0, windT: Core.windT!=null?Core.windT:WIND_CFG.changeSec,
    robotCtrlT: Core.robotCtrlT||0,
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
    for(const b of buildsOf(k)){
      if(!b || b.gx==null) continue;
      const f=FACILITIES[k];
      if(!f) continue;
      const w=b.w||(f&&f.grid?f.grid.w:1), h=b.h||(f&&f.grid?f.grid.h:1);
      // 用实例 id 占格（含未建成的施工位）
      SimGrid.place((b.built? k : b.id), b.gx, b.gy, w, h);
    }
  }
}
// M5-4 重建"待施工"表：把所有未建成的实例重新登记（读档/跃迁）
function repopulatePending(){
  const scene=game && game.scene.getScene('Play');
  if(!scene) return;
  scene._pendingBuilds = scene._pendingBuilds||{};
  for(const k in Core.buildings){
    for(const b of buildsOf(k)){
      if(b && !b.built && b.gx!=null && b.id) scene._pendingBuilds[b.id]=b;
    }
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
  Core.collectNodes = d.collectNodes || null;   // M6-5 采集点状态：读档保留，缺失则进场景时重新生成
  const f=d.flag||{};
  Core.everGathered=f.everGathered||false; Core.everDrone=f.everDrone||false; Core.everComfort=f.everComfort||false;
  Core.solarDebuff=(f.solarDebuff!=null)?f.solarDebuff:1; Core.solarDebuffHours=f.solarDebuffHours||0;
  Core.gridHalfHours=f.gridHalfHours||0;
  Core.richnessBuffMult=(f.richnessBuffMult!=null)?f.richnessBuffMult:1; Core.richnessBuffTimer=f.richnessBuffTimer||0;
  Core.robotBuffMult=(f.robotBuffMult!=null)?f.robotBuffMult:1; Core.robotBuffTimer=f.robotBuffTimer||0;
  Core.robotDowntimeUnits=f.robotDowntimeUnits||0; Core.robotDowntime=f.robotDowntime||0;
  Core.robotGlobalDebuff=(f.robotGlobalDebuff!=null)?f.robotGlobalDebuff:1; Core.cropBuff=(f.cropBuff!=null)?f.cropBuff:1;
  Core.signalTower=f.signalTower||0;
  Core.eventLog = Array.isArray(d.eventLog)? d.eventLog : [];
  Core.wind = (d.wind!=null)? d.wind : 2.0;
  Core.windT = (d.windT!=null)? d.windT : WIND_CFG.changeSec;
  Core.robotCtrlT = d.robotCtrlT||0;
  Core.stations = d.stations || {};   // M5-7 无人机站状态（电量/任务），syncStations 会补齐与建筑对应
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

// M6-3 导入存档文件：解析校验后写入自动存档位并直接进入游戏（需用户选择 .json 存档）
function importSaveGame(text){
  let d=null;
  try{ d=JSON.parse(text); }catch(e){ toast('⚠ 存档文件解析失败（非有效 JSON）'); return; }
  if(!d || d.v!==1){ toast('⚠ 存档格式不受支持（缺少 v=1 版本标记）'); return; }
  if(!d.resources || !d.buildings || !d.planets){ toast('⚠ 存档结构不完整，无法导入'); return; }
  try{ localStorage.setItem(SAVE_KEY, JSON.stringify(d)); }
  catch(e){ toast('⚠ 写入本地存档失败，请检查存储空间'); return; }
  $('btnContinue').style.display = '';
  toast('📂 存档导入成功，正在进入游戏…');
  continueGame();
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
  // 起始星：复制一份使其可扩展（SimData 数据层已 deepFreeze，不能直接加 explored 等运行态字段）
  const planets = [Object.assign({}, START_PLANET)].concat(pool.slice(0, N-1 < 0 ? 0 : N-1));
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

  // ===== M6-2 音频初始化：需在用户手势内 unlock（自动播放策略），进入游戏后默认开 BGM-0 =====
  const initAudio = function(){
    if(!window.Sfx || window._audioInit) return;
    window._audioInit = true;
    try{ Sfx.unlock(); Sfx.setBgm(0); }catch(e){}
  };
  // 点击开始/继续时初始化音频（此刻正处于用户手势中）
  $('btnStart').addEventListener('click', initAudio, { once:true });
  $('btnContinue').addEventListener('click', initAudio, { once:true });
  // 兜底：任意首次鼠标/触摸手势也能解锁（防止个别进入路径漏了 unlock）
  document.addEventListener('pointerdown', initAudio, { once:true });
  // 全局 UI 按钮点击音效：委托捕获 .panel-btn/.fab/.menu-btn 的点击
  document.addEventListener('click', (e)=>{
    if(window.Sfx && window._audioInit){
      const t = e.target && e.target.closest && e.target.closest('.panel-btn,.fab,.menu-btn');
      if(t){ Sfx.play('click', { vol:0.7 }); }
    }
  });
  // BGM 切换：背景0 → 背景1 → 关闭 → 背景0 …
  let bgmIdx = 0;
  $('btnBgm').addEventListener('click', ()=>{
    if(!window.Sfx){ return; }
    if(!window._audioInit){ initAudio(); }
    bgmIdx = (bgmIdx+1) % 3;              // 0/1/off
    const idx = bgmIdx; const next = idx===0 ? 0 : (idx===1 ? 1 : -1);
    Sfx.setBgm(next);
    Sfx.play('click', { vol:0.7 });
    $('btnBgm').textContent = next<0 ? '🎵✕' : (next===0 ? '🎵1' : '🎵2');
    $('btnBgm').title = next<0 ? '背景音乐：关（点击恢复）' : `背景音乐：曲目 ${next+1}`;
    // 同步"更多"弹层里的音乐副本文案（折叠态入口也能看到当前曲目）
    const ov=$('hudOverflowPanel');
    if(ov){ ov.querySelectorAll('button').forEach(c=>{
      if(c.textContent && c.textContent.startsWith('🎵')){ c.textContent=$('btnBgm').textContent; c.title=$('btnBgm').title; }
    }); }
  });

  // 星空背景（菜单）
  spawnStars($('menuStars'), 90);

  // 事件
  // M5-1 续玩：有存档时显示"继续上次"
  $('btnContinue').style.display = hasSave() ? '' : 'none';
  $('btnContinue').addEventListener('click',()=>continueGame());
  $('btnStart').addEventListener('click',()=>{
    // M5-15：存在存档时二次确认，防误触覆盖
    if(hasSave()){
      const ok=confirm('检测到上次游戏存档。\n\n开始新游戏将覆盖该存档，确定要继续吗？');
      if(!ok) return;
    }
    clearSave();                                          // M5-1：新开局清掉旧档，腾出续玩位
    $('menuScreen').classList.add('hidden');
    $('loadScreen').classList.add('hidden');
    if(!game){ game=new Phaser.Game(config); }           // 首次：Boot→Play 自动进入
    else{ restartGame(); }                                // 重开：安全重启
  });
  $('btnSettings').addEventListener('click',()=>{ $('helpScreen').classList.remove('hidden'); });

  // ===== M6-3 导入存档文件：弹出文件选择，解析校验后读档进游戏 =====
  const _importFile = $('importFile'), _btnImport = $('btnImport');
  if(_btnImport) _btnImport.addEventListener('click', ()=>{
    initAudio();                        // 用户手势内解锁音频
    if(_importFile) _importFile.click();
  });
  if(_importFile) _importFile.addEventListener('change', ()=>{
    const f = _importFile.files && _importFile.files[0];
    if(!f) return;
    const rd = new FileReader();
    rd.onload = ()=>{ importSaveGame(rd.result); _importFile.value=''; };
    rd.readAsText(f);
  });
  $('btnHelpBack').addEventListener('click',()=>{ $('helpScreen').classList.add('hidden'); });

  // ===== M6-4 菜单/面板按钮（.panel-btn）统一播放 menuClick；常规点击仍走 Sfx.play('click') =====
  document.addEventListener('click', (e)=>{
    if(!window.Sfx || !window._audioInit) return;
    const _el = e.target && e.target.closest ? e.target.closest('.panel-btn') : null;
    if(_el) Sfx.play('menuClick', { vol:0.7 });
  });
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
  $('btnStorage').addEventListener('click',enterStorage);
  $('btnLog').addEventListener('click',openEventLog);
  $('btnLogBack').addEventListener('click',()=>$('logOverlay').classList.add('hidden'));
  // M5-7 无人机管理界面：返回按钮（进入由舱内"无人机操控屏"触发）
  $('btnDroneBack').addEventListener('click',exitDrone);
  // M5-8 电网网络面板 + 电力范围显示切换按钮
  $('btnPower').addEventListener('click',enterPower);
  $('btnPowerBack').addEventListener('click',exitPower);
  $('btnRange').addEventListener('click',togglePowerRange);
  // M5-17 燃料合成面板
  $('btnSynth').addEventListener('click',enterSynth);
  $('btnSynthBack').addEventListener('click',exitSynth);
  // M5-10 资源变化监测面板（底部按钮开启）
  $('btnStats').addEventListener('click',enterResMonitor);
  $('btnResMonBack').addEventListener('click',exitResMonitor);
  // M3-5：引导目标面板
  $('btnGoalAll').addEventListener('click',enterGoal);
  $('btnGoalBack').addEventListener('click',exitGoal);
  // M5-5 左上信息面板折叠：‹ 收起(向左)，› 展开
  $('btnPanelFold').addEventListener('click',()=>{
    const c=$('hudLeft'); c.classList.toggle('collapsed');
    $('btnPanelFold').textContent = c.classList.contains('collapsed') ? '›' : '‹';
    $('btnPanelFold').title = c.classList.contains('collapsed') ? '展开信息面板' : '折叠收起信息面板';
  });
  // M4-2：星门终局
  $('btnStarmap').addEventListener('click',enterStarmap);
  $('btnStarmapBack').addEventListener('click',exitStarmap);
  $('btnBuildBack').addEventListener('click',exitBuild);
  $('btnStorageBack').addEventListener('click',exitStorage);
  $('btnMapBack').addEventListener('click',exitMap);
  $('btnTravel').addEventListener('click',()=>doTravel());
  $('btnRestart').addEventListener('click',restartGame);
  // M5-3 底部操作栏自适应折叠：超出宽度时最右侧按钮收进"更多"弹层
  initHudAdaptive();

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

/* M5-3 底部操作栏自适应折叠：
 * 当底栏按钮总宽超出屏幕时，把最右侧按钮收进"更多"弹层（保底保留 建造/星系 核心项）。
 * 面板按钮为轻量副本，点击转发给原始按钮触发同一逻辑。 */
function initHudAdaptive(){
  const bar=document.querySelector('.hud-bottom'); if(!bar) return;
  const panel=$('hudOverflowPanel'), more=$('btnMore');
  const handers={
    btnBuild:()=>enterBuild(), btnMap:()=>enterMap(),
    btnStorage:()=>enterStorage(), btnLog:()=>openEventLog(), btnStarmap:()=>enterStarmap(),
    btnSave:()=>exportSaveFile(), btnExit:()=>exitGame(),
    btnStats:()=>enterResMonitor(),
    btnSynth:()=>enterSynth(), btnBgm:()=>{$('btnBgm').click();},   // M6-2 折叠态转发需含合成面板/音乐钮
  };
  const btns=Array.from(bar.querySelectorAll('button.fab')).filter(b=>b.id!=='btnMore');
  const coreIds=['btnBuild','btnMap'];                        // 核心项永远留在底栏

  function layout(){
    panel.innerHTML='';
    btns.forEach(b=>b.style.display='');                      // 复位全部回底栏
    more.style.display='none';
    const avail=bar.clientWidth;
    let used=8, overflow=[];
    for(const b of btns){
      used += b.offsetWidth + 8;
      if(used>avail && !coreIds.includes(b.id)) overflow.push(b);
    }
    if(overflow.length){
      // 收进"更多"弹层：隐藏原件，面板建同文案副本点击转发
      more.style.display='inline-flex';
      for(const b of overflow) b.style.display='none';
      for(const b of overflow){
        const c=document.createElement('button');
        c.className='fab soft'; c.title=b.title; c.textContent=b.textContent;
        c.addEventListener('click',ev=>{ ev.stopPropagation(); const h=handers[b.id]; if(h) h(); });
        panel.appendChild(c);
      }
    }
  }
  more.addEventListener('pointerdown',e=>e.stopPropagation());
  panel.addEventListener('pointerdown',e=>e.stopPropagation());
  document.addEventListener('pointerdown',()=>{ if(panel.style.display!=='none') panel.style.display='none'; });
  // "更多"钮 → 展开/收起面板
  more.addEventListener('click',ev=>{ ev.stopPropagation(); panel.style.display = panel.style.display==='flex'?'none':'flex'; });
  layout();
  window.addEventListener('resize',layout);
}
// M5-7 旧"派出环绕探索无人机"已移除：无人机仅存在于各无人机站内（见 _buildStationDrones / tickStations）

function doTravel(){
  const p=Core.planets[selPi]; if(!p) return;
  if(p.name===Core.planet.name){ toast('你已在该星球'); return; }
  // M5-3 气态巨行星：无法登录，只能环绕采集氢气燃料
  if(!planetLandable(p)){ cycleGas(p); return; }
  // M5-7 探索度起飞条件：离开当前星球前，探索无人机须把该星球探索度推到要求值
  if((Core.planet&&Core.planet.explored||0) < DRONE_STATION.takeoffReq){
    toast(`🗺 探索度不足（${(Core.planet&&Core.planet.explored||0).toFixed(1)}%/${DRONE_STATION.takeoffReq}%），探索无人机慢速探索完成后才可跃迁离开`);
    return;
  }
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
    Core.resources = { metal:0, organics:0, energy:0, fuel:0, water:0, oxygen:0, silicon:0, siliconFuel:0 };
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
// habitable 门槛（宜居）：生存天数 ≥ 要求 × 2，且当前 4 项生命体征 >= 30% 且疲劳 <= 70%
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
    // 4 项体征健康：氧/水/食 >= 30%上限，疲劳 <= 70%（M5-7 已去除精神）
    const vitOK = V.oxygen>=VITALS_DEF.oxygen.max*0.30
              && V.water >=VITALS_DEF.water.max *0.30
              && V.food  >=VITALS_DEF.food.max  *0.30
              && V.fatigue<=VITALS_DEF.fatigue.max*0.70;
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
      // 事件影响一律落到生效的 Core.vitals（M5-10 HP/fatigue/oxygen/temperature）；移除已废弃的 Core.life 路径
      if(k==='hp'){ if(Core.vitals.hp==null) Core.vitals.hp=100; Core.vitals.hp = clamp((Core.vitals.hp||100)+v,0,100); lines.push(`生命${v>0?'+':''}${v}`); }
      else if(k==='fatigue'){ Core.vitals.fatigue = clamp((Core.vitals.fatigue||0)+v,0,100); lines.push(v>=0?`疲劳+${v}`:`精力恢复${-v}`); }
      else if(k==='oxygen'){ Core.vitals.oxygen = clamp((Core.vitals.oxygen||0)+v,0,100); lines.push(`氧气${v>0?'+':''}${v}`); }
      else if(k==='temperature'){ Core.vitals.temperature = clamp((Core.vitals.temperature||0)+v,0,100); lines.push(`温度${v>0?'+':''}${v}`); }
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
      const built = [];
      for(const k in Core.buildings){ for(const b of buildsOf(k)) if(b && b.built) built.push({k,id:b}); }
      if(built.length){
        const pick = built[Math.floor(Math.random()*built.length)];
        pick.id.level = Math.max(1, (pick.id.level||1)-1);   // 至少 1 级，避免归零失能
        lines.push(`设施 ${FACILITIES[pick.k]?FACILITIES[pick.k].name:pick.k} -1 级`);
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
      // 采集机损坏：降级一台（若有）
      const rb=buildsOf('robot').find(x=>x&&x.built);
      if(rb && Core.robots<=0 && (rb.level||1)>=1) rb.level=Math.max(1, (rb.level||1)-1);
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
  // M5-13 忽略按钮：防止个别事件选项不可操作导致卡片卡死
  const igSlot=$('evIgnore'); if(igSlot){
    igSlot.innerHTML='';
    const ig=document.createElement('button');
    ig.className='panel-btn soft';
    ig.style.cssText='width:100%;text-align:center;padding:11px 16px;font-size:13px;color:#ffb4c4;border:1px dashed rgba(255,122,156,.45)';
    ig.textContent='✋ 忽略本次事件（不执行选择）';
    ig.onclick=resolveEventIgnore;
    igSlot.appendChild(ig);
  }
  ov.classList.remove('hidden');
}

// M5-13 忽略事件：不选任何选项直接退出。
// 强制(不可避)效果仍照常生效，但不会因某选项不可点/异常而卡死界面。
function resolveEventIgnore(){
  const ev=Core._pendingEvent;
  if(!ev){ _eventLock=false; $('eventOverlay').classList.add('hidden'); return; }
  const ctx={}; const parts=[];
  // 强制效果：生命/设施/库存等不可避免的负面影响仍会被应用
  if(ev.mandatory){ const s=applyEffect(ev.mandatory, ctx); if(s) parts.push(s); }
  logEvent(ev.emoji, ev.title, ev.desc, parts.join('；')||'选择忽略事件', '忽略');
  if(ev.id) EVENT_CD[ev.id] = (ev.cooldown!=null)? ev.cooldown : 2;
  toast(`忽略事件：${parts.join('；')||'无变化'}`.slice(0,80));
  $('eventOverlay').classList.add('hidden');
  Core._pendingEvent=null;
  _eventLock=false;
  if(game) game.events.emit('hudRefresh');
}

// M5-6 统一事件日志：记录事件与对应时间(第X天 HH:MM)，环形容量由 EVENT_RULE.logCap 控制
function logEvent(emoji, title, desc, result, picked){
  Core.eventLog = Core.eventLog || [];
  const hours = ((Core.time % DAY_SEC) / DAY_SEC) * 24;
  const pad=n=>String(n).padStart(2,'0');
  Core.eventLog.unshift({
    day: Core.day,
    time: `${pad(Math.floor(hours))}:${pad(Math.floor((hours%1)*60))}`,
    planet: Core.planet ? Core.planet.name : '—',
    emoji: emoji||'📜', title: title||'记录',
    desc: desc||'', result: result||'', picked: picked||'',
  });
  if(Core.eventLog.length > EVENT_RULE.logCap) Core.eventLog.pop();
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
  // 写入日志（M5-6：含时间戳与所选选项）
  logEvent(ev.emoji, ev.title, ev.desc, parts.join('；')||'无变化',
    ch ? `${String.fromCharCode(65+idx)}. ${ch.label}` : '—');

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
          <div style="font-weight:bold;font-size:14px">${log.title}
            <span style="color:var(--ink-dim);font-weight:400;font-size:12px;margin-left:6px">第 ${log.day} 天 ${log.time||''} · ${log.planet}</span></div>
          ${log.picked?`<div style="font-size:12px;color:var(--accent);margin-top:2px">选择：${log.picked}</div>`:''}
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