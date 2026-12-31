"use client"

import { useState, useEffect, useMemo } from "react"
import { sendEmailVerification, type User as FirebaseUser } from "firebase/auth"
import {
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  Clock,
  Crown,
  Globe,
  Loader2,
  Mail,
  Minus,
  Plus,
  Search,
  Users,
  Zap,
} from "lucide-react"
import { toast } from "react-toastify"
import { SUBJECTS, type SubjectKey } from "@/lib/question-types"
import {
  getSSSObjectiveSubjectsForExam,
  getSSSSubjectByKey,
  type SSSExamType,
  type SSSSubjectKey,
} from "@/lib/sss-config"
import {
  clearSquadUsageCache,
  fetchSquadUsageCached,
  squadFetch,
  type SquadApiError,
} from "@/lib/squad-client"
import {
  AFRICAN_TIMEZONES,
  DEFAULT_HOST_TIMEZONE,
  formatSchedulePreview,
  getBrowserTimezone,
  utcToZonedInputs,
  zonedDateTimeToUtc,
} from "@/lib/squad-timezones"
import {
  getSquadExamDisplayLabel,
  SQUAD_MAX_SIZE,
  SQUAD_MIN_SIZE,
  type SquadCreatePayload,
  type SquadExamType,
  type SquadLevel,
  type SquadSessionPublic,
  type SquadUsageSummary,
} from "@/lib/squad-types"
import { SquadShareSheet } from "./squad-share-sheet"

const SUGGESTED_TIMES = [
  { label: "15m", value: 15 },
  { label: "30m", value: 30 },
  { label: "45m", value: 45 },
  { label: "60m", value: 60 },
  { label: "90m", value: 90 },
  { label: "120m", value: 120 },
]

const SIZE_PRESETS = [
  { label: "1v1", size: 2, note: "+1 friend" },
  { label: "1v2", size: 3, note: "+2 friends" },
  { label: "1v3", size: 4, note: "+3 friends" },
]

const SSS_EXAM_TABS: { type: SSSExamType; label: string; note: string }[] = [
  { type: "wassce", label: "WAEC", note: "1 subject" },
  { type: "neco", label: "NECO", note: "1 subject" },
  { type: "utme", label: "JAMB", note: "4 subjects" },
]

export interface SquadRematchPreset {
  level: SquadLevel
  examType: SquadExamType
  subjects: string[]
  squadSize: number
  questionCount: number
  durationMin: number
  hostTimezone: string
}

interface SquadHostWizardProps {
  user: FirebaseUser
  defaultCategory: "JSS" | "SSS"
  initialPreset?: SquadRematchPreset | null
  onBack: () => void
  onGoToPro: () => void
  onOpenLobby: (session: SquadSessionPublic) => void
}

export function SquadHostWizard({
  user,
  defaultCategory,
  initialPreset,
  onBack,
  onGoToPro,
  onOpenLobby,
}: SquadHostWizardProps) {
  const [usage, setUsage] = useState<SquadUsageSummary | null>(null)
  const [loadingUsage, setLoadingUsage] = useState(true)
  const [sendingVerify, setSendingVerify] = useState(false)
  const [checkingVerify, setCheckingVerify] = useState(false)
  const [useAltEmailMode, setUseAltEmailMode] = useState(false)
  const [altEmailInput, setAltEmailInput] = useState("")
  const [altCodeSentTo, setAltCodeSentTo] = useState<string | null>(null)
  const [altOtpInput, setAltOtpInput] = useState("")
  const [sendingAltOtp, setSendingAltOtp] = useState(false)
  const [confirmingAltOtp, setConfirmingAltOtp] = useState(false)
  const [serverOffsetMs, setServerOffsetMs] = useState(0)
  const [nowTick, setNowTick] = useState(() => Date.now())

  const scopedPreset =
    initialPreset && initialPreset.level === defaultCategory ? initialPreset : null

  const [step, setStep] = useState<1 | 2 | 3 | 4 | 5>(1)
  const [level, setLevel] = useState<SquadLevel>(defaultCategory)
  const [examType, setExamType] = useState<SquadExamType>(
    scopedPreset?.examType || (defaultCategory === "JSS" ? "bece" : "wassce")
  )
  const [selectedSubjects, setSelectedSubjects] = useState<string[]>(
    scopedPreset?.subjects || []
  )
  const [squadSize, setSquadSize] = useState<number>(scopedPreset?.squadSize || 2)
  const [customSizeMode, setCustomSizeMode] = useState(
    Boolean(scopedPreset && scopedPreset.squadSize > 4)
  )
  const [questionCount, setQuestionCount] = useState<number>(
    scopedPreset?.questionCount || (defaultCategory === "JSS" ? 25 : 20)
  )
  const [durationInput, setDurationInput] = useState<string>(
    String(scopedPreset?.durationMin || (defaultCategory === "JSS" ? 25 : 20))
  )

  const [startInOneMinute, setStartInOneMinute] = useState(true)
  const [hostTimezone, setHostTimezone] = useState<string>(
    initialPreset?.hostTimezone || DEFAULT_HOST_TIMEZONE
  )
  const [tzSearch, setTzSearch] = useState("")
  const [showTzDropdown, setShowTzDropdown] = useState(false)

  const defaultFuture = useMemo(() => {
    const d = new Date(Date.now() + 15 * 60_000)
    return utcToZonedInputs(d, hostTimezone)
  }, [hostTimezone])

  const [startDate, setStartDate] = useState<string>(defaultFuture.date)
  const [startTime, setStartTime] = useState<string>(defaultFuture.time)
  const [creating, setCreating] = useState(false)
  const [createdSession, setCreatedSession] = useState<SquadSessionPublic | null>(null)

  const viewerTz = useMemo(() => getBrowserTimezone(), [])

  const loadUsage = async (force = false) => {
    setLoadingUsage(true)
    try {
      const data = await fetchSquadUsageCached(user, force)
      setUsage(data)
      const srv = Date.parse(data.serverNow)
      if (Number.isFinite(srv)) {
        setServerOffsetMs(srv - Date.now())
      }
    } catch (err) {
      console.error(err)
      toast.error("Could not check host quota.")
    } finally {
      setLoadingUsage(false)
    }
  }

  useEffect(() => {
    if (!usage || usage.isPro || usage.freeHostsRemaining > 0 || !usage.freeCycleResetAt) return
    const resetMs = Date.parse(usage.freeCycleResetAt)
    if (!Number.isFinite(resetMs)) return
    let reloaded = false
    const id = setInterval(() => {
      const now = Date.now()
      setNowTick(now)
      if (!reloaded && now + serverOffsetMs >= resetMs) {
        reloaded = true
        clearSquadUsageCache(user.uid)
        void loadUsage(true)
      }
    }, 1000)
    return () => clearInterval(id)
  }, [usage?.isPro, usage?.freeHostsRemaining, usage?.freeCycleResetAt, serverOffsetMs, user.uid])

  useEffect(() => {
    if (level !== defaultCategory) {
      handleLevelChange(defaultCategory)
    }
  }, [defaultCategory])

  useEffect(() => {
    loadUsage(false)
  }, [user.uid])

  const questionCountOptions = level === "JSS" ? [25, 50, 100] : [20, 40, 60]

  const parsedDuration = /^\d+$/.test(durationInput.trim())
    ? Number.parseInt(durationInput.trim(), 10)
    : Number.NaN
  const isDurationValid =
    Number.isInteger(parsedDuration) && parsedDuration >= 1 && parsedDuration <= 130

  const handleLevelChange = (nextLevel: SquadLevel) => {
    setLevel(nextLevel)
    if (nextLevel === "JSS") {
      setExamType("bece")
      setQuestionCount(25)
      setDurationInput("25")
    } else {
      setExamType("wassce")
      setQuestionCount(20)
      setDurationInput("20")
    }
    setSelectedSubjects([])
  }

  const handleSssExamChange = (nextExam: SSSExamType) => {
    setExamType(nextExam)
    setSelectedSubjects([])
  }

  const toggleSubject = (key: string) => {
    if (examType === "utme") {
      setSelectedSubjects((prev) => {
        if (prev.includes(key)) return prev.filter((k) => k !== key)
        if (prev.length >= 4) return prev
        return [...prev, key]
      })
    } else {
      setSelectedSubjects([key])
    }
  }

  const requiredSubjectCount = examType === "utme" ? 4 : 1
  const canProceedStep2 = selectedSubjects.length === requiredSubjectCount

  const previewUtcDate = useMemo(() => {
    if (startInOneMinute) return new Date(Date.now() + 60_000)
    return zonedDateTimeToUtc(startDate, startTime, hostTimezone)
  }, [startInOneMinute, startDate, startTime, hostTimezone])

  const filteredTimezones = useMemo(() => {
    const q = tzSearch.trim().toLowerCase()
    if (!q) return AFRICAN_TIMEZONES
    return AFRICAN_TIMEZONES.filter(
      (tz) =>
        tz.city.toLowerCase().includes(q) ||
        tz.country.toLowerCase().includes(q) ||
        tz.abbr.toLowerCase().includes(q) ||
        tz.iana.toLowerCase().includes(q)
    )
  }, [tzSearch])

  const selectedSubjectLabels = useMemo(() => {
    if (level === "JSS") {
      return selectedSubjects.map(
        (k) => SUBJECTS.find((s) => s.key === (k as SubjectKey))?.name || k
      )
    }
    return selectedSubjects.map((k) => getSSSSubjectByKey(k as SSSSubjectKey).shortName)
  }, [level, selectedSubjects])

  const handleSendVerifyEmail = async () => {
    setSendingVerify(true)
    try {
      await sendEmailVerification(user)
      toast.success("Verification link sent. Check your inbox.")
    } catch (err: any) {
      toast.error(err?.message || "Could not send verification email.")
    } finally {
      setSendingVerify(false)
    }
  }

  const handleCheckVerified = async () => {
    setCheckingVerify(true)
    try {
      await user.reload()
      await user.getIdToken(true)
      clearSquadUsageCache(user.uid)
      await loadUsage(true)
    } catch {
      toast.error("Could not refresh verification status.")
    } finally {
      setCheckingVerify(false)
    }
  }

  const handleSendAltOtp = async () => {
    const email = altEmailInput.trim()
    if (!email || !email.includes("@")) {
      toast.error("Enter a valid real email address.")
      return
    }
    setSendingAltOtp(true)
    try {
      const res = await squadFetch<{ success: boolean; sentTo: string }>(
        "/api/squad/verify-alt-email/send",
        user,
        {
          method: "POST",
          body: { email },
        }
      )
      setAltCodeSentTo(res.sentTo)
      setAltOtpInput("")
      toast.success("6-digit code sent, check spam!")
    } catch (err) {
      const apiErr = err as SquadApiError
      toast.error(apiErr.message || "Could not send verification code.")
    } finally {
      setSendingAltOtp(false)
    }
  }

  const handleConfirmAltOtp = async () => {
    const code = altOtpInput.replace(/\D/g, "").trim()
    if (code.length !== 6) {
      toast.error("Enter the 6-digit code from your email.")
      return
    }
    setConfirmingAltOtp(true)
    try {
      await squadFetch<{ success: boolean; verifiedEmail: string }>(
        "/api/squad/verify-alt-email/confirm",
        user,
        {
          method: "POST",
          body: { code },
        }
      )
      toast.success("Email verified! You can now host Squad Study.")
      clearSquadUsageCache(user.uid)
      await loadUsage(true)
    } catch (err) {
      const apiErr = err as SquadApiError
      toast.error(apiErr.message || "Incorrect or expired code.")
    } finally {
      setConfirmingAltOtp(false)
    }
  }

  const handleCreate = async () => {
    if (!isDurationValid) {
      toast.error("Duration must be between 1 and 130 mins.")
      return
    }
    if (!startInOneMinute && !previewUtcDate) {
      toast.error("Pick a valid date and time.")
      return
    }

    setCreating(true)
    try {
      const payload: SquadCreatePayload = {
        level,
        examType,
        subjects: selectedSubjects,
        squadSize,
        questionCount,
        durationMin: parsedDuration,
        hostTimezone,
        startInOneMinute,
        ...(startInOneMinute ? {} : { startDate, startTime }),
      }

      const res = await squadFetch<{
        session: SquadSessionPublic
        shortCode: string
      }>("/api/squad/create", user, {
        method: "POST",
        body: payload,
      })

      clearSquadUsageCache(user.uid)
      setCreatedSession(res.session)
      toast.success("Squad created!")
    } catch (err) {
      const apiErr = err as SquadApiError
      if (apiErr.code === "FREE_LIMIT_REACHED") {
        clearSquadUsageCache(user.uid)
        await loadUsage(true)
      }
      toast.error(apiErr.message || "Could not create squad.")
    } finally {
      setCreating(false)
    }
  }

  if (createdSession) {
    return (
      <SquadShareSheet
        session={createdSession}
        onEnterLobby={() => onOpenLobby(createdSession)}
        onClose={onBack}
      />
    )
  }

  if (loadingUsage) {
    return (
      <div className="min-h-full px-5 pt-12 pb-10 max-w-xl mx-auto space-y-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-muted animate-pulse" />
          <div className="h-6 w-40 rounded-lg bg-muted animate-pulse" />
        </div>
        <div className="h-32 rounded-2xl bg-muted/60 animate-pulse" />
        <div className="h-44 rounded-2xl bg-muted/60 animate-pulse" />
      </div>
    )
  }

  // Gate 1: Out of free hosts -> Upgrade screen with live 24h reset countdown & Pro price
  if (usage && !usage.isPro && usage.freeHostsRemaining <= 0) {
    const isSSS = defaultCategory === "SSS"
    const resetMs = usage.freeCycleResetAt ? Date.parse(usage.freeCycleResetAt) : Number.NaN
    const remainingMs = Number.isFinite(resetMs)
      ? Math.max(0, resetMs - (nowTick + serverOffsetMs))
      : 0
    const totalSec = Math.ceil(remainingMs / 1000)
    const hh = String(Math.floor(totalSec / 3600)).padStart(2, "0")
    const mm = String(Math.floor((totalSec % 3600) / 60)).padStart(2, "0")
    const ss = String(totalSec % 60).padStart(2, "0")

    return (
      <div className="min-h-full flex flex-col px-5 pt-12 lg:pt-6 pb-10 max-w-md mx-auto justify-center text-center">
        <div className="glass rounded-3xl p-6 border border-border space-y-5">
          <div className="w-16 h-16 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center mx-auto">
            <Crown className="w-8 h-8 text-amber-500" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-xl font-bold text-foreground">Free Hosts Used</h2>
            <p className="text-sm text-muted-foreground leading-relaxed">
              You&apos;ve used all {usage.freeHostLimit || 3} free hosts. Go Pro for unlimited hosting!
            </p>
            {remainingMs > 0 && (
              <div className="inline-flex items-center gap-1.5 mt-2 px-3 py-1 rounded-full bg-amber-500/12 border border-amber-500/25 text-amber-600 dark:text-amber-400 text-xs font-bold font-mono tabular-nums">
                <Clock className="w-3.5 h-3.5" />
                Resets in {hh}:{mm}:{ss}
              </div>
            )}
          </div>
          <div className="rounded-2xl bg-primary/10 border border-primary/20 p-4">
            <p className="text-2xl font-black text-foreground">
              {isSSS ? "₦1,000" : "₦500"}
              <span className="text-xs font-semibold text-muted-foreground ml-1">
                {isSSS ? "/ 3 months" : "/ 2 months"}
              </span>
            </p>
            <p className="text-xs text-muted-foreground mt-1">
              Unlimited hosting • Join friends’ links free
            </p>
          </div>
          <button
            type="button"
            onClick={onGoToPro}
            className="w-full py-3.5 rounded-2xl bg-primary text-primary-foreground font-bold text-sm flex items-center justify-center gap-2 shadow-lg shadow-primary/20 active:scale-[0.98] transition-all cursor-pointer"
          >
            <Crown className="w-4 h-4" />
            Go Pro
          </button>
          <button
            type="button"
            onClick={onBack}
            className="w-full py-2.5 text-xs font-bold uppercase tracking-wider text-muted-foreground hover:text-foreground cursor-pointer"
          >
            Back Home
          </button>
        </div>
      </div>
    )
  }

  // Gate 2: Email verification prompt before hosting (Admin/Google pass automatically;
  // legacy accounts with unreal/typo emails can verify using an alternative real email OTP)
  if (usage && !usage.emailVerified) {
    return (
      <div className="min-h-full flex flex-col px-5 pt-12 lg:pt-6 pb-10 max-w-md mx-auto justify-center text-center">
        <div className="glass rounded-3xl p-6 border border-border space-y-5">
          <div className="w-16 h-16 rounded-2xl bg-primary/15 border border-primary/25 flex items-center justify-center mx-auto">
            <Mail className="w-8 h-8 text-primary" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-xl font-bold text-foreground">Verify Email</h2>
            {!useAltEmailMode ? (
              <p className="text-sm text-muted-foreground leading-relaxed">
                Confirm <span className="font-semibold text-foreground">{user.email}</span> once to host sessions.
              </p>
            ) : (
              <p className="text-sm text-muted-foreground leading-relaxed">
                Enter an email you have access to so we can send your 6-digit code.
              </p>
            )}
          </div>

          {!useAltEmailMode ? (
            <div className="space-y-2.5">
              <button
                type="button"
                disabled={sendingVerify}
                onClick={handleSendVerifyEmail}
                className="w-full py-3.5 rounded-2xl bg-primary text-primary-foreground font-bold text-sm flex items-center justify-center gap-2 active:scale-[0.98] transition-all cursor-pointer disabled:opacity-60"
              >
                {sendingVerify ? <Loader2 className="w-4 h-4 animate-spin" /> : <Mail className="w-4 h-4" />}
                Send Verification Link
              </button>
              <button
                type="button"
                disabled={checkingVerify}
                onClick={handleCheckVerified}
                className="w-full py-3 rounded-2xl border border-border bg-background hover:bg-muted font-bold text-xs uppercase tracking-wider text-foreground flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
              >
                {checkingVerify && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                I&apos;ve Verified! Continue
              </button>
              <button
                type="button"
                onClick={() => setUseAltEmailMode(true)}
                className="w-full py-2.5 rounded-2xl bg-muted/60 hover:bg-muted text-xs font-semibold text-primary transition-colors cursor-pointer"
              >
                No inbox access? Use another email.
              </button>
              <button
                type="button"
                onClick={onBack}
                className="w-full py-2 text-xs font-bold uppercase tracking-wider text-muted-foreground hover:text-foreground cursor-pointer"
              >
                Back Home
              </button>
            </div>
          ) : (
            <div className="space-y-3 text-left">
              {!altCodeSentTo ? (
                <>
                  <input
                    type="email"
                    value={altEmailInput}
                    disabled={sendingAltOtp}
                    onChange={(e) => setAltEmailInput(e.target.value)}
                    placeholder="you@gmail.com"
                    className="w-full px-3.5 py-3 rounded-2xl bg-background border border-border text-sm text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/25"
                  />
                  <button
                    type="button"
                    disabled={sendingAltOtp || !altEmailInput.includes("@")}
                    onClick={handleSendAltOtp}
                    className="w-full py-3.5 rounded-2xl bg-primary text-primary-foreground font-bold text-sm flex items-center justify-center gap-2 active:scale-[0.98] transition-all cursor-pointer disabled:opacity-60"
                  >
                    {sendingAltOtp ? <Loader2 className="w-4 h-4 animate-spin" /> : <Mail className="w-4 h-4" />}
                    Send 6-Digit Code
                  </button>
                </>
              ) : (
                <>
                  <p className="text-xs text-muted-foreground text-center">
                    Code sent to <span className="font-semibold text-foreground">{altCodeSentTo}</span>
                  </p>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={altOtpInput}
                    disabled={confirmingAltOtp}
                    onChange={(e) => setAltOtpInput(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    placeholder="Enter 6-digit code"
                    className="w-full px-3.5 py-3 rounded-2xl bg-background border border-border text-center font-mono text-lg font-bold tracking-[0.35em] text-foreground placeholder:tracking-normal placeholder:font-sans placeholder:text-sm focus:outline-none focus:ring-2 focus:ring-primary/25"
                  />
                  <button
                    type="button"
                    disabled={confirmingAltOtp || altOtpInput.length !== 6}
                    onClick={handleConfirmAltOtp}
                    className="w-full py-3.5 rounded-2xl bg-primary text-primary-foreground font-bold text-sm flex items-center justify-center gap-2 active:scale-[0.98] transition-all cursor-pointer disabled:opacity-60"
                  >
                    {confirmingAltOtp && <Loader2 className="w-4 h-4 animate-spin" />}
                    Verify Code
                  </button>
                  <div className="flex items-center justify-between text-xs pt-0.5">
                    <button
                      type="button"
                      disabled={sendingAltOtp}
                      onClick={() => setAltCodeSentTo(null)}
                      className="text-muted-foreground hover:text-foreground font-semibold cursor-pointer"
                    >
                      Change email
                    </button>
                    <button
                      type="button"
                      disabled={sendingAltOtp}
                      onClick={handleSendAltOtp}
                      className="text-primary hover:underline font-semibold cursor-pointer disabled:opacity-50"
                    >
                      {sendingAltOtp ? "Sending..." : "Resend code"}
                    </button>
                  </div>
                </>
              )}

              <button
                type="button"
                onClick={() => {
                  setUseAltEmailMode(false)
                  setAltCodeSentTo(null)
                  setAltOtpInput("")
                }}
                className="w-full py-2 text-xs font-bold uppercase tracking-wider text-muted-foreground hover:text-foreground text-center cursor-pointer"
              >
                Use registered email instead
              </button>
            </div>
          )}
        </div>
      </div>
    )
  }

  const sssSubjects =
    level === "SSS" && examType !== "bece"
      ? getSSSObjectiveSubjectsForExam(examType)
      : []

  const stepTitles: Record<1 | 2 | 3 | 4 | 5, string> = {
    1: "Pick Level",
    2: examType === "utme" ? "Pick 4 Subjects" : "Pick Subject",
    3: "Squad Size",
    4: "Length & Time",
    5: "Schedule",
  }

  const activeTzOption =
    AFRICAN_TIMEZONES.find((t) => t.iana === hostTimezone) || AFRICAN_TIMEZONES[0]

  return (
    <div className="flex flex-col min-h-full pb-28">
      {/* Sticky Header + Progress Bar */}
      <div className="sticky top-0 z-30 bg-background/95 backdrop-blur-xl border-b border-border/60">
        <div className="px-5 pt-10 lg:pt-5 pb-4 max-w-xl mx-auto w-full space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => {
                  if (step === 1) onBack()
                  else setStep((s) => (s - 1) as 1 | 2 | 3 | 4 | 5)
                }}
                aria-label="Go back"
                className="w-10 h-10 rounded-xl glass flex items-center justify-center shrink-0 cursor-pointer"
              >
                <ArrowLeft className="w-5 h-5 text-muted-foreground" />
              </button>
              <div className="min-w-0">
                <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
                  Host Squad • Step {step} of 5
                </p>
                <h1 className="text-lg font-bold text-foreground truncate">
                  {stepTitles[step]}
                </h1>
              </div>
            </div>

            {usage && (
              <div className="shrink-0">
                {usage.isPro ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-600 dark:text-amber-400 text-[11px] font-bold">
                    <Crown className="w-3 h-3" />
                    Pro
                  </span>
                ) : (
                  <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-primary/12 border border-primary/25 text-primary text-[11px] font-bold">
                    {usage.freeHostsRemaining} free left
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
            <div
              className="h-full bg-primary rounded-full transition-all duration-300"
              style={{ width: `${(step / 5) * 100}%` }}
            />
          </div>
        </div>
      </div>

      {/* Step Content */}
      <div className="flex-1 px-5 pt-5 max-w-xl mx-auto w-full space-y-5">
        {/* STEP 1: LEVEL */}
        {step === 1 && (
          <div className="grid grid-cols-1 gap-3">
            {(
              [
                { key: "JSS", title: "JSS (BECE)", desc: "Junior Secondary" },
                { key: "SSS", title: "SSS (WAEC • NECO • JAMB)", desc: "Senior Secondary exams" },
              ] as const
            )
              .filter((opt) => opt.key === defaultCategory)
              .map((opt) => {
              const active = level === opt.key
              return (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => handleLevelChange(opt.key)}
                  className={`w-full p-5 rounded-2xl border text-left flex items-center justify-between gap-4 transition-all cursor-pointer ${
                    active
                      ? "border-primary bg-primary/10 ring-1 ring-primary"
                      : "glass border-border hover:border-primary/40"
                  }`}
                >
                  <div>
                    <p className="text-base font-bold text-foreground">{opt.title}</p>
                    <p className="text-xs text-muted-foreground mt-0.5">{opt.desc}</p>
                  </div>
                  <div
                    className={`w-6 h-6 rounded-full border flex items-center justify-center shrink-0 ${
                      active
                        ? "bg-primary border-primary text-primary-foreground"
                        : "border-muted-foreground/40"
                    }`}
                  >
                    {active && <Check className="w-3.5 h-3.5" strokeWidth={3} />}
                  </div>
                </button>
              )
            })}
          </div>
        )}

        {/* STEP 2: EXAM & SUBJECTS */}
        {step === 2 && (
          <div className="space-y-4">
            {level === "SSS" && (
              <div className="grid grid-cols-3 gap-2">
                {SSS_EXAM_TABS.map((tab) => {
                  const active = examType === tab.type
                  return (
                    <button
                      key={tab.type}
                      type="button"
                      onClick={() => handleSssExamChange(tab.type)}
                      className={`p-3 rounded-2xl border text-center transition-all cursor-pointer ${
                        active
                          ? "border-primary bg-primary/12 text-primary font-bold"
                          : "glass border-border text-foreground"
                      }`}
                    >
                      <div className="text-sm font-bold">{tab.label}</div>
                      <div className="text-[10px] text-muted-foreground mt-0.5">
                        {tab.note}
                      </div>
                    </button>
                  )
                })}
              </div>
            )}

            {examType === "utme" && (
              <div className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-primary/10 border border-primary/25 text-xs">
                <span className="font-medium text-foreground">Select exactly 4 subjects</span>
                <span className="font-bold text-primary">
                  {selectedSubjects.length} of 4
                </span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {level === "JSS"
                ? SUBJECTS.map((subj) => {
                    const isSelected = selectedSubjects.includes(subj.key)
                    return (
                      <button
                        key={subj.key}
                        type="button"
                        onClick={() => toggleSubject(subj.key)}
                        className={`p-3.5 rounded-2xl border text-left flex items-center justify-between gap-3 transition-all cursor-pointer ${
                          isSelected
                            ? "border-primary bg-primary/10 ring-1 ring-primary"
                            : "glass border-border hover:border-primary/40"
                        }`}
                      >
                        <span className="text-sm font-semibold text-foreground truncate">
                          {subj.name}
                        </span>
                        <div
                          className={`w-5 h-5 rounded-full border flex items-center justify-center shrink-0 ${
                            isSelected
                              ? "bg-primary border-primary text-primary-foreground"
                              : "border-muted-foreground/40"
                          }`}
                        >
                          {isSelected && <Check className="w-3 h-3" strokeWidth={3} />}
                        </div>
                      </button>
                    )
                  })
                : sssSubjects.map((subj) => {
                    const isSelected = selectedSubjects.includes(subj.key)
                    const blocked =
                      examType === "utme" && !isSelected && selectedSubjects.length >= 4
                    return (
                      <button
                        key={subj.key}
                        type="button"
                        disabled={blocked}
                        onClick={() => toggleSubject(subj.key)}
                        className={`p-3.5 rounded-2xl border text-left flex items-center justify-between gap-3 transition-all ${
                          isSelected
                            ? "border-primary bg-primary/10 ring-1 ring-primary cursor-pointer"
                            : blocked
                              ? "opacity-40 cursor-not-allowed glass border-border"
                              : "glass border-border hover:border-primary/40 cursor-pointer"
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className={`min-w-8 text-center ${subj.color} text-xs font-extrabold tracking-tight shrink-0`}>
                            {subj.letter}
                          </span>
                          <span className="text-sm font-semibold text-foreground truncate">
                            {subj.name}
                          </span>
                        </div>
                        <div
                          className={`w-5 h-5 rounded-full border flex items-center justify-center shrink-0 ${
                            isSelected
                              ? "bg-primary border-primary text-primary-foreground"
                              : "border-muted-foreground/40"
                          }`}
                        >
                          {isSelected && <Check className="w-3 h-3" strokeWidth={3} />}
                        </div>
                      </button>
                    )
                  })}
            </div>
          </div>
        )}

        {/* STEP 3: SQUAD SIZE */}
        {step === 3 && (
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-3">
              {SIZE_PRESETS.map((p) => {
                const active = !customSizeMode && squadSize === p.size
                return (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => {
                      setCustomSizeMode(false)
                      setSquadSize(p.size)
                    }}
                    className={`p-4 rounded-2xl border text-center transition-all cursor-pointer ${
                      active
                        ? "border-primary bg-primary/12 ring-1 ring-primary"
                        : "glass border-border hover:border-primary/40"
                    }`}
                  >
                    <p className="text-lg font-black text-foreground">{p.label}</p>
                    <p className="text-[11px] text-muted-foreground mt-0.5">{p.note}</p>
                  </button>
                )
              })}
            </div>

            <div
              className={`rounded-2xl border p-4 space-y-3 transition-all ${
                customSizeMode ? "border-primary bg-primary/8" : "glass border-border"
              }`}
            >
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-bold text-foreground">Custom Size</p>
                  <p className="text-[11px] text-muted-foreground">
                    Up to {SQUAD_MAX_SIZE} total (you included)
                  </p>
                </div>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setCustomSizeMode(true)
                      setSquadSize((s) => Math.max(SQUAD_MIN_SIZE, s - 1))
                    }}
                    disabled={squadSize <= SQUAD_MIN_SIZE}
                    aria-label="Decrease squad size"
                    className="w-9 h-9 rounded-xl border border-border bg-background flex items-center justify-center disabled:opacity-40 cursor-pointer"
                  >
                    <Minus className="w-4 h-4" />
                  </button>
                  <span className="w-8 text-center text-lg font-black text-foreground tabular-nums">
                    {squadSize}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setCustomSizeMode(true)
                      setSquadSize((s) => Math.min(SQUAD_MAX_SIZE, s + 1))
                    }}
                    disabled={squadSize >= SQUAD_MAX_SIZE}
                    aria-label="Increase squad size"
                    className="w-9 h-9 rounded-xl border border-border bg-background flex items-center justify-center disabled:opacity-40 cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </div>
              </div>
              <div className="flex items-center gap-1.5 text-xs text-primary font-semibold">
                <Users className="w-3.5 h-3.5" />
                You + {squadSize - 1} {squadSize - 1 === 1 ? "friend" : "friends"} ({squadSize} max)
              </div>
            </div>
          </div>
        )}

        {/* STEP 4: QUESTION COUNT & DURATION */}
        {step === 4 && (
          <div className="space-y-5">
            <div className="space-y-2.5">
              <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Questions
              </p>
              <div className="grid grid-cols-3 gap-2.5">
                {questionCountOptions.map((cnt) => {
                  const active = questionCount === cnt
                  return (
                    <button
                      key={cnt}
                      type="button"
                      onClick={() => {
                        setQuestionCount(cnt)
                        setDurationInput(String(cnt))
                      }}
                      className={`p-3.5 rounded-2xl border text-center transition-all cursor-pointer ${
                        active
                          ? "border-primary bg-primary/12 text-primary font-bold ring-1 ring-primary"
                          : "glass border-border text-foreground"
                      }`}
                    >
                      <p className="text-lg font-black">{cnt}</p>
                      <p className="text-[10px] text-muted-foreground">Questions</p>
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="space-y-2.5">
              <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Time Limit
              </p>
              <div className="grid grid-cols-3 gap-2.5">
                {SUGGESTED_TIMES.map((t) => {
                  const active = parsedDuration === t.value
                  return (
                    <button
                      key={t.value}
                      type="button"
                      onClick={() => setDurationInput(String(t.value))}
                      className={`py-3 rounded-2xl border text-sm font-bold transition-all cursor-pointer ${
                        active
                          ? "border-primary bg-primary/12 text-primary ring-1 ring-primary"
                          : "glass border-border text-foreground"
                      }`}
                    >
                      {t.label}
                    </button>
                  )
                })}
              </div>

              <div className="glass rounded-2xl p-4 border border-border flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs font-bold text-muted-foreground">
                  <Clock className="w-4 h-4 text-primary" />
                  Custom (1–130m)
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={1}
                    max={130}
                    inputMode="numeric"
                    value={durationInput}
                    onChange={(e) => setDurationInput(e.target.value)}
                    className={`w-20 px-2.5 py-1.5 rounded-xl bg-background border text-center text-sm font-bold focus:outline-none ${
                      isDurationValid
                        ? "border-border focus:border-primary"
                        : "border-red-500 text-red-500"
                    }`}
                  />
                  <span className="text-xs font-semibold text-muted-foreground">min</span>
                </div>
              </div>
              {!isDurationValid && (
                <p role="alert" className="text-xs font-medium text-red-500">
                  Enter a whole number between 1 and 130 mins.
                </p>
              )}
            </div>
          </div>
        )}

        {/* STEP 5: SCHEDULE & SUMMARY */}
        {step === 5 && (
          <div className="space-y-4">
            {/* Quick start toggle */}
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setStartInOneMinute(true)}
                className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer ${
                  startInOneMinute
                    ? "border-primary bg-primary/12 ring-1 ring-primary"
                    : "glass border-border"
                }`}
              >
                <div className="flex items-center gap-1.5 text-sm font-bold text-foreground">
                  <Zap className="w-4 h-4 text-primary" />
                  Start in 1 min
                </div>
                <p className="text-[11px] text-muted-foreground mt-0.5">Quick match</p>
              </button>

              <button
                type="button"
                onClick={() => setStartInOneMinute(false)}
                className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer ${
                  !startInOneMinute
                    ? "border-primary bg-primary/12 ring-1 ring-primary"
                    : "glass border-border"
                }`}
              >
                <div className="flex items-center gap-1.5 text-sm font-bold text-foreground">
                  <Calendar className="w-4 h-4 text-primary" />
                  Schedule
                </div>
                <p className="text-[11px] text-muted-foreground mt-0.5">Up to 7 days</p>
              </button>
            </div>

            {!startInOneMinute && (
              <div className="glass rounded-2xl p-4 border border-border space-y-3.5">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-muted-foreground mb-1">
                      Date
                    </label>
                    <input
                      type="date"
                      value={startDate}
                      onChange={(e) => setStartDate(e.target.value)}
                      className="w-full px-3 py-2.5 rounded-xl bg-background border border-border text-sm text-foreground"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-muted-foreground mb-1">
                      Time
                    </label>
                    <input
                      type="time"
                      value={startTime}
                      onChange={(e) => setStartTime(e.target.value)}
                      className="w-full px-3 py-2.5 rounded-xl bg-background border border-border text-sm text-foreground"
                    />
                  </div>
                </div>

                {/* Searchable African Timezone Picker */}
                <div className="relative">
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-muted-foreground mb-1">
                    Timezone
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowTzDropdown((prev) => !prev)}
                    className="w-full px-3 py-2.5 rounded-xl bg-background border border-border text-sm text-foreground flex items-center justify-between gap-2 cursor-pointer"
                  >
                    <span className="flex items-center gap-2 truncate">
                      <Globe className="w-4 h-4 text-primary shrink-0" />
                      <span className="truncate font-medium">
                        {activeTzOption.city} ({activeTzOption.abbr})
                      </span>
                    </span>
                    <span className="text-xs text-muted-foreground shrink-0">Change</span>
                  </button>

                  {showTzDropdown && (
                    <div className="mt-2 rounded-2xl bg-popover border border-border shadow-xl overflow-hidden z-40">
                      <div className="p-2 border-b border-border flex items-center gap-2">
                        <Search className="w-4 h-4 text-muted-foreground shrink-0" />
                        <input
                          type="text"
                          placeholder="Search city or country..."
                          value={tzSearch}
                          onChange={(e) => setTzSearch(e.target.value)}
                          className="w-full bg-transparent text-xs text-foreground focus:outline-none"
                        />
                      </div>
                      <div className="max-h-44 overflow-y-auto divide-y divide-border/40">
                        {filteredTimezones.map((tz) => (
                          <button
                            key={tz.iana}
                            type="button"
                            onClick={() => {
                              setHostTimezone(tz.iana)
                              setShowTzDropdown(false)
                              setTzSearch("")
                            }}
                            className={`w-full px-3.5 py-2.5 text-left text-xs flex items-center justify-between hover:bg-muted cursor-pointer ${
                              tz.iana === hostTimezone ? "bg-primary/10 text-primary font-bold" : "text-foreground"
                            }`}
                          >
                            <span>
                              {tz.city}, {tz.country}
                            </span>
                            <span className="text-[10px] text-muted-foreground font-semibold">
                              {tz.abbr}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Live Timezone Preview Line */}
            {previewUtcDate && (
              <div className="px-3.5 py-2.5 rounded-xl bg-primary/10 border border-primary/25 text-xs font-semibold text-primary flex items-center gap-2">
                <Clock className="w-4 h-4 shrink-0" />
                <span>
                  {formatSchedulePreview(previewUtcDate, hostTimezone, viewerTz)}
                </span>
              </div>
            )}

            {/* Compact Summary before Create */}
            <div className="glass rounded-2xl p-4 border border-border space-y-2 text-xs">
              <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                Summary
              </p>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">Exam</span>
                <span className="font-bold text-foreground">
                  {level} • {getSquadExamDisplayLabel(examType)}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">Subjects</span>
                <span className="font-bold text-foreground text-right">
                  {selectedSubjectLabels.join(", ")}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">Squad</span>
                <span className="font-bold text-foreground">{squadSize} students max</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">Format</span>
                <span className="font-bold text-foreground">
                  {questionCount} Qs • {parsedDuration || 0} min
                </span>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Action Bar */}
      <div className="fixed bottom-0 inset-x-0 z-30 bg-background/95 backdrop-blur-xl border-t border-border px-5 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))]">
        <div className="max-w-xl mx-auto">
          {step < 5 ? (
            <button
              type="button"
              disabled={
                (step === 2 && !canProceedStep2) ||
                (step === 4 && !isDurationValid)
              }
              onClick={() => setStep((s) => (s + 1) as 1 | 2 | 3 | 4 | 5)}
              className="w-full py-3.5 rounded-2xl bg-primary text-primary-foreground font-bold text-sm uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg shadow-primary/20 active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed transition-all cursor-pointer"
            >
              Next
              <ArrowRight className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="button"
              disabled={creating || !isDurationValid}
              onClick={handleCreate}
              className="w-full py-3.5 rounded-2xl bg-primary text-primary-foreground font-bold text-sm uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg shadow-primary/20 active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed transition-all cursor-pointer"
            >
              {creating ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Creating...
                </>
              ) : (
                "Create Squad"
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
