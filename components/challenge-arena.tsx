"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import type { User as FirebaseUser } from "firebase/auth"
import {
  ArrowLeft,
  Award,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Crown,
  Flag,
  Loader2,
  RotateCw,
  Star,
  Trophy,
  WifiOff,
  XCircle,
} from "lucide-react"
import { toast } from "react-toastify"
import { MathText } from "./math-text"
import { useNetworkStatus } from "@/hooks/use-network-status"
import {
  CROWNS_TO_WIN,
  MAX_QUESTIONS_PER_MATCH,
  QUESTION_GRACE_SECONDS,
  STREAK_FOR_CROWN,
  type ChallengeLobby,
} from "@/lib/challenge-types"
import {
  ChallengeApiError,
  cancelChallengeLobby,
  claimChallengeTimeout,
  createChallengeLobby,
  forfeitChallengeMatch,
  spinChallengeWheel,
  submitChallengeAnswer,
  subscribeToChallengeLobby,
} from "@/lib/challenge-client"

interface ChallengeArenaProps {
  user: FirebaseUser
  lobbyId: string
  onBack: () => void
  onOpenLobby: (lobbyId: string) => void
  onGoToPro: () => void
  onRefreshStats: () => Promise<void> | void
}

function formatDurationLeft(msRemaining: number): string {
  if (msRemaining <= 0) return "Expired"
  const totalMins = Math.floor(msRemaining / 60000)
  const hrs = Math.floor(totalMins / 60)
  const mins = totalMins % 60
  if (hrs > 0) return `${hrs}h ${mins}m left`
  return `${Math.max(1, mins)}m left`
}

function describeSliceArc(
  cx: number,
  cy: number,
  r: number,
  startAngleDeg: number,
  endAngleDeg: number
): string {
  const rad = (deg: number) => ((deg - 90) * Math.PI) / 180
  const x1 = cx + r * Math.cos(rad(startAngleDeg))
  const y1 = cy + r * Math.sin(rad(startAngleDeg))
  const x2 = cx + r * Math.cos(rad(endAngleDeg))
  const y2 = cy + r * Math.sin(rad(endAngleDeg))
  const largeArc = endAngleDeg - startAngleDeg > 180 ? 1 : 0
  return `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2} Z`
}

export function ChallengeArena({
  user,
  lobbyId,
  onBack,
  onOpenLobby,
  onGoToPro,
  onRefreshStats,
}: ChallengeArenaProps) {
  const { isOnline } = useNetworkStatus()
  const [lobby, setLobby] = useState<ChallengeLobby | null>(null)
  const [loading, setLoading] = useState(true)
  const [spinning, setSpinning] = useState(false)
  const [wheelRotation, setWheelRotation] = useState(0)
  const [chosenCrownKey, setChosenCrownKey] = useState<string | null>(null)
  const [submittingAnswer, setSubmittingAnswer] = useState(false)
  const [selectedLocalOption, setSelectedLocalOption] = useState<number | null>(null)
  const [dismissedSubmissionKey, setDismissedSubmissionKey] = useState<string | null>(null)
  const [questionSecondsLeft, setQuestionSecondsLeft] = useState<number>(45)
  const [nowTick, setNowTick] = useState<number>(() => Date.now())
  const [copiedCode, setCopiedCode] = useState(false)
  const [confirmForfeit, setConfirmForfeit] = useState(false)
  const [busyAction, setBusyAction] = useState<string | null>(null)

  const autoTimedOutKeyRef = useRef<string | null>(null)
  const prevStatusRef = useRef<string | null>(null)

  useEffect(() => {
    setLoading(true)
    const unsub = subscribeToChallengeLobby(
      lobbyId,
      (next) => {
        setLobby(next)
        setLoading(false)
      },
      () => {
        setLoading(false)
      }
    )
    return () => unsub()
  }, [lobbyId])

  // Refresh stats once when match reaches a terminal state
  useEffect(() => {
    if (!lobby) return
    const prev = prevStatusRef.current
    prevStatusRef.current = lobby.status
    if (
      prev === "active" &&
      (lobby.status === "finished" || lobby.status === "forfeited")
    ) {
      onRefreshStats()
    }
  }, [lobby, onRefreshStats])

  // Periodic local tick for timers (zero Firestore writes)
  useEffect(() => {
    const timer = setInterval(() => {
      setNowTick(Date.now())
    }, 1000)
    return () => clearInterval(timer)
  }, [])

  const aq = lobby?.activeQuestion || null
  const isMyTurn = Boolean(
    lobby && lobby.status === "active" && lobby.currentTurnUid === user.uid
  )

  const showingMyFeedback = Boolean(
    aq &&
      aq.answeredOption !== null &&
      aq.answeredByUid === user.uid &&
      dismissedSubmissionKey !== aq.submissionKey
  )

  const showingActiveQuestion = Boolean(
    isMyTurn && aq && aq.answeredOption === null && !spinning
  )

  // Local 45s countdown for an open active question
  useEffect(() => {
    if (!aq || aq.answeredOption !== null) return
    const deadlineMs = aq.startedAtMs + aq.timeLimitSeconds * 1000
    const remaining = Math.max(0, Math.ceil((deadlineMs - nowTick) / 1000))
    setQuestionSecondsLeft(remaining)

    if (
      remaining === 0 &&
      isMyTurn &&
      isOnline &&
      !submittingAnswer &&
      autoTimedOutKeyRef.current !== aq.submissionKey
    ) {
      autoTimedOutKeyRef.current = aq.submissionKey
      handleSubmitAnswer(null)
    }
  }, [aq, nowTick, isMyTurn, isOnline, submittingAnswer])

  useEffect(() => {
    if (aq?.answeredOption === null) {
      setSelectedLocalOption(null)
    }
  }, [aq?.submissionKey, aq?.answeredOption])

  const me = lobby?.players[user.uid] || null
  const opponentUid = lobby?.playerIds.find((id) => id !== user.uid) || null
  const opponent = opponentUid && lobby ? lobby.players[opponentUid] : null

  const unownedCrownSubjects = useMemo(() => {
    if (!lobby || !me) return []
    return lobby.wheelSubjects.filter((s) => !me.crowns.includes(s.key))
  }, [lobby, me])

  const isCrownTurnReady = Boolean(
    me && me.streakInMatch >= STREAK_FOR_CROWN && unownedCrownSubjects.length > 0
  )

  const handleCopyCode = async () => {
    if (!lobby) return
    try {
      await navigator.clipboard.writeText(lobby.inviteCode)
      setCopiedCode(true)
      setTimeout(() => setCopiedCode(false), 1800)
    } catch {
      toast.info(`Invite code: ${lobby.inviteCode}`)
    }
  }

  const handleSpin = async () => {
    if (!lobby || spinning || !isMyTurn) return
    if (isCrownTurnReady && !chosenCrownKey) {
      toast.info("Select which subject crown you want to play for!")
      return
    }

    setSpinning(true)
    try {
      const res = await spinChallengeWheel(lobby.id, chosenCrownKey)
      const targetIdx = lobby.wheelSubjects.findIndex(
        (s) => s.key === (res.wheelTargetKey || res.activeQuestion.subjectKey)
      )
      const sliceCount = Math.max(1, lobby.wheelSubjects.length)
      const sliceDeg = 360 / sliceCount
      const targetAngle = targetIdx >= 0 ? 360 - (targetIdx * sliceDeg + sliceDeg / 2) : 0
      setWheelRotation((prev) => prev + 1080 + (targetAngle - (prev % 360) + 360) % 360)

      await new Promise((r) => setTimeout(r, 1400))
      setChosenCrownKey(null)
      setDismissedSubmissionKey(null)
    } catch (err) {
      if (err instanceof ChallengeApiError && err.code === "QUESTION_TIMED_OUT") {
        toast.warning(err.message)
      } else {
        toast.error(err instanceof Error ? err.message : "Could not spin wheel.")
      }
    } finally {
      setSpinning(false)
    }
  }

  const handleSubmitAnswer = async (optionIdx: number | null) => {
    if (!lobby || !aq || submittingAnswer) return
    setSubmittingAnswer(true)
    setSelectedLocalOption(optionIdx)
    try {
      await submitChallengeAnswer({
        lobbyId: lobby.id,
        submissionKey: aq.submissionKey,
        selectedOption: optionIdx,
      })
    } catch (err) {
      setSelectedLocalOption(null)
      toast.error(err instanceof Error ? err.message : "Could not submit answer.")
    } finally {
      setSubmittingAnswer(false)
    }
  }

  const handleCancelWaiting = async () => {
    if (!lobby) return
    setBusyAction("cancel")
    try {
      await cancelChallengeLobby(lobby.id)
      await onRefreshStats()
      toast.success("Match cancelled and daily slot refunded.")
      onBack()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not cancel match.")
    } finally {
      setBusyAction(null)
    }
  }

  const handleClaimTimeout = async () => {
    if (!lobby) return
    setBusyAction("timeout")
    try {
      const res = await claimChallengeTimeout(lobby.id)
      if (res.resolution === "turn_forfeited") {
        toast.success("Opponent exceeded 24h turn limit — victory claimed!")
      } else {
        toast.info("Expired question resolved — it's your turn!")
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Turn timeout not reached yet.")
    } finally {
      setBusyAction(null)
    }
  }

  const handleForfeit = async () => {
    if (!lobby) return
    setBusyAction("forfeit")
    try {
      await forfeitChallengeMatch(lobby.id)
      setConfirmForfeit(false)
      await onRefreshStats()
      toast.info("You forfeited the match.")
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not forfeit match.")
    } finally {
      setBusyAction(null)
    }
  }

  const handleRematch = async () => {
    if (!lobby || !opponentUid) return
    setBusyAction("rematch")
    try {
      const res = await createChallengeLobby({
        category: lobby.category,
        visibility: "direct",
        targetOpponentUid: opponentUid,
      })
      await onRefreshStats()
      onOpenLobby(res.lobby.id)
    } catch (err) {
      if (err instanceof ChallengeApiError && err.code === "DAILY_CHALLENGE_LIMIT_REACHED") {
        toast.error("Daily free limit reached (2/day). Upgrade to Pro for unlimited rematches.")
        onGoToPro()
      } else {
        toast.error(err instanceof Error ? err.message : "Could not send rematch.")
      }
    } finally {
      setBusyAction(null)
    }
  }

  if (loading) {
    return (
      <div className="min-h-full flex flex-col items-center justify-center py-20 gap-3">
        <Loader2 className="w-7 h-7 animate-spin text-primary" />
        <p className="text-xs font-semibold text-muted-foreground">Loading challenge arena...</p>
      </div>
    )
  }

  if (!lobby) {
    return (
      <div className="min-h-full flex flex-col items-center justify-center p-6 text-center gap-4">
        <p className="text-sm font-bold text-foreground">Challenge match not found.</p>
        <button
          onClick={onBack}
          className="px-4 py-2.5 rounded-xl bg-primary text-primary-foreground text-xs font-bold"
        >
          Back to Challenge Hub
        </button>
      </div>
    )
  }

  const turnDeadlineMs = lobby.turnStartedAtMs + lobby.turnDurationSeconds * 1000
  const canClaimOpponentTimeout =
    lobby.status === "active" &&
    lobby.currentTurnUid !== user.uid &&
    (nowTick > turnDeadlineMs ||
      Boolean(
        aq &&
          aq.answeredOption === null &&
          nowTick > aq.startedAtMs + (aq.timeLimitSeconds + QUESTION_GRACE_SECONDS) * 1000
      ))

  return (
    <div className="flex flex-col min-h-full pb-12 max-w-2xl mx-auto w-full">
      {/* Top Bar */}
      <div className="sticky top-0 z-30 bg-background/90 backdrop-blur-md border-b border-border/40 px-5 pt-6 pb-3.5 flex items-center justify-between gap-3">
        <button
          onClick={onBack}
          className="w-10 h-10 rounded-xl glass flex items-center justify-center hover:bg-foreground/5 active:scale-95"
          aria-label="Back to Challenge Hub"
        >
          <ArrowLeft className="w-5 h-5 text-muted-foreground" />
        </button>

        <div className="text-center min-w-0">
          <p className="text-[10px] font-black uppercase tracking-widest text-primary">
            {lobby.category} Async Duel · Round {lobby.roundNumber}
          </p>
          <p className="text-xs font-semibold text-muted-foreground">
            {lobby.usedQuestionIds?.length || 0}/{MAX_QUESTIONS_PER_MATCH} questions played
          </p>
        </div>

        {lobby.status === "active" ? (
          <button
            onClick={() => setConfirmForfeit(true)}
            className="w-10 h-10 rounded-xl glass flex items-center justify-center text-muted-foreground hover:text-rose-500 transition-colors"
            aria-label="Forfeit match"
            title="Forfeit match"
          >
            <Flag className="w-4 h-4" />
          </button>
        ) : (
          <div className="w-10" />
        )}
      </div>

      {/* Offline Banner */}
      {!isOnline && (
        <div className="mx-5 mt-3 rounded-xl bg-amber-500/15 border border-amber-500/30 px-4 py-2.5 flex items-center gap-2 text-xs text-amber-600 dark:text-amber-300 font-semibold">
          <WifiOff className="w-4 h-4 shrink-0" />
          You are offline. Reconnect before spinning or submitting answers.
        </div>
      )}

      <div className="px-5 pt-5 space-y-5">
        {/* Waiting for Opponent State */}
        {lobby.status === "waiting" && (
          <div className="glass rounded-3xl p-6 border border-border/50 text-center space-y-5">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-primary/15 text-primary flex items-center justify-center">
              <Clock className="w-7 h-7" />
            </div>
            <div>
              <h2 className="text-xl font-black text-foreground">Waiting for Opponent</h2>
              <p className="text-xs text-muted-foreground mt-1">
                Share this invite code with a {lobby.category} classmate to start your duel.
              </p>
            </div>

            <div className="inline-flex items-center gap-3 px-5 py-3 rounded-2xl bg-primary/10 border border-primary/25">
              <span className="font-mono text-2xl font-black tracking-[0.25em] text-primary">
                {lobby.inviteCode}
              </span>
              <button
                onClick={handleCopyCode}
                className="p-2 rounded-xl bg-background/70 hover:bg-background text-foreground transition-colors"
                aria-label="Copy invite code"
              >
                {copiedCode ? (
                  <Check className="w-4 h-4 text-emerald-500" />
                ) : (
                  <Copy className="w-4 h-4" />
                )}
              </button>
            </div>

            <p className="text-[11px] text-muted-foreground">
              Expires in {formatDurationLeft(lobby.expiresAtMs - nowTick)}
            </p>

            {lobby.playerIds[0] === user.uid && (
              <button
                onClick={handleCancelWaiting}
                disabled={busyAction === "cancel"}
                className="px-4 py-2.5 rounded-xl bg-rose-500/10 text-rose-500 border border-rose-500/20 text-xs font-bold inline-flex items-center gap-1.5"
              >
                {busyAction === "cancel" && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Cancel & Refund Daily Slot
              </button>
            )}
          </div>
        )}

        {/* Expired State */}
        {lobby.status === "expired" && (
          <div className="glass rounded-3xl p-6 border border-border/50 text-center space-y-4">
            <h2 className="text-lg font-black text-foreground">Invite Expired</h2>
            <p className="text-xs text-muted-foreground">
              This challenge lobby was cancelled or expired before an opponent joined.
            </p>
            <button
              onClick={onBack}
              className="px-5 py-2.5 rounded-xl bg-primary text-primary-foreground text-xs font-bold"
            >
              Return to Challenge Hub
            </button>
          </div>
        )}

        {/* Scoreboard (Active / Finished / Forfeited) */}
        {lobby.status !== "waiting" && lobby.status !== "expired" && (
          <div className="grid grid-cols-2 gap-3">
            {[
              { uid: user.uid, player: me, isSelf: true },
              { uid: opponentUid || "opp", player: opponent, isSelf: false },
            ].map(({ uid: pUid, player, isSelf }) => {
              const activeTurn = lobby.status === "active" && lobby.currentTurnUid === pUid
              const isWinner =
                (lobby.status === "finished" || lobby.status === "forfeited") &&
                lobby.winnerUid === pUid
              return (
                <div
                  key={pUid}
                  className={`glass rounded-2xl p-3.5 border transition-all ${
                    activeTurn
                      ? "border-emerald-500/50 bg-emerald-500/5"
                      : isWinner
                        ? "border-amber-500/50 bg-amber-500/5"
                        : "border-border/50"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <p className="text-xs font-black text-foreground truncate">
                      {isSelf ? "You" : player?.displayName || "Opponent"}
                    </p>
                    {activeTurn && (
                      <span className="text-[9px] font-black uppercase px-1.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-500">
                        Turn
                      </span>
                    )}
                    {isWinner && <Trophy className="w-4 h-4 text-amber-500 shrink-0" />}
                  </div>

                  <div className="flex items-baseline justify-between">
                    <span className="text-xl font-black text-foreground">
                      {player?.crowns?.length || 0}
                      <span className="text-xs font-semibold text-muted-foreground">
                        /{CROWNS_TO_WIN}
                      </span>
                    </span>
                    <span className="text-xs font-bold text-primary">
                      {player?.score || 0} pts
                    </span>
                  </div>

                  {/* Crown subject pills */}
                  <div className="flex flex-wrap gap-1 mt-2 min-h-4">
                    {(player?.crowns || []).map((cKey) => {
                      const subj = lobby.wheelSubjects.find((s) => s.key === cKey)
                      return (
                        <span
                          key={cKey}
                          className="inline-flex items-center gap-0.5 text-[9px] font-bold px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-600 dark:text-amber-300"
                        >
                          <Crown className="w-2.5 h-2.5" />
                          {subj?.shortLabel || cKey}
                        </span>
                      )
                    })}
                  </div>

                  {/* Streak progress toward next Crown */}
                  {lobby.status === "active" && (
                    <div className="flex items-center gap-1 mt-2">
                      {Array.from({ length: STREAK_FOR_CROWN }).map((_, idx) => (
                        <div
                          key={idx}
                          className={`h-1.5 flex-1 rounded-full ${
                            idx < (player?.streakInMatch || 0)
                              ? "bg-primary"
                              : "bg-foreground/10"
                          }`}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {/* Last Turn Event Notification Banner */}
        {lobby.status === "active" && lobby.lastTurnEvent && !showingMyFeedback && (
          <div className="glass rounded-xl px-4 py-2.5 border border-border/40 text-xs text-muted-foreground flex items-center justify-between gap-2">
            <span>
              <strong className="text-foreground">
                {lobby.lastTurnEvent.uid === user.uid
                  ? "Your last answer"
                  : lobby.lastTurnEvent.displayName}
                :
              </strong>{" "}
              {lobby.lastTurnEvent.timedOut
                ? `Timed out on ${lobby.lastTurnEvent.subjectLabel}`
                : lobby.lastTurnEvent.wasCorrect
                  ? `Correct on ${lobby.lastTurnEvent.subjectLabel}${
                      lobby.lastTurnEvent.earnedCrown ? " (+1 Crown!)" : ""
                    }`
                  : `Missed ${lobby.lastTurnEvent.subjectLabel}`}
            </span>
          </div>
        )}

        {/* Match Finished / Forfeited Summary */}
        {(lobby.status === "finished" || lobby.status === "forfeited") && (
          <div className="glass rounded-3xl p-6 border border-border/60 text-center space-y-4">
            <div className="w-16 h-16 mx-auto rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center">
              {lobby.winnerUid === user.uid ? (
                <Trophy className="w-8 h-8 text-amber-500" />
              ) : lobby.winnerUid === null ? (
                <Star className="w-8 h-8 text-primary" />
              ) : (
                <Award className="w-8 h-8 text-muted-foreground" />
              )}
            </div>
            <div>
              <h2 className="text-2xl font-black text-foreground">
                {lobby.winnerUid === user.uid
                  ? "Victory!"
                  : lobby.winnerUid === null
                    ? "It's a Draw!"
                    : "Match Complete"}
              </h2>
              <p className="text-xs text-muted-foreground mt-1">
                {lobby.status === "forfeited"
                  ? lobby.winnerUid === user.uid
                    ? "Your opponent forfeited or timed out."
                    : "Match ended by forfeit."
                  : `Final Score: ${me?.score || 0} pts vs ${opponent?.score || 0} pts`}
              </p>
            </div>

            {showingMyFeedback && aq?.explanation && (
              <div className="rounded-2xl bg-foreground/5 p-3.5 text-left text-xs text-foreground">
                <p className="font-bold mb-1">Final Question Explanation:</p>
                <MathText text={aq.explanation} />
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
              {opponentUid && (
                <button
                  onClick={handleRematch}
                  disabled={busyAction === "rematch"}
                  className="flex-1 py-3 rounded-xl bg-primary text-primary-foreground text-xs font-bold flex items-center justify-center gap-1.5"
                >
                  {busyAction === "rematch" && <Loader2 className="w-4 h-4 animate-spin" />}
                  Challenge Again
                </button>
              )}
              <button
                onClick={onBack}
                className="flex-1 py-3 rounded-xl glass text-xs font-bold text-foreground"
              >
                Back to Challenge Hub
              </button>
            </div>
          </div>
        )}

        {/* Active: Answer Feedback Card */}
        {lobby.status === "active" && showingMyFeedback && aq && (
          <div className="glass rounded-3xl p-5 border border-border/60 space-y-4">
            <div className="flex items-center gap-2.5">
              {aq.wasCorrect ? (
                <CheckCircle2 className="w-6 h-6 text-emerald-500 shrink-0" />
              ) : (
                <XCircle className="w-6 h-6 text-rose-500 shrink-0" />
              )}
              <div>
                <p className="text-base font-black text-foreground">
                  {aq.wasCorrect
                    ? aq.isCrownQuestion
                      ? "Crown Earned! 👑"
                      : "Correct! +10 pts"
                    : aq.answeredOption === -1
                      ? "Time's Up!"
                      : "Not Quite!"}
                </p>
                <p className="text-xs text-muted-foreground">{aq.subjectLabel}</p>
              </div>
            </div>

            {aq.explanation && (
              <div className="rounded-2xl bg-foreground/5 p-4 text-xs text-foreground leading-relaxed">
                <MathText text={aq.explanation} />
              </div>
            )}

            {isMyTurn ? (
              <button
                onClick={() => setDismissedSubmissionKey(aq.submissionKey)}
                className="w-full py-3.5 rounded-2xl bg-primary text-primary-foreground text-sm font-bold flex items-center justify-center gap-2 active:scale-[0.98]"
              >
                <RotateCw className="w-4 h-4" />
                Spin Next Question
              </button>
            ) : (
              <button
                onClick={onBack}
                className="w-full py-3.5 rounded-2xl glass text-sm font-bold text-foreground"
              >
                Turn Passed to {opponent?.displayName || "Opponent"} · Back to Hub
              </button>
            )}
          </div>
        )}

        {/* Active: Question Prompt & Options */}
        {lobby.status === "active" && showingActiveQuestion && aq && (
          <div className="space-y-4">
            {/* Timer + Subject Tag */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold px-3 py-1 rounded-full bg-primary/15 text-primary">
                  {aq.subjectLabel}
                </span>
                {aq.isCrownQuestion && (
                  <span className="text-xs font-black px-2.5 py-1 rounded-full bg-amber-500/20 text-amber-500 flex items-center gap-1">
                    <Crown className="w-3.5 h-3.5" /> Crown Round
                  </span>
                )}
              </div>
              <div
                className={`px-3 py-1 rounded-lg font-mono text-xs font-black flex items-center gap-1.5 ${
                  questionSecondsLeft <= 10
                    ? "bg-rose-500 text-white animate-pulse"
                    : "bg-emerald-500/15 text-emerald-500"
                }`}
              >
                <Clock className="w-3.5 h-3.5" />
                {questionSecondsLeft}s
              </div>
            </div>

            {/* Question Card */}
            <div className="glass rounded-2xl p-5 border border-border/50">
              <p className="text-[11px] font-semibold text-muted-foreground mb-1.5">
                {aq.topic}
              </p>
              <MathText
                text={aq.question}
                className="text-base font-semibold text-foreground leading-relaxed"
              />
            </div>

            {/* Options (min 48px touch targets) */}
            <div className="space-y-2.5">
              {aq.options.map((opt, idx) => {
                const isSelected = selectedLocalOption === idx
                return (
                  <button
                    key={idx}
                    disabled={submittingAnswer || !isOnline}
                    onClick={() => handleSubmitAnswer(idx)}
                    className={`w-full min-h-12 flex items-center gap-3 p-4 rounded-2xl border text-left transition-all active:scale-[0.99] disabled:opacity-70 ${
                      isSelected
                        ? "bg-primary/20 border-primary"
                        : "glass border-border/60 hover:border-primary/40"
                    }`}
                  >
                    <span
                      className={`w-8 h-8 rounded-lg flex items-center justify-center text-xs font-black shrink-0 ${
                        isSelected
                          ? "bg-primary text-primary-foreground"
                          : "bg-foreground/10 text-muted-foreground"
                      }`}
                    >
                      {String.fromCharCode(65 + idx)}
                    </span>
                    <MathText text={opt} className="text-sm text-foreground flex-1" />
                    {isSelected && submittingAnswer && (
                      <Loader2 className="w-4 h-4 animate-spin text-primary shrink-0" />
                    )}
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {/* Active: My Turn — Spin Wheel / Crown Picker */}
        {lobby.status === "active" &&
          isMyTurn &&
          !showingActiveQuestion &&
          !showingMyFeedback && (
            <div className="glass rounded-3xl p-6 border border-border/60 flex flex-col items-center text-center space-y-5">
              <div>
                <h2 className="text-lg font-black text-foreground">
                  {isCrownTurnReady ? "Crown Round Ready!" : "Your Turn to Spin"}
                </h2>
                <p className="text-xs text-muted-foreground mt-1">
                  {isCrownTurnReady
                    ? "You answered 3 in a row! Pick any unowned subject to win a Crown."
                    : `Spin the wheel to draw a question. Answer ${STREAK_FOR_CROWN} in a row to earn a Crown.`}
                </p>
              </div>

              {isCrownTurnReady && (
                <div className="w-full grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {unownedCrownSubjects.map((subj) => {
                    const selected = chosenCrownKey === subj.key
                    return (
                      <button
                        key={subj.key}
                        onClick={() => setChosenCrownKey(subj.key)}
                        className={`px-3 py-2.5 rounded-xl border text-xs font-bold transition-all ${
                          selected
                            ? "border-amber-500 bg-amber-500/15 text-amber-600 dark:text-amber-300"
                            : "glass border-border/50 text-foreground hover:border-primary/40"
                        }`}
                      >
                        {subj.shortLabel}
                      </button>
                    )
                  })}
                </div>
              )}

              {/* 6-Slice Trivia Wheel */}
              <div className="relative w-56 h-56 flex items-center justify-center">
                {/* Top Pointer */}
                <div className="absolute -top-2 left-1/2 -translate-x-1/2 z-20 w-0 h-0 border-l-8 border-r-8 border-t-14 border-l-transparent border-r-transparent border-t-foreground drop-shadow" />
                <svg
                  viewBox="0 0 200 200"
                  className="w-full h-full drop-shadow-xl"
                  style={{
                    transform: `rotate(${wheelRotation}deg)`,
                    transition: "transform 1.4s cubic-bezier(0.2, 0.85, 0.25, 1)",
                  }}
                >
                  {lobby.wheelSubjects.map((subj, idx) => {
                    const sliceAngle = 360 / Math.max(1, lobby.wheelSubjects.length)
                    const startAngle = idx * sliceAngle
                    const endAngle = startAngle + sliceAngle
                    const midAngle = startAngle + sliceAngle / 2
                    const rad = ((midAngle - 90) * Math.PI) / 180
                    const tx = 100 + 62 * Math.cos(rad)
                    const ty = 100 + 62 * Math.sin(rad)
                    return (
                      <g key={subj.key}>
                        <path
                          d={describeSliceArc(100, 100, 96, startAngle, endAngle)}
                          fill={subj.accentHex}
                          stroke="white"
                          strokeWidth="2"
                        />
                        <text
                          x={tx}
                          y={ty}
                          fill="#0f172a"
                          fontSize="9.5"
                          fontWeight="800"
                          textAnchor="middle"
                          dominantBaseline="middle"
                          transform={`rotate(${midAngle}, ${tx}, ${ty})`}
                        >
                          {subj.shortLabel.slice(0, 9)}
                        </text>
                      </g>
                    )
                  })}
                  <circle cx="100" cy="100" r="20" fill="#ffffff" stroke="#e2e8f0" strokeWidth="3" />
                </svg>
              </div>

              <button
                onClick={handleSpin}
                disabled={spinning || !isOnline}
                className="w-full max-w-xs py-3.5 rounded-2xl bg-primary text-primary-foreground text-sm font-black uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg shadow-primary/25 active:scale-[0.98] disabled:opacity-50"
              >
                {spinning ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Spinning...
                  </>
                ) : (
                  <>
                    <RotateCw className="w-4 h-4" />
                    {isCrownTurnReady ? "Play Crown Question" : "Spin Wheel"}
                  </>
                )}
              </button>
            </div>
          )}

        {/* Active: Waiting on Opponent */}
        {lobby.status === "active" && !isMyTurn && !showingMyFeedback && (
          <div className="glass rounded-3xl p-6 border border-border/50 text-center space-y-4">
            <div className="w-12 h-12 mx-auto rounded-2xl bg-foreground/5 flex items-center justify-center">
              <Clock className="w-6 h-6 text-muted-foreground" />
            </div>
            <div>
              <h2 className="text-lg font-black text-foreground">
                Waiting for {opponent?.displayName || "Opponent"}
              </h2>
              <p className="text-xs text-muted-foreground mt-1">
                We&apos;ll notify you as soon as it&apos;s your turn.{" "}
                <span className="font-semibold text-foreground">
                  ({formatDurationLeft(turnDeadlineMs - nowTick)})
                </span>
              </p>
            </div>

            {canClaimOpponentTimeout && (
              <button
                onClick={handleClaimTimeout}
                disabled={busyAction === "timeout"}
                className="px-4 py-2.5 rounded-xl bg-amber-500 text-white text-xs font-bold inline-flex items-center gap-1.5"
              >
                {busyAction === "timeout" && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Claim Turn Timeout
              </button>
            )}
          </div>
        )}
      </div>

      {/* Forfeit Confirmation Modal */}
      {confirmForfeit && (
        <div className="fixed inset-0 z-100 flex items-center justify-center p-4 bg-background/80 backdrop-blur-md">
          <div className="glass max-w-sm w-full rounded-3xl p-6 border border-border/60 shadow-2xl space-y-4 text-center">
            <h3 className="text-lg font-black text-foreground">Forfeit Match?</h3>
            <p className="text-xs text-muted-foreground">
              Your opponent will immediately win this match. Your daily exam streak will not be
              affected.
            </p>
            <div className="flex gap-2.5">
              <button
                onClick={() => setConfirmForfeit(false)}
                className="flex-1 py-2.5 rounded-xl glass text-xs font-bold text-foreground"
              >
                Keep Playing
              </button>
              <button
                onClick={handleForfeit}
                disabled={busyAction === "forfeit"}
                className="flex-1 py-2.5 rounded-xl bg-rose-500 text-white text-xs font-bold flex items-center justify-center gap-1.5"
              >
                {busyAction === "forfeit" && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Forfeit
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
