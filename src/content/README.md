# content/ —— 数据驱动目录（Design §7.1）

> 本目录放置**内容/配置数据**（与代码解耦），由 simulation 读取。
>
> 规划内容（后续任务填充）：
> - `facilities.ts` 设施表（太阳能/净水/氧站/作物/无人采集等）
> - `recipes.ts` 配方表（产物链）【采购后如取消物流则简化为单一基地配方】
> - `planets.ts` 星球表 / `weather.ts` 天气表
> - `events.ts` 随机事件池
> - `balancing.ts` 平衡数值（1天=24分钟、相位tick、初始/消耗基线）—— O3 单一来源
>
> 数据均为纯对象/纯函数，不依赖 Phaser/DOM。