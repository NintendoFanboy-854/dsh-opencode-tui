export function errorDetails(input: { title: string; error: string; context?: string; diagnosticRef?: string }) {
  const text = [
    input.title,
    ...(input.context ? [input.context] : []),
    `错误: ${input.error}`,
    ...(input.diagnosticRef ? [`诊断编号: ${input.diagnosticRef}`] : []),
  ].join("\n")
  return {
    text,
    prompt: [
      "请排查当前项目中该 DeepSeek Harness 组件发生故障的根本原因。",
      text,
      ...(input.diagnosticRef
        ? [
            `请查找与诊断编号 ${input.diagnosticRef} 匹配的运行日志并分析触发原因。若当前会话无法读取对应日志，请明确说明并请求提供该日志条目，不要仅凭编号猜测原因。`,
          ]
        : []),
      "请检查相关的项目配置、启动加载流程、所需环境变量与凭证状态、依赖项以及日志，定位问题根因并给出修复建议。注意切勿泄露任何密钥或敏感凭证。",
    ].join("\n\n"),
  }
}
