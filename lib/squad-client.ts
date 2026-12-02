"use client"

import type { User as FirebaseUser } from "firebase/auth"
import { getAppCheckTokenString } from "./firebase"
import { readCache, writeCache, clearCache } from "./cache"
import type { SquadStartResponse, SquadUsageSummary } from "./squad-types"

const DEVICE_ID_STORAGE_KEY = "studyos_squad_device_id"
const PENDING_SQUAD_CODE_KEY = "studyos_pending_squad_code"

export function getOrCreateSquadDeviceId(): string {
  if (typeof window === "undefined") return ""
  try {
    const existing = localStorage.getItem(DEVICE_ID_STORAGE_KEY)
    if (existing && existing.length >= 16) return existing

    let generated = ""
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      generated = crypto.randomUUID()
    } else {
      const arr = new Uint8Array(16)
      crypto.getRandomValues(arr)
      generated = Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("")
    }
    localStorage.setItem(DEVICE_ID_STORAGE_KEY, generated)
    return generated
  } catch {
    return ""
  }
}

export function setPendingSquadCode(code: string | null) {
  if (typeof window === "undefined") return
  try {
    if (code) {
      sessionStorage.setItem(PENDING_SQUAD_CODE_KEY, code.toUpperCase())
    } else {
      sessionStorage.removeItem(PENDING_SQUAD_CODE_KEY)
    }
  } catch {}
}

export function getPendingSquadCode(): string | null {
  if (typeof window === "undefined") return null
  try {
    return sessionStorage.getItem(PENDING_SQUAD_CODE_KEY)
  } catch {
    return null
  }
}

export interface SquadApiError extends Error {
  status: number
  code?: string
  data?: Record<string, any>
}

export async function squadFetch<T>(
  path: string,
  user: FirebaseUser | null,
  options: {
    method?: "GET" | "POST"
    body?: Record<string, any>
    requireAuth?: boolean
  } = {}
): Promise<T> {
  const { method = "GET", body, requireAuth = true } = options
  const headers: Record<string, string> = {}

  if (body !== undefined) {
    headers["Content-Type"] = "application/json"
  }

  if (user) {
    const idToken = await user.getIdToken()
    headers["Authorization"] = `Bearer ${idToken}`
  } else if (requireAuth) {
    const err = new Error("Please sign in to continue.") as SquadApiError
    err.status = 401
    throw err
  }

  const deviceId = getOrCreateSquadDeviceId()
  if (deviceId) {
    headers["X-Squad-Device-Id"] = deviceId
  }

  const appCheckToken = await getAppCheckTokenString()
  if (appCheckToken) {
    headers["X-Firebase-AppCheck"] = appCheckToken
  }

  const res = await fetch(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    cache: "no-store",
  })

  const text = await res.text().catch(() => "")
  let parsed: Record<string, any> = {}
  if (text) {
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = {}
    }
  }

  if (!res.ok) {
    const err = new Error(
      parsed.error || parsed.message || `Request failed (${res.status})`
    ) as SquadApiError
    err.status = res.status
    err.code = parsed.code
    err.data = parsed
    throw err
  }

  return parsed as T
}

export async function fetchSquadUsageCached(
  user: FirebaseUser,
  forceRefresh = false
): Promise<SquadUsageSummary> {
  const cacheKey = `squad_usage_${user.uid}`
  if (!forceRefresh) {
    const cached = readCache<SquadUsageSummary>(cacheKey, "session")
    if (cached) return cached
  }
  const usage = await squadFetch<SquadUsageSummary>("/api/squad/usage", user)
  writeCache(cacheKey, usage, "session", 2 * 60 * 1000)
  return usage
}

export function clearSquadUsageCache(uid: string) {
  clearCache(`squad_usage_${uid}`)
}

// Section 9 Cost Guard: Cache question set on device after start so reloads do not re-fetch
const QUESTION_CACHE_PREFIX = "squad_questions_"

export function readCachedSquadStart(sessionId: string): SquadStartResponse | null {
  if (typeof window === "undefined") return null
  try {
    const raw = sessionStorage.getItem(`${QUESTION_CACHE_PREFIX}${sessionId}`)
    if (!raw) return null
    return JSON.parse(raw) as SquadStartResponse
  } catch {
    return null
  }
}

export function writeCachedSquadStart(sessionId: string, data: SquadStartResponse) {
  if (typeof window === "undefined") return
  try {
    sessionStorage.setItem(`${QUESTION_CACHE_PREFIX}${sessionId}`, JSON.stringify(data))
  } catch {}
}

export function clearCachedSquadStart(sessionId: string) {
  if (typeof window === "undefined") return
  try {
    sessionStorage.removeItem(`${QUESTION_CACHE_PREFIX}${sessionId}`)
  } catch {}
}

export function formatTimeTaken(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "—"
  const s = Math.max(0, Math.round(seconds))
  const m = Math.floor(s / 60)
  const rem = s % 60
  if (m === 0) return `${rem}s`
  return `${m}m ${String(rem).padStart(2, "0")}s`
}
