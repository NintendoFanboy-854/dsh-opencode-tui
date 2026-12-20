export const TIPS: readonly string[] = [
  "输入 @ 快速引用工作区代码文件或图片附件",
  "按 Shift+Tab 或 F10 在工作区写入、计划模式、完全访问与只读之间切换",
  "按 Ctrl+P 打开全局命令面板，快速搜索所有功能",
  "输入 /account 配置 DeepSeek 账号授权或第三方 API 密钥",
  "输入 /team 开启多代理任务看板与写范围冲突检测",
  "输入 /images 在终端内直接预览图表与 Office 文档渲染页",
  "以 ! 开头可直接执行本地终端 Shell 命令",
  "按 Ctrl+T 循环切换模型推理思考强度",
]

export function pickTip(index: number): string {
  if (TIPS.length === 0) return ""
  const normalized = ((index % TIPS.length) + TIPS.length) % TIPS.length
  return TIPS[normalized] ?? TIPS[0]!
}

export function randomTip(): string {
  if (TIPS.length === 0) return ""
  return TIPS[Math.floor(Math.random() * TIPS.length)] ?? TIPS[0]!
}

export default TIPS
