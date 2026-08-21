# phaser/ —— 渲染编排目录（Design §7.1）

> Phaser 场景**只做编排与渲染**，不持有游戏规则；规则收敛于 simulation。
>
> 规划：
> - `scenes/`（Boot/Menu/Play/Map）
> - `adapters/sceneBridge.js`：读取 simulation → 呈现；输入 → 走 input/actions
> - `view/`（精灵、特效、相机）
>
> 注：现状单文件 game.js 已在运行时渲染；本目录为后续把渲染层从 game.js 抽离的落点。