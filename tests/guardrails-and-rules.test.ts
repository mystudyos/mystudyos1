import { describe, it } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"

const REPO_ROOT = path.resolve(import.meta.dirname, "..")

function collectFiles(dir: string, exts = [".ts", ".tsx", ".js", ".jsx"]): string[] {
  const results: string[] = []
  if (!fs.existsSync(dir)) return results
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, exts))
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full)
    }
  }
  return results
}

describe("StudyOS Challenge Guardrails, Security Rules & Bundle Isolation", () => {
  it("enforces firestore.rules locks on gameLobbies, serverState, and users stats", () => {
    const rules = fs.readFileSync(path.join(REPO_ROOT, "firestore.rules"), "utf8")

    // 1. No cross-player user stats mutation rule
    assert.equal(rules.includes("Allow players to increment each other"), false)
    assert.match(
      rules,
      /!request\.resource\.data\.diff\(resource\.data\)\.affectedKeys\(\)\.hasAny\(\['isBanned',\s*'banReason',\s*'challengeQuota',\s*'challengeStats'[^\]]*\]\)/
    )
    assert.match(rules, /match \/users\/\{userId\}[\s\S]*?allow delete:\s*if false;/)

    // 1b. Clients cannot write Pro fields; entitlements are server-write-only
    assert.match(rules, /hasAny\(\[[^\]]*'isPro'[^\]]*\]\)/)
    assert.match(rules, /match \/entitlements\/\{category\}[\s\S]*?allow write:\s*if false;/)

    // 2. gameLobbies locks client writes and restricts reads
    assert.match(
      rules,
      /match \/gameLobbies\/\{lobbyId\}[\s\S]*?allow read:\s*if isAuth\(\)[\s\S]*?allow create,\s*update,\s*delete:\s*if false;/
    )

    // 3. serverState subcollection is completely unreadable & unwritable by clients
    assert.match(
      rules,
      /match \/serverState\/\{docId\}[\s\S]*?allow read,\s*write:\s*if false;/
    )
  })

  it("defines required gameLobbies composite indexes in firestore.indexes.json", () => {
    const raw = fs.readFileSync(path.join(REPO_ROOT, "firestore.indexes.json"), "utf8")
    const parsed = JSON.parse(raw)
    const pairs = parsed.indexes.map((idx: any) =>
      idx.fields.map((f: any) => f.fieldPath).join(",")
    )
    assert.ok(pairs.includes("status,category"))
    assert.ok(pairs.includes("status,expiresAtMs"))
    assert.ok(pairs.includes("status,updatedAtMs"))
  })

  it("contains zero occurrences of forbidden Sparkles icon across client/server source", () => {
    const dirs = ["app", "components", "lib", "hooks"].map((d) => path.join(REPO_ROOT, d))
    const files = dirs.flatMap((d) => collectFiles(d))
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8")
      assert.equal(
        /\bSparkles\b/.test(content),
        false,
        `Forbidden Sparkles identifier found in ${path.relative(REPO_ROOT, file)}`
      )
    }
  })

  it("keeps the unfinished Challenge game unwired from app pages and server question banks server-only", () => {
    for (const pagePath of ["app/page.tsx", "app/sss/page.tsx"]) {
      const src = fs.readFileSync(path.join(REPO_ROOT, pagePath), "utf8")
      assert.equal(
        src.includes("challenge-hub") || src.includes("challenge-arena") || src.includes("challenge-client"),
        false,
        `${pagePath} must not wire the unfinished Challenge game into the app`
      )
    }

    const clientDirs = ["app", "components", "lib", "hooks"].map((d) => path.join(REPO_ROOT, d))
    for (const file of clientDirs.flatMap((d) => collectFiles(d))) {
      const src = fs.readFileSync(file, "utf8")
      if (src.trimStart().startsWith('"use client"') || src.trimStart().startsWith("'use client'")) {
        assert.equal(
          src.includes("challenge-server-questions") || src.includes("challenge-server\""),
          false,
          `Client module ${path.relative(REPO_ROOT, file)} must not import server challenge modules`
        )
      }
    }
  })

  it("auto-detaches single-doc onSnapshot listener in subscribeToChallengeLobby on terminal states", () => {
    const clientSrc = fs.readFileSync(path.join(REPO_ROOT, "lib/challenge-client.ts"), "utf8")
    assert.match(
      clientSrc,
      /lobby\.status === "finished"[\s\S]*?lobby\.status === "forfeited"[\s\S]*?lobby\.status === "expired"[\s\S]*?unsub\?\.\(\)/
    )
  })
})
