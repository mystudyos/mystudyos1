"use client"

import { useRouter } from "next/navigation"
import { LegalView } from "@/components/legal-view"

export default function PrivacyPolicyPage() {
  const router = useRouter()
  return (
    <div className="h-dvh w-full overflow-y-auto overflow-x-hidden overscroll-y-contain bg-background">
      <LegalView type="privacy" onBack={() => router.push("/")} />
    </div>
  )
}

