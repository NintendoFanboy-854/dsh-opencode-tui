# DeepSeek Harness 交互式终端界面 (`@local/dsh-opencode-tui`, v0.9.4)

`@local/dsh-opencode-tui` 基于 Node.js 26（`@opentui/core@0.9.18`、`@opentui/solid@0.9.18` 与 `@opentui/keymap@0.9.18`）将完整终端交互路由树挂载于 135 插件规模的 DeepSeek Harness（`@deepseek-ai/dsh` `v0.3.0-rc.2`）Cordis 运行时之上，并持续融合上游 `anomalyco/opencode` `v2.6.4` 基线。

`v0.9.4` 在 `v0.9.0` 至 `v0.9.3` 的全界面原生中文化（默认 `zh-CN`）、完整 DeepSeek 品牌重塑（用户可见界面 `0` 处旧品牌残留）、原比例无裁切多图管线与受保护三路同步引擎基础上，完成长会话稳定性加固、双视口宽字符弹窗层级保护、交互优先的非 JSON 工作流、Windows Terminal 原生图形协议自适应、免隧道浏览器登录回调粘贴、18 个宿主命名空间动态设置内省以及 DeepSeek 官方 6 大类开放接口全量接入。

## v0.9.4 核心能力

### 1. 长会话稳定性与异常处理机制

- **系统通知透传与状态可见性**：运行时将系统通知映射为合成会话消息（`session.synthetic`），完整保留中文说明与当前状态，避免异步后台状态被静默吞没。
- **首字前与流中异常显式报错**：对 `HTTP 401`、`402`、`429`、`500`、`503` 及请求超时实施显式错误处理。首字前故障直接展示可操作中文提示并杜绝空白 `stop` 气泡；流式输出中途断流（如 `HTTP 503`）时完整保留已生成文本并附加显式错误标记，下一轮无需重建会话即可恢复。
- **重试倒计时与状态清理**：首字前 `HTTP 429` 触发自动重试并在同一助手消息气泡内展示倒计时提示；重连成功后自动清除临时 `retry` 与 `error` 字段，避免旧重试状态残留。
- **事件驱动的待发队列与旁路隔离**：忙碌态下提交的消息进入待发队列停靠栏，支持查看、取消与插队；队头元素由 `agent/inbox/claimed` 认领事件驱动清空，确保界面状态与宿主消费进度一致。`/btw` 旁路问答严格隔离于主会话历史之外。
- **工具审批源关联与会话级缓存放行**：交互路由为权限审批填充合法来源字段，将用户选择的「本会话始终允许」映射为宿主合法的单次授权结果 `allowed-once` 并写入会话级规则缓存，同类后续调用自动放行且零重复弹窗。
- **有界内存与遥测上限**：会话渲染部件采用 `500` 条环形缓冲窗口（高密度输出超出阈值时自动裁剪早期部件），单步遥测映射上限控制为 `1,024` 条，防止长会话内存持续增长与工具状态卡死。

### 2. 界面层级、交互优先表单与跨终端适配

- **透明遮罩保护双列宽汉字**：弹窗遮罩使用 `RGBA(0,0,0,0)` 全透明层，在 `120×36` 标准视口与 `100×32` 紧凑视口下完整保留底层双列宽汉字，杜绝弹窗左右边缘出现半字擦除或 `U+FFFD` 破损字符。
- **顶层通知层级隔离**：全局通知提示 `Toast` 固定置于 `zIndex = 3500`，严格高于模态弹窗 `Dialog` 的 `zIndex = 3000`，确保设置变更、错误告警等即时反馈始终清晰可见。
- **交互优先与原始 JSON 进阶隔离**：`/dsh-settings` 动态内省全部 `18` 个宿主与插件命名空间（两级 `├─` / `└─` 树形缩进、密钥字段掩码为 `••••••••`、仓库标识 `anomalyco/opencode` 原样保留），支持对象子字段逐层展开编辑与数组条目增删改；`/files` 提供详情、文字识别与删除交互菜单（避免单击即删）；`/search` 与 `/fetch` 提供交互式搜索结果选读联动；`/tts` 合成完成后可一键移交 `/asr` 转写；`/deepseek` 结构化输出按字段键值列表呈现。所有面板默认不暴露原始 JSON，统一将原始 JSON 查看与编辑收归显式的「进阶」选项。
- **全仓中性占位符规范**：输入框提示与未加载状态统一采用中性功能描述（如 `输入消息，@ 引用文件或图片，/ 调用命令`、`正在读取锁文件`、`未记录`），不展示预填伪造路径、假域名或带报错暗示的占位词。
- **Windows Terminal 图形协议自适应（`WT_SESSION`）**：终端图像渲染协议按 `Kitty 图形协议 -> DEC Sixel -> 24 位真彩半块字符` 自动协商；检测到 `WT_SESSION`（且非 `tmux` 复用层）时直接启用 Windows Terminal 原生支持的 `DEC Sixel` 渲染路径，不依赖无响应的 Kitty `APC _G` 控制序列查询回包。
- **远程/无桌面环境免隧道浏览器登录回调粘贴**：远程 SSH 环境下无需手工配置 `ssh -L` 本地端口转发，在本地浏览器打开授权地址登录后，直接复制跳转地址栏中的回调链接或裸 `code=...&state=...` 查询参数粘贴至终端即可完成回环校验与令牌写入，同时保留 `ssh -L` 作为进阶可选方式。
- **本地插件包识别、上游同步焦点与四分组帮助**：`/plugin-update` 自动识别 `@local/dsh-opencode-tui` 本地开发模式并跳过远端版本拉取，消除连接拒绝误报；`/upstream-sync` 锁定上游标签 `v2.6.4` 与 `@opentui` `0.9.18` 并保持严格单行焦点高亮与四项静态门禁（全为 `0`）；`/help` 按四大功能分组提供实时检索（含 `/search` 与 `/fetch`），全目录重复命令为 `0`。

### 3. DeepSeek 官方 6 大类开放接口接入与斜杠命令

终端内置 `/api/dsh/deepseek/*` 进程内适配路由，完整覆盖 DeepSeek 官方 6 大类开放接口，并在 `/deepseek` 工具箱中提供统一入口：

| 命令或接口 | 对应路由与方法 | 关键契约与实测行为 |
| :--- | :--- | :--- |
| `/deepseek` | 统一交互工具箱 | 汇总账户与存储、多模态与代码工具及兼容接口一键验证入口，结构化提取按交互式键值列表展示。 |
| `/balance` | `GET /api/dsh/deepseek/balance` | 查询实时账户余额与币种状态；实测 `HTTP 200`（`632 ms`），总余额 `54.01 CNY`（充值 `54.01 CNY`、赠送 `0.00 CNY`）。 |
| `/models` | `GET /api/dsh/deepseek/models` | 动态发现可用模型（`deepseek-flash`、`deepseek-v4-pro`）、上下文窗口（`1,048,576` tokens）、输入输出模态与推理强度档位。 |
| `/files` | `GET/POST/DELETE /api/dsh/deepseek/files` | 云端文件上传、列表、详情、文字识别转交与删除交互菜单；默认用途为 `user_data`（不接受 `assistants`），表单字段严格遵循 `purpose -> expires_after -> file` 顺序。 |
| `/ocr` | `POST /api/dsh/deepseek/ocr` | 文档与图片文字识别（`text_recognition`），自动剥离流式响应前导保活空行；中文样本卡三行文字逐字识别通过（验收编号 `DSH-2026-094`）。 |
| `/tts` | `POST /api/dsh/deepseek/tts` | 语音合成，支持 `stella` 与 `tide` 音色输出 WAV 音频并支持一键移交 `/asr`；实测合成 `197,804` 字节 WAV 文件（`HTTP 200`，`1,578 ms`）。 |
| `/asr` | `POST /api/dsh/deepseek/asr` | 语音转文字，内置 `8 MiB` 本地体积保护拦截超限音频；合成样本往返转写为 `深求终端0.9.4版本语音往返实测。`（`HTTP 200`，`1,257 ms`）。 |
| `/fim` | `POST /api/dsh/deepseek/fim` | 代码中间填充补全（Fill-in-the-Middle），支持前缀与后缀上下文续写。 |
| `/search`、`/fetch` | `POST /api/dsh/deepseek/search`、`/fetch` | 联网检索与网页正文抓取交互式联动；`/search` 结果选中回车可直接转交 `/fetch` 阅读正文（实测均返回 `HTTP 200`）。 |
| Prefix / JSON | `POST /api/dsh/deepseek/prefix`、`/json` | 支持对话前缀续写与严格 JSON 结构化输出（`JSON.parse` 校验通过，界面默认按键值列表展示）。 |
| Responses / Messages | `POST /api/dsh/deepseek/responses`、`/messages` | 兼容 OpenAI Responses 接口与 Anthropic Messages 接口（实测均返回 `HTTP 200`）。 |

## 架构概览

本软件包通过四层职责分离实现终端视图组件与 DeepSeek Harness 宿主服务的进程内直连：

1. **命令行引导与生命周期管理 (`src/index.tsx`)**：解析启动参数，对 `--permission-mode` 执行预设归一化（`read-only`、`workspace-write` 与 `danger-full-access`），绑定 `.volatile()` 实时偏好同步，并在 `SIGINT`、`SIGHUP` 与 `/exit` 路径上执行墙钟有界清理。
2. **进程内协议适配与扩展功能插件 (`src/dsh-adapter/`)**：在 `http://dsh.local` 上提供会话路由、设置路由、舰队状态路由、认证路由（含免隧道回调粘贴校验）、媒体存储及 DeepSeek 官方开放接口适配路由；兼容源码目录与 `dist/index.js` 双路径版本解析（`0.9.4`）。
3. **Cordis 状态存储与服务桥接 (`src/bridge/`)**：将实时会话转录流、单步词元遥测、推理思考块、工具调用卡片、权限审批、待发队列认领事件、子代理层级、团队任务写范围冲突、MCP 服务器状态与 Git 变更投影为 SolidJS 响应式状态，并以 `24 ms` 尾批合并派生视图刷新。
4. **终端界面路由、多图媒体管线与 Node.js 26 兼容垫片 (`src/upstream/`)**：包含首页、会话页、响应式侧边栏、多模态输入框、命令面板、账号中心、动态设置面板、帮助面板、更新与同步面板、`34` 套真彩色主题，以及支持 `Kitty` / `DEC Sixel`（含 `WT_SESSION` 自适应）/ 真彩半块三档协商与全链路 `fit="fit"` 原比例媒体渲染管线（`64 MB` 有界缓存）。

## 定量遥测定义与几何模型

本节定义界面展示与压测基准使用的全部定量指标，所有符号在使用前均已明确界定。

### 提示词缓存命中率与上下文窗口

设统计窗口内模型提供方上报的提示词缓存命中词元数为 $T_{\text{hit}} \ge 0$，缓存未命中写入词元数为 $T_{\text{miss}} \ge 0$（二者之和等于该窗口的输入总词元数 $T_{\text{prompt}} = T_{\text{hit}} + T_{\text{miss}}$）。当 $T_{\text{prompt}} > 0$ 时，提示词缓存命中率 $R_{\text{hit}}$（单位为百分比）定义为：

$$R_{\text{hit}} = \frac{T_{\text{hit}}}{T_{\text{hit}} + T_{\text{miss}}} \times 100\% \tag{1}$$

在连续 `34` 轮耐力压测中，累计输入总词元 $T_{\text{prompt}} = 32{,}931$，其中 $T_{\text{hit}} = 28{,}288$、$T_{\text{miss}} = 4{,}643$，代入式 `(1)` 得 $R_{\text{hit}} = \frac{28{,}288}{32{,}931} \times 100\% \approx 85.9\%$。当 $T_{\text{prompt}} = 0$ 时界面静默省略命中率，避免除零产生 `NaN`。

设当前激活模型的上下文窗口容量上限为 $T_{\max} > 0$（如 `deepseek-flash` 为 $1{,}048{,}576$ 词元），当前最新单步实际占用的上下文词元数为 $T_{\text{used}} \ge 0$，标准四舍五入函数为 $\operatorname{round}(\cdot)$。剩余可用上下文窗口容量 $T_{\text{rem}}$ 与单步窗口占用百分比 $U_{\%}$ 分别为：

$$T_{\text{rem}} = \max\left(0,\, T_{\max} - T_{\text{used}}\right) \tag{2}$$

$$U_{\%} = \min\left(100,\, \frac{1}{10}\operatorname{round}\left(\frac{1000\, T_{\text{used}}}{T_{\max}}\right)\right) \tag{3}$$

单步窗口占用仅统计最新步骤的输入、缓存与生成词元，与会话累计账单严格分离，避免多步工具调用导致上下文百分比越界超过 $100\%$。

### 原比例无裁切媒体瓦片几何关系

设图像经方向归一化后的原生像素宽高为 $W_{\text{img}} > 0$ 与 $H_{\text{img}} > 0$，预览瓦片可用区域宽高为 $W_{\text{tile}} > 0$ 与 $H_{\text{tile}} > 0$。在 `fit="fit"` 等比缩放约束下，缩放系数 $s$ 与最终显示尺寸 $(W_{\text{fit}}, H_{\text{fit}})$ 定义为：

$$s = \min\left(\frac{W_{\text{tile}}}{W_{\text{img}}},\, \frac{H_{\text{tile}}}{H_{\text{img}}}\right), \qquad W_{\text{fit}} = \operatorname{round}(s \cdot W_{\text{img}}), \qquad H_{\text{fit}} = \operatorname{round}(s \cdot H_{\text{img}}) \tag{4}$$

该约束保证 $W_{\text{fit}} \le W_{\text{tile}}$ 且 $H_{\text{fit}} \le H_{\text{tile}}$，同时维持显示宽高比等于原生宽高比，使四种纵横比样本（`16:9` `640×360`、`1:1` `400×400`、`9:16` `360×640`、`21:9` `840×360`）的四边彩色哨兵边框完整保留且零裁切。

## 安装、构建与启动

### 运行环境要求

- 支持 UTF-8 与 24 位真彩色的 Linux、macOS 或 Windows Terminal 交互式终端
- Node.js `>= 26.13.1`
- 已安装完整 DeepSeek Harness 运行时依赖

### 类型检查、构建与测试

```bash
npm run typecheck
npm run build
npm test
```

### 启动命令与常用参数

```bash
export DEEPSEEK_API_KEY="<YOUR_DEEPSEEK_API_KEY>"
dsh tui --cwd ~/my-project
```

常用参数：`--cwd <dir>` 指定工作目录、`-r, --resume <id>` 冷恢复会话、`-m, --model <spec>` 指定初始模型、`--effort <level>` 指定推理强度、`--permission-mode <preset>` 指定权限预设、`--theme-name <name>` 指定主题、`--locale <zh-CN|en-US>` 指定语言。

## v0.9.4 实测基准与验证矩阵

下表汇总 `v0.9.4` 的全量自动化回归测试、Linux 真实伪终端（`120×36` 与 `100×32` 双视口）连续 `34` 轮真密钥耐力压测与官方接口实测结果；两套延迟口径分别对应各自实测条件：

| 验证维度 | 实测条件 | 实测指标与结果 |
| :--- | :--- | :--- |
| 自动化测试套件 | `vitest run --environment node` | `20` 个测试文件，`297` 条测试用例 `100%` 通过 |
| 发送与回车延迟（全量回归套件） | 全量自动化回归压测基线 | 发送准入延迟 `P95 = 3.486 ms`，回车主线程阻塞 `0.915 ms` |
| 单会话耐力压测规模 | `120×36` Linux 伪终端真密钥直连 | 连续 `34` 轮，`19` 类交互场景全部通过 |
| 发送与回车延迟（34 轮耐力压测） | `120×36` Linux 伪终端真密钥直连 | 发送准入延迟 `P95 = 1.21 ms`，回车主线程阻塞最大 `0.012 ms` |
| 提示词缓存命中统计 | `34` 轮耐力压测累计输入 | 总输入 `32,931` tokens，缓存命中 `28,288` tokens，未命中 `4,643` tokens，累计命中率 `85.9%` |
| 渲染缓冲与内存收敛 | 高密度多步工具输出 | 峰值 `589` 部件；第 `27` 轮累积 `583` 部件时触发环形裁剪 `83` 条，卡死工具 `0` 个，常驻内存 `79.6 MiB` |
| 官方账户余额接口 | 真实密钥在线查询 | 实测返回 `HTTP 200`，总余额 `54.01 CNY`（充值余额 `54.01 CNY`，赠送余额 `0.00 CNY`） |
| 语音合成与转写往返 | `stella` 音色 WAV 样本 | TTS 合成 `197,804` 字节 WAV 音频并完成 ASR 往返转写（`HTTP 200`） |
| 多纵横比媒体预览 | `fit="fit"` 等比缩放 | `4` 种原生纵横比（`16:9`、`1:1`、`9:16`、`21:9`）四边哨兵色框 `100%` 保留，零裁切 |
| 目录与品牌卫生检查 | 全量构建与导出核验 | 全目录重复命令 `0` 项，用户可见旧品牌残留 `0` 处，宽字符破损 `0` 处，导出原始密钥前缀泄漏 `0` 处 |

## 常用交互命令速查

| 分组 | 命令与快捷键 | 功能说明 |
| :--- | :--- | :--- |
| 会话与输入操作 | `Enter` / `Shift+Enter`、`/new`、`/cd <dir>`、`/undo`、`/redo`、`/compact`、`/btw <问题>`、`/export` | 消息发送与换行、新建会话、切换目录、撤销重做、上下文压缩、非历史旁路问答与脱敏导出。 |
| 模型、账号与余额 | `/account`、`/models`、`Ctrl+T`、`/balance`、`/context`、`/usage` | 账号与 API 密钥管理（含免隧道回调粘贴）、模型与推理强度切换、实时余额查询、上下文窗口与缓存命中率统计。 |
| DeepSeek 官方接口工具箱 | `/deepseek`、`/search`、`/fetch`、`/files`、`/ocr`、`/tts`、`/asr`、`/fim` | 官方能力总入口、联网检索与网页阅读联动、云端文件操作菜单、文档文字识别、语音合成与转写、代码中间补全。 |
| 扩展、配置与视图 | `/dsh-settings`、`/plugin-update`、`/upstream-sync`、`/help`、`/images`、`/themes`、`Ctrl+P` | 18 命名空间动态设置（交互优先子字段编辑）、本地包更新检测、上游基线同步状态、四分组帮助、真彩画廊、主题热切与全局命令面板。 |
