"use client"

import {
  collection,
  doc,
  getDocs,
  limit,
  onSnapshot,
  query,
  where,
  type Unsubscribe,
} from "firebase/firestore"
import { auth, db } from "./firebase"
import { reportFirestoreError } from "./quota"
import type {
  ChallengeActiveQuestion,
  ChallengeCategory,
  ChallengeLobby,
  ChallengeVisibility,
} from "./challenge-types"

export class ChallengeApiError extends Error {
  status: number
  code?: string
  lobby?: ChallengeLobby

  constructor(message: string, status: number, code?: string, lobby?: ChallengeLobby) {
    super(message)
    this.name = "ChallengeApiError"
    this.status = status
    this.code = code
    this.lobby = lobby
  }
}

async function postChallengeApi<T>(path: string, body: Record<string, unknown>): Promise<T> {
  if (typeof window !== "undefined" && !navigator.onLine) {
    throw new ChallengeApiError(
      "You are offline. Reconnect to play your turn.",
      0,
      "OFFLINE"
    )
  }

  const currentUser = auth.currentUser
  if (!currentUser) {
    throw new ChallengeApiError("Please sign in to play Study Challenges.", 401, "UNAUTHENTICATED")
  }

  const token = await currentUser.getIdToken()
  const res = await fetch(path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  })

  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new ChallengeApiError(
      data?.error || "Challenge action failed.",
      res.status,
      data?.code,
      data?.lobby
    )
  }

  return data as T
}

export async function createChallengeLobby(params: {
  category: ChallengeCategory
  visibility?: ChallengeVisibility
  targetOpponentUid?: string
}): Promise<{ lobby: ChallengeLobby; remainingDaily: number | "unlimited" }> {
  return postChallengeApi("/api/challenge/create", params)
}

export async function joinChallengeLobby(params: {
  lobbyId?: string
  inviteCode?: string
  category: ChallengeCategory
}): Promise<{ lobby: ChallengeLobby; remainingDaily?: number | "unlimited" }> {
  return postChallengeApi("/api/challenge/join", params)
}

export async function cancelChallengeLobby(
  lobbyId: string
): Promise<{ success: boolean; refunded: boolean }> {
  return postChallengeApi("/api/challenge/cancel", { lobbyId })
}

export async function spinChallengeWheel(
  lobbyId: string,
  chosenCrownSubjectKey?: string | null
): Promise<{
  activeQuestion: ChallengeActiveQuestion
  wheelTargetKey?: string
  reused?: boolean
}> {
  return postChallengeApi("/api/challenge/spin", {
    lobbyId,
    ...(chosenCrownSubjectKey ? { chosenCrownSubjectKey } : {}),
  })
}

export async function submitChallengeAnswer(params: {
  lobbyId: string
  submissionKey: string
  selectedOption: number | null
}): Promise<{ lobby: ChallengeLobby; idempotent?: boolean }> {
  return postChallengeApi("/api/challenge/answer", params)
}

export async function claimChallengeTimeout(
  lobbyId: string
): Promise<{ lobby: ChallengeLobby; resolution?: string }> {
  return postChallengeApi("/api/challenge/claim-timeout", { lobbyId })
}

export async function forfeitChallengeMatch(
  lobbyId: string
): Promise<{ lobby: ChallengeLobby }> {
  return postChallengeApi("/api/challenge/forfeit", { lobbyId })
}

export async function startDirectChallenge(params: {
  category: ChallengeCategory
  targetOpponentUid: string
  onOpened: (lobbyId: string) => void
  onDailyLimitReached: () => void
  onError: (message: string) => void
  onSuccessRefresh?: () => Promise<void> | void
}): Promise<void> {
  try {
    const res = await createChallengeLobby({
      category: params.category,
      visibility: "direct",
      targetOpponentUid: params.targetOpponentUid,
    })
    await params.onSuccessRefresh?.()
    params.onOpened(res.lobby.id)
  } catch (err) {
    if (err instanceof ChallengeApiError && err.code === "DAILY_CHALLENGE_LIMIT_REACHED") {
      params.onDailyLimitReached()
      return
    }
    params.onError(err instanceof Error ? err.message : "Could not send challenge.")
  }
}

/**
 * Bounded one-shot query for open public lobbies (avoids collection-wide onSnapshot fan-out).
 */
export async function fetchOpenWaitingLobbies(
  category: ChallengeCategory,
  currentUid: string
): Promise<ChallengeLobby[]> {
  if (typeof window !== "undefined" && !navigator.onLine) return []

  try {
    const q = query(
      collection(db, "gameLobbies"),
      where("status", "==", "waiting"),
      where("category", "==", category),
      limit(15)
    )
    const snap = await getDocs(q)
    const nowMs = Date.now()
    return snap.docs
      .map((d) => ({ ...(d.data() as ChallengeLobby), id: d.id }))
      .filter((lobby) => {
        if (lobby.visibility === "direct") return false
        if (lobby.invitedUid && lobby.invitedUid !== currentUid) return false
        if (lobby.playerIds.includes(currentUid)) return false
        if (lobby.expiresAtMs && lobby.expiresAtMs <= nowMs) return false
        return true
      })
      .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0))
  } catch (err) {
    reportFirestoreError(err)
    throw err
  }
}

/**
 * Bounded one-shot query for the current user's active, waiting, and recent completed matches.
 */
export async function fetchMyChallengeLobbies(uid: string): Promise<ChallengeLobby[]> {
  if (typeof window !== "undefined" && !navigator.onLine) return []

  try {
    const q = query(
      collection(db, "gameLobbies"),
      where("playerIds", "array-contains", uid),
      limit(25)
    )
    const snap = await getDocs(q)
    return snap.docs
      .map((d) => ({ ...(d.data() as ChallengeLobby), id: d.id }))
      .sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0))
  } catch (err) {
    reportFirestoreError(err)
    throw err
  }
}

/**
 * Single-document real-time listener strictly scoped to the active lobby the user has open.
 * Automatically detaches once the lobby reaches a terminal state to conserve Spark reads.
 */
export function subscribeToChallengeLobby(
  lobbyId: string,
  onUpdate: (lobby: ChallengeLobby | null) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const ref = doc(db, "gameLobbies", lobbyId)
  let shouldDetach = false
  let unsub: Unsubscribe | null = null

  unsub = onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onUpdate(null)
        return
      }
      const lobby = { ...(snap.data() as ChallengeLobby), id: snap.id }
      onUpdate(lobby)

      if (
        lobby.status === "finished" ||
        lobby.status === "forfeited" ||
        lobby.status === "expired"
      ) {
        shouldDetach = true
        unsub?.()
      }
    },
    (err) => {
      reportFirestoreError(err)
      onError?.(err)
    }
  )

  if (shouldDetach) {
    unsub()
  }

  return () => {
    shouldDetach = true
    unsub?.()
  }
}
