# DeepSeek CLI TUI (`v0.9.6`)

面向 DeepSeek `dsh` 宿主环境的原生全屏终端交互客户端，包名 `@local/dsh-opencode-tui`。围绕低延迟流式渲染、不可变历史模式色条、保活语义导航有向图、三段式限高滚动审批坞与多协议终端图像渲染构建，提供与宿主服务 1:1 对齐的终端工作台体验。

- **版本**：`v0.9.6`
- **回归基线**：`22` 个测试套件 / `314` 项测试用例全部通过（`100%`） / `12` 个 PTY 压测场景通过
- **响应延迟**：回车主线程阻塞 `3.056 ms`（低于 `16 ms` 60fps 帧预算）/ 发送延迟 P95 `10.843 ms`
- **交互与图像**：`14` 个保活功能面板（`Esc` 返回 `0` 次重复请求）/ `3` 种原始长宽比无裁切图块

![DeepSeek CLI TUI v0.9.6 主界面总览](docs/assets/hero-tui-overview.png)

## 快速开始

### 环境要求

- Node.js `v22+`（当前基线验证环境为 `v26.15.0`）
- 终端支持真彩色（24-bit TrueColor）；图像协议按 Kitty / iTerm2 / Windows Terminal Sixel / Unicode 半块自动协商

### 配置、构建与测试

```bash
# 1. 配置 DeepSeek API 密钥（使用占位符，切勿提交真实密钥）
export DEEPSEEK_API_KEY="<YOUR_DEEPSEEK_API_KEY>"

# 2. 安装依赖并运行核心回归测试
npm install
npx vitest run --environment node

# 3. 启动全屏终端工作台
npm start
```

### 三种高频工作流

1. **只读调研与规划**：进入对话后切换至 `规划`（`plan`，`#f5a742`），先生成完整方案并在限高滚动审批坞中确认，再进入读写执行。
2. **并行插话与排队**：模型推理期间，`Enter` 投递 `下一步插话`（`steering`），`Alt+Enter` 投递 `下一轮排队`（`queued`），均在 `preStep` 认领后进入主转录流。
3. **无损面板跳转**：通过 `/search` 打开网页搜索结果并进入 `网页正文` 阅读，按 `Esc` 返回时自动保留原光标、筛选关键词与缓存数据。

## 系统架构与宿主 1:1 原生对齐

客户端采用“宿主层 → 进程内桥接适配层 → 终端客户端层”三层职责分离结构。所有权限预设、规划态开关、消息插话队列与终端会话日志均直接投影自 DeepSeek `dsh` Cordis 宿主服务，不在客户端维护分裂的副本状态。

![DeepSeek CLI TUI v0.9.6 系统分层架构总览](docs/assets/architecture-overview.svg)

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

### 2. `ReactLoopInbox` 双位插话生命周期

推理进行时提交的新指令先驻留停靠栏，在宿主 `preStep` 阶段正式认领前不会提前向主转录流注入虚假气泡，确保画面与真实上下文序列一致。

```mermaid
sequenceDiagram
  participant User as "用户终端"
  participant Dock as "待处理插话停靠栏"
  participant Inbox as "ReactLoopInbox"
  participant Loop as "推理主循环"
  User->>Dock: "Enter 投递 steering / Alt+Enter 投递 queued"
  Dock->>Inbox: "写入对应优先级队列 (零假气泡)"
  Loop->>Inbox: "preStep 节点拉取并认领消息"
  Inbox-->>Loop: "返回已认领指令"
  Loop-->>User: "正式渲染用户回合气泡并继续生成"
```

### 3. 正交模式矩阵与不可变 `modeSnapshot`

权限预设（`permissionPresets`）与规划态（`planMode`）保持正交解耦。每个已提交回合写入不可变的 `modeSnapshot` 历史快照，后续切换模式不会改写既有回合的左侧色条与徽标。

```mermaid
flowchart TB
  subgraph Presets["permissionPresets 权限预设"]
    WW["构建/读写 workspace-write (#5b9bd5)"]
    RO["只读 read-only (#38bdf8)"]
    DF["完全模式 danger-full-access (#ef4444)"]
    AU["自动 auto (#a855f7 宿主注册)"]
  end
  subgraph Plan["planMode 正交规划态"]
    ON["规划模式开启 (#f5a742)"]
    OFF["规划模式关闭 (沿用权限预设色)"]
  end
  WW --> Snap["回合提交时锁定 modeSnapshot"]
  RO --> Snap
  DF --> Snap
  AU --> Snap
  ON --> Snap
  OFF --> Snap
  Snap --> Render["历史回合色条与徽标不可变渲染"]
```

## 核心交互与多协议终端图像

### 语义导航保活与三段式限高滚动审批坞

左侧展示 `/search` 与 `网页正文` 之间的保活往返流程：检索 1 次、正文抓取 1 次、`Esc` 返回时重复抓取为 `0` 次，并在全部 `14` 个功能面板间保持光标与筛选状态。右侧展示在 `100×28` 紧凑终端视口中承载 `120` 行长计划时的三段式限高滚动布局：正文区上限为终端高度的 `42%`（`11` 行），命令审批正文上限为 `38%`，底部决策栏（`批准并执行` / `提出修改意见`）始终常驻可见。

![语义导航有向图与限高滚动计划审批](docs/assets/dialogs-graph-and-plan-scroll.png)

### Sixel 不透明底色预合成与原始长宽比保持

终端图像管线按环境能力自动协商 Kitty、iTerm2、Windows Terminal Sixel 与 Unicode 半块回退。在检测到 `WT_SESSION`（非复用层）时，Sixel 路径先将透明像素按奇偶瓦片预合成为 `#14171f` / `#1e222d` 不透明 RGB，避免底层终端文字穿透；同时依据字符单元长宽比 `r_cell = 2.0` 对 `16:9` 横幅、`1:1` 方图与 `9:16` 竖图执行等比缩放，零 `fit="cover"` 裁切。

![多协议终端图像预合成与原始长宽比保持](docs/assets/sixel-alpha-and-gallery.png)

## 快捷键与斜杠命令速查

### 高频快捷键

| 快捷键 | 作用 | 说明 |
| --- | --- | --- |
| <kbd>Enter</kbd> | 发送 / 下一步插话 | 空闲时提交新回合；推理中投递 `steering`（`nextStep`） |
| <kbd>Alt</kbd>+<kbd>Enter</kbd> | 下一轮排队 | 推理中投递 `queued`（`nextTurn`），不打断当前步 |
| <kbd>Esc</kbd> | 返回 / 中断 | 弹窗内返回上一保活节点（0 次重抓）；主界面中断当前生成 |
| <kbd>PgUp</kbd> / <kbd>PgDn</kbd> | 翻页滚动 | 滚动主转录流或限高审批正文框 |
| <kbd>Ctrl</kbd>+<kbd>U</kbd> / <kbd>Ctrl</kbd>+<kbd>D</kbd> | 半页滚动 | 紧凑视口下快速浏览长计划全文 |
| <kbd>@</kbd> | 引用文件或图像 | 触发本地文件与图片快速引用 |
| <kbd>/</kbd> | 调用斜杠命令 | 打开命令菜单并模糊检索 |

### 核心斜杠命令

| 命令 | 功能 | 关键特性 |
| --- | --- | --- |
| `/hub` | 面板中心 | 汇总全部 `14` 个功能面板入口 |
| `/search` | 网页搜索 | 保活驻留，从正文返回 `0` 次重抓 |
| `/fetch` | 网页正文抓取 | 单次抓取摘要与正文，支持 `Esc` 无损返回 |
| `/files` | 文件浏览 | 工作区文件树与快速预览 |
| `/permission` | 权限预设 | 切换 `workspace-write`、`read-only`、`danger-full-access`、`auto` |
| `/settings` | 系统设置 | 主题、图像协议与渲染参数 |
| `/images` | 图像画廊 | `16:9` / `1:1` / `9:16` 原始长宽比浏览与折叠 |
| `/update` | 版本检查 | 核对当前 `v0.9.6` 运行态与更新状态 |

## 实测性能与回归验证基线

| 指标 | `v0.9.6` 实测值 | 约束与目标 |
| --- | --- | --- |
| 单元测试套件 | `22` / `22` 通过 | `100%` 通过 |
| 测试用例总数 | `314` / `314` 通过 | `100%` 通过，无跳过失败 |
| PTY 压测场景 | `12` / `12` 通过 | 覆盖流式、弹窗、插话与窄视口 |
| 回车主线程阻塞 | `3.056 ms` | `< 16 ms`（60fps 帧预算） |
| 消息发送延迟 P95 | `10.843 ms` | 交互无感知抖动 |
| `Esc` 返回重复抓取次数 | `0` 次 | 覆盖 `14` 个功能面板 |
| 计划审批正文高度上限 | `42%` 视口高度（`28` 行终端下为 `11` 行） | 底部决策按钮始终常驻 |
| 命令审批正文高度上限 | `38%` 视口高度 | 底部决策按钮始终常驻 |
| 原始长宽比无裁切图块 | `3` 类（`16:9` / `1:1` / `9:16`） | `r_cell = 2.0`，`0` 处 `fit="cover"` |
| 重复斜杠命令注册数 | `0` 项 | 单一命令注册表 |

### 不可变模式色板

| 模式名称 | 宿主标识 | 固定十六进制色值 | 语义说明 |
| --- | --- | --- | --- |
| 构建（读写） | `workspace-write` | `#5b9bd5` | 允许工作区内读写与常规命令 |
| 规划（正交态） | `plan` | `#f5a742` | 正交规划态开关，优先输出方案 |
| 完全模式 | `danger-full-access` | `#ef4444` | 高权限执行，醒目警示色 |
| 只读 | `read-only` | `#38bdf8` | 仅读取与检索，不修改工作区 |
| 自动（宿主注册） | `auto` | `#a855f7` | 可选动态预设，随宿主注册显示 |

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
