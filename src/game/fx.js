/* ============================================================
 * 《随机空间》game — fx.js（场景特效/可视化）
 * ------------------------------------------------------------
 * 从 game.js 抽取的 Phaser 轻量特效层：
 *   - pixelBurst  ：像素粒子爆发（能量/资源微特效）
 *   - syncPowerFx ：无线供电范围可视化（淡蓝正方形叠加层）
 * 依赖：util.js(rand)、Phaser；syncPowerFx 运行时引用 SimPower/Core。
 * 加载顺序需在 game.js 之前。
 * ============================================================ */
"use strict";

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
// 无线电力覆盖可视化（M4-4 呼吸光晕）—— M5-8 改为可切换淡蓝正方形覆盖层
// 默认不显示(Core.showPowerRange=false)；点击"范围"按钮后叠加边长=半径的正方形线框+淡蓝填充
function syncPowerFx(scene){
  if(!window.SimPower) return;
  if(!scene._pwrGfx){ scene._pwrGfx=scene.add.graphics().setDepth(1); }
  const g=scene._pwrGfx; g.clear();
  if(!Core.showPowerRange){ g.setVisible(false); return; }
  g.setVisible(true);
  const srcs=SimPower.coverage;
  for(const s of srcs){
    const size=s.r*2;
    g.fillStyle(0x58c4ff,0.06).fillRect(s.x-s.r, s.y-s.r, size, size);
    g.lineStyle(2,0x58c4ff,0.65).strokeRect(s.x-s.r, s.y-s.r, size, size);
  }
}