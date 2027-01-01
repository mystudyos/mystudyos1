"use client"

import { useState } from "react"
import { ArrowLeft, CheckCircle2, XCircle } from "lucide-react"
import type { Question } from "@/lib/question-types"
import { MathText } from "./math-text"

interface RevisionPracticeViewProps {
  title: string
  questions: Question[]
  onBack: () => void
  onComplete: (results: {
    subject: string
    topic: string
    total: number
    correct: number
    questions: Question[]
    answers: (number | null)[]
    mode: "training"
  }) => void
}

export function RevisionPracticeView({
  title,
  questions,
  onBack,
  onComplete,
}: RevisionPracticeViewProps) {
  const [currentIndex, setCurrentIndex] = useState(0)
  const [answers, setAnswers] = useState<(number | null)[]>(() => Array(questions.length).fill(null))
  const [checked, setChecked] = useState(false)
  const question = questions[currentIndex]
  const selectedAnswer = answers[currentIndex] ?? null

  if (!question) {
    return (
      <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col items-center justify-center px-5 text-center">
        <p className="font-semibold text-foreground">No revision questions are available.</p>
        <button
          type="button"
          onClick={onBack}
          className="mt-4 rounded-xl bg-primary px-4 py-2 text-sm font-bold text-primary-foreground"
        >
          Back to revision plan
        </button>
      </div>
    )
  }

  const isLastQuestion = currentIndex === questions.length - 1

  const completeRevision = () => {
    const correct = questions.reduce(
      (count, item, index) => count + (answers[index] === item.correctIndex ? 1 : 0),
      0
    )
    onComplete({
      subject: title,
      topic: question.topic,
      total: questions.length,
      correct,
      questions,
      answers,
      mode: "training",
    })
  }

  return (
    <div className="flex min-h-full flex-col pb-8">
      <header className="sticky top-0 z-20 border-b border-white/5 bg-background/95 backdrop-blur-xl">
        <div className="mx-auto flex max-w-2xl items-center gap-3 px-5 pt-8 pb-5">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to revision plan"
            className="flex h-10 w-10 items-center justify-center rounded-xl glass"
          >
            <ArrowLeft className="h-5 w-5 text-muted-foreground" />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-lg font-bold text-foreground">{title}</h1>
            <p className="text-xs uppercase tracking-widest text-muted-foreground">
              Revision practice · Question {currentIndex + 1} of {questions.length}
            </p>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-2xl space-y-5 px-5 py-6">
        <section className="rounded-2xl glass p-5">
          <p className="mb-3 text-[10px] font-bold uppercase tracking-widest text-primary">
            {question.topic}
          </p>
          <div className="text-base font-semibold leading-relaxed text-foreground">
            <MathText text={question.question} />
          </div>
        </section>

        <div className="space-y-2.5">
          {question.options.map((option, index) => {
            const isCorrect = index === question.correctIndex
            const isSelected = selectedAnswer === index
            const style = checked && isCorrect
              ? "border-emerald-500/40 bg-emerald-500/10 text-foreground"
              : checked && isSelected
                ? "border-red-500/40 bg-red-500/10 text-foreground"
                : isSelected
                  ? "border-primary/40 bg-primary/10 text-foreground"
                  : "border-white/5 bg-foreground/[0.03] text-foreground hover:bg-foreground/[0.06]"

            return (
              <button
                key={`${question.id}-${index}`}
                type="button"
                disabled={checked}
                onClick={() => {
                  setAnswers((current) =>
                    current.map((answer, answerIndex) =>
                      answerIndex === currentIndex ? index : answer
                    )
                  )
                }}
                className={`flex w-full items-center gap-3 rounded-xl border p-4 text-left text-sm transition-colors disabled:cursor-default ${style}`}
              >
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-foreground/5 text-xs font-bold">
                  {String.fromCharCode(65 + index)}
                </span>
                <span className="min-w-0 flex-1">
                  <MathText text={option} />
                </span>
                {checked && isCorrect && <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />}
                {checked && isSelected && !isCorrect && <XCircle className="h-4 w-4 shrink-0 text-red-400" />}
              </button>
            )
          })}
        </div>

        {checked && (
          <p
            role="status"
            className={`text-sm font-semibold ${selectedAnswer === question.correctIndex ? "text-emerald-400" : "text-amber-400"}`}
          >
            {selectedAnswer === question.correctIndex
              ? "Correct — keep it up!"
              : "Not quite. Review the correct answer above and try to remember it."}
          </p>
        )}

        {!checked ? (
          <button
            type="button"
            disabled={selectedAnswer === null}
            onClick={() => setChecked(true)}
            className="w-full rounded-xl bg-primary px-4 py-3 text-sm font-bold text-primary-foreground disabled:cursor-not-allowed disabled:opacity-50"
          >
            Check answer
          </button>
        ) : isLastQuestion ? (
          <button
            type="button"
            onClick={completeRevision}
            className="w-full rounded-xl bg-primary px-4 py-3 text-sm font-bold text-primary-foreground"
          >
            Finish revision
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              setCurrentIndex((index) => index + 1)
              setChecked(false)
            }}
            className="w-full rounded-xl bg-primary px-4 py-3 text-sm font-bold text-primary-foreground"
          >
            Next question
          </button>
        )}
      </main>
    </div>
  )
}
