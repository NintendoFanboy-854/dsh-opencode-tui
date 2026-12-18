# DeepSeek Harness 交互式终端界面 (`@local/dsh-opencode-tui`, v0.9.0)

`@local/dsh-opencode-tui` 基于 Node.js 26（`@opentui/core@0.9.13` 与 `@opentui/solid@0.9.13`）将完整终端交互路由树挂载于 135 插件规模的 DeepSeek Harness（`@deepseek-ai/dsh` `v0.3.0-rc.2`）Cordis 运行时之上。

`v0.9.0` 完成全界面原生中文化（默认 `zh-CN`）、完整 DeepSeek 品牌重塑（`DEEPSEEK` 半块像素徽标、默认 `deepseek` 配色主题、窗口标题统一为 `DeepSeek`、用户可见界面 `0` 处旧品牌残留）、全局斜杠命令与 `Ctrl+P` 命令面板零重复治理（`49` 项唯一面板命令、`25` 项核心斜杠命令与别名 `100.0%` 可用）、低延迟提示词准入（真实伪终端发送准入 P95 `28.84 ms`、进程内适配层微基准 P95 `0.85 ms`）与 16 毫秒帧合并流式渲染，以及四种统一资源标识符协议的 24 位真彩色半块终端图片直出渲染（实测覆盖 `8` 处真彩图像视图，`10/10` 组在线压测全部通过）。

## 架构概览

本软件包通过四层职责分离实现终端视图组件与 DeepSeek Harness 宿主服务的进程内直连：

1. **命令行引导与生命周期管理 (`src/index.tsx`)**：解析命令行参数，对 `--permission-mode` 执行大小写无关的沙盒权限预设归一化（将 `yolo`、`full-access`、`bypassPermissions`、`bypass`、`bypass-permissions`、`allow-all`、`unrestricted` 统一映射为底层 `danger-full-access`，将 `plan-only`、`readonly` 映射为 `read-only`，将 `default`、`ask` 映射为 `workspace-write`），以无头宿主模式启动 `@deepseek-ai/dsh-app-boot`（`['@deepseek-ai/dsh-base', '@local/dsh-opencode-tui']`），绑定 `.volatile()` 实时偏好同步，并在 `SIGINT`、`SIGHUP` 与 `/exit` 退出路径上强制执行有界终端清理。
2. **进程内协议适配与扩展功能插件 (`src/dsh-adapter/`)**：
   - `router.ts`、`session-routes.ts`、`fleet-routes.ts`、`interaction-routes.ts`、`catalog-routes.ts`、`auth-routes.ts`、`media-store.ts` 与 `event-bus.ts` 在内存进程内实现 REST 接口与服务端事件流（`http://dsh.local`），消除回环网络套接字序列化开销。
   - `fleet-routes.ts` 在运行期 `/permission`（中文别名 `/权限`）切换路径上复用与命令行一致的权限预设归一化规则，确保通过弹窗选项或命令别名传入 `yolo`、`full-access`、`bypassPermissions` 时同样收敛至宿主 `danger-full-access` 策略。
   - `catalog-routes.ts` 严格分离服务端技能命令目录（`GET /api/command`，暴露 `goal`、`office`、`ts-audit` 等技能命令）与前端交互弹窗命令，配合插件能力门控消除重复命令注册。
   - `plugins/dsh-features.tsx` 注册扩展特性插件，提供权限策略、代理角色预设、多代理团队协作看板、定时任务、插件市场、对话归档导入、回复质量评价与图片文档画廊等原生中文弹窗及右侧栏概览。
3. **Cordis 状态存储与服务桥接 (`src/bridge/`)**：
   - `cordis-store.ts` 将实时会话转录流、推理思考块、工具调用卡片、权限审批、规划模式审批表单、子代理层级、团队任务写范围冲突、标准输入输出模型上下文协议（MCP）服务器状态与 Git 变更投影为 SolidJS 响应式状态。
   - `fleet-bridge.ts` 与 `host-services.ts` 对接 `agentHost`、`agentPresets`、`permission`、`mcpManager`、`schedule`、`pluginMarket`、`deepseekChatImport`、`messageFeedback`、`workingDirectory`、`attachments` 与脱敏会话导出服务。
4. **终端界面路由与 Node.js 26 兼容垫片 (`src/upstream/`)**：
   - 包含首页（`Home`）、会话页（`Session`）、响应式侧边栏（`Sidebar`）、多模态输入框（`Prompt`）、命令面板（`DialogCommand`）、账号与密钥中心（`DialogIntegration`）、系统状态诊断（`DialogStatus`）、旁路非历史提问（`DialogBtw`）、图片查看器（`MediaViewer` 与 `DialogImagePreview`）及 `34` 套真彩色主题定义。
   - 内置 `14` 个 Node.js 26 原生运行时垫片，编译产物 `dist/index.js` 零外部非标运行时依赖。

## 定量与数学规范

### 上下文窗口单调下界计费模型

部分模型提供方在流式中间分片省略累计词元统计，直到回合结束事件才补齐字段。为避免右侧栏上下文仪表在流式输出中途跳零，桥接层将宿主上下文压力探针、累计提供方用量、可见历史回合统计与上下文结构分项结合计算。

设提供方上报的未命中缓存输入词元数为 $T_{\text{uncached}} \ge 0$，缓存读取词元数为 $T_{\text{cache,read}} \ge 0$，缓存写入词元数为 $T_{\text{cache,write}} \ge 0$，输出词元数为 $T_{\text{out}} \ge 0$，则累计上报用量为 $T_{\text{usage}} = T_{\text{uncached}} + T_{\text{cache,read}} + T_{\text{cache,write}} + T_{\text{out}}$。设宿主 `tokenMeter` 或 `contextPressure` 探针上报的实时压力词元数为 $T_{\text{meter}} \ge 0$，当前会话可见助手回合已记录的最大单步累计词元数为 $T_{\text{hist}} \ge 0$，系统提示词、工具声明与消息块的结构分项总和为 $T_{\text{breakdown}} = \max(0,\, T_{\text{sys}} + T_{\text{tools}} + T_{\text{msg}})$，当前激活模型的上下文窗口容量为 $T_{\text{max}} > 0$（单位均为词元）。主估值 $T_{\text{primary}}$ 与有效已用词元数 $T_{\text{used}}$ 按如下优先级分层回退：

$$T_{\text{primary}} = \begin{cases} T_{\text{meter}}, & \text{若宿主压力探针已上报数值} \\ T_{\text{usage}}, & \text{若探针未上报且 } T_{\text{usage}} > 0 \\ T_{\text{hist}}, & \text{其余流式中间态} \end{cases}$$

$$T_{\text{used}} = \begin{cases} T_{\text{breakdown}}, & \text{若 } T_{\text{primary}} = 0 \text{ 且 } T_{\text{breakdown}} > 0 \\ \max\left(0,\, T_{\text{primary}}\right), & \text{其余情形} \end{cases}$$

记 $\operatorname{round}(\cdot)$ 为标准四舍五入取整（对应 `Math.round`），剩余可用容量 $T_{\text{rem}}$ 与窗口占用百分比 $U_{\%}$（保留至 $0.1\%$ 精度，紧凑侧边栏头部按整数百分比展示）定义为：

$$T_{\text{rem}} = \max\left(0,\, T_{\text{max}} - T_{\text{used}}\right), \qquad U_{\%} = \min\left(100,\, \frac{1}{10}\operatorname{round}\left(\frac{1000\, T_{\text{used}}}{T_{\text{max}}}\right)\right)$$

上述定义在流式输出、上下文压缩与断点恢复全过程中保持 $0 \le T_{\text{used}}$、$0 \le T_{\text{rem}} \le T_{\text{max}}$ 以及 $0 \le U_{\%} \le 100$。

### 提示词快速准入与 16 毫秒帧合并流式同步

为将回车提交至输入框草稿清空的伪终端准入尾延迟控制在 $60\text{ ms}$ 以内，并在高吞吐流式输出（实测超过 $250\text{ tok/s}$）期间维持 60 帧每秒的终端绘制响应，适配层采用两项定时与缓存约束：

1. **条件化模型与模式切换**：仅当请求中的 `(providerID, modelID, variant)` 或协作模式（`plan` 与 `build`）相较当前桥接状态实际发生变化时才调用底层切换接口，避免每次发送触发冗余异步往返；同时对服务侧快照与工作区 `git status` 及 `git diff` 启用单飞合并与生存期缓存。实测 20 次进程内适配层准入微基准的 P95 耗时为 `0.85 ms`（`0.852 ms`），20 次真实伪终端回车准入采样（含 16 次斜杠控制命令与 4 轮在线高频流式并发入队，冷启动首轮提交 `17.25 ms`）的综合发送准入 P95 延迟为 `28.84 ms`（`28.837 ms`）。
2. **16 毫秒帧窗口事件合并**：设流式同步批处理周期为 $\Delta t_{\text{batch}} = 16\text{ ms}$。在同一时间窗口 $[t,\, t + \Delta t_{\text{batch}})$ 内到达的 $k \ge 1$ 次底层状态变更仅调度一次差异化服务端事件刷新，使每秒状态投影频率 $f_{\text{sync}}$ 满足：

$$f_{\text{sync}} \le \frac{1000\text{ ms}}{\Delta t_{\text{batch}}} = 62.5\text{ Hz}$$

当发生用户主动提交、回合结束或显式查询时，同步队列立即直通刷新（跳过等待定时器），兼顾低提交延迟与流式吞吐稳定性。

### 墙钟有界终端退出清理

交互式会话退出时可能同时持有活跃的标准输入输出 MCP 子进程、后台作业监控器与周期性定时任务，而宿主进程对交互式退出的外层强制超时上限为 $D_{\text{host}} = 2000\text{ ms}$。

设进入 `teardown()` 的单调时钟时刻为 $t_0$，清理函数返回控制权的时刻为 $t_{\text{exit}}$。终端渲染器恢复（重置鼠标追踪、括号粘贴模式、Kitty 键盘协议栈与备用屏幕缓冲区）分配独立异步预算 $d_{\text{renderer}} = 550\text{ ms}$；前端树卸载、渲染器恢复与 Cordis 桥接释放并行包裹于异步等待上限 $d_{\text{async}} = 620\text{ ms}$ 的 `Promise.race` 中（底层定时器调用 `unref()` 并在 `finally` 中清除）。记同步事件循环排空与副作用钩子释放开销为 $\delta_{\text{sched}} \ge 0$，则总退出墙钟耗时 $t_{\text{teardown}} = t_{\text{exit}} - t_0$ 满足：

$$t_{\text{teardown}} = t_{\text{exit}} - t_0 \le d_{\text{async}} + \delta_{\text{sched}} < D_{\text{host}} = 2000\text{ ms}$$

在全部 10 组真实伪终端在线接口压测场景中，实测 `teardown_ms` 均处于 `194.76 ms`（场景 8）至 `833.88 ms`（场景 6，含多轮后台作业与审批状态清理）区间，全部显著低于宿主 `2000 ms` 强制退出上限。

## 核心界面与命令参考

### 四种图片资源协议的终端真彩色半块渲染

默认配置开启 `rich_media: true` 与 `session.image_preview: true`。终端媒体解码管线同时支持以下四种统一资源标识符（URI）格式，并在输入框上方草稿预览条、对话流用户与工具消息内联缩略图、以及 `/images` 全屏查看器中使用 `▀` 与 `▄` 上下半块字符配合 24 位真彩色前景色与背景色直接光栅化渲染：

- **内容寻址内存缓存 (`media:<sha256>`)**：由 `DshMediaStore` 按字节流计算 SHA-256 摘要注册，零磁盘重读。
- **进程内媒体端点 (`http://dsh.local/api/dsh/media/<sha256>` 与 `/api/experimental/media/<sha256>`)**：通过进程内路由直接返回 `Uint8Array` 二进制响应与精确 MIME 响应头。
- **本地文件统一资源定位符 (`file:///...` 与工作区路径)**：支持终端括号粘贴本地图片路径与 `@图片路径` 引用。
- **内联编码数据 (`data:image/<subtype>;base64,...`)**：前端剪贴板或草稿粘贴生成的内联图片数据在提交时自动解析字节流与媒体类型，同步注入多模态模型输入块、会话消息附件与 `/images` 画廊。

### 主要交互路由与内置命令

| 类别 | 触发方式与命令 | 功能说明 |
| :--- | :--- | :--- |
| **账号与模型** | `/account`（别名 `/connect`、`/login`、`/apikey`） | 统一打开账号与 API 密钥管理中心，支持 DeepSeek 账号登录及 DeepSeek API、OpenRouter、Anthropic、OpenAI、Google Gemini 等多服务商密钥配置与实时模型发现。 |
| **模型与主题** | `/model`（`/models`）、`Ctrl+T`、`/theme`（`/themes`） | 切换在线模型、循环切换推理强度（`low`、`medium`、`high`、`xhigh`），并在 `deepseek`、`tokyonight`、`catppuccin` 等 `34` 套真彩色主题间零重建热切换。 |
| **会话与目录** | `/new`（`/clear`、`/reset`）、`/cd <dir>`（`/open`） | 新建或清空当前对话；动态切换当前会话工作目录并同步更新底层 `workingDirectory` 服务，后续终端工具直接在新目录执行。 |
| **旁路与历史** | `/btw <问题>`、`/sessions`、`/timeline`、`/undo`、`/redo` | `/btw` 基于当前上下文发起实时旁路问答弹窗且不写入主会话历史；`/sessions` 支持中文全文检索；`/timeline` 支持按回合跳转与分支派生；`/undo` 与 `/redo` 撤销或重做最近回合。 |
| **压缩与导出** | `/compact`、`/export [path.md\|path.zip]`、`/import` | 压缩长上下文并生成持久化检查点；导出自动脱敏的 Markdown 对话记录（自动擦除授权令牌与各类 API 密钥）或 `.zip` 归档；导入历史对话归档并提供中文校验提示。 |
| **诊断与统计** | `/status`（`/debug`）、`/usage`（`/stats`）、`/reload`（`/restart`） | 查看系统服务连接诊断、累计词元与缓存命中统计，以及热重载配置与插件状态。 |
| **权限与协作** | `/permission`（`/权限`）、`/preset`、`/team`、`/schedule`、`/market`、`/feedback`、`/images` | 切换沙盒权限策略（支持 `read-only`、`workspace-write`、`auto` 及 `yolo`、`full-access`、`bypassPermissions` 归一化至 `danger-full-access` 全自动放行模式）、首轮对话前选择角色预设（首轮后自动锁定）、查看多代理团队看板与写范围冲突、管理定时任务、浏览插件市场中文索引、提交回复评价及全屏浏览真彩图片画廊。 |

## 安装、构建与使用

### 运行环境要求

- 支持 UTF-8 与 24 位真彩色的 Linux 或 macOS 交互式终端
- Node.js `>= 26.13.1`
- 已安装完整 DeepSeek Harness 运行时依赖

### 类型检查、构建与单元测试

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

常用命令行选项（`src/index.tsx`）：

- `--cwd <dir>`：指定新建会话的初始工作目录。
- `-r, --resume <id>`：按会话标识冷恢复持久化会话，完整保留对话历史、压缩检查点与待办列表。
- `-m, --model <spec>`：指定初始模型或 `provider/model`（如 `deepseek-official/deepseek-flash` 或 `deepseek-official/deepseek-v4-pro`）。
- `--effort <level>`：指定初始推理强度等级（`low`、`medium`、`high`、`xhigh`）。
- `--permission-mode <preset>`：指定初始沙盒权限预设，支持标准值 `read-only`（兼容 `plan-only`、`readonly`）、`workspace-write`（兼容 `default`、`ask`）与 `danger-full-access`（兼容 `yolo`、`full-access`、`bypassPermissions`、`bypass`、`bypass-permissions`、`allow-all`、`unrestricted` 全自动放行别名，与运行期 `/permission` 归一化规则完全一致）。
- `--theme-name <name>`：指定初始主题名称（默认 `deepseek`，另支持 `tokyonight`、`catppuccin`、`dracula`、`gruvbox`、`nord` 等；运行期可通过 `/themes` 切换全部 `34` 套内置主题）。
- `--theme <dark|light>`：指定亮暗模式（默认 `dark`，未传 `--theme-name` 时亦接受合法主题名称）。
- `--locale <zh-CN|en-US>`：指定界面语言（默认 `zh-CN`）。
- `--port <port>`：指定本地回环 OAuth 回调端口（`1` 至 `65535`，`0` 为系统分配临时端口）。

## 验证矩阵

### 自动化测试套件

执行 `npm test`（`vitest run --environment node`）覆盖路由挂载、启动鉴权、权限别名归一化、快捷键与主题热更新、流式块投影、子代理无损切换、伪终端滚动与窗口缩放、敏感凭据脱敏及随机模糊测试。

### 10 组真实伪终端在线 DeepSeek API 全面压测 (`140x42` 真彩色网格)

除离线单元测试外，`dist/index.js` 在 Linux 内核 `pty.openpty()`（`140x42` 真彩色终端几何尺寸）下直连在线 `https://api.deepseek.com`（实测发现并调用 `deepseek-flash` 与 `deepseek-v4-pro`）完成 `10/10` 组端到端压测：

| 压测场景 | 端到端实测覆盖范围 | 关键实测指标与结果 |
| :--- | :--- | :--- |
| **场景 1：无密钥冷启动、`/account` 在线录入与多轮中文流式对话** | 无密钥冷启动进入中文首页（`DEEPSEEK` 像素徽标），通过 `/account` 录入在线密钥，自动发现 `deepseek-flash` 与 `deepseek-v4-pro` 并完成 `2` 轮中文对话。 | 通过（完成 `2` 轮对话，旧品牌残留 `0` 处，退出耗时 `588.61 ms`） |
| **场景 2：全局命令去重与 25 项核心弹窗及别名巡检** | 校验 `GET /api/command`（`3` 项技能命令）、`Ctrl+P` 全局命令面板（`49` 项唯一标题）与侧边栏工作区路径零重复，逐一打开并验证 `25` 项斜杠命令与别名弹窗。 | 通过（面板唯一命令 `49` 项，重复命令 `0` 项，命令可用率 `100.0%`，退出耗时 `257.99 ms`） |
| **场景 3：提示词发送准入延迟与 60 帧流式并发队列压测** | 执行 `20` 次进程内适配层准入微基准，以及 `16` 次伪终端斜杠控制命令与 `4` 轮在线高频流式并发入队共 `20` 次伪终端回车准入采样。 | 通过（发送准入 P95 `28.84 ms <= 60 ms`，适配器微基准 P95 `0.85 ms`，退出耗时 `322.63 ms`） |
| **场景 4：四种图片协议真彩色半块内联与 `/images` 全屏画廊** | 通过终端括号粘贴本地多张四象限测试图，完成 `2` 轮多模态在线问答，覆盖 `media:`、`http://dsh.local`、`file://` 与 `data:image/png;base64` 四类协议并在草稿条、对话流贴片与 `/images` 全屏查看器间切换浏览。 | 通过（验证 `8` 处真彩半块图像视图，单视图最高 `2844` 个彩色半块单元，退出耗时 `628.62 ms`） |
| **场景 5：中文 Office 四件套在线生成与内联图表光栅预览** | 在线调用文档套件生成中文 `.docx`（`38016` 字节，含表格）、`.xlsx`（`5802` 字节，含 `=AVERAGE` 公式）、双页 `.pptx`（`31988` 字节）、`.pdf`（`120929` 字节，`%PDF-1.4`）与 `1600x1000` 图表 `.png`（`85584` 字节），并在终端内联渲染真彩图表。 | 通过（`5` 类文件结构校验全部有效，内联图表 `194` 个彩色半块、`22` 种独立色彩，退出耗时 `234.47 ms`） |
| **场景 6：规划模式表单审批、权限弹窗、待办侧栏与目标追踪** | 进入规划模式触发规划方案审批表单，验证执行权限确认弹窗交互、`/ts-audit` 中文待办列表、后台服务作业生命周期与 `/goal` 目标闭环。 | 通过（完成 `4` 轮交互，旧品牌残留 `0` 处，退出耗时 `833.88 ms`） |
| **场景 7：多代理团队看板、写范围冲突告警与预设首轮锁定** | 启用 `/team` 创建 `2` 个共享 `src/core-schema.ts` 写范围的并发任务与 `2` 个子代理会话，验证写范围冲突检测、子代理无损检视与首轮后预设锁定提示。 | 通过（冲突检测准确触发，父会话销毁次数 `0` 次，退出耗时 `271.78 ms`） |
| **场景 8：标准输入输出 MCP 服务、插件市场、主题热切与定时触发** | 挂载本地 JSON-RPC 标准输入输出 MCP 工具与资源，验证 `/mcp` 与 `/market` 中文索引面板，执行 `3` 套主题 `.volatile()` 热切换（渲染实例代数保持 `1`），并触发实时 `/schedule` 定时任务。 | 通过（采样 `3` 组独立主题背景色，定时任务准时触发，退出耗时 `194.76 ms`） |
| **场景 9：上下文压缩、中文归档校验、脱敏导出、检索与冷恢复** | 在线执行 `/compact` 上下文压缩、`/feedback` 评价、`/import` 归档中文校验、`/export` 脱敏导出、`/sessions` 中文检索、`/timeline` 时间线查看及跨进程 `--resume` 冷恢复。 | 通过（导出文件敏感密钥泄漏 `0` 处，旧品牌残留 `0` 处，退出耗时 `323.32 ms`） |
| **场景 10：`/btw` 实时非历史旁路问答、`/cd` 运行时目录同步与撤销重做** | 植入会话校验串后通过 `/btw` 弹窗完成在线核验且主会话回合数零增长；执行 `/cd sub_pkg` 后调用在线终端命令 `pwd` 验证真实目录切换；完成脱敏导出及 `/undo`、`/redo` 往返。 | 通过（接口 `404` 错误 `0` 次，密钥泄漏 `0` 处，退出耗时 `356.16 ms`） |
