import { existsSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const here = path.dirname(fileURLToPath(import.meta.url))

const resolve = (name: string) => {
  const envDir = process.env.OPENCODE_NODE_ASSETS_DIR
  if (envDir) {
    const nested = path.join(envDir, "@opencode/ui/audio", name)
    if (existsSync(nested)) return nested
    return path.join(envDir, name)
  }
  const vendored = fileURLToPath(new URL("../ui/audio/" + name, import.meta.url))
  if (existsSync(vendored)) return vendored
  const fromDist = path.resolve(here, "../src/upstream/ui/audio", name)
  return existsSync(fromDist) ? fromDist : vendored
}

export const defaultSoundPath = resolve("bip-bop-01.mp3")
export const questionSoundPath = resolve("bip-bop-03.mp3")
export const permissionSoundPath = resolve("staplebops-06.mp3")
export const errorSoundPath = resolve("nope-03.mp3")
export const subagentDoneSoundPath = resolve("yup-01.mp3")
