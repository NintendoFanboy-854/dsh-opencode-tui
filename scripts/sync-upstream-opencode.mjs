#!/usr/bin/env node
import { spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..")
const LOCK_PATH = path.join(REPO_ROOT, "upstream-lock.json")
const USER_AGENT =
  "Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)"

function parseArgs(argv) {
  const opts = {
    verifyOnly: false,
    check: false,
    offline: false,
    dryRun: false,
    skipBuild: false,
    json: false,
    sourceDir: null,
    tarball: null,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === "--verify-only") opts.verifyOnly = true
    else if (arg === "--check") opts.check = true
    else if (arg === "--offline") opts.offline = true
    else if (arg === "--dry-run") opts.dryRun = true
    else if (arg === "--skip-build") opts.skipBuild = true
    else if (arg === "--json") opts.json = true
    else if (arg === "--source-dir" && i + 1 < argv.length) opts.sourceDir = argv[++i]
    else if (arg === "--tarball" && i + 1 < argv.length) opts.tarball = argv[++i]
    else if (arg === "--help" || arg === "-h") {
      console.log(
        [
          "Usage: node scripts/sync-upstream-opencode.mjs [options]",
          "  --verify-only        Run hygiene gates and lock integrity checks only",
          "  --check              Check latest upstream tag (respects --offline)",
          "  --offline            Never perform network requests during --check",
          "  --source-dir <dir>   Path to unpacked upstream anomalyco/opencode source tree",
          "  --tarball <tgz>      Path to upstream .tar.gz archive",
          "  --dry-run            Compute diff & protection report without modifying files",
          "  --skip-build         Skip tsc --noEmit and vite build after syncing",
          "  --json               Emit machine-readable JSON output",
        ].join("\n"),
      )
      process.exit(0)
    }
  }
  return opts
}

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex")
}

function walkFiles(dir) {
  const results = []
  if (!fs.existsSync(dir)) return results
  const stack = [dir]
  while (stack.length > 0) {
    const cur = stack.pop()
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (entry.isFile()) results.push(full)
    }
  }
  return results.sort()
}

function runHygieneGates(lock) {
  const srcDir = path.join(REPO_ROOT, "src")
  const files = walkFiles(srcDir).filter((f) => /\.(ts|tsx|js|jsx|mjs)$/.test(f))
  const unshimmedBunRefs = []
  const onKeyPressProps = []
  const fitCoverHits = []

  for (const file of files) {
    const rel = path.relative(REPO_ROOT, file).replaceAll(path.sep, "/")
    const content = fs.readFileSync(file, "utf8")
    const isCommentOrShim = rel.endsWith(".bun.ts") || rel.endsWith(".node.ts")

    if (!isCommentOrShim && /\bBun\./.test(content)) {
      const lines = content.split("\n")
      lines.forEach((line, idx) => {
        const trimmed = line.trim()
        if (trimmed.startsWith("//") || trimmed.startsWith("*")) return
        if (/\bBun\./.test(trimmed)) unshimmedBunRefs.push(`${rel}:${idx + 1}`)
      })
    }

    if (/\bonKeyPress\s*=/.test(content)) {
      onKeyPressProps.push(rel)
    }

    if (rel.includes("/media/") || rel.endsWith("/media.ts") || rel.endsWith("gallery.ts")) {
      if (/fit\s*=\s*["']cover["']/.test(content)) {
        fitCoverHits.push(rel)
      }
    }
  }

  // Visible OpenCode mentions check across user-facing Chinese UI files and all tui .tsx components
  const visibleOpenCodeHits = []
  const visibleFiles = new Set([
    ...walkFiles(path.join(REPO_ROOT, "src/upstream/tui")).filter((f) => f.endsWith(".tsx")),
    path.join(REPO_ROOT, "src/upstream/tui/component/tips.ts"),
  ])
  for (const full of [...visibleFiles].sort()) {
    if (!fs.existsSync(full)) continue
    const rel = path.relative(REPO_ROOT, full).replaceAll(path.sep, "/")
    const content = fs.readFileSync(full, "utf8")
    const lines = content.split("\n")
    lines.forEach((line, idx) => {
      const trimmed = line.trim()
      if (
        !trimmed ||
        trimmed.startsWith("import ") ||
        trimmed.startsWith("export type ") ||
        trimmed.startsWith("//") ||
        trimmed.startsWith("*") ||
        trimmed.startsWith("/*")
      ) {
        return
      }
      // Strip inline regex literals like /OpenCode.../gi used for sanitization
      const withoutRegex = trimmed.replace(/\/[^/\n]*opencode[^/\n]*\/[gimsuy]*/gi, "")
      if (!/OpenCode/.test(withoutRegex) && !/["'`][^"'`]*\bopencode\b[^"'`]*["'`]/i.test(withoutRegex)) {
        return
      }
      // Match quoted strings containing OpenCode (case-sensitive brand) or multi-word visible phrases with opencode
      const strMatches = withoutRegex.match(/(["'`])(?:\\.|(?!\1)[^\\\n])*\1/g) ?? []
      const hasVisibleInString = strMatches.some((lit) => {
        const inner = lit.slice(1, -1)
        if (/^@opencode\//.test(inner)) return false
        if (/^opencode[a-z0-9._-]*$/i.test(inner) && !/[A-Z]/.test(inner)) return false
        if (/^https?:\/\//i.test(inner)) return false
        if (/\bOpenCode\b/.test(inner)) return true
        if (/\bopencode\b/i.test(inner) && /\s/.test(inner)) return true
        return false
      })
      // Also catch raw JSX text nodes containing OpenCode
      const hasVisibleInJsx = />\s*[^<{]*\bOpenCode\b[^<{]*</.test(withoutRegex)
      if (hasVisibleInString || hasVisibleInJsx) {
        visibleOpenCodeHits.push(`${rel}:${idx + 1}`)
      }
    })
  }

  const gates = lock.hygieneGates ?? {
    maxUnshimmedBunRefs: 0,
    maxVisibleOpenCodeMentions: 0,
    maxFitCoverCount: 0,
    maxOnKeyPressProps: 0,
  }

  const violations = []
  if (unshimmedBunRefs.length > gates.maxUnshimmedBunRefs) {
    violations.push(`unshimmedBunRefs=${unshimmedBunRefs.length} (max ${gates.maxUnshimmedBunRefs})`)
  }
  if (visibleOpenCodeHits.length > gates.maxVisibleOpenCodeMentions) {
    violations.push(`visibleOpenCodeMentions=${visibleOpenCodeHits.length} (max ${gates.maxVisibleOpenCodeMentions})`)
  }
  if (fitCoverHits.length > gates.maxFitCoverCount) {
    violations.push(`fitCoverCount=${fitCoverHits.length} (max ${gates.maxFitCoverCount})`)
  }
  if (onKeyPressProps.length > gates.maxOnKeyPressProps) {
    violations.push(`onKeyPressProps=${onKeyPressProps.length} (max ${gates.maxOnKeyPressProps})`)
  }

  return {
    ok: violations.length === 0,
    counts: {
      unshimmedBunRefs: unshimmedBunRefs.length,
      visibleOpenCodeMentions: visibleOpenCodeHits.length,
      fitCoverCount: fitCoverHits.length,
      onKeyPressProps: onKeyPressProps.length,
    },
    samples: {
      unshimmedBunRefs: unshimmedBunRefs.slice(0, 10),
      visibleOpenCodeMentions: visibleOpenCodeHits.slice(0, 10),
      fitCoverHits: fitCoverHits.slice(0, 10),
      onKeyPressProps: onKeyPressProps.slice(0, 10),
    },
    violations,
  }
}

function checkProtectedIntegrity(lock) {
  const details = []
  let drifted = 0
  for (const item of lock.protectedLocalFiles ?? []) {
    const full = path.join(REPO_ROOT, item.path)
    if (!fs.existsSync(full)) {
      drifted += 1
      details.push({ path: item.path, status: "missing", expected: item.sha256, actual: null })
      continue
    }
    const actual = sha256File(full)
    if (actual !== item.sha256) {
      drifted += 1
      details.push({ path: item.path, status: "modified", expected: item.sha256, actual })
    } else {
      details.push({ path: item.path, status: "intact", expected: item.sha256, actual })
    }
  }
  return { total: details.length, drifted, details }
}

function verifyInstalledOpentui(lock) {
  const checks = {}
  let ok = true
  for (const [pkg, expected] of Object.entries(lock.opentuiPackages ?? {})) {
    const pj = path.join(REPO_ROOT, "node_modules", ...pkg.split("/"), "package.json")
    if (!fs.existsSync(pj)) {
      checks[pkg] = { expected, actual: null, ok: false }
      ok = false
      continue
    }
    const actual = JSON.parse(fs.readFileSync(pj, "utf8")).version
    const match = actual === expected
    checks[pkg] = { expected, actual, ok: match }
    if (!match) ok = false
  }
  return { ok, packages: checks }
}

async function checkUpstreamRemote(lock, offline) {
  if (offline) {
    return {
      status: "offline",
      currentTag: lock.upstreamTag,
      latestTag: null,
      updateAvailable: false,
    }
  }
  const url = `https://api.github.com/repos/${lock.upstreamRepo}/releases/latest`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5000)
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": USER_AGENT, Accept: "application/vnd.github+json" },
    })
    if (!res.ok) {
      return {
        status: "http_error",
        httpStatus: res.status,
        currentTag: lock.upstreamTag,
        latestTag: null,
        updateAvailable: false,
      }
    }
    const data = await res.json()
    const latestTag = data?.tag_name ?? null
    return {
      status: "ok",
      currentTag: lock.upstreamTag,
      latestTag,
      updateAvailable: Boolean(latestTag && latestTag !== lock.upstreamTag),
    }
  } catch (err) {
    return {
      status: "offline",
      error: err instanceof Error ? err.message : String(err),
      currentTag: lock.upstreamTag,
      latestTag: null,
      updateAvailable: false,
    }
  } finally {
    clearTimeout(timer)
  }
}

function emit(result, asJson, exitCode = 0) {
  if (asJson) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    console.log(`[sync-upstream] mode=${result.mode} ok=${result.ok}`)
    if (result.lock) {
      console.log(`  lock: ${result.lock.upstreamRepo}@${result.lock.upstreamTag} (${result.lock.upstreamCommit.slice(0, 10)}), opentui=${result.lock.opentuiVersion}`)
    }
    if (result.hygiene) {
      console.log(`  hygiene: ${JSON.stringify(result.hygiene.counts)} ok=${result.hygiene.ok}`)
    }
    if (result.diff) {
      console.log(
        `  diff: unchanged=${result.diff.unchanged} protectedSkipped=${result.diff.protectedSkipped.length} candidates=${result.diff.candidates.length} newUpstreamOnly=${result.diff.newUpstreamOnly.length}`,
      )
    }
    if (result.remote) {
      console.log(`  remote: status=${result.remote.status} current=${result.remote.currentTag} latest=${result.remote.latestTag ?? "n/a"}`)
    }
  }
  process.exitCode = exitCode
}

function computeDiffPlan(lock, sourceRoot) {
  const protectedSet = new Set((lock.protectedLocalFiles ?? []).map((x) => x.path))
  const protectedSkipped = []
  const candidates = []
  const newUpstreamOnly = []
  let unchanged = 0

  for (const [locRel, upRel] of Object.entries(lock.packageMappings ?? {})) {
    const locDir = path.join(REPO_ROOT, locRel)
    const upDir = path.join(sourceRoot, upRel)
    if (!fs.existsSync(upDir) || !fs.existsSync(locDir)) continue
    const locFiles = walkFiles(locDir)
    for (const locFile of locFiles) {
      const sub = path.relative(locDir, locFile).replaceAll(path.sep, "/")
      const repoRel = `${locRel}/${sub}`.replaceAll(path.sep, "/")
      const upFile = path.join(upDir, sub)
      if (!fs.existsSync(upFile)) continue
      const same = fs.readFileSync(locFile).equals(fs.readFileSync(upFile))
      if (same) {
        unchanged += 1
        continue
      }
      if (protectedSet.has(repoRel)) {
        protectedSkipped.push(repoRel)
      } else {
        candidates.push({ repoRel, upFile, locFile })
      }
    }
    const upFiles = walkFiles(upDir)
    for (const upFile of upFiles) {
      const sub = path.relative(upDir, upFile).replaceAll(path.sep, "/")
      const locFile = path.join(locDir, sub)
      if (!fs.existsSync(locFile)) {
        newUpstreamOnly.push(`${locRel}/${sub}`.replaceAll(path.sep, "/"))
      }
    }
  }
  return { unchanged, protectedSkipped, candidates, newUpstreamOnly }
}

function extractTarball(tarballPath) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-upstream-sync-"))
  const res = spawnSync("tar", ["-xzf", tarballPath, "-C", tmpDir], { encoding: "utf8" })
  if (res.status !== 0) {
    fs.rmSync(tmpDir, { recursive: true, force: true })
    throw new Error(`tar extraction failed: ${res.stderr || res.stdout}`)
  }
  const entries = fs.readdirSync(tmpDir, { withFileTypes: true }).filter((e) => e.isDirectory())
  const root = entries.length === 1 ? path.join(tmpDir, entries[0].name) : tmpDir
  return { tmpDir, root }
}

function runCmd(cmd, args) {
  return spawnSync(cmd, args, { cwd: REPO_ROOT, encoding: "utf8" })
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (!fs.existsSync(LOCK_PATH)) {
    return emit({ mode: "error", ok: false, error: `Missing ${LOCK_PATH}` }, opts.json, 1)
  }
  const lock = JSON.parse(fs.readFileSync(LOCK_PATH, "utf8"))

  if (opts.check) {
    const remote = await checkUpstreamRemote(lock, opts.offline)
    const hygiene = runHygieneGates(lock)
    const opentui = verifyInstalledOpentui(lock)
    return emit(
      {
        mode: "check",
        ok: hygiene.ok && opentui.ok,
        lock: {
          upstreamRepo: lock.upstreamRepo,
          upstreamTag: lock.upstreamTag,
          upstreamCommit: lock.upstreamCommit,
          opentuiVersion: lock.opentuiVersion,
        },
        remote,
        opentui,
        hygiene,
      },
      opts.json,
      hygiene.ok && opentui.ok ? 0 : 1,
    )
  }

  if (opts.verifyOnly || (!opts.sourceDir && !opts.tarball)) {
    const hygiene = runHygieneGates(lock)
    const opentui = verifyInstalledOpentui(lock)
    const protectedStatus = checkProtectedIntegrity(lock)
    const ok = hygiene.ok && opentui.ok && protectedStatus.drifted === 0
    return emit(
      {
        mode: "verify-only",
        ok,
        lock: {
          upstreamRepo: lock.upstreamRepo,
          upstreamTag: lock.upstreamTag,
          upstreamCommit: lock.upstreamCommit,
          opentuiVersion: lock.opentuiVersion,
        },
        opentui,
        protectedStatus: { total: protectedStatus.total, drifted: protectedStatus.drifted },
        hygiene,
      },
      opts.json,
      ok ? 0 : 1,
    )
  }

  let extracted = null
  let sourceRoot = opts.sourceDir ? path.resolve(opts.sourceDir) : null
  try {
    if (opts.tarball) {
      extracted = extractTarball(path.resolve(opts.tarball))
      sourceRoot = extracted.root
    }
    if (!sourceRoot || !fs.existsSync(sourceRoot)) {
      return emit({ mode: "sync", ok: false, error: `Source directory not found: ${sourceRoot}` }, opts.json, 1)
    }

    const plan = computeDiffPlan(lock, sourceRoot)
    if (opts.dryRun) {
      const hygiene = runHygieneGates(lock)
      const opentui = verifyInstalledOpentui(lock)
      return emit(
        {
          mode: "dry-run",
          ok: hygiene.ok && opentui.ok,
          lock: {
            upstreamRepo: lock.upstreamRepo,
            upstreamTag: lock.upstreamTag,
            upstreamCommit: lock.upstreamCommit,
            opentuiVersion: lock.opentuiVersion,
          },
          opentui,
          hygiene,
          diff: {
            unchanged: plan.unchanged,
            protectedSkipped: plan.protectedSkipped,
            candidates: plan.candidates.map((c) => c.repoRel),
            newUpstreamOnly: plan.newUpstreamOnly,
          },
        },
        opts.json,
        hygiene.ok && opentui.ok ? 0 : 1,
      )
    }

    // Snapshot candidate files in memory before modifying anything
    const snapshot = new Map()
    for (const c of plan.candidates) {
      snapshot.set(c.locFile, fs.readFileSync(c.locFile))
    }

    const rollback = () => {
      for (const [locFile, buf] of snapshot.entries()) {
        fs.writeFileSync(locFile, buf)
      }
    }

    try {
      for (const c of plan.candidates) {
        fs.copyFileSync(c.upFile, c.locFile)
      }
      const hygiene = runHygieneGates(lock)
      if (!hygiene.ok) {
        rollback()
        return emit({ mode: "sync", ok: false, rolledBack: true, reason: "hygiene_gate_failed", hygiene }, opts.json, 1)
      }
      if (!opts.skipBuild) {
        const tsc = runCmd("./node_modules/.bin/tsc", ["--noEmit"])
        if (tsc.status !== 0) {
          rollback()
          return emit(
            { mode: "sync", ok: false, rolledBack: true, reason: "typecheck_failed", output: (tsc.stderr || tsc.stdout).slice(0, 2000) },
            opts.json,
            1,
          )
        }
        const build = runCmd("./node_modules/.bin/vite", ["build"])
        if (build.status !== 0) {
          rollback()
          return emit(
            { mode: "sync", ok: false, rolledBack: true, reason: "build_failed", output: (build.stderr || build.stdout).slice(0, 2000) },
            opts.json,
            1,
          )
        }
      }
      return emit(
        {
          mode: "sync",
          ok: true,
          appliedCount: plan.candidates.length,
          protectedSkipped: plan.protectedSkipped,
          hygiene,
        },
        opts.json,
        0,
      )
    } catch (err) {
      rollback()
      return emit({ mode: "sync", ok: false, rolledBack: true, reason: err instanceof Error ? err.message : String(err) }, opts.json, 1)
    }
  } finally {
    if (extracted?.tmpDir) {
      fs.rmSync(extracted.tmpDir, { recursive: true, force: true })
    }
  }
}

await main()
