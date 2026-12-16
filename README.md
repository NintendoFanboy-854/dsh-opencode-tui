# dsh-opencode-tui

`@local/dsh-opencode-tui`（`v0.7.0`）是面向 DeepSeek Harness（`deepseek-harness`）的原生终端用户界面插件，基于 OpenTUI（`@opentui/core` 与 `@opentui/solid`）、SolidJS 与 Cordis 插件运行时构建。插件直接挂载在宿主进程内运行，不依赖浏览器 DOM 或 Electron 运行时，提供居中首页与双栏会话工作区切换、终端原生 `<image>` 图像协议自动协商与全屏图像预览、剩余上下文窗口容量与构成拆解、全会话遥测统计、轮次交付物卡片与动作提案卡片、会话重命名与轮次精确分支、子代理实时引导与团队协作看板、可编程工具调用（Programmatic Tool Calling，简称 PTC）工作流监控、插件市场检索安装、分步式本地与远程 SSH 官方账号登录、OSC-52 剪贴板复制、流式 Markdown 与推理块渲染，以及会话级持久终端。

## 运行环境与依赖要求

| 依赖项 | 版本或环境要求 | 约束来源与运行期行为 |
| --- | --- | --- |
| Node.js | `>= 26.13.1` | 需支持原生 ESM、`node:ffi` 与 TypeScript 类型剥离运行 |
| pnpm | `11.x` | 用于安装依赖与执行构建脚本 |
| DeepSeek Harness | `>= 0.3.0-rc.0 < 0.4.0` | 提供 Cordis 宿主服务、会话存储、认证、终端与工具系统 |
| 终端环境 | 交互式终端流（TTY），推荐支持真彩色、Kitty/Sixel 图形协议与 OSC-52 剪贴板 | 标准输入或标准输出非交互式终端流时，向标准错误流输出单行诊断并以状态码 `1` 退出 |

## 安装与构建

在包根目录安装依赖并执行类型检查与产物构建：

```bash
pnpm install
pnpm run typecheck
pnpm run build
```

执行完整自动化测试套件：

```bash
pnpm run test
```

## 配置档案补丁挂载与启动方式

插件通过包根目录的 `cordis.patch.yml` 声明挂载补丁，可叠加在 `@deepseek-ai/dsh-base` 基础配置之上，向宿主挂载本地回环回调服务（`127.0.0.1`）、客户端连接、工作区管理、惰性持久化索引会话检索（`session-query-sqlite` 的 `dshHomePath('cache', 'session-query.sqlite')` 与 `openAt: "first-search"`）、账号认证、多提供商凭证、交互式授权、持久终端、插件管理与插件市场（`@deepseek-ai/dsh-plugin-market`）、交付物文件引用与展示工具、会话统计与轮次大纲、会话日志导出、工作区差异、定时任务、消息反馈、Office 文档工具集以及对话归档导入等非浏览器宿主模块，并注册 `@local/dsh-opencode-tui` 入口插件。

构建完成后，将本包注册到 `tui` 配置档案：

```bash
dsh plugin --profile tui add /path/to/dsh-opencode-tui
```

注册完成后，执行 `dsh tui`（等价于 `dsh --profile tui`）即可启动终端界面。

## 命令行参数与环境变量

启动时支持以下命令行参数（可与初始提示词组合使用）：

| 命令行参数 | 参数类型 | 取值范围或可选值 | 功能说明 |
| --- | --- | --- | --- |
| `--resume <id>` | 字符串 | 非空会话编号 | 恢复指定会话编号的历史对话 |
| `--cwd <dir>` | 字符串 | 本地目录路径 | 指定新建会话的工作目录，默认使用当前启动目录 |
| `--theme-name <name>` | 字符串 | `opencode`、`tokyonight`、`catppuccin`、`dracula`、`gruvbox`、`nord` | 指定启动时使用的预设主题名称 |
| `--theme <mode>` | 字符串 | `dark`、`light` | 指定明暗配色模式 |
| `--locale <locale>` | 字符串 | `zh-CN`、`en-US` | 指定界面显示语言 |
| `--port <port>` | 整数 | `0` 至 `65535` | 指定本地回环 OAuth 回调监听端口；`0` 表示由操作系统分配临时端口 |
| `[prompt...]` | 位置参数（字符串数组） | 任意非空文本片段 | 启动就绪后自动合并提交的初始用户提示词 |

环境变量支持：

| 环境变量 | 数据类型 | 取值范围 | 功能说明 |
| --- | --- | --- | --- |
| `DSH_TUI_PORT` | 整数 | `0` 至 `65535` | 未显式传入 `--port` 时，由 `cordis.patch.yml` 读取该变量作为本地回环回调监听端口；未设置时默认使用 `0` |

命令行启动示例：

```bash
dsh tui --cwd ./my-project --port 18923 --theme-name opencode --locale zh-CN "检查当前仓库的测试覆盖情况"
```

## 插件配置项

可在 Cordis 配置文件或内置实时配置面板中调整以下 9 项插件参数：

| 配置字段 | 数据类型 | 默认值 | 取值范围与可选值 | 作用说明 |
| --- | --- | --- | --- | --- |
| `themeName` | 枚举字符串 | `opencode` | `opencode`、`tokyonight`、`catppuccin`、`dracula`、`gruvbox`、`nord` | 初始配色主题名称 |
| `theme` | 枚举字符串 | `dark` | `dark`、`light` | 初始深色或浅色显示模式 |
| `locale` | 枚举字符串 | `zh-CN` | `zh-CN`、`en-US` | 界面默认语言 |
| `sidebarMinColumns` | 整数 | `120` | `>= 60` 的整数 | 会话视图下展开右侧动态状态栏所需的最小终端列宽 |
| `callbackPort` | 整数 | `0` | `0` 至 `65535` 的整数 | 预设本地回环 OAuth 回调端口；`0` 表示跟随宿主分配的临时端口 |
| `defaultSubmitMode` | 枚举字符串 | `followup` | `followup`、`steer` | 底部输入框的初始消息投递模式（排队续问或实时插话） |
| `defaultCollaborationMode` | 枚举字符串 | `followup` | `followup`、`steer`、`plan` | 底部输入框的初始协作模式（含计划模式） |
| `maxTranscriptItems` | 整数 | `500` | `>= 20` 的整数 | 界面内存中保留的最大对话与工具展示条目数 |
| `leaderTimeoutMs` | 整数 | `1500` | `>= 200` 的整数 | 按下 `Ctrl+X` 前导键后等待第二个按键的超时毫秒数 |

## 核心功能与使用指南

### 居中首页视图、双栏会话工作区与工具行分级

- **无密钥冷启动与居中首页（`Home`）**：未登录官方账号或未配置第三方 API 密钥时，应用直接进入无阻塞弹窗的居中首页。当会话尚无消息、终端命令输出与待处理确认项时，界面呈现居中 4 行半块像素字标、最大宽度 `75` 列的居中输入框以及单行底栏（左侧展示当前工作区路径，右侧展示 `/login` 登录提示与 `v0.7.0` 版本号，不渲染右侧边栏），首帧即可直接输入。
- **活跃会话工作区（`Session`）**：提交首条消息、执行 `!command` 终端命令或收到工具审批请求后，界面自动切换至会话视图。当终端列宽达到 `sidebarMinColumns`（默认 `120` 列，`>= 150` 列自动扩展至 `44` 列宽）且未手动收起边栏时，右侧常驻会话标题、已用与剩余上下文容量及底部工作区路径，并按需显现目标、待办、子代理与任务、MCP 状态、交付物、变更文件与账号提示分区。
- **单行内联工具行与块级工具面板**：常规读取（`read`）、搜索（`search`）、网页抓取（`web`）与通用工具调用默认渲染为无边框单行摘要，点击该行即可就地展开或收起详细内容；文件差异（`diff`）、终端执行（`terminal`）、持久会话命令（`!command`）以及报错工具结果则以带左侧 1 列语义色条 `┃` 的面板块呈现。

### 终端图形协议自动协商与多模态图像工作流

插件集成 `@opentui/core` 原生 `<image protocol="auto" fit="fit" />` 渲染组件，结合环境变量与渲染器运行时能力报告自动协商最佳终端图像协议：

| 协商优先级 | 协议标识与界面标签 | 典型支持终端或场景 | 渲染机制说明 |
| --- | --- | --- | --- |
| 1 | `kitty`（`Kitty Graphics`） | Kitty、Ghostty、WezTerm（直连非 `tmux` 会话） | 发送 Kitty 图形协议序列，以原生像素分辨率绘制图像 |
| 2 | `sixel`（`Sixel`） | iTerm2、Foot、支持 Sixel 的 `xterm`（直连非 `tmux` 会话） | 发送 Sixel 位图流，在字符网格区域内绘制高清位图 |
| 3 | `blocks`（`Half-block 24-bit`） | 任意真彩色本地终端、远程 SSH 终端、`tmux` 与 GNU `screen` 多路复用会话 | 使用 24 位真彩色前景与背景色驱动 Unicode 半块与象限字符（`▀`、`▄` 等）渲染兼容缩略图，避免多路复用器吞没图形转义序列 |

多模态附件与预览交互包括：

- **对话流内联图像缩略图与压缩卸载占位**：用户消息、助手消息、已完成工具结果中的图像内容块以及图像类交付物均自动解码并在对话流内渲染缩略图；非图像文件附件渲染为带文件名、媒体类型与字节大小的单行附件条；当历史轮次触发宿主上下文图像压缩卸载（`compaction-image-offload`）释放二进制图像字节后，对应位置立即清除内存图像缓冲与宿主机路径引用，自动降级显示单行纯文本 `[图像已卸载]` 标签。
- **输入框待发送附件栏与路径补全**：输入 `@` 检索并选择本地图像（`.png`、`.jpg`、`.jpeg`、`.webp`、`.gif`）或文件后，输入框上方展示待发送附件条，支持点击 `[×]` 在发送前移除单个暂存附件。
- **全屏终端图像预览弹窗（`Ctrl+X i` 或 `/images`）**：点击任意内联图像缩略图、按 `Ctrl+X i` 或执行 `/images`（会话内存在至少 1 张可预览图像时），即可打开全屏图像预览弹窗放大查看当前会话中的所有图像。预览器顶部显示图像序号与当前生效的图形协议标签，支持 `Left` / `Right` 在多张图像间切换、按 `c` 通过 OSC-52 复制图像路径、按 `o` 调用宿主机默认程序打开原文件、按 `Esc` 关闭，且弹窗背景通过色板级亮度衰减完整保留底层双宽中文字符。

### 剩余上下文窗口、令牌构成拆解与全会话遥测公式

插件聚合宿主 `tokenMeter` 服务与会话投影中的上下文压力、构成拆解、累计令牌用量及全会话统计数据，在单栏底栏（终端列宽 `>= 88` 列时）、双栏右侧状态栏以及状态与上下文概览弹窗（`Ctrl+X u`、`/context`、`/stats` 或 `/status`）中实时呈现剩余上下文窗口与会话性能指标，且在宿主未提供真实计费金额时不伪造美元开销。

为消除取整与区间钳位歧义，本节公式统一使用非负实数四舍五入函数 $\operatorname{round}(x)$ 与闭区间钳位函数 $\operatorname{clamp}(x, a, b)$：

$$\operatorname{round}(x) = \lfloor x + 0.5 \rfloor \quad (x \ge 0), \qquad \operatorname{clamp}(x, a, b) = \min\bigl(b,\; \max(a, x)\bigr)$$

设会话投影给出的下一轮预计上下文总令牌数为 $T_{\text{proj}}$，实时压力计量给出的当前上下文压力令牌数为 $T_{\text{press}}$，会话总量测量给出的总令牌数为 $T_{\text{meas}}$；设累计令牌统计记录的未缓存输入令牌数为 $U_{\text{in}}$，缓存命中读取令牌数为 $U_{\text{read}}$，缓存写入令牌数为 $U_{\text{write}}$，累计输出令牌数为 $U_{\text{out}}$（缺省项在求和时取 $0$）。累计提示词输入总量 $U_{\text{prompt}}$ 与累计使用量之和 $U_{\text{sum}}$ 定义为：

$$U_{\text{prompt}} = U_{\text{in}} + U_{\text{read}} + U_{\text{write}}, \qquad U_{\text{sum}} = \begin{cases} U_{\text{prompt}} + U_{\text{out}}, & \text{未缓存输入令牌字段已定义} \\[4pt] U_{\text{out}}, & \text{未缓存输入令牌字段缺省} \end{cases}$$

当宿主既未挂载实时计量服务、也尚未产生累计令牌统计时，回退令牌数 $T_{\text{est}}$ 并非基于字符长度的启发式估算，而是取当前活跃对话流中全部已记录令牌用量的已完成助手消息集合 $M_{\text{assistant}}$ 内单条消息总令牌数 $T_m$（优先取消息元数据显式记录的总令牌数，未单独给出总计时取该消息输入、输出、缓存读取与缓存写入令牌数之和）的最大值：

$$T_{\text{est}} = \max\bigl(\{0\} \cup \{T_m \mid m \in M_{\text{assistant}}\}\bigr)$$

在尚无任何助手消息报告令牌用量前（$M_{\text{assistant}} = \emptyset$），$T_{\text{est}} = 0$。

对于上游计量项 $T_{\text{proj}}$、$T_{\text{press}}$ 与 $T_{\text{meas}}$，只要宿主返回了有限数值（包含数值 $0$），即视为已定义（$\neq \text{undefined}$）；仅当该项缺省（$= \text{undefined}$）时才继续匹配下一优先级分支，而累计使用量分支要求严格正值 $U_{\text{sum}} > 0$。各分支同时确定当前压力计算模式（`projected` 预测模式、`measured` 实测模式、`usage` 累计用量模式），原始候选令牌数 $T_{\text{raw}}$ 与向下取整钳位后的当前已用令牌数 $T_{\text{used}}$ 定义为：

$$T_{\text{raw}} = \begin{cases} T_{\text{proj}}, & T_{\text{proj}} \neq \text{undefined}\text{（含 } 0\text{，对应 }\texttt{projected}\text{ 预测模式）} \\[4pt] T_{\text{press}}, & T_{\text{proj}} = \text{undefined} \;\text{且}\; T_{\text{press}} \neq \text{undefined}\text{（含 } 0\text{，对应 }\texttt{measured}\text{ 实测模式）} \\[4pt] T_{\text{meas}}, & T_{\text{proj}} = \text{undefined},\; T_{\text{press}} = \text{undefined} \;\text{且}\; T_{\text{meas}} \neq \text{undefined}\text{（含 } 0\text{，对应 }\texttt{measured}\text{ 实测模式）} \\[4pt] U_{\text{sum}}, & T_{\text{proj}}, T_{\text{press}}, T_{\text{meas}} \;\text{均未定义且}\; U_{\text{sum}} > 0\text{（对应 }\texttt{usage}\text{ 累计用量模式）} \\[4pt] T_{\text{est}}, & T_{\text{proj}}, T_{\text{press}}, T_{\text{meas}} \;\text{均未定义且}\; U_{\text{sum}} \le 0\text{（对应 }\texttt{usage}\text{ 累计用量模式）} \end{cases}$$

$$T_{\text{used}} = \max\bigl(0,\; \lfloor T_{\text{raw}} \rfloor\bigr)$$

模型上下文窗口上限 $W$ 严格取自宿主实时计量器、会话压力投影或宿主模型目录与元数据解析接口（`modelController.catalog` 与 `llm.resolveModelInfo`）返回的显式正数窗口上限（例如百万级上下文窗口按两位小数紧凑格式化为 `1.04M / 1.05M`）；若宿主未返回显式窗口元数据，则统一保持 $W = \text{undefined}$，不硬编码或伪造任何兜底窗口上限。已用百分比 $P_{\text{used}}$（保留 1 位小数）、剩余可用令牌数 $T_{\text{rem}}$ 与剩余百分比 $P_{\text{rem}}$（保留 1 位小数）按如下分段公式计算：

$$P_{\text{used}} = \begin{cases} \min\left(100,\; \dfrac{\operatorname{round}\bigl((T_{\text{used}} / W) \times 1000\bigr)}{10}\right), & W \neq \text{undefined} \;\text{且}\; W > 0 \\[8pt] 0, & W = \text{undefined} \end{cases}$$

$$T_{\text{rem}} = \begin{cases} \max(0,\; W - T_{\text{used}}), & W \neq \text{undefined} \;\text{且}\; W > 0 \\[6pt] \text{undefined}, & W = \text{undefined} \end{cases}, \qquad P_{\text{rem}} = \begin{cases} \max\left(0,\; \dfrac{\operatorname{round}\bigl((100 - P_{\text{used}}) \times 10\bigr)}{10}\right), & W \neq \text{undefined} \;\text{且}\; W > 0 \\[8pt] \text{undefined}, & W = \text{undefined} \end{cases}$$

单栏底栏（终端列宽 $\ge 88$ 列时）、双栏右侧状态栏与状态概览弹窗在渲染紧凑摘要时，统一将已用百分比与剩余百分比取整钳位至整数 $\hat{P}$ 与 $\hat{P}_{\text{rem}}$（当 $W$ 未定义时仅显示已用令牌数与 `0%`，省略剩余容量后缀）：

$$\hat{P} = \operatorname{clamp}\bigl(\operatorname{round}(P_{\text{used}}),\; 0,\; 100\bigr), \qquad \hat{P}_{\text{rem}} = \operatorname{clamp}\bigl(\operatorname{round}(P_{\text{rem}}),\; 0,\; 100\bigr) \quad (W > 0)$$

状态与上下文概览弹窗中的 16 格容量进度条由 $G$ 个实心格 `█` 与 $16 - G$ 个空心格 `░` 组成，填充格数 $G$ 与基于整数百分比 $\hat{P}$ 的三档状态配色 $C_{\text{bar}}(\hat{P})$ 定义为：

$$G = \operatorname{clamp}\left(\operatorname{round}\left(\frac{\hat{P}}{100} \times 16\right),\; 0,\; 16\right)$$

$$C_{\text{bar}}(\hat{P}) = \begin{cases} \text{绿色（正常态）}, & 0 \le \hat{P} < 75 \\[4pt] \text{琥珀色（警示态）}, & 75 \le \hat{P} < 90 \\[4pt] \text{红色（高负载告警态）}, & 90 \le \hat{P} \le 100 \end{cases}$$

进度条下方按需展示三项非负整数上下文构成拆解：系统提示词令牌数 $B_{\text{sys}}$、工具定义令牌数 $B_{\text{tools}}$ 与会话消息令牌数 $B_{\text{msg}}$。

提示词缓存命中率 $P_{\text{cache}}$（保留 1 位小数，概览弹窗展示时按 $\operatorname{round}(P_{\text{cache}})$ 取整；当 $U_{\text{prompt}} = 0$ 时未定义并省略命中率百分比段）定义为：

$$P_{\text{cache}} = \begin{cases} \dfrac{\operatorname{round}\bigl((U_{\text{read}} / U_{\text{prompt}}) \times 1000\bigr)}{10}, & U_{\text{prompt}} > 0 \\[8pt] \text{undefined}, & U_{\text{prompt}} = 0 \end{cases}$$

设全会话统计记录的总轮次数为 $N_{\text{turns}}$、总执行步数为 $N_{\text{steps}}$、模型推理累计耗时（毫秒）为 $L_{\text{llm}}$、工具执行累计耗时（毫秒）为 $L_{\text{tool}}$、首字延迟样本总耗时（毫秒）为 $L_{\text{ttft}}$、有效首字样本步数为 $N_{\text{ttft}}$、解码阶段总耗时（毫秒）为 $L_{\text{dec}}$、解码输出总令牌数为 $D_{\text{tok}}$。平均首字延迟 $\overline{\text{TTFT}}$（整数毫秒）、平均解码吞吐率 $R_{\text{dec}}$（单位 `tok/s`，保留 1 位小数）以及换算为秒并保留 1 位小数的模型累计耗时 $S_{\text{llm}}$ 与工具累计耗时 $S_{\text{tool}}$ 定义为：

$$\overline{\text{TTFT}} = \begin{cases} \operatorname{round}\left(\dfrac{L_{\text{ttft}}}{N_{\text{ttft}}}\right), & N_{\text{ttft}} > 0 \\[8pt] \text{undefined}, & N_{\text{ttft}} = 0 \end{cases}, \qquad R_{\text{dec}} = \begin{cases} \dfrac{\operatorname{round}\left(\dfrac{D_{\text{tok}}}{L_{\text{dec}} / 1000} \times 10\right)}{10}, & L_{\text{dec}} > 0 \;\text{且}\; D_{\text{tok}} > 0 \\[10pt] \text{undefined}, & L_{\text{dec}} = 0 \;\text{或}\; D_{\text{tok}} = 0 \end{cases}$$

$$S_{\text{llm}} = \frac{\operatorname{round}\bigl((L_{\text{llm}} / 1000) \times 10\bigr)}{10}, \qquad S_{\text{tool}} = \frac{\operatorname{round}\bigl((L_{\text{tool}} / 1000) \times 10\bigr)}{10}$$

当 $N_{\text{ttft}} = 0$ 时界面省略首字延迟段，当 $L_{\text{dec}} = 0$ 或 $D_{\text{tok}} = 0$ 时省略解码吞吐率段，避免零分母运算。

### 分步引导式本地与远程 SSH 官方账号登录

执行 `/login`、`/account` 或按 `Ctrl+X a` 打开账号与凭证中心。面板自动识别本地终端与远程 SSH 终端，全程以可读中文状态引导认证：

- **本地终端两步引导登录**：自动在授权地址附加与当前明暗配色匹配的 `theme=dark` 或 `theme=light` 参数并拉起系统默认浏览器（未自动弹出时可按 `c` 复制按列宽无损分行的完整授权链接）；网页确认后自动回跳本地回环端口并初始化默认模型。
- **远程 SSH 三步免隧道引导登录（推荐）**：无需断开或重连 SSH 会话。`第 1 步` 按 `c`（或 `Ctrl+Y`）通过 OSC-52 转义序列（`TMUX` 下自动包裹 DCS 透传序列）复制完整授权链接并在本地浏览器打开；`第 2 步` 在网页点击确认后，即使本地浏览器显示无法访问此网站（`ERR_CONNECTION_REFUSED`），地址栏依然包含有效的 `code` 与 `state`，直接从地址栏复制回调地址（兼容浏览器省略 `http://` 前缀的 `127.0.0.1:<端口>/oauth/callback?...`、`localhost:<端口>/...`、`[::1]:<端口>/...` 或裸路径 `/oauth/callback?...`）；`第 3 步` 直接粘贴至账号中心面板（无需预按键自动进入回调捕获）或主界面底部输入框并按 `Enter`，即可由回环中继器保留预期 `Host` 头完成令牌交换。
- **远程 SSH 端口转发自动回跳（`ssh -L` 进阶方式）**：通过 `dsh tui --port <port>` 或 `DSH_TUI_PORT` 固定宿主监听端口，或在账号中心按 `f` 切换转发端口（系统会自动取消旧端口的挂起登录会话并重新签发匹配新端口的授权链接），按 `t` 一键复制单行完整的 `ssh -L <转发端口>:127.0.0.1:<宿主监听端口> <user@host>` 隧道命令，在本地终端建连后即可实现浏览器确认后自动回跳。
- **严格回环源防 SSRF 校验与密钥掩码**：回调中继器严格限制目标为本地 `ctx.webServer` 回环服务，仅接受明文回环地址（`127.0.0.1`、`localhost` 或 `[::1]`）、精确 `/oauth/callback` 路径及非空单值 `code` 与 `state`（或 `error`），拦截 `https:`、外部域名、认证凭据段与路径穿越且发起 `0` 次外部网络请求。按 `k` 可切换至 `API 密钥` 分栏，密钥输入全程以 `•` 掩码显示，且排除在输入历史、对话记录与 `/export` 导出文件之外。

### 交付物、动作提案、目标栏、会话分支、子代理团队与插件市场

- **轮次交付物卡片、动作提案与会话目标状态栏**：宿主发出 `deliverables/presented` 事件时，轮次末尾自动渲染轮次交付物卡片（支持一键复制路径、调用系统应用打开及图像缩略图展示），右侧边栏同步显现 `交付物` 分区；宿主动作提案在对话流底部呈现可点击动词按钮；当会话存在进行中、已暂停或受阻的目标时，输入框正上方显现 1 行会话目标状态栏（点击或按回车可暂停与恢复目标，无目标或已完成时占 `0` 行）。
- **输入历史草稿保护、跨会话引用与导出**：在输入框无补全浮层时按 `Up` / `Down` 可逐条回溯已提交的提示词历史并在回退到底部时恢复未提交草稿（自动排除含密钥或授权回调参数的输入）；支持 `@session:<id>` 或 `@` 补全跨会话引用，支持 `/copy` 一键复制最新助手回复，以及 `/export <file>.md` 与 `/export <file>.zip`（导出标准 PKZIP 会话日志归档包）。
- **会话重命名、置顶、归档与轮次精确分支**：在会话面板（`Ctrl+O` 或 `Ctrl+X l`）中支持全文搜索、`Ctrl+E`（或 `F2`）内联重命名、`Ctrl+F` 创建分支、`Ctrl+T` 置顶、`Ctrl+A` 归档与 `Ctrl+H` 显示已归档会话；按 `Tab` 切至 `轮次大纲`（或执行 `/timeline`）后，按 `Enter` 可跳转到指定历史轮次，按 `f` 可按该轮对应的事件序号创建轮次精确分支会话（等价于 `/fork [seq]`）。
- **子代理引导、协作团队看板、可编程工具调用（PTC）工作流与插件市场**：在任务面板（`Ctrl+X j`）中，`子代理` 分栏展示并发槽位占用与运行耗时，支持按 `s` 向运行中子代理发送实时 `steer` 引导指令、按 `x` 中断子代理、按 `Enter` 切入子代理会话；`协作看板` 分栏（或 `/team`）展示团队任务归属、阻塞依赖与写入范围并支持按 `e` 切换团队开关；`后台与工作流` 分栏实时展示后台作业以及由 `@deepseek-ai/dsh-workflow-ptc` 驱动的可编程工具调用（Programmatic Tool Calling，简称 PTC）工作流 `workflow/*` 编排阶段、活跃代理计数与最新日志。在插件面板（`Ctrl+X s` 或 `/market`）切至 `插件市场` 分栏即可在线检索索引并按 `Enter` 一键安装扩展包；在模型面板（`Ctrl+X m`）展示模型上下文窗口（如 `128k`）与 `图像` 多模态标记，并支持在 `Agent 预设` 分栏切换代理预设与沙箱权限预设。

## 宿主能力映射与纯终端物理边界矩阵

下表列出 `deepseek-harness` 全部非浏览器宿主能力在 `@local/dsh-opencode-tui`（`v0.7.0`）中的对应入口，以及桌面或浏览器专属模块在纯终端环境下的物理边界：

| 宿主能力域 | 上游宿主包或服务接口 | 终端界面对应入口与交互方式 | 物理边界与终端适配方式 |
| --- | --- | --- | --- |
| 代理循环、流式输出与计划审阅 | `@deepseek-ai/dsh-agent`、`@deepseek-ai/dsh-agent-loop`、`planMode`、`approval/request`、`user-questions/request` | 流式 Markdown 与单行折叠推理块、`Shift+Tab` 模式切换、输入框上方单槽 FIFO 审批/多选提问/计划审阅内联抽屉 | 纯终端无损承载，零浏览器依赖 |
| 官方账号与多提供商凭证认证 | `@deepseek-ai/dsh-deepseek-account`、`@deepseek-ai/dsh-host-webserver`、`@deepseek-ai/dsh-credentials`、`@deepseek-ai/dsh-authorization`、`@deepseek-ai/dsh-cli-accounts` | `Ctrl+X a` / `/login` 账号中心：本地两步自动拉起浏览器、远程 SSH 三步免隧道回调粘贴向导、`ssh -L` 端口转发、API 密钥掩码录入与连接器状态 | 远程无桌面 SSH 主机无法直接弹出本地浏览器窗口，通过 OSC-52 一键复制与严格回环 `Host` 保真中继闭环 |
| 多模态图像、文件附件与交付物 | `@deepseek-ai/dsh-attachments`、`@deepseek-ai/dsh-file-reference-local`、`@deepseek-ai/dsh-deliverable-file-references`、`@deepseek-ai/dsh-tool-present`、`image/offload` | `@` 路径检索、待发送附件栏、对话流 `<image protocol="auto">` 内联缩略图、`[图像已卸载]` 降级占位、轮次交付物卡片、`Ctrl+X i` / `/images` 全屏预览弹窗 | 自动按 Kitty、Sixel、24 位真彩色半块三级协议协商；非像素图形终端与 `tmux` 自动回退至真彩色半块渲染 |
| 上下文窗口计量与全会话遥测 | `tokenMeter`、`contextPressure`、`contextBreakdown`、`tokenUsage`、`@deepseek-ai/dsh-session-stats` | 单栏底栏与双栏侧栏剩余容量显示、`Ctrl+X u` / `/context` / `/stats` 16 格容量条、系统/工具/消息令牌拆解、缓存命中率、平均首字延迟与解码 `tok/s` | 宿主未返回计费金额时不伪造美元费用；未知第三方模型无显式窗口元数据时不伪造窗口上限 |
| 会话检索、轮次大纲、分支与归档导入导出 | `@deepseek-ai/dsh-session-query`、`@deepseek-ai/dsh-session-query-sqlite`、`@deepseek-ai/dsh-session-turn-outline`、`@deepseek-ai/dsh-session-log-export`、`@deepseek-ai/dsh-deepseek-chat-import`、`@deepseek-ai/dsh-workspace` | `Ctrl+O` / `/sessions` / `/timeline`：全文检索、重命名、置顶、归档、最新轮或指定事件序号精确轮次分支、轮次跳转、`.md` 与 `.zip` 导出、对话归档导入 | SQLite 全文索引采用宿主缓存目录 `dshHomePath('cache', 'session-query.sqlite')` 与首次搜索惰性打开（`openAt: "first-search"`），兼顾跨会话持久检索与零冷启动阻塞 |
| 持久终端与沙箱权限预设 | `@deepseek-ai/dsh-terminal`、`@deepseek-ai/dsh-terminal-bash`、`permissionPresets`、`agentPresets` | `!command` 会话级持久 PTY（保留工作目录与环境变量）、可折叠输出与退出码、运行期权限切换拦截与空闲期自动关停重建 | 内联输出面板面向非全屏命令行工具，不在内联卡片内部嵌套运行 `vim`、`tmux`、`htop` 等全屏交替缓冲区程序 |
| 子代理、团队协作看板、目标、PTC 工作流与定时任务 | `subagents`、`agentTeams`、`goals`、`jobs`、`@deepseek-ai/dsh-schedule`、`@deepseek-ai/dsh-workflow-ptc`（`workflow/*`）、`actionCards` | 输入框上方动态会话目标状态栏、对话流动作提案卡片、`Ctrl+X j` / `/tasks` / `/team` 五分栏面板（子代理槽位与实时引导/中断、协作看板、后台作业与 PTC 工作流、定时任务） | 纯终端完整承载全部并发编排与中途引导操作 |
| 插件管理、插件市场、MCP、技能、差异与文档工具 | `pluginManager`、`@deepseek-ai/dsh-plugin-market`、`@deepseek-ai/dsh-mcp-manager`、`skills`、`@deepseek-ai/dsh-workspace-changes`、`@deepseek-ai/dsh-office-kit`、`@deepseek-ai/dsh-tool-document` | `Ctrl+X s` / `/market`（已装插件启停与核心自保护、插件市场检索安装、Schemastery 8 类控件实时配置）、`Ctrl+X v` MCP 面板、`Ctrl+X k` 技能面板、`Ctrl+X g` 统一差异查看器 | Office/PDF/HTML 等富格式产物由宿主工具在工作区生成并通过交付物卡片提供路径复制与外部程序打开，不在终端内渲染浏览器 DOM 或 Electron 桌面投屏窗口（`electron`、`cua-macos`、`cua-windows`、`shared-texture`、`web-frontend` 均不挂载） |

## 快捷键参考

### 直接快捷键

| 快捷键 | 功能说明 |
| --- | --- |
| `Ctrl+P` | 打开分组命令面板 |
| `Ctrl+O` | 打开会话列表、轮次大纲与归档导入面板 |
| `Shift+Tab` | 同步循环切换协作模式（`followup` / `steer` / `plan`） |
| `Alt+Enter` | 以实时插话模式提交当前草稿 |
| `Up` / `Down` | 无补全浮层时逐条回溯已提交输入历史或恢复未发送草稿；浮层或列表内移动高亮项 |
| `Esc` | 按层依次关闭当前补全浮层、管理弹窗或内联确认抽屉，或在无浮层时中断运行中的终端命令与模型轮次 |
| `Ctrl+C` | 无弹窗且存在运行中的 `!command` 时中断该终端命令；其他场景下安全回收渲染器并退出应用 |
| `Ctrl+D` | 在无弹窗主界面下安全回收渲染器并退出应用；在只读列表与差异视图中用于半页向下翻页 |
| `Ctrl+Q` | 安全回收渲染器并退出应用 |

### `Ctrl+X` 前缀快捷键（全部 20 项）

| 组合键 | 功能说明 |
| --- | --- |
| `Ctrl+X a` | 打开账号、凭证与授权中心 |
| `Ctrl+X m` | 切换模型、推理强度与代理/权限预设 |
| `Ctrl+X l` | 打开会话列表、轮次大纲与归档导入 |
| `Ctrl+X n` | 新建会话 |
| `Ctrl+X t` | 切换主题配色 |
| `Ctrl+X d` | 切换深色与浅色模式 |
| `Ctrl+X s` | 打开已装插件、插件市场与实时配置 |
| `Ctrl+X u` | 打开剩余上下文构成与会话统计概览 |
| `Ctrl+X v` | 打开 MCP 服务管理 |
| `Ctrl+X i` | 打开终端全屏图像预览弹窗 |
| `Ctrl+X k` | 打开技能目录 |
| `Ctrl+X j` | 打开目标、子代理、协作看板、PTC 工作流与定时任务 |
| `Ctrl+X g` | 打开工作区变更与统一差异 |
| `Ctrl+X h` | 打开快捷键与命令帮助 |
| `Ctrl+X p` | 切换计划协作模式 |
| `Ctrl+X e` | 循环切换模型推理强度 |
| `Ctrl+X b` | 切换右侧状态栏（窄屏下打开状态概览） |
| `Ctrl+X c` | 压缩当前会话上下文 |
| `Ctrl+X r` | 展开或折叠思考过程 |
| `Ctrl+X q` | 退出终端界面 |

## 源码模块结构

| 目录或文件 | 职责说明 |
| --- | --- |
| `src/types.ts` | 全部界面状态、图形能力、上下文构成与遥测统计、图像预览、交付物、动作卡片、子代理与团队看板、插件市场及桥接控制器类型定义 |
| `src/theme/opencode-theme.ts` | 6 套双模式主题色板、无双宽字符损耗背景调暗、首页半块像素字标、固定列宽无损分行、东亚双宽字符终端列宽测量与 20 项 `Ctrl+X` 快捷键状态机 |
| `src/bridge/adaptive-schema.ts` | Schemastery JSON Schema 控件投影、终端列宽与 Kitty/Sixel/半块图形协议及复用器检测、图像与文件附件块提取及工具视图标准化 |
| `src/bridge/host-services.ts` | 本地浏览器自动拉起登录、双模式 SSH 回调校验与 `Host` 保真中继、OSC-52 剪贴板、API 密钥与 OAuth 授权流、持久 PTY 及暂存附件管理 |
| `src/bridge/fleet-bridge.ts` | 剩余上下文窗口与构成/缓存/吞吐率计算、会话检索/重命名/分支/置顶/归档、子代理引导与中断、团队看板、动作卡片、插件市场及工作区差异桥接 |
| `src/bridge/cordis-store.ts` | Cordis 响应式状态同步、交付物与 `workflow/*` 事件投影、图像异步水合与卸载降级、脱敏输入历史、`.zip` / `.md` 导出、回环回调拦截与斜杠命令路由 |
| `src/components/markdown.tsx` | 终端原生 Markdown 块级渲染与面板色代码块展示 |
| `src/components/tool-cards.tsx` | 单行可展开内联工具行、块级工具与持久终端面板，以及工具结果内联 `<image>` 缩略图与卸载占位行 |
| `src/components/transcript.tsx` | 首页像素字标、对话流内联 `<image>` 缩略图与文件附件条、轮次交付物卡片、动作提案卡片、轮次跳转同步与单行推理块折叠 |
| `src/components/prompt-bar.tsx` | 条件单行会话目标状态栏、暂存 `@image` / `@file` 移除栏、`Up` / `Down` 输入历史回溯与草稿恢复、双向悬浮 `/` `@` 补全及剩余上下文底栏 |
| `src/components/inline-sheets.tsx` | 单槽位 FIFO 内联工具权限审批、多选提问与计划审查抽屉 |
| `src/components/toast.tsx` | 右上角绝对定位纯文本轻提示浮层组件（`top=1, right=2`，3 秒自动消失，零输入框遮挡与零布局抖动） |
| `src/components/dialogs.tsx` | 低密度单层弹窗容器、分组命令面板、会话重命名/分支/置顶/归档/轮次大纲、模型容量与预设面板、16 格上下文构成与统计概览弹窗及全屏 `<image>` 图像预览弹窗 |
| `src/components/fleet-dialogs.tsx` | 分步式本地与远程 SSH 账号凭证中心、目标/子代理引导/团队协作看板/PTC 工作流/定时任务面板，以及已装插件/插件市场/实时配置面板 |
| `src/app.tsx` | 居中首页（`v0.7.0` 底栏）与双栏会话视图装配、`120` 列阈值条件右侧栏（含剩余容量与交付物分区）、图形能力同步与分层键盘焦点仲裁 |
| `src/index.tsx` | Cordis 插件同步入口、`--port` 等命令行参数解析、渲染器图形能力采集、非交互式终端启动守卫与幂等超时资源回收 |

## 自动化测试套件

测试套件位于 `tests/` 目录，基于 Vitest 与 `@opentui/core/testing` 无头终端渲染器执行：

| 测试文件 | 覆盖范围 |
| --- | --- |
| `tests/adaptive-schema.spec.ts` | Schemastery 配置投影、终端 Kitty/Sixel/半块图形协议与复用器检测、图像与文件附件块提取、工具视图归一化及 `120` 列侧栏阈值检测 |
| `tests/cordis-store.spec.ts` | Cordis 桥接状态机、`deliverables/presented` 与 `workflow/*` 生命周期投影、输入历史脱敏记录、全量 `v0.7.0` 斜杠命令路由、OSC-52 复制及回环回调拦截 |
| `tests/keymap-and-theme.spec.ts` | 6 套校准主题色板、20 项 `Ctrl+X` 组合键、剩余上下文摘要与 16 格容量条格式化、图形协议标签格式化、`--port` 参数及无头快捷键传播 |
| `tests/startup-and-auth.spec.ts` | 真实 Cordis 官方账号服务、本地回环服务与授权服务下的本地自动拉起浏览器登录、`ssh -L` 转发端口登录、免隧道粘贴中继登录、SSRF 零网络请求拦截及密钥脱敏 |
| `tests/host-parity.spec.ts` | `cordis.patch.yml` 组合（含 `v0.7.0`、`session-query-sqlite` 惰性首搜与 `plugin-market`）、上下文窗口与会话遥测全公式校验、持久 PTY 与权限围栏、会话重命名/分支/归档/置顶、`.zip` 导出、子代理引导、团队看板、插件市场与动作卡片 |
| `tests/ux-layers-and-frames.spec.ts` | 六视口首页与会话渲染、真实 PNG 缓冲 `<image>` 半块像素解码与 `[图像已卸载]` 断言、全屏图像预览弹窗协议切换与背景双宽中文保留、剩余上下文与状态拆解弹窗、会话目标状态栏、多步输入历史回溯与草稿恢复、全套管理弹窗交互，以及界面文案与发布文档格式校验 |
| `tests/v060-hci-architecture.spec.ts` | 三栏模型树选择器（提供商排序、分词检索、原子级模型与推理强度提交）、7 项斜杠深链子视图路由、只读工具聚合折叠、窄屏抽屉高度守恒、嵌套配置编辑与中文状态本地化 |
| `tests/v060-adversarial-and-fuzz.spec.ts` | 多视口极端尺寸抗碰撞压力测试、真实桥接按键深链遍历，以及基于属性的终端列宽单调性与行高守恒模糊测试 |
| `tests/v070-upstream-and-ssh-parity.spec.ts` | 上游 `modelController.catalog()` 1:1 模型目录与徽章对齐、`OFF_HIDDEN_PROVIDERS` 推理档位过滤、`/effort` 与 `/plan` 防泄漏、`--port` 命令行解析、SSH 活跃登录重置与无协议头回调中继、定时任务会话激活及多视口零双重截断回归校验 |
