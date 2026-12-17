import type { CliRenderer, CliRendererConfig } from "@opentui/core"
import { Effect } from "effect"

export const create = (
  _options: CliRendererConfig,
  _version: string,
): Effect.Effect<CliRenderer, Error> =>
  Effect.fail(new Error("OPENCODE_DRIVE simulation server is not enabled in dsh-opencode-tui"))

export * as Drive from "./simulation"
