"use client"

import { useState, useEffect } from "react"
import { createPortal } from "react-dom"
import Image from "next/image"
import {
  User,
  Award,
  ChevronRight,
  LogOut,
  Shield,
  HelpCircle,
  Clock,
  Pencil,
  FileText,
  Cookie,
  Settings,
  Check,
  X,
  School,
  MessageSquareQuote,
  MousePointerClick,
  Send,
  Loader2,
} from "lucide-react"
import AvatarPicker from "./avatar-picker"
import { type User as FirebaseUser } from "firebase/auth"
import { type UserStats, updateUserCategory, updateUserSchool } from "@/lib/user-stats"
import { isProForCategory } from "@/lib/pro-plans"
import { subscribeToUnreadCount } from "@/lib/chat"
import { SURVEYS } from "@/lib/surveys"
import { fetchApprovedSchools } from "@/lib/schools"
import { ADMIN_EMAIL } from "@/lib/constants"
import { toast } from "react-toastify"

interface ProfileViewProps {
  user: FirebaseUser | null
  stats: UserStats | null
  statsLoading: boolean
  onLogout: () => void
  onShowLegal: (type: "terms" | "privacy" | "cookies") => void
  onShowLeaderboard: () => void
  onShowHistory: () => void
  onOpenChat: () => void
  onShowSurveys?: () => void
  currentCategory?: "JSS" | "SSS"
  onCategoryChange?: (category: "JSS" | "SSS") => void
}



export function ProfileView({ user, stats, statsLoading, onLogout, onShowLegal, onShowLeaderboard, onShowHistory, onOpenChat, onShowSurveys, currentCategory = "JSS", onCategoryChange }: ProfileViewProps) {
  const displayName = user?.displayName || "User"
  const email = user?.email || "No email"
  const photoURL = user?.photoURL
  const [unreadCount, setUnreadCount] = useState(0)
  const [showAvatarPicker, setShowAvatarPicker] = useState(false)
  const [showCategoryModal, setShowCategoryModal] = useState(false)
  const [selectedCategory, setSelectedCategory] = useState<"JSS" | "SSS">(currentCategory)
  const [movingCategory, setMovingCategory] = useState(false)
  const [showSchoolModal, setShowSchoolModal] = useState(false)
  const [schoolInput, setSchoolInput] = useState("")
  const [approvedSchools, setApprovedSchools] = useState<string[]>([])
  const [savingSchool, setSavingSchool] = useState(false)
  const [showFeedbackModal, setShowFeedbackModal] = useState(false)
  const [feedbackTopic, setFeedbackTopic] = useState<"bug" | "fix" | "add" | "remove" | "suggestion">("bug")
  const [feedbackMessage, setFeedbackMessage] = useState("")
  const [sendingFeedback, setSendingFeedback] = useState(false)
  const isAdmin = user?.email === ADMIN_EMAIL
  const currentSchoolName = isAdmin
    ? "Admin"
    : (stats?.schoolName || stats?.school || "")

  useEffect(() => {
    setSelectedCategory(currentCategory)
  }, [currentCategory])

  useEffect(() => {
    if (!isAdmin) {
      setSchoolInput(stats?.schoolName || stats?.school || "")
    }
  }, [stats?.schoolName, stats?.school, isAdmin])

  useEffect(() => {
    if (showSchoolModal && approvedSchools.length === 0) {
      fetchApprovedSchools()
        .then(setApprovedSchools)
        .catch(() => {})
    }
  }, [showSchoolModal, approvedSchools.length])

  // Real-time unread badge
  useEffect(() => {
    if (!user || !stats) return
    const unsub = subscribeToUnreadCount(
      user.uid,
      stats.lastChatReadAt || null,
      (count) => setUnreadCount(count)
    )
    return () => unsub()
  }, [user, stats?.lastChatReadAt])

  useEffect(() => {
    if (!showFeedbackModal) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !sendingFeedback) setShowFeedbackModal(false)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [showFeedbackModal, sendingFeedback])

  const handleSubmitFeedback = async () => {
    const trimmed = feedbackMessage.trim()
    if (!user) {
      toast.error("Please sign in to send feedback.")
      return
    }
    if (trimmed.length < 5) {
      toast.error("Please enter at least 5 characters.")
      return
    }
    setSendingFeedback(true)
    try {
      const idToken = await user.getIdToken()
      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          topic: feedbackTopic,
          message: trimmed,
          category: currentCategory,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(data?.error || "Could not send feedback.")
      }
      toast.success("Thank you! Your feedback has been sent.")
      setFeedbackMessage("")
      setFeedbackTopic("bug")
      setShowFeedbackModal(false)
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not send feedback."
      toast.error(msg)
    } finally {
      setSendingFeedback(false)
    }
  }

  const completedIds = stats?.surveyResults
    ? Object.keys(stats.surveyResults).filter((id) => {
        const survey = SURVEYS.find((s) => s.id === id)
        return survey ? stats.surveyResults![id].total === survey.questions.length : true
      })
    : []
  const uncompletedCount = SURVEYS.filter((s) => !completedIds.includes(s.id)).length

  const MENU_ITEMS: {
    icon: typeof Award
    label: string
    badge?: string
    action: string
    isBold?: boolean
    rightIcon?: typeof MousePointerClick
  }[] = [
    { icon: Award, label: "Achievements", badge: stats?.achievements?.length ? `${stats.achievements.length} Unlocked` : "0 Unlocked", action: "achievements" },
    { icon: Clock, label: "Activity History", action: "history" },
    {
      icon: School,
      label: "School Name",
      badge: currentSchoolName ? (currentSchoolName.length > 22 ? `${currentSchoolName.slice(0, 22)}…` : currentSchoolName) : "Edit",
      action: "school",
    },
    { icon: Settings, label: "Category", badge: "New", action: "category", isBold: true },
    ...(currentCategory === "JSS"
      ? [{ icon: HelpCircle, label: "Trivia & Surveys", badge: uncompletedCount > 0 ? `${uncompletedCount} New` : undefined, action: "surveys" }]
      : []),
    { icon: MessageSquareQuote, label: "Feedback", action: "feedback", rightIcon: MousePointerClick },
    { icon: Shield, label: "Privacy Policy", action: "privacy" },
    { icon: FileText, label: "Terms of Service", action: "terms" },
    { icon: Cookie, label: "Cookie Policy", action: "cookies" },
  ]

  // Derive display values from real stats
  const questionsValue = statsLoading ? "—" : String(stats?.totalQuestions ?? 0)
  const accuracyValue = statsLoading ? "—" : `${stats?.accuracy ?? 0}%`
  const streakValue = statsLoading ? "—" : String(stats?.currentStreak ?? 0)

  const STATS_DISPLAY = [
    { label: "Questions", value: questionsValue },
    { label: "Accuracy", value: accuracyValue },
    { label: "Streak", value: streakValue },
  ]

  // Derive top subject
  const topSubject = stats?.topSubject ?? "—"

  return (
    <div className="flex flex-col min-h-full w-full max-w-lg mx-auto px-5 pt-12 lg:pt-6 pb-8">
      {/* Avatar & name */}
      <div className="flex flex-col items-center mb-8">
        <div
          role="button"
          onClick={() => setShowAvatarPicker(true)}
          className="relative w-20 h-20 rounded-2xl mb-4 flex items-center justify-center overflow-hidden cursor-pointer"
          style={{
            background: photoURL ? "transparent" : "linear-gradient(135deg, oklch(0.72 0.16 192), oklch(0.62 0.18 240))",
            boxShadow: "0 0 32px oklch(0.72 0.16 192 / 0.4)",
          }}
        >
          {photoURL ? (
            <Image
              src={photoURL}
              alt={displayName}
              width={80}
              height={80}
              className="w-full h-full object-cover"
            />
          ) : (
            <User className="w-9 h-9 text-white" strokeWidth={1.5} />
          )}

          <button
            onClick={(e) => {
              e.stopPropagation()
              setShowAvatarPicker(true)
            }}
            aria-label="Change avatar"
            className="absolute -right-1 -bottom-1 bg-foreground/12 hover:bg-foreground/20 text-foreground p-2 rounded-full flex items-center justify-center w-10 h-10 shadow-md"
          >
            <Pencil className="w-5 h-5" />
          </button>
        </div>

        {showAvatarPicker && (
          <AvatarPicker
            user={user}
            onClose={() => setShowAvatarPicker(false)}
            onUpdated={(url) => {
              // Firestore doc will update
            }}
          />
        )}
        <h2 className="text-lg font-bold text-foreground">{displayName}</h2>
        <p className="text-sm text-muted-foreground">{email}</p>
        <span className={`mt-2 text-[10px] font-semibold uppercase tracking-widest px-3 py-1 rounded-full ${
          isProForCategory(stats, stats?.category === "SSS" ? "SSS" : "JSS")
            ? "bg-amber-500/15 text-amber-400" 
            : "bg-primary/15 text-primary"
        }`}>
          {isProForCategory(stats, stats?.category === "SSS" ? "SSS" : "JSS") ? "Pro Plan" : "Free Plan"}
        </span>
      </div>

      {/* Stats */}
      <div className="glass rounded-2xl p-4 mb-5">
        <div className="grid grid-cols-3 divide-x divide-border/50">
          {STATS_DISPLAY.map(({ label, value }) => (
            <div key={label} className="flex flex-col items-center px-2">
              <span className={`text-lg font-bold text-foreground ${statsLoading ? "animate-pulse" : ""}`}>{value}</span>
              <span className="text-[10px] text-muted-foreground mt-0.5">{label}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Top subject card */}
      <div className="glass rounded-2xl p-4 mb-5 flex items-center justify-between">
        <div>
          <p className="text-xs text-muted-foreground mb-0.5">Top Subject</p>
          <p className={`text-xs font-bold text-foreground ${statsLoading ? "animate-pulse" : ""}`}>
            {topSubject}
          </p>
        </div>
      </div>

      {/* Unlocked Achievements List */}
      {stats?.achievements && stats.achievements.length > 0 && (
        <div className="glass rounded-2xl p-4 border border-primary/20 mb-5 bg-primary/5">
          <p className="text-[10px] font-bold text-primary uppercase tracking-widest mb-3 flex items-center gap-2">
            <Award className="w-3 h-3" /> Unlocked Medals
          </p>
          <div className="flex flex-wrap gap-2">
            {stats.achievements.map((ach) => (
              <div key={ach} className="glass border border-white/10 px-3 py-1.5 rounded-xl text-xs font-medium text-foreground flex items-center gap-1.5 shadow-sm">
                <span className="text-base leading-none">{ach.split(" ").pop()}</span>
                <span>{ach.split(" ").slice(0, -1).join(" ")}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Trivia Triumphs List (JSS only) */}
      {currentCategory === "JSS" && stats?.surveyResults && Object.keys(stats.surveyResults).length > 0 && (
        <div className="glass rounded-2xl p-4 border border-purple-500/20 mb-5 bg-purple-500/5">
          <p className="text-[10px] font-bold text-purple-400 uppercase tracking-widest mb-3 flex items-center gap-2">
            Trivia Triumphs 🏆
          </p>
          <div className="flex flex-wrap gap-2">
            {Object.entries(stats.surveyResults).map(([surveyId, res]) => {
              const survey = SURVEYS.find((s) => s.id === surveyId)
              const title = survey ? survey.title : surveyId
              return (
                <div key={surveyId} className="glass border border-white/10 px-3 py-1.5 rounded-xl text-xs font-medium text-foreground flex items-center gap-1.5 shadow-sm">
                  <span className="text-base leading-none">🎖️</span>
                  <span>{title}: <strong>{res.score}/{res.total}</strong></span>
                </div>
              )
            })}
          </div>
        </div>
      )}



      <div className="glass rounded-2xl overflow-hidden mb-5">
        {MENU_ITEMS.map(({ icon: Icon, label, badge, action, isBold, rightIcon: RightIcon }, i) => (
          <button
            key={label}
            type="button"
            onClick={() => {
              if (action === "privacy" || action === "terms" || action === "cookies") onShowLegal(action as any)
              if (action === "school" && !isAdmin) {
                setSchoolInput(stats?.schoolName || stats?.school || "")
                setShowSchoolModal(true)
              }
              if (action === "category") setShowCategoryModal(true)
              if (action === "history") onShowHistory()
              if (action === "surveys" && onShowSurveys) onShowSurveys()
              if (action === "feedback") setShowFeedbackModal(true)
            }}
            className={`flex items-center gap-3 w-full px-4 py-3.5 text-sm text-foreground/80 hover:bg-foreground/5 transition-colors cursor-pointer ${
              i < MENU_ITEMS.length - 1 ? "border-b border-border/50" : ""
            }`}
          >
            <Icon className={`w-4 h-4 shrink-0 ${action === "feedback" ? "text-primary" : isBold ? "text-foreground" : "text-muted-foreground"}`} strokeWidth={isBold || action === "feedback" ? 2 : 1.5} />
            <span className={`flex-1 text-left ${isBold ? "font-bold text-foreground" : ""}`}>{label}</span>
            {RightIcon ? (
              <RightIcon className="w-4 h-4 text-primary shrink-0" />
            ) : badge ? (
              <span className={`text-[9px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md ${badge === "New" ? "bg-primary/15 text-primary border border-primary/25" : "bg-foreground/5 text-muted-foreground"}`}>
                {badge}
              </span>
            ) : (
              <ChevronRight className="w-4 h-4 text-muted-foreground/40" />
            )}
          </button>
        ))}
      </div>

      {/* School Name Edit Modal (Students only) */}
      {showSchoolModal && !isAdmin && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 dark:bg-black/70 backdrop-blur-sm animate-in fade-in duration-200"
          onClick={() => setShowSchoolModal(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-border/60 p-5 shadow-2xl animate-in zoom-in-95 duration-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-1">
              <div className="flex items-center gap-2">
                <School className="w-4 h-4 text-primary" />
                <h3 className="text-sm font-bold text-foreground">School Name</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowSchoolModal(false)}
                className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-foreground/5 transition-colors"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-muted-foreground mb-4">
              Update your school name
            </p>

            <div className="space-y-3">
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-muted-foreground mb-1.5">
                  Your School Name
                </label>
                <input
                  type="text"
                  value={schoolInput}
                  onChange={(e) => setSchoolInput(e.target.value)}
                  placeholder="Enter your school name..."
                  maxLength={120}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-foreground/5 border border-border/60 text-sm text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-2 focus:ring-primary/30"
                />
              </div>

              {approvedSchools.length > 0 && (
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-muted-foreground mb-1.5">
                    Or Pick from Partner Schools
                  </label>
                  <select
                    value={approvedSchools.includes(schoolInput) ? schoolInput : ""}
                    onChange={(e) => {
                      if (e.target.value) setSchoolInput(e.target.value)
                    }}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-foreground/5 border border-border/60 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
                  >
                    <option value="" className="bg-background text-foreground">
                      Select a school (optional)
                    </option>
                    {approvedSchools.map((s) => (
                      <option key={s} value={s} className="bg-background text-foreground">
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <div className="mt-4 pt-3 border-t border-border/50 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowSchoolModal(false)}
                className="px-4 py-2 rounded-xl bg-foreground/5 hover:bg-foreground/10 text-foreground text-xs font-semibold transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingSchool || !schoolInput.trim()}
                onClick={async () => {
                  const trimmed = schoolInput.trim()
                  if (!trimmed || !user?.uid) return
                  setSavingSchool(true)
                  try {
                    await updateUserSchool(user.uid, trimmed)
                    toast.success("updated")
                    setShowSchoolModal(false)
                  } catch (err) {
                    console.error("Failed to update:", err)
                    toast.error("Failed to update")
                  } finally {
                    setSavingSchool(false)
                  }
                }}
                className="px-5 py-2 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold transition-colors cursor-pointer disabled:opacity-60"
              >
                {savingSchool ? "Saving..." : "Save"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Category (JSS / SSS) Selection Prompt Modal */}
      {showCategoryModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 dark:bg-black/70 backdrop-blur-sm animate-in fade-in duration-200"
          onClick={() => setShowCategoryModal(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-border/60 p-5 shadow-2xl animate-in zoom-in-95 duration-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-1">
              <div className="flex items-center gap-2">
                <Settings className="w-4 h-4 text-primary" />
                <h3 className="text-sm font-bold text-foreground">Select Category</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowCategoryModal(false)}
                className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-foreground/5 transition-colors"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-muted-foreground mb-4">
              Choose your level category.
            </p>

            <div className="flex flex-col gap-2.5">
              {(["JSS", "SSS"] as const).map((cat) => {
                const isSelected = selectedCategory === cat
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setSelectedCategory(cat)}
                    className={`w-full flex items-center justify-between p-3.5 rounded-xl border text-left transition-all cursor-pointer ${
                      isSelected
                        ? "border-primary bg-primary/10 text-foreground"
                        : "border-border/60 bg-foreground/5 hover:border-primary/40 text-foreground/85"
                    }`}
                  >
                    <div>
                      <p className="text-sm font-bold text-foreground">{cat}</p>
                      <p className="text-[11px] text-muted-foreground mt-0.5">
                        {cat === "JSS"
                          ? "Junior Secondary School (JSS 1–3)"
                          : "Senior Secondary School (SSS 1–3)"}
                      </p>
                    </div>
                    <div
                      className={`w-5 h-5 rounded-full flex items-center justify-center border transition-colors ${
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

            <div className="mt-4 pt-3 border-t border-border/50 flex justify-end">
              <button
                type="button"
                disabled={movingCategory}
                onClick={async () => {
                  if (selectedCategory === currentCategory) {
                    setShowCategoryModal(false)
                    return
                  }
                  setMovingCategory(true)
                  try {
                    if (user?.uid) {
                      await updateUserCategory(user.uid, selectedCategory)
                    } else if (typeof window !== "undefined") {
                      localStorage.setItem("studyos_category", selectedCategory)
                    }
                  } catch (err) {
                    console.warn("Failed to update category:", err)
                  } finally {
                    setMovingCategory(false)
                    setShowCategoryModal(false)
                    if (onCategoryChange) {
                      onCategoryChange(selectedCategory)
                    } else if (typeof window !== "undefined") {
                      window.location.href = "/"
                    }
                  }
                }}
                className="px-5 py-2 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold transition-colors cursor-pointer disabled:opacity-60"
              >
                {movingCategory
                  ? "Moving..."
                  : selectedCategory !== currentCategory
                    ? "Move"
                    : "Stay"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Feedback Popup Dialog */}
      {showFeedbackModal &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="fixed inset-0 z-100 bg-black/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] animate-in fade-in duration-200"
            onClick={() => {
              if (!sendingFeedback) setShowFeedbackModal(false)
            }}
          >
            <div
              className="w-full max-w-md max-h-[85dvh] flex flex-col rounded-3xl bg-card border border-border shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="shrink-0 flex items-center justify-between px-4 sm:px-5 py-3.5 sm:py-4 border-b border-border/70">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-primary/10 flex items-center justify-center shrink-0">
                    <MessageSquareQuote className="w-4 h-4 text-primary" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-sm font-bold text-foreground">Send Feedback</h3>
                    <p className="text-[11px] text-muted-foreground truncate">
                      Report anything.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={sendingFeedback}
                  onClick={() => setShowFeedbackModal(false)}
                  aria-label="Close feedback dialog"
                  className="w-8 h-8 rounded-lg hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer disabled:opacity-50 shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain p-4 sm:p-5 space-y-4">
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-muted-foreground mb-2">
                    Topic
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {(
                      [
                        { id: "bug", label: "Bug" },
                        { id: "fix", label: "Fix" },
                        { id: "add", label: "Add Feature" },
                        { id: "remove", label: "Remove" },
                        { id: "suggestion", label: "Suggestion" },
                      ] as const
                    ).map((opt) => {
                      const active = feedbackTopic === opt.id
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={sendingFeedback}
                          onClick={() => setFeedbackTopic(opt.id)}
                          className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer disabled:opacity-50 ${
                            active
                              ? "bg-primary text-primary-foreground border-primary shadow-xs"
                              : "bg-muted/50 text-foreground/80 border-border/70 hover:border-primary/40"
                          }`}
                        >
                          {opt.label}
                        </button>
                      )
                    })}
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                      Message
                    </label>
                    <span className="text-[10px] text-muted-foreground tabular-nums">
                      {feedbackMessage.trim().length}/3000
                    </span>
                  </div>
                  <textarea
                    rows={5}
                    maxLength={3000}
                    disabled={sendingFeedback}
                    value={feedbackMessage}
                    onChange={(e) => setFeedbackMessage(e.target.value)}
                    placeholder="Share a bug, fix, or anything Stud..."
                    className="w-full min-h-32 px-3.5 py-2.5 rounded-2xl bg-background border border-border text-sm text-foreground placeholder:text-muted-foreground/60 leading-relaxed focus:outline-none focus:ring-2 focus:ring-primary/25 resize-y disabled:opacity-60"
                  />
                </div>
              </div>

              <div className="shrink-0 grid grid-cols-2 sm:flex sm:items-center sm:justify-end gap-2.5 px-4 sm:px-5 py-3.5 sm:py-4 border-t border-border/70 bg-muted/20">
                <button
                  type="button"
                  disabled={sendingFeedback}
                  onClick={() => setShowFeedbackModal(false)}
                  className="w-full sm:w-auto px-4 py-2.5 rounded-xl border border-border bg-background hover:bg-muted text-xs font-bold uppercase tracking-wider text-foreground flex items-center justify-center transition-colors cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={sendingFeedback || feedbackMessage.trim().length < 5}
                  onClick={handleSubmitFeedback}
                  className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold uppercase tracking-wider flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-50"
                >
                  {sendingFeedback ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Sending...
                    </>
                  ) : (
                    <>
                      <Send className="w-3.5 h-3.5" />
                      Send Feedback
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Logout */}
      <button
        onClick={onLogout}
        className="flex items-center justify-center gap-2 w-full py-3.5 rounded-xl border border-destructive/30 text-sm font-semibold text-destructive hover:bg-destructive/10 transition-all"
      >
        <LogOut className="w-4 h-4" />
        Sign Out
      </button>

      {/* Credits Footer */}
      <div className="mt-auto pt-8 flex flex-col items-center">
        <div className="glass px-5 py-3 rounded-2xl border border-white/10 flex items-center gap-2 shadow-sm">
          <p className="text-[10px] font-medium text-foreground tracking-tight">
            Sponsored by <span className="font-bold">Oliver</span>
          </p>
        </div>
      </div>
    </div>
  )
}
