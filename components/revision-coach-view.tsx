"use client"

import { useEffect, useState } from "react"
import { ArrowLeft, BookOpenCheck, RefreshCw, Target } from "lucide-react"
import type { User as FirebaseUser } from "firebase/auth"
import { fetchRecentQuizResults, type QuizResult } from "@/lib/user-stats"
import {
  buildRevisionPracticeSet,
  buildRevisionRecommendations,
  type RevisionRecommendation,
} from "@/lib/revision-coach"
import type { Question } from "@/lib/question-types"

interface RevisionCoachViewProps {
  user: FirebaseUser | null
  onBack: () => void
  onSelectResult: (result: QuizResult & { id: string }) => void
  onStartRevision: (title: string, questions: Question[]) => void
}

export function RevisionCoachView({
  user,
  onBack,
  onSelectResult,
  onStartRevision,
}: RevisionCoachViewProps) {
  const [history, setHistory] = useState<(QuizResult & { id: string })[]>([])
  const [recommendations, setRecommendations] = useState<RevisionRecommendation[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    if (!user) {
      setHistory([])
      setRecommendations([])
      setLoading(false)
      return
    }

    let active = true
    setLoading(true)
    setError(false)

    fetchRecentQuizResults(user.uid, 20)
      .then((results) => {
        if (!active) return
        setHistory(results)
        setRecommendations(buildRevisionRecommendations(results))
      })
      .catch((err) => {
        console.error("Failed to load revision recommendations:", err)
        if (active) setError(true)
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [user, reloadKey])

  const resultById = new Map(history.map((result) => [result.id, result]))

  return (
    <div className="flex flex-col min-h-full pb-8">
      <header className="sticky top-0 z-20 border-b border-white/5 bg-background/95 backdrop-blur-xl">
        <div className="mx-auto flex max-w-2xl items-center gap-3 px-5 pt-8 pb-5">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to dashboard"
            className="flex h-10 w-10 items-center justify-center rounded-xl glass"
          >
            <ArrowLeft className="h-5 w-5 text-muted-foreground" />
          </button>
          <div>
            <h1 className="text-xl font-bold text-foreground">Smart Revision Coach</h1>
            <p className="text-xs uppercase tracking-widest text-muted-foreground">
              Turn recent results into a revision plan
            </p>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-2xl space-y-5 px-5 py-6">
        <div className="flex items-start gap-3 rounded-2xl border border-primary/20 bg-primary/5 p-4">
          <Target className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
          <p className="text-sm leading-relaxed text-muted-foreground">
            Focus on topics where you missed questions in your 20 most recent quiz sessions.
            Recommendations are based on your saved results.
          </p>
        </div>

        {loading ? (
          Array.from({ length: 3 }).map((_, index) => (
            <div key={index} className="h-28 animate-pulse rounded-2xl glass" />
          ))
        ) : error ? (
          <div className="rounded-2xl glass p-6 text-center">
            <p className="font-semibold text-foreground">Couldn&apos;t load your revision plan.</p>
            <p className="mt-1 text-sm text-muted-foreground">Check your connection and try again.</p>
            <button
              type="button"
              onClick={() => setReloadKey((key) => key + 1)}
              className="mt-4 inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-bold text-primary-foreground"
            >
              <RefreshCw className="h-4 w-4" />
              Try again
            </button>
          </div>
        ) : history.length === 0 ? (
          <div className="rounded-2xl glass px-6 py-12 text-center">
            <BookOpenCheck className="mx-auto mb-4 h-10 w-10 text-primary" />
            <h2 className="font-semibold text-foreground">Your plan starts with your first quiz</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              Complete a practice session and your missed topics will appear here.
            </p>
          </div>
        ) : recommendations.length === 0 ? (
          <div className="rounded-2xl border border-emerald-500/20 bg-emerald-500/5 px-6 py-10 text-center">
            <BookOpenCheck className="mx-auto mb-4 h-10 w-10 text-emerald-400" />
            <h2 className="font-semibold text-foreground">You&apos;re all caught up!</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              No missed topics were found in your recent quiz results. Keep practicing to refresh
              your plan.
            </p>
          </div>
        ) : (
          <section aria-labelledby="revision-topics-heading" className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 id="revision-topics-heading" className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
                Topics to revisit
              </h2>
              <span className="text-xs text-muted-foreground">{recommendations.length} focus areas</span>
            </div>

            {recommendations.slice(0, 6).map((recommendation) => {
              const result = resultById.get(recommendation.resultId)
              const practiceQuestions = buildRevisionPracticeSet(
                history,
                recommendation.subject,
                recommendation.topic
              )
              const title = `${recommendation.subject} · ${recommendation.topic}`
              return (
                <article
                  key={`${recommendation.subject}-${recommendation.topic}`}
                  className="rounded-2xl glass border border-white/5 p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-primary">
                        {recommendation.subject}
                      </p>
                      <h3 className="mt-1 font-semibold text-foreground">{recommendation.topic}</h3>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {recommendation.mistakes} missed of {recommendation.attempts} attempted
                        <span className="mx-1.5">·</span>
                        {recommendation.accuracy}% accuracy
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-2">
                      {practiceQuestions.length > 0 && (
                        <button
                          type="button"
                          onClick={() => onStartRevision(title, practiceQuestions)}
                          className="rounded-xl bg-primary px-3 py-2 text-xs font-bold text-primary-foreground transition-colors hover:opacity-90"
                        >
                          Practice {practiceQuestions.length} question
                          {practiceQuestions.length === 1 ? "" : "s"}
                        </button>
                      )}
                      {result && (
                        <button
                          type="button"
                          onClick={() => onSelectResult(result)}
                          className="rounded-xl bg-primary/10 px-3 py-2 text-xs font-bold text-primary transition-colors hover:bg-primary/20"
                        >
                          Review mistakes
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              )
            })}
          </section>
        )}
      </main>
    </div>
  )
}
