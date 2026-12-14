"use client"

import { useState, useEffect, useRef, useCallback } from "react"
import { Calculator, Delete, X } from "lucide-react"

type Operator = "+" | "-" | "*" | "/"

const BUTTON_SIZE = 52
const EDGE_PADDING = 10
const DRAG_THRESHOLD_PX = 6

function formatCalcNumber(num: number): string {
  if (!Number.isFinite(num)) return "Error"
  if (Object.is(num, -0) || num === 0) return "0"
  const abs = Math.abs(num)
  if (abs >= 1e12 || (abs > 0 && abs < 1e-9)) {
    return num.toExponential(6).replace(/\.?0+e/, "e")
  }
  const rounded = Number(num.toPrecision(12))
  return String(rounded)
}

function computeBinary(a: number, b: number, op: Operator): number {
  switch (op) {
    case "+":
      return a + b
    case "-":
      return a - b
    case "*":
      return a * b
    case "/":
      return b === 0 ? Number.NaN : a / b
  }
}

function opSymbol(op: Operator): string {
  switch (op) {
    case "+":
      return "+"
    case "-":
      return "−"
    case "*":
      return "×"
    case "/":
      return "÷"
  }
}

export function ExamCalculator() {
  const [dismissed, setDismissed] = useState(false)
  const [open, setOpen] = useState(false)

  // Floating button position (defaults to right-middle of viewport)
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null)
  const [isDragging, setIsDragging] = useState(false)
  const [overDismiss, setOverDismiss] = useState(false)

  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    originX: number
    originY: number
    moved: boolean
  } | null>(null)

  // Basic non-programmable calculator state
  const [display, setDisplay] = useState("0")
  const [storedValue, setStoredValue] = useState<number | null>(null)
  const [pendingOp, setPendingOp] = useState<Operator | null>(null)
  const [waitingForOperand, setWaitingForOperand] = useState(false)
  const [expressionHint, setExpressionHint] = useState("")

  const clampPos = useCallback((x: number, y: number) => {
    if (typeof window === "undefined") return { x, y }
    const maxX = Math.max(EDGE_PADDING, window.innerWidth - BUTTON_SIZE - EDGE_PADDING)
    const maxY = Math.max(EDGE_PADDING, window.innerHeight - BUTTON_SIZE - EDGE_PADDING)
    return {
      x: Math.min(Math.max(EDGE_PADDING, x), maxX),
      y: Math.min(Math.max(EDGE_PADDING, y), maxY),
    }
  }, [])

  // Position on right-middle on mount and keep clamped on viewport resize
  useEffect(() => {
    if (typeof window === "undefined") return
    const placeInitial = () => {
      setPos((prev) => {
        if (!prev) {
          return clampPos(
            window.innerWidth - BUTTON_SIZE - 12,
            Math.round((window.innerHeight - BUTTON_SIZE) / 2)
          )
        }
        return clampPos(prev.x, prev.y)
      })
    }
    placeInitial()
    window.addEventListener("resize", placeInitial)
    return () => window.removeEventListener("resize", placeInitial)
  }, [clampPos])

  const checkInDismissZone = useCallback((x: number, y: number) => {
    if (typeof window === "undefined") return false
    const centerX = x + BUTTON_SIZE / 2
    const centerY = y + BUTTON_SIZE / 2
    const targetX = window.innerWidth / 2
    const targetY = 44
    const dist = Math.hypot(centerX - targetX, centerY - targetY)
    // Either directly over the top X badge OR pulled all the way to the top edge
    return dist <= 68 || centerY <= 66
  }, [])

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return
    if (!pos) return
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: pos.x,
      originY: pos.y,
      moved: false,
    }
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return

    const dx = e.clientX - drag.startX
    const dy = e.clientY - drag.startY

    if (!drag.moved && Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX) {
      drag.moved = true
      setIsDragging(true)
    }

    if (drag.moved) {
      const next = clampPos(drag.originX + dx, drag.originY + dy)
      setPos(next)
      setOverDismiss(checkInDismissZone(next.x, next.y))
    }
  }

  const finishPointer = (e: React.PointerEvent<HTMLButtonElement>, cancelled = false) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
    } catch {}

    const wasDrag = drag.moved
    dragRef.current = null
    setIsDragging(false)

    if (!cancelled) {
      if (wasDrag) {
        if (overDismiss) {
          setOverDismiss(false)
          setOpen(false)
          setDismissed(true)
          return
        }
      } else {
        setOpen((prev) => !prev)
      }
    }
    setOverDismiss(false)
  }

  // Calculator actions
  const clearAll = useCallback(() => {
    setDisplay("0")
    setStoredValue(null)
    setPendingOp(null)
    setWaitingForOperand(false)
    setExpressionHint("")
  }, [])

  const inputDigit = useCallback(
    (digit: string) => {
      if (display === "Error") {
        setDisplay(digit)
        setStoredValue(null)
        setPendingOp(null)
        setWaitingForOperand(false)
        setExpressionHint("")
        return
      }
      if (waitingForOperand) {
        setDisplay(digit)
        setWaitingForOperand(false)
        return
      }
      if (display.replace("-", "").length >= 14) return
      setDisplay(display === "0" ? digit : display + digit)
    },
    [display, waitingForOperand]
  )

  const inputDecimal = useCallback(() => {
    if (display === "Error") {
      setDisplay("0.")
      setWaitingForOperand(false)
      setExpressionHint("")
      return
    }
    if (waitingForOperand) {
      setDisplay("0.")
      setWaitingForOperand(false)
      return
    }
    if (!display.includes(".")) {
      setDisplay(display + ".")
    }
  }, [display, waitingForOperand])

  const handleBackspace = useCallback(() => {
    if (display === "Error" || waitingForOperand) {
      setDisplay("0")
      setWaitingForOperand(false)
      return
    }
    if (display.length <= 1 || (display.length === 2 && display.startsWith("-"))) {
      setDisplay("0")
    } else {
      setDisplay(display.slice(0, -1))
    }
  }, [display, waitingForOperand])

  const handleToggleSign = useCallback(() => {
    if (display === "Error" || display === "0") return
    setDisplay(display.startsWith("-") ? display.slice(1) : "-" + display)
  }, [display])

  const handlePercent = useCallback(() => {
    const current = Number.parseFloat(display)
    if (!Number.isFinite(current)) return
    const next =
      storedValue !== null && (pendingOp === "+" || pendingOp === "-")
        ? (storedValue * current) / 100
        : current / 100
    setDisplay(formatCalcNumber(next))
  }, [display, pendingOp, storedValue])

  const handleSqrt = useCallback(() => {
    const current = Number.parseFloat(display)
    if (!Number.isFinite(current) || current < 0) {
      setDisplay("Error")
      setStoredValue(null)
      setPendingOp(null)
      setWaitingForOperand(true)
      setExpressionHint("")
      return
    }
    const res = formatCalcNumber(Math.sqrt(current))
    setExpressionHint(`√(${display})`)
    setDisplay(res)
    setWaitingForOperand(true)
  }, [display])

  const handleOperator = useCallback(
    (nextOp: Operator) => {
      if (display === "Error") return
      const inputVal = Number.parseFloat(display)
      if (!Number.isFinite(inputVal)) return

      if (storedValue === null) {
        setStoredValue(inputVal)
        setPendingOp(nextOp)
        setWaitingForOperand(true)
        setExpressionHint(`${formatCalcNumber(inputVal)} ${opSymbol(nextOp)}`)
        return
      }

      if (waitingForOperand) {
        setPendingOp(nextOp)
        setExpressionHint(`${formatCalcNumber(storedValue)} ${opSymbol(nextOp)}`)
        return
      }

      if (pendingOp) {
        const result = computeBinary(storedValue, inputVal, pendingOp)
        const formatted = formatCalcNumber(result)
        if (formatted === "Error") {
          setDisplay("Error")
          setStoredValue(null)
          setPendingOp(null)
          setWaitingForOperand(true)
          setExpressionHint("")
          return
        }
        setDisplay(formatted)
        setStoredValue(result)
        setPendingOp(nextOp)
        setWaitingForOperand(true)
        setExpressionHint(`${formatted} ${opSymbol(nextOp)}`)
      }
    },
    [display, pendingOp, storedValue, waitingForOperand]
  )

  const handleEquals = useCallback(() => {
    if (display === "Error" || storedValue === null || !pendingOp) return
    const inputVal = Number.parseFloat(display)
    if (!Number.isFinite(inputVal)) return

    const result = computeBinary(storedValue, inputVal, pendingOp)
    const formatted = formatCalcNumber(result)
    setExpressionHint(
      `${formatCalcNumber(storedValue)} ${opSymbol(pendingOp)} ${formatCalcNumber(inputVal)} =`
    )
    setDisplay(formatted)
    setStoredValue(null)
    setPendingOp(null)
    setWaitingForOperand(true)
  }, [display, pendingOp, storedValue])

  // Keyboard support when calculator panel is open (desktop / laptop)
  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key >= "0" && e.key <= "9") {
        e.preventDefault()
        inputDigit(e.key)
      } else if (e.key === ".") {
        e.preventDefault()
        inputDecimal()
      } else if (e.key === "+" || e.key === "-" || e.key === "*" || e.key === "/") {
        e.preventDefault()
        handleOperator(e.key)
      } else if (e.key === "Enter" || e.key === "=") {
        e.preventDefault()
        handleEquals()
      } else if (e.key === "Backspace") {
        e.preventDefault()
        handleBackspace()
      } else if (e.key === "%") {
        e.preventDefault()
        handlePercent()
      } else if (e.key === "Escape") {
        e.preventDefault()
        setOpen(false)
      } else if (e.key.toLowerCase() === "c") {
        e.preventDefault()
        clearAll()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [
    open,
    inputDigit,
    inputDecimal,
    handleOperator,
    handleEquals,
    handleBackspace,
    handlePercent,
    clearAll,
  ])

  if (dismissed || !pos) return null

  return (
    <>
      {/* Top-Center Drag-Up Dismiss Target (X) */}
      {isDragging && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-70 pointer-events-none flex flex-col items-center gap-1.5 animate-in fade-in duration-150">
          <div
            className={`w-13 h-13 rounded-full border-2 flex items-center justify-center transition-all duration-150 ${
              overDismiss
                ? "bg-red-500 border-red-300 text-white scale-115 shadow-[0_0_24px_rgba(239,68,68,0.55)]"
                : "bg-card/95 border-border text-muted-foreground shadow-xl backdrop-blur-md"
            }`}
          >
            <X className="w-6 h-6" strokeWidth={2.5} />
          </div>
          <span
            className={`text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full ${
              overDismiss
                ? "bg-red-500 text-white"
                : "bg-card/90 text-muted-foreground border border-border"
            }`}
          >
            {overDismiss ? "Release to remove" : "Drag here to hide"}
          </span>
        </div>
      )}

      {/* Draggable Floating Calculator Handle (Starts at Right-Middle) */}
      <button
        type="button"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => finishPointer(e, false)}
        onPointerCancel={(e) => finishPointer(e, true)}
        aria-label="Open basic exam calculator"
        title="Tap to open calculator • Drag up to X to hide"
        style={{
          left: `${pos.x}px`,
          top: `${pos.y}px`,
          width: `${BUTTON_SIZE}px`,
          height: `${BUTTON_SIZE}px`,
          touchAction: "none",
        }}
        className={`fixed z-65 rounded-2xl flex items-center justify-center select-none transition-transform duration-100 cursor-grab active:cursor-grabbing ${
          overDismiss
            ? "bg-red-500 text-white scale-90 ring-4 ring-red-500/35 shadow-lg"
            : open
              ? "bg-foreground text-background shadow-xl ring-2 ring-primary/40"
              : "bg-primary text-primary-foreground shadow-[0_8px_24px_rgba(0,0,0,0.22)] border border-white/25 hover:brightness-105"
        }`}
      >
        <Calculator className="w-6 h-6 pointer-events-none" strokeWidth={2} />
      </button>

      {/* Official Basic Non-Programmable Calculator Panel */}
      {open && (
        <div
          className="fixed inset-0 z-60 bg-black/40 backdrop-blur-[2px] flex items-center justify-center p-4 animate-in fade-in duration-150"
          onClick={() => setOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-75 rounded-3xl bg-card border border-border shadow-2xl overflow-hidden select-none"
          >
            {/* Header */}
            <div className="flex items-center justify-between px-4 py-3 border-b border-border/60 bg-muted/40">
              <div className="flex items-center gap-2">
                <Calculator className="w-4 h-4 text-primary" />
                <span className="text-xs font-bold uppercase tracking-wider text-foreground">
                  Basic Calculator
                </span>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close calculator"
                className="w-7 h-7 rounded-lg hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Display */}
            <div className="px-4 pt-3 pb-3.5 bg-background/70 border-b border-border/50 text-right">
              <p className="text-[11px] font-mono text-muted-foreground h-4 truncate">
                {expressionHint || "\u00A0"}
              </p>
              <p
                className="text-3xl font-mono font-bold text-foreground tabular-nums truncate mt-0.5"
                data-testid="calc-display"
              >
                {display}
              </p>
            </div>

            {/* Keypad */}
            <div className="p-3 space-y-2">
              {/* Utility Row: C, Backspace, %, √ */}
              <div className="grid grid-cols-4 gap-2">
                <button
                  type="button"
                  onClick={clearAll}
                  className="h-10 rounded-xl bg-red-500/12 hover:bg-red-500/20 text-red-600 dark:text-red-400 font-bold text-sm active:scale-95 transition-all cursor-pointer"
                >
                  C
                </button>
                <button
                  type="button"
                  onClick={handleBackspace}
                  aria-label="Backspace"
                  className="h-10 rounded-xl bg-muted hover:bg-muted/80 text-foreground flex items-center justify-center active:scale-95 transition-all cursor-pointer"
                >
                  <Delete className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={handlePercent}
                  className="h-10 rounded-xl bg-muted hover:bg-muted/80 text-foreground font-bold text-sm active:scale-95 transition-all cursor-pointer"
                >
                  %
                </button>
                <button
                  type="button"
                  onClick={handleSqrt}
                  aria-label="Square root"
                  className="h-10 rounded-xl bg-muted hover:bg-muted/80 text-foreground font-bold text-base active:scale-95 transition-all cursor-pointer"
                >
                  √
                </button>
              </div>

              {/* 4x4 Arithmetic Pad */}
              <div className="grid grid-cols-4 gap-2">
                {["7", "8", "9"].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => inputDigit(d)}
                    className="h-12 rounded-xl bg-secondary/70 hover:bg-secondary text-foreground font-bold text-lg active:scale-95 transition-all cursor-pointer"
                  >
                    {d}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => handleOperator("/")}
                  className={`h-12 rounded-xl font-bold text-xl active:scale-95 transition-all cursor-pointer ${
                    pendingOp === "/" && waitingForOperand
                      ? "bg-primary text-primary-foreground"
                      : "bg-primary/14 hover:bg-primary/20 text-primary"
                  }`}
                >
                  ÷
                </button>

                {["4", "5", "6"].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => inputDigit(d)}
                    className="h-12 rounded-xl bg-secondary/70 hover:bg-secondary text-foreground font-bold text-lg active:scale-95 transition-all cursor-pointer"
                  >
                    {d}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => handleOperator("*")}
                  className={`h-12 rounded-xl font-bold text-xl active:scale-95 transition-all cursor-pointer ${
                    pendingOp === "*" && waitingForOperand
                      ? "bg-primary text-primary-foreground"
                      : "bg-primary/14 hover:bg-primary/20 text-primary"
                  }`}
                >
                  ×
                </button>

                {["1", "2", "3"].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => inputDigit(d)}
                    className="h-12 rounded-xl bg-secondary/70 hover:bg-secondary text-foreground font-bold text-lg active:scale-95 transition-all cursor-pointer"
                  >
                    {d}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => handleOperator("-")}
                  className={`h-12 rounded-xl font-bold text-xl active:scale-95 transition-all cursor-pointer ${
                    pendingOp === "-" && waitingForOperand
                      ? "bg-primary text-primary-foreground"
                      : "bg-primary/14 hover:bg-primary/20 text-primary"
                  }`}
                >
                  −
                </button>

                <button
                  type="button"
                  onClick={handleToggleSign}
                  aria-label="Toggle positive or negative"
                  className="h-12 rounded-xl bg-secondary/70 hover:bg-secondary text-foreground font-bold text-base active:scale-95 transition-all cursor-pointer"
                >
                  ±
                </button>
                <button
                  type="button"
                  onClick={() => inputDigit("0")}
                  className="h-12 rounded-xl bg-secondary/70 hover:bg-secondary text-foreground font-bold text-lg active:scale-95 transition-all cursor-pointer"
                >
                  0
                </button>
                <button
                  type="button"
                  onClick={inputDecimal}
                  className="h-12 rounded-xl bg-secondary/70 hover:bg-secondary text-foreground font-bold text-xl active:scale-95 transition-all cursor-pointer"
                >
                  .
                </button>
                <button
                  type="button"
                  onClick={() => handleOperator("+")}
                  className={`h-12 rounded-xl font-bold text-xl active:scale-95 transition-all cursor-pointer ${
                    pendingOp === "+" && waitingForOperand
                      ? "bg-primary text-primary-foreground"
                      : "bg-primary/14 hover:bg-primary/20 text-primary"
                  }`}
                >
                  +
                </button>
              </div>

              {/* Equals Bar */}
              <button
                type="button"
                onClick={handleEquals}
                className="w-full h-11 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground font-black text-xl shadow-md shadow-primary/20 active:scale-[0.98] transition-all cursor-pointer"
              >
                =
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
