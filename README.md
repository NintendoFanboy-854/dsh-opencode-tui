# DeepSeek Harness OpenCode TUI (`@local/dsh-opencode-tui`, v0.8.0)

`@local/dsh-opencode-tui` embeds the upstream OpenCode terminal user interface (`anomalyco/opencode`, `packages/tui` at commit `2e3ad81738ccdd59cb1f4d9455fba96b24e32757`) on Node.js 26 (`@opentui/core@0.9.13` and `@opentui/solid@0.9.13`) over the 135-plugin DeepSeek Harness (`@deepseek-ai/dsh` `v0.3.0-rc.2`) Cordis runtime.

Rather than re-implementing custom terminal screens, `v0.8.0` mounts the upstream OpenCode SolidJS route tree (`Home`, `Session`, `Sidebar`, `Prompt`, `Composer`, `DialogCommand`, `DialogSessionList`, `DialogTimeline`, `DialogMcp`, `FormPrompt`, `PermissionPrompt`, and `MediaViewer`) directly in-process. DeepSeek Harness capabilities that have no upstream equivalent are registered through OpenCode's native TUI plugin interface (`DshFeaturesPlugin`) and backed by an in-process SDK and event projection layer.

## Architectural Overview

The package separates upstream presentation components from DeepSeek Harness service bindings across four modules:

1. **CLI Bootstrap and Lifecycle (`src/index.tsx`)**: Parses command-line flags, resolves the active `DSH_HOME` profile, boots `@deepseek-ai/dsh-app-boot` in headless mode (`['@deepseek-ai/dsh-base', '@local/dsh-opencode-tui']`), binds `.volatile()` TUI preferences, and enforces bounded terminal teardown on `SIGINT`, `SIGHUP`, and `/exit`.
2. **In-Process OpenCode SDK Adapter and Feature Plugin (`src/dsh-adapter/`)**:
   - `router.ts`, `session-routes.ts`, `fleet-routes.ts`, `interaction-routes.ts`, `catalog-routes.ts`, `auth-routes.ts`, and `event-bus.ts` implement the OpenCode v2 REST and Server-Sent Event stream contract directly in memory against Cordis services, eliminating loopback HTTP serialization between the UI and the agent host.
   - `index.ts` mounts `<DshOpenCodeApp />` with upstream context providers (`ThemeProvider`, `KeybindProvider`, `DialogProvider`, `CommandProvider`, `SyncProvider`, `LocalProvider`, and `RouteProvider`).
   - `plugins/dsh-features.tsx` registers `DshFeaturesPlugin`, adding DeepSeek Harness command-palette dialogs (`/permission`, `/preset`, `/team`, `/schedule`, `/market`, `/import`, `/rate`, and `/images`) and `<DshSidebarSection />` without modifying upstream route layout logic.
3. **Cordis State Store and Fleet Bridge (`src/bridge/`)**:
   - `cordis-store.ts` projects live Cordis sessions, streaming reasoning and tool blocks, pending permission requests, `exit_plan_mode` approval forms, subagent hierarchies, team task boards, MCP server statuses, schedules, and workspace git diffs into reactive SolidJS state.
   - `fleet-bridge.ts` executes mutations against Cordis services (`agentHost`, `agentPresets`, `permission`, `mcpManager`, `schedule`, `pluginMarket`, `deepseekChatImport`, `messageFeedback`, `attachments`, and secret-redacted session export).
4. **Vendored Upstream TUI and Node 26 Compatibility Shims (`src/upstream/`)**:
   - `src/upstream/` contains `579` upstream source and asset files, including `34` TrueColor theme JSON definitions and `5` audio cues.
   - `14` Node.js 26 compatibility shims inside `src/upstream/` cover file I/O, child process execution, globbing, color resolution, and clipboard integration so compiled bundles contain `0` `Bun.*` runtime calls.

## Mathematical Specifications

### Context Window Token Accounting

Providers occasionally omit token usage fields on intermediate streaming chunks before `turn/end` settles. To prevent the sidebar context meter from dropping to zero mid-turn, the store combines reported provider telemetry with a monotonic byte-heuristic lower bound.

Let $T_{\text{reported}} \ge 0$ denote the cumulative prompt and completion token count reported by the active provider for the current turn, let $B_{\text{sum}} \ge 0$ denote the byte-heuristic token estimate summed across visible transcript blocks in the session, and let $T_{\text{max}} > 0$ denote the context window capacity (in tokens) of the active model. Effective token usage $T_{\text{used}}$, remaining token capacity $T_{\text{rem}}$, and utilization percentage $U_{\%}$ are computed as:

$$T_{\text{used}} = \max\left(T_{\text{reported}},\, B_{\text{sum}}\right)$$

$$T_{\text{rem}} = \max\left(0,\, T_{\text{max}} - T_{\text{used}}\right), \qquad U_{\%} = \min\left(100,\, \operatorname{round}\left(\frac{100\, T_{\text{used}}}{T_{\text{max}}}\right)\right)$$

This formulation preserves $0 \le T_{\text{used}}$, $0 \le T_{\text{rem}} \le T_{\text{max}}$, and $0 \le U_{\%} \le 100$ throughout streaming, compaction, and cold session resume.

### Wall-Clock-Bounded Terminal Teardown

Interactive terminal sessions can own active `stdio` MCP servers, background job monitors, and periodic schedule timers when the user exits. Meanwhile, `@deepseek-ai/dsh` enforces an outer interactive exit ceiling $D_{\text{host}} = 2000\text{ ms}$.

Let $t_0$ denote the monotonic wall-clock timestamp recorded on `teardown()` entry and let $t_{\text{exit}}$ denote the timestamp at which teardown returns control to the caller. OpenTUI terminal restoration (mouse tracking reset, bracketed-paste reset, Kitty keyboard protocol pop, and alternate-screen exit) receives a dedicated deadline $d_{\text{renderer}} = 550\text{ ms}$, while combined renderer restoration and Cordis host disposal run inside an outer `Promise.race` budget $d_{\text{total}} = 620\text{ ms}$ backed by an `unref()`'d timer that is cleared in `finally`. Total teardown latency $t_{\text{teardown}} = t_{\text{exit}} - t_0$ therefore satisfies:

$$t_{\text{teardown}} \le 800\text{ ms} < D_{\text{host}} = 2000\text{ ms}$$

Across all six real-PTY multi-turn verification workloads on the 135-plugin Cordis profile, measured `teardown()` latency stays well below the `800 ms` upper bound.

## Capabilities and Command Reference

### Upstream OpenCode TUI Routes and Dialogs

| Surface | Trigger | Capability |
| :--- | :--- | :--- |
| `<Home />` & `<Session />` | Automatic route transition | Centered landing composer transitioning into split transcript and responsive `<Sidebar />` (auto-collapsing at `<= 120` columns and restoring above `120` columns). |
| `<Prompt />` | `@file`, `/command`, `Enter` | Workspace file and multimodal image/document staging (`@chart.png`, `@report.docx`), slash autocomplete, history recall, and multi-line editing. |
| `<DialogCommand />` | `Ctrl+P` | Fuzzy command palette across all upstream OpenCode actions and DeepSeek Harness plugin commands. |
| `<DialogModel />` & Variants | `/models`, `Ctrl+T` | Provider and model switcher plus reasoning effort cycling (`low`, `medium`, `high`, `xhigh`). |
| `<DialogThemeList />` | `/themes` | Live TrueColor theme preview and hot-swap across all `34` built-in themes persisted via `.volatile()` settings with zero renderer teardown. |
| `<DialogSessionList />` | `/sessions` | Full-text and CJK session search, rename, deletion confirmation, and instant session switching. |
| `<DialogTimeline />` | `/timeline` | Turn-level message jump and non-destructive session forking (`Fork from message`) into a new session ID. |
| `<DialogMcp />` & `<SidebarMcp />` | `/mcps` | Live MCP server connection status, tool inventory, and interactive reconnect or toggle controls. |
| `<PermissionPrompt />` & `<FormPrompt />` | Automatic on tool hold | Inline tool-execution approval dock (`Allow once`, `Always allow`, `Deny`) and structured `exit_plan_mode` plan review form. |
| `<Composer />` Subagents Picker | `Down` in empty prompt, `Ctrl+A`, `Up` | Child subagent inspection (`subagent` and `subagent_fork`) and single-key return to the parent session with zero parent `AgentHandle` disposal. |

### DeepSeek Harness Feature Plugin (`DshFeaturesPlugin`)

| Command | Dialog / Action | Cordis Backing Service |
| :--- | :--- | :--- |
| `/permission` | `DshPermissionDialog` | Switches active sandbox policy (`workspace-write`, `read-only`, `danger-full-access`, or interactive approval). |
| `/preset` | `DshPresetDialog` | Selects declarative agent presets prior to Turn 1 and displays `[Locked after Turn 1]` once session history fixes the preset composition. |
| `/team` | `DshTeamDialog` | Displays multi-agent team tasks, assignees, revision counters, and write-scope overlap warnings across concurrent subagents. |
| `/schedule` | `DshScheduleDialog` | Lists active timers and creates new one-shot or recurring schedules (`Ctrl+A`, e.g., `2s` or cron expressions). |
| `/market` | `DshMarketDialog` | Queries configured plugin market indexes, configures custom index URLs (`Ctrl+U`), and triggers plugin installation. |
| `/import` | `DshImportDialog` | Imports DeepSeek Chat v3 `.zip` archives directly into searchable local sessions. |
| `/rate` | `DshFeedbackDialog` | Records structured turn quality ratings (`Helpful` or `Needs Work`) and diagnostic notes via `messageFeedback`. |
| `/images` | `MediaViewer` / `DialogImagePreview` | Previews rasterized Office pages (`document_render` PNGs) and session image attachments inside the terminal. |
| `/goal <objective>` | Autonomous goal monitor | Arms, inspects (`get_goal`), and completes (`update_goal`) multi-round autonomous objectives. |
| `/compact` | Context compaction | Summarizes prior turns into a durable compaction checkpoint preserved across `--resume`. |
| `/export <path.md\|path.zip>` | Transcript and archive export | Exports secret-redacted Markdown transcripts (`.md`, scrubbing `Authorization: Bearer` tokens, environment secrets, and API credentials) or durable `session.v4.jsonl` media archives (`.zip`) via `session-log-export`. |

## Installation, Build, and Usage

### Prerequisites

- Linux or macOS terminal with 24-bit TrueColor and UTF-8 support
- Node.js `>= 26.0.0` (ESM with `node:sqlite` support)
- DeepSeek Harness dependencies installed in `node_modules`

### Typecheck and Production Bundle

```bash
npm run typecheck
npm run build
```

`npm run build` compiles TypeScript and bundles `dist/index.js` via Vite with all `@opentui/solid` JSX transforms and Node 26 compatibility shims resolved statically.

### Launching the TUI

```bash
export DEEPSEEK_API_KEY="<DEEPSEEK_API_KEY>"
dsh tui --cwd ~/my-project
```

Common CLI flags (`parseTuiCliOptions` in `src/index.tsx`):

- `--cwd <dir>`: Working directory for newly created sessions (defaults to current working directory).
- `-r, --resume <id>`: Cold-resume an existing persisted session ID with full transcript, compaction checkpoints, and workspace diff state.
- `-m, --model <spec>`: Initial model or `provider/model` identifier (for example, `deepseek-official/deepseek-reasoner`).
- `--effort <level>`: Initial reasoning effort level (`low`, `medium`, `high`, or `xhigh` depending on model capabilities).
- `--permission-mode <preset>`: Initial sandbox permission preset (`read-only`, `workspace-write`, or `danger-full-access`).
- `--theme-name <name>`: Initial CLI color theme preset (`opencode`, `tokyonight`, `catppuccin`, `dracula`, `gruvbox`, or `nord`; all `34` built-in OpenCode themes are selectable live via `/themes`).
- `--theme <dark|light>`: Theme color mode (`dark` or `light`), or one of the `6` CLI theme preset names when `--theme-name` is omitted.
- `--locale <zh-CN|en-US>`: UI display locale (`zh-CN` or `en-US`).
- `--port <port>`: Loopback OAuth callback port (`1`–`65535`, or `0` for an ephemeral port).

## Verification Matrix

### Automated Vitest Suites (`12` Suites, `225` Tests)

Run the full automated unit, component, PTY scroll, and fuzz suite:

```bash
npm test
```

Run targeted startup, authentication, keymap, and theme verification in Node mode:

```bash
env -u TMPDIR ./node_modules/.bin/vitest run --environment node tests/startup-and-auth.spec.ts tests/keymap-and-theme.spec.ts
```

| Test Category | Suites | Tests | Scope Verified |
| :--- | ---: | ---: | :--- |
| Upstream OpenCode 1:1 Parity | `1` | `72` | Upstream `<App />` routes, `<Sidebar />` sections, `<DialogCommand />`, `<DialogSessionList />`, `<DialogTimeline />`, `<DialogMcp />`, `<FormPrompt />`, `<PermissionPrompt />`, `34` themes, and `0` `Bun.*` references. |
| Cordis Store, Bridge, HCI & PTY Suites | `11` | `153` | Startup/auth routing, keymap/theme persistence, streaming block projection, subagent navigation without parent disposal, Kitty CSI-u and SGR mouse wheel PTY scrolling, `SIGWINCH` layout reflow, secret redaction, and seeded PRNG fuzzing. |
| **Total** | **`12`** | **`225`** | **`100%` pass rate (`225 / 225`)** |

### Real-PTY Multi-Turn Verification (`6 / 6` Workloads at `140x42`)

In addition to Vitest suites, `dist/index.js` is verified end-to-end over Linux kernel `pty.openpty()` (`140x42` TrueColor geometry) booted against the full `135`-plugin Cordis profile (`['@deepseek-ai/dsh-base', '@local/dsh-opencode-tui']`):

| Workload | Verified End-to-End Capabilities | Outcome |
| :--- | :--- | :--- |
| **1. Office Document Trio & Visual QA** | Generates `.docx`, formula-recalculated `.xlsx` (`Summary A1:C6` with `SUM` and `AVERAGE` rows), two-slide `.pptx`, LibreOffice `.pdf`, Poppler page-1 `.png`, `4` `document_render` rasters, `/images` preview, and live `SIGWINCH` (`140x42 -> 100x32 -> 140x42`) sidebar collapse and restore. | Passed (`< 800 ms` teardown) |
| **2. Plan Approval, Background Jobs & Goal Loop** | Enters `/plan`, renders upstream `<FormPrompt />` on `exit_plan_mode`, switches `/permission`, tracks `/ts-audit` tasks via `todo_write`, manages a live HTTP microservice (`job_list`, `job_output`, `job_kill`), and completes `/goal` (`get_goal`, `update_goal`). | Passed (`< 800 ms` teardown) |
| **3. Agent Presets, Team Overlap & Subagents** | Exercises `/preset` selection and post-Turn-1 lock indicator, detects overlapping write scopes in `/team` (`DshTeamDialog`), spawns `subagent` and `subagent_fork`, and navigates into child subagent view and back with `0` parent `AgentHandle` disposals. | Passed (`< 800 ms` teardown) |
| **4. Stdio MCP Server, Resources, Web & QuickJS PTC** | Connects a live JSON-RPC 2.0 `stdio` MCP server (`compute_checksum`, `read_mcp_resource`), executes loopback `web_fetch` and QuickJS `workflow` programmatic tool calling, and inspects upstream `<DialogMcp />` (`/mcps`). | Passed (`< 800 ms` teardown) |
| **5. Plugin Market, Volatile Theme Swap & Live Schedule** | Queries a loopback plugin market index (`/market`), hot-swaps `.volatile()` themes (`opencode -> tokyonight -> catppuccin`) with `3` distinct TrueColor background RGBs and `0` renderer recreations, fires a live `2s` timer (`/schedule`), and renders `high`-effort reasoning blocks. | Passed (`< 800 ms` teardown) |
| **6. Multimodal Scroll, Compaction, Redacted Export, CJK Search, Timeline Fork & Cold `--resume`** | Stages `@chart.png` and `@q4_report.docx`, runs `4` mid-stream PTY scroll probes (Kitty `CSI-u` PageUp/PageDown, SGR mouse wheel, mid-stream `SIGWINCH`), edits git-tracked SQL, runs `/compact`, `/rate`, redacted `.md` `/export` (`0` secret leaks) and `.zip` media archive export, `/import`, CJK `/sessions` search, `/timeline` Turn-1 fork, and cold `--resume` in a second PTY process. | Passed (`< 800 ms` teardown, `0` leaked secrets) |
