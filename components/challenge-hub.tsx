"use client"

import { useCallback, useEffect, useState } from "react"
import type { User as FirebaseUser } from "firebase/auth"
import {
  ArrowLeft,
  Award,
  Check,
  Clock,
  Copy,
  Crown,
  Gamepad2,
  KeyRound,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Swords,
  Trophy,
  Users,
  XCircle,
} from "lucide-react"
import { toast } from "react-toastify"
import type { UserStats } from "@/lib/user-stats"
import {
  CROWNS_TO_WIN,
  FREE_DAILY_CHALLENGE_LIMIT,
  getRemainingDailyChallenges,
  isUserProActive,
  type ChallengeCategory,
  type ChallengeLobby,
} from "@/lib/challenge-types"
import {
  ChallengeApiError,
  cancelChallengeLobby,
  createChallengeLobby,
  fetchMyChallengeLobbies,
  fetchOpenWaitingLobbies,
  joinChallengeLobby,
} from "@/lib/challenge-client"

interface ChallengeHubProps {
  user: FirebaseUser
  stats: UserStats | null
  category?: ChallengeCategory
  onBack: () => void
  onOpenLobby: (lobbyId: string) => void
  onGoToPro: () => void
  onRefreshStats: () => Promise<void> | void
}

function formatTimeRemaining(targetMs: number): string {
  const diffMs = targetMs - Date.now()
  if (diffMs <= 0) return "Expired"
  const totalMins = Math.floor(diffMs / 60000)
  const hours = Math.floor(totalMins / 60)
  const mins = totalMins % 60
  if (hours > 0) return `${hours}h ${mins}m left`
  return `${Math.max(1, mins)}m left`
}

export function ChallengeHub({
  user,
  stats,
  category = "JSS",
  onBack,
  onOpenLobby,
  onGoToPro,
  onRefreshStats,
}: ChallengeHubProps) {
  const [myLobbies, setMyLobbies] = useState<ChallengeLobby[]>([])
  const [openLobbies, setOpenLobbies] = useState<ChallengeLobby[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshingOpen, setRefreshingOpen] = useState(false)
  const [creatingMode, setCreatingMode] = useState<"open" | "direct" | null>(null)
  const [joiningId, setJoiningId] = useState<string | null>(null)
  const [cancellingId, setCancellingId] = useState<string | null>(null)
  const [inviteCodeInput, setInviteCodeInput] = useState("")
  const [copiedCode, setCopiedCode] = useState<string | null>(null)
  const [limitModalOpen, setLimitModalOpen] = useState(false)

  const isPro = isUserProActive({
    isPro: stats?.isPro,
    proExpiresAt: stats?.proExpiresAt,
    email: stats?.email || user.email,
  })
  const remainingDaily = getRemainingDailyChallenges({
    isPro: stats?.isPro,
    proExpiresAt: stats?.proExpiresAt,
    email: stats?.email || user.email,
    challengeQuota: stats?.challengeQuota,
  })

  const loadAll = useCallback(async () => {
    setLoading(true)
    try {
      const [mine, open] = await Promise.all([
        fetchMyChallengeLobbies(user.uid),
        fetchOpenWaitingLobbies(category, user.uid),
      ])
      setMyLobbies(mine)
      setOpenLobbies(open)
    } catch (err) {
      console.error("[ChallengeHub] Failed to load lobbies:", err)
    } finally {
      setLoading(false)
    }
  }, [category, user.uid])

  useEffect(() => {
    loadAll()
  }, [loadAll])

  const handleRefreshOpen = async () => {
    setRefreshingOpen(true)
    try {
      const [mine, open] = await Promise.all([
        fetchMyChallengeLobbies(user.uid),
        fetchOpenWaitingLobbies(category, user.uid),
      ])
      setMyLobbies(mine)
      setOpenLobbies(open)
    } catch {
      toast.error("Could not refresh open challenges.")
    } finally {
      setRefreshingOpen(false)
    }
  }

  const handleApiFailure = (err: unknown, fallbackMessage: string) => {
    if (err instanceof ChallengeApiError) {
      if (err.code === "DAILY_CHALLENGE_LIMIT_REACHED") {
        setLimitModalOpen(true)
        onRefreshStats()
        return
      }
      toast.error(err.message)
      return
    }
    toast.error(fallbackMessage)
  }

  const handleCreate = async (visibility: "open" | "direct") => {
    setCreatingMode(visibility)
    try {
      const res = await createChallengeLobby({ category, visibility })
      await Promise.all([onRefreshStats(), loadAll()])
      onOpenLobby(res.lobby.id)
    } catch (err) {
      handleApiFailure(err, "Failed to create challenge.")
    } finally {
      setCreatingMode(null)
    }
  }

  const handleJoinByLobby = async (lobbyId: string) => {
    setJoiningId(lobbyId)
    try {
      const res = await joinChallengeLobby({ lobbyId, category })
      await onRefreshStats()
      onOpenLobby(res.lobby.id)
    } catch (err) {
      handleApiFailure(err, "Could not join challenge.")
      await handleRefreshOpen()
    } finally {
      setJoiningId(null)
    }
  }

  const handleJoinByCode = async (e: React.FormEvent) => {
    e.preventDefault()
    const code = inviteCodeInput.trim().toUpperCase()
    if (code.length < 4) {
      toast.info("Enter a valid 6-character invite code.")
      return
    }
    setJoiningId("code")
    try {
      const res = await joinChallengeLobby({ inviteCode: code, category })
      setInviteCodeInput("")
      await onRefreshStats()
      onOpenLobby(res.lobby.id)
    } catch (err) {
      handleApiFailure(err, "Invalid or expired invite code.")
    } finally {
      setJoiningId(null)
    }
  }

  const handleCancelWaiting = async (lobbyId: string) => {
    setCancellingId(lobbyId)
    try {
      await cancelChallengeLobby(lobbyId)
      toast.success("Lobby cancelled and daily slot refunded.")
      await Promise.all([onRefreshStats(), loadAll()])
    } catch (err) {
      handleApiFailure(err, "Could not cancel lobby.")
    } finally {
      setCancellingId(null)
    }
  }

  const handleCopyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code)
      setCopiedCode(code)
      setTimeout(() => setCopiedCode(null), 1800)
    } catch {
      toast.info(`Invite code: ${code}`)
    }
  }

  const yourTurnMatches = myLobbies.filter(
    (l) => l.status === "active" && l.currentTurnUid === user.uid
  )
  const waitingMatches = myLobbies.filter((l) => l.status === "waiting")
  const opponentTurnMatches = myLobbies.filter(
    (l) => l.status === "active" && l.currentTurnUid !== user.uid
  )
  const recentCompleted = myLobbies
    .filter((l) => l.status === "finished" || l.status === "forfeited")
    .slice(0, 6)

  const challengeStats = stats?.challengeStats

  return (
    <div className="flex flex-col min-h-full pb-10 max-w-3xl mx-auto w-full">
      {/* Header */}
      <div className="sticky top-0 z-30 bg-background/90 backdrop-blur-md border-b border-border/40 px-5 pt-6 pb-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <button
            onClick={onBack}
            className="w-10 h-10 rounded-xl glass flex items-center justify-center shrink-0 hover:bg-foreground/5 active:scale-95 transition-all"
            aria-label="Back to dashboard"
          >
            <ArrowLeft className="w-5 h-5 text-muted-foreground" />
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-black text-foreground tracking-tight truncate">
                Study Challenge
              </h1>
              <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-primary/15 text-primary border border-primary/25">
                {category} · Async
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              Trivia Crack–style 1v1 duels · 24h per turn · First to {CROWNS_TO_WIN} crowns
            </p>
          </div>
        </div>

        <button
          onClick={handleRefreshOpen}
          disabled={refreshingOpen}
          className="w-10 h-10 rounded-xl glass flex items-center justify-center shrink-0 hover:bg-foreground/5 active:scale-95 transition-all"
          aria-label="Refresh challenges"
        >
          <RefreshCw
            className={`w-4 h-4 text-muted-foreground ${refreshingOpen ? "animate-spin" : ""}`}
          />
        </button>
      </div>

      <div className="px-5 pt-5 space-y-6">
        {/* Quota & Record Banner */}
        <div className="glass rounded-2xl p-4 border border-border/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div
              className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${
                isPro
                  ? "bg-amber-500/15 text-amber-500 border border-amber-500/30"
                  : "bg-primary/15 text-primary border border-primary/25"
              }`}
            >
              {isPro ? <Crown className="w-5 h-5" /> : <Gamepad2 className="w-5 h-5" />}
            </div>
            <div>
              <p className="text-xs font-bold text-foreground flex items-center gap-1.5">
                {isPro ? (
                  <>Unlimited Daily Challenges</>
                ) : (
                  <>
                    {remainingDaily}/{FREE_DAILY_CHALLENGE_LIMIT} Free Challenges Left Today
                  </>
                )}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {challengeStats && challengeStats.matchesPlayed > 0
                  ? `Record: ${challengeStats.wins}W · ${challengeStats.losses}L · ${challengeStats.draws}D`
                  : "Challenge classmates without affecting your daily exam streak"}
              </p>
            </div>
          </div>

          {!isPro && (
            <button
              onClick={onGoToPro}
              className="px-3.5 py-2 rounded-xl text-xs font-bold text-white flex items-center justify-center gap-1.5 shrink-0 active:scale-95 transition-transform"
              style={{
                background: "linear-gradient(135deg, oklch(0.62 0.18 295), oklch(0.55 0.2 260))",
              }}
            >
              <Crown className="w-3.5 h-3.5" />
              Unlock Unlimited
            </button>
          )}
        </div>

        {/* Create or Join by Code */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <button
            onClick={() => handleCreate("open")}
            disabled={creatingMode !== null}
            className="rounded-2xl p-4 text-left flex items-center gap-3.5 active:scale-[0.98] transition-all border border-primary/30 cursor-pointer disabled:opacity-60"
            style={{
              background: "linear-gradient(135deg, oklch(0.55 0.18 250 / 0.14), oklch(0.62 0.18 192 / 0.14))",
            }}
          >
            <div className="w-11 h-11 rounded-xl bg-primary/20 text-primary flex items-center justify-center shrink-0">
              {creatingMode === "open" ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : (
                <Swords className="w-5 h-5" />
              )}
            </div>
            <div>
              <p className="text-sm font-bold text-foreground">Create Open Match</p>
              <p className="text-[11px] text-muted-foreground">
                Any {category} student can accept
              </p>
            </div>
          </button>

          <button
            onClick={() => handleCreate("direct")}
            disabled={creatingMode !== null}
            className="glass rounded-2xl p-4 text-left flex items-center gap-3.5 active:scale-[0.98] transition-all border border-border/60 hover:border-primary/40 cursor-pointer disabled:opacity-60"
          >
            <div className="w-11 h-11 rounded-xl bg-purple-500/15 text-purple-500 flex items-center justify-center shrink-0">
              {creatingMode === "direct" ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : (
                <Plus className="w-5 h-5" />
              )}
            </div>
            <div>
              <p className="text-sm font-bold text-foreground">Private Invite Code</p>
              <p className="text-[11px] text-muted-foreground">
                Share a 6-letter code with a friend
              </p>
            </div>
          </button>
        </div>

        {/* Join by Invite Code */}
        <form onSubmit={handleJoinByCode} className="glass rounded-2xl p-3.5 border border-border/50 flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-foreground/5 flex items-center justify-center shrink-0">
            <KeyRound className="w-4 h-4 text-muted-foreground" />
          </div>
          <input
            type="text"
            value={inviteCodeInput}
            onChange={(e) => setInviteCodeInput(e.target.value.toUpperCase())}
            maxLength={8}
            placeholder="Enter 6-char invite code (e.g. X7K9P2)"
            className="flex-1 bg-transparent text-sm font-semibold text-foreground placeholder:text-muted-foreground/60 focus:outline-none uppercase tracking-wider min-w-0"
          />
          <button
            type="submit"
            disabled={joiningId === "code" || inviteCodeInput.trim().length < 4}
            className="px-4 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-bold shrink-0 disabled:opacity-40 active:scale-95 transition-all"
          >
            {joiningId === "code" ? <Loader2 className="w-4 h-4 animate-spin" /> : "Join"}
          </button>
        </form>

        {loading ? (
          <div className="py-12 flex flex-col items-center justify-center gap-2">
            <Loader2 className="w-6 h-6 animate-spin text-primary" />
            <p className="text-xs text-muted-foreground">Loading your challenges...</p>
          </div>
        ) : (
          <>
            {/* Your Turn Matches */}
            {yourTurnMatches.length > 0 && (
              <section className="space-y-2.5">
                <h2 className="text-xs font-bold uppercase tracking-widest text-emerald-500 flex items-center gap-1.5">
                  <Swords className="w-3.5 h-3.5" /> Your Turn ({yourTurnMatches.length})
                </h2>
                <div className="space-y-2.5">
                  {yourTurnMatches.map((lobby) => {
                    const oppUid = lobby.playerIds.find((id) => id !== user.uid)
                    const opp = oppUid ? lobby.players[oppUid] : null
                    const me = lobby.players[user.uid]
                    const turnDeadline = lobby.turnStartedAtMs + lobby.turnDurationSeconds * 1000
                    return (
                      <button
                        key={lobby.id}
                        onClick={() => onOpenLobby(lobby.id)}
                        className="w-full glass rounded-2xl p-4 border border-emerald-500/35 bg-emerald-500/5 hover:bg-emerald-500/10 text-left flex items-center justify-between gap-3 transition-all active:scale-[0.99]"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-foreground truncate">
                            vs {opp?.displayName || "Opponent"}
                          </p>
                          <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-2">
                            <span>
                              Crowns: {me?.crowns?.length || 0}–{opp?.crowns?.length || 0}
                            </span>
                            <span>·</span>
                            <span className="text-emerald-500 font-semibold flex items-center gap-1">
                              <Clock className="w-3 h-3" /> {formatTimeRemaining(turnDeadline)}
                            </span>
                          </p>
                        </div>
                        <span className="px-3.5 py-2 rounded-xl bg-emerald-500 text-white text-xs font-bold shrink-0">
                          Play Turn
                        </span>
                      </button>
                    )
                  })}
                </div>
              </section>
            )}

            {/* Waiting Lobbies */}
            {waitingMatches.length > 0 && (
              <section className="space-y-2.5">
                <h2 className="text-xs font-bold uppercase tracking-widest text-muted-foreground">
                  Waiting for Opponent ({waitingMatches.length})
                </h2>
                <div className="space-y-2.5">
                  {waitingMatches.map((lobby) => (
                    <div
                      key={lobby.id}
                      className="glass rounded-2xl p-4 border border-border/50 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-sm font-black tracking-widest text-primary">
                            {lobby.inviteCode}
                          </span>
                          <button
                            onClick={() => handleCopyCode(lobby.inviteCode)}
                            className="p-1 rounded-lg hover:bg-foreground/10 text-muted-foreground"
                            aria-label="Copy invite code"
                          >
                            {copiedCode === lobby.inviteCode ? (
                              <Check className="w-3.5 h-3.5 text-emerald-500" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                          <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-foreground/5 text-muted-foreground uppercase">
                            {lobby.visibility === "direct" ? "Private Code" : "Open"}
                          </span>
                        </div>
                        <p className="text-[11px] text-muted-foreground mt-0.5">
                          {formatTimeRemaining(lobby.expiresAtMs)}
                        </p>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => onOpenLobby(lobby.id)}
                          className="px-3 py-1.5 rounded-xl glass text-xs font-bold text-foreground hover:bg-foreground/5"
                        >
                          Open
                        </button>
                        <button
                          onClick={() => handleCancelWaiting(lobby.id)}
                          disabled={cancellingId === lobby.id}
                          className="px-3 py-1.5 rounded-xl bg-rose-500/10 text-rose-500 border border-rose-500/20 text-xs font-bold flex items-center gap-1 disabled:opacity-50"
                        >
                          {cancellingId === lobby.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5" />
                          )}
                          Cancel
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Opponent's Turn Matches */}
            {opponentTurnMatches.length > 0 && (
              <section className="space-y-2.5">
                <h2 className="text-xs font-bold uppercase tracking-widest text-muted-foreground">
                  Waiting on Opponent ({opponentTurnMatches.length})
                </h2>
                <div className="space-y-2.5">
                  {opponentTurnMatches.map((lobby) => {
                    const oppUid = lobby.playerIds.find((id) => id !== user.uid)
                    const opp = oppUid ? lobby.players[oppUid] : null
                    const me = lobby.players[user.uid]
                    const turnDeadline = lobby.turnStartedAtMs + lobby.turnDurationSeconds * 1000
                    return (
                      <button
                        key={lobby.id}
                        onClick={() => onOpenLobby(lobby.id)}
                        className="w-full glass rounded-2xl p-4 border border-border/50 text-left flex items-center justify-between gap-3 hover:border-primary/30 transition-all"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-foreground truncate">
                            vs {opp?.displayName || "Opponent"}
                          </p>
                          <p className="text-xs text-muted-foreground mt-0.5">
                            Crowns: {me?.crowns?.length || 0}–{opp?.crowns?.length || 0} ·{" "}
                            {formatTimeRemaining(turnDeadline)}
                          </p>
                        </div>
                        <span className="px-3 py-1.5 rounded-xl bg-foreground/5 text-xs font-semibold text-muted-foreground shrink-0">
                          View
                        </span>
                      </button>
                    )
                  })}
                </div>
              </section>
            )}

            {/* Open Public Challenges */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-bold uppercase tracking-widest text-muted-foreground flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5" /> Open {category} Challenges
                </h2>
                <span className="text-[11px] text-muted-foreground">
                  {openLobbies.length} available
                </span>
              </div>

              {openLobbies.length === 0 ? (
                <div className="glass rounded-2xl p-6 text-center border border-border/40">
                  <p className="text-sm font-semibold text-foreground">
                    No open {category} challenges right now
                  </p>
                  <p className="text-xs text-muted-foreground mt-1">
                    Tap &ldquo;Create Open Match&rdquo; above and let classmates challenge you!
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {openLobbies.map((lobby) => {
                    const hostUid = lobby.playerIds[0]
                    const host = lobby.players[hostUid]
                    return (
                      <div
                        key={lobby.id}
                        className="glass rounded-2xl p-4 border border-border/50 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-foreground truncate">
                            {host?.displayName || "Student"}
                          </p>
                          <p className="text-[11px] text-muted-foreground truncate">
                            {host?.schoolName || `${lobby.category} Scholar`} · Code{" "}
                            <span className="font-mono font-bold">{lobby.inviteCode}</span>
                          </p>
                        </div>
                        <button
                          onClick={() => handleJoinByLobby(lobby.id)}
                          disabled={joiningId === lobby.id}
                          className="px-4 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-bold shrink-0 active:scale-95 transition-all disabled:opacity-50"
                        >
                          {joiningId === lobby.id ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            "Accept"
                          )}
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}
            </section>

            {/* Recent Completed Matches */}
            {recentCompleted.length > 0 && (
              <section className="space-y-2.5">
                <h2 className="text-xs font-bold uppercase tracking-widest text-muted-foreground flex items-center gap-1.5">
                  <Trophy className="w-3.5 h-3.5" /> Recent Matches
                </h2>
                <div className="space-y-2">
                  {recentCompleted.map((lobby) => {
                    const oppUid = lobby.playerIds.find((id) => id !== user.uid)
                    const opp = oppUid ? lobby.players[oppUid] : null
                    const didWin = lobby.winnerUid === user.uid
                    const isDraw = lobby.winnerUid === null
                    return (
                      <button
                        key={lobby.id}
                        onClick={() => onOpenLobby(lobby.id)}
                        className="w-full glass rounded-xl p-3.5 border border-border/40 flex items-center justify-between gap-3 text-left hover:border-primary/30 transition-all"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Award
                            className={`w-4 h-4 shrink-0 ${
                              didWin
                                ? "text-emerald-500"
                                : isDraw
                                  ? "text-amber-500"
                                  : "text-muted-foreground"
                            }`}
                          />
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-foreground truncate">
                              vs {opp?.displayName || "Opponent"}
                            </p>
                            <p className="text-[11px] text-muted-foreground">
                              {didWin ? "Victory" : isDraw ? "Draw" : "Defeat"} ·{" "}
                              {lobby.players[user.uid]?.crowns?.length || 0}–
                              {opp?.crowns?.length || 0} crowns
                            </p>
                          </div>
                        </div>
                        <span className="text-[11px] font-semibold text-primary">Summary</span>
                      </button>
                    )
                  })}
                </div>
              </section>
            )}
          </>
        )}
      </div>

      {/* Daily Limit Upgrade Modal */}
      {limitModalOpen && (
        <div className="fixed inset-0 z-100 flex items-center justify-center p-4 bg-background/80 backdrop-blur-md">
          <div className="glass max-w-sm w-full rounded-3xl p-6 border border-border/60 shadow-2xl text-center space-y-4">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center">
              <Lock className="w-7 h-7 text-amber-500" />
            </div>
            <div>
              <h3 className="text-lg font-black text-foreground">
                Daily Free Limit Reached
              </h3>
              <p className="text-xs text-muted-foreground mt-1.5 leading-relaxed">
                Free accounts can start or join up to{" "}
                <strong>{FREE_DAILY_CHALLENGE_LIMIT} Study Challenges per day</strong>. Upgrade to
                StudyOS Pro for unlimited daily duels!
              </p>
            </div>
            <div className="flex flex-col gap-2">
              <button
                onClick={() => {
                  setLimitModalOpen(false)
                  onGoToPro()
                }}
                className="w-full py-3 rounded-xl text-xs font-bold text-white flex items-center justify-center gap-1.5"
                style={{
                  background:
                    "linear-gradient(135deg, oklch(0.62 0.18 295), oklch(0.55 0.2 260))",
                }}
              >
                <Crown className="w-4 h-4" />
                Upgrade to StudyOS Pro
              </button>
              <button
                onClick={() => setLimitModalOpen(false)}
                className="w-full py-2.5 rounded-xl glass text-xs font-semibold text-muted-foreground"
              >
                Maybe Later
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
