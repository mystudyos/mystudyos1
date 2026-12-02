"use client"

import { useState } from "react"
import {
  Check,
  Copy,
  Share2,
  Users,
  Clock,
  ArrowRight,
  X,
} from "lucide-react"
import { toast } from "react-toastify"
import {
  buildSquadShareUrl,
  getSquadExamDisplayLabel,
  type SquadSessionPublic,
} from "@/lib/squad-types"
import { formatDateTimeInZone } from "@/lib/squad-timezones"

interface SquadShareSheetProps {
  session: SquadSessionPublic
  onEnterLobby?: () => void
  onClose?: () => void
  isModal?: boolean
}

export function buildSquadInviteText(session: SquadSessionPublic): string {
  const subjectText =
    session.subjectLabels.length > 1
      ? `${getSquadExamDisplayLabel(session.examType)} (${session.subjectLabels.length} subjects)`
      : session.subjectLabels[0] || getSquadExamDisplayLabel(session.examType)
  return `Think you can beat me? Join my StudyOS Squad (${subjectText}):`
}

export function buildSquadInviteMessage(session: SquadSessionPublic): string {
  const link = buildSquadShareUrl(session.shortCode)
  return `${buildSquadInviteText(session)} ${link}`
}

export function SquadShareSheet({
  session,
  onEnterLobby,
  onClose,
  isModal = false,
}: SquadShareSheetProps) {
  const [copied, setCopied] = useState(false)
  const shareUrl = buildSquadShareUrl(session.shortCode)
  const inviteText = buildSquadInviteText(session)
  const message = buildSquadInviteMessage(session)

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl)
      setCopied(true)
      toast.success("Link copied!")
      setTimeout(() => setCopied(false), 2600)
    } catch {
      toast.error("Could not copy link.")
    }
  }

  const handleNativeShare = async () => {
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({
          title: "StudyOS Squad Study",
          text: inviteText,
          url: shareUrl,
        })
        return
      } catch (err: any) {
        if (err?.name === "AbortError") return
      }
    }
    try {
      await navigator.clipboard.writeText(message)
      toast.success("Invite copied!")
    } catch {
      toast.error("Could not share invite.")
    }
  }

  const content = (
    <div className="w-full max-w-md mx-auto rounded-3xl bg-card border border-border p-5 sm:p-6 shadow-xl space-y-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-11 h-11 rounded-2xl bg-primary/15 text-primary flex items-center justify-center shrink-0">
            <Users className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-foreground leading-tight">
              Squad Ready!
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5 truncate">
              {getSquadExamDisplayLabel(session.examType)} • {session.squadSize} players •{" "}
              {session.durationMin} min
            </p>
          </div>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close share sheet"
            className="w-8 h-8 rounded-xl hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Short link box + Copy */}
      <div className="rounded-2xl bg-muted/50 border border-border p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
            Invite Link
          </span>
          <span className="text-[11px] font-semibold text-primary flex items-center gap-1">
            <Clock className="w-3 h-3" />
            {formatDateTimeInZone(new Date(session.startAt), session.hostTimezone)}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex-1 min-w-0 px-3 py-2.5 rounded-xl bg-background border border-border text-xs font-mono font-semibold text-foreground truncate">
            {shareUrl}
          </div>
          <button
            type="button"
            onClick={handleCopy}
            className="px-3.5 py-2.5 rounded-xl bg-primary text-primary-foreground font-bold text-xs flex items-center gap-1.5 shrink-0 active:scale-95 transition-all cursor-pointer"
          >
            {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      </div>

      {/* Native Share (opens all installed social apps on mobile) */}
      <button
        type="button"
        onClick={handleNativeShare}
        className="w-full py-3 rounded-xl border border-primary/30 bg-primary/10 hover:bg-primary/15 text-primary font-bold text-xs uppercase tracking-wider flex items-center justify-center gap-2 transition-colors cursor-pointer"
      >
        <Share2 className="w-4 h-4" />
        Share Invite
      </button>

      {onEnterLobby && (
        <button
          type="button"
          onClick={onEnterLobby}
          className="w-full py-3.5 rounded-2xl bg-primary hover:bg-primary/90 text-primary-foreground font-bold text-sm flex items-center justify-center gap-2 shadow-lg shadow-primary/20 active:scale-[0.98] transition-all cursor-pointer"
        >
          Open Lobby
          <ArrowRight className="w-4 h-4" />
        </button>
      )}
    </div>
  )

  if (isModal) {
    return (
      <div className="fixed inset-0 z-100 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-200">
        {content}
      </div>
    )
  }
  return (
    <div className="min-h-full flex items-center justify-center px-4 py-8">
      {content}
    </div>
  )
}
