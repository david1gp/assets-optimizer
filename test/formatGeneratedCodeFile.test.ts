import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { formatGeneratedCodeFile } from "../src/list/formatGeneratedCodeFile.js"

describe("formatGeneratedCodeFile", () => {
  test("formats the generated file with the settings of its project", async () => {
    const root = await mkdtemp(join(tmpdir(), "format-generated-"))
    try {
      await writeFile(join(root, "bunfig.toml"), "[fmt]\nsemi = false\n")
      const outputPath = join(root, "imageList.ts")
      await writeFile(outputPath, "export const imageList = {a:1};\n")
      const cwd = process.cwd()
      process.chdir(root)
      try {
        await formatGeneratedCodeFile(outputPath)
      } finally {
        process.chdir(cwd)
      }
      expect(await readFile(outputPath, "utf-8")).toBe("export const imageList = { a: 1 }\n")
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
