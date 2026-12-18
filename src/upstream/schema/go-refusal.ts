export * as GoRefusal from "./go-refusal.js"

import { Effect, Option, Schema } from "effect"

/** The next step DeepSeek platform offers on a plan/quota refusal; clients label it by kind and open its URL. */
export const ActionKind = Schema.Literals([
  "renew",
  "pay",
  "update_payment",
  "resume",
  "extra_usage",
  "upgrade",
  "add_balance",
])
export type ActionKind = typeof ActionKind.Type

export const Action = Schema.Struct({ kind: ActionKind, url: Schema.String })
export type Action = typeof Action.Type

/** What an empty-balance refusal (402) needed balance for: plan balance fallback, or API billing. */
export const FundingSource = Schema.Literals(["go_balance", "balance"])
export type FundingSource = typeof FundingSource.Type

/** Why a subscription refused: none without one, otherwise the access phase that refused. */
export const Reason = Schema.Literals(["none", "upcoming", "lapsed", "paused", "ended"])
export type Reason = typeof Reason.Type

// A field the gateway adds later, or one of the wrong shape, decodes as absent instead of discarding the rest.
function lenient<S extends Schema.Top>(schema: S) {
  return Schema.optionalKey(schema.pipe(Schema.catchDecoding(() => Effect.succeedNone)))
}

const decodeBody = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      metadata: Schema.Struct({
        workspace: lenient(Schema.String),
        reason: lenient(Reason),
        resumesAt: lenient(Schema.String),
        limitName: lenient(Schema.String),
        product: lenient(Schema.String),
        source: lenient(FundingSource),
        action: lenient(Action),
        secondary: lenient(Action),
      }),
    }),
  ),
)

/** What the refusal envelope's top-level `metadata` carries from a provider error body. */
export function decode(body: string | undefined) {
  if (body === undefined) return undefined
  const metadata = Option.getOrUndefined(decodeBody(body))?.metadata
  if (metadata === undefined) return undefined
  const resumesAt = metadata.resumesAt === undefined ? Number.NaN : Date.parse(metadata.resumesAt)
  return {
    ...metadata,
    resumesAt: Number.isNaN(resumesAt) ? undefined : resumesAt,
    workspace: metadata.workspace && /^(?:org|wrk)_[\w-]+$/.test(metadata.workspace) ? metadata.workspace : undefined,
    action: consoleAction(metadata.action),
    secondary: consoleAction(metadata.secondary),
  }
}

// Only allow verified DeepSeek platform console URLs over HTTPS.
function consoleAction(action: Action | undefined) {
  const url = action && URL.parse(action.url)
  if (!url || url.protocol !== "https:" || url.username !== "" || url.password !== "") return undefined
  return url.hostname === "deepseek.com" || url.hostname.endsWith(".deepseek.com")
    ? { ...action, url: url.href }
    : undefined
}

export type Info = NonNullable<ReturnType<typeof decode>>

/** Localized plan label for quota/subscription refusal notices. */
export function planName(product: string | undefined) {
  if (product === "go-teams") return "DeepSeek 团队版"
  if (product === "go-plus") return "DeepSeek 增强版"
  return "DeepSeek API"
}

/** DeepSeek open platform billing / documentation URL. */
export function goPage(_workspace: string | undefined) {
  return "https://platform.deepseek.com/usage"
}
