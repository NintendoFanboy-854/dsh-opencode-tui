import { Buffer } from 'node:buffer'
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { provideCmdline } from '@deepseek-ai/dsh-cmdline'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION, SessionId, type Session } from '@deepseek-ai/dsh-session'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCordisTuiBridge } from '../src/bridge/cordis-store.ts'
import {
  computeSha256Hex,
  createDshOpenCodeAdapter,
  setDshInProcessFetch,
} from '../src/dsh-adapter/index.ts'
import { fetchDshState } from '../src/dsh-adapter/plugins/dsh-features.tsx'
import { Config, parseStartupCliArgs } from '../src/index.tsx'

function buildDistinct1x1Png(seedByte: number): Uint8Array {
  // Valid minimal PNG signature + IHDR + custom tEXt chunk (varying seedByte) + IDAT + IEND
  const basePngHex =
    '89504e470d0a1a0a' +
    '0000000d49484452000000010000000108060000001f15c489' +
    '0000000a49444154789c63000100000500010d0a2db4'
  const endChunkHex = '0000000049454e44ae426082'
  const tagPayload = Buffer.from(`id=${String(seedByte)}`, 'ascii')
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(tagPayload.byteLength, 0)
  const typeBuf = Buffer.from('tEXt', 'ascii')
  const crcPlaceholder = Buffer.alloc(4)
  crcPlaceholder.writeUInt32BE((0x5a000000 | (seedByte & 0xff)) >>> 0, 0)
  return new Uint8Array(
    Buffer.concat([
      Buffer.from(basePngHex, 'hex'),
      lenBuf,
      typeBuf,
      tagPayload,
      crcPlaceholder,
      Buffer.from(endChunkHex, 'hex'),
    ]),
  )
}

function createV090AdapterFixture(cwd: string) {
  const ctx = new Context()
  const sid = SessionId('sess-v090-1')
  let activePermissionPreset = 'workspace-write'
  let nextAttachmentSeq = 1

  const session = {
    id: sid,
    header: {
      version: SESSION_FORMAT_VERSION,
      id: sid,
      createdAt: Date.now(),
      cwd,
      origin: 'user',
    },
    events: () => [],
    readEvents: async () => [],
    requestHeader: () => undefined,
  } as unknown as Session

  const followupSpy = vi.fn((_msg: UserMessage) => undefined)

  const agent = {
    id: sid,
    session,
    ctx: new Context(),
    status: 'idle' as const,
    model: {
      current: () => ({ provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high' }),
      select: () => {},
    },
    followup: followupSpy,
    steer: vi.fn(),
    cancel: vi.fn(),
  }

  const permissionSetSpy = vi.fn((_sess: Session, nextPreset: string) => {
    activePermissionPreset = nextPreset
  })

  const admitEncodedImagesSpy = vi.fn(
    async (items: ReadonlyArray<{ mediaType: string; data: string; name?: string }>) =>
      items.map((it) => ({
        attachmentId: `att-v090-${String(nextAttachmentSeq++)}`,
        mediaType: it.mediaType as 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif',
        bytes: Buffer.from(it.data, 'base64').byteLength,
        width: 1,
        height: 1,
        name: it.name,
      })),
  )

  ctx.provide('sessions', {
    get: (id: string) => (id === sid ? session : undefined),
    list: () => [session],
    flush: async () => true,
  })
  ctx.provide('agents', {
    create: async () => ({ agent, dispose: async () => {} }),
    resume: async () => ({ agent, dispose: async () => {} }),
    get: () => agent,
    list: () => [agent],
    turnBoundaryOf: () => ({
      openTurnStartSeq: null,
      lastStepStartSeq: null,
      lastStepBoundary: null,
      lastTurn: 0,
    }),
  })
  ctx.provide('commands', {
    list: () => [
      { name: 'model', description: 'Switch model' },
      { name: 'connect', description: 'Connect account' },
      { name: 'office', description: 'Office suite' },
    ],
    find: () => undefined,
    execute: async () => undefined,
  })
  ctx.provide('skills', {
    list: async () => [
      { name: 'office', description: 'Duplicate office skill', userInvocable: true },
      { name: '/OFFICE', description: 'Case-insensitive duplicate office skill', userInvocable: true },
      { name: 'model', description: 'UI dialog command collision', userInvocable: true },
      { name: 'connect', description: 'UI dialog command collision', userInvocable: true },
      { name: 'audit-perf', description: '终端渲染性能基线分析', userInvocable: true },
      { name: '/Audit-Perf', description: '大小写重复技能', userInvocable: true },
      { name: 'hidden-internal', description: '内部非用户直接调用技能', userInvocable: false },
    ],
  })
  ctx.provide('tools', { get: () => undefined, getAll: () => [] })
  ctx.provide('attachments', { admitEncodedImages: admitEncodedImagesSpy })
  ctx.provide('permissionPresets', {
    names: ['read-only', 'workspace-write', 'danger-full-access'],
    current: () => activePermissionPreset,
    set: permissionSetSpy,
  })

  return {
    ctx,
    sid,
    followupSpy,
    admitEncodedImagesSpy,
    permissionSetSpy,
    getActivePermissionPreset: () => activePermissionPreset,
  }
}

afterEach(() => {
  setDshInProcessFetch(undefined)
})

describe('v0.9.0 Chinese Rebrand, Media Protocol Admission & Permission Alias Regression Suite', () => {
  it('(a) decodes, stages, admits to ctx.attachments + agent.followup, registers in DshMediaStore, and deduplicates DshStateSnapshot.renderedImages across all 4 image protocols', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-v090-media-'))
    try {
      const pngDataUri = buildDistinct1x1Png(1)
      const pngLocalFile = buildDistinct1x1Png(2)
      const pngMediaUri = buildDistinct1x1Png(3)
      const pngHttpExpMedia = buildDistinct1x1Png(4)

      const hashDataUri = computeSha256Hex(pngDataUri)
      const hashLocalFile = computeSha256Hex(pngLocalFile)
      const hashMediaUri = computeSha256Hex(pngMediaUri)
      const hashHttpExpMedia = computeSha256Hex(pngHttpExpMedia)

      const localPngPath = path.join(tmpDir, 'local-diagram.png')
      await writeFile(localPngPath, pngLocalFile)
      const localFileUrl = pathToFileURL(localPngPath).href

      const fixture = createV090AdapterFixture(tmpDir)
      const bridge = await createCordisTuiBridge({
        ctx: fixture.ctx,
        startup: { cwd: tmpDir, resumeSessionId: fixture.sid },
      })
      const adapter = createDshOpenCodeAdapter({
        bridge,
        ctx: fixture.ctx,
        startup: { cwd: tmpDir, resumeSessionId: fixture.sid },
      })

      try {
        // Pre-seed pure in-memory content-addressed blobs (path === undefined) for `media:<sha256>` and `http://dsh.local/api/experimental/media/<sha256>`
        expect(adapter.media.registerBuffer(pngMediaUri, 'image/png', undefined, 'media-ref.png')).toBe(hashMediaUri)
        expect(adapter.media.registerBuffer(pngHttpExpMedia, 'image/png', undefined, 'exp-http.png')).toBe(
          hashHttpExpMedia,
        )
        expect(adapter.media.get(hashMediaUri)?.path).toBeUndefined()
        expect(adapter.media.get(hashHttpExpMedia)?.path).toBeUndefined()

        const createSessionRes = await adapter.fetch('http://dsh.local/api/session', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'v0.9.0 四协议图片逐一吸收回归验证' }),
        })
        expect(createSessionRes.status).toBe(200)
        const createdSessionJson = (await createSessionRes.json()) as { data: { id: string } }
        const wireSessionId = createdSessionJson.data.id

        const protocolCases = [
          {
            label: 'data:image/png;base64,...',
            expectedBytes: pngDataUri,
            expectedHash: hashDataUri,
            filePayload: {
              uri: `data:image/png;base64,${Buffer.from(pngDataUri).toString('base64')}`,
              mime: 'image/png',
              name: 'pasted-clipboard.png',
            },
          },
          {
            label: 'file:// local path',
            expectedBytes: pngLocalFile,
            expectedHash: hashLocalFile,
            filePayload: {
              uri: localFileUrl,
              mime: 'image/png',
              name: 'local-diagram.png',
            },
          },
          {
            label: 'media:<sha256> buffer-only store entry',
            expectedBytes: pngMediaUri,
            expectedHash: hashMediaUri,
            filePayload: {
              uri: `media:${hashMediaUri}`,
              mime: 'image/png',
              name: 'media-ref.png',
            },
          },
          {
            label: 'http://dsh.local/api/experimental/media/<sha256> buffer-only store entry',
            expectedBytes: pngHttpExpMedia,
            expectedHash: hashHttpExpMedia,
            filePayload: {
              uri: `http://dsh.local/api/experimental/media/${hashHttpExpMedia}`,
              mime: 'image/png',
              name: 'exp-http.png',
            },
          },
        ] as const

        // Verify each of the 4 protocols individually reaches admitEncodedImagesSpy AND agent.followup image blocks
        for (const testCase of protocolCases) {
          fixture.admitEncodedImagesSpy.mockClear()
          fixture.followupSpy.mockClear()

          const promptRes = await adapter.fetch(`http://dsh.local/api/session/${wireSessionId}/prompt_async`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              text: `验证协议 ${testCase.label}`,
              files: [testCase.filePayload],
            }),
          })
          expect(promptRes.status).toBe(200)

          await vi.waitFor(() => {
            expect(fixture.followupSpy).toHaveBeenCalledTimes(1)
          })

          expect(fixture.admitEncodedImagesSpy).toHaveBeenCalled()
          const latestAdmitItems = fixture.admitEncodedImagesSpy.mock.calls.at(-1)?.[0]
          expect(latestAdmitItems).toHaveLength(1)
          expect(latestAdmitItems?.[0]?.mediaType).toBe('image/png')
          expect(
            Buffer.from(latestAdmitItems![0]!.data, 'base64').equals(Buffer.from(testCase.expectedBytes)),
          ).toBe(true)

          const deliveredUserMsg = fixture.followupSpy.mock.calls[0]?.[0]
          expect(deliveredUserMsg).toBeDefined()
          const imageBlocks = deliveredUserMsg!.content.filter(
            (block): block is Extract<(typeof deliveredUserMsg.content)[number], { type: 'image' }> =>
              block.type === 'image',
          )
          expect(imageBlocks).toHaveLength(1)
          expect(imageBlocks[0]?.attachment.mediaType).toBe('image/png')
          expect(imageBlocks[0]?.attachment.bytes).toBe(testCase.expectedBytes.byteLength)

          // Stored entry now also carries a concrete staged/local filesystem path
          expect(typeof adapter.media.get(testCase.expectedHash)?.path).toBe('string')
        }

        // Resubmit identical image across all 4 protocol forms to verify content-addressed deduplication
        const dupPromptRes = await adapter.fetch(`http://dsh.local/api/session/${wireSessionId}/prompt_async`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            text: '重复提交同一图像以验证去重',
            files: [
              {
                uri: `data:image/png;base64,${Buffer.from(pngLocalFile).toString('base64')}`,
                mime: 'image/png',
                name: 'dup-paste.png',
              },
              {
                uri: localFileUrl,
                mime: 'image/png',
                name: 'local-diagram.png',
              },
              {
                uri: `media:${hashLocalFile}`,
                mime: 'image/png',
                name: 'dup-media.png',
              },
              {
                uri: `http://dsh.local/api/experimental/media/${hashLocalFile}`,
                mime: 'image/png',
                name: 'dup-http.png',
              },
            ],
          }),
        })
        expect(dupPromptRes.status).toBe(200)

        // 1. Verify DshMediaStore.listEntries() contains all 4 unique hashes without duplicate entries
        const entries = adapter.media.listEntries()
        const entryHashes = entries.map((e) => e.hash)
        expect(new Set(entryHashes).size).toBe(entryHashes.length)
        expect(entryHashes).toEqual(
          expect.arrayContaining([hashDataUri, hashLocalFile, hashMediaUri, hashHttpExpMedia]),
        )
        expect(entries.length).toBe(4)

        for (const [expectedHash, expectedBytes] of [
          [hashDataUri, pngDataUri],
          [hashLocalFile, pngLocalFile],
          [hashMediaUri, pngMediaUri],
          [hashHttpExpMedia, pngHttpExpMedia],
        ] as const) {
          const hit = entries.find((e) => e.hash === expectedHash)
          expect(hit).toBeDefined()
          expect(hit?.mime).toBe('image/png')
          expect(Buffer.from(hit!.bytes).equals(Buffer.from(expectedBytes))).toBe(true)

          const httpGet = await adapter.fetch(`http://dsh.local/api/experimental/media/${expectedHash}`)
          expect(httpGet.status).toBe(200)
          expect(httpGet.headers.get('content-type')).toBe('image/png')
          const fetchedBytes = new Uint8Array(await httpGet.arrayBuffer())
          expect(Buffer.from(fetchedBytes).equals(Buffer.from(expectedBytes))).toBe(true)
        }

        // 2. Verify DshStateSnapshot.renderedImages aggregates all 4 images with zero duplicates
        const snapshot = await fetchDshState(adapter.fetch)
        const renderedUris = snapshot.renderedImages.map((img) => img.uri)
        expect(new Set(renderedUris).size).toBe(renderedUris.length)
        expect(renderedUris).toEqual(
          expect.arrayContaining([
            `media:${hashDataUri}`,
            `media:${hashLocalFile}`,
            `media:${hashMediaUri}`,
            `media:${hashHttpExpMedia}`,
          ]),
        )
        expect(snapshot.renderedImages.length).toBe(4)
      } finally {
        await adapter.dispose()
        await bridge.dispose()
      }
    } finally {
      await rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('(b) normalizes permission preset aliases (yolo, full-access, bypassPermissions, allow-all) to danger-full-access in CLI parseStartupCliArgs and /api/dsh/action setPermissionPreset', async () => {
    const aliases = ['yolo', 'full-access', 'bypassPermissions', 'allow-all'] as const

    for (const alias of aliases) {
      // Direct argv array overload
      const parsedFromArgs = parseStartupCliArgs(['--permission-mode', alias])
      expect(parsedFromArgs?.permissionMode).toBe('danger-full-access')
      expect(parsedFromArgs?.locale).toBe('zh-CN')

      // Cordis Context overload
      const cliCtx = new Context()
      provideCmdline(cliCtx, {
        args: ['--permission-mode', alias],
        exit: () => {},
        ready: {
          onReady: (fn) => {
            fn()
            return () => {}
          },
        },
      })
      const parsedFromCtx = parseStartupCliArgs(cliCtx)
      expect(parsedFromCtx?.permissionMode).toBe('danger-full-access')
    }

    const fixture = createV090AdapterFixture('/workspace/v090-perm-aliases')
    const bridge = await createCordisTuiBridge({
      ctx: fixture.ctx,
      startup: { cwd: '/workspace/v090-perm-aliases', resumeSessionId: fixture.sid },
    })
    const adapter = createDshOpenCodeAdapter({
      bridge,
      ctx: fixture.ctx,
      startup: { cwd: '/workspace/v090-perm-aliases', resumeSessionId: fixture.sid },
    })

    try {
      for (const alias of aliases) {
        await bridge.setPermissionPreset?.('workspace-write')
        expect(bridge.state.permissionPreset).toBe('workspace-write')

        const actionRes = await adapter.fetch('http://dsh.local/api/dsh/action', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            action: 'setPermissionPreset',
            payload: { preset: alias },
          }),
        })
        expect(actionRes.status).toBe(200)
        const actionJson = (await actionRes.json()) as {
          ok: boolean
          data?: { permissionMode?: string; permissionPreset?: string }
          state?: { permissionMode?: string }
        }
        expect(actionJson.ok).toBe(true)
        expect(actionJson.data?.permissionPreset).toBe('danger-full-access')
        expect(actionJson.data?.permissionMode).toBe('danger-full-access')
        expect(actionJson.state?.permissionMode).toBe('danger-full-access')
        expect(bridge.state.permissionPreset).toBe('danger-full-access')
        expect(fixture.getActivePermissionPreset()).toBe('danger-full-access')
      }
    } finally {
      await adapter.dispose()
      await bridge.dispose()
    }
  })

  it('(c) returns deduplicated commands from GET /api/command without UI dialog collisions and enforces zh-CN as default locale', async () => {
    expect(Config({}).locale).toBe('zh-CN')
    expect(parseStartupCliArgs([])?.locale).toBe('zh-CN')

    const fixture = createV090AdapterFixture('/workspace/v090-zh-commands')
    const bridge = await createCordisTuiBridge({
      ctx: fixture.ctx,
      startup: { cwd: '/workspace/v090-zh-commands', resumeSessionId: fixture.sid },
    })
    const adapter = createDshOpenCodeAdapter({
      bridge,
      ctx: fixture.ctx,
      startup: { cwd: '/workspace/v090-zh-commands', resumeSessionId: fixture.sid },
    })

    try {
      expect(bridge.state.locale).toBe('zh-CN')

      // Virtual CWD GET /api/location hydration succeeds with 200 (no false 400 LocationNotFoundError)
      const locRes = await adapter.fetch(
        `http://dsh.local/api/location?location[directory]=${encodeURIComponent('/workspace/v090-zh-commands')}`,
      )
      expect(locRes.status).toBe(200)
      const locJson = (await locRes.json()) as { directory: string }
      expect(locJson.directory).toBe('/workspace/v090-zh-commands')

      const cfgRes = await adapter.fetch('http://dsh.local/api/config')
      expect(cfgRes.status).toBe(200)
      const cfgDocs = (await cfgRes.json()) as Array<{ type: string; info: { locale?: string } }>
      expect(cfgDocs[0]?.info.locale).toBe('zh-CN')

      const cmdRes = await adapter.fetch('http://dsh.local/api/command')
      expect(cmdRes.status).toBe(200)
      const cmdJson = (await cmdRes.json()) as {
        data: ReadonlyArray<{ name: string; description?: string }>
      }
      const names = cmdJson.data.map((c) => c.name)
      const lowerNames = names.map((n) => n.toLowerCase())

      expect(names.length).toBeGreaterThanOrEqual(3)
      expect(new Set(lowerNames).size).toBe(names.length)
      expect(lowerNames).toContain('office')
      expect(lowerNames).toContain('goal')
      expect(lowerNames).toContain('audit-perf')
      expect(lowerNames).not.toContain('model')
      expect(lowerNames).not.toContain('connect')
      expect(lowerNames).not.toContain('hidden-internal')

      const officeCmd = cmdJson.data.find((c) => c.name === 'office')
      const goalCmd = cmdJson.data.find((c) => c.name === 'goal')
      expect(officeCmd?.description).toMatch(/文档|生成/)
      expect(goalCmd?.description).toMatch(/目标/)
    } finally {
      await adapter.dispose()
      await bridge.dispose()
    }
  })

  it('(d) enforces negative error boundaries for non-existent /api/location, unknown media hash, /api/fs/read path traversal, and workspace symlink escapes', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-v090-neg-'))
    const outsideDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-v090-outside-'))
    try {
      const insideFile = path.join(tmpDir, 'inside.txt')
      const outsideFile = path.join(outsideDir, 'secret.txt')
      const escapingSymlink = path.join(tmpDir, 'escape-link.txt')
      await writeFile(insideFile, 'workspace-ok', 'utf8')
      await writeFile(outsideFile, 'outside-secret', 'utf8')
      await symlink(outsideFile, escapingSymlink)

      const fixture = createV090AdapterFixture(tmpDir)
      const bridge = await createCordisTuiBridge({
        ctx: fixture.ctx,
        startup: { cwd: tmpDir, resumeSessionId: fixture.sid },
      })
      const adapter = createDshOpenCodeAdapter({
        bridge,
        ctx: fixture.ctx,
        startup: { cwd: tmpDir, resumeSessionId: fixture.sid },
      })

      try {
        // 1. Non-current non-existent directory -> 400 LocationNotFoundError
        const missingDir = path.join(tmpDir, 'does-not-exist-subdir')
        const badLocRes = await adapter.fetch(
          `http://dsh.local/api/location?directory=${encodeURIComponent(missingDir)}`,
        )
        expect(badLocRes.status).toBe(400)
        const badLocJson = (await badLocRes.json()) as {
          _tag?: string
          error?: { type?: string }
        }
        expect(badLocJson._tag).toBe('LocationNotFoundError')
        expect(badLocJson.error?.type).toBe('InvalidDirectory')

        // 2. Unknown SHA-256 media hash -> 404 media_not_found
        const unknownMediaRes = await adapter.fetch(
          'http://dsh.local/api/experimental/media/0000000000000000000000000000000000000000000000000000000000000000',
        )
        expect(unknownMediaRes.status).toBe(404)
        const unknownMediaJson = (await unknownMediaRes.json()) as {
          error?: { type?: string }
        }
        expect(unknownMediaJson.error?.type).toBe('media_not_found')

        // 3. Encoded directory traversal -> 400 invalid_path
        const traversalRes = await adapter.fetch('http://dsh.local/api/fs/read/..%2F..%2Fetc%2Fpasswd')
        expect(traversalRes.status).toBe(400)
        const traversalJson = (await traversalRes.json()) as {
          error?: { type?: string }
        }
        expect(traversalJson.error?.type).toBe('invalid_path')

        // 4. Symlink inside workspace pointing outside workspace -> 400 invalid_path
        const symlinkEscapeRes = await adapter.fetch('http://dsh.local/api/fs/read/escape-link.txt')
        expect(symlinkEscapeRes.status).toBe(400)
        const symlinkEscapeJson = (await symlinkEscapeRes.json()) as {
          error?: { type?: string }
        }
        expect(symlinkEscapeJson.error?.type).toBe('invalid_path')

        // Positive control: regular file inside workspace remains readable
        const validFsRes = await adapter.fetch('http://dsh.local/api/fs/read/inside.txt')
        expect(validFsRes.status).toBe(200)
        expect(await validFsRes.text()).toBe('workspace-ok')
      } finally {
        await adapter.dispose()
        await bridge.dispose()
      }
    } finally {
      await rm(tmpDir, { recursive: true, force: true })
      await rm(outsideDir, { recursive: true, force: true })
    }
  })
})
