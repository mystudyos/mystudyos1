"use client"

import { useState, useMemo } from "react"
import { ArrowLeft, CheckCircle2, XCircle } from "lucide-react"
import type { Question } from "@/lib/question-types"
import type { QuizResult } from "@/lib/user-stats"
import { MathText } from "./math-text"

interface ReviewQuizViewProps {
  quizTitle: string
  questions: Question[]
  userAnswers: (number | null)[]
  historyDetails?: QuizResult["details"]
  scoreSummary?: { score: number; total: number; accuracy: number }
  initialFilter?: "all" | "wrong"
  onBack: () => void
}

function optionLetter(idx: number | null | undefined): string {
  if (typeof idx !== "number" || idx < 0) return "Skipped"
  return String.fromCharCode(65 + idx)
}

export function ReviewQuizView({
  quizTitle,
  questions,
  userAnswers,
  historyDetails,
  scoreSummary,
  initialFilter = "all",
  onBack,
}: ReviewQuizViewProps) {
  const [filter, setFilter] = useState<"all" | "wrong">(initialFilter)

  const hasFullQuestions = questions.length > 0
  const fallbackDetails = !hasFullQuestions ? historyDetails || [] : []

  const filteredQuestions = useMemo(() => {
    if (!hasFullQuestions) return []
    return questions
      .map((q, i) => ({ q, i }))
      .filter(({ q, i }) => filter === "all" || userAnswers[i] !== q.correctIndex)
  }, [hasFullQuestions, questions, userAnswers, filter])

  const filteredDetails = useMemo(() => {
    if (hasFullQuestions) return []
    return fallbackDetails
      .map((d, i) => ({ d, i }))
      .filter(({ d }) => filter === "all" || !d.correct)
  }, [hasFullQuestions, fallbackDetails, filter])

  const stats = useMemo(() => {
    if (hasFullQuestions) {
      const total = questions.length
      const correct = questions.filter((q, i) => userAnswers[i] === q.correctIndex).length
      const wrong = total - correct
      const accuracy = total > 0 ? Math.round((correct / total) * 100) : 0
      return { total, correct, wrong, accuracy }
    }
    const total = scoreSummary?.total ?? fallbackDetails.length
    const correct =
      scoreSummary?.score ?? fallbackDetails.filter((d) => d.correct).length
    const wrong = Math.max(0, total - correct)
    const accuracy =
      scoreSummary?.accuracy ?? (total > 0 ? Math.round((correct / total) * 100) : 0)
    return { total, correct, wrong, accuracy }
  }, [hasFullQuestions, questions, userAnswers, fallbackDetails, scoreSummary])

  return (
    <div className="flex flex-col min-h-full pb-8">
      {/* Header */}
      <div className="sticky top-0 bg-background/80 backdrop-blur-xl z-10">
        <div className="max-w-2xl mx-auto flex items-center gap-3 px-5 pt-12 pb-5">
          <button
            type="button"
            onClick={onBack}
            className="w-10 h-10 rounded-xl glass flex items-center justify-center cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5 text-muted-foreground" />
          </button>
          <div className="flex-1 min-w-0">
            <h1 className="text-xl font-bold text-foreground truncate">{quizTitle}</h1>
            <p className="text-xs text-muted-foreground uppercase tracking-widest">
              {stats.correct}/{stats.total} • {stats.accuracy}% Accuracy
            </p>
          </div>
        </div>
      </div>

      {/* Stats & Filter */}
      <div className="px-5 mb-6 max-w-2xl mx-auto w-full">
        <div className="flex items-center gap-2 p-1 bg-foreground/5 rounded-xl mb-4">
          <button
            type="button"
            onClick={() => setFilter("all")}
            className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all cursor-pointer ${
              filter === "all"
                ? "bg-background text-primary shadow-sm"
                : "text-muted-foreground"
            }`}
          >
            All ({stats.total})
          </button>
          <button
            type="button"
            onClick={() => setFilter("wrong")}
            className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all cursor-pointer ${
              filter === "wrong"
                ? "bg-background text-red-400 shadow-sm"
                : "text-muted-foreground"
            }`}
          >
            Wrong ({stats.wrong})
          </button>
        </div>

        {filter === "wrong" && stats.wrong === 0 && (
          <div className="glass rounded-2xl p-8 text-center border border-emerald-500/20">
            <CheckCircle2 className="w-12 h-12 text-emerald-400 mx-auto mb-4" />
            <h3 className="text-foreground font-bold">Perfect Score!</h3>
            <p className="text-sm text-muted-foreground mt-1">
              You didn&apos;t get any questions wrong in this session.
            </p>
          </div>
        )}
      </div>

      {/* Full Q&A Review List */}
      {hasFullQuestions ? (
        <div className="px-5 space-y-4 max-w-2xl mx-auto w-full">
          {filteredQuestions.map(({ q, i }) => {
            const isCorrect = userAnswers[i] === q.correctIndex

            return (
              <div
                key={`${q.id}-${i}`}
                className={`glass rounded-2xl border overflow-hidden transition-all ${
                  isCorrect ? "border-white/5" : "border-red-500/20"
                }`}
              >
                <div className="w-full p-4 flex flex-col gap-3 text-left">
                  <div className="flex items-start gap-3">
                    <div className="mt-0.5">
                      {isCorrect ? (
                        <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                      ) : (
                        <XCircle className="w-5 h-5 text-red-400" />
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex flex-col mb-2 gap-1">
                        <div className="flex items-center justify-between">
                          <span className="text-[9px] font-bold text-primary/60 uppercase tracking-widest">
                            Question {i + 1}
                          </span>
                          <span className="text-[8px] font-bold text-muted-foreground/40 uppercase tracking-tight truncate max-w-37.5">
                            {q.topic}
                          </span>
                        </div>
                      </div>
                      <div className="text-[13px] text-foreground font-semibold leading-snug mb-2">
                        <MathText text={q.question} />
                      </div>
                    </div>
                  </div>

                  <div className="space-y-3 pl-8">
                    {q.options.length > 0 && (
                      <div className="space-y-2">
                        {q.options.map((opt, optIdx) => {
                          const isUserChoice = userAnswers[i] === optIdx
                          const isCorrectAnswer = q.correctIndex === optIdx

                          let stateStyles = "bg-white/5 border-transparent opacity-60"
                          if (isCorrectAnswer)
                            stateStyles =
                              "bg-emerald-500/10 border-emerald-500/30 text-emerald-500 dark:text-emerald-400 font-bold"
                          else if (isUserChoice && !isCorrectAnswer)
                            stateStyles =
                              "bg-red-500/10 border-red-500/30 text-red-500 dark:text-red-400"

                          return (
                            <div
                              key={optIdx}
                              className={`flex items-center gap-3 p-3 rounded-xl border text-[11px] transition-all ${stateStyles}`}
                            >
                              <span className="w-4 h-4 rounded-md bg-white/5 flex items-center justify-center text-[9px] shrink-0">
                                {String.fromCharCode(65 + optIdx)}
                              </span>
                              <div className="flex-1 min-w-0">
                                <MathText text={opt} />
                              </div>
                              {isCorrectAnswer && <CheckCircle2 className="w-3 h-3 shrink-0" />}
                              {isUserChoice && !isCorrectAnswer && (
                                <XCircle className="w-3 h-3 shrink-0" />
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        /* Fallback Right/Wrong Breakdown for Older Firestore History Records */
        <div className="px-5 space-y-2.5 max-w-2xl mx-auto w-full">
          {filteredDetails.map(({ d, i }) => (
            <div
              key={`${d.questionId}-${i}`}
              className={`glass rounded-2xl p-4 border flex items-center justify-between gap-3 ${
                d.correct ? "border-emerald-500/20" : "border-red-500/20"
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                {d.correct ? (
                  <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0" />
                ) : (
                  <XCircle className="w-5 h-5 text-red-500 shrink-0" />
                )}
                <div className="min-w-0">
                  <p className="text-sm font-bold text-foreground">
                    Question {i + 1}
                  </p>
                  <p className="text-[11px] text-muted-foreground uppercase tracking-wider truncate">
                    {d.subject}
                  </p>
                </div>
              </div>
              <div className="text-right shrink-0 flex items-center gap-2 text-xs font-bold">
                {!d.correct && (
                  <span className="px-2 py-1 rounded-lg bg-red-500/12 text-red-500 dark:text-red-400">
                    You: {optionLetter(d.selectedOption)}
                  </span>
                )}
                <span className="px-2 py-1 rounded-lg bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
                  Ans: {optionLetter(d.correctOption)}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
