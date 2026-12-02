"use client"

import { useState, useEffect, useCallback } from "react"
import type { User as FirebaseUser } from "firebase/auth"
import {
  AlertTriangle,
  Calendar,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Users,
} from "lucide-react"
import { toast } from "react-toastify"
import { squadFetch, type SquadApiError } from "@/lib/squad-client"
import {
  getSquadExamDisplayLabel,
  type SquadAdminOverview,
} from "@/lib/squad-types"

interface SquadAdminPanelProps {
  user: FirebaseUser
}

export function SquadAdminPanel({ user }: SquadAdminPanelProps) {
  const [overview, setOverview] = useState<SquadAdminOverview | null>(null)
  const [loading, setLoading] = useState(true)
  const [cancellingId, setCancellingId] = useState<string | null>(null)

  const loadOverview = useCallback(async () => {
    setLoading(true)
    try {
      const data = await squadFetch<SquadAdminOverview>("/api/squad/admin", user)
      setOverview(data)
    } catch (err) {
      console.warn("Could not load Squad admin overview:", err)
    } finally {
      setLoading(false)
    }
  }, [user])

  useEffect(() => {
    void loadOverview()
  }, [loadOverview])

  const handleCancel = async (sessionId: string, shortCode: string) => {
    if (!confirm(`Cancel Squad session ${shortCode}?`)) return
    setCancellingId(sessionId)
    try {
      await squadFetch("/api/squad/cancel", user, {
        method: "POST",
        body: { sessionId },
      })
      toast.success(`Squad ${shortCode} cancelled.`)
      await loadOverview()
    } catch (err) {
      const apiErr = err as SquadApiError
      toast.error(apiErr.message || "Failed to cancel session.")
    } finally {
      setCancellingId(null)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-xs font-bold uppercase tracking-widest text-muted-foreground ml-1">
            Squad Study
          </h2>
          {overview && overview.activeCount > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[9px] font-black text-emerald-600 dark:text-emerald-400 uppercase tracking-wider">
              {overview.activeCount} Active
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void loadOverview()}
          disabled={loading}
          className="px-2.5 py-1 rounded-lg bg-card border border-border text-[10px] font-bold uppercase tracking-wider text-muted-foreground hover:text-foreground inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3 h-3 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {loading && !overview ? (
        <div className="bg-card rounded-2xl p-4 border border-border/80 flex items-center gap-3 shadow-xs">
          <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
          <span className="text-sm text-muted-foreground">Loading Squad stats...</span>
        </div>
      ) : (
        <>
          {/* Compact KPI Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="bg-card rounded-2xl p-3 border border-border/80 shadow-xs">
              <div className="flex items-center gap-1.5 mb-1">
                <Calendar className="w-3.5 h-3.5 text-primary" />
                <span className="text-base font-bold text-foreground">
                  {overview?.sessionsToday ?? 0}
                </span>
              </div>
              <div className="text-[9px] text-muted-foreground font-bold uppercase tracking-tight">
                Today&apos;s Squads
              </div>
            </div>

            <div className="bg-card rounded-2xl p-3 border border-border/80 shadow-xs">
              <div className="flex items-center gap-1.5 mb-1">
                <Users className="w-3.5 h-3.5 text-emerald-500" />
                <span className="text-base font-bold text-foreground">
                  {overview?.activeCount ?? 0}
                </span>
              </div>
              <div className="text-[9px] text-muted-foreground font-bold uppercase tracking-tight">
                Active Now
              </div>
            </div>

            <div className="bg-card rounded-2xl p-3 border border-border/80 shadow-xs">
              <div className="flex items-center gap-1.5 mb-1">
                <Users className="w-3.5 h-3.5 text-amber-500" />
                <span className="text-base font-bold text-foreground">
                  {overview?.freeHostsUsedTotal ?? 0}
                </span>
              </div>
              <div className="text-[9px] text-muted-foreground font-bold uppercase tracking-tight">
                Free Hosts Used
              </div>
            </div>

            <div className="bg-card rounded-2xl p-3 border border-border/80 shadow-xs">
              <div className="flex items-center gap-1.5 mb-1">
                <ShieldAlert className="w-3.5 h-3.5 text-destructive" />
                <span className="text-base font-bold text-foreground">
                  {overview?.riskSignalCount ?? 0}
                </span>
              </div>
              <div className="text-[9px] text-muted-foreground font-bold uppercase tracking-tight">
                Risk Signals
              </div>
            </div>
          </div>

          {/* Active Sessions List */}
          <div className="space-y-2">
            <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground ml-1">
              Active Sessions
            </p>
            {!overview || overview.activeSessions.length === 0 ? (
              <div className="bg-card rounded-2xl p-4 border border-dashed border-border/80 text-center text-xs text-muted-foreground">
                No active Squad sessions right now.
              </div>
            ) : (
              <div className="space-y-2">
                {overview.activeSessions.map((s) => (
                  <div
                    key={s.id}
                    className="bg-card rounded-2xl p-3.5 border border-border/80 flex items-center justify-between gap-3 shadow-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-mono font-bold text-primary">
                          {s.shortCode}
                        </span>
                        <span className="text-xs font-bold text-foreground truncate">
                          {getSquadExamDisplayLabel(s.examType)} • {s.subjectLabels.join(", ")}
                        </span>
                        <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
                          {s.status}
                        </span>
                      </div>
                      <p className="text-[11px] text-muted-foreground mt-0.5">
                        Host: {s.hostName} • {s.participantCount}/{s.maxParticipants} joined
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={cancellingId === s.id}
                      onClick={() => void handleCancel(s.id, s.shortCode)}
                      className="px-3 py-2 rounded-xl bg-destructive/10 border border-destructive/25 text-destructive hover:bg-destructive/15 text-[10px] font-bold uppercase tracking-wider flex items-center gap-1 shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      {cancellingId === s.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="w-3.5 h-3.5" />
                      )}
                      Cancel
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Read-only Risk Signals */}
          {overview && overview.riskSignals.length > 0 && (
            <div className="space-y-2">
              <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground ml-1">
                Flagged Risk Signals (Read-Only)
              </p>
              <div className="space-y-2 max-h-60 overflow-y-auto">
                {overview.riskSignals.map((sig) => (
                  <div
                    key={sig.id}
                    className="bg-card rounded-xl p-3 border border-amber-500/20 flex items-start gap-2.5 text-xs"
                  >
                    <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold uppercase text-[10px] tracking-wider text-amber-600 dark:text-amber-400">
                          {sig.type.replace(/_/g, " ")}
                        </span>
                        <span className="text-[10px] text-muted-foreground shrink-0">
                          {new Date(sig.createdAt).toLocaleDateString("en-US", {
                            month: "short",
                            day: "numeric",
                          })}
                        </span>
                      </div>
                      <p className="text-muted-foreground mt-0.5 leading-snug">
                        {sig.detail}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}
