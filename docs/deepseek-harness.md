# DeepSeek Harness

Windows 桌面版启动时打开「对话」，该模块使用原版 **DSH 工作区**。返回「对话」时会复用正在运行的工作区。

从 LLMChat 的「设置」配置供 DSH 使用的模型。工作区接受本机 OpenAI 兼容接口，支持已标记为视觉模型的图片附件。会话、工作区文件和本地工具审批由原版 dsh 管理。云模型、账号登录、联网搜索及外部插件入口已停用。退出 LLMChat 会关闭它启动的工作区进程。

工作区和历史沿用 LLMChat 数据目录中的 `dsh/web`。旧对话和独立 Agent 会话仍保存在原数据中。

## 源码和分发

上游 MIT 源码固定在 `third_party/deepseek-harness` Git 子模块。首次拉取后可用 `git submodule update --init --recursive` 获取固定提交。上游许可证及第三方声明位于该目录。

Windows x64 便携版使用 `tools/dsh-runtime/package-lock.json` 固定官方 dsh 和 Node 的版本。可运行 `powershell -File scripts/prepare-dsh.ps1` 准备本地开发运行时。
