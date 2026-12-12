"use client"

import { useCallback, useEffect, useState } from "react"
import { Crown, RefreshCw, Loader2, AlertTriangle } from "lucide-react"
import { type User as FirebaseUser } from "firebase/auth"
import { toast } from "react-toastify"

interface MismatchRow {
  uid: string
  name?: string
  email?: string
  currentCategory: string | null
  paidCategory: string
  amountPaid: number
  paidAt?: string
}

/**
 * Read-only "category mismatch" report + additive entitlement migration trigger.
 * Both are admin-gated server-side (/api/admin/pro-entitlements).
 */
export function ProEntitlementsPanel({ user }: { user: FirebaseUser }) {
  const [rows, setRows] = useState<MismatchRow[]>([])
  const [loading, setLoading] = useState(true)
  const [migrating, setMigrating] = useState(false)

  const authHeaders = useCallback(async () => {
    const token = await user.getIdToken()
    return { Authorization: `Bearer ${token}` } as Record<string, string>
  }, [user])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch("/api/admin/pro-entitlements", { headers: await authHeaders() })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || "Failed to load report")
      setRows(data.rows || [])
    } catch (err: any) {
      toast.error(err?.message || "Failed to load Pro report")
    } finally {
      setLoading(false)
    }
  }, [authHeaders])

  useEffect(() => {
    load()
  }, [load])

  const runMigration = useCallback(
    async (dryRun: boolean) => {
      setMigrating(true)
      try {
        const res = await fetch("/api/admin/pro-entitlements", {
          method: "POST",
          headers: { ...(await authHeaders()), "Content-Type": "application/json" },
          body: JSON.stringify({ dryRun }),
        })
        const data = await res.json()
        if (!res.ok) throw new Error(data?.error || "Migration failed")
        toast.success(
          `${dryRun ? "Dry run" : "Migration"}: created ${data.entitlementsCreated}, flagged ${data.usersFlagged}`
        )
        if (!dryRun) load()
      } catch (err: any) {
        toast.error(err?.message || "Migration failed")
      } finally {
        setMigrating(false)
      }
    },
    [authHeaders, load]
  )

  return (
    <div className="mt-3 rounded-2xl border border-border/80 bg-card p-4">
      <div className="flex items-center justify-between gap-3 mb-3">
        <div className="flex items-center gap-2">
          <Crown className="w-4 h-4 text-amber-500" />
          <span className="text-xs font-black uppercase tracking-widest text-foreground">
            Pro Category Mismatches
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => runMigration(true)}
            disabled={migrating}
            className="text-[10px] font-bold px-3 py-1.5 rounded-xl bg-muted border border-border/80 hover:bg-muted/70 disabled:opacity-50 cursor-pointer"
          >
            Dry run
          </button>
          <button
            onClick={() => runMigration(false)}
            disabled={migrating}
            className="text-[10px] font-bold px-3 py-1.5 rounded-xl bg-primary text-primary-foreground disabled:opacity-50 inline-flex items-center gap-1 cursor-pointer"
          >
            {migrating ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
            Run migration
          </button>
        </div>
      </div>

      {loading ? (
        <div className="text-xs text-muted-foreground py-4 text-center">Loading…</div>
      ) : rows.length === 0 ? (
        <div className="text-xs text-muted-foreground py-4 text-center">
          No category mismatches. ✅
        </div>
      ) : (
        <div className="flex flex-col divide-y divide-border/60">
          {rows.map((r) => (
            <div key={`${r.uid}-${r.paidCategory}`} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="text-xs font-bold text-foreground truncate">
                  {r.name || r.email || r.uid}
                </p>
                <p className="text-[10px] text-muted-foreground truncate">{r.email}</p>
              </div>
              <div className="text-right shrink-0">
                <p className="text-[10px] font-bold text-amber-500 flex items-center gap-1 justify-end">
                  <AlertTriangle className="w-3 h-3" /> Paid {r.paidCategory} · Now {r.currentCategory || "—"}
                </p>
                <p className="text-[10px] text-muted-foreground">₦{r.amountPaid.toLocaleString()}</p>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
