import { createMemo } from "solid-js"
import { useTuiPaths } from "../../context/runtime"
import { useTheme } from "../../context/theme"
import { Locale } from "../../util/locale"
import { abbreviateHome } from "../../util/path-format"
import { SessionQuestion } from "./permission"
import { useDialog } from "../../ui/dialog"
import { useClient } from "../../context/client"
import { useToast } from "../../ui/toast"
import { errorMessage } from "../../util/error"
import { DialogWorkspaces, type WorkspaceSelection } from "../../component/dialog-workspaces"
import { useData } from "../../context/data"

export function SessionLocationMissing(props: { directory: string; projectID: string; sessionID: string }) {
  const dialog = useDialog()
  const client = useClient()
  const toast = useToast()
  const data = useData()

  function open() {
    dialog.replace(() => (
      <DialogWorkspaces
        projectID={props.projectID}
        location={{ directory: props.directory }}
        current={{
          type: "directory",
          directory: props.directory,
          subdirectory: !!data.session.get(props.sessionID)?.subpath,
        }}
        onSelect={(selection) => void select(selection)}
      />
    ))
  }

  async function select(selection: WorkspaceSelection) {
    dialog.clear()
    const directory =
      selection.type === "directory"
        ? selection.directory
        : await client.api.worktree
            .create({ projectID: props.projectID, name: selection.name })
            .then((result) => {
              if (!result.directory) throw new Error("未返回有效目录路径")
              return result.directory
            })
            .catch((error) => {
              toast.show({ title: "创建工作目录失败", message: errorMessage(error), variant: "error" })
              return undefined
            })
    if (!directory) return
    await client.api.session.move({ sessionID: props.sessionID, directory }).catch((error) => {
      toast.show({ title: "迁移会话目录失败", message: errorMessage(error), variant: "error" })
    })
  }

  return <SessionLocationUnavailable directory={props.directory} onMove={open} />
}

export function SessionLocationUnavailable(props: { directory: string; onMove: () => void }) {
  const paths = useTuiPaths()
  const theme = useTheme()
  const directory = createMemo(() => Locale.truncateMiddle(abbreviateHome(props.directory, paths.home), 72))

  return (
    <SessionQuestion
      id="session.location-missing"
      group="会话恢复"
      choicesLabel="恢复操作"
      instance={props.directory}
      title="会话所在目录不可用"
      body={
        <box paddingLeft={1} gap={1}>
          <text fg={theme.text.muted}>{directory()}</text>
          <text fg={theme.text.base}>请选择其他有效工作目录以继续当前会话。</text>
        </box>
      }
      options={{ move: "选择工作目录" }}
      onSelect={props.onMove}
    />
  )
}
