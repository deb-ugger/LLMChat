# DeepSeek Harness

从对话页切换到 **Agent**，选择已设为可用对话模型的本地模型，输入任务或网页地址。工具行可展开查看参数与结果，需要授权的操作会显示「拒绝」和「允许一次」。Agent 对话可在退出软件后继续，其模型上下文由 dsh 保存。

点击 **打开 dsh 工作区**，在系统浏览器使用上游界面。它仅监听 `127.0.0.1`，使用上游的一次启动凭证和浏览器会话。工作区的模型、插件和历史由 dsh 单独管理。退出 LLMChat 时，其启动的 dsh 进程也会结束。

Agent 对话通过 OpenAI Chat Completions 直连所选本机模型。能否调用工具取决于模型和服务的工具调用支持。内嵌聊天提供网页工具和基本文件工具，以适应本地模型的上下文。给出公开网址可用 `web_fetch`。关键词搜索由单独的搜索供应商执行，使用 DeepSeek 搜索时需要 dsh 对应的账号或 API 配置。完整工具、插件与工作目录选择可从原版工作区使用。Office 等能力可能需要额外资源。

## 源码和分发

完整上游源码固定在 `third_party/deepseek-harness` Git 子模块。首次拉取后可用 `git submodule update --init --recursive` 获取固定提交。上游 MIT 许可证及第三方声明位于该目录。

Windows x64 便携版使用 `tools/dsh-runtime/package-lock.json` 固定官方 dsh、Node 和 pnpm 的版本。`scripts/prepare-dsh.ps1` 准备依赖并校验运行时和 Node 许可文件。正式便携打包会拷入这套依赖，同一锁文件所对应的已复制运行时可继续使用。源码和运行时都以 `dsh-v0.2.3-alpha.4` 为基准。

独立开发时可从仓库根目录执行 `powershell -File scripts/prepare-dsh.ps1`。当前聊天接入和原版工作区分别使用 LLMChat 数据目录中的 `dsh/chat` 与 `dsh/web`。
