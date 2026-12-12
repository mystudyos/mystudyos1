/**
 * SERVER-ONLY question loader for Game Study Challenge API routes.
 * Never import this file from any `"use client"` component so raw JSON banks
 * and answer keys stay out of browser bundles.
 */
import type { ChallengeCategory } from "./challenge-types"
import { SUBJECTS } from "./question-types"
import { getSSSSubjectByKey, type SSSSubjectKey } from "./sss-config"

import englishSolidJson from "../Json/BECE/English Lang_Solid Q's.json"
import mathsSolidJson from "../Json/BECE/Maths_Solid Q's.json"
import crsSolidJson from "../Json/BECE/CRS_Solid Q's.json"
import bstSolidJson from "../Json/BECE/BST_Solid Q's.json"
import pvsSolidJson from "../Json/BECE/PVS_Solid Q's.json"
import bussSolidJson from "../Json/BECE/BUSS Solid Q's.json"
import nveSolidJson from "../Json/BECE/NVE_Solid Q's.json"
import ccaSolidJson from "../Json/BECE/CCA_Solid Q's.json"
import historySolidJson from "../Json/BECE/History_Solid Q's.json"
import frenchSolidJson from "../Json/BECE/French_Solid Q's.json"
import yorubaSolidJson from "../Json/BECE/Yoruba_Solid Q's.json"
import igboSolidJson from "../Json/BECE/Igbo_Solid Q's.json"

import necoAgricJson from "../Json/NECO/Agricsci.json"
import necoBiologyJson from "../Json/NECO/Biology.json"
import necoChemistryJson from "../Json/NECO/Chemistry.json"
import necoCrsJson from "../Json/NECO/Crs.json"
import necoEconomicsJson from "../Json/NECO/Economics.json"
import necoEnglishJson from "../Json/NECO/English.json"
import necoGovernmentJson from "../Json/NECO/Government.json"

interface RawJsonQuestion {
  id: number | string
  question?: string
  options?: string[]
  answer?: string
  topic?: string
}

export interface DrawnServerQuestion {
  questionId: string
  subjectKey: string
  subjectLabel: string
  topic: string
  question: string
  options: string[]
  usesLatex: boolean
  correctOption: number
  explanation: string
}

const JSS_POOLS: Record<string, RawJsonQuestion[]> = {
  english: englishSolidJson as RawJsonQuestion[],
  mathematics: mathsSolidJson as RawJsonQuestion[],
  crs: crsSolidJson as RawJsonQuestion[],
  bst: bstSolidJson as RawJsonQuestion[],
  pvs: pvsSolidJson as RawJsonQuestion[],
  business: bussSolidJson as RawJsonQuestion[],
  nve: nveSolidJson as RawJsonQuestion[],
  cca: ccaSolidJson as RawJsonQuestion[],
  history: historySolidJson as RawJsonQuestion[],
  french: frenchSolidJson as RawJsonQuestion[],
  yoruba: yorubaSolidJson as RawJsonQuestion[],
  igbo: igboSolidJson as RawJsonQuestion[],
}

const SSS_NECO_POOLS: Partial<Record<SSSSubjectKey, RawJsonQuestion[]>> = {
  agriculture: necoAgricJson as RawJsonQuestion[],
  biology: necoBiologyJson as RawJsonQuestion[],
  chemistry: necoChemistryJson as RawJsonQuestion[],
  crk: necoCrsJson as RawJsonQuestion[],
  economics: necoEconomicsJson as RawJsonQuestion[],
  english: necoEnglishJson as RawJsonQuestion[],
  government: necoGovernmentJson as RawJsonQuestion[],
}

function getPoolAndLabel(
  category: ChallengeCategory,
  subjectKey: string
): { pool: RawJsonQuestion[]; label: string; prefix: string } | null {
  if (category === "SSS") {
    const pool = SSS_NECO_POOLS[subjectKey as SSSSubjectKey]
    if (!pool || pool.length === 0) return null
    const info = getSSSSubjectByKey(subjectKey as SSSSubjectKey)
    return { pool, label: info.name, prefix: `neco-${subjectKey}` }
  }

  const pool = JSS_POOLS[subjectKey]
  if (!pool || pool.length === 0) return null
  const subj = SUBJECTS.find((s) => s.key === subjectKey)
  return {
    pool,
    label: subj?.name || subjectKey,
    prefix: `jss-${subjectKey}`,
  }
}

/**
 * Draws one unplayed question for the given category + subject, strips A./B./C./D.
 * prefixes, and shuffles options with Fisher-Yates.
 */
export function drawServerQuestion(
  category: ChallengeCategory,
  subjectKey: string,
  usedQuestionIds: string[]
): DrawnServerQuestion | null {
  const resolved = getPoolAndLabel(category, subjectKey)
  if (!resolved) return null

  const usedSet = new Set(usedQuestionIds)
  const validCandidates = resolved.pool.filter(
    (q) => q && typeof q.question === "string" && Array.isArray(q.options) && q.options.length >= 2
  )
  if (validCandidates.length === 0) return null

  const fresh = validCandidates.filter((q) => !usedSet.has(`${resolved.prefix}-${q.id}`))
  const sourcePool = fresh.length > 0 ? fresh : validCandidates
  const picked = sourcePool[Math.floor(Math.random() * sourcePool.length)]

  const correctChar = picked.answer ? picked.answer.trim().charAt(0).toUpperCase() : "A"
  let originalCorrectIndex = 0
  if (correctChar === "B") originalCorrectIndex = 1
  else if (correctChar === "C") originalCorrectIndex = 2
  else if (correctChar === "D") originalCorrectIndex = 3

  const cleanedOptions = (picked.options || []).map((opt) =>
    String(opt).replace(/^[A-D]\.\s*/, "")
  )
  const safeOriginalIndex =
    originalCorrectIndex < cleanedOptions.length ? originalCorrectIndex : 0

  const indexed = cleanedOptions.map((opt, idx) => ({
    opt,
    wasCorrect: idx === safeOriginalIndex,
  }))
  for (let i = indexed.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[indexed[i], indexed[j]] = [indexed[j], indexed[i]]
  }

  const shuffledOptions = indexed.map((item) => item.opt)
  const correctOption = Math.max(0, indexed.findIndex((item) => item.wasCorrect))

  return {
    questionId: `${resolved.prefix}-${picked.id}`,
    subjectKey,
    subjectLabel: resolved.label,
    topic: picked.topic || "General",
    question: picked.question || "",
    options: shuffledOptions,
    usesLatex: category === "JSS" && subjectKey === "mathematics",
    correctOption,
    explanation: `The correct answer is ${shuffledOptions[correctOption] || ""}.`,
  }
}
