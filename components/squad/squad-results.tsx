"use client"

import { useState, useEffect, useCallback } from "react"
import type { User as FirebaseUser } from "firebase/auth"
import {
  Award,
  BookOpen,
  Clock,
  Crown,
  Home,
  RefreshCw,
  Share2,
  Star,
  Trophy,
} from "lucide-react"
import { toast } from "react-toastify"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { formatTimeTaken, squadFetch } from "@/lib/squad-client"
import {
  getSquadExamDisplayLabel,
  type SquadParticipantPublic,
  type SquadResultsResponse,
  type SquadSessionPublic,
  type SquadSubmitResponse,
} from "@/lib/squad-types"
import type { SquadRematchPreset } from "./squad-host-wizard"

interface SquadResultsProps {
  user: FirebaseUser
  session: SquadSessionPublic
  submitResult?: SquadSubmitResponse | null
  onReviewAnswers?: () => void
  onHostRematch: (preset: SquadRematchPreset) => void
  onDone: () => void
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return "S"
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase()
}

export function SquadResults({
  user,
  session: initialSession,
  submitResult,
  onReviewAnswers,
  onHostRematch,
  onDone,
}: SquadResultsProps) {
  const [results, setResults] = useState<SquadResultsResponse | null>(null)
  const [loading, setLoading] = useState(true)

  const fetchResults = useCallback(async () => {
    try {
      const data = await squadFetch<SquadResultsResponse>(
        `/api/squad/results?sessionId=${encodeURIComponent(initialSession.id)}`,
        user
      )
      setResults(data)
    } catch (err) {
      console.warn("Could not fetch squad results:", err)
    } finally {
      setLoading(false)
    }
  }, [initialSession.id, user])

  // Section 9 Cost Guard: Poll every 8s ONLY while others are still finishing; stop once all submitted
  useEffect(() => {
    void fetchResults()
  }, [fetchResults])

  useEffect(() => {
    if (results?.allSubmitted) return
    const id = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return
      void fetchResults()
    }, 8000)
    return () => clearInterval(id)
  }, [fetchResults, results?.allSubmitted])

  const session = results?.session || initialSession
  const leaderboard: SquadParticipantPublic[] = results?.leaderboard || []
  const myRow = leaderboard.find((p) => p.uid === user.uid)
  const myRank = myRow ? leaderboard.findIndex((p) => p.uid === user.uid) + 1 : null

  const myScore = submitResult?.score ?? myRow?.score ?? 0
  const myTotal = submitResult?.total ?? myRow?.total ?? session.questionCount
  const myAccuracy = submitResult?.accuracy ?? myRow?.accuracy ?? 0
  const myTimeSec = submitResult?.timeTakenSec ?? myRow?.timeTakenSec ?? null

  const handleShareResult = async () => {
    const examLabel = getSquadExamDisplayLabel(session.examType)
    const rankPart = myRank ? ` (#${myRank} of ${leaderboard.length})` : ""
    const text = `I scored ${myScore}/${myTotal} (${myAccuracy}%)${rankPart} in StudyOS Squad Study (${examLabel})! Practice on https://studyos1.online`
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({ title: "StudyOS Squad Result", text })
        return
      } catch (err: any) {
        if (err?.name === "AbortError") return
      }
    }
    try {
      await navigator.clipboard.writeText(text)
      toast.success("Result copied to clipboard!")
    } catch {
      toast.error("Could not copy result.")
    }
  }

  const rematchPreset: SquadRematchPreset = {
    level: session.level,
    examType: session.examType,
    subjects: session.subjects,
    squadSize: session.squadSize,
    questionCount: session.questionCount,
    durationMin: session.durationMin,
    hostTimezone: session.hostTimezone,
  }

  return (
    <div className="min-h-full px-5 pt-10 lg:pt-6 pb-12 max-w-xl mx-auto w-full space-y-5">
      {/* Header Summary Card */}
      <div className="glass rounded-3xl p-6 border border-border text-center space-y-4">
        <div className="w-16 h-16 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center mx-auto">
          <Trophy className="w-8 h-8 text-amber-500" />
        </div>
        <div>
          <p className="text-[11px] font-bold uppercase tracking-widest text-primary">
            Squad Results • {getSquadExamDisplayLabel(session.examType)}
          </p>
          <h1 className="text-2xl font-black text-foreground mt-1">
            {myScore}/{myTotal}{" "}
            <span className="text-base font-bold text-muted-foreground">({myAccuracy}%)</span>
          </h1>
          <p className="text-xs text-muted-foreground mt-1 flex items-center justify-center gap-3">
            {myRank && <span className="font-bold text-foreground">Rank #{myRank}</span>}
            <span className="inline-flex items-center gap-1">
              <Clock className="w-3.5 h-3.5" />
              {formatTimeTaken(myTimeSec)}
            </span>
          </p>
        </div>

        <div className="flex justify-center pt-1">
          <button
            type="button"
            onClick={() => onHostRematch(rematchPreset)}
            className="py-2.5 px-5 rounded-xl bg-primary/12 border border-primary/30 text-primary font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Host Rematch
          </button>
        </div>
      </div>

      {/* Live Squad Leaderboard */}
      <div className="glass rounded-3xl p-5 border border-border space-y-3.5">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
            Squad Leaderboard
          </h2>
          {!results?.allSubmitted && (
            <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
              Live
            </span>
          )}
        </div>

        {loading ? (
          <div className="space-y-2.5">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-14 rounded-2xl bg-muted/60 animate-pulse" />
            ))}
          </div>
        ) : (
          <div className="space-y-2">
            {leaderboard.map((p, idx) => {
              const rank = idx + 1
              const isMe = p.uid === user.uid
              const isFinished = p.status === "submitted" && p.score !== null

              return (
                <div
                  key={p.uid}
                  className={`p-3 rounded-2xl border flex items-center justify-between gap-3 ${
                    isMe
                      ? "bg-primary/10 border-primary/35"
                      : "bg-background/60 border-border/60"
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-7 text-center shrink-0">
                      {isFinished && rank === 1 ? (
                        <Trophy className="w-5 h-5 text-amber-500 mx-auto" />
                      ) : isFinished && rank === 2 ? (
                        <Award className="w-5 h-5 text-slate-400 mx-auto" />
                      ) : isFinished && rank === 3 ? (
                        <Star className="w-5 h-5 text-amber-700 mx-auto" />
                      ) : (
                        <span className="text-xs font-bold text-muted-foreground">
                          #{rank}
                        </span>
                      )}
                    </div>

                    <Avatar className="w-9 h-9 shrink-0">
                      {p.avatar && <AvatarImage src={p.avatar} alt={p.displayName} />}
                      <AvatarFallback className="bg-muted text-foreground text-xs font-bold">
                        {getInitials(p.displayName)}
                      </AvatarFallback>
                    </Avatar>

                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <p className="text-sm font-bold text-foreground truncate">
                          {p.displayName}
                          {isMe ? " (You)" : ""}
                        </p>
                        {p.isPro && <Crown className="w-3 h-3 text-amber-500 shrink-0" />}
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        {isFinished
                          ? formatTimeTaken(p.timeTakenSec)
                          : p.status === "started"
                            ? "In progress..."
                            : "In lobby"}
                      </p>
                    </div>
                  </div>

                  <div className="text-right shrink-0">
                    {isFinished ? (
                      <>
                        <p className="text-sm font-black text-foreground tabular-nums">
                          {p.score}/{p.total ?? session.questionCount}
                        </p>
                        <p className="text-[10px] font-semibold text-muted-foreground">
                          {p.accuracy ?? 0}%
                        </p>
                      </>
                    ) : (
                      <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-1 rounded-lg bg-muted text-muted-foreground">
                        Playing
                      </span>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Bottom Actions */}
      <div className="space-y-2.5">
        {submitResult && onReviewAnswers && (
          <button
            type="button"
            onClick={onReviewAnswers}
            className="w-full py-3.5 rounded-2xl border border-border bg-card hover:bg-muted text-foreground font-bold text-sm flex items-center justify-center gap-2 cursor-pointer"
          >
            <BookOpen className="w-4 h-4 text-primary" />
            Review Answers
          </button>
        )}
        <button
          type="button"
          onClick={onDone}
          className="w-full py-3.5 rounded-2xl bg-primary text-primary-foreground font-bold text-sm flex items-center justify-center gap-2 shadow-lg shadow-primary/20 cursor-pointer"
        >
          <Home className="w-4 h-4" />
          Back to Dashboard
        </button>
      </div>
    </div>
  )
}
