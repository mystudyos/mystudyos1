import { describe, it } from "node:test"
import assert from "node:assert/strict"
import {
  buildRevisionPracticeSet,
  buildRevisionRecommendations,
  type RevisionHistoryResult,
} from "@/lib/revision-coach"

describe("Smart Revision Coach recommendations", () => {
  it("ranks weak topics from review snapshots and falls back to subject when snapshots are missing", () => {
    const results: RevisionHistoryResult[] = [
      {
        id: "recent",
        details: [
          { questionId: "q1", subject: "Mathematics", correct: false, selectedOption: 0, correctOption: 1 },
          { questionId: "q2", subject: "Mathematics", correct: true, selectedOption: 1, correctOption: 1 },
        ],
        reviewQuestions: [
          { id: "q1", subject: "Mathematics", topic: "Algebra", question: "Q1", options: ["A", "B"], correctIndex: 1 },
          { id: "q2", subject: "Mathematics", topic: "Geometry", question: "Q2", options: ["A", "B"], correctIndex: 1 },
        ],
      },
      {
        id: "older",
        details: [
          { questionId: "q3", subject: "Mathematics", correct: false, selectedOption: 0, correctOption: 1 },
        ],
        reviewQuestions: [
          { id: "q3", subject: "Mathematics", topic: "Algebra", question: "Q3", options: ["A", "B"], correctIndex: 1 },
        ],
      },
      {
        id: "legacy",
        details: [
          { questionId: "q4", subject: "Science", correct: false, selectedOption: 0, correctOption: 1 },
        ],
      },
      {
        id: "perfect",
        details: [
          { questionId: "q5", subject: "English", correct: true, selectedOption: 1, correctOption: 1 },
        ],
        reviewQuestions: [
          { id: "q5", subject: "English", topic: "Reading", question: "Q5", options: ["A", "B"], correctIndex: 1 },
        ],
      },
    ]

    assert.deepEqual(buildRevisionRecommendations(results), [
      {
        subject: "Mathematics",
        topic: "Algebra",
        attempts: 2,
        mistakes: 2,
        accuracy: 0,
        resultId: "recent",
      },
      {
        subject: "Science",
        topic: "Topic details unavailable",
        attempts: 1,
        mistakes: 1,
        accuracy: 0,
        resultId: "legacy",
      },
    ])
  })

  it("ignores malformed snapshot entries and includes valid results from the subject fallback", () => {
    const results: RevisionHistoryResult[] = [
      {
        id: "partial",
        details: [
          { questionId: "q1", subject: "Science", correct: false, selectedOption: 0, correctOption: 1 },
        ],
        reviewQuestions: [
          { id: "q1", subject: "", topic: "Biology", question: "Q1", options: ["A", "B"], correctIndex: 1 },
        ],
      },
    ]

    assert.equal(buildRevisionRecommendations(results)[0]?.topic, "Topic details unavailable")
  })

  it("builds a deduplicated practice set from missed questions in the recommended topic", () => {
    const results: RevisionHistoryResult[] = [
      {
        id: "recent",
        details: [
          { questionId: "q1", subject: "Mathematics", correct: false, selectedOption: 0, correctOption: 1 },
          { questionId: "q2", subject: "Mathematics", correct: true, selectedOption: 1, correctOption: 1 },
        ],
        reviewQuestions: [
          { id: "q1", subject: "Mathematics", topic: "Algebra", question: "Solve x + 1 = 2", options: ["0", "1"], correctIndex: 1 },
          { id: "q2", subject: "Mathematics", topic: "Algebra", question: "Solve x = 1", options: ["0", "1"], correctIndex: 1 },
        ],
      },
      {
        id: "older",
        details: [
          { questionId: "q1", subject: "Mathematics", correct: false, selectedOption: 0, correctOption: 1 },
          { questionId: "q3", subject: "Mathematics", correct: false, selectedOption: 0, correctOption: 1 },
        ],
        reviewQuestions: [
          { id: "q1", subject: "Mathematics", topic: "Algebra", question: "Solve x + 1 = 2", options: ["0", "1"], correctIndex: 1 },
          { id: "q3", subject: "Mathematics", topic: "Algebra", question: "Solve x + 2 = 4", options: ["1", "2"], correctIndex: 1 },
        ],
      },
    ]

    assert.deepEqual(
      buildRevisionPracticeSet(results, "Mathematics", "Algebra").map((question) => question.id),
      ["q1", "q3"]
    )
    assert.deepEqual(buildRevisionPracticeSet(results, "Mathematics", "Algebra", 1).map((q) => q.id), ["q1"])
    assert.deepEqual(buildRevisionPracticeSet(results, "Mathematics", "Algebra", 0), [])
  })

  it("keeps subject-level fallback recommendations when one snapshot is malformed", () => {
    const results: RevisionHistoryResult[] = [
      {
        id: "partial",
        details: [
          { questionId: "q1", subject: "Science", correct: false, selectedOption: 0, correctOption: 1 },
          { questionId: "q2", subject: "Science", correct: false, selectedOption: 0, correctOption: 1 },
        ],
        reviewQuestions: [
          { id: "q1", subject: "", topic: "Biology", question: "Q1", options: ["A", "B"], correctIndex: 1 },
          { id: "q2", subject: "Science", topic: "Biology", question: "Q2", options: ["A", "B"], correctIndex: 1 },
        ],
      },
    ]

    assert.deepEqual(
      buildRevisionRecommendations(results).map(({ topic, mistakes }) => ({ topic, mistakes })),
      [
        { topic: "Topic details unavailable", mistakes: 1 },
        { topic: "Biology", mistakes: 1 },
      ]
    )
  })
})
