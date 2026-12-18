import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { join, posix } from "node:path"
import { isConflictFile } from "../shared/isConflictFile.js"
import { isIgnoredDir } from "../shared/isIgnoredDir.js"
import type { SyncLocalFile, SyncLocalFiles } from "./SyncPlan.js"

// Timestamps are set from a coarse kernel clock (a few ms) or are whole seconds on some filesystems.
// A file changed within that tick after we last looked keeps identical (size, mtime, ctime, ino, dev), so entries whose
// newest timestamp is not clearly older than the previous scan are "racy" and must be rehashed (cf. git's racy-git).
const RACY_WINDOW_MS = 100
const RACY_WINDOW_COARSE_MS = 2000

function isRacy(cached: SyncLocalFile | undefined, ctimeNs: string, mtimeNs: string): boolean {
  if (!cached) return true
  const scannedAtMs = cached.scannedAtMs
  if (typeof scannedAtMs !== "number") return true
  const newestNs = BigInt(ctimeNs) > BigInt(mtimeNs) ? BigInt(ctimeNs) : BigInt(mtimeNs)
  const coarse = BigInt(ctimeNs) % 1_000_000_000n === 0n && BigInt(mtimeNs) % 1_000_000_000n === 0n
  const windowMs = coarse ? RACY_WINDOW_COARSE_MS : RACY_WINDOW_MS
  return Number(newestNs) / 1e6 > scannedAtMs - windowMs
}

export async function syncLocalScan(
  localDir: string,
  ignoredDirs: readonly string[] = [],
  options: { writeCache?: boolean } = {},
): Promise<SyncLocalFiles> {
  const cacheDir = join(localDir, ".assets-sync")
  const cachePath = join(cacheDir, "hash-cache.json")
  let cache: Record<string, SyncLocalFile> = {}
  try {
    cache = JSON.parse(await readFile(cachePath, "utf8"))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !(error instanceof SyntaxError)) throw error
  }
  const files: Record<string, SyncLocalFile> = Object.create(null)
  const scanStartedMs = Date.now()
  async function walk(relative: string): Promise<void> {
    const entries = await readdir(join(localDir, relative), { withFileTypes: true }).catch((error) => {
      if (relative === "" && (error as NodeJS.ErrnoException).code === "ENOENT") return []
      throw error
    })
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue
      const path = posix.join(relative, entry.name)
      if (entry.isDirectory()) {
        if (!isIgnoredDir(entry.name, ignoredDirs) && !ignoredDirs.includes(path)) await walk(path)
        continue
      }
      if (!entry.isFile() || isConflictFile(entry.name)) continue
      const full = join(localDir, path)
      const info = await stat(full, { bigint: true })
      const size = Number(info.size)
      const mtimeNs = info.mtimeNs.toString()
      const ctimeNs = info.ctimeNs.toString()
      const ino = Number(info.ino)
      const dev = Number(info.dev)
      const cached = cache?.[path]
      let sha256 = cached?.sha256
      if (
        cached?.size !== size ||
        cached?.mtimeNs !== mtimeNs ||
        cached?.ctimeNs !== ctimeNs ||
        cached?.ino !== ino ||
        cached?.dev !== dev ||
        isRacy(cached, ctimeNs, mtimeNs) ||
        !/^[a-f0-9]{64}$/.test(sha256 ?? "")
      ) {
        const hash = createHash("sha256")
        for await (const chunk of createReadStream(full)) hash.update(chunk)
        sha256 = hash.digest("hex")
      }
      files[path] = {
        sha256: sha256 as string,
        size,
        mtimeMs: Number(info.mtimeNs) / 1e6,
        ctimeMs: Number(info.ctimeNs) / 1e6,
        mtimeNs,
        ctimeNs,
        ino,
        dev,
        scannedAtMs: scanStartedMs,
      }
    }
  }
  await walk("")
  if (options.writeCache === false) return files
  await mkdir(cacheDir, { recursive: true })
  const temp = join(cacheDir, `hash-cache.${crypto.randomUUID()}.tmp`)
  try {
    await writeFile(temp, `${JSON.stringify(files, null, 2)}\n`)
    await rename(temp, cachePath)
  } finally {
    await rm(temp, { force: true })
  }
  return files
}
