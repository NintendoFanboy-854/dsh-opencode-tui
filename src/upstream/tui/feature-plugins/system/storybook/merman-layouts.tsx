import type { Plugin } from "@opencode/plugin/tui"
import { useTerminalDimensions } from "../../../util/terminal-dimensions"
import { createMemo, createSignal, Show } from "solid-js"
import { useTheme, useThemes } from "../../../context/theme"
import { usePlugin } from "../../../plugin/context"
import type { Story } from "./index"
import { StoryFooter } from "./footer"

const fixtures = [
  {
    id: "deployment",
    title: "部署架构图",
    source: `flowchart LR
  Client[DeepSeek client]

  subgraph CF[Edge Gateway]
    DNS[deepseek.com]
    Web[Console frontend Worker]
    Proxy[Console API proxy Worker]
    Infer[inference-next Worker]
    KV[Model registry KV]
    Redis[Session cache]
    Logs[Telemetry logs]
    Lake[Pipeline to data lake]
  end

  subgraph Cluster[Compute]
    EKS[Inference cluster]
    API[Console API pod<br/>1 replica]
    OTEL[OTel collector]
    ECR[Registry]
  end

  DB[(Primary DB)]
  Models[DeepSeek-V3 / DeepSeek-R1 / providers]

  Client -->|/inference/*| DNS --> Infer
  Client -->|/console/*| DNS --> Web
  Web -->|/console/api, /auth, etc.| Proxy
  Proxy -->|VPC service| API
  Infer -->|DATABASE_URL| DB
  Infer --> KV
  Infer --> Redis
  Infer --> Models
  Infer --> Logs
  Infer --> Lake
  API -->|PRIVATE_DB_URL| DB
  API --> OTEL
  ECR --> API`,
  },
  {
    id: "nested-flow",
    title: "嵌套有向分组",
    source: `flowchart LR
  Input([Input]) --> Parse
  subgraph Outer[Outer orchestration]
    direction RL
    subgraph Inner[Inner pipeline]
      direction TD
      Parse[Parse request] --> Validate{Valid?}
      Validate -->|yes| Cache[(Cache)]
      Cache -->|stale| Validate
    end
    Validate --> Dispatch[[Dispatch work]]
    Dispatch -->|requeue| Parse
  end
  Dispatch -. result .-> Output([Output])
  Output -->|audit| Cache`,
  },
  {
    id: "state-feedback",
    title: "高密度状态流转",
    source: `stateDiagram-v2
  direction TB
  [*] --> Root
  Root --> Alpha: dispatch alpha
  Root --> Beta: dispatch beta
  Alpha --> Merge: alpha complete
  Beta --> Merge: beta complete
  Merge --> Alpha: retry alpha
  Merge --> Beta: retry beta
  Merge --> [*]: finish
  note right of Merge
    Retries preserve the original request
    and remain visible after compaction
  end note`,
  },
  {
    id: "state-composite",
    title: "嵌套复合生命周期",
    source: `stateDiagram-v2
  direction LR
  state Session {
    [*] --> Open
    state Open {
      [*] --> Clean
      Clean --> Dirty: edit
      Dirty --> Clean: save
    }
    Open --> Closing: request close
    Closing --> Open: cancel
    Closing --> [*]: closed
    note right of Dirty: unsaved changes
  }
  [*] --> Session: hydrate
  Session --> [*]: release`,
  },
] as const

function MermanLayoutsStory(props: { context: Plugin.Context }) {
  const dimensions = useTerminalDimensions()
  const theme = useTheme()
  const themes = useThemes()
  const plugins = usePlugin()
  const [selected, setSelected] = createSignal(0)
  const [generation, setGeneration] = createSignal(0)
  const fixture = createMemo(() => fixtures[selected()]!)
  const rendered = createMemo(() => ({ fixture: fixture(), generation: generation() }))
  const markdown = createMemo(() => `\`\`\`mermaid\n${fixture().source}\n\`\`\``)
  const move = (offset: number) => setSelected((current) => (current + offset + fixtures.length) % fixtures.length)

  props.context.keymap.layer(() => ({
    commands: [
      {
        bind: "escape",
        title: "返回组件预览",
        group: "组件预览",
        run: () => props.context.ui.router.navigate({ type: "plugin", name: "storybook" }),
      },
      {
        bind: "left,k",
        title: "上一个示例",
        group: "组件预览",
        run: () => move(-1),
      },
      {
        bind: "right,j",
        title: "下一个示例",
        group: "组件预览",
        run: () => move(1),
      },
      {
        bind: "r",
        title: "重置示例",
        group: "组件预览",
        run: () => {
          setSelected(0)
          setGeneration((current) => current + 1)
        },
      },
    ],
  }))

  return (
    <box
      width={dimensions().width}
      height={dimensions().height}
      flexDirection="column"
      backgroundColor={theme.background.base}
    >
      <Show when={rendered()} keyed>
        {(item) => (
          <scrollbox flexGrow={1} minHeight={0} viewportOptions={{ paddingRight: 1 }}>
            <box paddingLeft={2} paddingRight={2} paddingTop={1} flexDirection="column">
              <text fg={theme.text.base}>{item.fixture.title}</text>
              <text fg={theme.text.muted}>{item.fixture.id}</text>
              <box height={1} />
              <markdown
                width="100%"
                syntaxStyle={themes.currentSyntax()}
                content={markdown()}
                tableOptions={{ style: "grid", cellPaddingX: 1 }}
                conceal={true}
                fg={theme.markdown.text}
                bg={theme.background.base}
                renderBlock={plugins.markdown()}
              />
            </box>
          </scrollbox>
        )}
      </Show>
      <StoryFooter
        context={props.context}
        title="组件预览 / Mermaid 布局"
        details={[`${selected() + 1}/${fixtures.length}`, fixture().id, `${dimensions().width}x${dimensions().height}`]}
        controls={[
          { shortcut: "j/k 或 ←/→", label: "切换示例" },
          { shortcut: "r", label: "重置" },
          { shortcut: "esc", label: "返回" },
        ]}
      />
    </box>
  )
}

export const mermanLayoutsStory: Story = {
  id: "merman-layouts",
  title: "Mermaid 布局",
  render: (context) => <MermanLayoutsStory context={context} />,
}
