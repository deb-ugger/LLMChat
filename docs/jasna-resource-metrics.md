# Jasna 配置资源记录

测试任务中，每个Jasna配置执行时自动启动独立采样。记录覆盖任务worker、其官方Jasna及后代进程，包含官方程序校验、模型加载、图片处理和收尾。前端输入校验及Python适配器导入早于采样起点，实际窗口以记录的startedAt/endedAt为准。默认每秒一次，额外保留结束时快照。

## 记录内容与来源

| 范围 | 指标 | 来源 |
|---|---|---|
| 任务进程树 | 物理内存RSS、专用提交内存 | Windows GetProcessMemoryInfo |
| 任务进程树 | CPU占用（占全机逻辑CPU容量）、I/O读写速率 | GetProcessTimes、GetProcessIoCounters |
| 任务进程树 | 专用显存VRAM、共享GPU内存（各适配器合计） | Windows PDH GPU Process Memory |
| 任务进程树 | 最忙GPU引擎、可用时的Compute引擎占用 | Windows PDH GPU Engine |
| 整机 | CPU占用、已用及可用物理内存 | GetSystemTimes、GlobalMemoryStatusEx |
| 每张整卡 | 已用/剩余/总专用显存、GPU忙碌率、显存控制器忙碌率、温度、功耗 | 已安装NVIDIA驱动的NVML |
| 配置 | 成功处理吞吐、首张输出延迟、运行耗时 | 测试任务执行器，成功处理含原样输出 |

显存与VRAM是同一容量概念，不重复统计。共享GPU内存来自系统RAM，不把“专用+共享”的总数当作显卡物理容量。显存控制器利用率表示读写繁忙程度，不是已分配容量。NVML GPU利用率是忙碌时间比例，不是CUDA核心占用率。

最忙GPU引擎按同一物理引擎汇总任务进程后取最大值，不把不同引擎直接累加。Compute计数器不提供时保持未采样，不能据此认定CUDA没有工作。任务RSS合计可能包含共享页；专用提交量与驻留物理内存不同，两项保留供判断CPU内存压力。

## 平均、峰值与阶段

平均值按实际采样间隔加权；缺失区间不补零。每项保存average、peak、minimum、有效samples、observedMs。peak为采样峰值，不保证捕获小于采样间隔的瞬时尖峰；可用RAM和显存同时看最低值。

同时记录官方程序调用次数及是否进入处理阶段；完全复用或跳过、没有启动官方程序的低占用，不代表新推理的资源需求。

阶段为准备输入、官方启动与模型加载、图片处理、结果回贴与收尾，来自worker的执行及官方日志。阶段统计是采样估计，尤其GPU指标自身具有驱动采样窗口，不是内核级逐阶段计时。重复加载不会把中间的处理时段计入初始化平均。

Windows进程树与PDH无需新增Python包；整卡NVML来自System32中的NVIDIA驱动，不自动下载库。驱动不支持、无权限或进程已退出等情况保留空值及issues，不能替换成0，也不把整卡数据冒充该配置用量。

## 保存与查看

- 原始逐秒数据和汇总存于配置stateDirectory下独立的`resource-runs/<id>/resource-samples.jsonl`及`resources.json`；每次调用独立目录，避免互相覆盖。
- 测试任务的`run.json`保存resources与throughput；性能归档benchmark元数据保留同一份摘要，失败或取消时也尽量完成采样收尾。
- Jasna结果总览的“资源消耗”可按配置对比平均/峰值、最低剩余容量、吞吐及首张延迟，展开查看各阶段与完整指标。
- 旧轮次未采样的内存、显存峰值无法补算，显示未采样。此前已启动的旧worker不会因源码更新而自动获得完整记录。

本次只增加可核对的资源依据，不自动改变配置并发数。后续并行评估应同时比较CPU/RAM/专用显存峰值、剩余容量、GPU负载和整批吞吐；整机/整卡指标包含其他程序，不能直接作为单配置私有开销。

实现参考：[Microsoft任务管理器GPU引擎解释](https://devblogs.microsoft.com/directx/gpus-in-the-task-manager/)、[NVIDIA NVML](https://developer.nvidia.com/management-library-nvml)、[NVIDIA显存查询及WDDM限制](https://docs.nvidia.com/deploy/nvml-api/latest/api/group__nvmlDeviceQueries.html)。WDDM下没有用NVML不可用的单进程显存值冒充实测，而使用Windows的进程GPU内存计数器。
