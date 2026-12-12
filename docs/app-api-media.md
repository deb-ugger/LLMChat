# 文献、图片识别和独立重绘 API

通过本机运行中应用的 `scripts/app-api.ps1` 调用。参数用 `-ArgumentsJson` 传对象，也可用 `-ArgumentsFile` 指定 UTF-8 JSON 文件。路径使用本机绝对路径。三个模块都提供 `describe` 返回参数提示。

## 提交、查询和导出

每个模块独立保留最新一项任务。调用 `start` 会立即返回 `accepted` 和 `taskId`，运行中再次提交会被拒绝。接收请求后仍可能因参数、文件或服务不可用而失败。用同一模块的 `status` 查询 `state`、`detail`、`completed`、`total`。状态包括 `idle`、`running`、`stopping`、`stopped`、`failed`、`done`。完成计数按当前处理阶段更新。

`status`、`stop`、`result`、`export` 可携带 `taskId` 防止操作后续任务。省略时针对本模块最新任务。`stop` 仅请求取消当前 API 任务，等状态退出 `stopping` 后再提交。文件解码、程序字层生成等操作可能需等当前调用返回。取消不会撤销已经发送的请求或删除导出文件。

```powershell
.\scripts\app-api.ps1 -Module literature -Action start -ArgumentsJson '{"path":"D:/books/paper.pdf","page":2,"endPage":4,"method":"mixed","translate":false}'
.\scripts\app-api.ps1 -Module literature -Action status
.\scripts\app-api.ps1 -Module literature -Action result -ArgumentsJson '{"offset":0,"limit":100000}'
.\scripts\app-api.ps1 -Module literature -Action export -ArgumentsJson '{"path":"D:/output/paper.json"}'
```

`done` 后可读取完整 `result`。结果超过本机管道限制时，传 `offset`、`limit` 读取序列化 JSON 的片段。每次返回 `offset`、`total`、`json`，按 UTF-16 码元计数，单次最多 500000。按顺序拼接 `json` 后再解析，或直接导出文件。

`export` 的 `path` 必填，扩展名决定格式。所有模块支持 JSON，文献和图片识别也支持 UTF-8 TXT。图片译图与重绘成品支持 PNG。已有文件默认拒绝覆盖，需要显式传 `"overwrite":true`。不能用原图路径作为输出。任务结果仅保留在当前应用会话内，新任务会替代本模块的上一次结果。调用沿用软件已有的翻译引擎、凭证与模型配置，按所选服务可能产生网络请求和费用。

## literature

`start` 传 `text` 或 `path` 其中之一。文件支持 PDF 和 EPUB。默认提取第 1 页或第 1 个书脊章节。可用 `page`、`endPage` 指定从 1 开始的闭区间，`endPage` 可填 `"last"`。按页或章节依次处理。默认翻译，`translate:false` 仅提取。`source` 和 `target` 可覆盖本次语言代码。PDF 的 `method` 可用 `smart`、`native`、`mixed`、`ocr`，分别使用智能提取、原生层、混合图文和强制识字。PDF 本地识字 `ocr` 可用 `fast`、`precise`、`english`。结果 `pages` 含页号、原文、可选译文与 EPUB 章节地址。TXT 输出译文或仅提取的原文。

```powershell
.\scripts\app-api.ps1 -Module literature -Action start -ArgumentsJson '{"text":"A short example.","source":"en","target":"zh-CN"}'
.\scripts\app-api.ps1 -Module literature -Action start -ArgumentsJson '{"path":"D:/books/sample.epub","page":3,"translate":false}'
```

## image

`start` 传图片 `path`，可选 `mode` 为 `fast`、`precise`、`english`、`manga`、`vision`，默认沿用页面模式。视觉识别使用设置中已选的模型。默认只识字，传 `translate:true` 进行逐段翻译。`source`、`target` 可指定本次翻译语言。结果含原图宽高、`blocks` 和失败段数 `failed`。每段的 `x,y,w,h` 是原图左上角起算的归一化位置与尺寸。PNG 仅在已启用翻译且无失败段时可用，导出前请保留本次识别卡片。

```powershell
.\scripts\app-api.ps1 -Module image -Action start -ArgumentsJson '{"path":"D:/input/menu.png","mode":"vision","translate":true,"source":"ja","target":"zh-CN"}'
.\scripts\app-api.ps1 -Module image -Action export -ArgumentsJson '{"path":"D:/output/menu.png"}'
```

## redraw

`start` 传图片 `path`。ComfyUI 便携版目录 `directory` 默认沿用本机设置。提供以下模式。

- `program` 默认生成中文字层合成图。`model` 生成模型候选。两者用 `regions` 指定一个或多个文字区域，单区也可直接传 `box` 和 `translation`。坐标顺序为左、上、右、下，单位是原图像素。可选 `writingMode` 为 `auto`、`horizontal`、`vertical`、`horizontal-reverse`、`vertical-reverse`。模型 `profile` 可用 `turbo`、`2511`、`custom`，默认 Turbo 8 步。其他模型 `steps` 范围 1–100，默认 20。
- `workflow` 使用已连接的 ComfyUI。先调 `workflows`，再将返回的相对路径作为 `workflow` 传给 `controls` 和 `start`。多输入图工作流需以 `imagePointer` 指定替换的输入。其他参数在 `values` 按指针和值类型传入，仅本次提交生效。返回本任务的编号和近期历史中首张输出图的信息。PNG 使用原图尺寸。不会修改已保存的工作流。

```powershell
.\scripts\app-api.ps1 -Module redraw -Action start -ArgumentsJson '{"path":"D:/input/menu.png","mode":"program","box":[10,12,140,55],"translation":"继续"}'
.\scripts\app-api.ps1 -Module redraw -Action workflows
.\scripts\app-api.ps1 -Module redraw -Action controls -ArgumentsJson '{"workflow":"menu.json"}'
.\scripts\app-api.ps1 -Module redraw -Action start -ArgumentsJson '{"mode":"workflow","workflow":"menu.json","path":"D:/input/menu.png","imagePointer":"/7/inputs/image","values":{"/8/inputs/steps":12}}'
```
