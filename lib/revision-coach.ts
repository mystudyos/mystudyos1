import type { QuizResult } from "./user-stats"
import type { Question } from "./question-types"

export type RevisionHistoryResult = Pick<QuizResult, "details" | "reviewQuestions"> & {
  id: string
}

export interface RevisionRecommendation {
  subject: string
  topic: string
  attempts: number
  mistakes: number
  accuracy: number
  resultId: string
}

export function buildRevisionPracticeSet(
  results: readonly RevisionHistoryResult[],
  subject: string,
  topic: string,
  limit = 10
): Question[] {
  if (!Number.isInteger(limit) || limit < 1) return []

  const questions = new Map<string, Question>()

  for (const result of results) {
    const details = Array.isArray(result.details) ? result.details : []
    const snapshots = Array.isArray(result.reviewQuestions) ? result.reviewQuestions : []

    for (let index = 0; index < snapshots.length; index += 1) {
      const snapshot = snapshots[index]
      const detail = details[index]
      const snapshotTopic =
        typeof snapshot?.topic === "string" && snapshot.topic.trim()
          ? snapshot.topic.trim()
          : "General"

      if (
        !snapshot ||
        !detail ||
        detail.correct !== false ||
        typeof snapshot.subject !== "string" ||
        snapshot.subject.trim() !== subject ||
        snapshotTopic !== topic ||
        typeof snapshot.id !== "string" ||
        !snapshot.id.trim() ||
        typeof snapshot.question !== "string" ||
        !snapshot.question.trim() ||
        !Array.isArray(snapshot.options) ||
        snapshot.options.length < 2 ||
        !snapshot.options.every((option) => typeof option === "string") ||
        !Number.isInteger(snapshot.correctIndex) ||
        snapshot.correctIndex < 0 ||
        snapshot.correctIndex >= snapshot.options.length
      ) {
        continue
      }

      if (!questions.has(snapshot.id)) {
        questions.set(snapshot.id, {
          id: snapshot.id,
          subject,
          topic,
          question: snapshot.question,
          options: [...snapshot.options],
          correctIndex: snapshot.correctIndex,
          usesLatex: Boolean(snapshot.usesLatex),
        })
      }
    }
  }

  return [...questions.values()].slice(0, limit)
}

interface TopicProgress {
  subject: string
  topic: string
  attempts: number
  mistakes: number
  resultId: string | null
}

export function buildRevisionRecommendations(
  results: readonly RevisionHistoryResult[]
): RevisionRecommendation[] {
  const topics = new Map<string, TopicProgress>()

  const recordAnswer = (
    resultId: string,
    subject: string,
    topic: string,
    correct: boolean
  ) => {
    const key = `${subject}\u0000${topic}`
    const current = topics.get(key) ?? {
      subject,
      topic,
      attempts: 0,
      mistakes: 0,
      resultId: null,
    }

    current.attempts += 1
    if (!correct) {
      current.mistakes += 1
      current.resultId ??= resultId
    }
    topics.set(key, current)
  }

  for (const result of results) {
    const details = Array.isArray(result.details) ? result.details : []
    const snapshots = Array.isArray(result.reviewQuestions) ? result.reviewQuestions : []

    for (let index = 0; index < details.length; index += 1) {
      const detail = details[index]
      const snapshot = snapshots[index]
      if (!detail || typeof detail.correct !== "boolean") continue

      const subject =
        typeof detail.subject === "string" && detail.subject.trim()
          ? detail.subject.trim()
          : typeof snapshot?.subject === "string" && snapshot.subject.trim()
            ? snapshot.subject.trim()
            : ""
      if (!subject) continue

      const hasSnapshot =
        snapshot &&
        typeof snapshot.subject === "string" &&
        snapshot.subject.trim() === subject
      recordAnswer(
        result.id,
        subject,
        hasSnapshot
          ? typeof snapshot.topic === "string" && snapshot.topic.trim()
            ? snapshot.topic.trim()
            : "General"
          : "Topic details unavailable",
        detail.correct
      )
    }
  }

  return [...topics.values()]
    .flatMap((topic) => {
      if (topic.mistakes === 0 || topic.resultId === null) return []
      const { resultId, ...progress } = topic
      return [{
        ...progress,
        resultId,
        accuracy: Math.round(((topic.attempts - topic.mistakes) / topic.attempts) * 100),
      }]
    })
    .sort(
      (a, b) =>
        b.mistakes - a.mistakes ||
        a.accuracy - b.accuracy ||
        b.attempts - a.attempts
    )
}
