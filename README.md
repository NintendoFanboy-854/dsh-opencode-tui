# DeepSeek CLI TUI (`v0.9.7`)

面向 DeepSeek `dsh` 宿主环境的原生全屏终端交互客户端，包名 `@local/dsh-opencode-tui`。围绕低延迟流式渲染、原生正交模式色板、Windows Terminal 零冲突快捷键、三层零信息丢失多题提问面板、全量 JSONL 冷水合、原生持久化 `rewind` 会话回退与多协议终端图像渲染搭建，提供与宿主服务 1:1 对齐的终端工作台体验。

- **版本**：`v0.9.7`
- **回归基线**：`25/25` 套测试套件、`333/333` 个真实测试用例全部通过（`100%`），通过五层真实验证网关
- **响应延迟**：回车主线程卡顿 `2.718 ms`（低于 `16 ms` 60fps 帧预算）/ 发送延迟 `p95 = 13.045 ms`
- **数据与交互**：全量 JSONL 冷水合（无 500 条截断、无 100 会话上限倒序游标分页）、`14` 个保活功能面板（`Esc` 返回 `0` 次重复请求）、`3` 种原始长宽比无裁切图块

![DeepSeek CLI TUI v0.9.7 主界面总览](docs/assets/hero-tui-overview.png)

## 快速开始

### 环境要求

- Node.js `v22+`（当前基线验证环境为 `v26.15.0`）
- 终端支持真彩色（24-bit TrueColor）；图像协议按 Kitty / iTerm2 / Windows Terminal Sixel / Unicode 半块自动协商

### 配置、运行与测试

```bash
# 1. 配置 DeepSeek API 密钥（使用占位符，切勿提交真实密钥）
export DEEPSEEK_API_KEY="<YOUR_DEEPSEEK_API_KEY>"

# 2. 安装依赖并运行全仓回归测试
npm install
npx vitest run --environment node --maxWorkers=1

# 3. 启动全屏终端工作台
npm start
```

### 高频工作流

1. **只读调研与计划**：进入对话后按 `Shift+Tab` / `F10` 切换至 `计划模式`（`plan`，`#f5a742`），先生成方案并在限高滚动审批坞中确认，退出 `计划模式` 自动恢复原权限预设（浏览切换零对话刷屏）。
2. **并行插话与零冲突排队**：流式运行中，`Enter` 为下一步插话（`steer`，仅在待发栏展示、认领前不污染主对话流），`Ctrl+X Enter`（Kitty 协议下支持 `Ctrl+Enter`）为加入下一轮发送队列（`queue`，避开 Windows Terminal 默认 `Alt+Enter` 全屏拦截）。
3. **无损跳转与原生回退**：在 `14` 个功能面板间通过 `Esc` 保活返回（`0` 次重复网络请求）；执行会话回退时采用原生持久化 `rewind`，创建持久回退分支并归档原会话（`归档会话`）。

## 系统架构与宿主 1:1 原生对齐

客户端采用“宿主层 → 进程内桥接适配层 → 终端客户端层”三层职责分离结构。权限预设矩阵、计划模式开关、待发消息队列、全量 JSONL 持久化日志与会话回退均直接投影自 DeepSeek `dsh` Cordis 宿主服务。

![DeepSeek CLI TUI v0.9.7 系统分层架构总览](docs/assets/architecture-overview.svg)

### 1. 保活语义导航有向图（14 面板零重复抓取）

面板跳转通过带无环压缩的语义导航栈管理，从 `/search` 进入 `网页正文` 或 `/fetch` 后按 `Esc` 返回，驻留节点直接复用内存缓存、光标位置与筛选条件，避免重复网络请求。

```mermaid
graph LR
  Hub["面板中心 /hub"] --> Search["网页搜索 /search (驻留保活)"]
  Search -->|"选择结果 1 次抓取"| Reader["网页正文 /fetch"]
  Reader -->|"Esc 返回 0 次重抓"| Search
  Hub --> Files["文件浏览 /files"]
  Hub --> Perm["权限设置 /permission"]
  Hub --> Settings["系统设置 /settings"]
  Hub --> Images["图像画廊 /images"]
```

### 2. 同源实时待发消息生命周期

推理进行时提交的新指令仅驻留待发栏，认领前严禁向主转录流注入虚假气泡。打开同源实时待发消息管理弹窗后，可按 `Ctrl+T` 切换插话/排队、按 `Ctrl+U` 撤回并合并现有草稿、按 `Enter` 立即插话或按 `Ctrl+D` 删除。

```mermaid
sequenceDiagram
  participant User as "用户终端"
  participant Dock as "同源实时待发消息栏"
  participant Queue as "宿主待发队列"
  participant Loop as "推理主循环"
  User->>Dock: "Enter 下一步插话 / Ctrl+X Enter 下一轮排队"
  Dock->>Queue: "写入对应优先级队列 (认领前零假气泡)"
  Loop->>Queue: "推理步边界拉取并认领消息"
  Queue-->>Loop: "返回已认领指令"
  Loop-->>User: "正式渲染用户回合气泡并继续生成"
```

### 3. 正交权限预设 × 计划模式与不可变快照

权限预设与 `计划模式` 保持正交解耦。浏览切换仅更新输入框徽标与边框色（零对话刷屏），仅在真实提交时执行单次净状态转换；退出 `计划模式` 后自动恢复原先记住的权限预设。每个回合携带不可变模式快照，历史回合色条永不随后续切换变动。

```mermaid
flowchart TB
  subgraph Presets["宿主原生权限预设"]
    WW["工作区写入 workspace-write (#5b9bd5)"]
    RO["只读 read-only (#38bdf8)"]
    DF["完全访问 danger-full-access (#ef5350)"]
    AU["自动 auto (#a78bfa 宿主注册)"]
    CU["自定义 custom (#c084fc 派生只读)"]
  end
  subgraph Plan["正交计划态"]
    ON["计划模式开启 plan (#f5a742)"]
    OFF["计划模式关闭 (自动恢复原预设)"]
  end
  WW --> Snap["提交时锁定不可变模式快照"]
  RO --> Snap
  DF --> Snap
  AU --> Snap
  CU --> Snap
  ON --> Snap
  OFF --> Snap
  Snap --> Render["历史回合色条与徽标不可变渲染"]
```

## 核心交互、冷水合与多协议终端图像

### 三层零信息丢失多题提问面板与限高滚动计划审批

左侧展示 **三层零信息丢失多题提问面板**：顶层为单行滑动窗口短标题步骤条（不折行、不挤压），中层为完整不截断自动折行题干区（`wrapMode = word`），底部为单行固定操作栏（`← 上一题`、`下一题 →`、`提交全部`）。同源实时待发消息管理弹窗支持独立鼠标命中按钮与草稿合并撤回。右侧展示在 `100×28` 紧凑视口中承载 `120` 行长计划时的三段式限高滚动布局：计划正文上限为视口高度的 `42%`（`11` 行），命令审批上限为 `38%`，底部决策栏始终常驻可见。

![三层零信息丢失多题提问与限高滚动计划审批](docs/assets/dialogs-graph-and-plan-scroll.png)

### 全量 JSONL 冷水合与原生持久化 `rewind`

- **全量冷水合无截断**：冷启动读取完整持久化 JSONL 日志，取消 500 条历史截断上限，完整还原 `<PatchDiff>` 工具卡片、图片附件、闭合中断思考块、模式快照与 Token 统计。
- **无上限倒序游标分页**：会话列表按更新时间倒序游标分页，取消 100 条会话硬上限。
- **原生持久化 `rewind` 回退**：回退操作创建持久回退分支并归档原会话，重启后严格保留回退后的历史轨迹。

### Sixel 不透明底色预合成与原始长宽比保持

终端图像管线按环境能力自动协商 Kitty、iTerm2、Windows Terminal Sixel 与 Unicode 半块回退。在检测到 `WT_SESSION`（非复用层）时，Sixel 路径先将透明像素按奇偶瓦片预合成为 `#14171f` / `#1e222d` 不透明 RGB，避免底层终端文字穿透；同时依据字符单元长宽比 `r_cell = 2.0` 对 `16:9` 横幅、`1:1` 方图与 `9:16` 竖图执行等比缩放，零 `fit="cover"` 裁切。

![多协议终端图像预合成与原始长宽比保持](docs/assets/sixel-alpha-and-gallery.png)

## Windows Terminal 零冲突快捷键与斜杠命令速查

### 高频快捷键（避开 Windows Terminal 默认按键拦截）

| 快捷键 | 作用 | 说明 |
| --- | --- | --- |
| <kbd>Enter</kbd> | 发送 / 下一步插话 | 空闲时提交新回合；流式运行中为 `steer` 插话（认领前零假气泡） |
| <kbd>Ctrl</kbd>+<kbd>X</kbd> <kbd>Enter</kbd> | 加入下一轮队列 | 避开 Windows Terminal 默认 `Alt+Enter` 全屏拦截；Kitty 协议下亦支持 `Ctrl+Enter` |
| <kbd>Shift</kbd>+<kbd>Enter</kbd> / <kbd>Ctrl</kbd>+<kbd>J</kbd> | 输入换行 | 多行编辑不误触发发送 |
| <kbd>Shift</kbd>+<kbd>Tab</kbd> / <kbd>F10</kbd> | 循环切换模式 | 按 `工作区写入` → `计划模式` → `完全访问` → `只读` 循环，浏览零刷屏 |
| <kbd>Ctrl</kbd>+<kbd>X</kbd> <kbd>]</kbd> / <kbd>Ctrl</kbd>+<kbd>X</kbd> <kbd>[</kbd> | 切换会话标签页 | 避开 Windows Terminal 默认 `Ctrl+Tab` / `Alt+方向键` 拦截 |
| <kbd>Esc</kbd> | 返回 / 中断 | 弹窗内返回上一保活节点（0 次重抓）；主界面中断当前生成 |
| <kbd>PgUp</kbd> / <kbd>PgDn</kbd> | 翻页滚动 | 滚动主转录流或限高审批正文框 |
| <kbd>Ctrl</kbd>+<kbd>U</kbd> / <kbd>Ctrl</kbd>+<kbd>D</kbd> | 半页滚动 | 紧凑视口下快速浏览长计划全文（待发弹窗内分别为撤回合并草稿与删除） |
| <kbd>Ctrl</kbd>+<kbd>T</kbd> | 切换插话 / 排队 | 仅在同源实时待发消息管理弹窗内生效 |
| <kbd>@</kbd> / <kbd>/</kbd> | 引用资源 / 斜杠命令 | 快速引用文件图像或打开命令菜单 |

外部编辑器 `$EDITOR` 退出返回终端时，客户端自动重推 Kitty 键盘协议握手（`\x1b[>5u`），确保扩展快捷键在编辑后持续有效。

### 核心斜杠命令

| 命令 | 功能 | 关键特性 |
| --- | --- | --- |
| `/hub` | 面板中心 | 汇总全部 `14` 个功能面板入口 |
| `/search` | 网页搜索 | 保活驻留，从正文返回 `0` 次重抓 |
| `/fetch` | 网页正文抓取 | 单次抓取摘要与正文，支持 `Esc` 无损返回 |
| `/files` | 文件浏览 | 工作区文件树与快速预览 |
| `/permission` | 权限预设 | 切换 `workspace-write`、`read-only`、`danger-full-access`、`auto` |
| `/plan` | 计划模式 | 切换正交计划态，退出自动恢复原权限预设 |
| `/settings` | 系统设置 | 主题、图像协议与渲染参数 |
| `/images` | 图像画廊 | `16:9` / `1:1` / `9:16` 原始长宽比浏览与折叠 |
| `/undo` | 回退会话 | 原生持久化 `rewind` 分支并归档原会话 |
| `/update` | 版本检查 | 核对当前 `v0.9.7` 运行态与更新状态 |

## 实测性能与五层真实验证体系

| 指标 | `v0.9.7` 实测值 | 验证口径与目标 |
| --- | --- | --- |
| 单元测试套件 | `25` / `25` 通过 | `100%` 绿灯 |
| 测试用例总数 | `333` / `333` 通过 | `100%` 通过，零跳过失败 |
| 回车主线程卡顿 | `2.718 ms` | `< 16 ms`（60fps 帧预算） |
| 消息发送延迟 P95 | `13.045 ms` | 交互无感知抖动 |
| 冷水合与分页规模 | `260` 轮 / `520+` 条真实 JSONL | 无 500 条截断、无 100 会话硬上限 |
| `Esc` 返回重复抓取次数 | `0` 次 | 覆盖 `14` 个功能面板 |
| 计划审批正文高度上限 | `42%` 视口高度（`28` 行终端下为 `11` 行） | 底部决策按钮始终常驻 |
| 命令审批正文高度上限 | `38%` 视口高度 | 底部决策按钮始终常驻 |
| 原始长宽比无裁切图块 | `3` 类（`16:9` / `1:1` / `9:16`） | `r_cell = 2.0`，`0` 处 `fit="cover"` |

五层真实验证网关覆盖以下场景：

1. **像素与几何不变量**：`captureSpans()` RGBA 与 Yoga 布局边界断言，确保零溢出、零裁切。
2. **真实鼠标命中与遮挡**：SGR `1006h` 真实鼠标事件投递，验证按钮隔离与非顶层模态遮挡。
3. **确定性随机竞态测试**：固定种子状态机随机交错竞态注入与自动反例缩减。
4. **终端协议矩阵**：Windows Terminal Kitty / Legacy 协议矩阵与 `$EDITOR` 返回重推 `\x1b[>5u` 验证。
5. **冷水合与进程级端到端**：`260` 轮 `520+` 条真实 JSONL 冷水合与 Linux `pty.openpty()` 进程级 E2E 校验。

### 原生 `dsh` 模式色板

| 模式名称 | 宿主标识 | 固定十六进制色值 | 语义说明 |
| --- | --- | --- | --- |
| 工作区写入 | `workspace-write` | `#5b9bd5` | 蓝色，允许工作区内修改与常规命令 |
| 计划模式 | `plan` | `#f5a742` | 琥珀色，正交计划态开关，退出恢复原预设 |
| 完全访问 | `danger-full-access` | `#ef5350` | 珊瑚红，高权限执行警示色 |
| 只读 | `read-only` | `#38bdf8` | 天青色，仅读取与检索，不修改工作区 |
| 自动（宿主注册） | `auto` | `#a78bfa` | 紫罗兰，可选动态预设，随宿主注册显示 |
| 自定义（派生只读） | `custom` | `#c084fc` | 紫色，派生只读显示状态 |

<details>
<summary>形式化模型与终端几何推导（点击展开）</summary>

#### 1. 保活语义导航有向图

设界面导航图由驻留节点集合与状态转移边集合构成：

$$G = (V_{\text{rest}}, E_{\text{trans}})$$

当从节点 $v_i \in V_{\text{rest}}$ 跳转到子视图 $v_j$ 再经 `Esc` 返回时，若栈内已存在 $v_i$，则执行无环压缩并直接恢复缓存快照 $(S_{\text{cursor}}, S_{\text{filter}}, S_{\text{data}})$，使返回路径的网络请求次数恒为 $0$。

#### 2. 三段式限高滚动审批坞高度上界

给定终端总行数 $H_{\text{term}}$，计划审批正文区高度 $H_{\text{body}}$ 满足：

$$H_{\text{body}} = \max\left(6,\; \left\lfloor 0.42 \cdot H_{\text{term}} \right\rfloor\right)$$

在 $H_{\text{term}} = 28$ 的紧凑视口下，$H_{\text{body}} = \max(6, \lfloor 11.76 \rfloor) = 11$ 行，剩余行数完整分配给固定顶栏、边框与底部决策坞。命令审批采用相同形式，比例系数为 $0.38$。

#### 3. Sixel 不透明 RGB 预合成与字符单元长宽比

对于携带 Alpha 通道的源像素 $(\alpha, C_{\text{src}})$ 与奇偶棋盘底色 $C_{\text{bg}} \in \{\text{\#14171f}, \text{\#1e222d}\}$，预合成输出颜色为：

$$C_{\text{out}} = \alpha C_{\text{src}} + (1 - \alpha) C_{\text{bg}}$$

在字符单元高宽比 $r_{\text{cell}} = 2.0$ 的终端网格上，原始像素尺寸为 $W \times H$ 的图像按等比目标单元比映射：

$$d = \frac{W}{H} \cdot r_{\text{cell}}$$

从而在 `16:9`、`1:1` 与 `9:16` 三类画幅下均保持原始比例，避免拉伸变形或 `fit="cover"` 边缘裁切。

</details>
