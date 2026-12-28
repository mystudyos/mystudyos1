"use client"

import { useState, useEffect, useRef } from "react"
import { createPortal } from "react-dom"
import { type User as FirebaseUser } from "firebase/auth"
import { 
  Users, 
  Search, 
  Mail, 
  School, 
  TrendingUp, 
  Target, 
  ArrowLeft, 
  ShieldCheck,
  Circle,
  FileText,
  Crown,
  Ban,
  RotateCcw,
  ChevronDown,
  CheckCircle2,
  XCircle,
  Loader2,
  Building2,
  Calendar,
  ArrowUp,
  Flame,
  Send,
  X
} from "lucide-react"

const toMillisSafe = toTimestampMillis

function formatJoinedDate(createdAt: any): string {
  const ms = toTimestampMillis(createdAt)
  if (!ms) return "Joined N/A"
  return `Joined ${new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`
}
import { fetchAllStudents, type UserStats, banUser, unbanUser, toTimestampMillis } from "@/lib/user-stats"
import { 
  fetchSafetyReports, 
  dismissSafetyReport, 
  unblockUserInChat, 
  type SafetyReport 
} from "@/lib/dm"
import { 
  ADMIN_EMAIL, 
  SUPPORT_HOST_EMAIL,
  BAN_MESSAGE_TEMPLATE, 
  UNCONFIRMED_SCHOOL_TEMPLATE, 
  WELCOME_MESSAGE_TEMPLATE, 
  CELEBRATION_MESSAGE_TEMPLATE, 
  PRO_APPRECIATION_TEMPLATE,
  MESSAGE_OPTIONS, 
  type MessageType 
} from "@/lib/constants"
import { fetchPendingSchools, approveSchool, rejectSchool, type SchoolDoc } from "@/lib/schools"
import { SquadAdminPanel } from "@/components/squad/squad-admin-panel"
import { toast } from "react-toastify"

interface AdminDashboardProps {
  user: FirebaseUser
  onBack: () => void
}

type StudentRecord = UserStats & { uid: string }

interface MailComposerState {
  student: StudentRecord
  subject: string
  body: string
}

export function AdminDashboard({ user, onBack }: AdminDashboardProps) {
  const [students, setStudents] = useState<StudentRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState("")
  const [openMailMenu, setOpenMailMenu] = useState<string | null>(null)
  const [mailComposer, setMailComposer] = useState<MailComposerState | null>(null)
  const [showProUsersModal, setShowProUsersModal] = useState(false)
  const [sendingMail, setSendingMail] = useState(false)
  const [banningUid, setBanningUid] = useState<string | null>(null)
  const mailMenuRef = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const [showScrollTop, setShowScrollTop] = useState(false)
  const [pendingSchools, setPendingSchools] = useState<SchoolDoc[]>([])
  const [loadingSchools, setLoadingSchools] = useState(true)
  const [processingSchool, setProcessingSchool] = useState<string | null>(null)
  const [safetyReports, setSafetyReports] = useState<SafetyReport[]>([])
  const [loadingReports, setLoadingReports] = useState(true)

  useEffect(() => {
    const handleScroll = () => {
      const windowScroll = window.scrollY || document.documentElement.scrollTop
      const parentScroll = containerRef.current?.parentElement?.scrollTop || 0
      const selfScroll = containerRef.current?.scrollTop || 0
      const currentScroll = Math.max(windowScroll, parentScroll, selfScroll)
      setShowScrollTop(currentScroll > 150)
    }

    window.addEventListener("scroll", handleScroll, { passive: true })
    const parent = containerRef.current?.parentElement
    if (parent) {
      parent.addEventListener("scroll", handleScroll, { passive: true })
    }

    return () => {
      window.removeEventListener("scroll", handleScroll)
      if (parent) {
        parent.removeEventListener("scroll", handleScroll)
      }
    }
  }, [])

  const handleScrollToTop = () => {
    if (containerRef.current?.parentElement) {
      containerRef.current.parentElement.scrollTo({ top: 0, behavior: "smooth" })
    }
    window.scrollTo({ top: 0, behavior: "smooth" })
    if (containerRef.current) {
      containerRef.current.scrollTo({ top: 0, behavior: "smooth" })
    }
  }

  useEffect(() => {
    if (!showProUsersModal) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowProUsersModal(false)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [showProUsersModal])

  const loadData = async () => {
    setLoading(true)
    try {
      const data = await fetchAllStudents()
      setStudents(data)
    } catch (err) {
      console.error(err)
      toast.error("Failed to load student data")
    } finally {
      setLoading(false)
    }
  }

  const loadSchools = async () => {
    setLoadingSchools(true)
    try {
      const schools = await fetchPendingSchools()
      setPendingSchools(schools)
    } catch (err) {
      console.error(err)
    } finally {
      setLoadingSchools(false)
    }
  }

  const loadReports = async () => {
    setLoadingReports(true)
    try {
      const reports = await fetchSafetyReports()
      setSafetyReports(reports)
    } catch (err) {
      console.error(err)
    } finally {
      setLoadingReports(false)
    }
  }

  useEffect(() => {
    loadData()
    loadSchools()
    loadReports()
  }, [])

  // Close mail menu when clicking outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (mailMenuRef.current && !mailMenuRef.current.contains(e.target as Node)) {
        setOpenMailMenu(null)
      }
    }
    document.addEventListener("mousedown", handleClickOutside)
    return () => document.removeEventListener("mousedown", handleClickOutside)
  }, [])

  const dispatchStudentEmail = async (to: string, subject: string, body: string) => {
    const idToken = await user.getIdToken()
    const res = await fetch("/api/send-email", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ to, subject, text: body }),
    })

    const rawText = await res.text().catch(() => "")
    let data: { error?: string; message?: string } = {}
    if (rawText) {
      try {
        data = JSON.parse(rawText)
      } catch {
        data = {}
      }
    }
    if (!res.ok) {
      throw new Error(data?.error || data?.message || `Failed to send email (HTTP ${res.status})`)
    }
    return data
  }

  const openTemplateComposer = (type: MessageType, student: StudentRecord) => {
    if (!student.email) {
      toast.error("This student has no registered email address.")
      return
    }

    const name = student.displayName || "Student"
    let template: { subject: string; body: string }

    switch (type) {
      case "unconfirmed_school":
        template = UNCONFIRMED_SCHOOL_TEMPLATE(name, student.email)
        break
      case "welcome":
        template = WELCOME_MESSAGE_TEMPLATE(name)
        break
      case "celebration":
        template = CELEBRATION_MESSAGE_TEMPLATE(name)
        break
      case "pro_appreciation":
        template = PRO_APPRECIATION_TEMPLATE(name)
        break
    }

    setMailComposer({
      student,
      subject: template.subject,
      body: template.body,
    })
  }

  const handleConfirmSendMail = async () => {
    if (!mailComposer) return
    const to = mailComposer.student.email?.trim()
    const subject = mailComposer.subject.trim()
    const body = mailComposer.body.trim()

    if (!to) {
      toast.error("Student email address is missing.")
      return
    }
    if (!subject || !body) {
      toast.error("Subject and message cannot be empty.")
      return
    }

    setSendingMail(true)
    try {
      await dispatchStudentEmail(to, subject, body)
      toast.success("Email Sent")
      setMailComposer(null)
    } catch (err) {
      console.error(err)
      const message = err instanceof Error ? err.message : "Failed to send email"
      toast.error(message)
    } finally {
      setSendingMail(false)
    }
  }

  const handleBan = async (student: StudentRecord) => {
    if (!confirm(`Are you sure you want to ban ${student.displayName || student.email}?`)) return
    
    setBanningUid(student.uid)
    try {
      await banUser(student.uid, "Inaccurate School Affiliation")

      const rawBody = BAN_MESSAGE_TEMPLATE.replace("[Student Name]", student.displayName || "Student")
      const cleanBody = rawBody.replace(/^Subject:[^\r\n]*\r?\n+/i, "").trim()

      if (student.email) {
        try {
          await dispatchStudentEmail(
            student.email,
            "Important Account Action: StudyOS Access Suspended",
            cleanBody
          )
          toast.success(`User banned and suspension email sent via ${SUPPORT_HOST_EMAIL}`)
        } catch (mailErr) {
          console.error(mailErr)
          const mailMessage = mailErr instanceof Error ? mailErr.message : "Mail delivery failed"
          toast.warning(`User banned, but suspension email failed: ${mailMessage}`)
        }
      } else {
        toast.success("User banned (no email address on file)")
      }
      
      loadData() // refresh list
    } catch (err) {
      console.error(err)
      toast.error("Failed to ban user")
    } finally {
      setBanningUid(null)
    }
  }

  const handleUnban = async (student: StudentRecord) => {
    if (!confirm(`Are you sure you want to unban ${student.displayName || student.email}?`)) return
    
    try {
      await unbanUser(student.uid)
      toast.success("User unbanned successfully")
      loadData() // refresh list
    } catch (err) {
      console.error(err)
      toast.error("Failed to unban user")
    }
  }

  const handleUnblock = async (chatId: string, reportId: string) => {
    if (!confirm("Are you sure you want to unblock this DM chat session?")) return
    try {
      await unblockUserInChat(chatId)
      await dismissSafetyReport(reportId)
      toast.success("User unblocked and report dismissed")
      loadReports()
    } catch (err) {
      console.error(err)
      toast.error("Failed to unblock user")
    }
  }

  const handleDismissReport = async (reportId: string) => {
    if (!confirm("Dismiss this report without unblocking?")) return
    try {
      await dismissSafetyReport(reportId)
      toast.success("Report dismissed")
      loadReports()
    } catch (err) {
      console.error(err)
      toast.error("Failed to dismiss report")
    }
  }

  const filteredStudents = students
    .filter(s => 
      s.displayName?.toLowerCase().includes(search.toLowerCase()) ||
      s.email?.toLowerCase().includes(search.toLowerCase()) ||
      s.school?.toLowerCase().includes(search.toLowerCase())
    )
    .sort((a, b) => {
      const bJoined = toMillisSafe(b.createdAt)
      const aJoined = toMillisSafe(a.createdAt)
      if (bJoined !== aJoined) return bJoined - aJoined
      return toMillisSafe(b.updatedAt) - toMillisSafe(a.updatedAt)
    })

  const nowMs = Date.now()
  const DAY_MS = 86_400_000
  const WEEK_MS = 7 * DAY_MS
  const MONTH_MS = 30 * DAY_MS

  // Active students in the last 7 days (completed an exam or active session in last 7 days)
  const active7dStudents = students.filter(s => {
    const quizMs = toMillisSafe(s.lastQuizDate)
    const activityMs = Math.max(quizMs, toMillisSafe(s.lastSeen), toMillisSafe(s.updatedAt))
    return quizMs >= nowMs - WEEK_MS || (activityMs >= nowMs - WEEK_MS && (s.quizzesTaken || 0) > 0)
  })

  // Practice exams completed in the last 7 days
  const exams7d = active7dStudents.reduce((sum, s) => {
    const joinedMs = toMillisSafe(s.createdAt)
    const totalQuizzes = s.quizzesTaken || 0
    if (joinedMs >= nowMs - WEEK_MS) {
      return sum + totalQuizzes
    }
    const recentEstimate = Math.min(totalQuizzes, Math.max(1, s.currentStreak || 1))
    return sum + recentEstimate
  }, 0)

  // North Star Metric: Weekly practice exams completed per active student (last 7 days)
  const weeklyExamsPerActiveNum = active7dStudents.length > 0
    ? exams7d / active7dStudents.length
    : 0

  // Baseline comparison: prior 30-day cohort (or prior 7–30d window if platform < 60d old)
  const priorMonthStudents = students.filter(s => {
    const joinedMs = toMillisSafe(s.createdAt)
    const quizMs = toMillisSafe(s.lastQuizDate)
    const activityMs = Math.max(quizMs, toMillisSafe(s.lastSeen), toMillisSafe(s.updatedAt), joinedMs)
    return (joinedMs > 0 && joinedMs < nowMs - MONTH_MS && (s.quizzesTaken || 0) > 0) ||
      (activityMs >= nowMs - 2 * MONTH_MS && activityMs < nowMs - MONTH_MS && (s.quizzesTaken || 0) > 0)
  })

  const fallbackPriorCohort = priorMonthStudents.length > 0
    ? priorMonthStudents
    : students.filter(s => {
        const joinedMs = toMillisSafe(s.createdAt)
        const quizMs = toMillisSafe(s.lastQuizDate)
        return ((joinedMs > 0 && joinedMs < nowMs - WEEK_MS) || (quizMs > 0 && quizMs < nowMs - WEEK_MS)) && (s.quizzesTaken || 0) > 0
      })

  const priorWeeklyRate = fallbackPriorCohort.length > 0
    ? fallbackPriorCohort.reduce((sum, s) => {
        const joinedMs = toMillisSafe(s.createdAt) || (nowMs - MONTH_MS)
        const weeksActive = Math.max(1, Math.ceil((nowMs - joinedMs) / WEEK_MS))
        return sum + ((s.quizzesTaken || 0) / weeksActive)
      }, 0) / fallbackPriorCohort.length
    : 0

  const momGrowth = priorWeeklyRate > 0 && weeklyExamsPerActiveNum > 0
    ? Math.round(((weeklyExamsPerActiveNum - priorWeeklyRate) / priorWeeklyRate) * 100)
    : 0

  // Weekly & Monthly Streaks
  const weeklyStreaks = students.filter(s => {
    const quizMs = toMillisSafe(s.lastQuizDate)
    const activityMs = Math.max(quizMs, toMillisSafe(s.updatedAt))
    return (s.currentStreak || 0) >= 7 || ((s.currentStreak || 0) >= 1 && activityMs >= nowMs - WEEK_MS)
  }).length

  const monthlyStreaks = students.filter(s => {
    const quizMs = toMillisSafe(s.lastQuizDate)
    const activityMs = Math.max(quizMs, toMillisSafe(s.updatedAt))
    return (s.currentStreak || 0) >= 30 || ((s.currentStreak || 0) >= 1 && (activityMs >= nowMs - MONTH_MS || (s.currentStreak || 0) > 0))
  }).length

  const proStudents = students
    .filter((s) => s.isPro)
    .sort((a, b) => {
      const bAct = toMillisSafe((b as any).proActivatedAt) || toMillisSafe(b.updatedAt) || toMillisSafe(b.createdAt)
      const aAct = toMillisSafe((a as any).proActivatedAt) || toMillisSafe(a.updatedAt) || toMillisSafe(a.createdAt)
      return bAct - aAct
    })

  const stats = {
    total: students.length,
    active: students.filter(s => s.lastSeen && (nowMs - toMillisSafe(s.lastSeen)) < 300000).length,
    pro: proStudents.length,
    momGrowth,
    weeklyStreaks,
    monthlyStreaks,
  }

  if (user.email !== ADMIN_EMAIL) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen text-center p-6">
        <ShieldCheck className="w-16 h-16 text-destructive mb-4" />
        <h1 className="text-2xl font-bold">Access Denied</h1>
        <p className="text-muted-foreground mt-2">This area is reserved for the platform administrator.</p>
        <button onClick={onBack} className="mt-6 px-6 py-2 bg-primary rounded-xl text-primary-foreground">Go Back</button>
      </div>
    )
  }

  return (
    <div ref={containerRef} className="flex flex-col min-h-screen bg-background pb-12 relative">
      {/* Compact Sticky Header + Search */}
      <div className="sticky top-0 z-30 bg-background/95 backdrop-blur-md border-b border-border/80 px-5 pt-6 pb-4">
        <div className="flex items-center justify-between gap-3 mb-3.5">
          <div className="flex items-center gap-3 min-w-0">
            <button onClick={onBack} className="p-2.5 rounded-2xl bg-card border border-border/80 hover:bg-muted text-foreground transition-all active:scale-95 shadow-xs cursor-pointer shrink-0">
              <ArrowLeft className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <h1 className="text-lg sm:text-xl font-black tracking-tight text-foreground truncate">Admin Center</h1>
              <p className="text-[10px] uppercase tracking-[0.2em] text-muted-foreground font-black opacity-80 truncate">System Management</p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0 px-3 py-1.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/20">
            <Circle className="w-2 h-2 fill-emerald-500 text-emerald-500 animate-pulse" />
            <span className="text-[10px] font-black text-emerald-600 dark:text-emerald-400 uppercase tracking-widest">Live</span>
          </div>
        </div>

        {/* Search */}
        <div className="relative">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <input 
            type="text"
            placeholder="Search name, email, or school..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-10 pr-4 py-2.5 rounded-2xl bg-card border border-border/80 text-foreground placeholder:text-muted-foreground text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 shadow-xs transition-colors"
          />
        </div>
      </div>

      <div className="px-5 py-5 space-y-6">
        {/* Quick Stats & Growth Metrics */}
        <div className="space-y-3">
          <div className="grid grid-cols-3 gap-3">
            <div className="bg-card text-card-foreground rounded-2xl p-3 border border-border/80 shadow-xs">
              <div className="flex items-center gap-2 mb-1">
                <Users className="w-3.5 h-3.5 text-muted-foreground" />
                <span className="text-base font-bold text-foreground">{stats.total}</span>
              </div>
              <div className="text-[9px] text-muted-foreground font-bold uppercase tracking-tight truncate">Students</div>
            </div>
            <div className="bg-card text-card-foreground rounded-2xl p-3 border border-border/80 shadow-xs">
              <div className="flex items-center gap-2 mb-1">
                <Circle className="w-3.5 h-3.5 text-emerald-500 fill-emerald-500/20" />
                <span className="text-base font-bold text-foreground">{stats.active}</span>
              </div>
              <div className="text-[9px] text-muted-foreground font-bold uppercase tracking-tight truncate">Online</div>
            </div>
            <button
              type="button"
              onClick={() => setShowProUsersModal(true)}
              aria-label="View Pro subscribers list"
              className="bg-card text-card-foreground rounded-2xl p-3 border border-border/80 hover:border-amber-500/50 hover:bg-amber-500/5 active:scale-[0.98] shadow-xs text-left transition-all cursor-pointer"
            >
              <div className="flex items-center gap-2 mb-1">
                <Crown className="w-3.5 h-3.5 text-amber-500" />
                <span className="text-base font-bold text-foreground">{stats.pro}</span>
              </div>
              <div className="text-[9px] text-muted-foreground font-bold uppercase tracking-tight truncate">Pro</div>
            </button>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="bg-card text-card-foreground rounded-2xl p-3 border border-border/80 shadow-xs">
              <div className="flex items-center gap-2 mb-1">
                <TrendingUp className="w-3.5 h-3.5 text-emerald-500" />
                <span className="text-base font-bold text-foreground">{stats.momGrowth}%</span>
              </div>
              <div className="text-[9px] text-muted-foreground font-bold uppercase tracking-tight truncate">MoM Growth</div>
            </div>

            <div className="bg-card text-card-foreground rounded-2xl p-3 border border-border/80 shadow-xs">
              <div className="flex items-center gap-2 mb-1">
                <Flame className="w-3.5 h-3.5 text-orange-500" />
                <span className="text-base font-bold text-foreground">{stats.weeklyStreaks}</span>
              </div>
              <div className="text-[9px] text-muted-foreground font-bold uppercase tracking-tight truncate">Weekly Streaks</div>
            </div>

            <div className="bg-card text-card-foreground rounded-2xl p-3 border border-border/80 shadow-xs">
              <div className="flex items-center gap-2 mb-1">
                <Calendar className="w-3.5 h-3.5 text-primary" />
                <span className="text-base font-bold text-foreground">{stats.monthlyStreaks}</span>
              </div>
              <div className="text-[9px] text-muted-foreground font-bold uppercase tracking-tight truncate">Monthly Streaks</div>
            </div>
          </div>
        </div>

        {/* Squad Study Admin Overview (Section 10 — Additions only) */}
        <SquadAdminPanel user={user} />

        {/* School Management Section */}
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <h2 className="text-xs font-bold uppercase tracking-widest text-muted-foreground ml-1">School Submissions</h2>
            {pendingSchools.length > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-500/30 text-[9px] font-black text-amber-600 dark:text-amber-400 uppercase tracking-wider">
                {pendingSchools.length} Pending
              </span>
            )}
          </div>

          {loadingSchools ? (
            <div className="bg-card text-card-foreground rounded-2xl p-4 border border-border/80 flex items-center gap-3 shadow-xs">
              <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
              <span className="text-sm text-muted-foreground">Loading submissions...</span>
            </div>
          ) : pendingSchools.length === 0 ? (
            <div className="bg-card rounded-2xl p-5 border border-dashed border-border/80 text-center">
              <Building2 className="w-8 h-8 text-muted-foreground/40 mx-auto mb-2" />
              <p className="text-sm text-muted-foreground">No pending school submissions.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {pendingSchools.map((s) => (
                <div key={s.slug} className="bg-card text-card-foreground rounded-2xl p-4 border border-amber-500/20 flex items-center gap-4 shadow-xs">
                  <div className="w-10 h-10 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center shrink-0">
                    <School className="w-5 h-5 text-amber-600 dark:text-amber-400" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <h3 className="text-sm font-bold text-foreground truncate">{s.name}</h3>
                    <p className="text-xs truncate text-muted-foreground">
                      Submitted by: {s.submittedBy || "Unknown"}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={async () => {
                        setProcessingSchool(s.slug)
                        try {
                          await approveSchool(s.slug)
                          toast.success(`"${s.name}" approved!`)
                          loadSchools()
                        } catch (err) {
                          toast.error("Failed to approve school")
                        } finally {
                          setProcessingSchool(null)
                        }
                      }}
                      disabled={processingSchool === s.slug}
                      className="p-2 rounded-xl bg-emerald-500/10 border border-emerald-500/20 hover:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 transition-all active:scale-95 disabled:opacity-50 cursor-pointer"
                      title="Approve"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                    </button>
                    <button
                      onClick={async () => {
                        if (!confirm(`Reject "${s.name}"? This will delete the submission.`)) return
                        setProcessingSchool(s.slug)
                        try {
                          await rejectSchool(s.slug)
                          toast.success(`"${s.name}" rejected`)
                          loadSchools()
                        } catch (err) {
                          toast.error("Failed to reject school")
                        } finally {
                          setProcessingSchool(null)
                        }
                      }}
                      disabled={processingSchool === s.slug}
                      className="p-2 rounded-xl bg-destructive/10 border border-destructive/20 hover:bg-destructive/20 transition-all active:scale-95 disabled:opacity-50 cursor-pointer"
                      title="Reject"
                    >
                      <XCircle className="w-4 h-4 text-destructive" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Safety Reports & Blocked Chats Section */}
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <h2 className="text-xs font-bold uppercase tracking-widest text-muted-foreground ml-1">Safety & Block Reports</h2>
            {safetyReports.length > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-red-500/20 border border-red-500/30 text-[9px] font-black text-red-600 dark:text-red-400 uppercase tracking-wider animate-pulse">
                {safetyReports.length} Report{safetyReports.length !== 1 ? "s" : ""}
              </span>
            )}
          </div>
          
          {loadingReports ? (
            <div className="bg-card text-card-foreground rounded-2xl p-4 border border-border/80 flex items-center gap-3 shadow-xs">
              <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
              <span className="text-sm text-muted-foreground">Loading safety reports...</span>
            </div>
          ) : safetyReports.length === 0 ? (
            <div className="bg-card rounded-2xl p-5 border border-dashed border-border/80 text-center">
              <ShieldCheck className="w-8 h-8 text-muted-foreground/40 mx-auto mb-2" />
              <p className="text-sm text-muted-foreground">No active safety reports. All quiet!</p>
            </div>
          ) : (
            <div className="space-y-3">
              {safetyReports.map((report) => (
                <div key={report.id} className="bg-card text-card-foreground rounded-2xl p-4 border border-red-500/20 flex flex-col gap-3 shadow-xs">
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-bold text-red-600 dark:text-red-400">{report.blockerName}</span>
                        <span className="text-xs text-muted-foreground">blocked</span>
                        <span className="text-xs font-bold text-foreground">{report.blockeeName}</span>
                      </div>
                      <p className="text-xs text-muted-foreground mt-1">
                        Reported: {report.reportedAt ? new Date(report.reportedAt.toDate()).toLocaleString() : "Just now"}
                      </p>
                    </div>
                    
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        onClick={() => handleUnblock(report.chatId, report.id)}
                        className="flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 hover:bg-emerald-500/20 text-[10px] font-black uppercase text-emerald-600 dark:text-emerald-400 transition-all active:scale-95 cursor-pointer"
                        title="Unblock DM Chat"
                      >
                        Unblock
                      </button>
                      <button
                        onClick={() => handleDismissReport(report.id)}
                        className="flex items-center gap-1 px-3 py-1.5 rounded-xl bg-muted border border-border/80 hover:bg-muted/80 text-[10px] font-black uppercase text-muted-foreground hover:text-foreground transition-all active:scale-95 cursor-pointer"
                        title="Dismiss Report"
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                  
                  {report.reason && (
                    <div className="bg-destructive/5 border border-destructive/15 rounded-xl p-3">
                      <span className="text-[9px] font-black text-destructive uppercase tracking-widest block mb-1">Reason Given:</span>
                      <p className="text-xs text-foreground/90 italic leading-relaxed">
                        "{report.reason}"
                      </p>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Student List */}
        <div className="space-y-4">
          <h2 className="text-xs font-bold uppercase tracking-widest text-muted-foreground ml-1">Registered Students</h2>
          
          {loading ? (
             <div className="space-y-3">
               {[1,2,3].map(i => <div key={i} className="h-24 bg-card rounded-2xl border border-border/80 animate-pulse" />)}
             </div>
          ) : filteredStudents.length === 0 ? (
            <div className="text-center py-12 bg-card rounded-3xl border border-dashed border-border/80">
              <p className="text-muted-foreground text-sm">No students found matching your search.</p>
            </div>
          ) : (
            filteredStudents.map((student) => (
              <div key={student.uid} className="bg-card text-card-foreground rounded-3xl p-5 border border-border/80 shadow-xs relative group transition-colors">
                <div className="flex flex-col sm:flex-row sm:items-start gap-4 mb-4">
                  <div className="relative shrink-0 w-fit">
                    <div className="w-14 h-14 rounded-2xl bg-muted border border-border/60 flex items-center justify-center overflow-hidden">
                      {student.photoURL ? (
                        <img src={student.photoURL} className="w-full h-full object-cover" alt="" />
                      ) : (
                        <span className="text-xl font-black text-primary">
                          {(student.displayName || "S").charAt(0)}
                        </span>
                      )}
                    </div>
                    {student.lastSeen && toMillisSafe(student.lastSeen) > 0 && (Date.now() - toMillisSafe(student.lastSeen)) < 300000 && (
                      <div className="absolute -bottom-1 -right-1 w-4 h-4 rounded-full bg-emerald-500 border-4 border-card" />
                    )}
                  </div>

                  <div className="flex-1 min-w-0 pt-0.5">
                    <div className="flex flex-wrap items-center gap-1.5 mb-0.5">
                      <h3 className="font-bold text-foreground truncate text-sm">{student.displayName || "Unknown Student"}</h3>
                      <div className="px-2 py-0.5 bg-primary/10 rounded-md border border-primary/20">
                        <span className="text-[8px] font-black text-primary uppercase tracking-tight whitespace-nowrap">
                          {student.school || "Unconfirmed"}
                        </span>
                      </div>
                    </div>
                    <p className="text-xs text-muted-foreground truncate font-medium">{student.email}</p>
                  </div>

                  {/* Joined Date Badge */}
                  <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-muted/60 border border-border/60 text-muted-foreground shrink-0 self-start sm:self-center sm:ml-auto">
                    <Calendar className="w-3.5 h-3.5 text-primary/70 shrink-0" />
                    <span className="text-[11px] font-semibold tracking-tight">
                      {formatJoinedDate(student.createdAt)}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4 mb-5 p-3 rounded-2xl bg-muted/50 border border-border/60">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center">
                      <Target className="w-4 h-4 text-primary" />
                    </div>
                    <div>
                      <div className="text-sm font-bold text-foreground">{student.totalCorrect}</div>
                      <div className="text-[10px] text-muted-foreground uppercase font-black">Score</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-lg bg-amber-500/10 flex items-center justify-center">
                      <TrendingUp className="w-4 h-4 text-amber-500" />
                    </div>
                    <div>
                      <div className="text-sm font-bold text-foreground">{student.accuracy}%</div>
                      <div className="text-[10px] text-muted-foreground uppercase font-black">Accuracy</div>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-2">
                  <div className="flex-1 relative" ref={openMailMenu === student.uid ? mailMenuRef : undefined}>
                    <button
                      onClick={() => setOpenMailMenu(openMailMenu === student.uid ? null : student.uid)}
                      className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-muted/60 border border-border/60 hover:bg-muted text-foreground transition-colors font-bold text-xs uppercase tracking-wider cursor-pointer"
                    >
                      <Mail className="w-3.5 h-3.5" />
                      <span>Mail Student</span>
                      <ChevronDown className={`w-3 h-3 transition-transform ${openMailMenu === student.uid ? 'rotate-180' : ''}`} />
                    </button>

                    {openMailMenu === student.uid && (
                      <div className="absolute bottom-full left-0 right-0 mb-2 rounded-2xl bg-popover text-popover-foreground border border-border shadow-2xl shadow-black/10 dark:shadow-black/60 overflow-hidden z-50 animate-in fade-in slide-in-from-bottom-2 duration-200">
                        {MESSAGE_OPTIONS.map((option) => (
                          <button
                            key={option.type}
                            type="button"
                            onClick={() => {
                              setOpenMailMenu(null)
                              openTemplateComposer(option.type, student)
                            }}
                            className="w-full text-left flex items-center gap-3 px-4 py-3 hover:bg-muted/80 transition-colors border-b border-border/40 last:border-b-0 cursor-pointer"
                          >
                            <div className={`w-8 h-8 rounded-lg ${option.bgColor} border ${option.borderColor} flex items-center justify-center shrink-0`}>
                              {option.type === "pro_appreciation" ? (
                                <Crown className={`w-4 h-4 ${option.color}`} />
                              ) : (
                                <Mail className={`w-4 h-4 ${option.color}`} />
                              )}
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className={`text-xs font-bold uppercase tracking-wider ${option.color}`}>{option.label}</div>
                              <div className="text-[11px] text-muted-foreground truncate font-medium mt-0.5">{option.description}</div>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  {student.isBanned ? (
                    <button 
                      onClick={() => handleUnban(student)}
                      className="px-4 py-2.5 rounded-xl bg-emerald-500 text-emerald-foreground hover:bg-emerald-500/90 transition-all flex items-center gap-1.5 cursor-pointer"
                      title="Unban User"
                    >
                      <RotateCcw className="w-4 h-4" />
                      <span className="text-[8px] font-black uppercase tracking-wider">Unban</span>
                    </button>
                  ) : (
                    <button 
                      onClick={() => handleBan(student)}
                      disabled={banningUid === student.uid}
                      className="px-4 py-2.5 rounded-xl bg-destructive text-destructive-foreground hover:bg-destructive/90 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      title="Ban User"
                    >
                      {banningUid === student.uid ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Ban className="w-4 h-4" />
                      )}
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Mail Student Preview & Send Modal */}
      {mailComposer &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="fixed inset-0 z-100 bg-black/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] animate-in fade-in duration-200">
            <div className="w-full max-w-lg max-h-[85dvh] flex flex-col rounded-3xl bg-card border border-border shadow-2xl overflow-hidden">
              <div className="shrink-0 flex items-center justify-between px-4 sm:px-5 py-3.5 sm:py-4 border-b border-border/70">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-primary/10 flex items-center justify-center shrink-0">
                    <Mail className="w-4 h-4 text-primary" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-sm font-bold text-foreground">Send Student Email</h3>
                    <p className="text-[11px] text-muted-foreground truncate">
                      From <span className="font-semibold text-foreground">{SUPPORT_HOST_EMAIL}</span>
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={sendingMail}
                  onClick={() => setMailComposer(null)}
                  className="w-8 h-8 rounded-lg hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer disabled:opacity-50 shrink-0"
                  aria-label="Close mail modal"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 space-y-3 sm:space-y-4">
                <div className="text-xs text-muted-foreground bg-muted/50 border border-border/60 rounded-xl px-3.5 py-2.5 wrap-break-words">
                  To:{" "}
                  <span className="font-semibold text-foreground">
                    {mailComposer.student.displayName || "Student"} &lt;{mailComposer.student.email}&gt;
                  </span>
                </div>

                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-1.5">
                    Subject
                  </label>
                  <input
                    type="text"
                    value={mailComposer.subject}
                    disabled={sendingMail}
                    onChange={(e) =>
                      setMailComposer((prev) => (prev ? { ...prev, subject: e.target.value } : prev))
                    }
                    className="w-full px-3.5 py-2.5 rounded-xl bg-background border border-border text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/25 disabled:opacity-60"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-1.5">
                    Message
                  </label>
                  <textarea
                    rows={5}
                    value={mailComposer.body}
                    disabled={sendingMail}
                    onChange={(e) =>
                      setMailComposer((prev) => (prev ? { ...prev, body: e.target.value } : prev))
                    }
                    className="w-full min-h-31.25 sm:min-h-41.25 px-3.5 py-2.5 rounded-xl bg-background border border-border text-sm text-foreground leading-relaxed focus:outline-none focus:ring-2 focus:ring-primary/25 resize-y disabled:opacity-60"
                  />
                </div>
              </div>

              <div className="shrink-0 grid grid-cols-2 sm:flex sm:items-center sm:justify-end gap-2.5 px-4 sm:px-5 py-3.5 sm:py-4 border-t border-border/70 bg-muted/20">
                <button
                  type="button"
                  disabled={sendingMail}
                  onClick={() => setMailComposer(null)}
                  className="w-full sm:w-auto px-4 py-2.5 rounded-xl border border-border bg-background hover:bg-muted text-xs font-bold uppercase tracking-wider text-foreground flex items-center justify-center transition-colors cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={sendingMail}
                  onClick={handleConfirmSendMail}
                  className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold uppercase tracking-wider flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-50"
                >
                  {sendingMail ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Sending...
                    </>
                  ) : (
                    <>
                      <Send className="w-3.5 h-3.5" />
                      Send Email
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Pro Subscribers Scrollable Dialog */}
      {showProUsersModal &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="fixed inset-0 z-100 bg-black/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5 pb-[max(0.75rem,env(safe-area-inset-bottom))] animate-in fade-in duration-200"
            onClick={() => setShowProUsersModal(false)}
          >
            <div
              className="w-full max-w-lg h-[min(78dvh,640px)] flex flex-col rounded-3xl bg-card border border-border shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Fixed Dialog Header */}
              <div className="shrink-0 flex items-center justify-between gap-3 px-4 sm:px-5 py-3.5 sm:py-4 border-b border-border/70">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-bold text-foreground truncate">Pro Subscribers</h3>
                      <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/25 text-[10px] font-black text-amber-600 dark:text-amber-400 tabular-nums shrink-0">
                        {proStudents.length}
                      </span>
                    </div>
                    <p className="text-[11px] text-muted-foreground truncate">
                      Active Pro users on StudyOS
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowProUsersModal(false)}
                  aria-label="Close dialog"
                  className="w-8 h-8 rounded-lg hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Non-Shrinking Scrollable List */}
              <div
                className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain p-4 sm:p-5 space-y-3"
                style={{ WebkitOverflowScrolling: "touch" }}
              >
                {loading ? (
                  <div className="h-full flex flex-col items-center justify-center gap-2 text-muted-foreground">
                    <Loader2 className="w-6 h-6 animate-spin" />
                    <span className="text-xs font-medium">Loading Pro users...</span>
                  </div>
                ) : proStudents.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-center px-4">
                    <div className="w-12 h-12 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center mb-3">
                      <Crown className="w-6 h-6 text-amber-500/70" />
                    </div>
                    <p className="text-sm font-bold text-foreground">No Pro Subscribers Yet</p>
                    <p className="text-xs text-muted-foreground mt-1">
                       Subscribers will appear here.
                    </p>
                  </div>
                ) : (
                  proStudents.map((student) => {
                    const expiryMs = student.proExpiresAt ? Date.parse(student.proExpiresAt) : Number.NaN
                    const expiryLabel = Number.isFinite(expiryMs)
                      ? new Date(expiryMs).toLocaleDateString("en-US", {
                          month: "short",
                          day: "numeric",
                          year: "numeric",
                        })
                      : null

                    return (
                      <div
                        key={student.uid}
                        className="rounded-2xl bg-muted/40 border border-border/70 p-3.5 flex items-center gap-3"
                      >
                        <div className="w-11 h-11 rounded-xl bg-muted border border-border/60 flex items-center justify-center overflow-hidden shrink-0">
                          {student.photoURL ? (
                            <img
                              src={student.photoURL}
                              alt=""
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <span className="text-base font-black text-primary">
                              {(student.displayName || "S").charAt(0).toUpperCase()}
                            </span>
                          )}
                        </div>

                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <p className="text-xs sm:text-sm font-bold text-foreground truncate">
                              {student.displayName || "Unknown Student"}
                            </p>
                            {student.category && (
                              <span className="px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-600 dark:text-amber-400 text-[9px] font-black uppercase tracking-wider shrink-0">
                                {student.category}
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-muted-foreground truncate mt-0.5">
                            {student.email || "No email"}
                          </p>
                          <div className="flex items-center gap-2 flex-wrap mt-1 text-[10px] text-muted-foreground">
                            <span className="truncate max-w-44 font-medium text-foreground/75">
                              {student.school || "Unconfirmed"}
                            </span>
                            {expiryLabel && (
                              <>
                                <span>•</span>
                                <span className="shrink-0">Exp {expiryLabel}</span>
                              </>
                            )}
                          </div>
                        </div>

                        {student.email && (
                          <button
                            type="button"
                            onClick={() => {
                              setShowProUsersModal(false)
                              openTemplateComposer("pro_appreciation", student)
                            }}
                            title="Send Pro Mail"
                            className="shrink-0 px-2.5 py-2 rounded-xl bg-amber-500/12 hover:bg-amber-500/20 border border-amber-500/25 text-amber-600 dark:text-amber-400 text-[10px] font-bold uppercase tracking-wider inline-flex items-center gap-1 transition-colors cursor-pointer"
                          >
                            <Mail className="w-3.5 h-3.5" />
                            <span className="hidden sm:inline">Mail</span>
                          </button>
                        )}
                      </div>
                    )
                  })
                )}
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Scroll to Top Button */}
      {showScrollTop && !mailComposer && !showProUsersModal && (
        <button
          onClick={handleScrollToTop}
          className="fixed bottom-24 sm:bottom-8 right-6 sm:right-8 z-50 p-3 rounded-full bg-primary text-primary-foreground hover:bg-primary/90 hover:scale-110 active:scale-95 transition-all duration-200 flex items-center justify-center cursor-pointer animate-in fade-in zoom-in-75"
          title="Scroll to top"
          aria-label="Scroll to top"
        >
          <ArrowUp className="w-5 h-5 stroke-[2.5]" />
        </button>
      )}
    </div>
  )
}
