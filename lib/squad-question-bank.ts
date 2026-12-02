import fs from "fs/promises"
import path from "path"
import crypto from "crypto"
import { SUBJECTS, type SubjectKey } from "./question-types"
import {
  AVAILABLE_SSS_OBJECTIVE_SUBJECTS,
  getSSSSubjectByKey,
  type SSSExamType,
  type SSSSubjectKey,
} from "./sss-config"
import type { SquadExamType, SquadLevel } from "./squad-types"

interface RawJsonQuestion {
  id: number | string
  question?: string
  options?: string[]
  answer?: string
  topic?: string
  difficulty?: string
}

export interface StoredSquadQuestion {
  id: string
  subject: string
  topic: string
  question: string
  options: string[]
  correctIndex: number
  explanation: string
  usesLatex: boolean
}

const BECE_FILES: Record<SubjectKey, string> = {
  english: "Json/BECE/English Lang_Solid Q's.json",
  mathematics: "Json/BECE/Maths_Solid Q's.json",
  crs: "Json/BECE/CRS_Solid Q's.json",
  bst: "Json/BECE/BST_Solid Q's.json",
  pvs: "Json/BECE/PVS_Solid Q's.json",
  business: "Json/BECE/BUSS Solid Q's.json",
  nve: "Json/BECE/NVE_Solid Q's.json",
  cca: "Json/BECE/CCA_Solid Q's.json",
  history: "Json/BECE/History_Solid Q's.json",
  french: "Json/BECE/French_Solid Q's.json",
  yoruba: "Json/BECE/Yoruba_Solid Q's.json",
  igbo: "Json/BECE/Igbo_Solid Q's.json",
}

const NECO_FILES: Partial<Record<SSSSubjectKey, string>> = {
  accounting: "Json/NECO/Accounting.json",
  agriculture: "Json/NECO/Agricsci.json",
  biology: "Json/NECO/Biology.json",
  chemistry: "Json/NECO/Chemistry.json",
  civiledu: "Json/NECO/Civic.json",
  commerce: "Json/NECO/Commerce.json",
  computer: "Json/NECO/Computer.json",
  crk: "Json/NECO/Crs.json",
  economics: "Json/NECO/Economics.json",
  english: "Json/NECO/English.json",
  englishlit: "Json/NECO/Literature.json",
  government: "Json/NECO/Government.json",
  healthedu: "Json/NECO/HealthEdu.json",
  mathematics: "Json/NECO/Mathematics.json",
  nutrition: "Json/NECO/Nutrition.json",
  physics: "Json/NECO/Physics.json",
  visualart: "Json/NECO/VirtualArt.json",
}

const WAEC_FILES: Partial<Record<SSSSubjectKey, string>> = {
  accounting: "Json/WAEC/FINANCIAL ACCOUNTS.json",
  agriculture: "Json/WAEC/AGRIC.json",
  animalhusbandry: "Json/WAEC/ANIMAL HUSBANDRY.json",
  biology: "Json/WAEC/BIOLOGY.json",
  chemistry: "Json/WAEC/CHEMISTRY.json",
  civiledu: "Json/WAEC/CIVIC EDUCATION.json",
  commerce: "Json/WAEC/COMMERCE.json",
  computer: "Json/WAEC/COMPUTER.json",
  crk: "Json/WAEC/CRS.json",
  dataprocessing: "Json/WAEC/DATA PROCESSING.json",
  economics: "Json/WAEC/ECONOMICS.json",
  english: "Json/WAEC/ENGLISH.json",
  englishlit: "Json/WAEC/LITERATURE.json",
  french: "Json/WAEC/FRENCH.json",
  geography: "Json/WAEC/GEOGRAPHY.json",
  government: "Json/WAEC/GOVERNMENT.json",
  history: "Json/WAEC/HISTORY.json",
  ict: "Json/WAEC/ICT.json",
  irk: "Json/WAEC/IRS.json",
  marketing: "Json/WAEC/MARKETING.json",
  mathematics: "Json/WAEC/MATHEMATICS.json",
  physics: "Json/WAEC/PHYSICS.json",
  yoruba: "Json/WAEC/YORUBA.json",
}

const JAMB_FILES: Partial<Record<SSSSubjectKey, string>> = {
  accounting: "Json/JAMB/Accounting.json",
  agriculture: "Json/JAMB/Agriculture.json",
  biology: "Json/JAMB/Biology.json",
  chemistry: "Json/JAMB/Chemistry.json",
  commerce: "Json/JAMB/Commerce.json",
  crk: "Json/JAMB/Crs.json",
  economics: "Json/JAMB/Economics.json",
  english: "Json/JAMB/English.json",
  englishlit: "Json/JAMB/Literature.json",
  geography: "Json/JAMB/Geography.json",
  government: "Json/JAMB/Government.json",
  irk: "Json/JAMB/Islamic.json",
  mathematics: "Json/JAMB/Mathematics.json",
  physics: "Json/JAMB/Physics.json",
}

function cryptoShuffle<T>(items: T[]): T[] {
  const arr = [...items]
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1)
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr
}

export function validateSquadSelection(
  level: SquadLevel,
  examType: SquadExamType,
  subjects: string[]
): { valid: boolean; error?: string; normalizedSubjects: string[]; subjectLabels: string[] } {
  const uniqueSubjects = Array.from(new Set(subjects.map((s) => s.trim().toLowerCase()).filter(Boolean)))

  if (level === "JSS") {
    if (examType !== "bece") {
      return { valid: false, error: "JSS squads must use BECE.", normalizedSubjects: [], subjectLabels: [] }
    }
    if (uniqueSubjects.length !== 1) {
      return { valid: false, error: "Pick 1 JSS subject.", normalizedSubjects: [], subjectLabels: [] }
    }
    const key = uniqueSubjects[0] as SubjectKey
    const found = SUBJECTS.find((s) => s.key === key)
    if (!found || !BECE_FILES[key]) {
      return { valid: false, error: "Invalid JSS subject selected.", normalizedSubjects: [], subjectLabels: [] }
    }
    return { valid: true, normalizedSubjects: [key], subjectLabels: [found.name] }
  }

  if (examType !== "wassce" && examType !== "neco" && examType !== "utme") {
    return { valid: false, error: "Choose WAEC, NECO, or JAMB.", normalizedSubjects: [], subjectLabels: [] }
  }

  const allowed = new Set<string>(AVAILABLE_SSS_OBJECTIVE_SUBJECTS[examType as SSSExamType] || [])
  if (examType === "utme") {
    if (uniqueSubjects.length !== 4) {
      return { valid: false, error: "JAMB requires exactly 4 subjects.", normalizedSubjects: [], subjectLabels: [] }
    }
  } else if (uniqueSubjects.length !== 1) {
    return { valid: false, error: "WAEC and NECO allow 1 subject.", normalizedSubjects: [], subjectLabels: [] }
  }

  for (const s of uniqueSubjects) {
    if (!allowed.has(s)) {
      return { valid: false, error: `Subject "${s}" is not available for ${examType.toUpperCase()}.`, normalizedSubjects: [], subjectLabels: [] }
    }
  }

  const labels = uniqueSubjects.map((k) => getSSSSubjectByKey(k as SSSSubjectKey).name)
  return { valid: true, normalizedSubjects: uniqueSubjects, subjectLabels: labels }
}

function resolveJsonRelativePath(examType: SquadExamType, subjectKey: string): string | null {
  if (examType === "bece") return BECE_FILES[subjectKey as SubjectKey] || null
  if (examType === "neco") return NECO_FILES[subjectKey as SSSSubjectKey] || null
  if (examType === "wassce") return WAEC_FILES[subjectKey as SSSSubjectKey] || null
  if (examType === "utme") return JAMB_FILES[subjectKey as SSSSubjectKey] || null
  return null
}

async function loadRawPool(relPath: string): Promise<RawJsonQuestion[]> {
  const fullPath = path.join(process.cwd(), relPath)
  const content = await fs.readFile(fullPath, "utf8")
  const parsed = JSON.parse(content)
  return Array.isArray(parsed) ? (parsed as RawJsonQuestion[]) : []
}

function mapRawQuestion(
  q: RawJsonQuestion,
  subjectKey: string,
  examType: SquadExamType,
  idx: number
): StoredSquadQuestion {
  const correctChar = q.answer ? q.answer.trim().charAt(0).toUpperCase() : "A"
  let originalCorrectIndex = 0
  if (correctChar === "B") originalCorrectIndex = 1
  else if (correctChar === "C") originalCorrectIndex = 2
  else if (correctChar === "D") originalCorrectIndex = 3

  const cleanedOptions = (q.options || []).map((opt) => opt.replace(/^[A-D]\.\s*/, ""))
  const indexed = cleanedOptions.map((opt, i) => ({
    opt,
    wasCorrect: i === originalCorrectIndex,
  }))
  const shuffled = cryptoShuffle(indexed)
  const shuffledOptions = shuffled.map((item) => item.opt)
  const newCorrectIndex = Math.max(0, shuffled.findIndex((item) => item.wasCorrect))

  return {
    id: `${examType}-${subjectKey}-squad-${q.id ?? idx}-${idx}`,
    subject: subjectKey,
    topic: q.topic || "General",
    question: q.question || "",
    options: shuffledOptions,
    correctIndex: newCorrectIndex,
    explanation: `The correct answer is ${shuffledOptions[newCorrectIndex] || ""}.`,
    usesLatex:
      subjectKey === "mathematics" ||
      subjectKey === "physics" ||
      subjectKey === "chemistry",
  }
}

export async function pickServerSquadQuestions(
  examType: SquadExamType,
  subjects: string[],
  questionCount: number
): Promise<StoredSquadQuestion[]> {
  const perSubjectBase = Math.floor(questionCount / subjects.length)
  const remainder = questionCount % subjects.length

  const picked: StoredSquadQuestion[] = []
  for (let i = 0; i < subjects.length; i++) {
    const sk = subjects[i]
    const relPath = resolveJsonRelativePath(examType, sk)
    if (!relPath) {
      throw new Error(`No question bank found for ${examType}/${sk}`)
    }
    const rawPool = await loadRawPool(relPath)
    if (rawPool.length === 0) {
      throw new Error(`Question bank is empty for ${examType}/${sk}`)
    }
    const target = perSubjectBase + (i < remainder ? 1 : 0)
    const shuffledRaw = cryptoShuffle(rawPool).slice(0, Math.min(target, rawPool.length))
    shuffledRaw.forEach((raw, idx) => {
      picked.push(mapRawQuestion(raw, sk, examType, idx))
    })
  }

  return picked
}
