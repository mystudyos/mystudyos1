import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "..")
const EXTENSIONS = [".ts", ".tsx", ".mts", ".mjs", ".js", ".json"]

function resolveFileCandidate(basePath) {
  if (fs.existsSync(basePath) && fs.statSync(basePath).isFile()) {
    return basePath
  }
  for (const ext of EXTENSIONS) {
    const withExt = basePath + ext
    if (fs.existsSync(withExt) && fs.statSync(withExt).isFile()) {
      return withExt
    }
  }
  if (fs.existsSync(basePath) && fs.statSync(basePath).isDirectory()) {
    for (const ext of EXTENSIONS) {
      const idx = path.join(basePath, "index" + ext)
      if (fs.existsSync(idx) && fs.statSync(idx).isFile()) {
        return idx
      }
    }
  }
  return null
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "next/server") {
    return nextResolve("next/server.js", context)
  }

  let candidatePath = null

  if (specifier.startsWith("@/")) {
    candidatePath = path.join(REPO_ROOT, specifier.slice(2))
  } else if (specifier.startsWith("./") || specifier.startsWith("../")) {
    const parentDir = context.parentURL
      ? path.dirname(fileURLToPath(context.parentURL))
      : REPO_ROOT
    candidatePath = path.resolve(parentDir, specifier)
  }

  if (candidatePath) {
    const resolved = resolveFileCandidate(candidatePath)
    if (resolved) {
      if (
        process.env.STUDYOS_TEST_MOCK_ADMIN === "1" &&
        resolved === path.join(REPO_ROOT, "lib", "firebase-admin.ts")
      ) {
        return {
          url: pathToFileURL(path.join(REPO_ROOT, "tests", "mock-firebase-admin.ts")).href,
          shortCircuit: true,
        }
      }
      return {
        url: pathToFileURL(resolved).href,
        shortCircuit: true,
      }
    }
  }

  return nextResolve(specifier, context)
}

export async function load(url, context, nextLoad) {
  if (url.startsWith("file://") && url.endsWith(".json")) {
    const filePath = fileURLToPath(url)
    const raw = fs.readFileSync(filePath, "utf8")
    return {
      format: "module",
      source: `export default ${raw};`,
      shortCircuit: true,
    }
  }
  return nextLoad(url, context)
}
