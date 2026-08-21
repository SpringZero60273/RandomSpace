# input/ —— 输入映射目录（Design §7.2）

> 集中物理键→动作的映射，避免规则散落在场景回调。
>
> 规划动作（后续填充）：
> `move(矢量) / interact(E) / buildPlace(空格) / pause(Esc) / openBuild(Tab) / openStarMap(M)`
>
> 采用 `actions.ts + bindings.ts`：bindings 把物理输入解析为动作。