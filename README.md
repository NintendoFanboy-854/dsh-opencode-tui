# dsh-opencode-tui

`@local/dsh-opencode-tui`（`v0.7.0`）是面向 DeepSeek Harness（`deepseek-harness`）的原生终端用户界面配置档案插件包，基于 OpenTUI（`@opentui/core` 与 `@opentui/solid`）、SolidJS 与 Cordis 插件运行时构建。插件直接运行在宿主进程内部，不依赖浏览器 DOM 或 Electron 运行时，完整覆盖居中首页与双栏会话工作区切换、流式零重挂载增量渲染、全协议键盘与鼠标滚轮对话流滚动连续性、Office 三大件（Word、Excel、PowerPoint）与 PDF 双引擎生成转换重算及终端内联预览、终端原生 `<image>` 图像协议自动协商与全屏图像预览、剩余上下文窗口容量与构成拆解回退计量、全会话性能遥测、计划审阅与多轮自主目标编排、子代理只读检视与多代理协作团队看板、可编程工具调用（Programmatic Tool Calling，简称 PTC）工作流监控、MCP 服务与资源调用、定时任务实时投递、插件市场自定义源检索安装、内存态实时设置热更新、分步式本地与远程 SSH 官方账号登录、OSC-52 剪贴板复制、SQLite 中文全文检索、包容式轮次精确分支、机密脱敏导出、DeepSeek v3 归档校验导入、评价徽章持久化以及会话级持久终端。

## 运行环境与依赖要求

| 依赖项 | 版本或环境要求 | 约束来源与运行期行为 |
| --- | --- | --- |
| Node.js | `>= 26.13.1` | 需支持原生 ESM、`node:ffi` 与 TypeScript 类型剥离运行 |
| pnpm | `11.x` | 用于安装依赖与执行构建脚本 |
| DeepSeek Harness | `>= 0.3.0-rc.0 < 0.4.0` | 提供 Cordis 宿主服务、会话存储、认证、沙箱终端、文档引擎与工具系统 |
| 终端环境 | 交互式终端流（TTY），推荐支持 24 位真彩色、Kitty CSI-u 键盘协议、Kitty/Sixel 图形协议与 OSC-52 剪贴板 | 标准输入或标准输出非交互式终端流时，向标准错误流输出单行诊断并以状态码 `1` 退出 |

## 安装与构建

在包根目录安装依赖并执行类型检查与产物构建：

```bash
pnpm install
pnpm run typecheck
pnpm run build
```

执行完整自动化测试套件（共 11 个测试文件、153 项测试用例）：

```bash
pnpm run test
```

## 配置档案补丁挂载与启动方式

插件通过包根目录的 `cordis.patch.yml` 声明配置档案挂载补丁，叠加在 `@deepseek-ai/dsh-base` 基础配置之上，向宿主装配本地回环回调服务（`127.0.0.1`）、客户端连接、工作区管理、沙箱读写策略（`sandbox-policy`）、惰性持久化索引会话检索（`session-query-sqlite` 的 `dshHomePath('cache', 'session-query.sqlite')` 与 `openAt: "first-search"`）、账号认证、多提供商凭证与连接器账号、设置控制器、插件管理与插件市场（`@deepseek-ai/dsh-plugin-market` 及市场工具，随 `profileContext` 自动激活）、MCP 服务管理与账号授权、Cordis 宿主自省工具（`tool-cordis`）、交互式多选提问（`user-questions`）、本地与交付物文件引用及展示工具（`present`）、客户端请求时区上下文（`time-context`）、会话统计与轮次大纲、会话日志导出、DeepSeek 聊天归档导入、工作区差异、定时任务与调度工具、消息反馈（`maxNoteBytes: 8192`）、Office 文档转换重算光栅化套件（`office-kit`、`tool-document`、`skill-office`）、持久终端与沙箱 Bash 执行器等全部非浏览器宿主模块，并注册 `@local/dsh-opencode-tui` 入口插件。

构建完成后，将本包注册到 `tui` 配置档案：

```bash
dsh plugin --profile tui add /path/to/dsh-opencode-tui
```

注册完成后，执行 `dsh tui`（等价于 `dsh --profile tui`）即可启动终端界面。

## 命令行参数与环境变量

启动时支持以下命令行参数（可与初始提示词组合使用）：

| 命令行参数 | 参数类型 | 取值范围或可选值 | 功能说明 |
| --- | --- | --- | --- |
| `-r, --resume <id>` | 字符串 | 非空会话编号 | 恢复指定会话编号的历史对话，自动回放消息记录、压缩检查点横幅、消息反馈徽章、持久化工作区变更列表及已解锁的文档工具集 |
| `-v, --version` | 布尔标志 | 无参数 | 向标准输出打印当前版本号 `0.7.0` 并以状态码 `0` 退出 |
| `--cwd <dir>` | 字符串 | 本地目录路径 | 指定会话工作目录并同步沙箱读写根目录与终端执行目录，默认使用当前启动目录 |
| `--theme-name <name>` | 字符串 | `opencode`、`tokyonight`、`catppuccin`、`dracula`、`gruvbox`、`nord` | 指定启动时使用的内置主题色板名称 |
| `--theme <modeOrName>` | 字符串 | `dark`、`light`，或未传 `--theme-name` 时直接传入上述 6 套内置主题名称 | 指定明暗配色模式，或快捷指定内置主题色板名称 |
| `-m, --model <spec>` | 字符串 | `<model>` 或 `<provider>/<model>` | 指定初始模型标识或提供商与模型组合标识 |
| `--effort <level>` | 字符串 | 目标模型支持的推理强度档位（如 `low`、`medium`、`high`） | 指定启动时的初始模型推理强度档位 |
| `--permission-mode <preset>` | 字符串 | `read-only`、`workspace-write`、`danger-full-access` | 指定启动时的初始沙箱与工具审批权限预设 |
| `--locale <locale>` | 字符串 | `zh-CN`、`en-US` | 指定界面显示语言 |
| `--port <port>` | 整数 | `0` 至 `65535` | 指定本地回环 OAuth 回调监听端口；`0` 表示由操作系统分配临时端口 |
| `[prompt...]` | 位置参数（字符串数组） | 任意非空文本片段 | 启动就绪后自动合并提交的初始用户提示词（支持以 `/office` 或工作区自定义技能斜杠前缀开头） |

环境变量支持：

| 环境变量 | 数据类型 | 取值范围 | 功能说明 |
| --- | --- | --- | --- |
| `DSH_TUI_PORT` | 整数 | `0` 至 `65535` | 未显式传入 `--port` 时，由 `cordis.patch.yml` 读取该变量作为本地回环回调监听端口；仍未设置时继续读取 `callbackPort` 插件配置，最终默认使用 `0` |
| `DSH_PERMISSION_MODE` | 字符串 | `read-only`、`workspace-write`、`danger-full-access` | 为 `cordis.patch.yml` 中的 `sandbox-policy` 提供默认初始沙箱模式（未设置时默认 `workspace-write`） |

命令行启动示例：

```bash
dsh tui --cwd ./my-project --port 18923 --theme tokyonight -m deepseek-official/deepseek-reasoner --effort medium --permission-mode workspace-write --locale zh-CN "检查当前仓库的测试覆盖情况"
```

## 插件配置项与实时热更新

可在 Cordis 配置文件或内置实时配置面板（`Ctrl+X s` 切至设置分栏，或执行 `/settings`）中管理以下全部 10 项插件配置参数。其中 9 项界面与交互行为字段均声明为 `.volatile()` 动态热更新字段，修改后通过 `settings/document-updated` 与 `loader/volatile-update` 事件直接在内存桥接层即时生效，不触发终端渲染器重建或会话中断；仅 `callbackPort` 为启动期回环监听端口配置，与 `cordis.patch.yml` 中 `webserver` 服务的端口解析逻辑保持同步：

| 配置字段 | 数据类型 | 默认值 | 热更新属性 | 取值范围与可选值 | 作用说明 |
| --- | --- | --- | --- | --- | --- |
| `themeName` | 枚举字符串 | `opencode` | `.volatile()` 实时生效 | `opencode`、`tokyonight`、`catppuccin`、`dracula`、`gruvbox`、`nord` | 内置配色主题色板名称 |
| `theme` | 枚举字符串 | `dark` | `.volatile()` 实时生效 | `dark`、`light` | 当前主题的深色或浅色显示模式 |
| `locale` | 枚举字符串 | `zh-CN` | `.volatile()` 实时生效 | `zh-CN`、`en-US` | 界面显示语言与状态枚举本地化语种 |
| `sidebarMinColumns` | 自然数 | `120` | `.volatile()` 实时生效 | `>= 60` 的整数 | 会话视图下自动展开右侧状态栏所需的最小终端列宽 |
| `callbackPort` | 自然数 | `0` | 启动期生效 | `0` 至 `65535` 的整数 | 本地回环 OAuth 回调监听端口；`1` 至 `65535` 为固定端口，`0` 表示由操作系统分配临时端口 |
| `defaultSubmitMode` | 枚举字符串 | `followup` | `.volatile()` 实时生效 | `followup`、`steer` | 底部输入框的默认消息投递模式（排队跟进或实时引导） |
| `defaultCollaborationMode` | 枚举字符串 | `followup` | `.volatile()` 实时生效 | `followup`、`steer`、`plan` | 会话初始三态协作模式（跟进、引导或计划模式） |
| `maxTranscriptItems` | 自然数 | `500` | `.volatile()` 实时生效 | `>= 20` 的整数 | 响应式状态中保留的最大对话与工具展示条目数 |
| `leaderTimeoutMs` | 自然数 | `1500` | `.volatile()` 实时生效 | `>= 200` 的整数 | 按下 `Ctrl+X` 前导键后等待下一按键的超时毫秒数 |
| `showReasoning` | 布尔值 | `true` | `.volatile()` 实时生效 | `true`、`false` | 是否默认在对话流中展开显示模型推理思考过程块 |

## 核心功能与使用指南

### 居中首页视图、双栏会话工作区与工具卡片分级

- **无密钥冷启动与居中首页（`Home`）**：未登录官方账号且未配置第三方 API 密钥时，应用直接进入无阻塞弹窗的居中首页。当会话尚无消息、终端命令输出与待处理确认项时，界面呈现居中 4 行半块像素字标、最大宽度 `75` 列的居中输入框以及单行底栏（左侧展示当前工作区路径，右侧展示 `/login` 登录提示与 `v0.7.0` 版本号，不渲染右侧边栏），首帧即可直接输入。
- **活跃会话工作区（`Session`）**：提交首条消息、执行 `!command` 终端命令或收到审批与提问请求后，界面自动切换至会话视图。每条用户消息自动附加宿主时区标识 `clientTimeZone`，使 `time-context` 服务向模型注入准确本地时区。当终端列宽达到 `sidebarMinColumns`（默认 `120` 列，`>= 150` 列自动扩展至 `44` 列宽）且未手动收起边栏时，右侧常驻会话标题、已用与剩余上下文容量及底部工作区路径，并按需展示目标、待办、子代理与团队协作、MCP 状态、交付物、变更文件与账号提示分区。
- **单行内联工具行、探索折叠组与独立富卡片**：连续只读探索工具（`read`、`grep`、`glob`）自动聚合为可点击展开的摘要行；技能加载（`⚙ Skill`）与文档光栅化渲染（`◈ Render`）始终独立呈现，不被探索折叠组吞并；文件差异（`diff`）、沙箱终端执行（`terminal`）、持久会话命令（`!command`）、嵌套可编程工具派发（`tool/ptc-dispatch`）以及报错工具结果则以带左侧 1 列语义色条 `┃` 的面板块呈现。

### 流式零重挂载渲染与全场景对话流滚动连续性

- **流式增量就地更新与零节点重建**：在模型流式输出思考增量、正文增量与工具参数增量期间，状态桥接层对单条消息属性执行细粒度就地更新，严格保持已有消息与当前流式消息的 Solid 存储代理引用及 OpenTUI 渲染树节点恒等，不触发兄弟节点卸载重挂载；当未提交队列消息被批量丢弃导致列表快速收缩、收到省略结束原因的轮次结束事件或后续轮次重新增长时，列表全程保持零空洞连续索引。
- **阅读位置锚定与动态布局防锁死**：当用户向上翻页脱离底部粘滞跟随态（`stickyScroll = false`）时，后台继续到达的流式令牌、折叠或展开单个推理块与只读工具组、触发超长终端输出 `spill-local` 落盘截断，或发生 `SIGWINCH` 终端窗口尺寸缩放，均自动钳位并保持当前阅读偏移 `scrollTop`，不强制跳回底部且不产生滚动锁死。
- **输入框常驻焦点下的全协议滚动矩阵**：底部输入框常驻编辑焦点期间，对话流同时响应 Kitty CSI-u 键盘协议、传统 ANSI 转义序列与 SGR 鼠标滚轮事件：
  - **无草稿依赖全局翻页**：无补全浮层时，`PageUp` / `PageDown` 执行整页上下滚动，`Shift+Up` / `Shift+Down` 与 `Alt+Up` / `Alt+Down` 按 `3` 行步进滚动，`Ctrl+Home` / `Ctrl+End` 跳至对话顶部或跳回底部并恢复粘滞跟随；即使输入框内存在未发送草稿，或输入框上方正展开工具权限审批、多选提问内联抽屉，上述翻页键依然直接滚动对话流（当展开多页计划审阅内联抽屉时，翻页键优先滚动计划审阅正文）。
  - **空草稿快捷翻页与智能复用**：当输入框无草稿且无内联确认抽屉时，`Ctrl+U` 半页上翻，`Ctrl+B` / `Ctrl+F` 整页上下翻，`Home` / `End` 首尾跳转；若当前已向上滚动离开底部，按 `Ctrl+D` 会执行半页向下翻页直至触底（仅在已处于底部时按 `Ctrl+D` 才触发安全退出）；当输入历史为空时，`Up` / `Down` 方向键自动回退为按 `3` 行滚动对话流。
  - **鼠标滚轮精确命中**：在对话流视口区域滚动鼠标滚轮按 `3` 行步进平滑滚动，向上滚动立即解除底部粘滞跟随，滚回最底部自动恢复粘滞跟随。

### Office 文档套件（Word / Excel / PowerPoint）、PDF 双引擎与自定义技能工作流

插件在 `cordis.patch.yml` 中内置装配 `@deepseek-ai/dsh-office-kit`、`@deepseek-ai/dsh-tool-document` 与 `@deepseek-ai/dsh-skill-office`（配置 `pythonEnvironment: 'user'`），并在启动与启动子进程时自动净化外部遗留的 shell 环境注入变量，同时将 `MPLCONFIGDIR`、`XDG_CACHE_HOME` 与 `XDG_CONFIG_HOME` 绑定至可写目录，确保在 `bwrap` 工作区读写沙箱下执行 Python `matplotlib`、`python-docx`、`openpyxl`、`python-pptx`、`reportlab` 以及 LibreOffice 和 Poppler 时无只读缓存目录冲突：

- **Office 三大件与 PDF 全链路生成、重算、转换与逐页光栅化**：
  - **Word 文档（`.doc`、`.docx`、`.odt`、`.txt`）**：支持中英双语混排、表格与图表嵌入生成，通过 `document_convert` 在 `.docx`、`.odt`、`.pdf` 与 `.txt` 之间互转，并通过 `document_render` 按页码（如 `pages: [1]`）渲染高清页面图像供模型与用户在终端直接审阅版式。
  - **Excel 电子表格（`.xls`、`.xlsx`、`.ods`、`.csv`）**：支持编写含 `SUM`、`IF` 及跨表引用的公式工作簿，通过 `document_recalculate` 调用无头 LibreOffice 重算全部公式并输出写入缓存计算结果的 `.xlsx` 或 `.ods` 文件，通过 `document_convert` 按指定工作表（如 `sheet: 'Summary'`）导出 `.csv`，并通过 `document_render` 按工作表及 `A1` 单元格区间（如 `sheet: 'Summary', range: 'A1:C5'`）渲染局部表格图像。
  - **PowerPoint 演示文稿（`.ppt`、`.pptx`、`.odp`）**：支持多页幻灯片、中文字体与数据图表混排生成，通过 `document_convert` 转换 `.odp` 或 `.pdf`，并通过 `document_render` 指定 `pages` 批量渲染各页幻灯片缩略图进行视觉版面校验。
  - **PDF 文档（`.pdf`）**：`document_render` 同时支持 `renderer: 'poppler'`（基于 `pdftoppm`）与 `renderer: 'libreoffice'` 双光栅化渲染后端，按页输出标准 PNG 图像块。
  - **沙箱临时产物回写与交付物登记**：`document_convert` 与 `document_recalculate` 输出至 `office-kit` 缓存目录的产物可复制回当前工作区（无论工作区是否为 Git 仓库，均严格锚定 `--cwd` 指定目录，不向上攀爬父目录），并通过 `present` 工具登记至轮次末尾的交付物卡片。
- **`/office` 与工作区 `.dsh/skills` 斜杠直调及会话恢复**：
  - 支持直接提交 `/office <任务说明>` 或工作区 `.dsh/skills/<技能名>/SKILL.md` 中声明为 `user-invocable: true` 的自定义技能斜杠指令（同时自动加载工作区 `AGENTS.md` 规范）；输入框 `/` 自动补全列表为技能项显示 `[skill]` 标记，并在对话流插入已加载技能提示条。声明为 `user-invocable: false` 的仅模型内部技能会拦截用户斜杠直接调用，并在技能面板（`/skills`）中标注为仅模型可用。
  - 以 `/office` 提交提示词时，桥接层在第 1 步模型请求发出前即同步挂载 `document_render`、`document_convert` 与 `document_recalculate` 工具定义；会话中一旦记录过 `office` 技能加载结果，无论在第 2 步前中断后执行 `--resume` 冷恢复，还是在技能加载事件序号处执行 `/fork` 分支，新会话均立即恢复上述全部三项文档工具。

### 终端图形协议自动协商与多模态附件交互

插件集成 `@opentui/core` 原生 `<image protocol="auto" fit="fit" />` 渲染组件，结合环境变量与渲染器运行时能力报告自动协商终端图像协议：

| 协商优先级 | 协议标识与界面标签 | 典型支持终端或场景 | 渲染机制说明 |
| --- | --- | --- | --- |
| 1 | `kitty`（`Kitty Graphics`） | Kitty、Ghostty、WezTerm（直连非 `tmux` 会话） | 发送 Kitty 图形协议序列，以原生像素分辨率绘制图像 |
| 2 | `sixel`（`Sixel`） | iTerm2、Foot、支持 Sixel 的 `xterm`（直连非 `tmux` 会话） | 发送 Sixel 位图流，在字符网格区域内绘制高清位图 |
| 3 | `blocks`（`Half-block 24-bit`） | 任意真彩色本地终端、远程 SSH 终端、`tmux` 与 GNU `screen` 多路复用会话 | 使用 24 位真彩色前景与背景色驱动 Unicode 半块与象限字符（`▀`、`▄` 等）渲染兼容缩略图，避免多路复用器吞没图形转义序列 |

多模态附件与预览交互包括：

- **可读页表标签配对、内联缩略图与压缩卸载联动**：`document_render` 及其他工具返回的图像内容块会自动与相邻文本描述配对提取可读标题（如 `Page 1`、`Sheet "Summary" A1:C5`，不裸露内部哈希标识），并在 `◈ Render` 卡片下方渲染可点击缩略图；当历史轮次触发宿主 `image/offload` 图像压缩卸载事件后，对应缩略图立即释放二进制缓冲并降级为 `[图像已卸载]` 文本占位，若全屏图像预览弹窗正处于打开状态，也会实时剔除已卸载条目并在最后一张图像卸载后自动关闭弹窗。
- **输入框 `@file` / `@image` 暂存栏与角括号链接归一化**：在输入框输入 `@` 从补全浮层选择文件，或手动输入 `@report.docx `、`@chart.png ` 等带尾随空格的文件引用后经防抖自动解析，输入框上方即显现待发送图像与 Office/PDF 文件附件条（支持点击 `[×]` 移除）；Markdown 正文中的含空格角括号本地文件与图像路径（如 `[演示稿](</workspace/Q4 Reports/Executive Review.pptx>)`）自动编码归一化为无尖括号残留的标准 `file://` 链接。
- **全屏终端图像预览弹窗（`Ctrl+X i` 或 `/images`）**：点击对话流或工具卡片中的任意有效图像缩略图、按 `Ctrl+X i` 或执行 `/images`，即可在全屏弹窗中放大检视当前会话内全部未卸载图像，支持 `Left` / `Right` 切换、按 `c` 通过 OSC-52 复制路径（无图形界面的非交互式无头终端下自动拦截 `wl-copy` / `xclip` 子进程派生并给出明确提示）、按 `o` 调用系统默认程序打开原文件、按 `Esc` 关闭，且弹窗背景调暗完整保留底层双宽中文字符。

### 剩余上下文窗口、令牌构成拆解与全会话遥测公式

插件聚合宿主 `tokenMeter` 服务与会话投影中的上下文压力、构成拆解、累计令牌用量及全会话统计数据，在单栏底栏（终端列宽 `>= 88` 列时）、双栏右侧状态栏以及状态与上下文概览弹窗（`Ctrl+X u`、`/context`、`/stats` 或 `/status`）中实时呈现剩余上下文窗口与会话性能指标，且在宿主未提供真实计费金额时不伪造美元开销。

为消除取整与区间钳位歧义，本节公式统一使用非负实数四舍五入函数 $\operatorname{round}(x)$ 与闭区间钳位函数 $\operatorname{clamp}(x, a, b)$：

$$\operatorname{round}(x) = \lfloor x + 0.5 \rfloor \quad (x \ge 0), \qquad \operatorname{clamp}(x, a, b) = \min\bigl(b,\; \max(a, x)\bigr)$$

设会话投影给出的下一轮预计上下文总令牌数为 $T_{\text{proj}}$，实时压力计量给出的当前上下文压力令牌数为 $T_{\text{press}}$，会话总量测量给出的总令牌数为 $T_{\text{meas}}$；设累计令牌统计记录的未缓存输入令牌数为 $U_{\text{in}}$，缓存命中读取令牌数为 $U_{\text{read}}$，缓存写入令牌数为 $U_{\text{write}}$，累计输出令牌数为 $U_{\text{out}}$（缺省项在求和时取 $0$）。累计提示词输入总量 $U_{\text{prompt}}$ 与累计使用量之和 $U_{\text{sum}}$ 定义为：

$$U_{\text{prompt}} = U_{\text{in}} + U_{\text{read}} + U_{\text{write}}, \qquad U_{\text{sum}} = \begin{cases} U_{\text{prompt}} + U_{\text{out}}, & \text{未缓存输入令牌字段已定义} \\[4pt] U_{\text{out}}, & \text{未缓存输入令牌字段缺省} \end{cases}$$

当宿主既未挂载实时计量服务、也尚未产生累计令牌统计时，回退令牌数 $T_{\text{est}}$ 取当前活跃对话流中全部已记录令牌用量的已完成助手消息集合 $M_{\text{assistant}}$ 内单条消息总令牌数 $T_m$（优先取消息元数据显式记录的总令牌数，未单独给出总计时取该消息输入、输出、缓存读取与缓存写入令牌数之和）的最大值：

$$T_{\text{est}} = \max\bigl(\{0\} \cup \{T_m \mid m \in M_{\text{assistant}}\}\bigr)$$

在尚无任何助手消息报告令牌用量前（$M_{\text{assistant}} = \emptyset$），$T_{\text{est}} = 0$。

设会话投影 `contextBreakdown` 返回的三项非负上下文构成令牌数分别为系统提示词令牌数 $B_{\text{sys}}$、工具定义令牌数 $B_{\text{tools}}$ 与会话消息令牌数 $B_{\text{msg}}$。当这三项构成字段均已定义时，记其非负构成拆解总和为 $B_{\text{sum}}$；当构成拆解元数据缺省时，令 $B_{\text{sum}} = 0$：

$$B_{\text{sum}} = \begin{cases} \max\bigl(0,\; B_{\text{sys}} + B_{\text{tools}} + B_{\text{msg}}\bigr), & B_{\text{sys}},\, B_{\text{tools}},\, B_{\text{msg}} \;\text{均已定义} \\[4pt] 0, & \text{构成拆解元数据缺省} \end{cases}$$

对于上游计量项 $T_{\text{proj}}$、$T_{\text{press}}$ 与 $T_{\text{meas}}$，只要宿主返回了有限数值（包含数值 $0$），即视为已定义（$\neq \text{undefined}$）；仅当该项缺省（$= \text{undefined}$）时才继续匹配下一优先级分支，而累计使用量分支要求严格正值 $U_{\text{sum}} > 0$。各分支同时确定当前压力计算模式（`projected` 预测模式、`measured` 实测模式、`usage` 累计用量模式），原始候选令牌数 $T_{\text{raw}}$ 定义为：

$$T_{\text{raw}} = \begin{cases} T_{\text{proj}}, & T_{\text{proj}} \neq \text{undefined}\text{（含 } 0\text{，对应 }\texttt{projected}\text{ 预测模式）} \\[4pt] T_{\text{press}}, & T_{\text{proj}} = \text{undefined} \;\text{且}\; T_{\text{press}} \neq \text{undefined}\text{（含 } 0\text{，对应 }\texttt{measured}\text{ 实测模式）} \\[4pt] T_{\text{meas}}, & T_{\text{proj}} = \text{undefined},\; T_{\text{press}} = \text{undefined} \;\text{且}\; T_{\text{meas}} \neq \text{undefined}\text{（含 } 0\text{，对应 }\texttt{measured}\text{ 实测模式）} \\[4pt] U_{\text{sum}}, & T_{\text{proj}}, T_{\text{press}}, T_{\text{meas}} \;\text{均未定义且}\; U_{\text{sum}} > 0\text{（对应 }\texttt{usage}\text{ 累计用量模式）} \\[4pt] T_{\text{est}}, & T_{\text{proj}}, T_{\text{press}}, T_{\text{meas}} \;\text{均未定义且}\; U_{\text{sum}} \le 0\text{（对应 }\texttt{usage}\text{ 累计用量模式）} \end{cases}$$

记 $T_{\text{raw}}$ 向下取整并钳位至非负整数后的基础已用令牌数为 $T_{\text{base}}$。当会话刚完成 `/compact` 上下文压缩、上游压力计量暂报 $T_{\text{base}} = 0$ 而构成拆解已给出严格正值 $B_{\text{sum}} > 0$ 时，当前有效已用令牌数 $T_{\text{used}}$ 自动回退采用 $B_{\text{sum}}$，避免压缩后上下文占用误显示为零：

$$T_{\text{base}} = \max\bigl(0,\; \lfloor T_{\text{raw}} \rfloor\bigr), \qquad T_{\text{used}} = \begin{cases} B_{\text{sum}}, & T_{\text{base}} = 0 \;\text{且}\; B_{\text{sum}} > 0 \\[4pt] T_{\text{base}}, & \text{其他情况} \end{cases}$$

模型上下文窗口上限 $W$ 严格取自宿主实时计量器、会话压力投影或宿主模型目录与元数据解析接口（`modelController.catalog` 与 `llm.resolveModelInfo`）返回的显式正数窗口上限（百万级上下文窗口按两位小数紧凑格式化，如 `1.04M / 1.05M`）；若宿主未返回显式窗口元数据，则统一保持 $W = \text{undefined}$，不硬编码或伪造兜底窗口上限。已用百分比 $P_{\text{used}}$（保留 1 位小数）、剩余可用令牌数 $T_{\text{rem}}$ 与剩余百分比 $P_{\text{rem}}$（保留 1 位小数）按如下分段公式计算：

$$P_{\text{used}} = \begin{cases} \min\left(100,\; \dfrac{\operatorname{round}\bigl((T_{\text{used}} / W) \times 1000\bigr)}{10}\right), & W \neq \text{undefined} \;\text{且}\; W > 0 \\[8pt] 0, & W = \text{undefined} \end{cases}$$

$$T_{\text{rem}} = \begin{cases} \max(0,\; W - T_{\text{used}}), & W \neq \text{undefined} \;\text{且}\; W > 0 \\[6pt] \text{undefined}, & W = \text{undefined} \end{cases}, \qquad P_{\text{rem}} = \begin{cases} \max\left(0,\; \dfrac{\operatorname{round}\bigl((100 - P_{\text{used}}) \times 10\bigr)}{10}\right), & W \neq \text{undefined} \;\text{且}\; W > 0 \\[8pt] \text{undefined}, & W = \text{undefined} \end{cases}$$

单栏底栏（终端列宽 $\ge 88$ 列时）、双栏右侧状态栏与状态概览弹窗在渲染紧凑摘要时，统一将已用百分比与剩余百分比取整钳位至整数 $\hat{P}$ 与 $\hat{P}_{\text{rem}}$（当 $W$ 未定义时仅显示已用令牌数与 `0%`，省略剩余容量后缀）：

$$\hat{P} = \operatorname{clamp}\bigl(\operatorname{round}(P_{\text{used}}),\; 0,\; 100\bigr), \qquad \hat{P}_{\text{rem}} = \operatorname{clamp}\bigl(\operatorname{round}(P_{\text{rem}}),\; 0,\; 100\bigr) \quad (W > 0)$$

状态与上下文概览弹窗中的 16 格容量进度条由 $G$ 个实心格 `█` 与 $16 - G$ 个空心格 `░` 组成，填充格数 $G$ 与基于整数百分比 $\hat{P}$ 的三档状态配色 $C_{\text{bar}}(\hat{P})$ 定义为：

$$G = \operatorname{clamp}\left(\operatorname{round}\left(\frac{\hat{P}}{100} \times 16\right),\; 0,\; 16\right)$$

$$C_{\text{bar}}(\hat{P}) = \begin{cases} \text{绿色（正常态）}, & 0 \le \hat{P} < 75 \\[4pt] \text{琥珀色（警示态）}, & 75 \le \hat{P} < 90 \\[4pt] \text{红色（高负载告警态）}, & 90 \le \hat{P} \le 100 \end{cases}$$

进度条下方按需分项展示前文定义的系统提示词令牌数 $B_{\text{sys}}$、工具定义令牌数 $B_{\text{tools}}$ 与会话消息令牌数 $B_{\text{msg}}$。

提示词缓存命中率 $P_{\text{cache}}$（保留 1 位小数，概览弹窗展示时按 $\operatorname{round}(P_{\text{cache}})$ 取整；当 $U_{\text{prompt}} = 0$ 时未定义并省略命中率百分比段）定义为：

$$P_{\text{cache}} = \begin{cases} \dfrac{\operatorname{round}\bigl((U_{\text{read}} / U_{\text{prompt}}) \times 1000\bigr)}{10}, & U_{\text{prompt}} > 0 \\[8pt] \text{undefined}, & U_{\text{prompt}} = 0 \end{cases}$$

设全会话统计记录的总轮次数为 $N_{\text{turns}}$、总执行步数为 $N_{\text{steps}}$、模型推理累计耗时（毫秒）为 $L_{\text{llm}}$、工具执行累计耗时（毫秒）为 $L_{\text{tool}}$、首字延迟样本总耗时（毫秒）为 $L_{\text{ttft}}$、有效首字样本步数为 $N_{\text{ttft}}$、解码阶段总耗时（毫秒）为 $L_{\text{dec}}$、解码输出总令牌数为 $D_{\text{tok}}$。平均首字延迟 $\overline{\text{TTFT}}$（整数毫秒）、平均解码吞吐率 $R_{\text{dec}}$（单位 `tok/s`，保留 1 位小数）以及换算为秒并保留 1 位小数的模型累计耗时 $S_{\text{llm}}$ 与工具累计耗时 $S_{\text{tool}}$ 定义为：

$$\overline{\text{TTFT}} = \begin{cases} \operatorname{round}\left(\dfrac{L_{\text{ttft}}}{N_{\text{ttft}}}\right), & N_{\text{ttft}} > 0 \\[8pt] \text{undefined}, & N_{\text{ttft}} = 0 \end{cases}, \qquad R_{\text{dec}} = \begin{cases} \dfrac{\operatorname{round}\left(\dfrac{D_{\text{tok}}}{L_{\text{dec}} / 1000} \times 10\right)}{10}, & L_{\text{dec}} > 0 \;\text{且}\; D_{\text{tok}} > 0 \\[10pt] \text{undefined}, & L_{\text{dec}} = 0 \;\text{或}\; D_{\text{tok}} = 0 \end{cases}$$

$$S_{\text{llm}} = \frac{\operatorname{round}\bigl((L_{\text{llm}} / 1000) \times 10\bigr)}{10}, \qquad S_{\text{tool}} = \frac{\operatorname{round}\bigl((L_{\text{tool}} / 1000) \times 10\bigr)}{10}$$

当 $N_{\text{ttft}} = 0$ 时界面省略首字延迟段，当 $L_{\text{dec}} = 0$ 或 $D_{\text{tok}} = 0$ 时省略解码吞吐率段，避免零分母运算。

### 分步引导式本地与远程 SSH 官方账号登录及连接器管理

执行 `/login`、`/account` 或按 `Ctrl+X a` 打开账号与凭证中心。面板自动识别本地终端与远程 SSH 终端，全程以可读中文状态引导认证，并提供第三方连接器与 API 密钥管理：

- **本地终端两步引导登录**：自动在授权地址附加与当前明暗配色匹配的 `theme=dark` 或 `theme=light` 参数并拉起系统默认浏览器（未自动弹出时可按 `c` 复制按列宽无损分行的完整授权链接）；网页确认后自动回跳本地回环端口并初始化默认模型。
- **远程 SSH 三步免隧道引导登录（推荐）**：无需断开或重连 SSH 会话。`第 1 步` 按 `c`（或 `Ctrl+Y`）通过 OSC-52 转义序列（`TMUX` 下自动包裹 DCS 透传序列）复制完整授权链接并在本地浏览器打开；`第 2 步` 在网页点击确认后，即使本地浏览器显示无法访问此网站（`ERR_CONNECTION_REFUSED`），地址栏依然包含有效的 `code` 与 `state`，直接从地址栏复制回调地址（兼容浏览器省略 `http://` 前缀的 `127.0.0.1:<端口>/oauth/callback?...`、`localhost:<端口>/...`、`[::1]:<端口>/...` 或裸路径 `/oauth/callback?...`）；`第 3 步` 直接粘贴至账号中心面板或主界面底部输入框并按 `Enter`，即可由回环中继器保留预期 `Host` 头完成令牌交换。
- **远程 SSH 端口转发自动回跳（`ssh -L` 进阶方式）**：通过 `dsh tui --port <port>` 或 `DSH_TUI_PORT` 固定宿主监听端口，或在账号中心按 `f` 切换转发端口（系统会自动取消旧端口的挂起登录会话并重新签发匹配新端口的授权链接），按 `t` 一键复制单行完整的 `ssh -L <转发端口>:127.0.0.1:<宿主监听端口> <user@host>` 隧道命令，在本地终端建连后即可实现浏览器确认后自动回跳。
- **严格回环源防 SSRF 校验、密钥即时刷新与连接器操作**：回调中继器严格限制目标为本地 `ctx.webServer` 回环服务，仅接受明文回环地址（`127.0.0.1`、`localhost` 或 `[::1]`）、精确 `/oauth/callback` 路径及非空单值 `code` 与 `state`（或 `error`），拦截 `https:`、外部域名、认证凭据段与路径穿越且发起 `0` 次外部网络请求。按 `k` 切至 `API 密钥` 分栏（或执行 `/apikey`）保存有效 `DEEPSEEK_API_KEY` 后，系统立即清除历史粘滞报错并动态刷新会话可用工具列表以激活 `web_search`；切至连接器分栏后，支持按 `Enter` 启动连接器授权操作、按 `x` 取消进行中的连接操作。

### 计划审阅、自主目标、子代理检视、团队看板、PTC 工作流、MCP 与会话全生命周期

- **计划审阅、多轮自主目标、待办保留与权限策略注入**：执行 `/plan` 或按 `Shift+Tab` 切入计划模式后，模型调用 `exit_plan_mode` 会在输入框上方展开可滚动的计划审阅内联确认抽屉；当会话存在进行中、已暂停、已受阻（`blocked`）或处于激活但解除武装（`disarmed`）的目标（`/goal`）时，输入框上方目标状态栏与任务面板目标分栏均支持一键发送恢复（`resume`）或暂停（`pause`）指令，并在跨轮自动推进时插入目标轮次分隔条；`todo_write` 写入的待办事项在后续未调用待办工具的对话轮次中持久保留；执行 `/permission <预设>` 切换权限预设时，同步通过宿主 `approval.setPolicy` 向模型注入可见的 `<user-approval>` 权限策略变更通知。
- **子代理只读检视、协作团队写入范围告警与代理预设锁定**：支持 `subagent` 派生与 `subagent_fork` 分支子代理，准确映射子代理取消与失败终态及可持续（`continuable`）本地化状态；点击右侧边栏子代理标题或执行 `/tasks` 切至子代理分栏后，按 `s` 可实时发送 `steer` 引导、按 `x` 中断运行、按 `Enter` 进入只读子代理会话检视模式（顶部显示返回横幅，直接查看子代理完整对话流，按 `Esc` 即可无损切回父会话且 `0` 次销毁父会话代理句柄）。执行 `/team on` 或 `/team off` 可动态挂载或卸载 `team_task_create`、`team_task_list`、`team_task_update` 工具，并在 `/team` 协作看板中展示 `[ready]` 就绪标记与 `writeScopeWarnings` 写入路径重叠告警。当宿主挂载 `agentPresets` 服务时，支持在首轮对话开始前通过 `/preset <名称>` 切换预设，首轮提交后自动锁定并拦截非法预设名称。
- **PTC 工作流会话隔离、MCP 服务授权、回环网页抓取与定时任务**：严格按会话归属隔离非当前前台会话的后台 PTC `workflow` 事件，在 `/jobs` 与 `/ptc` 视图中自动合并同名工作流后台作业，支持按 `x` 终止运行中的工作流并在对话流渲染嵌套 `tool/ptc-dispatch` 工具卡片。全面支持 `stdio` 与 `streamable-http` MCP 服务的工具调用（`mcp__<server>__*`）及资源读取（`list_mcp_resources`、`list_mcp_resource_templates`、`read_mcp_resource`）；在 `/mcp` 面板支持按 `r` 重启服务、按 `a` / `x` / `o` 启停或登出 MCP OAuth 授权、按 `c` 跳转插件配置。支持本地回环与外部 `web_fetch` 抓取、`cordis_inspect` 运行时自省，以及 `schedule_create` 定时任务实时触发投递与管理（`/schedule`）。
- **插件市场自定义源、内置斜杠命令与模型检索预填**：打开 `/market` 插件市场分栏仅触发单次初始检索（零重复轮询），清晰展示不可达索引告警，支持按 `u` 在线修改市场索引地址列表，并在按 `Enter` 安装扩展包时将条目声明的自定义 `registry` 仓库源完整透传给插件管理器；`/settings` 实时设置分栏自动将含配置 Schema 的插件排列在无配置项插件之前。完整内置 `/new`（新建会话）、`/clear`（清空当前视图）、`/exit` 与 `/quit`（安全退出）、`/settings`、`/models`、`/tasks`、`/outline`、`/ptc` 等斜杠命令，执行 `/model <检索词>` 可直接打开三栏模型选择器并预填过滤关键词。
- **上下文压缩检查点、包容式轮次分支、脱敏导出、v3 归档导入、中文检索、变更回退与消息反馈**：执行 `/compact` 压缩历史并在 `--resume` 冷恢复时自动渲染压缩检查点系统提示条；在 `/timeline`（或 `/outline`）轮次大纲分栏选中任意历史轮次按 `f` 执行包容式轮次末尾分支（完整保留该轮用户消息与助手回复，剔除后续轮次）；执行 `/export <相对或绝对路径>.md` 或 `.zip` 时自动创建多级父目录，并对 `Bearer` 令牌、已存凭证及环境变量机密值执行全量脱敏；在 `/import` 导入分栏严格校验 DeepSeek v3 `.zip` 归档格式（拒绝裸 `.json` 或缺失 `manifest.json` 的无效归档并保持弹窗打开展示错误详情）；`/sessions` 支持基于 SQLite FTS 的中文四字词与子串跨会话检索；冷启动 `--resume` 后即使内存变更缓存为空，仍自动从持久化会话事件回退重建 `/changes` 变更文件列表；执行 `/feedback up|down [备注]` 支持 `8192` 字节 UTF-8 长度守卫，并在对应助手消息头部持久显示评价徽章。

## 宿主能力映射与纯终端物理边界矩阵

下表列出 `deepseek-harness` 十二大非浏览器宿主能力域在 `@local/dsh-opencode-tui`（`v0.7.0`）中的对应入口，以及桌面或浏览器专属模块在纯终端环境下的物理边界：

| 宿主能力域 | 上游宿主包或服务接口 | 终端界面对应入口与交互方式 | 物理边界与终端适配方式 |
| --- | --- | --- | --- |
| 1. 代理主循环、流式零重挂载与滚动 | `@deepseek-ai/dsh-agent`、`@deepseek-ai/dsh-agent-loop`、`time-context` | 流式 Markdown 与可折叠推理块、就地属性更新零节点重建、全协议键盘与鼠标滚轮阅读锚定滚动、`clientTimeZone` 自动注入 | 纯终端无损承载，流式增长与列表收缩零空洞、零滚动锁死 |
| 2. 计划模式、自主目标、待办与审批提问 | `@deepseek-ai/dsh-plan-mode`、`@deepseek-ai/dsh-goal`、`@deepseek-ai/dsh-tool-todo`、`@deepseek-ai/dsh-user-approval`、`@deepseek-ai/dsh-user-questions` | `/plan`、`Shift+Tab`、输入框上方单槽 FIFO 审批/多选提问/可滚动计划审阅内联抽屉、`/goal` 状态栏（支持 `blocked`/`disarmed` 恢复与轮次分隔条）、跨轮持久待办、`/permission` 模型可见策略通知 | 纯终端无损承载，内联抽屉展开时仍支持对话流与计划正文键盘翻页 |
| 3. Office 三大件、PDF 双引擎与交付物 | `@deepseek-ai/dsh-office-kit`、`@deepseek-ai/dsh-tool-document`、`@deepseek-ai/dsh-skill-office`、`@deepseek-ai/dsh-tool-present` | `/office` 首步预解锁 `document_render` / `document_convert` / `document_recalculate`、Word/Excel/PowerPoint/PDF 生成重算转换、`◈ Render` 页表标签配对缩略图、`--resume` 与 `/fork` 工具恢复、轮次交付物卡片 | 文档光栅化后通过终端图形协议直接内联预览与全屏放大审阅；亦支持复制路径或调用宿主机外部程序打开，不挂载浏览器 DOM 或 Electron 窗口 |
| 4. 多模态图像、文件引用与压缩卸载 | `@deepseek-ai/dsh-attachment`、`@deepseek-ai/dsh-file-reference`、`@deepseek-ai/dsh-file-reference-local`、`image/offload` | `@` 自动补全与尾随空格防抖暂存 `.docx`/`.xlsx`/`.pptx`/`.pdf`/图像附件条、`<image protocol="auto">` 缩略图、`Ctrl+X i` / `/images` 全屏预览、`image/offload` 实时剔除与 `[图像已卸载]` 降级、角括号本地路径 `file://` 归一化 | 自动按 Kitty、Sixel、24 位真彩色半块三级协议协商；非像素图形终端与 `tmux` 自动回退至真彩色半块渲染 |
| 5. 沙箱终端、持久会话 Shell 与后台作业 | `@deepseek-ai/dsh-terminal`、`@deepseek-ai/dsh-terminal-bash`、`@deepseek-ai/dsh-jobs`、`sandbox-policy`、`spill-local` | `bash` 沙箱执行（自动净化子进程环境并绑定可写 `MPLCONFIGDIR` / `XDG_*`）、`!command` 会话级持久 PTY、`run_in_background` 与 `/jobs` 后台作业监控及终止、超大输出 `spill-local` 落盘截断 | 内联输出面板面向非全屏命令行工具，不在内联卡片内部嵌套运行 `vim`、`tmux`、`htop` 等全屏交替缓冲区程序 |
| 6. 子代理编排、协作团队看板与代理预设 | `@deepseek-ai/dsh-subagent`、`@deepseek-ai/dsh-agent-team`、`@deepseek-ai/dsh-agent-preset-registry` | `subagent` 与 `subagent_fork`、`/tasks` 子代理分栏（`s` 引导、`x` 中断、`Enter` 只读检视与 `Esc` 无损返回）、`/team on|off` 动态工具挂载与 `writeScopeWarnings` 冲突告警、`/preset` 首轮前切换与首轮后锁定 | 纯终端完整承载多代理并发编排、只读子会话检视与写入范围冲突预警 |
| 7. 可编程工具调用（PTC）工作流 | `@deepseek-ai/dsh-workflow-ptc`（`workflow/*`、`tool/ptc-dispatch`） | 前台会话工作流严格隔离、`/jobs` 与 `/ptc` 工作流作业去重展示与 `x` 取消、对话流嵌套 `tool/ptc-dispatch` 工具卡片 | 纯终端完整展示多阶段编排状态、活跃代理计数与嵌套工具调用输出 |
| 8. MCP 服务、MCP 资源与网页工具 | `@deepseek-ai/dsh-mcp-manager`、`@deepseek-ai/dsh-mcp-account`、`web_fetch`、`web_search` | `stdio` 与 `streamable-http` MCP 工具及资源读取、`/mcp` 面板（`r` 重启、`a`/`x`/`o` OAuth 授权管理、`c` 跳转配置）、无密钥 `web_fetch` 与保存 `DEEPSEEK_API_KEY` 后即时激活 `web_search` | 远程无桌面环境下 MCP OAuth 授权通过账号中心与终端复制提示闭环 |
| 9. 工作区自定义技能、LSP 与宿主自省 | `@deepseek-ai/dsh-skill`、`@deepseek-ai/dsh-lsp`、`@deepseek-ai/dsh-tool-cordis`、`AGENTS.md` | `.dsh/skills/*/SKILL.md` 自动发现、`[skill]` 补全标签、`user-invocable` 权限分级与 `/skills` 目录、`AGENTS.md` 注入、`cordis_inspect` 自省、底栏与状态面板诚实展示 LSP 就绪或未挂载状态 | 未安装或未挂载对应语言服务器时如实显示 `LSP off`，不伪造在线状态 |
| 10. 官方账号、SSH 登录、模型目录与实时设置 | `@deepseek-ai/dsh-deepseek-account`、`@deepseek-ai/dsh-host-webserver`、`@deepseek-ai/dsh-credentials`、`@deepseek-ai/dsh-api-settings-controller`、`@deepseek-ai/dsh-settings` | `Ctrl+X a` / `/login` 本地与双模式 SSH 登录向导、连接器 `Enter`/`x` 控制、`modelController.catalog()` 三栏模型选择器与 `/model <检索词>` 预填、`/effort` 档位切换、`/settings` 9 项 `.volatile()` 实时热更新 | 远程无桌面 SSH 主机通过 OSC-52 一键复制与严格回环 `Host` 保真中继完成登录；无头非 TTY 环境自动禁用外部剪贴板子进程派生 |
| 11. 上下文窗口计量、定时任务与插件市场 | `@deepseek-ai/dsh-token-meter`、`@deepseek-ai/dsh-session-stats`、`@deepseek-ai/dsh-schedule`、`@deepseek-ai/dsh-plugin-manager`、`@deepseek-ai/dsh-plugin-market` | 底栏与侧栏剩余容量、`/compact` 后 $B_{\text{sum}}$ 构成拆解非零回退、`Ctrl+X u` / `/context` / `/stats` 16 格容量条、`/schedule` 实时定时触发、`/market` 零死循环检索、`u` 索引地址编辑与自定义 `registry` 安装透传 | 宿主未返回计费金额时不伪造美元费用；桌面投屏与浏览器专属模块（`electron`、`cua-macos`、`cua-windows`、`shared-texture`、`web-frontend`）不挂载 |
| 12. 会话检索、轮次分支、导入导出、差异与反馈 | `@deepseek-ai/dsh-session-query-sqlite`、`@deepseek-ai/dsh-session-turn-outline`、`@deepseek-ai/dsh-session-log-export`、`@deepseek-ai/dsh-deepseek-chat-import`、`@deepseek-ai/dsh-workspace-changes`、`@deepseek-ai/dsh-message-feedback` | `/sessions` SQLite 中文子串检索与重命名/置顶/归档、`/timeline` 包容式轮次末尾分支、`/export` 自动建目录与 `Bearer`/环境变量脱敏、`/import` DeepSeek v3 `.zip` 校验、冷恢复压缩横幅与 `/changes` 事件回退重建、`/feedback` 徽章持久化 | SQLite 全文索引采用宿主缓存目录与首次搜索惰性打开（`openAt: "first-search"`），兼顾跨会话持久检索与零冷启动阻塞 |

## 快捷键参考

### 直接快捷键与对话流滚动键

| 快捷键 | 功能说明 |
| --- | --- |
| `Ctrl+P` | 打开分组命令面板 |
| `Ctrl+O` | 打开会话列表、轮次大纲与归档导入面板 |
| `Shift+Tab` | 循环切换三态协作模式（`followup` / `steer` / `plan`） |
| `Alt+Enter` | 以实时插话（`steer`）模式提交当前草稿 |
| `PageUp` / `PageDown` | 无补全浮层时整页向上或向下滚动对话流（支持含草稿及工具审批、提问内联抽屉展开状态；计划审阅抽屉展开时滚动计划正文） |
| `Shift+Up` / `Shift+Down` | 无视输入框草稿状态，按 `3` 行步进向上或向下滚动对话流（`Alt+Up` / `Alt+Down` 同效） |
| `Ctrl+Home` / `Ctrl+End` | 无视输入框草稿状态，跳至对话流顶部，或跳回底部并恢复粘滞跟随 |
| `Ctrl+U` / `Ctrl+B` / `Ctrl+F` | 输入框无草稿且无内联抽屉时，分别执行对话流半页上翻、整页上翻与整页下翻 |
| `Home` / `End` | 输入框无草稿、无补全浮层且无内联抽屉时，跳至对话流顶部或底部 |
| `Up` / `Down` | 无补全浮层时逐条回溯已提交输入历史或恢复未发送草稿（无输入历史且空草稿时滚动对话流）；浮层或列表内移动高亮项 |
| `Esc` | 按层依次退出只读子代理检视、关闭补全浮层、管理弹窗或内联确认抽屉，或在主界面中断运行中的终端命令与模型轮次 |
| `Ctrl+C` | 无弹窗且存在运行中的 `!command` 时中断该终端命令；其他场景下安全回收渲染器并退出应用 |
| `Ctrl+D` | 主界面处于向上翻页阅读态且无草稿时执行半页向下翻页；已位于对话底部且无弹窗时安全回收渲染器并退出应用 |
| `Ctrl+Q` | 安全回收渲染器并退出应用 |

### `Ctrl+X` 前缀快捷键（全部 20 项）

| 组合键 | 功能说明 |
| --- | --- |
| `Ctrl+X a` | 打开账号、凭证、连接器与授权中心 |
| `Ctrl+X m` | 打开三栏模型选择器、推理强度与代理/权限预设面板 |
| `Ctrl+X l` | 打开会话列表、轮次大纲与归档导入面板 |
| `Ctrl+X n` | 新建会话 |
| `Ctrl+X t` | 打开主题色板选择面板 |
| `Ctrl+X d` | 切换当前主题的深色与浅色模式 |
| `Ctrl+X s` | 打开已装插件、插件市场与实时配置面板 |
| `Ctrl+X u` | 打开剩余上下文构成拆解与会话统计概览 |
| `Ctrl+X v` | 打开 MCP 服务与授权管理面板 |
| `Ctrl+X i` | 打开终端全屏图像预览弹窗 |
| `Ctrl+X k` | 打开技能目录面板 |
| `Ctrl+X j` | 打开目标、子代理、协作看板、后台作业与 PTC 工作流及定时任务面板 |
| `Ctrl+X g` | 打开工作区变更文件与统一差异查看器 |
| `Ctrl+X h` | 打开快捷键与斜杠命令帮助面板 |
| `Ctrl+X p` | 切换计划协作模式 |
| `Ctrl+X e` | 循环切换当前模型支持的推理强度档位 |
| `Ctrl+X b` | 展开或收起右侧状态栏（窄屏下打开状态概览） |
| `Ctrl+X c` | 执行当前会话上下文压缩（`/compact`） |
| `Ctrl+X r` | 全局展开或折叠模型推理思考过程块 |
| `Ctrl+X q` | 安全回收渲染器并退出终端界面 |

## 源码模块结构

| 目录或文件 | 职责说明 |
| --- | --- |
| `src/types.ts` | 界面响应式状态、终端图形能力、上下文构成与遥测统计、图像预览、交付物、动作卡片、子代理检视、团队看板、插件市场及桥接控制器类型定义 |
| `src/theme/opencode-theme.ts` | 6 套双模式主题色板、无双宽字符损耗背景调暗、首页半块像素字标、固定列宽无损分行、东亚双宽字符终端列宽测量与 20 项 `Ctrl+X` 快捷键状态机 |
| `src/bridge/adaptive-schema.ts` | Cosmokit `Volatile<T>` 解包、Schemastery JSON Schema 控件投影、终端列宽与 Kitty/Sixel/半块图形协议检测、`document_render` 可读图像标题配对提取及工具视图归一化 |
| `src/bridge/host-services.ts` | 子进程 Shell 环境净化与可写缓存目录绑定、本地与双模式 SSH 登录回调校验中继、无头安全 OSC-52 剪贴板、`Bearer` 与环境变量机密脱敏、API 密钥与连接器管理、持久 PTY 及 `@file` / `@image` 暂存附件管理 |
| `src/bridge/fleet-bridge.ts` | 含压缩后 $B_{\text{sum}}$ 回退的上下文窗口与会话遥测计算、SQLite 会话检索与包容式轮次末尾分支、持久化工作区变更回退折叠、子代理状态映射与团队看板、PTC 工作流去重隔离、插件市场自定义源透传及斜杠深链路由 |
| `src/bridge/cordis-store.ts` | Cordis 细粒度零重挂载状态同步、客户端时区注入、`/office` 与自定义技能首步工具预解锁及恢复、只读子代理检视、多级目录脱敏 `.md` / `.zip` 导出、v3 `.zip` 导入校验、评价徽章持久化与全量斜杠命令分发 |
| `src/components/markdown.tsx` | 终端原生 Markdown 块级渲染、面板色代码块展示与含空格角括号本地路径 `file://` 链接归一化 |
| `src/components/tool-cards.tsx` | 只读探索折叠组、独立 `⚙ Skill` 与 `◈ Render` 工具卡片、块级差异与终端面板，以及可点击触发全屏预览的工具结果内联缩略图与卸载占位行 |
| `src/components/transcript.tsx` | 首页像素字标、零重挂载对话流渲染、全协议键盘与鼠标滚轮阅读锚定滚动控制器、系统提示分隔条（技能加载、目标轮次、压缩检查点）、消息反馈徽章、交付物与动作提案卡片 |
| `src/components/prompt-bar.tsx` | 只读子代理检视返回横幅、支持 `blocked`/`disarmed` 恢复的会话目标状态栏、暂存 `@image` / `@file` 移除栏、`Up` / `Down` 历史回溯与草稿恢复、带 `[skill]` 标记的 `/` 与 `@` 悬浮补全及上下文底栏 |
| `src/components/inline-sheets.tsx` | 单槽位 FIFO 内联工具权限审批、多选提问与独立可滚动长计划审阅抽屉 |
| `src/components/toast.tsx` | 右上角绝对定位纯文本轻提示浮层组件（`top=1, right=2`，3 秒自动消失，零输入框遮挡与零布局抖动） |
| `src/components/dialogs.tsx` | 单层管理弹窗容器、分组命令面板、会话列表/包容式轮次大纲/v3 归档导入面板、支持关键词预填与预设锁定的三栏模型面板、16 格上下文构成概览弹窗及动态联动卸载的全屏图像预览弹窗 |
| `src/components/fleet-dialogs.tsx` | 本地与远程 SSH 账号凭证及连接器中心、MCP 服务与 OAuth 授权面板、区分仅模型技能的技能目录、目标/子代理只读检视/团队冲突看板/去重作业与 PTC 工作流/定时任务面板，以及支持 `u` 编辑索引地址的插件市场与 Schema 置顶实时设置面板 |
| `src/app.tsx` | 居中首页（`v0.7.0` 底栏）与双栏会话视图装配、`minHeight={0}` 弹性滚动高度守恒、`120` 列阈值条件右侧栏、SGR 鼠标滚轮路由与分层键盘焦点仲裁 |
| `src/index.tsx` | Cordis 插件同步入口、10 项命令行参数解析、9 项 `.volatile()` 配置实时热更新绑定、非交互式终端启动守卫与 800 毫秒幂等超时渲染器回收 |

## 自动化测试套件

测试套件位于 `tests/` 目录，共包含 11 个测试文件、153 项自动化测试用例，覆盖 Vitest 单元测试、真实 Cordis 宿主服务集成测试、`@opentui/core/testing` 多视口帧渲染断言以及真实 Linux 伪终端（PTY）端到端回归校验：

| 测试文件 | 用例数 | 覆盖范围 |
| --- | --- | --- |
| `tests/adaptive-schema.spec.ts` | 13 | Schemastery JSON Schema 配置控件投影、终端 Kitty/Sixel/半块图形协议与多路复用器检测、图像与文件附件块提取、工具视图归一化及 `120` 列侧栏阈值检测 |
| `tests/cordis-store.spec.ts` | 10 | Cordis 桥接状态机、`deliverables/presented` 与 `workflow/*` 生命周期投影、输入历史脱敏记录、斜杠命令路由、OSC-52 复制及本地回环回调拦截 |
| `tests/keymap-and-theme.spec.ts` | 16 | 6 套双模式主题色板、20 项 `Ctrl+X` 组合键、剩余上下文摘要与 16 格容量条格式化、图形协议标签格式化、`--port` 参数及无头快捷键传播 |
| `tests/startup-and-auth.spec.ts` | 6 | 真实 Cordis 官方账号服务、本地回环服务与授权服务下的本地自动拉起浏览器登录、`ssh -L` 转发端口登录、免隧道粘贴中继登录、SSRF 零外部网络请求拦截及密钥脱敏 |
| `tests/host-parity.spec.ts` | 4 | `cordis.patch.yml` 全模块装配、上下文窗口与会话遥测公式校验、持久 PTY 与运行期权限围栏、会话重命名/分支/归档/置顶、`.zip` 导出、子代理引导、团队看板、插件市场与动作卡片 |
| `tests/ux-layers-and-frames.spec.ts` | 23 | 六视口首页与会话渲染、真实 PNG 缓冲 `<image>` 半块像素解码与 `[图像已卸载]` 断言、全屏图像预览协议切换与双宽中文背景保留、16 格状态拆解弹窗、目标栏、输入历史草稿恢复及外部文档规范审计 |
| `tests/v060-hci-architecture.spec.ts` | 11 | 三栏模型树选择器（提供商排序、分词检索、原子级模型与推理强度提交）、7 项斜杠深链子视图路由、只读工具聚合折叠、窄屏抽屉高度守恒、嵌套配置编辑与中文状态本地化 |
| `tests/v060-adversarial-and-fuzz.spec.ts` | 17 | 多视口极端尺寸抗碰撞压力测试、真实桥接按键深链遍历，以及基于属性的终端列宽单调性与行高守恒模糊测试 |
| `tests/v070-upstream-and-ssh-parity.spec.ts` | 5 | 上游 `modelController.catalog()` 模型目录与徽章对齐、`OFF_HIDDEN_PROVIDERS` 推理档位过滤、`/effort` 与 `/plan` 防泄漏、SSH 活跃登录重置与无协议头回调中继及定时任务会话激活 |
| `tests/v071-scroll-and-workspace-pty.spec.tsx` | 16 | 流式增量更新零重挂载与节点恒等、推理块折叠锚点保持、真实 Linux PTY 下 Kitty CSI-u / ANSI / SGR 鼠标滚轮 / 内联抽屉 / `SIGWINCH` 滚动矩阵，以及非 Git 工作区 `--cwd` 锚定与 `bwrap` 沙箱 `MPLCONFIGDIR` 无告警绘图 |
| `tests/v072-full-harness-parity.spec.tsx` | 32 | 列表剧烈收缩与重增长零空洞、9 项 `.volatile()` 配置实时热更新、全量命令行标志与 `callbackPort` 同步、客户端时区注入、`/office` 与 `.dsh/skills` 首步预解锁及恢复、Word/Excel/PowerPoint/PDF 双渲染器端到端闭环、子代理只读检视、团队冲突告警、预设锁定、PTC 隔离去重、真实 `stdio` MCP 工具与资源、回环 `web_fetch`、压缩后 $B_{\text{sum}}$ 回退、包容式轮次分支、多级目录脱敏导出、v3 `.zip` 导入校验、SQLite 中文检索、持久化变更回退与消息反馈徽章 |
