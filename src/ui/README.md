# ui/ —— DOM UI 目录（Design §7.1、§8）

> 文本重的 HUD/菜单/设置用 DOM（.screen 页面，非弹窗），画布负责游戏世界。
>
> 规划（沿用 index.html 的 .screen 体系）：
> - `hud/` 生命体征卡片簇
> - `build/` 建造页 ｜ `stars/` 星系页 ｜ `cargo/` 装载页
> - `event/` 事件卡 ｜ `end/` 结算 ｜ `goal/` 引导目标卡
>
> 四色风格：半透明淡蓝/灰白玻璃（O2 glass 令牌）。