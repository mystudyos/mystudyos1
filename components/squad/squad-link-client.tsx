"use client"

import { useState, useEffect, useCallback } from "react"
import dynamic from "next/dynamic"
import { useRouter } from "next/navigation"
import { onAuthStateChanged, type User as FirebaseUser } from "firebase/auth"
import {
  AlertCircle,
  Clock,
  Crown,
  Loader2,
  LogIn,
  Share2,
  Users,
  WifiOff,
} from "lucide-react"
import { toast } from "react-toastify"
import { auth } from "@/lib/firebase"
import { clearCache } from "@/lib/cache"
import {
  setPendingSquadCode,
  squadFetch,
  type SquadApiError,
} from "@/lib/squad-client"
import {
  formatDateTimeInZone,
  getBrowserTimezone,
} from "@/lib/squad-timezones"
import {
  getSquadExamDisplayLabel,
  SQUAD_STUDY_ENABLED,
  type SquadSessionPublic,
  type SquadStartResponse,
  type SquadSubmitResponse,
} from "@/lib/squad-types"
import type { SquadRematchPreset } from "./squad-host-wizard"

const AuthView = dynamic(() =>
  import("@/components/auth-view").then((m) => m.AuthView)
)
const SquadLobby = dynamic(() =>
  import("./squad-lobby").then((m) => m.SquadLobby)
)
const SquadExam = dynamic(() =>
  import("./squad-exam").then((m) => m.SquadExam)
)
const SquadResults = dynamic(() =>
  import("./squad-results").then((m) => m.SquadResults)
)
const SquadHostWizard = dynamic(() =>
  import("./squad-host-wizard").then((m) => m.SquadHostWizard)
)
const SquadShareSheet = dynamic(() =>
  import("./squad-share-sheet").then((m) => m.SquadShareSheet)
)
const ReviewQuizView = dynamic(() =>
  import("@/components/review-quiz-view").then((m) => m.ReviewQuizView)
)

interface SquadLinkClientProps {
  code: string
  initialSession: SquadSessionPublic | null
}

type Stage = "landing" | "auth" | "lobby" | "exam" | "results" | "review" | "rematch"

export function SquadLinkClient({ code, initialSession }: SquadLinkClientProps) {
  const router = useRouter()
  const [user, setUser] = useState<FirebaseUser | null>(null)
  const [authReady, setAuthReady] = useState(false)
  const [session, setSession] = useState<SquadSessionPublic | null>(initialSession)
  const [loading, setLoading] = useState(!initialSession)
  const [joining, setJoining] = useState(false)
  const [stage, setStage] = useState<Stage>("landing")
  const [startData, setStartData] = useState<SquadStartResponse | null>(null)
  const [submitResult, setSubmitResult] = useState<SquadSubmitResponse | null>(null)
  const [rematchPreset, setRematchPreset] = useState<SquadRematchPreset | null>(null)
  const [showShare, setShowShare] = useState(false)
  const [isOffline, setIsOffline] = useState(false)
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

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser)
      setAuthReady(true)
    })
    return () => unsub()
  }, [])

  const fetchSession = useCallback(
    async (activeUser: FirebaseUser | null) => {
      setLoading(true)
      try {
        const res = await squadFetch<{ session: SquadSessionPublic }>(
          `/api/squad/session?code=${encodeURIComponent(code)}`,
          activeUser,
          { requireAuth: false }
        )
        setSession(res.session)
        if (activeUser && res.session.isJoined) {
          if (res.session.myParticipant?.status === "submitted") {
            setStage("results")
          } else {
            setStage("lobby")
          }
        }
      } catch {
        setSession(null)
      } finally {
        setLoading(false)
      }
    },
    [code]
  )

  useEffect(() => {
    if (!authReady) return
    void fetchSession(user)
  }, [authReady, user, fetchSession])

  const handleJoin = async () => {
    if (!user) {
      setPendingSquadCode(code)
      setStage("auth")
      return
    }
    setJoining(true)
    try {
      const res = await squadFetch<{ session: SquadSessionPublic }>(
        "/api/squad/join",
        user,
        {
          method: "POST",
          body: { code },
        }
      )
      setPendingSquadCode(null)
      setSession(res.session)
      setStage("lobby")
    } catch (err) {
      const apiErr = err as SquadApiError
      toast.error(apiErr.message || "Could not join squad.")
      await fetchSession(user)
    } finally {
      setJoining(false)
    }
  }

  const scrollShellClass =
    "h-dvh w-full overflow-y-auto overflow-x-hidden overscroll-y-contain"
  const touchScrollStyle = { WebkitOverflowScrolling: "touch" as const }

  if (!SQUAD_STUDY_ENABLED) {
    return (
      <div className={`${scrollShellClass} mesh-bg`} style={touchScrollStyle}>
        <div className="min-h-full flex items-center justify-center p-5">
          <div className="max-w-sm w-full glass rounded-3xl p-6 border border-border text-center space-y-4">
            <h1 className="text-xl font-bold text-foreground">Squad Study Unavailable</h1>
            <button
              type="button"
              onClick={() => router.push("/")}
              className="w-full py-3.5 rounded-2xl bg-primary text-primary-foreground font-bold text-sm cursor-pointer"
            >
              Join StudyOS
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (stage === "auth") {
    return (
      <div className={`${scrollShellClass} bg-white`} style={touchScrollStyle}>
        <AuthView
          initialMode="signin"
          onBackToLanding={() => setStage("landing")}
          onShowLegal={(type) => {
            if (type === "privacy") router.push("/privacy")
            else router.push("/terms")
          }}
          onLogin={() => {
            setStage("landing")
          }}
        />
      </div>
    )
  }

  if (stage === "lobby" && user && session) {
    return (
      <div className={`${scrollShellClass} mesh-bg`} style={touchScrollStyle}>
        <SquadLobby
          user={user}
          initialSession={session}
          onBack={() => router.push("/")}
          onExamStarted={(updatedSession, data) => {
            setSession(updatedSession)
            setStartData(data)
            setStage("exam")
          }}
          onViewResults={(updatedSession) => {
            setSession(updatedSession)
            setStage("results")
          }}
        />
      </div>
    )
  }

  if (stage === "exam" && user && session && startData) {
    return (
      <div className={`${scrollShellClass} mesh-bg`} style={touchScrollStyle}>
        <SquadExam
          user={user}
          session={session}
          startData={startData}
          onSubmitted={(res) => {
            setSubmitResult(res)
            clearCache(`userStats_${user.uid}`)
            setStage("results")
          }}
        />
      </div>
    )
  }

  if (stage === "review" && submitResult && session) {
    return (
      <div className={`${scrollShellClass} mesh-bg`} style={touchScrollStyle}>
        <ReviewQuizView
          quizTitle={`Squad • ${getSquadExamDisplayLabel(session.examType)}`}
          questions={submitResult.reviewQuestions}
          userAnswers={submitResult.answers}
          onBack={() => setStage("results")}
        />
      </div>
    )
  }

  if (stage === "results" && user && session) {
    return (
      <div className={`${scrollShellClass} mesh-bg`} style={touchScrollStyle}>
        <SquadResults
          user={user}
          session={session}
          submitResult={submitResult}
          onReviewAnswers={submitResult ? () => setStage("review") : undefined}
          onHostRematch={(preset) => {
            setRematchPreset(preset)
            setStage("rematch")
          }}
          onDone={() => router.push("/")}
        />
      </div>
    )
  }

  if (stage === "rematch" && user) {
    return (
      <div className={`${scrollShellClass} mesh-bg`} style={touchScrollStyle}>
        <SquadHostWizard
          user={user}
          defaultCategory={rematchPreset?.level || "SSS"}
          initialPreset={rematchPreset}
          onBack={() => setStage("results")}
          onGoToPro={() => router.push("/")}
          onOpenLobby={(nextSession) => {
            router.push(`/s/${nextSession.shortCode}`)
          }}
        />
      </div>
    )
  }

  // Loading Skeleton
  if (loading) {
    return (
      <div className={`${scrollShellClass} mesh-bg`} style={touchScrollStyle}>
        <div className="min-h-full flex items-center justify-center p-5">
          <div className="max-w-md w-full glass rounded-3xl p-6 border border-border space-y-4">
            <div className="h-6 w-32 rounded-lg bg-muted animate-pulse" />
            <div className="h-8 w-56 rounded-lg bg-muted animate-pulse" />
            <div className="h-20 rounded-2xl bg-muted/60 animate-pulse" />
            <div className="h-12 rounded-2xl bg-muted animate-pulse" />
          </div>
        </div>
      </div>
    )
  }

  // Expired / Not Found / Cancelled / Full states
  if (!session || session.isExpired || session.status === "cancelled") {
    const title =
      session?.status === "cancelled" ? "Session Cancelled" : "This session has ended"
    const subtitle =
      session?.status === "cancelled"
        ? "The host cancelled this Squad Study invite."
        : "This invite link is no longer open for new players."
    return (
      <div className={`${scrollShellClass} mesh-bg`} style={touchScrollStyle}>
        <div className="min-h-full flex items-center justify-center p-5">
          <div className="max-w-sm w-full glass rounded-3xl p-6 border border-border text-center space-y-4">
            <div className="w-14 h-14 rounded-2xl bg-amber-500/15 text-amber-500 flex items-center justify-center mx-auto">
              <AlertCircle className="w-7 h-7" />
            </div>
            <h1 className="text-xl font-bold text-foreground">{title}</h1>
            <p className="text-sm text-muted-foreground">{subtitle}</p>
            <button
              type="button"
              onClick={() => router.push("/")}
              className="w-full py-3.5 rounded-2xl bg-primary text-primary-foreground font-bold text-sm shadow-lg shadow-primary/20 cursor-pointer"
            >
              Join StudyOS
            </button>
          </div>
        </div>
      </div>
    )
  }

  const slotsLeft = Math.max(0, session.maxParticipants - session.participantCount)

  return (
    <div className={`${scrollShellClass} mesh-bg`} style={touchScrollStyle}>
      <div className="min-h-full flex items-center justify-center p-4 sm:p-6">
        <div className="max-w-md w-full glass rounded-3xl p-6 border border-border shadow-xl space-y-5">
        {isOffline && (
          <div className="rounded-xl bg-amber-500/15 border border-amber-500/30 px-3 py-2 text-xs font-semibold text-amber-700 dark:text-amber-300 flex items-center gap-2">
            <WifiOff className="w-4 h-4 shrink-0" />
            Offline — reconnect to join
          </div>
        )}

        <div className="flex items-start justify-between gap-3">
          <div>
            <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-primary">
              <Users className="w-3.5 h-3.5" />
              StudyOS Squad Study
            </span>
            <h1 className="text-xl font-extrabold text-foreground mt-1 leading-tight">
              {getSquadExamDisplayLabel(session.examType)} •{" "}
              {session.subjectLabels.length > 1
                ? `${session.subjectLabels.length} Subjects`
                : session.subjectLabels[0]}
            </h1>
          </div>
          <button
            type="button"
            onClick={() => setShowShare(true)}
            aria-label="Share squad link"
            className="w-9 h-9 rounded-xl glass border border-border flex items-center justify-center text-muted-foreground hover:text-foreground shrink-0 cursor-pointer"
          >
            <Share2 className="w-4 h-4" />
          </button>
        </div>

        {/* Host + Open Slots */}
        <div className="rounded-2xl bg-muted/50 border border-border p-4 space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">Hosted by</span>
            <span className="font-bold text-foreground inline-flex items-center gap-1.5">
              {session.hostName}
              {session.hostIsPro && (
                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 text-[10px] font-bold">
                  <Crown className="w-2.5 h-2.5" />
                  Pro
                </span>
              )}
            </span>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">Subjects</span>
            <span className="font-semibold text-foreground text-right">
              {session.subjectLabels.join(", ")}
            </span>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">Format</span>
            <span className="font-semibold text-foreground">
              {session.questionCount} Qs • {session.durationMin} mins
            </span>
          </div>

          <div className="flex items-start justify-between gap-2">
            <span className="text-muted-foreground inline-flex items-center gap-1 shrink-0">
              <Clock className="w-3.5 h-3.5 text-primary" />
              Starts
            </span>
            <div className="text-right">
              <p className="font-bold text-foreground">
                {formatDateTimeInZone(new Date(session.startAt), viewerTz)}
              </p>
              {viewerTz !== session.hostTimezone && (
                <p className="text-[10px] text-muted-foreground">
                  Host: {formatDateTimeInZone(new Date(session.startAt), session.hostTimezone)}
                </p>
              )}
            </div>
          </div>

          <div className="pt-1 flex items-center justify-between border-t border-border/60">
            <span className="text-muted-foreground">Slots</span>
            <span
              className={`font-bold ${
                slotsLeft > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"
              }`}
            >
              {slotsLeft > 0
                ? `${slotsLeft} ${slotsLeft === 1 ? "slot" : "slots"} left`
                : "Squad full"}
            </span>
          </div>
        </div>

        {/* Join CTA */}
        {session.isFull && !session.isJoined ? (
          <div className="space-y-2.5 text-center">
            <p className="text-xs font-semibold text-destructive">
              Squad full ({session.maxParticipants} of {session.maxParticipants})
            </p>
            <button
              type="button"
              onClick={() => router.push("/")}
              className="w-full py-3.5 rounded-2xl bg-primary text-primary-foreground font-bold text-sm cursor-pointer"
            >
              Join StudyOS
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={joining || isOffline}
            onClick={handleJoin}
            className="w-full py-3.5 rounded-2xl bg-primary text-primary-foreground font-bold text-sm flex items-center justify-center gap-2 shadow-lg shadow-primary/25 active:scale-[0.98] cursor-pointer disabled:opacity-50"
          >
            {joining ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Joining...
              </>
            ) : !user ? (
              <>
                <LogIn className="w-4 h-4" />
                Sign In to Join
              </>
            ) : (
              "Join Squad"
            )}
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
    </div>
  )
}
