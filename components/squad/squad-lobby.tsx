"use client"

import { useState, useEffect, useCallback, useRef } from "react"
import type { User as FirebaseUser } from "firebase/auth"
import { doc, onSnapshot } from "firebase/firestore"
import {
  AlertCircle,
  ArrowLeft,
  Clock,
  Crown,
  Loader2,
  Play,
  Share2,
  Trash2,
  UserMinus,
  Users,
  WifiOff,
} from "lucide-react"
import { toast } from "react-toastify"
import { db } from "@/lib/firebase"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import {
  readCachedSquadStart,
  squadFetch,
  writeCachedSquadStart,
  type SquadApiError,
} from "@/lib/squad-client"
import {
  formatDateTimeInZone,
  getBrowserTimezone,
} from "@/lib/squad-timezones"
import {
  getSquadExamDisplayLabel,
  type SquadSessionPublic,
  type SquadStartResponse,
} from "@/lib/squad-types"
import { SquadShareSheet } from "./squad-share-sheet"

interface SquadLobbyProps {
  user: FirebaseUser
  initialSession: SquadSessionPublic
  onBack: () => void
  onExamStarted: (session: SquadSessionPublic, startData: SquadStartResponse) => void
  onViewResults: (session: SquadSessionPublic) => void
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return "S"
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase()
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000))
  const hours = Math.floor(totalSec / 3600)
  const mins = Math.floor((totalSec % 3600) / 60)
  const secs = totalSec % 60
  if (hours > 0) {
    return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`
}

export function SquadLobby({
  user,
  initialSession,
  onBack,
  onExamStarted,
  onViewResults,
}: SquadLobbyProps) {
  const [session, setSession] = useState<SquadSessionPublic>(initialSession)
  const [serverOffsetMs, setServerOffsetMs] = useState<number>(() => {
    const srv = Date.parse(initialSession.serverNow)
    return Number.isFinite(srv) ? srv - Date.now() : 0
  })
  const [nowTick, setNowTick] = useState<number>(() => Date.now())
  const [showShare, setShowShare] = useState(false)
  const [starting, setStarting] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [removingUid, setRemovingUid] = useState<string | null>(null)
  const [isOffline, setIsOffline] = useState(false)

  const autoStartedRef = useRef(false)
  const viewerTz = getBrowserTimezone()

  useEffect(() => {
    const syncOnline = () => setIsOffline(!navigator.onLine)
    syncOnline()
    window.addEventListener("online", syncOnline)
    window.addEventListener("offline", syncOnline)
    return () => {
      window.removeEventListener("online", syncOnline)
      window.removeEventListener("offline", syncOnline)
    }
  }, [])

  const refreshSession = useCallback(async () => {
    if (typeof navigator !== "undefined" && !navigator.onLine) return
    try {
      const res = await squadFetch<{ session: SquadSessionPublic }>(
        `/api/squad/session?id=${encodeURIComponent(initialSession.id)}`,
        user
      )
      setSession(res.session)
      const srv = Date.parse(res.session.serverNow)
      if (Number.isFinite(srv)) {
        setServerOffsetMs(srv - Date.now())
      }
      if (res.session.myParticipant?.status === "submitted") {
        onViewResults(res.session)
      }
    } catch (err) {
      console.warn("Lobby refresh skipped:", err)
    }
  }, [initialSession.id, user, onViewResults])

  // Section 9 Cost Guard: Attach ONLY ONE real-time listener on squadSessions/{sessionId}
  // Never attach per-participant listeners.
  useEffect(() => {
    if (!initialSession.id) return
    const sessionDocRef = doc(db, "squadSessions", initialSession.id)
    let firstSnapshot = true
    const unsub = onSnapshot(
      sessionDocRef,
      (snap) => {
        if (!snap.exists()) return
        const d = snap.data()
        setSession((prev) => ({
          ...prev,
          status: (d.status as SquadSessionPublic["status"]) || prev.status,
          participantCount:
            typeof d.participantCount === "number"
              ? d.participantCount
              : prev.participantCount,
          isFull:
            typeof d.participantCount === "number"
              ? d.participantCount >= prev.maxParticipants
              : prev.isFull,
        }))
        if (!firstSnapshot) {
          void refreshSession()
        }
        firstSnapshot = false
      },
      (err) => {
        console.warn("Session listener fallback to polling:", err)
      }
    )
    return () => unsub()
  }, [initialSession.id, refreshSession])

  // Section 9 Cost Guard: Poll participants every 8s while visible and active
  useEffect(() => {
    void refreshSession()
    const id = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return
      if (session.status === "cancelled" || session.status === "ended") return
      void refreshSession()
    }, 8000)
    return () => clearInterval(id)
  }, [refreshSession, session.status])

  // 1-second UI tick synced with serverOffsetMs
  useEffect(() => {
    const id = setInterval(() => setNowTick(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])

  const serverNowMs = nowTick + serverOffsetMs
  const startAtMs = Date.parse(session.startAt)
  const remainingToStartMs = Math.max(0, startAtMs - serverNowMs)
  const isReadyToStart =
    session.status !== "cancelled" &&
    session.status !== "ended" &&
    session.myParticipant?.status !== "removed" &&
    remainingToStartMs <= 0

  const handleStartExam = useCallback(async () => {
    if (starting) return
    setStarting(true)
    try {
      // Section 9 Cost Guard: Reuse cached question set on reload
      const cached = readCachedSquadStart(session.id)
      if (cached && cached.questions.length > 0) {
        onExamStarted(session, cached)
        return
      }

      const startData = await squadFetch<SquadStartResponse>(
        "/api/squad/start",
        user,
        {
          method: "POST",
          body: { sessionId: session.id },
        }
      )
      writeCachedSquadStart(session.id, startData)
      onExamStarted(session, startData)
    } catch (err) {
      const apiErr = err as SquadApiError
      if (apiErr.code === "ALREADY_SUBMITTED") {
        onViewResults(session)
        return
      }
      if (apiErr.code === "TOO_EARLY") {
        autoStartedRef.current = false
        return
      }
      toast.error(apiErr.message || "Could not start exam.")
      autoStartedRef.current = false
    } finally {
      setStarting(false)
    }
  }, [starting, session, user, onExamStarted, onViewResults])

  // Auto-enter exam when server countdown reaches 0 (everyone begins together)
  useEffect(() => {
    if (isReadyToStart && !autoStartedRef.current && !isOffline) {
      autoStartedRef.current = true
      void handleStartExam()
    }
  }, [isReadyToStart, isOffline, handleStartExam])

  const handleCancelSession = async () => {
    if (!confirm("Cancel this Squad Study session for everyone?")) return
    setCancelling(true)
    try {
      await squadFetch("/api/squad/cancel", user, {
        method: "POST",
        body: { sessionId: session.id },
      })
      toast.success("Session cancelled.")
      setSession((prev) => ({ ...prev, status: "cancelled" }))
    } catch (err) {
      const apiErr = err as SquadApiError
      toast.error(apiErr.message || "Could not cancel session.")
    } finally {
      setCancelling(false)
    }
  }

  const handleRemoveParticipant = async (targetUid: string, targetName: string) => {
    if (!confirm(`Remove ${targetName} from this squad?`)) return
    setRemovingUid(targetUid)
    try {
      await squadFetch("/api/squad/remove-participant", user, {
        method: "POST",
        body: { sessionId: session.id, targetUid },
      })
      toast.success(`${targetName} removed.`)
      await refreshSession()
    } catch (err) {
      const apiErr = err as SquadApiError
      toast.error(apiErr.message || "Could not remove participant.")
    } finally {
      setRemovingUid(null)
    }
  }

  const participants = session.participants || []
  const openSlots = Math.max(0, session.maxParticipants - participants.length)

  if (session.status === "cancelled" || session.myParticipant?.status === "removed") {
    return (
      <div className="min-h-full flex flex-col items-center justify-center px-6 text-center max-w-md mx-auto">
        <div className="glass rounded-3xl p-6 border border-border space-y-4 w-full">
          <div className="w-14 h-14 rounded-2xl bg-destructive/12 text-destructive flex items-center justify-center mx-auto">
            <AlertCircle className="w-7 h-7" />
          </div>
          <h2 className="text-xl font-bold text-foreground">
            {session.status === "cancelled" ? "Session Cancelled" : "Removed from Squad"}
          </h2>
          <p className="text-sm text-muted-foreground">
            {session.status === "cancelled"
              ? "The host cancelled this Squad Study session."
              : "You were removed from this lobby by the host."}
          </p>
          <button
            type="button"
            onClick={onBack}
            className="w-full py-3.5 rounded-2xl bg-primary text-primary-foreground font-bold text-sm cursor-pointer"
          >
            Back Home
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-full flex flex-col pb-12">
      {/* Header */}
      <div className="sticky top-0 z-30 bg-background/95 backdrop-blur-xl border-b border-border/60">
        <div className="flex items-center justify-between gap-3 px-5 pt-10 lg:pt-5 pb-4 max-w-xl mx-auto w-full">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onBack}
              aria-label="Leave lobby"
              className="w-10 h-10 rounded-xl glass flex items-center justify-center shrink-0 cursor-pointer"
            >
              <ArrowLeft className="w-5 h-5 text-muted-foreground" />
            </button>
            <div className="min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-widest text-primary">
                Squad Lobby • {session.shortCode}
              </p>
              <h1 className="text-base font-bold text-foreground truncate">
                {getSquadExamDisplayLabel(session.examType)} •{" "}
                {session.subjectLabels.length > 1
                  ? `${session.subjectLabels.length} Subjects`
                  : session.subjectLabels[0]}
              </h1>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowShare(true)}
            className="px-3 py-2 rounded-xl bg-primary/12 border border-primary/25 text-primary text-xs font-bold flex items-center gap-1.5 shrink-0 cursor-pointer"
          >
            <Share2 className="w-3.5 h-3.5" />
            Share
          </button>
        </div>
      </div>

      <div className="flex-1 px-5 pt-5 max-w-xl mx-auto w-full space-y-5">
        {isOffline && (
          <div className="rounded-2xl bg-amber-500/15 border border-amber-500/30 px-4 py-3 text-xs font-semibold text-amber-700 dark:text-amber-300 flex items-center gap-2">
            <WifiOff className="w-4 h-4 shrink-0" />
            You&apos;re offline. Reconnect to start the squad exam.
          </div>
        )}

        {/* Big Countdown Card */}
        <div className="glass rounded-3xl p-6 border border-border text-center space-y-3">
          <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-muted-foreground">
            {isReadyToStart ? "Exam Live Now" : "Starts In"}
          </p>
          <div className="text-5xl font-black tracking-tight font-mono text-primary tabular-nums">
            {isReadyToStart ? "00:00" : formatCountdown(remainingToStartMs)}
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              <Clock className="w-3.5 h-3.5 text-primary" />
              {formatDateTimeInZone(new Date(session.startAt), viewerTz)}
            </span>
            {viewerTz !== session.hostTimezone && (
              <span className="opacity-80">
                ({formatDateTimeInZone(new Date(session.startAt), session.hostTimezone)})
              </span>
            )}
          </div>

          <div className="pt-1 flex items-center justify-center gap-2 flex-wrap text-[11px] font-semibold">
            <span className="px-2.5 py-1 rounded-full bg-muted text-foreground">
              {session.questionCount} Qs
            </span>
            <span className="px-2.5 py-1 rounded-full bg-muted text-foreground">
              {session.durationMin} mins
            </span>
            <span className="px-2.5 py-1 rounded-full bg-primary/12 text-primary">
              {session.participantCount} of {session.maxParticipants} joined
            </span>
          </div>

          {isReadyToStart && (
            <button
              type="button"
              disabled={starting || isOffline}
              onClick={handleStartExam}
              className="mt-2 w-full py-3.5 rounded-2xl bg-primary text-primary-foreground font-bold text-sm flex items-center justify-center gap-2 shadow-lg shadow-primary/25 active:scale-[0.98] cursor-pointer disabled:opacity-60"
            >
              {starting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Loading Questions...
                </>
              ) : (
                <>
                  <Play className="w-4 h-4 fill-current" />
                  Start Exam Now
                </>
              )}
            </button>
          )}
        </div>

        {/* Participants & Empty Slots */}
        <div className="glass rounded-3xl p-5 border border-border space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-primary" />
              <h2 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Squad Roster
              </h2>
            </div>
            <span className="text-xs font-bold text-foreground">
              {participants.length} of {session.maxParticipants}
            </span>
          </div>

          {/* Avatar Strip including empty slot circles */}
          <div className="flex items-center gap-2.5 flex-wrap">
            {participants.map((p) => (
              <div key={p.uid} className="relative">
                <Avatar className="w-11 h-11 border-2 border-primary/40">
                  {p.avatar && <AvatarImage src={p.avatar} alt={p.displayName} />}
                  <AvatarFallback className="bg-primary/15 text-primary text-xs font-bold">
                    {getInitials(p.displayName)}
                  </AvatarFallback>
                </Avatar>
                {p.isHost && (
                  <span className="absolute -bottom-1 -right-1 w-4 h-4 rounded-full bg-primary text-primary-foreground flex items-center justify-center border border-background">
                    <Crown className="w-2.5 h-2.5" />
                  </span>
                )}
              </div>
            ))}
            {Array.from({ length: openSlots }).map((_, i) => (
              <div
                key={`slot-${i}`}
                title="Open slot"
                className="w-11 h-11 rounded-full border-2 border-dashed border-muted-foreground/30 flex items-center justify-center text-[10px] font-bold text-muted-foreground/50"
              >
                +
              </div>
            ))}
          </div>

          {/* Participant Rows */}
          <div className="divide-y divide-border/50">
            {participants.map((p) => (
              <div
                key={p.uid}
                className="py-2.5 flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <Avatar className="w-8 h-8">
                    {p.avatar && <AvatarImage src={p.avatar} alt={p.displayName} />}
                    <AvatarFallback className="bg-muted text-foreground text-[11px] font-bold">
                      {getInitials(p.displayName)}
                    </AvatarFallback>
                  </Avatar>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <p className="text-sm font-semibold text-foreground truncate">
                        {p.displayName}
                        {p.uid === user.uid ? " (You)" : ""}
                      </p>
                      {p.isHost && (
                        <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-primary/15 text-primary shrink-0">
                          Host
                        </span>
                      )}
                      {p.isPro && (
                        <Crown className="w-3 h-3 text-amber-500 shrink-0" />
                      )}
                    </div>
                    {p.school && (
                      <p className="text-[11px] text-muted-foreground truncate">
                        {p.school}
                      </p>
                    )}
                  </div>
                </div>

                {session.isHost &&
                  !p.isHost &&
                  session.status === "scheduled" && (
                    <button
                      type="button"
                      disabled={removingUid === p.uid}
                      onClick={() => handleRemoveParticipant(p.uid, p.displayName)}
                      aria-label={`Remove ${p.displayName}`}
                      className="p-2 rounded-xl text-destructive hover:bg-destructive/10 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {removingUid === p.uid ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <UserMinus className="w-4 h-4" />
                      )}
                    </button>
                  )}
              </div>
            ))}
          </div>
        </div>

        {/* Host Controls */}
        {session.isHost && session.status !== "ended" && (
          <button
            type="button"
            disabled={cancelling}
            onClick={handleCancelSession}
            className="w-full py-3 rounded-2xl border border-destructive/30 bg-destructive/10 hover:bg-destructive/15 text-destructive font-bold text-xs uppercase tracking-wider flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
          >
            {cancelling ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Trash2 className="w-4 h-4" />
            )}
            Cancel Session
          </button>
        )}
      </div>

      {showShare && (
        <SquadShareSheet
          session={session}
          isModal
          onClose={() => setShowShare(false)}
        />
      )}
    </div>
  )
}
