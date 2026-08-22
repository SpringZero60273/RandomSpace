/* ============================================================
 * 《随机空间》game — textures.js（程序化像素贴图）
 * ------------------------------------------------------------
 * 从 game.js 抽取的贴图生成层：用字符画 + 调色板逐像素绘制，
 * 由 BootScene.create() 一次性调用 makeTextures(scene, palette)。
 * 依赖：util.js（parseC / rand）。加载顺序需在 game.js 之前。
 * ============================================================ */
"use strict";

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

  // M5-4 天气粒子贴图：a) 小雨滴 b) 雪花 c) 沙尘
  {
    const c=scene.textures.createCanvas('rainTex',5,12);
    if(c){ const x=c.getContext(); x.fillStyle='rgba(180,210,255,.9)'; x.fillRect(2,0,1,10); c.refresh(); }
  }
  {
    const c=scene.textures.createCanvas('snowTex',8,8);
    if(c){ const x=c.getContext(); x.fillStyle='#ffffff'; x.fillRect(3,3,2,2); c.refresh(); }
  }
  {
    const c=scene.textures.createCanvas('sandTex',4,4);
    if(c){ const x=c.getContext(); x.fillStyle='rgba(230,190,110,.85)'; x.fillRect(0,0,4,4); c.refresh(); }
  }
  // M5-4 云朵（软边缘，作地面影子 + 天空云层）
  {
    const c=scene.textures.createCanvas('cloudTex',128,64);
    if(c){
      const x=c.getContext();
      x.globalCompositeOperation='source-over';
      // 一团团椭圆叠成蓬松云
      const g=()=>`rgba(30,40,60,${(Math.random()*0.5+0.5).toFixed(3)})`;
      for(let i=0;i<8;i++){ x.fillStyle=g(); x.beginPath(); x.ellipse(20+Math.random()*90,20+Math.random()*26,16+Math.random()*22,9+Math.random()*10,0,0,Math.PI*2); x.fill(); }
      c.refresh();
    }
  }

  // —— 宇航员（待机正面：头盔+护目镜+太空服+双腿）—— 16 行 → ×3（M5-8 加双腿与靴子）
  const astro=[
    '....AAAA....',
    '...AAAAAA...',
    '...AVVVVVA..',
    '...AVVVVVA..',
    '....AVVVVA..',
    '....AAAA....',
    '.AA..AAAA..AA',
    'AAAAAAAAAAAA',
    'AABBBBBBBBAA',
    'AABBBBBBBBAA',
    '.ABBBBBBBBA.',
    '.ABBBBBBBBA.',
    '..BBBBBBBB..',
    '..BB....BB..',
    '..BB....BB..',
    '..BB....BB..',
    '..CC....CC..',
    '..CC....CC..',
  ];
  pixelTex(scene,P,astro,pl,'astro',3,3);

  // —— 宇航员·休眠躺姿（侧卧在休眠舱内；M5-14）—— 13 行 × 24 列 → ×3
  const astroSleep=[
    '......AAAA......AAAAA...',
    '......AVVVVA...AAAAAAA..',
    '....AAAAAAAAAAAAAAAAA...',
    '....BBBBBBBBBBBBBBBBBB..',
    '....BBBBBBBBBBBBBBBBBB..',
    '....BBBBBBBBBBBBBBBBBB..',
    '...BBBBBBBBBBBBBBBBBBB..',
    '...BBBB...BBBB..BBBBB...',
    '....BBB....BB....BB.....',
    '....BBB....BB...BB......',
    '....BB.....BB...BB......',
    '....CC.....CC...CC......',
    '....CC.....CC...CC......',
  ];
  pixelTex(scene,P,astroSleep,pl,'astroSleep',3,3);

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
    // M5-17 风力发电机（塔杆 + 四叶）
    wind:[
      '....HHHH....',
      '...HHHHHH...',
      '...HLHHHL...',
      '..HHHHHHHH..',
      '..LHLLLLHL..',
      '..HLHHHHLL..',
      '..HHHHHHHH..',
      '...LHHHHL...',
      '....HHHH....',
      '.....ZZ.....'],
    // M5-17 硅岩合成器
    siliconSynth:[
      '....LLLL....',
      '...LEEEEL...',
      '..LEEEEEEL..',
      '..LEKKEEEL..',
      '...LKKLEL...',
      '....KKKK....',
      '..KKKKKKKK..',
      '.KLLLLLLLLK.',
      '.KLLKKKKLLK.',
      '.KKKKKKKKKK.'],
  };
  for(const k in facilityIcons){
    pixelTex(scene,P,facilityIcons[k],pl,k+'Tex',3,4);
  }
  // M5-17 风叶（旋转动画使用）
  pixelTex(scene,P,[
    '......Z......',
    '......Z......',
    '.H....Z....H.',
    '..H...Z...H..',
    '...H..Z..H...',
    '....Z.Z.Z....',
    '.....ZZZ.....',
    '.....ZOZ.....',
    '.....ZZZ.....',
    '....Z.Z.Z....',
    '...H..Z..H...',
    '..H...Z...H..',
    '.H....Z....H.',
    '......Z......',
    '......Z......',
  ],pl,'windBlade',2,4);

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

  // —— M5-7 采集无人机（四旋翼飞行器，蓝）—— 13×8 → ×3
  const droneFly=[
    '..LL....LL...',
    '..LL....LL...',
    '...LLLLLL....',
    '..LLLKKLLL...',
    '..LLKKKKLLL..',
    '..LLKKKKLLL..',
    '..LLLKKLLL...',
    '...LLLLLL....',
  ];
  pixelTex(scene,P,droneFly,pl,'droneFly',3,3);

  // —— M5-7 探索无人机（履带挖掘车，绿）—— 13×6 → ×3
  const droneTank=[
    '...KKKKKKK...',
    '..KLLLLLLLK..',
    '..KLnKKnKLK..',
    '..KLLLLLLLK..',
    '.KKKKKKKKKKK.',
    '.L.L.L.L.L.L.',
  ];
  pixelTex(scene,P,droneTank,pl,'droneTank',3,3);

  // —— M5-7 无人机操控屏（黑色电视屏 + 电源指示灯）—— 14×10 → ×3
  const droneScreen=[
    '...LLLLLLLL...',
    '..LddddddddL..',
    '..LddddddddL..',
    '..LddddddddL..',
    '..LddddddddL..',
    '..LddddddddL..',
    '..LddddddddL..',
    '..LddddddddWRL..',
    '...LLLLLLLL...',
    '....LL..LL....',
  ];
  pixelTex(scene,P,droneScreen,pl,'droneScreen',3,3);
}