/* ============================================================
 * 《随机空间》game — audio.js（Web Audio 程序化音效 + BGM + 环境声）
 * ------------------------------------------------------------
 * 纯 Web Audio API 合成，不依赖外部音频文件（像素风 lo-fi 音效）。
 * 依赖：util.js（$ 等）可无；全局挂 window.Sfx。
 * 加载顺序需在 game.js 之前。
 *
 * 对外 API：
 *   Sfx.unlock()              —— 需在用户手势(点开始/首个按钮)里调用，初始化 AudioContext 并预热全部音色
 *   Sfx.play(name, opt)       —— 播放一次性音效 name 见 SFX 表；opt.scale 变调
 *   Sfx.setBgm(idx)           —— 0/1 切换循环 BGM；-1/off 停止
 *   Sfx.setWeather(key)       —— 切换环境声：clear/rain/storm/sand/blizzard
 *   Sfx.voice(on)             —— 全局静音开关
 *   Sfx.walk(inCabin)         —— 节流脚步音（舱内金属地板/舱外地面）
 *   Sfx.update(dt)            —— 由游戏 update 每帧驱动雷暴定时/步音节流
 * ============================================================ */
"use strict";
(function () {
  let ctx = null;          // 实时 AudioContext
  let master = null;       // 主输出 gain
  let sfxGain = null;      // 音效 gain
  let bgmGain = null;      // BGM gain
  let voiceOn = true;      // 静音标记
  let buffers = {};        // 预渲染 buffer 缓存
  let noiseBuf = null;     // 复用的噪声 loop buffer
  let curBgm = -1;         // 当前 BGM 索引
  let bgmSrc = null;       // 当前 BGM source(用于停/换)
  let loopNode = null;     // 交互读条循环音（饮水：读条期间持续播放，结束后停止）
  let envNodes = null;     // 环境声节点组（实时维持的风/雨 loop）
  let envKind = '';        // 当前环境声类型
  let thunderTimer = 0;    // 雷暴：距离下一次雷声的现实秒
  let stepAcc = 0;         // 步音节流累计
  let stepOn = 0;          // 左右脚交替

  const NOISE_SEC = 2.0;   // 噪声环长度
  const BGM_GAIN = 0.5;
  const SFX_GAIN = 0.9;

  /* 生成 AudioContext（仅在用户手势内调用才不进入 suspended） */
  function ensureCtx(){
    if(ctx) return ctx;
    const AC = (window.AudioContext || window.webkitAudioContext);
    if(!AC) return null;
    ctx = new AC();
    master = ctx.createGain(); master.gain.value = voiceOn ? 1 : 0;
    master.connect(ctx.destination);
    // 音效 / BGM 两路，便于分别调音量
    sfxGain = ctx.createGain(); sfxGain.gain.value = SFX_GAIN; sfxGain.connect(master);
    bgmGain = ctx.createGain(); bgmGain.gain.value = BGM_GAIN; bgmGain.connect(master);
    // 复用噪声缓冲（环境风/雨/雷共用）
    noiseBuf = makeNoise(NOISE_SEC);
    return ctx;
  }

  /* M6-4 用户提供的音效文件 → 音效 key 映射（路径相对 index.html/服务器根）。
     优先加载替换 JS 合成；该文件缺失/解码失败时保留 JS 合成回退。 */
  const FILE_SFX = {
    'walkGrass':'src/sounds/walkingGrass.mp3',   // 草地脚步
    'walkSoil' :'src/sounds/walkingSoil.mp3',    // 泥土脚步
    'drink'    :'src/sounds/drinking.mp3',       // 饮水
    'click'    :'src/sounds/click.mp3',          // 常规点击（原 clinking.mp3）
    'menuClick':'src/sounds/menuClick.mp3',      // 菜单/面板按钮点击（原 clinkingMean.mp3）
    'upgrade'  :'src/sounds/machineUpgrade.mp3', // 设施升级
    'thunder'  :'src/sounds/rainAndThunder.mp3', // 雷雨（雷声）
  };
  /* 异步拉取并解码用户音效文件，成功则写入 buffers 同名 key（覆盖 JS 合成），失败静默保留合成 */
  async function loadFiles(){
    const jobs=[];
    for(const name in FILE_SFX){
      const url=FILE_SFX[name];
      jobs.push(
        fetch(url).then(r=>{ if(!r.ok) throw 0; return r.arrayBuffer(); })
          .then(ab=>ctx.decodeAudioData(ab))
          .then(buf=>{ buffers[name]=buf; })
          .catch(()=>{ /* 缺文件/解码失败 → 继续用 JS 合成 */ })
      );
    }
    await Promise.all(jobs);
    // 菜单点击文件缺失/失败时，复用常规点击 buffer 兜底，保证有声
    if(!buffers.menuClick && buffers.click) buffers.menuClick = buffers.click;
  }

  /* 生成 1/f 棕噪声缓冲（底色更"自然"，适合作风/水/气流底噪） */
  function makeNoise(sec){
    const len = Math.floor(ctx.sampleRate * sec);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for(let i=0;i<len;i++){
      const white = Math.random()*2-1;
      last = (last + 0.02*white) / 1.02;       // 一阶低通→棕噪声(近风声)
      d[i] = last * 3.5;
    }
    return buf;
  }

  /* ===================== 离线渲染一次性音效 ===================== */
  /* render(durSec, fn)：离线构建，fn(ctx,out) 用 t 时刻调度，返回渲染好的 AudioBuffer。
     fn 内所有 OscillatorNode/BufferSource 从 0 开始调度即可。 */
  function render(durSec, fn){
    const ac = new OfflineAudioContext(1, Math.max(1, Math.floor(ctx.sampleRate*durSec)), ctx.sampleRate);
    const out = ac.destination;
    fn(ac, out, durSec);
    return ac.startRendering();   // Promise<AudioBuffer>
  }
  /* 便捷：包一层 gain 静音淡入淡出防爆音 */
  function envWrap(ac, out, dur, {peak=0.7, rise=0.01, fall=0.05}={}){
    const g = ac.createGain();
    const t0 = g.gain.setValueAtTime(0, 0);
    g.gain.linearRampToValueAtTime(peak, rise);
    g.gain.setValueAtTime(peak, Math.max(rise, dur-fall));
    g.gain.linearRampToValueAtTime(0, dur);
    g.connect(out);
    return g;
  }
  function osc(ac, out, type, freq, t0, tDur, peak){
    const o = ac.createOscillator(), g = ac.createGain();
    o.type = type || 'triangle';
    o.frequency.value = freq;
    g.gain.value = peak;
    o.connect(g); g.connect(out);
    o.start(t0); o.stop(t0 + tDur);
    return o;
  }

  /* 预渲染所有一次性音效到 buffers */
  async function bakeSfx(){
    const S = {
      /* 点击：清澈清脆短"叮"（triangle 主音 + 2 倍泛音，快速衰减、低音量，避免尖锐刺耳） */
      click: render(0.12, (ac,out)=>{
        const g=envWrap(ac,out,0.12,{peak:0.26,rise:0.002,fall:0.06});
        const o=ac.createOscillator(), og=ac.createGain();
        o.type='triangle'; o.frequency.setValueAtTime(880,0);
        o.frequency.exponentialRampToValueAtTime(1108,0.05);   // 轻微上扬更"清"
        og.gain.value=0.5; o.connect(og); og.connect(g);
        o.start(0); o.stop(0.055);
        const o2=ac.createOscillator(), og2=ac.createGain();
        o2.type='sine'; o2.frequency.value=1760; og2.gain.value=0.10;   // 泛音提"脆"
        o2.connect(og2); og2.connect(g); o2.start(0.003); o2.stop(0.05);
      }),
      /* 饮水：三段向上滑音的咕嘟 */
      drink: render(0.7, (ac,out)=>{
        const g = envWrap(ac,out,0.7,{peak:0.7});
        for(let i=0;i<4;i++){
          const o=ac.createOscillator(), og=ac.createGain();
          o.type='sine'; o.frequency.setValueAtTime(220+i*60, i*0.12);
          o.frequency.exponentialRampToValueAtTime(340+i*70, i*0.12+0.09);
          og.gain.value=0.5;
          o.connect(og); og.connect(g);
          o.start(i*0.12); o.stop(i*0.12+0.11);
        }
      }),
      /* 进食：短促碎裂声（咀嚼） */
      eat: render(0.55, (ac,out)=>{
        for(let i=0;i<5;i++){
          const g = ac.createBufferSource(); g.buffer = makeNoise(0.06);
          const f = ac.createBiquadFilter(); f.type='bandpass'; f.frequency.value=1400+((i%2)*700);
          const gg=ac.createGain(); gg.gain.value=0.3; gg.connect(out);
          g.connect(f); f.connect(gg);
          g.start(i*0.09); g.stop(i*0.09+0.06);
        }
      }),
      /* 睡觉：平缓下行"呼—" */
      sleep: render(1.4, (ac,out)=>{
        const g=envWrap(ac,out,1.4,{peak:0.5,rise:0.25,fall:0.5});
        const o=ac.createOscillator(); o.type='sine';
        o.frequency.setValueAtTime(520,0);
        o.frequency.exponentialRampToValueAtTime(170,1.3);
        o.connect(g); o.start(0); o.stop(1.3);
      }),
      /* 采集：铿锵金属"叮" 2 连 */
      gather: render(0.5, (ac,out)=>{
        const g=envWrap(ac,out,0.5,{peak:0.6});
        for(let i=0;i<2;i++){
          const o=ac.createOscillator(), og=ac.createGain();
          o.type='triangle'; o.frequency.setValueAtTime(660-i*160, i*0.15);
          o.frequency.exponentialRampToValueAtTime(220, i*0.15+0.18);
          og.gain.value=0.6;
          o.connect(og); og.connect(g);
          o.start(i*0.15); o.stop(i*0.15+0.2);
        }
      }),
      /* 建造：钝重敲击 + 金属余响 */
      build: render(0.6, (ac,out)=>{
        const g=envWrap(ac,out,0.6,{peak:0.6});
        const o=ac.createOscillator(), og=ac.createGain();
        o.type='square'; o.frequency.setValueAtTime(180,0);
        o.frequency.exponentialRampToValueAtTime(120,0.05);
        og.gain.value=0.4; o.connect(og); og.connect(g);
        o.start(0); o.stop(0.06);
        const o2=ac.createOscillator(), og2=ac.createGain();
        o2.type='triangle'; o2.frequency.value=520; og2.gain.value=0.18;
        o2.connect(og2); og2.connect(g); o2.start(0.02); o2.stop(0.5);
      }),
      /* 进出舱气闸：气流嘶声（高频噪声，短促放松） */
      airlock: render(0.9, (ac,out)=>{
        const g=envWrap(ac,out,0.9,{peak:0.5,rise:0.12,fall:0.35});
        const s=ac.createBufferSource(); s.buffer=makeNoise(0.9); s.loop=true;
        const f=ac.createBiquadFilter(); f.type='highpass'; f.frequency.value=1500;
        const f2=ac.createBiquadFilter(); f2.type='lowpass';  f2.frequency.value=4500;
        s.connect(f); f.connect(f2); f2.connect(g);
        // 气阀"卟"低频
        const o=ac.createOscillator(), og=ac.createGain();
        o.type='sine'; o.frequency.setValueAtTime(90,0);
        o.frequency.exponentialRampToValueAtTime(40,0.25);
        og.gain.value=0.5; o.connect(og); og.connect(g);
        s.start(0); o.start(0); o.stop(0.3); s.stop(0.9);
      }),
      /* 雷声：低频隆隆（风暴中周期触发） */
      thunder: render(2.4, (ac,out)=>{
        const g=envWrap(ac,out,2.4,{peak:0.8,rise:0.05,fall:2.1});
        const s=ac.createBufferSource(); s.buffer=makeNoise(2.4); s.loop=true;
        const f=ac.createBiquadFilter(); f.type='lowpass'; f.frequency.setValueAtTime(1200,0);
        f.frequency.exponentialRampToValueAtTime(90,2.0);
        s.connect(f); f.connect(g);
        // 雷击初爆：短促打击
        const b=ac.createBufferSource(); b.buffer=makeNoise(0.4);
        const bf=ac.createBiquadFilter(); bf.type='lowpass'; bf.frequency.value=500;
        const bg=ac.createGain(); bg.gain.value=0.9;
        b.connect(bf); bf.connect(bg); bg.connect(g);
        s.start(0); b.start(0); b.stop(0.4); s.stop(2.4);
      }),
    };
    try{
      const keys = Object.keys(S);
      const bufs = await Promise.all(keys.map(k=>S[k]));
      keys.forEach((k,i)=>{ buffers[k]=bufs[i]; });
    }catch(e){ /* BGM/环境先行，音效渲染失败不阻断 */ }
  }

  /* ===================== 环境声（实时维持的风/雨 loop） ===================== */
  function setWeather(key){
    if(!ctx) return;
    const kind = key && key!=='clear' ? key : '';
    // 切掉旧的持续性底噪
    if(envNodes){
      try{ envNodes.fade.gain.linearRampToValueAtTime(0, ctx.currentTime+0.5); }catch(e){}
      const old=envNodes; setTimeout(()=>{ try{ old.src.stop(); }catch(e){} }, 700);
      envNodes=null;
    }
    if(!kind){ envKind=''; return; }
    envKind = kind;
    // 建新的持续噪声底
    const src=ctx.createBufferSource(); src.buffer=noiseBuf; src.loop=true;
    const hp=ctx.createBiquadFilter(), lp=ctx.createBiquadFilter(), bp=ctx.createBiquadFilter();
    const fade=ctx.createGain(); fade.gain.value=0;
    envNodes={ src, fade };
    bp.type='bandpass'; hp.type='highpass'; lp.type='lowpass';
    let peak=0, freq=1200, q=1, hpf=200, lpf=8000;
    if(kind==='rain'){        // 雨：中高频嘶声，柔和
      freq=3000; q=0.6; hpf=1800; lpf=7000; peak=0.32;
    } else if(kind==='storm'){ // 雷暴狂风：低频呼啸
      freq=400; q=0.8; hpf=120; lpf=1200; peak=0.5;
    } else if(kind==='sand'){ // 沙暴：低沉沙沙
      freq=700; q=0.7; hpf=300; lpf=2000; peak=0.42;
    } else if(kind==='blizzard'){ // 暴风雪：尖利呼啸
      freq=1500; q=0.9; hpf=600; lpf=4000; peak=0.45;
    }
    bp.frequency.value=freq; bp.Q.value=q;
    hp.frequency.value=hpf; lp.frequency.value=lpf;
    src.connect(bp); bp.connect(fade); fade.connect(sfxGain);
    // 雨/风等再加一点高频细节
    if(kind==='rain'||kind==='storm'){
      const hp2=ctx.createBiquadFilter(); hp2.type='highpass'; hp2.frequency.value=4000;
      if(kind==='storm') hp2.frequency.value=2500;
      const f2=ctx.createGain(); f2.gain.value=0.4;
      src.connect(hp2); hp2.connect(f2); f2.connect(fade);
    }
    src.start();
    fade.gain.linearRampToValueAtTime(peak, ctx.currentTime+1.2);
    // 雷暴：起启动雷声计时器
    thunderTimer = 1.5;
  }

  /* 播放一次性音效 buffer */
  function play(name, opt){
    if(!ctx || !voiceOn) return;
    opt = opt||{};
    const b = buffers[name];
    if(!b) return;
    // 循环模式（读条音效）：先停掉上一个循环音，再起一个新的直到 stopLoop() 调用
    if(opt.loop){
      if(loopNode){ try{ loopNode.src.stop(); }catch(e){} loopNode=null; }
      const s=ctx.createBufferSource(); s.buffer=b; s.loop=true;
      s.playbackRate.value = opt.scale||1;
      const g=ctx.createGain(); g.gain.value = opt.vol!=null ? opt.vol : 0.5;
      s.connect(g); g.connect(sfxGain);
      s.start();
      loopNode={ src:s };
      return;
    }
    const s=ctx.createBufferSource(); s.buffer=b;
    s.playbackRate.value = opt.scale||1;
    const g=ctx.createGain(); g.gain.value = opt.vol!=null?opt.vol:1;
    s.connect(g); g.connect(sfxGain);
    s.start();
  }

  /* 停止当前循环音（读条音效结束时调用） */
  function stopLoop(){
    if(loopNode){ try{ loopNode.src.stop(); }catch(e){} loopNode=null; }
  }

  /* 步音节流：按脚下地表材质播放脚步声。
   * 草/泥优先用用户音效文件(walkingGrass/walkingSoil)；舱内回退到早期清脆金属合成；
   * 沙/冰/石等无文件材质用 JS 合成兜底。 */
  function step(surf){
    if(!ctx || !voiceOn) return;
    if(stepAcc < 0.28) return;   // 每 0.28s 一步
    stepAcc = 0;
    stepOn ^= 1;
    // —— 用户音效文件优先（草/泥）——
    const fileKey = surf==='grass' ? 'walkGrass'
                  : surf==='dirt'  ? 'walkSoil' : '';
    if(fileKey && buffers[fileKey]){
      const one=ctx.createBufferSource(); one.buffer=buffers[fileKey];
      one.playbackRate.value = 0.9 + stepOn*0.12;   // 左右脚微差更自然
      const g=ctx.createGain();
      g.gain.setValueAtTime(0, ctx.currentTime);
      g.gain.linearRampToValueAtTime(0.6, ctx.currentTime+0.012);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime+0.2);
      one.connect(g); g.connect(sfxGain);
      one.start(); one.stop(ctx.currentTime+0.22);
      return;
    }
    // —— JS 合成兜底 ——
    let ftyp='bandpass', fr=700, Q=1.0, peak=0.24, ring=0, rPk=0;
    if(surf==='cabin'){          // 舱内金属（回退早期清脆金属，非铁板）
      ftyp='highpass'; fr=900; Q=0.7; peak=0.24; ring=0; rPk=0;
    } else if(surf==='dirt'){    // 泥土：中低频闷实
      ftyp='bandpass'; fr=360; Q=0.9; peak=0.30; ring=0; rPk=0;
    } else if(surf==='grass'){   // 草丛：中频柔软噗踏
      ftyp='bandpass'; fr=540; Q=0.9; peak=0.26; ring=0; rPk=0;
    } else if(surf==='sand'){    // 沙地：高频细碎沙沙
      ftyp='highpass'; fr=2200; Q=0.8; peak=0.20; ring=0; rPk=0;
    } else if(surf==='ice'){     // 冰面：清脆咔嚓
      ftyp='bandpass'; fr=1900; Q=1.6; peak=0.26; ring=2300; rPk=0.12;
    } else if(surf==='rock'){    // 岩石：中高频硬哒
      ftyp='bandpass'; fr=950; Q=1.1; peak=0.28; ring=1500; rPk=0.10;
    }
    const s=ctx.createBufferSource(); s.buffer=noiseBuf;
    s.playbackRate.value = 0.8 + stepOn*0.2;
    const f=ctx.createBiquadFilter(); f.type=ftyp; f.frequency.value=fr; f.Q.value=Q;
    const g=ctx.createGain();
    g.gain.setValueAtTime(0, ctx.currentTime);
    g.gain.linearRampToValueAtTime(peak, ctx.currentTime+0.016);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime+0.12);
    s.connect(f); f.connect(g); g.connect(sfxGain);
    s.start(); s.stop(ctx.currentTime+0.13);
    // 特征泛音（冰/石）
    if(ring>0){
      const o=ctx.createOscillator(), og=ctx.createGain();
      o.type='triangle'; o.frequency.value=ring;
      og.gain.setValueAtTime(0, ctx.currentTime);
      og.gain.linearRampToValueAtTime(rPk, ctx.currentTime+0.008);
      og.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime+0.06);
      o.connect(og); og.connect(sfxGain); o.start(); o.stop(ctx.currentTime+0.07);
    }
  }
  function update(dt){
    // 步音节流计数
    stepAcc += dt;
    // 雷暴雷声定时
    if(envKind==='storm'){
      thunderTimer -= dt;
      if(thunderTimer <= 0){
        thunderTimer = 3 + Math.random()*6;   // 3~9 秒一雷
        play('thunder', { vol: 0.7, scale: 0.8+Math.random()*0.4 });
      }
    }
  }

  /* ===================== BGM（离线渲染循环乐句） ===================== */
  async function bakeBgm(){
    const TRACKS = {
      /* 0 深空静谧：慢速琶音，低沉三角波+弱延迟，星舰浮游感 */
      bgm0: render(12, (ac,out,dur)=>{
        const chords=[ [0,4,7], [0,3,7], [-2,2,7], [-2,4,9] ];  // 音程(半音)
        const root=110;                // A2
        const notes=[];
        for(let bar=0;bar<4;bar++){
          const c=chords[bar];
          for(let i=0;i<3;i++){        // 每和弦琶音3音
            const sem=c[i];
            const t=bar*3 + i*0.95;
            const f=root*2*(  4 )*Math.pow(2,sem/12) / 8;
            notes.push({ f:f, t:t, d:1.3, v:0.20, type:'triangle' });
          }
        }
        // 高低两音部：低音持续
        for(let bar=0;bar<4;bar++){
          const f=root*Math.pow(2,chords[bar][0]/12)/1;
          notes.push({ f:f, t:bar*3, d:2.8, v:0.30, type:'sine' });
        }
        scheduleNotes(ac,out,notes,dur,0.6,0.9);
      }),
      /* 1 基地活力：轻快简单步伐+双音，明快木琴感 */
      bgm1: render(12, (ac,out,dur)=>{
        const notes=[];
        // 主旋律 C 大调：C D E G A (261.6 …)
        const seq=[261.63,293.66,329.63,392.0,440.0,329.63,293.66,261.63];
        for(let i=0;i<24;i++){
          const f=seq[i%8];
          notes.push({ f:f, t:i*0.5, d:0.42, v:0.30, type:'square' });
        }
        // 低音下行：C G C F
        const bass=[130.81,196.0,130.81,174.61];
        for(let bar=0;bar<6;bar++){
          for(let k=0;k<4;k++){
            notes.push({ f:bass[(bar+k)%4], t:bar*2+k*0.5, d:0.45, v:0.4, type:'triangle' });
          }
        }
        scheduleNotes(ac,out,notes,dur,1.0,0.8);
      }),
    };
    try{
      const keys=Object.keys(TRACKS);
      const bufs=await Promise.all(keys.map(k=>TRACKS[k]));
      keys.forEach((k,i)=>{ buffers[k]=bufs[i]; });
    }catch(e){}
  }
  /* 把音符数组排进离线渲染，带一点回旋延迟润色 */
  function scheduleNotes(ac,out,notes,dur,peak,delayMix){
    const bus=ac.createGain(); bus.gain.value=1;
    // 简单回声
    const fb=ac.createDelay(1.5), ret=ac.createGain();
    fb.delayTime.value=0.2; ret.gain.value=delayMix;
    bus.connect(out); bus.connect(fb); fb.connect(ret); ret.connect(bus);
    let amp=peak;
    for(const n of notes){
      if(n.t+n.d>dur) continue;
      const o=ac.createOscillator(), g=ac.createGain();
      o.type=n.type; o.frequency.value=n.f;
      g.gain.setValueAtTime(0, n.t);
      g.gain.linearRampToValueAtTime(n.v*amp, n.t+0.02);
      g.gain.setValueAtTime(n.v*amp, n.t+n.d-0.08);
      g.gain.linearRampToValueAtTime(0.0001, n.t+n.d);
      o.connect(g); g.connect(bus);
      o.start(n.t); o.stop(n.t+n.d+0.05);
    }
  }
  function setBgm(idx){
    if(!ctx){ return; }
    if(bgmSrc){
      try{ bgmSrc.stop(); }catch(e){}
      bgmSrc=null;
    }
    curBgm = (idx===0||idx===1) ? idx : -1;
    if(curBgm<0) return;
    const b = buffers['bgm'+curBgm];
    if(!b) return;
    bgmSrc=ctx.createBufferSource(); bgmSrc.buffer=b; bgmSrc.loop=true;
    bgmSrc.connect(bgmGain);
    bgmSrc.start();
  }

  /* ===================== 对外接口 ===================== */
  window.Sfx = {
    unlock(){
      if(!ensureCtx()) return;
      if(ctx && ctx.state==='suspended') ctx.resume();
      if(!buffers._baked){
        buffers._baked=true;
        bakeSfx().then(()=>bakeBgm());
        loadFiles();                     // M6-4 并行拉取用户音效文件（成功覆盖合成，失败保留）
      }
      // 默认静音位——进入游戏后再由游戏方决定是否开 BGM
      stepAcc=0;
    },
    play,
    stopLoop,
    setBgm,
    setWeather,
    update,
    step,
    voice(on){ voiceOn=on; if(master) master.gain.value = on?1:0; },
    get ready(){ return !!ctx; },
    get muted(){ return !voiceOn; },
    get bgm(){ return curBgm; },
  };
})();