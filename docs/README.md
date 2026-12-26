# 项目文档

- [产品设计](../DESIGN.md)记录目标体验与成功标准。
- [项目约定](../AGENTS.md)记录开发与验证规则。
- [使用说明](../README.zh.md)列出安装步骤、存放位置与限制。
- [第三方说明](../THIRD-PARTY-NOTICES.md)列出运行库和权重来源。

## 接入

Host 用 `miorin/dictation-refine/local-instruct-models` 返回可用的标识和名称，
用 `miorin/dictation-refine/local-edit` 接收 `(id, text, instructions, prefixes, signal, envelope?)`，
返回 `{ text, prefixCount }`。
可选的 `envelope` 提供包装后的基础用户正文 `framedText` 以及单轮示例 `example`（`{ prompt, response }`）；
仅在 4,096 词元窗口仍能留出 2,048 个生成词元时，才把 `example` 作为前置用户/助手轮次放入请求，
预算不足或无法计数时自动省略示例。
调用方按附加项从少到多提供最多 64 个完整的用户消息前缀，每个最多 512 个 UTF-8 字节。
基础用户正文在提供 `envelope` 时为 `envelope.framedText`，否则为 `text`；
`prefixCount` 为 0 时只发送该基础正文，正数 `k` 表示在其前拼接 `prefixes[k - 1]`。
前缀在用户消息内，系统指令始终不变。
私有指专用于润色。同一 Host 内的插件属于同一信任边界。
管理路由只接受清单查询、下载、取消、预热和删除。

有候选时，子进程先用当前模型的聊天模板和分词器核对原文，再从最多项开始逐个检查整条消息。
指令和用户消息合计最多 32,768 个 UTF-16 码元，且不得包含 ChatML 控制标记。
只有套用模板后仍能在 4,096 个词元内留出 2,048 个生成词元，才采用该候选。
无候选、无法计数或所有候选都放不下时，照常只用原文生成，不给原文另设 2,048 个词元的上限。
原文超出窗口、生成被截断或取消时返回失败，由调用方保留原文。

## 验证

2026-12-21 在 macOS arm64 上用 `@fugood/node-llama-darwin-arm64` 1.8.0 和清单中的 Qwen2.5 0.5B 实测。
按[生成参数](https://github.com/mybigday/llama.node/blob/v1.8.0/src/LlamaContext.cpp)渲染聊天模板后，
`tokenize(prompt)` 返回的 `tokens` 是 `Int32Array`。
三段包含中文、英文、换行或表情的合成样本分别计得 15、19、21 个词元，与生成报告的 `timings.prompt_n` 一致。
另用三个原始输入分别占 2,046、2,047、2,048 个词元的样本测试实际生成。
候选分别增加 1、2、3 个词元，三次返回的 `prefixCount` 依次为 2、1、0。
本轮预检仅实测了 0.5B。

2026-12-21 在 macOS arm64、DSH `0.3.0-rc.4` 的临时配置档中测试了浅色桌面及深色 390 像素宽页面。
实际下载、取消并重新下载 0.5B，预热后用合成转写文本完成本机推理。
确认删除框的初始焦点在「取消」，Escape 保留文件，确认删除后再次调用返回原文。
DSH 服务商列表未变，模拟外部服务未收到文本。

在同一台 Mac 的独立临时目录下载和校验 1.5B，实际调用 1.5B 后切换到 0.5B，验证中止加载。
单次冷启动含短句生成分别约 7.5 秒和 6.1 秒。两档模型都可能误解改口。
例如 1.5B 将「呃那个我们周五啊不周四下午三点开会」改成了「我们周五下午三点开会。」
在 Apple M5 Pro（macOS arm64）上对比 `n_gpu_layers: 0`（CPU）与 `n_gpu_layers: 99`（Metal GPU）：
Qwen2.5 0.5B 的预热后中位单句耗时由 218 ms 降至 60 ms，Qwen2.5 1.5B 由 501 ms 降至 128 ms，
模型加载由 651 ms（冷盘重排 6.1–7.5 s）降至 257 ms。
同机实测补评了 `Qwen3.5 0.8B`、`Qwen3.5 2B` 与 `LFM3 1.7B`，
三者均未超过现有 Qwen2.5 的指令遵循稳定性（详见工作区选型记录），因此保留 Qwen2.5 0.5B/1.5B 清单。
Windows、Linux 和其他 CPU 已核对原生依赖的包元数据，未实机运行。
