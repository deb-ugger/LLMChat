# 游戏图片条目 API

模块 `game-images` 使用当前游戏工程的图片工作区，适用于 Unity、RPG Maker 和 WOLF。先打开目标工程并进入图片页 `view.images`，确保已完成图片扫描。隐藏的工作区不注册本模块。下方示例假定脚本在仓库根目录执行。

```powershell
.\scripts\app-api.ps1 -Module game-images -Action describe
.\scripts\app-api.ps1 -Module game-images -Action status
.\scripts\app-api.ps1 -Module game-images -Action list -ArgumentsJson '{"group":"failed","offset":0,"limit":25}'
.\scripts\app-api.ps1 -Module game-images -Action get -ArgumentsJson '{"id":"图片ID"}'
```

## 范围与结果

- `status` 返回 `project` 图片工程目录、`root` 游戏目录、`busy`、`dirty`、总数和按状态的数量。若同时有多个活动实例，先从 `projects` 选择一个目录，后续命令均携带 `project`。
- `list` 支持 `group`、`stage` 及 `search`，按图片名、资源名、编号、原文和译文搜索。分组为 `running`、`confirm`、`failed`、`pending`、`output`、`original`。每项含图片 `id`、`sourceHash`、尺寸、勾选状态、区域数量、处理阶段与错误。
- `get` 接受 `id`，返回图片摘要和区域列表。区域 `index` 从 0 开始，`box` 为原图像素的左、上、右、下边界。
- `list` 与 `get` 均可传 `offset` 和 `limit`，默认分别为 0 和 50，每次最多 200 项。响应中 `total` 是全部匹配条目或区域数量，`items` 是本次结果。

## 编辑与保存

所有写入和执行操作必须原样传入 `status` 返回的 `project`，单图操作可附带 `sourceHash` 拒绝原图已变化的请求。示例中的工程目录和图片编号需替换为实际返回值。编辑先进入页面草稿，`save` 会保存当前全部图片修改，包括页面上已有的草稿。

```powershell
.\scripts\app-api.ps1 -Module game-images -Action select -ArgumentsJson '{"project":"D:/Game/images","ids":["图片ID"],"selected":true}'
.\scripts\app-api.ps1 -Module game-images -Action set-region -ArgumentsJson '{"project":"D:/Game/images","id":"图片ID","index":0,"translation":"开始","selected":true,"box":[8,10,135,50]}'
.\scripts\app-api.ps1 -Module game-images -Action save -ArgumentsJson '{"project":"D:/Game/images"}'
```

- `select`、`group`、`redraw` 可传单个 `id` 或最多 500 个不重复的 `ids`。整个批次通过校验后才修改。
- `select` 设置 `selected`，对应当前工作区的勾选框，待复筛图片改变复筛勾选。普通处理和 AI 重绘分开选取。
- `group` 用 `group` 参数指定手动筛选结果 `candidate`、`review`、`no-text`、`not-needed`。
- `redraw` 用 `queued:true` 加入 AI 重绘，`queued:false` 移出。加入后需另行启动重绘。
- `set-region` 可改原文 `text`、译文 `translation`、`selected`、`box`。改原文时未同时传译文会清空旧译文。启用自动重绘时还可指定 `redrawWorkflow` 为 `auto`、`ui`、`texture`、`lettering`、`turbo` 或 `2511`。
- `import` 使用 `id` 和显式绝对路径 `path` 替换并保存指定图片的译图，沿用工作区的尺寸及格式校验。运行前先保存已有修改。

## 单图运行与失败重试

`run` 指定 `id` 和 `stage`。单图支持 `recognize`、`translate`、`render`。识别可附带页面支持的本地模式 `mode`，已配置的视觉模型仍按工程配置执行。识别可能覆盖已有译文时拒绝操作。翻译可用 `index` 指定一个已勾选区域，否则翻译该图的所有已勾选区域。

`retry` 指定失败图片的 `id`，自动读取当前失败阶段。筛选、复筛、复核和 AI 重绘使用正式流程的步骤队列，需明确传入 `batch:true`。此时执行该阶段的全部待办图片。重绘只处理已加入重绘队列的原图。

```powershell
.\scripts\app-api.ps1 -Module game-images -Action retry -ArgumentsJson '{"project":"D:/Game/images","id":"失败图片ID"}'
.\scripts\app-api.ps1 -Module game-images -Action run -ArgumentsJson '{"project":"D:/Game/images","id":"重绘图片ID","stage":"redraw","batch":true}'
```

`accepted:true` 表示请求已交给工作区。后续用 `status` 和 `get` 核对处理状态、失败信息和译图版本。批量阶段也可通过正式流程接口查询和暂停。以上动作不会自动应用补丁到游戏目录。
