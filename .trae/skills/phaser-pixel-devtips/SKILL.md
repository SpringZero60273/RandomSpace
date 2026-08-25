---
name: "phaser-pixel-devtips"
description: "Phaser 像素风网页游戏开发避坑指南。在开发/修改/排查 Phaser Web 游戏（含 Web Audio 程序化音效、WebGL 像素纹理、脚本模块化拆分、浏览器缓存）时使用，帮助避免重复出现的坑。"
---

# Phaser 像素游戏开发避坑

收集 Phaser（WebGL/DOM 混排）+ 程序化像素贴图 + Web Audio 音效 + 纯前端静态部署的开发经验，按"先读前置、再动手、后校验"的顺序给出避免重复踩坑的规范。

## 何时使用

- 在这个或任何 Phaser 像素风网页游戏上**新增功能 / 拆分模块 / 修复 bug / 部署上线**时
- 遇到"浏览器加载了旧代码""颜色渲成黑""单位相差 60/24 倍""脚本顺序报错""音频不响"等典型问题时，优先对照本指南

## 1. 脚本加载顺序与模块化拆分

- 浏览器按 `<script>` 顺序**同步**执行，跨文件依赖靠加载顺序，全局函数/变量通过 `window` 或顶层作用域解析。
- 通用加载顺序：纯工具 → 数据（registry→content→sim）→ 贴图生成 → 特效 → 交互 → 音频 → 主入口 `game.js`。**模块文件必须先于引用它的入口脚本。**
- 拆分大文件时要一次做齐四件事：① 完整拷贝被抽函数到新文件；② 从原文件删除对应代码；③ 在新文件里补注释说明依赖；④ 更新 `index.html` 的加载列表 **和 cache-bust 版本号**（见 §2）。

## 2. 浏览器缓存 cache-bust（最常见坑之一）

- 改动任何 `.js` 后，**必须增大**入口 `index.html` 里统一的 `V=` 版本号（如 `var V=2026083001`）。
- 否则浏览器沿用旧缓存的脚本 → 出现"我改了但没生效"的难排查问题。规则：**每改一次脚本就 +1 版本号**。

## 3. 对象初始化顺序（create 阶段）

- Phaser `create()` 里先初始化 scene 上的数组/状态，再调用往里面 `push` 的渲染函数（如障碍列表、装饰表）。
- 初始化务必放在依赖它的调用**之前**，并加兜底 `if(!scene.x) scene.x=[]` 或 `scene.x ||= []`，防后续调用路径改变导致 `Cannot read properties of undefined (reading 'push')`。

## 4. 避免同一作用域重复声明

- 剪切/还原/拼接代码时易在同函数内产生重复 `const r`、`let i` 等 → 顶层 `SyntaxError: Identifier has already been declared`。
- 移动代码后用 §6 语法校验，能立刻抓到这类问题。

## 5. 终端语法校验

- 改动 JS 后逐文件跑：
  ```
  node --check <file.js>
  ```
  多个文件可串行执行。通过后再进浏览器实测，可拦截大部分手误。

## 6. 时间 / 单位换算（数值偏差的核心来源）

- 先写清"现实秒 ↔ 游戏时间（天/小时/分钟）↔ 帧"的换算基准，公式前后单位**必须一致**。
- 反例：把"游戏小时"误当成"帧"或"分钟"，会把消耗/产出放大或缩小 24/60 倍；流速、季节也类似。
- 修改任何"每小时/每天 / 每帧"类公式前，先确认换算系数再改。

## 7. Web Audio 自动播放策略（音频不响的主因）

- 浏览器要求 AudioContext 在**用户手势内**才能 `resume()`；纯静态页面首屏直接调用会进入 suspended。
- 正确姿势：在「开始游戏 / 首次点击」等**手势回调里** `AudioContext` 初始化 + `resume()`；再加一次全局 `document.addEventListener('pointerdown', init, {once:true})` 兜底，覆盖各种进入路径。
- 资源全部用 Web Audio 合成时无需外部文件，但要预渲染 buffer（离屏 `OfflineAudioContext`）再用 `bufferSource.loop=true` 循环 BGM。

## 8. WebGL 下字符串色 vs 数字色（渲成黑坑）

- Phaser **WebGL** 渲染器里，Graphics 的 `fillStyle`/`strokeStyle` 传 CSS 字符串色（如 `'#fff'`）会渲成黑色。
- 必须转成数字色：`parseC('#ff6b4a')` 后传 `0x…` 数值，或用 `Phaser.Display.Color.HexStringToColor`。

## 9. 像素风贴图

- 用 `texture.setFilter(Phaser.Textures.FilterMode.NEAREST)` 保持像素硬边、防模糊。
- 程序化像素绘制：`scene.make.graphics()` → `fillRect` 逐像素 → `generateTexture(key, w, h)` → `destroy()`。
- 平铺/滚动背景用 `tileSprite`；需要中心旋转的部件（扇叶/指针）单独生成一张以中心为枢轴的贴图，用 `rotation` 逐帧旋转。

## 10. 交互读条（现实秒）

- 交互读条走**现实秒**，读条结束时调度 `done` 回调再结算。
- 「读条后是否消耗游戏时间」是两种需求，明确区分：`*Sec` 交互一般**不跳时间**；`*Min` 交互读完后**跳跃游戏时间**。
- 读条中玩家移动应打断当前操作，并提示。

## 11. 环境 / 浏览器自动化验证界限

- 浏览器自动化（browser_use）能可靠验证：console 无 error、元素/按钮状态、全局对象、`node --check`。
- 它**听不到声音**——音频的实际音质、响度、音色必须由本地人工试听确认，不能仅凭"无 JS 报错"判定音频功能正确。

## 12. Windows PowerShell 终端习惯

- 命令分隔用 `;`；**不支持** bash 的 `&&`、`||`、heredoc `<<EOF`。
- git 多行提交：用多个 `-m` 参数拼接，不要用 heredoc。
- 引号/路径有空格时加双引号。

## 13. 周期性视觉效果（渐进渲染）

- 昼夜光照、时间圆盘等"跟随每帧时间"的视觉，需在 `update` 循环里**每帧**调用刷新，而不是只设一次。
- 天气切换、风速刷新等按"剩余现实秒"递减到 0 再重掷，用状态机维护。

## 反向检查清单（改完自问）

- [ ] 脚本顺序与 `index.html` cache-bust 版本号是否更新？
- [ ] 用 `node --check` 校验过所有改动文件？
- [ ] `create` 里的数组/状态先于使用它的渲染初始化和兜底？
- [ ] 时间换算单位写清楚且公式前后一致？
- [ ] WebGL 颜色用的是数字色而非字符串色？
- [ ] 音频在用户手势内 `unlock/resume` 并有全局兜底？
- [ ] 会随每帧变化的光照/圆盘在 `update` 里刷新？
- [ ] 本地人工试听过新增音效（浏览器自动化听不到）？