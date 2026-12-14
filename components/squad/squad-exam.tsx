"use client"

import { useState, useEffect, useCallback, useMemo, useRef } from "react"
import type { User as FirebaseUser } from "firebase/auth"
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Clock,
  Loader2,
  Users,
} from "lucide-react"
import { toast } from "react-toastify"
import { ExamCalculator } from "@/components/exam-calculator"
import { MathText } from "@/components/math-text"
import { getSSSSubjectByKey, type SSSSubjectKey } from "@/lib/sss-config"
import { SUBJECTS, type SubjectKey } from "@/lib/question-types"
import {
  clearCachedSquadStart,
  squadFetch,
  type SquadApiError,
} from "@/lib/squad-client"
import {
  getSquadExamDisplayLabel,
  type SquadSessionPublic,
  type SquadStartResponse,
  type SquadSubmitResponse,
} from "@/lib/squad-types"

interface SquadExamProps {
  user: FirebaseUser
  session: SquadSessionPublic
  startData: SquadStartResponse
  onSubmitted: (result: SquadSubmitResponse) => void
}

interface SubjectRange {
  key: string
  shortName: string
  startIndex: number
  count: number
}

function getSubjectDisplayName(key: string, level: "JSS" | "SSS"): { name: string; shortName: string } {
  if (level === "JSS") {
    const found = SUBJECTS.find((s) => s.key === (key as SubjectKey))
    return { name: found?.name || key, shortName: found?.name || key }
  }
  const s = getSSSSubjectByKey(key as SSSSubjectKey)
  return { name: s.name, shortName: s.shortName }
}

export function SquadExam({
  user,
  session,
  startData,
  onSubmitted,
}: SquadExamProps) {
  const { questions } = startData
  const answersStorageKey = `squad_ans_${session.id}`

  const [currentIdx, setCurrentIdx] = useState(0)
  const [answers, setAnswers] = useState<(number | null)[]>(() => {
    if (typeof window !== "undefined") {
      try {
        const raw = sessionStorage.getItem(answersStorageKey)
        if (raw) {
          const parsed = JSON.parse(raw)
          if (Array.isArray(parsed) && parsed.length === questions.length) {
            return parsed
          }
        }
      } catch {}
    }
    return Array(questions.length).fill(null)
  })
  const [showConfirm, setShowConfirm] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const submittedRef = useRef(false)

  // Server-synced countdown timer (Section 5: never trust device clock)
  const serverOffsetMs = useMemo(() => {
    const srv = Date.parse(startData.serverNow)
    return Number.isFinite(srv) ? srv - Date.now() : 0
  }, [startData.serverNow])
  const expiresAtMs = useMemo(() => Date.parse(startData.expiresAt), [startData.expiresAt])

  const computeTimeLeftSec = useCallback(() => {
    const nowServer = Date.now() + serverOffsetMs
    return Math.max(0, Math.floor((expiresAtMs - nowServer) / 1000))
  }, [expiresAtMs, serverOffsetMs])

  const [timeLeft, setTimeLeft] = useState<number>(() => computeTimeLeftSec())

  // Persist answers locally so accidental reload never loses choices
  useEffect(() => {
    try {
      sessionStorage.setItem(answersStorageKey, JSON.stringify(answers))
    } catch {}
  }, [answers, answersStorageKey])

  // Build subject ranges for JAMB 4-subject tab bar
  const subjectRanges = useMemo<SubjectRange[]>(() => {
    const ranges: SubjectRange[] = []
    for (let i = 0; i < questions.length; i++) {
      const sk = questions[i].subject
      const last = ranges[ranges.length - 1]
      if (last && last.key === sk) {
        last.count += 1
      } else {
        ranges.push({
          key: sk,
          shortName: getSubjectDisplayName(sk, session.level).shortName,
          startIndex: i,
          count: 1,
        })
      }
    }
    return ranges
  }, [questions, session.level])

  const handleSubmit = useCallback(async () => {
    if (submittedRef.current) return
    submittedRef.current = true
    setSubmitting(true)
    setShowConfirm(false)

    try {
      const res = await squadFetch<SquadSubmitResponse>(
        "/api/squad/submit",
        user,
        {
          method: "POST",
          body: {
            sessionId: session.id,
            answers,
          },
        }
      )
      clearCachedSquadStart(session.id)
      try {
        sessionStorage.removeItem(answersStorageKey)
      } catch {}
      onSubmitted(res)
    } catch (err) {
      const apiErr = err as SquadApiError
      toast.error(apiErr.message || "Could not submit answers. Please retry.")
      submittedRef.current = false
      setSubmitting(false)
    }
  }, [answers, answersStorageKey, onSubmitted, session.id, user])

  useEffect(() => {
    const id = setInterval(() => {
      const left = computeTimeLeftSec()
      setTimeLeft(left)
      if (left <= 0 && !submittedRef.current) {
        clearInterval(id)
        void handleSubmit()
      }
    }, 1000)
    return () => clearInterval(id)
  }, [computeTimeLeftSec, handleSubmit])

  const q = questions[currentIdx]
  if (!q) return null

  const handleSelect = (idx: number) => {
    if (submitting) return
    setAnswers((prev) => {
      const next = [...prev]
      next[currentIdx] = idx
      return next
    })
  }

  const mins = Math.floor(timeLeft / 60)
  const secs = timeLeft % 60
  const isLowTime = timeLeft < 300
  const answeredCount = answers.filter((a) => a !== null).length
  const isMultiSubject = subjectRanges.length > 1
  const activeRange = isMultiSubject
    ? subjectRanges.find(
        (r) => currentIdx >= r.startIndex && currentIdx < r.startIndex + r.count
      ) || subjectRanges[0]
    : null

  const examLabel = getSquadExamDisplayLabel(session.examType)
  const activeSubject = getSubjectDisplayName(q.subject, session.level)

  return (
    <div className="flex flex-col min-h-full pb-[max(3.5rem,env(safe-area-inset-bottom))]">
      {!submitting && <ExamCalculator />}
      {/* Sticky Header + Small Squad Banner */}
      <div className="sticky top-0 z-30 glass-strong">
        <div className="px-5 pt-3 pb-1.5 max-w-2xl mx-auto w-full flex items-center justify-center">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-primary/12 border border-primary/25 text-[11px] font-bold text-primary">
            <Users className="w-3.5 h-3.5" />
            Squad Study • {session.participantCount} players • {session.shortCode}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 px-5 pt-2 pb-3 max-w-2xl mx-auto w-full">
          <div className="min-w-0 flex-1">
            <p className="text-xs text-muted-foreground truncate">
              {activeSubject.name} • {examLabel}
            </p>
            <p className="text-sm font-semibold text-foreground">
              Q {currentIdx + 1}/{questions.length}
            </p>
          </div>
          <div
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium transition-colors shrink-0 ${
              isLowTime
                ? "bg-red-500 text-white shadow-[0_0_15px_rgba(239,68,68,0.4)] animate-pulse"
                : "bg-emerald-500 text-white shadow-[0_0_15px_rgba(16,185,129,0.2)]"
            }`}
          >
            <Clock className="w-4 h-4" />
            <span className="font-mono font-bold text-sm tracking-wide">
              {String(mins).padStart(2, "0")}:{String(secs).padStart(2, "0")}
            </span>
          </div>
        </div>

        {/* JAMB 4-subject tabs */}
        {isMultiSubject && (
          <div className="px-5 pb-2.5 flex gap-1.5 overflow-x-auto glass-scrollbar max-w-2xl mx-auto w-full">
            {subjectRanges.map((range) => {
              const isTabActive = activeRange?.key === range.key
              const tabAnswered = answers
                .slice(range.startIndex, range.startIndex + range.count)
                .filter((a) => a !== null).length
              return (
                <button
                  key={range.key}
                  type="button"
                  onClick={() => setCurrentIdx(range.startIndex)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold shrink-0 flex items-center gap-1.5 transition-all cursor-pointer ${
                    isTabActive
                      ? "bg-primary text-primary-foreground shadow-sm"
                      : "glass text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <span>{range.shortName}</span>
                  <span
                    className={`text-[10px] px-1.5 py-0.5 rounded-md ${
                      isTabActive
                        ? "bg-white/20 text-primary-foreground"
                        : "bg-foreground/5 text-muted-foreground"
                    }`}
                  >
                    {tabAnswered}/{range.count}
                  </span>
                </button>
              )
            })}
          </div>
        )}

        {/* Progress dots */}
        <div className="px-5 pb-3 flex gap-0.5 overflow-x-auto glass-scrollbar max-w-2xl mx-auto w-full">
          {(activeRange
            ? Array.from({ length: activeRange.count }, (_, localIdx) => ({
                globalIdx: activeRange.startIndex + localIdx,
                label: localIdx + 1,
              }))
            : questions.map((_, i) => ({ globalIdx: i, label: i + 1 }))
          ).map(({ globalIdx, label }) => (
            <button
              key={globalIdx}
              type="button"
              onClick={() => setCurrentIdx(globalIdx)}
              className={`w-6 h-6 rounded text-[10px] font-bold shrink-0 transition-all cursor-pointer ${
                globalIdx === currentIdx
                  ? "bg-primary text-primary-foreground"
                  : answers[globalIdx] !== null
                    ? "bg-emerald-500/30 text-emerald-600 dark:text-emerald-300"
                    : "glass text-muted-foreground"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Question Card */}
      <div className="px-5 mt-4 mb-6 max-w-2xl mx-auto w-full">
        <div className="glass rounded-2xl p-5 border border-white/5">
          <MathText
            text={q.question}
            className="text-foreground text-base leading-relaxed font-medium"
          />
        </div>
      </div>

      {/* Options */}
      <div className="px-5 space-y-3 flex-1 max-w-2xl mx-auto w-full">
        {q.options.map((opt, idx) => (
          <button
            key={idx}
            type="button"
            onClick={() => handleSelect(idx)}
            className={`w-full flex items-center gap-3 p-4 rounded-xl transition-all duration-200 cursor-pointer ${
              answers[currentIdx] === idx
                ? "bg-primary/20 border border-primary/50"
                : "glass border border-white/10 hover:border-white/30"
            }`}
          >
            <span
              className={`w-8 h-8 rounded-lg flex items-center justify-center text-sm font-bold shrink-0 ${
                answers[currentIdx] === idx
                  ? "bg-primary text-primary-foreground"
                  : "glass text-muted-foreground"
              }`}
            >
              {String.fromCharCode(65 + idx)}
            </span>
            <MathText text={opt} className="text-sm text-foreground text-left flex-1 min-w-0" />
          </button>
        ))}
      </div>

      {/* Navigation */}
      <div className="px-5 mt-5 flex gap-3 max-w-2xl mx-auto w-full">
        <button
          type="button"
          onClick={() => setCurrentIdx((i) => Math.max(0, i - 1))}
          disabled={currentIdx === 0 || submitting}
          className="flex-1 py-3 rounded-xl glass border border-white/10 text-foreground font-medium text-sm flex items-center justify-center gap-1 disabled:opacity-30 cursor-pointer"
        >
          <ChevronLeft className="w-4 h-4" /> Previous
        </button>
        {currentIdx < questions.length - 1 ? (
          <button
            type="button"
            disabled={submitting}
            onClick={() => setCurrentIdx((i) => i + 1)}
            className="flex-1 py-3 rounded-xl bg-primary text-primary-foreground font-semibold text-sm flex items-center justify-center gap-1 cursor-pointer"
          >
            Next <ChevronRight className="w-4 h-4" />
          </button>
        ) : (
          <button
            type="button"
            disabled={submitting}
            onClick={() => setShowConfirm(true)}
            className="flex-1 py-3 rounded-xl bg-emerald-600 text-white font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
          >
            {submitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Grading...
              </>
            ) : (
              `Submit (${answeredCount}/${questions.length})`
            )}
          </button>
        )}
      </div>

      {/* Submit Confirmation Modal */}
      {showConfirm && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-5">
          <div className="glass rounded-2xl p-6 border border-border bg-card max-w-sm w-full space-y-4">
            <div className="flex items-center gap-3">
              <AlertTriangle className="w-7 h-7 text-amber-500 shrink-0" />
              <h3 className="text-lg font-bold text-foreground">Submit Squad Exam?</h3>
            </div>
            <p className="text-sm text-muted-foreground">
              Answered <span className="font-semibold text-foreground">{answeredCount}</span> of{" "}
              <span className="font-semibold text-foreground">{questions.length}</span>.
              {answeredCount < questions.length ? " Unanswered count as wrong." : ""}
            </p>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setShowConfirm(false)}
                className="flex-1 py-3 rounded-xl border border-border text-foreground font-medium text-sm cursor-pointer"
              >
                Go Back
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleSubmit()}
                className="flex-1 py-3 rounded-xl bg-emerald-600 text-white font-semibold text-sm flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                Submit Now
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
