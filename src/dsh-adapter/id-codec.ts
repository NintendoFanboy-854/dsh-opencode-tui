/**
 * Stateless, collision-free, 100% reversible branded ID codecs, runtime session alias registry,
 * and ascending ULID-like ID minters bridging DeepSeek Harness identifiers with OpenCode v2
 * Effect Schema prefix invariants.
 */
import { Buffer } from 'node:buffer'
import { Identifier } from '../upstream/schema/identifier.ts'
import type { Form } from '../upstream/schema/form.ts'
import type { Permission } from '../upstream/schema/permission.ts'
import type { SessionID } from '../upstream/schema/session-id.ts'
import type { DshAdapterSharedContext } from './shared-types.ts'

export interface PrefixBijection<Branded extends string = string> {
  readonly toOpenCode: (rawDshId: string) => Branded
  readonly fromOpenCode: (wireId: string) => string
}

/**
 * Builds a stateless reversible prefix bijection:
 * - Strings already starting with `nativePrefix` (and NOT `encodedTag`) pass through unchanged.
 * - All other strings (including arbitrary UUIDs or strings literally starting with `encodedTag`)
 *   encode deterministically to `${encodedTag}${base64url(utf8(rawDshId))}`.
 */
export function makePrefixBijection<Branded extends string = string>(
  nativePrefix: string,
  encodedTag: string,
): PrefixBijection<Branded> {
  if (!encodedTag.startsWith(nativePrefix)) {
    throw new Error(`encodedTag "${encodedTag}" must start with nativePrefix "${nativePrefix}"`)
  }
  const toOpenCode = (rawDshId: string): Branded => {
    if (rawDshId.startsWith(nativePrefix) && !rawDshId.startsWith(encodedTag)) {
      return rawDshId as Branded
    }
    return `${encodedTag}${Buffer.from(rawDshId, 'utf8').toString('base64url')}` as Branded
  }
  const fromOpenCode = (wireId: string): string => {
    if (wireId.startsWith(encodedTag)) {
      return Buffer.from(wireId.slice(encodedTag.length), 'base64url').toString('utf8')
    }
    return wireId
  }
  return { toOpenCode, fromOpenCode }
}

export const sessionIdCodec = makePrefixBijection<SessionID>('ses_', 'ses_b64_')
export const toSessionId = (dshId: string): SessionID => sessionIdCodec.toOpenCode(dshId)
export const fromSessionId = (openCodeId: string): string => sessionIdCodec.fromOpenCode(openCodeId)
export const toOpenCodeSessionId = toSessionId
export const fromOpenCodeSessionId = fromSessionId

export const permissionIdCodec = makePrefixBijection<Permission.ID>('per_', 'per_b64_')
export const toPermissionId = (dshId: string): Permission.ID => permissionIdCodec.toOpenCode(dshId)
export const fromPermissionId = (openCodeId: string): string => permissionIdCodec.fromOpenCode(openCodeId)
export const toOpenCodePermissionId = toPermissionId
export const fromOpenCodePermissionId = fromPermissionId

export const formIdCodec = makePrefixBijection<Form.ID>('frm_', 'frm_b64_')
export const toFormId = (dshId: string): Form.ID => formIdCodec.toOpenCode(dshId)
export const fromFormId = (openCodeId: string): string => formIdCodec.fromOpenCode(openCodeId)
export const toOpenCodeFormId = toFormId
export const fromOpenCodeFormId = fromFormId

/** Mints an ascending `evt_<26-char>` event ID matching `Event.ID.create()`. */
export function mintEventId(): string {
  return `evt_${Identifier.ascending()}`
}

/** Mints an ascending `msg_<26-char>` session message/inbox ID matching `SessionMessage.ID.create()`. */
export function mintMessageId(): string {
  return `msg_${Identifier.ascending()}`
}

/** Converts an `evt_...` event ID into its deterministic `msg_...` counterpart matching `SessionMessage.ID.fromEvent()`. */
export function messageIdFromEventId(eventId: string): string {
  if (eventId.startsWith('evt_')) {
    return `msg_${eventId.slice(4)}`
  }
  return eventId.startsWith('msg_') ? eventId : mintMessageId()
}

/** Mints an ascending `prt_<26-char>` part ID. */
export function mintPartId(): string {
  return `prt_${Identifier.ascending()}`
}

/** Mints an ascending `sh_<26-char>` shell execution ID matching `Shell.ID.create()`. */
export function mintShellId(): string {
  return `sh_${Identifier.ascending()}`
}

/** Mints an ascending `con_<26-char>` OAuth/command connection attempt ID matching `Integration.AttemptID.create()`. */
export function mintAttemptId(): string {
  return `con_${Identifier.ascending()}`
}

/** Mints a descending `ses_<26-char>` session ID matching `SessionID.create()`. */
export function mintSessionId(): SessionID {
  return `ses_${Identifier.descending()}` as SessionID
}

/**
 * Creates the shared `idCodec` bundle injected into `DshAdapterSharedContext`.
 * Maintains bidirectional client-minted `ses_...` <-> `dshId` aliases registered during
 * optimistic `Home` session creation (`POST /api/session`) so every adapter module
 * (`session-routes`, `interaction-routes`, `fleet-routes`, `auth-routes`) resolves the
 * exact same `sessionID`.
 */
export function createDshIdCodec(): DshAdapterSharedContext['idCodec'] {
  const wireAliasByDshId = new Map<string, string>()
  const dshIdByWireAlias = new Map<string, string>()

  return {
    toSessionId: (dshId: string) => {
      const clean = dshId.trim()
      if (!clean) return toSessionId('default')
      return wireAliasByDshId.get(clean) ?? toSessionId(clean)
    },
    fromSessionId: (openCodeId: string) => {
      const clean = openCodeId.trim()
      if (!clean) return ''
      return dshIdByWireAlias.get(clean) ?? fromSessionId(clean)
    },
    bindSessionAlias: (openCodeId: string, dshId: string) => {
      const cleanWire = openCodeId.trim()
      const cleanDsh = dshId.trim()
      if (!cleanWire || !cleanDsh) return
      const prevWire = wireAliasByDshId.get(cleanDsh)
      if (prevWire && prevWire !== cleanWire) {
        dshIdByWireAlias.delete(prevWire)
      }
      const prevDsh = dshIdByWireAlias.get(cleanWire)
      if (prevDsh && prevDsh !== cleanDsh) {
        wireAliasByDshId.delete(prevDsh)
      }
      wireAliasByDshId.set(cleanDsh, cleanWire)
      dshIdByWireAlias.set(cleanWire, cleanDsh)
    },
    toPermissionId: (dshId: string) => toPermissionId(dshId),
    fromPermissionId,
    toFormId: (dshId: string) => toFormId(dshId),
    fromFormId,
  }
}
