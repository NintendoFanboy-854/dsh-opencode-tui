# DeepSeek Harness 交互式终端界面 (`@local/dsh-opencode-tui`, v0.9.3)

`@local/dsh-opencode-tui` 基于 Node.js 26（`@opentui/core@0.9.18`、`@opentui/solid@0.9.18` 与 `@opentui/keymap@0.9.18`）将完整终端交互路由树挂载于 135 插件规模的 DeepSeek Harness（`@deepseek-ai/dsh` `v0.3.0-rc.2`）Cordis 运行时之上。

`v0.9.0` 完成全界面原生中文化（默认 `zh-CN`）、完整 DeepSeek 品牌重塑（`DEEPSEEK` 半块像素徽标、默认 `deepseek` 配色主题、窗口标题统一为 `DeepSeek`、用户可见界面 `0` 处旧品牌残留）、全局斜杠命令与 `Ctrl+P` 命令面板零重复治理（`49` 项唯一面板命令、`25` 项核心斜杠命令与别名）、低延迟提示词准入与 16 毫秒帧合并流式渲染，以及四种统一资源标识符协议的 24 位真彩色半块终端图片直出渲染。

`v0.9.1` 在此基础上引入 Markdown 多图原位内联渲染与 `read` / `view_file` 内部检视工具静默过滤、`64 MB` 有界媒体缓存与退出自动清理、250,000+ 词元长历史与主目录级工作区下的 `16 ms` 宏任务回车准入，以及单步上下文窗口占用与单轮解码吞吐率精确分离模型。

`v0.9.2` 完成 DeepSeek Harness 动态运行时内省收口与原比例无裁切多图排版管线升级：多格式文件头与 EXIF 方向（`5`/`6`/`7`/`8`）归一化尺寸嗅探、全链路 `fit="fit"` 原比例多图条（`36x10`、`20x10`、`11x10`）与独立单图放大预算（`88x17`）、动态模型模态与推理档位透传、动态供应商发现与 `/dsh-settings` 敏感字段 `••••••••` 掩码及 HTTP `409` 乐观锁冲突保护。

`v0.9.3` 进一步升级融合上游终端基线 `v2.6.4` 与 `@opentui/*@0.9.18`，并建立受保护三路同步引擎与宿主插件管理服务自动更新机制：

1. **上游终端基线 `v2.6.4` 与 `@opentui` `0.9.18` 融合升级**：统一升级 `5` 个 `@opentui` 相关包（`@opentui/core`、`@opentui/solid`、`@opentui/keymap`、`@opentui/core-linux-x64` 与 `@opentui/core-linux-x64-musl`）至 `0.9.18`，保留全部 `16` 个受保护本地定制文件零漂移；融合命令面板快捷键 `ctrl+shift+p` 与 `super+k`、用户消息步进跳转 `super+alt+[` 与 `super+alt+]`、半角感叹号前缀键空输入守卫、Mermaid 布局异常（`DiagramLayoutError`）源码回退、WCAG 对比度计算与高可读前景色选择、`99%` 至 `100%` 区间保留一位小数的缓存命中率格式化，以及命令执行摘要长链接主机名保留截断。
2. **受保护三路同步与四项静态门禁**：通过 `upstream-lock.json` 锁定上游标签 `v2.6.4`、提交短哈希 `a448ad5`、`5` 个 `@opentui` 包与 `16` 个受保护定制文件校验摘要。开发者可执行 `npm run sync:upstream -- --check`、`scripts/sync-upstream-opencode.mjs --verify-only --json`、`--dry-run --json` 与 `--check --offline --json`；同步写入后依次执行未垫片运行时引用、用户可见旧品牌词、裁切填充模式与旧版按键属性四项静态门禁（上限均为 `0`），任意门禁失败立即触发逐字节自动回滚。
3. **宿主插件管理服务自动更新生命周期**：接入宿主 `pluginManager` 服务，支持启动延迟检查与周期定时检查（默认 `24` 小时），检测到新版本后于右上角弹出一次性中文提示；实时订阅四阶段更新状态与安装日志流，对日志中的敏感密钥自动执行掩码脱敏并维持 `120` 行有界缓冲；通过 `GET /api/dsh/update/status`、`POST /api/dsh/update/check`、`POST /api/dsh/update/apply` 与 `POST /api/dsh/update/cancel` 四个 REST 端点支持热更新生效、需重启提示（`no-hmr`）、失败自动回滚与进行中任务取消；未挂载插件管理服务时平稳降级为只读不可用状态。
4. **新增交互命令与动态配置命名空间**：新增 `/update`（别名 `/更新`）插件自动更新弹窗与 `/upstream-sync`（别名 `/上游同步`）上游基线同步状态弹窗，并在 `/dsh-settings` 中注册 `dsh-opencode-tui.update` 动态配置命名空间（含自动检查开关、检查周期、更新源类型与跟踪仓库四项字段）。所有界面文案均对旧品牌名称与门禁键名执行中文化脱敏显示。

## 架构概览

本软件包通过四层职责分离实现终端视图组件与 DeepSeek Harness 宿主服务的进程内直连：

1. **命令行引导与生命周期管理 (`src/index.tsx`)**：解析命令行参数，对 `--permission-mode` 执行大小写无关的沙盒权限预设归一化（将 `yolo`、`full-access`、`bypassPermissions`、`bypass`、`bypass-permissions`、`allow-all`、`unrestricted` 统一映射为底层 `danger-full-access`，将 `plan-only`、`readonly` 映射为 `read-only`，将 `default`、`ask` 映射为 `workspace-write`），主题白名单直接引用 `src/bridge/fleet-bridge.ts` 中的统一主题注册表，以无头宿主模式启动 `@deepseek-ai/dsh-app-boot`（`['@deepseek-ai/dsh-base', '@local/dsh-opencode-tui']`），绑定 `.volatile()` 实时偏好同步，并在 `SIGINT`、`SIGHUP` 与 `/exit` 退出路径上强制执行有界终端清理。
2. **进程内协议适配与扩展功能插件 (`src/dsh-adapter/`)**：
   - `index.ts`、`router.ts`、`session-routes.ts`、`fleet-routes.ts`、`interaction-routes.ts`、`catalog-routes.ts`、`auth-routes.ts`、`media-store.ts` 与 `event-bus.ts` 在内存进程内实现 REST 接口与服务端事件流（`http://dsh.local`），同时兼容源码目录与打包产物 `dist/index.js` 的双路径运行时版本解析（`0.9.3`）以及真实用户主目录 `~/` 缩写映射。
   - `session-routes.ts` 实现 `setImmediate` 宏任务提示词准入、隐式缺省 `variant` 零冗余切换、统一工具语义判定、多文件 `present` 媒体投影以及内部检视工具图像块静默剥离。
   - `catalog-routes.ts` 严格分离服务端技能命令目录（`GET /api/command`）与前端交互弹窗命令，动态读取宿主模型的输出模态与推理强度档位，并在工作区文件检索中快速跳过主目录大型隐藏配置与缓存目录。
   - `fleet-routes.ts` 与 `plugins/dsh-features.tsx` 支持 `GET /api/dsh/state?excludeImages=1` 侧边栏零磁盘扫描刷新，按实时服务状态计算能力开关，并在 `GET/POST /api/dsh/settings` 中提供 Schema 表单读写、敏感字段脱敏与 `409 SETTINGS_CONFLICT` 乐观锁保护。
3. **Cordis 状态存储与服务桥接 (`src/bridge/`)**：
   - `cordis-store.ts` 将实时会话转录流、每步首词元与流尾时间戳及单步词元遥测、推理思考块、工具调用卡片、权限审批、规划模式审批表单、子代理层级、团队任务写范围冲突、标准输入输出模型上下文协议（MCP）服务器状态与 Git 变更投影为 SolidJS 响应式状态，并以 `24 ms` 尾批合并流式期间的 `sessionProjections` 与 `tokenMeter` 派生视图刷新。
   - `fleet-bridge.ts` 与 `host-services.ts` 对接 `agentHost`、`agentPresets`、`permission`、`mcpManager`、`schedule`、`pluginMarket`、`deepseekChatImport`、`messageFeedback`、`workingDirectory`、`attachments` 与脱敏会话导出服务。
4. **终端界面路由、多图媒体管线与 Node.js 26 兼容垫片 (`src/upstream/`)**：
   - 包含首页（`Home`）、会话页（`Session`）、响应式侧边栏（`Sidebar`）、多模态输入框（`Prompt`）、命令面板（`DialogCommand`）、账号与密钥中心（`DialogIntegration`）、系统状态诊断（`DialogStatus`）、旁路非历史提问（`DialogBtw`）、图片查看器（`MediaViewer` 与 `DialogImagePreview`）及 `34` 套真彩色主题定义。
   - `tui/component/media/model.ts`、`file.ts`、`tui/util/media.ts`、`tui/routes/session/gallery.ts` 与 `client/solid/data.ts` 协同完成多图 Markdown 原位拆分、同轮跨步去重、外部链接二进制魔数校验、`64 MB` 媒体缓存淘汰与工具完成事件原位文件块升级。
   - 内置 `14` 个 Node.js 26 原生运行时垫片，编译产物 `dist/index.js` 零外部非标运行时依赖。

## 定量与数学规范

### 单步上下文窗口占用与会话累计账单分离模型

在包含多步工具调用的代理会话中，模型提供方在每一步请求都会重新计入当前上下文前缀与缓存命中词元。若将会话累计账单词元直接代入单步上下文窗口仪表或单轮吞吐率公式，会导致百分比超过 $100\%$ 且吞吐率随步数线性虚高。`v0.9.1` 在协议桥接层对两类指标实施严格解耦。

设当前会话自启动以来已完成 $J \ge 1$ 个助手步骤，当前激活模型的上下文窗口容量上限为 $T_{\text{max}} > 0$（单位为词元）。对任意历史步骤 $j \in \{1, 2, \dots, J\}$，记该步模型提供方上报的未命中缓存输入词元数为 $I_j \ge 0$，缓存读取词元数为 $C_{j,\text{read}} \ge 0$，缓存写入词元数为 $C_{j,\text{write}} \ge 0$，可见正文输出词元数为 $O_j \ge 0$，推理思考词元数为 $G_j \ge 0$（当提供方上报的总输出词元已包含推理词元时，桥接层将其拆分为互斥的 $O_j$ 与 $G_j$，使 $O_j + G_j$ 恒等于该步实际生成的词元总数）。

截至第 $J$ 步的会话五项总累计账单用量记为 $T_{\text{cum}}(J)$（简记为 $T_{\text{cum}}$），定义为第 $1$ 步至第 $J$ 步全部五项计费词元的总和（专供 `/usage` 用量统计面板展示，在多步长会话中可超过单步窗口容量 $T_{\text{max}}$）：

$$T_{\text{cum}}(J) = \sum_{j=1}^{J} \left(I_j + C_{j,\text{read}} + C_{j,\text{write}} + O_j + G_j\right)$$

最新单步 $q = J$ 的上下文窗口实际占用词元数记为 $T_{\text{step}}(q)$（简记为 $T_{\text{step}}$），仅统计该步自身的输入、缓存与生成词元之和：

$$T_{\text{step}}(q) = I_q + C_{q,\text{read}} + C_{q,\text{write}} + O_q + G_q$$

当部分模型提供方在流式中间分片尚未返回第 $q$ 步的单步用量遥测时，桥接层令回退生成项 $O_q = 0$、$G_q = 0$（绝不回退至历史累计生成词元 $\sum_{j=1}^{J} (O_j + G_j)$）。为给出流式中间态的单步窗口估计，记宿主实时上下文压力探针上报词元数为 $T_{\text{meter}} \ge 0$，历史步骤中最近一次已知的单步窗口统计词元数为 $T_{\text{hist}} \ge 0$，系统提示词估算词元数为 $T_{\text{sys}} \ge 0$，工具声明估算词元数为 $T_{\text{tools}} \ge 0$，当前会话可见消息块估算词元数为 $T_{\text{msg}} \ge 0$，由上述三项结构估算合成的分项总词元数为 $T_{\text{breakdown}} \ge 0$，第一阶段主回退候选词元数为 $T_{\text{primary}} \ge 0$，最终有效单步已用词元数为 $T_{\text{used}} \ge 0$。分项总和与两阶段分层回退关系依次定义为：

$$T_{\text{breakdown}} = \max\left(0,\, T_{\text{sys}} + T_{\text{tools}} + T_{\text{msg}}\right)$$

$$T_{\text{primary}} = \begin{cases} T_{\text{step}}(q), & \text{若最新步骤已具备单步遥测且 } T_{\text{step}}(q) > 0 \\ T_{\text{meter}}, & \text{若单步遥测未到达且宿主压力探针已上报 } T_{\text{meter}} > 0 \\ T_{\text{hist}}, & \text{其余流式中间态} \end{cases}$$

$$T_{\text{used}} = \begin{cases} T_{\text{breakdown}}, & \text{若 } T_{\text{primary}} = 0 \text{ 且 } T_{\text{breakdown}} > 0 \\ \max\left(0,\, T_{\text{primary}}\right), & \text{其余情形} \end{cases}$$

记 $\operatorname{round}(\cdot)$ 为标准四舍五入取整函数，单步剩余可用窗口容量 $T_{\text{rem}} \ge 0$ 与单步窗口占用百分比 $U_{\%}$（保留 $0.1\%$ 精度，状态栏紧凑摘要按四舍五入整数百分比显示）分别为：

$$T_{\text{rem}} = \max\left(0,\, T_{\text{max}} - T_{\text{used}}\right), \qquad U_{\%} = \min\left(100,\, \frac{1}{10}\operatorname{round}\left(\frac{1000\, T_{\text{used}}}{T_{\text{max}}}\right)\right)$$

在 `33` 步（首轮 `27` 步加次轮 `6` 步）多轮回归基准中，首轮 `27` 步累计输入与缓存读取词元数为 $1{,}334{,}065$、累计生成词元数为 $19{,}234$（各步缓存写入均为 $0$），首轮结束时五项总累计账单为 $T_{\text{cum}}(27) = 1{,}334{,}065 + 19{,}234 = 1{,}353{,}299$ 词元；次轮 `6` 步（第 `28` 至 `33` 步）新增输入与缓存读取词元数 $392{,}800$、新增生成词元数 $320$，使第 `33` 步结束时累计输入与缓存读取达 $1{,}334{,}065 + 392{,}800 = 1{,}726{,}865$ 词元、累计生成达 $19{,}234 + 320 = 19{,}554$ 词元、五项总累计账单达 $T_{\text{cum}}(33) = 1{,}726{,}865 + 19{,}554 = 1{,}746{,}419$ 词元（约 `1.75M`）。在此长会话负载下，最新第 `33` 步（即次轮第 `6` 步）的单步窗口占用仍精确投影为 $T_{\text{step}}(33) = 8{,}340 + 60{,}000 + 0 + 40 + 20 = 68{,}400$ 词元，在 $T_{\text{max}} = 1{,}048{,}576$ 窗口下显示为 `68.4K (7%)`。

### 单轮真实流式解码吞吐率模型

设当前用户回合包含 $K \ge 1$ 个助手生成步骤，按执行顺序记为 $s \in \{1, 2, \dots, K\}$。对第 $s$ 步，记收到首个非空推理或正文增量分片的单调时间戳为 $t_{s,\text{first}}$（单位为毫秒，自动剔除首词元到达前的提示词预填充与网络排队等待时间），记收到该步最后一个流式增量分片的单调时间戳为 $t_{s,\text{end}}$（单位为毫秒），则第 $s$ 步的纯流式解码耗时为 $\Delta t_s = \max\left(0,\, t_{s,\text{end}} - t_{s,\text{first}}\right)$。

记当前回合第 $s$ 步实际生成的可见输出词元数为 $O_s \ge 0$、推理词元数为 $G_s \ge 0$，当前回合各步生成词元之和为单轮生成总词元数 $N_{\text{turn,gen}}$，各步纯流式解码耗时之和为单轮总解码耗时 $\Delta t_{\text{turn}}$：

$$N_{\text{turn,gen}} = \sum_{s=1}^{K} \left(O_s + G_s\right), \qquad \Delta t_{\text{turn}} = \sum_{s=1}^{K} \Delta t_s$$

当且仅当 $N_{\text{turn,gen}} > 0$ 且 $\Delta t_{\text{turn}} > 0$ 时，回合尾部状态行展示的单轮真实流式解码吞吐率 $R_{\text{tok/s}}$（单位为词元每秒，即 `tok/s`）定义为：

$$R_{\text{tok/s}} = \frac{1000\, N_{\text{turn,gen}}}{\Delta t_{\text{turn}}}$$

当 $\Delta t_{\text{turn}} = 0$（如瞬时缓存命中）或单步遥测缺失导致 $N_{\text{turn,gen}} = 0$ 时，$R_{\text{tok/s}}$ 保持未定义状态并在界面上静默省略，从源头杜绝除零产生的 `Infinity` 或 `NaN`。在上述 `33` 步基准中，首轮 `27` 步生成 $N_{\text{turn,gen}} = 19{,}234$ 词元、纯流式解码总耗时 $\Delta t_{\text{turn}} = 80{,}142\text{ ms}$（首轮墙钟总跨度 `80.5 s`，终端紧凑耗时对 `60 s` 及以上区间按整分与向下取整秒显示为 `1m 20s`），计算得首轮解码吞吐率 $R_{\text{tok/s}} = 240.0\text{ tok/s}$；次轮 `6` 步生成 $N_{\text{turn,gen}} = 50 + 50 + 55 + 55 + 50 + 60 = 320$ 词元、纯流式解码总耗时 $\Delta t_{\text{turn}} = 650 + 650 + 700 + 700 + 650 + 650 = 4{,}000\text{ ms}$（墙钟总跨度 `4.2s`），计算得次轮解码吞吐率 $R_{\text{tok/s}} = 80.0\text{ tok/s}$。

### 16 毫秒帧预算宏任务回车准入与流式事件合并

为在超长历史会话与主目录级工作区下实现零卡顿回车提交，并在高频流式输出（在线实测达 `256.1 tok/s`）期间维持每秒 60 帧绘制响应，适配层实施三项延迟上界约束：

1. **宏任务让出式回车准入**：设用户按下回车触发请求进入适配层的时刻为 $t_{\text{req}}$，完成乐观用户消息入队、服务端事件推送并返回 HTTP `200` 响应以释放前端渲染主线程的时刻为 $t_{\text{admit}}$，底层 `setImmediate` 宏任务把消息交付至 Cordis 代理循环的时刻为 $t_{\text{deliver}}$。主线程同步阻塞耗时 $\Delta t_{\text{stall}} = t_{\text{admit}} - t_{\text{req}}$ 与端到端发送准入耗时 $\Delta t_{\text{send}} = t_{\text{deliver}} - t_{\text{req}}$ 满足设计上界：

$$\Delta t_{\text{stall}} = t_{\text{admit}} - t_{\text{req}} \le 16.0\text{ ms}, \qquad \Delta t_{\text{send}} = t_{\text{deliver}} - t_{\text{req}} \le 60.0\text{ ms}$$

在 `500` 条历史会话事件（累计 `287,500` 词元）叠加 `2,050` 文件主目录（含 `1,920` 个 `.local`、`.cargo`、`.cache`、`.npm` 隐藏目录文件与 `130` 个源码文件）的连续 `25` 次回车基准测试中，实测 `selectModel` 冗余调用次数为 `0`，主线程同步阻塞 P95 为 `5.08 ms`（`<= 16.0 ms`），端到端发送准入 P95 为 `11.37 ms`（`<= 60.0 ms`），并发突发提交保持严格先进先出顺序。
2. **16 毫秒帧窗口同步合并与 24 毫秒投影节流**：设会话消息流批处理窗口为 $\Delta t_{\text{batch}} = 16\text{ ms}$，在同一窗口 $[t,\, t + \Delta t_{\text{batch}})$ 内到达的多次底层状态变更合并为单次差异化事件推送，使消息流每秒同步频率 $f_{\text{sync}}$ 满足：

$$f_{\text{sync}} \le \frac{1000\text{ ms}}{\Delta t_{\text{batch}}} = 62.5\text{ Hz}$$

同时，流式期间的高开销 `sessionProjections` 与 `tokenMeter` 派生计算合并至 $\Delta t_{\text{proj}} = 24\text{ ms}$ 尾批定时器，轮询同步由单调递增的桥接变更计数器门控，无变更周期零重复扫描。

### 墙钟有界终端退出清理

交互式会话退出时可能同时持有活跃的标准输入输出 MCP 子进程、后台作业监控器与周期性定时任务，而宿主进程对交互式退出的外层强制超时上限为 $D_{\text{host}} = 2000\text{ ms}$。

设进入 `teardown()` 的单调时钟时刻为 $t_0$，清理函数返回控制权的时刻为 $t_{\text{exit}}$。终端渲染器恢复（重置鼠标追踪、括号粘贴模式、Kitty 键盘协议栈与备用屏幕缓冲区）分配独立异步预算 $d_{\text{renderer}} = 550\text{ ms}$；前端树卸载、内联暂存附件与实例目录清理、渲染器恢复及 Cordis 桥接释放并行包裹于异步等待上限 $d_{\text{async}} = 620\text{ ms}$ 的 `Promise.race` 中（底层定时器调用 `unref()` 并在 `finally` 中清除）。记同步事件循环排空与副作用钩子释放开销为 $\delta_{\text{sched}} \ge 0$，则总退出墙钟耗时 $t_{\text{teardown}} = t_{\text{exit}} - t_0$ 满足：

$$t_{\text{teardown}} = t_{\text{exit}} - t_0 \le d_{\text{async}} + \delta_{\text{sched}} < D_{\text{host}} = 2000\text{ ms}$$

在全部真实伪终端在线接口压测场景中，实测退出耗时均显著低于宿主 `2000 ms` 强制退出上限（`v0.9.0` 十组场景为 `194.76 ms` 至 `833.88 ms`，`v0.9.1` 在线多图与多轮实测为 `1153.31 ms`）。

### 原比例无裁切媒体单元几何模型

设图像经 EXIF 方向（`5`/`6`/`7`/`8` 宽高互换）归一化后的显示像素宽高为 $W_{\text{img}} > 0$ 与 $H_{\text{img}} > 0$。当终端上报像素分辨率 $(W_{\text{px}}, H_{\text{px}})$ 与行列数 $(C_{\text{term}}, R_{\text{term}})$ 时，单字符单元像素高宽比定义为 $\alpha = \frac{H_{\text{px}} / R_{\text{term}}}{W_{\text{px}} / C_{\text{term}}}$；终端未上报像素分辨率时回退为 $\alpha = 2$。记当前容器允许的最大列宽与最大行高分别为 $C_{\max} \ge 2$ 与 $R_{\max} \ge 2$。在 `fit="fit"` 约束下，以终端字符单元计的显示宽高比 $d$、受限于容器上限的等比目标行高 $r$，以及最终拟合列宽 $C_{\text{fit}}$ 与行高 $R_{\text{fit}}$ 定义为：

$$d = \frac{W_{\text{img}}}{H_{\text{img}}} \cdot \alpha, \qquad r = \min\left(R_{\max},\, \frac{C_{\max}}{d}\right)$$

$$C_{\text{fit}} = \max\left(2,\, \min\left(C_{\max},\, \operatorname{round}(r \cdot d)\right)\right), \qquad R_{\text{fit}} = \max\left(2,\, \min\left(R_{\max},\, \operatorname{round}(r)\right)\right)$$

在 $C_{\text{term}} \times R_{\text{term}} = 120 \times 38$ 终端（正文可用列宽 $W_{\text{safe}} = 100$，$\alpha = 2$）下：

- **多图并排条预算**：行高上限 $R_{\max,\text{strip}} = \min(10, \max(5, \lfloor R_{\text{term}} / 3.5 \rfloor)) = 10$，单图块列宽上限 $C_{\max,\text{tile}} = 60$。代入 `1600x900`（$d = 32/9, r = 10$）、`800x800`（$d = 2, r = 10$）与 `900x1600` EXIF-6（$d = 1.125, r = 10$）分别精确得到 `36x10`、`20x10`、`11x10`。
- **单张独立图像预算**：行高上限 $R_{\max,\text{single}} = \min(20, \max(8, \lfloor 0.45\, R_{\text{term}} \rfloor)) = 17$，列宽上限 $C_{\max,\text{single}} = \min(W_{\text{safe}}, \max(16, \lfloor 0.88\, W_{\text{safe}} \rfloor)) = 88$。代入 `1600x600`（$d = 16/3 \approx 5.3333$）得 $r = \min(17, 88 / (16/3)) = 16.5$，四舍五入精确得到 $C_{\text{fit}} = \operatorname{round}(88) = 88$、$R_{\text{fit}} = \operatorname{round}(16.5) = 17$（即 `88x17`）。

上述 `4` 组典型比例图像共产生 `4` 种互不相同的单元尺寸且四边哨兵像素完整保留。

## 核心界面与命令参考

### 多图 Markdown 原位内联、全协议解码与 64 MB 有界缓存

默认配置开启 `rich_media: true` 与 `session.image_preview: true`。终端媒体管线在输入框上方草稿预览条、助手正文段落原位贴片、交付工具卡片以及 `/images` 全屏查看器中使用 `▀` 与 `▄` 上下半块字符配合 24 位真彩色前景色与背景色直接光栅化渲染：

- **Markdown 正文多图原位拆分与同轮去重**：当助手消息文本采用感叹号加方括号替代文本与圆括号目标路径的 Markdown 图片语法（或指向图片扩展名的链接语法）嵌入多张图像时，前端媒体解析器按源码行序将正文拆分为交替的文本块与原位图像条（每处嵌入赋予唯一的消息分片子标识），使每张图表或页面缩略图紧贴对应编号段落下方渲染；围栏代码块（三个反引号或波浪线）、行内反引号以及流式输出中途尚未闭合右圆括号的半截片段均被安全跳过。若同一回合的 `present` 或 `document_render` 工具已产出相同图片路径或相同内容摘要，同轮去重逻辑自动合并重复项，确保正文与 `/images` 画廊精确展示唯一图像集合。
- **内部检视工具静默过滤**：代理在核验文件时调用的 `read`、`fs_read`、`read_file`、`view`、`view_file` 与 `file_read` 工具即使在底层结果中携带二进制图像附件，也会在工具结果转换、会话媒体收集、`/api/dsh/state` 与 `图片与文档画廊` 弹窗四层被一致过滤，仅保留折叠活动组计数（如 `2 次读取`），绝不在正文中泄漏候选缩略图或污染 `/images` 画廊。
- **全协议统一资源标识符与魔数安全校验**：
  - **内容寻址内存缓存 (`media:<sha256>`)**：由 `DshMediaStore` 按字节流计算 SHA-256 摘要注册，零磁盘重读。
  - **进程内媒体端点 (`http://dsh.local/api/dsh/media/<sha256>` 与 `/api/experimental/media/<sha256>`)**：通过进程内路由直接返回 `Uint8Array` 二进制响应与精确 MIME 响应头。
  - **本地文件与主目录路径 (`file:///...`、`~/...`、相对路径与工作区路径)**：本地服务模式下支持解析工作区与 `~/` 主目录图片；当 `localServer=false` 时严格阻断 `../` 目录穿越与工作区外绝对路径读取。
  - **内联编码数据 (`data:image/<subtype>;base64,...`)**：剪贴板或草稿粘贴图片自动暂存并在会话销毁时自动清除。
  - **外部安全超文本链接 (`https://...` 与 `http://...`)**：通过保存的原始抓取函数拉取字节流后执行文件头魔数嗅探（校验 PNG、JPEG、WEBP、GIF、BMP 签名），自动拦截伪造 `image/png` 响应头的 HTML 错误页，并在磁盘媒体缓存目录实施 `64 MB` 容量上限的最近最少使用淘汰。

### 主要交互路由与内置命令

| 类别 | 触发方式与命令 | 功能说明 |
| :--- | :--- | :--- |
| **账号与模型** | `/account`（别名 `/connect`、`/login`、`/apikey`） | 统一打开账号与 API 密钥管理中心，支持 DeepSeek 账号登录及 DeepSeek API、OpenRouter、Anthropic、OpenAI、Google Gemini 等多服务商密钥配置与实时模型发现。 |
| **模型与主题** | `/model`（`/models`）、`Ctrl+T`、`/theme`（`/themes`） | 切换在线模型、循环切换推理强度（`low`、`medium`、`high`、`xhigh`），并在 `deepseek`、`tokyonight`、`catppuccin` 等 `34` 套真彩色主题间零重建热切换。 |
| **会话与目录** | `/new`（`/clear`、`/reset`）、`/cd <dir>`（`/open`） | 新建或清空当前对话；动态切换当前会话工作目录并同步更新底层 `workingDirectory` 服务与状态栏 `~/` 缩写显示。 |
| **旁路与历史** | `/btw <问题>`、`/sessions`、`/timeline`、`/undo`、`/redo` | `/btw` 基于当前上下文发起实时旁路问答弹窗且不写入主会话历史；`/sessions` 支持中文全文检索；`/timeline` 支持按回合跳转与分支派生；`/undo` 与 `/redo` 撤销或重做最近回合。 |
| **压缩与导出** | `/compact`、`/export [path.md\|path.zip]`、`/import` | 压缩长上下文并生成持久化检查点；导出自动脱敏的 Markdown 对话记录（自动擦除授权令牌与各类 API 密钥）或 `.zip` 归档；导入历史对话归档并提供中文校验提示。 |
| **诊断与统计** | `/status`（`/debug`）、`/usage`（`/stats`）、`/reload`（`/restart`） | 查看系统服务连接诊断与运行时版本（`0.9.3`）、会话累计词元与缓存命中账单统计，以及热重载配置与插件状态。 |
| **更新与同步** | `/update`（`/更新`）、`/upstream-sync`（`/上游同步`） | 检查、升级或取消插件包更新，查看脱敏后的流式安装日志与热更新/重启/回滚状态；查看锁定标签 `v2.6.4`、`@opentui` `0.9.18`、`5` 个关联包、`16` 个受保护文件、四项静态门禁（`0` 违规）以及 `npm run sync:upstream -- --check` 干跑指引。 |
| **权限与协作** | `/permission`（`/权限`）、`/preset`、`/dsh-settings`、`/team`、`/schedule`、`/market`、`/feedback`、`/images` | 切换沙盒权限策略（支持 `read-only`、`workspace-write`、`auto` 及 `yolo`、`full-access`、`bypassPermissions` 归一化至 `danger-full-access` 全自动放行模式）、首轮对话前选择角色预设（首轮后自动锁定）、打开宿主与插件动态 Schema 配置面板（含敏感字段掩码与乐观锁冲突保护）、查看多代理团队看板与写范围冲突、管理定时任务、浏览插件市场中文索引、提交回复评价及全屏浏览真彩图片画廊（自动排除内部 `read` 检视图）。 |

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
- `--permission-mode <preset>`：指定初始沙盒权限预设，支持标准值 `read-only`（兼容 `plan-only`、`readonly`）、`workspace-write`（兼容 `default`、`ask`）与 `danger-full-access`（兼容 `yolo`、`full-access`、`bypassPermissions`、`bypass`、`bypass-permissions`、`allow-all`、`unrestricted` 全自动放行别名，与运行期 `/permission` 归一化规则一致）。
- `--theme-name <name>`：指定初始主题名称（默认 `deepseek`，另支持 `tokyonight`、`catppuccin`、`dracula`、`gruvbox`、`nord` 等；运行期可通过 `/themes` 切换全部 `34` 套内置主题）。
- `--theme <dark|light>`：指定亮暗模式（默认 `dark`，未传 `--theme-name` 时亦接受合法主题名称）。
- `--locale <zh-CN|en-US>`：指定界面语言（默认 `zh-CN`）。
- `--port <port>`：指定本地回环 OAuth 回调端口（`1` 至 `65535`，`0` 为系统分配临时端口）。

## 验证矩阵

### 自动化测试套件 (`16/16` 文件，`248/248` 用例通过)

执行 `npm test`（`vitest run --environment node --no-file-parallelism`）运行全部 `16` 个测试套件共 `248` 项测试，覆盖 `v0.6.0` 至 `v0.9.3` 回归基线。其中 `tests/v093-upstream-sync-and-auto-update.spec.ts`、`tests/v092-dynamic-harness-and-aspect-ratio.spec.ts` 与 `120x38` 真实 Linux 伪终端实测核验：

- **上游基线 `v2.6.4`、三路同步门禁与自动更新生命周期（`v0.9.3`）**：验证全部 `5` 个 `@opentui` 包升级至统一版本 `0.9.18`、`16` 个受保护定制文件零漂移、四项静态卫生门禁全为 `0`（含命令面板与用户消息步进快捷键、半角感叹号前缀键空输入守卫、`DiagramLayoutError` 源码回退、WCAG 对比度与 `99.5%` 缓存命中率、命令摘要 URL 主机名保留）；验证 `--verify-only --json`、`--check --offline --json`、大体积 `--dry-run --json` 管道零截断及隔离沙箱门禁失败逐字节自动回滚；验证宿主插件管理服务启动检查、一次性新版本提示、四阶段更新状态、安装日志敏感密钥脱敏与 `120` 行有界缓冲、`/api/dsh/update/apply` 热更新生效与重启提示（`no-hmr`）及失败自动回滚、`/api/dsh/update/cancel` 取消任务、服务缺失平稳降级，以及 `/api/command` 零重复命令。

- **动态宿主能力与脱敏适配**：动态驱动模型能力（`outputModalities`、推理档位）、`/dsh-settings` Schema（敏感字段掩码与 `409` 冲突检测）、`/export` 环境变量密钥自动擦除、通用技能预解锁、以及最小宿主桩下的 `/account` 供应商发现与权限预设本地化。
- **多比例内联图片与真彩画廊**：覆盖 `media:`、`http://dsh.local/`、`file://`、`data:` 四种协议的 `8` 个已核验图像视图（`16:9` `36x10`、`1:1` `20x10`、`9:16` EXIF-6 `11x10`、独立宽幅图 `88x17`、草稿缩略图及 `/images` 全屏切换），`27` 个斜杠命令（`0` 重复），`7` 套主题，回车首帧 P95 `2.11 ms`，发送完成 P95 `3.114 ms`，旧品牌可见残留 `0` 处。
- **多图 Markdown 原位内联与 `read` 缩略图抑制**：复现新疆三植物（胡杨、红柳、薰衣草）多格式配图与 `2` 次内部 `read` / `view_file` 图像检视同轮执行，断言内部工具文件块与候选缩略图泄漏数为 `0`，正文按序拆分为 `3` 组原位图像块并与 `/images` 画廊保持一致；多文件 `present`（`3` 图）与同轮正文嵌入自动从 `6` 项去重为 `3` 项；外部 `https://` 图片抓取支持魔数校验、`64 MB` 配额淘汰与延迟完成事件原位升级。
- **250K+ 词元与 2,050 文件主目录回车零阻塞基准**：在 `500` 条历史事件（累计 `287,500` 词元）与 `2,050` 文件目录负载下连续提交 `25` 次回车请求，实测主线程同步阻塞 P95 `5.08 ms`（`<= 16.0 ms`）、端到端发送完成 P95 `11.37 ms`（`<= 60.0 ms`）、`selectModel` 调用 `0` 次、`GET /api/dsh/state?excludeImages=1` 磁盘图片扫描 `0` 次，且 `dispose()` 后暂存目录残留文件数为 `0`。
- **33 步长会话单步吞吐率与窗口占用回归**：复现首轮 `27` 步（累计输入与缓存 `1,334,065` 词元、累计生成 `19,234` 词元、五项总累计账单 `1,353,299` 词元）加次轮 `6` 步（新增输入与缓存 `392,800` 词元、新增生成 `320` 词元，`33` 步合计累计输入与缓存 `1,726,865` 词元、累计生成 `19,554` 词元、五项总累计账单 `1,746,419` 词元）的多轮会话，断言次轮吞吐率精确为 `80.0 tok/s`、最新第 `33` 步单步窗口占用精确为 `68,400` 词元（`7%`），无遥测回退步骤输出词元安全归零且不除零。
- **对抗边界与故障注入探针**：验证代码块围栏与流式未闭合括号隔离、伪装为 `image/png` 的 `502 Bad Gateway` HTML 错误页拦截、`localServer=false` 目录穿越阻断、`0 ms` 解码零 `NaN`/`Infinity` 以及 `12` 路并发回车突发提交严格保序。

### 真实伪终端端到端压测矩阵 (`11/11` 组场景全部通过)

`dist/index.js` 在 Linux 内核 `pty.openpty()` 真彩色终端下完成 `v0.9.0` 的 `10` 组 `140x42` 在线 DeepSeek API 全功能压测以及 `v0.9.1` 的 `120x38` 新疆三植物多图原位渲染与多轮吞吐实测，合计 `11/11` 组真实伪终端场景全部通过：

| 压测场景 | 端到端实测覆盖范围 | 关键实测指标与结果 |
| :--- | :--- | :--- |
| **场景 1：无密钥冷启动、`/account` 在线录入与多轮中文流式对话** | 无密钥冷启动进入中文首页（`DEEPSEEK` 像素徽标），通过 `/account` 录入在线密钥，自动发现 `deepseek-flash` 与 `deepseek-v4-pro` 并完成 `2` 轮中文对话。 | 通过（完成 `2` 轮对话，旧品牌残留 `0` 处，退出耗时 `588.61 ms`） |
| **场景 2：全局命令去重与 25 项核心弹窗及别名巡检** | 校验 `GET /api/command`（`3` 项技能命令）、`Ctrl+P` 全局命令面板（`49` 项唯一标题）与侧边栏工作区路径零重复，逐一打开并验证 `25` 项斜杠命令与别名弹窗。 | 通过（面板唯一命令 `49` 项，重复命令 `0` 项，25 项斜杠命令全部可用，退出耗时 `257.99 ms`） |
| **场景 3：提示词发送准入延迟与 60 帧流式并发队列压测** | 执行 `20` 次进程内适配层准入微基准，以及 `16` 次伪终端斜杠控制命令与 `4` 轮在线高频流式并发入队共 `20` 次伪终端回车准入采样。 | 通过（发送准入 P95 `28.84 ms <= 60 ms`，适配器微基准 P95 `0.85 ms`，退出耗时 `322.63 ms`） |
| **场景 4：四种图片协议真彩色半块内联与 `/images` 全屏画廊** | 通过终端括号粘贴本地多张四象限测试图，完成 `2` 轮多模态在线问答，覆盖 `media:`、`http://dsh.local`、`file://` 与 `data:image/png;base64` 四类协议并在草稿条、对话流贴片与 `/images` 全屏查看器间切换浏览。 | 通过（验证 `8` 处真彩半块图像视图，单视图最高 `2844` 个彩色半块单元，退出耗时 `628.62 ms`） |
| **场景 5：中文 Office 四件套在线生成与内联图表光栅预览** | 在线调用文档套件生成中文 `.docx`（`38016` 字节，含表格）、`.xlsx`（`5802` 字节，含 `=AVERAGE` 公式）、双页 `.pptx`（`31988` 字节）、`.pdf`（`120929` 字节，`%PDF-1.4`）与 `1600x1000` 图表 `.png`（`85584` 字节），并在终端内联渲染真彩图表。 | 通过（`5` 类文件结构校验全部有效，内联图表 `194` 个彩色半块、`22` 种独立色彩，退出耗时 `234.47 ms`） |
| **场景 6：规划模式表单审批、权限弹窗、待办侧栏与目标追踪** | 进入规划模式触发规划方案审批表单，验证执行权限确认弹窗交互、`/ts-audit` 中文待办列表、后台服务作业生命周期与 `/goal` 目标完成流程。 | 通过（完成 `4` 轮交互，旧品牌残留 `0` 处，退出耗时 `833.88 ms`） |
| **场景 7：多代理团队看板、写范围冲突告警与预设首轮锁定** | 启用 `/team` 创建 `2` 个共享 `src/core-schema.ts` 写范围的并发任务与 `2` 个子代理会话，验证写范围冲突检测、子代理无损检视与首轮后预设锁定提示。 | 通过（冲突检测准确触发，父会话销毁次数 `0` 次，退出耗时 `271.78 ms`） |
| **场景 8：标准输入输出 MCP 服务、插件市场、主题热切与定时触发** | 挂载本地 JSON-RPC 标准输入输出 MCP 工具与资源，验证 `/mcp` 与 `/market` 中文索引面板，执行 `3` 套主题 `.volatile()` 热切换（渲染实例代数保持 `1`），并触发实时 `/schedule` 定时任务。 | 通过（采样 `3` 组独立主题背景色，定时任务准时触发，退出耗时 `194.76 ms`） |
| **场景 9：上下文压缩、中文归档校验、脱敏导出、检索与冷恢复** | 在线执行 `/compact` 上下文压缩、`/feedback` 评价、`/import` 归档中文校验、`/export` 脱敏导出、`/sessions` 中文检索、`/timeline` 时间线查看及跨进程 `--resume` 冷恢复。 | 通过（导出文件敏感密钥泄漏 `0` 处，旧品牌残留 `0` 处，退出耗时 `323.32 ms`） |
| **场景 10：`/btw` 实时非历史旁路问答、`/cd` 运行时目录同步与撤销重做** | 植入会话校验串后通过 `/btw` 弹窗完成在线核验且主会话回合数零增长；执行 `/cd sub_pkg` 后调用在线终端命令 `pwd` 验证真实目录切换；完成脱敏导出及 `/undo`、`/redo` 往返。 | 通过（接口 `404` 错误 `0` 次，密钥泄漏 `0` 处，退出耗时 `356.16 ms`） |
| **场景 11（v0.9.1 新增）：新疆三植物 Markdown 原位真彩三图、`read` 零泄漏与多轮单步吞吐实测 (`120x38`)** | 在线调用 `DeepSeek-V4.1-Flash` 先执行 `2` 次 `read` 文件检视，再按编号原位嵌入胡杨、红柳、薰衣草 `3` 张植物图，核验全屏画廊与次轮追问单步遥测，并配合本地回环 `120x38` 伪终端验证 `~/xinjiang-flora` 状态栏缩写、`/images` 全屏 `1/3..3/3` 画廊及 `33` 步长会话（五项总累计账单 `1.75M` 词元）`80.0 tok/s`、`68.4K (7%)` 遥测精度。 | 通过（新增验证 `6` 处真彩图像视图使累计核验视图达 `14` 处，`read` 泄漏 `0` 处，在线两轮吞吐 `256.1 tok/s` 与 `183.1 tok/s`，单步上下文 `12.3K (1%)` 与 `12.5K (1%)`，伪终端回车 P50 `483.96 ms`、热态追问最快 `26.32 ms`，旧品牌残留 `0` 处，退出耗时 `1153.31 ms`） |
