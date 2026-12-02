import type { Metadata } from "next"
import { getAdminFirestore } from "@/lib/firebase-admin"
import {
  isShortCodeFormatValid,
  serializeSessionPublic,
} from "@/lib/squad-server"
import { formatDateTimeInZone } from "@/lib/squad-timezones"
import {
  getSquadExamDisplayLabel,
  type SquadSessionPublic,
} from "@/lib/squad-types"
import { SquadLinkClient } from "@/components/squad/squad-link-client"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

async function fetchPublicSessionByCode(
  rawCode: string
): Promise<SquadSessionPublic | null> {
  const code = rawCode.trim().toUpperCase()
  if (!isShortCodeFormatValid(code)) return null

  const firestore = getAdminFirestore()
  if (!firestore) return null

  try {
    const linkSnap = await firestore.collection("squadLinks").doc(code).get()
    if (!linkSnap.exists) return null
    const sessionId = String(linkSnap.data()?.sessionId || "")
    if (!sessionId) return null

    const sessionSnap = await firestore.collection("squadSessions").doc(sessionId).get()
    if (!sessionSnap.exists) return null

    return serializeSessionPublic(sessionId, sessionSnap.data() || {}, Date.now())
  } catch {
    return null
  }
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ code: string }>
}): Promise<Metadata> {
  const { code } = await params
  const session = await fetchPublicSessionByCode(code)

  if (!session) {
    return {
      title: "StudyOS Squad Study",
      description: "Join live timed exam sessions with friends on StudyOS.",
      openGraph: {
        title: "StudyOS Squad Study",
        description: "Join live timed exam sessions with friends on StudyOS.",
        url: `https://studyos1.online/s/${code}`,
        siteName: "StudyOS",
        images: [{ url: "https://studyos1.online/og-image.png", width: 1200, height: 630 }],
      },
    }
  }

  const examLabel = getSquadExamDisplayLabel(session.examType)
  const subjectText =
    session.subjectLabels.length > 1
      ? `${session.subjectLabels.length} Subjects`
      : session.subjectLabels[0] || examLabel
  const slotsLeft = Math.max(0, session.maxParticipants - session.participantCount)
  const startLabel = formatDateTimeInZone(
    new Date(session.startAt),
    session.hostTimezone
  )

  const title = `Join ${session.hostName}'s ${examLabel} Squad • StudyOS`
  const description = `${subjectText} • ${session.questionCount} Qs (${session.durationMin}m) • Starts ${startLabel} • ${
    slotsLeft > 0 ? `${slotsLeft} slots left` : "Squad full"
  }`

  return {
    title,
    description,
    openGraph: {
      title,
      description,
      url: `https://studyos1.online/s/${session.shortCode}`,
      siteName: "StudyOS",
      type: "website",
      images: [
        {
          url: "https://studyos1.online/og-image.png",
          width: 1200,
          height: 630,
          alt: title,
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: ["https://studyos1.online/og-image.png"],
    },
  }
}

export default async function SquadInvitePage({
  params,
}: {
  params: Promise<{ code: string }>
}) {
  const { code } = await params
  const initialSession = await fetchPublicSessionByCode(code)
  return <SquadLinkClient code={code.toUpperCase()} initialSession={initialSession} />
}
