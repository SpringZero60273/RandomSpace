/* ============================================================
 * M5-12 舱内交互逻辑（抽取自 game.js）
 * doPodAction / interactBuild / gatherPoint
 * ============================================================ */

// 执行舱内交互：饮水/进食/无人机操控屏/休眠（M5-7 均带现实读条，M5-8 饮水/进食读条后不跳跃时间）
function doPodAction(key){
  const scene=game && game.scene.getScene('Play');
  if(!scene || !scene.pods || !scene.pods[key]) return;
  const V=VITALS_DEF;
  if(scene._interact || scene._sleeping){ toast('⚠ 当前有交互进行中，稍后再试'); return; }
  if(key==='drink'){
    // M5-10 喝水：按缺量补满，消耗仓库水（克）。缺量 = (100% - 当前水分%) × 1500g，向上取整
    const needGram = Math.ceil((100 - (Core.vitals.water||0))/100 * METAB.water.capGram);
    if(needGram <= 0){ toast('💧 水分已满，无需喝水'); return; }
    const needKg = needGram/1000;
    if((Core.resources.water||0) < needKg){ toast(`⚠ 现有水不足 ${needGram}g，先造【净水器】`); return; }
    // M5-8 读书条 5s，读完直接补水（不跳跃游戏时间）
    // M6-5 drinking 音效在饮水读条期间循环播放，读条结束停止
    if(window.Sfx) Sfx.play('drink', { loop:true });
    scene._interact={ remain:PROGRESS.defaultSec, totalSec:PROGRESS.defaultSec,
      label:`💧 正在饮水…`,
      done:()=>{
        if(window.Sfx) Sfx.stopLoop();                       // 读条结束停止饮水循环音
        Core.resources.water -= needKg;
        Core.vitals.water = VITALS_DEF.water.max;
        pixelBurst(scene, scene.player.x, scene.player.y, { n:8, colors:[0x74c0fc,0xa5d8ff], up:true, spread:60, depth:18 });
        toast(`💧 饮水，水分回满（补水 ${needGram}g · 耗时 5 秒）`);
        logEvent('💧', '饮水', `消耗仓库水 ${needGram}g，水分回满`, `耗时 5 秒`);
      }};
  } else if(key==='eat'){
    // M5-10 进食：食物合成机直接消耗有机物按缺量补满。缺量 = (100% - 当前饱食度%) × 1500g，向上取整
    const needGram = Math.ceil((100 - (Core.vitals.food||0))/100 * METAB.food.capGram);
    if(needGram <= 0){ toast('🍖 饱食已满，无需进食'); return; }
    const needKg = needGram/1000;
    if((Core.resources.organics||0) < needKg){ toast(`⚠ 有机物不足 ${needGram}g，先采集或造【作物舱】`); return; }
    // M5-8 读书条 5s，读完直接补饱食（不跳跃游戏时间）
    scene._interact={ remain:PROGRESS.defaultSec, totalSec:PROGRESS.defaultSec,
      label:`🍖 正在进食…`,
      done:()=>{
        Core.resources.organics -= needKg;
        Core.vitals.food = VITALS_DEF.food.max;
        if(window.Sfx) Sfx.play('eat');     // M6-2 进食音效
        pixelBurst(scene, scene.player.x, scene.player.y, { n:8, colors:[0xffce6b,0xffa94d], up:true, spread:60, depth:18 });
        toast(`🍖 进食，饱食回满（补充 ${needGram}g 有机物）`);
        logEvent('🍖', '进食', `消耗有机物 ${needGram}g，饱食回满`, `耗时 5 秒`);
      }};
  } else if(key==='drone'){
    // M5-7 无人机操控屏：打开无人机管理界面（查看/手动操控各无人机站）
    enterDrone();
  } else if(key==='sleep'){
    // M5-10 休眠：全程时间加速(现实1秒=游戏30分钟)，按固定时长睡够自动醒。
    // 睡眠时长 = 当前疲劳 / ((1 + 舒适/100) * 12.5)，向上取整（游戏小时）。
    // 期间水/饱食半速消耗，任一 <10% 强制醒来（防止"一觉睡死"）。
    const fa = Core.vitals.fatigue||0, cmf = Core.vitals.comfort||0;
    scene._sleepTargetHr = Math.ceil(fa / ((1 + cmf/100) * PROGRESS.sleepFatiguePerHour));
    scene._sleepElapsedHr = 0;
    scene._sleeping = true;
    if(window.Sfx) Sfx.play('sleep');            // M6-2 入睡音效
    // M5-14 睡眠动画：宇航员躺进休眠舱
    if(scene.player){
      if(scene.textures && scene.textures.exists('astroSleep')) scene.player.setTexture('astroSleep');
      const sp=podPos('sleep');
      if(sp) scene.player.setPosition(sp.x, sp.y);
    }
    toast(`🛏 进入休眠（预计 ${scene._sleepTargetHr} 游戏小时），时间快速流逝…`);
    logEvent('🛏', '入睡', `预计睡眠 ${scene._sleepTargetHr} 游戏小时`, '现实1秒=游戏30分钟');
  }
  if(scene._interact) showProgress(scene._interact.remain, scene._interact.totalSec, scene._interact.label);
}

/* M5-4 建造交互：宇航员走近待施工设施，点击一次 = 进度+10%，耗时 1 游戏小时。
 * 若本次交互会让生命体征跌入危险区，则禁止并警告。 */
function interactBuild(id){
  const scene=game && game.scene.getScene('Play');
  if(!scene || !scene._pendingBuilds || !scene._pendingBuilds[id]) return;
  // M5-14 生命值不满禁止建造交互（避免施工跳时导致死亡）
  if((Core.vitals.hp!==null) && (Core.vitals.hp||100)<100){
    toast('⚠ 生命值未满，暂不能施工，先回舱休养'); return;
  }
  const inst=scene._pendingBuilds[id];
  if(inst.built){ delete scene._pendingBuilds[id]; return; }
  // 危险预检：本次交互(1 游戏小时)后体征是否仍安全（氧/水/饱食/疲劳）—— M5-10 用克代谢模型
  const V=VITALS_DEF, hour=BUILD_CFG.interactHour;            // 1 小时
  const dangerTh=BUILD_CFG.dangerMargin;                      // 0.12 → 剩 12% 即危险
  const inCab=isInCabin(scene.player.x, scene.player.y);
  const m = metabMult(false, false, true);                    // 建造=交互倍率
  const o2pct = metabPctPerHour('oxygen', m.o2) * hour;
  const o2ml  = o2pct/100 * OXYGEN.capML;
  // 氧：舱内(库足可回满/库缺则瓶下泻) / 出舱(只耗自带瓶)
  let nO2 = Core.vitals.oxygen;
  if(!inCab) nO2 = Core.vitals.oxygen - o2pct;
  else if((Core.resources.oxygen||0) < o2ml) nO2 = Core.vitals.oxygen - o2pct;
  const nWa = Core.vitals.water - metabPctPerHour('water', m.water) * hour;
  const nFo = Core.vitals.food  - metabPctPerHour('food',  m.food )  * hour;
  const nFa = Core.vitals.fatigue + (INTERACT.fatiguePerHour*hour + V.fatigue.rise*(hour/24));  // M5-6 建造疲劳
  if( nO2 <= 100*dangerTh || nWa <= 100*dangerTh
    || nFo <= 100*dangerTh || nFa >= 100*(1-dangerTh) ){
    toast(`⚠ 本次施工会让生命体征陷入危险，先休息/补水/进食再继续`);
    return;
  }
  if(scene._interact || scene._sleeping){ toast('⚠ 当前有交互进行中，稍后再试'); return; }
  // M5-7 建造也带默认 5s 现实读条，读完后跳跃 1 游戏小时
  scene._interact={ remain:PROGRESS.defaultSec, totalSec:PROGRESS.defaultSec,
    label:`🔨 施工 ${FACILITIES[inst.key].name}…`,
    done:()=>{
      if(window.Sfx) Sfx.play('build');            // M6-2 施工敲击音效（每 +10% 一次）
      // 生效：消耗 1 游戏小时，体征按上述推进（氧气按所在舱内外规则结算）
      Core.time += hour*60;
      Core.day = Math.floor(Core.time/DAY_SEC)+1;
      if(inCab){
        // 舱内建造耗基地氧库：库足则瓶回满，库缺则瓶按预测下泻
        const stp = Core.resources.oxygen||0;
        Core.resources.oxygen = stp >= o2ml ? stp - o2ml : 0;
        Core.vitals.oxygen = stp >= o2ml ? V.oxygen.max : clamp(Core.vitals.oxygen - o2pct, 0, V.oxygen.max);
      } else {
        Core.vitals.oxygen = clamp(Core.vitals.oxygen - o2pct, 0, V.oxygen.max);
      }
      Core.vitals.water  = clamp(nWa,0, V.water.max);
      Core.vitals.food   = clamp(nFo,0, V.food.max);
      Core.vitals.fatigue= clamp(nFa, 0,V.fatigue.max);
      // 进度 +10%
      inst.prog += BUILD_CFG.interactProgress;
      inst.constructTime += hour*60;
      if(inst.prog >= 1){
        inst.built=true; inst.prog=1; inst.level=1;
        delete scene._pendingBuilds[id];
        if(inst.key==='robot'){ Core.robots=Math.min(Core.robots+1, ROBOT_MAX); }
        toast(`✅ ${FACILITIES[inst.key].name} 施工完成！`);
        logEvent('🏗', `设施建成：${FACILITIES[inst.key].name}`,
          `在坐标(${inst.gx},${inst.gy})完成施工`, `已投入使用`);
        try{
          const c=SimGrid.toWorld(inst.gx, inst.gy);
          pixelBurst(scene, c.x+(inst.w-1)*SimGrid.CELL/2, c.y+(inst.h-1)*SimGrid.CELL/2,
            { n:14, colors:[0x6fe0a8,0x9befb6,0xffffff], up:true, spread:90, depth:30 });
        }catch(e){}
      } else {
        toast(`🔨 ${FACILITIES[inst.key].name} 施工 ${(inst.prog*100).toFixed(0)}%（耗时 1 小时）`);
      }
      refreshPlayRender();
    }};
  showProgress(scene._interact.remain, scene._interact.totalSec, scene._interact.label);
}

// 点击资源点采集（M1-2：须走近资源点；采集耗体能=疲劳上升，回基地可恢复）
// M3-3：接入特色资源系数 spec.metal/organics 差异化产出
// M5-7：采集带 10s 现实读条，读完再跳跃 30 分钟交互时间
function gatherPoint(scene, spr){
  // M5-14 生命值不满禁止采集（避免交互时间跳跃导致死亡）
  if((Core.vitals.hp!==null) && (Core.vitals.hp||100)<100){
    toast('⚠ 生命值未满，先回舱休养至满血再采集'); return;
  }
  // 距离校验：只有宇航员靠近到 GATHER.range 内才可采收，体现"前期徒手求生的艰难"
  const px=scene.player.x, py=scene.player.y;
  if(Math.hypot(px-spr.x, py-spr.y) > GATHER.range){
    toast('⚠ 距离太远，走近资源点再采集');
    return;
  }
  if(scene._interact || scene._sleeping){ toast('⚠ 当前有交互进行中，稍后再试'); return; }
  const type=spr.getData('type'), node=spr.getData('node');
  // M3-3：特色系数加成（金属 × spec.metal，有机物 × spec.organics）
  const specK = type==='metal' ? 'metal' : 'organics';
  const specC = planetSpec(specK);
  // M6-5 采集点带库存：单次采集取随机基础量，但每次不超过剩余库存
  const base= rand(GATHER.amountMin,GATHER.amountMax);
  const take = node ? Math.min(base, Math.max(0,node.stock||0)) : base;
  const amt = take * specC;
  scene._interact={ remain:PROGRESS.gatherSec, totalSec:PROGRESS.gatherSec,
    label:`⛏ 正在采集${type==='metal'?'金属':'有机物'}…`,
    done:()=>{
      if(window.Sfx) Sfx.play('gather');           // M6-2 采集音效
      // M5-5 采集交互时长：本次收集推进 gatherMin 分钟(游戏时间)，体征按此演算(出舱耗氧)
      advanceInteractionTime(INTERACT.gatherMin);
      storeAdd(type==='metal'?'metal':'organics', amt);   // M1-6 无限仓库入库
      // 体能消耗（疲劳值上升）
      Core.vitals.fatigue=clamp(Core.vitals.fatigue+GATHER.fatigueCost, 0, VITALS_DEF.fatigue.max);
      // M3-5：引导目标：手动采集标记
      Core.everGathered = true;
      toast(`采集到 ${type==='metal'?'金属':'有机物'} ${amt.toFixed(0)} kg · 耗时 ${INTERACT.gatherMin} 分钟`);
      logEvent(type==='metal'?'🪙':'🌿', `采集${type==='metal'?'金属':'有机物'}`,
        `收获 ${amt.toFixed(0)} kg`, `耗时 ${INTERACT.gatherMin} 分钟`);
      // M5-3：采集后进入"劳作"状态几秒，水分/饱食按×2 消耗
      if(scene && scene.add) scene._gatherWorkT = 6;
      // M4-4：采集瞬间像素粒子升腾（金属银蓝 / 有机物草绿）
      pixelBurst(scene, spr.x, spr.y, {
        n:10,
        colors: type==='metal' ? [0xd8e2ff,0x9bc6ff] : [0x9befb6,0x6fe0a8],
        up:true, spread:82, depth:10 });
      // M6-5 扣减库存，采完消失（采集点数量次日 0:00 由 _refreshCollect 补足）
      if(node){
        node.stock = Math.max(0, node.stock - take);
        if(node.stock <= 0) removeCollect(spr);
      }
    }};
  showProgress(scene._interact.remain, scene._interact.totalSec, scene._interact.label);
}

// M6-5 移除一个已采光的采集点：销毁 sprite/阴影圆/碰撞箱，并从数据表 Core.collectNodes 删除
function removeCollect(spr){
  const scene=game && game.scene.getScene('Play');
  const node=spr.getData('node'), type=spr.getData('type');
  if(scene){
    const i=scene.resPoints.indexOf(spr); if(i>=0) scene.resPoints.splice(i,1);
    if(node){
      if(node._obsCircle) node._obsCircle.destroy();
      node._obsCircle=null; node._spr=null;
    }
    try{ spr.destroy(); }catch(e){}
    if(node){
      const oi=scene._obstacles.findIndex(o=>o&&o._node===node);
      if(oi>=0) scene._obstacles.splice(oi,1);
    }
  }
  if(node && Core.collectNodes && Core.collectNodes[type]){
    const a=Core.collectNodes[type].indexOf(node);
    if(a>=0) Core.collectNodes[type].splice(a,1);
  }
}