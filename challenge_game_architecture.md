# StudyOS Game Study Challenge — Industry-Standard Architecture & Optimization Guide

This document defines the mandatory engineering standards, security requirements, Firestore quota optimizations, and gameplay architecture for building the real-time / turn-based **Game Study Challenge** (Trivia Crack–style multiplayer duel) in StudyOS.

> [!IMPORTANT]
> Every implementation touching the Challenge Game **must** comply with [AGENTS.md](./AGENTS.md), [SECURITY.md](./SECURITY.md), and the existing data contracts in [firestore_schema.md](./firestore_schema.md).

---

## 1. Core Architectural Decision: Server-Authoritative Turn-Based Duels

In production educational trivia games (Trivia Crack, QuizUp, Duolingo Duels), **never trust the client** with answer keys, turn validation, or opponent stat mutations, and **never burn database writes on continuous heartbeats or countdown ticks**.

### Recommended Stack (Zero Extra Cost on Spark)
StudyOS is a Next.js App Router application (`app/`) already configured with `firebase-admin` in [lib/firebase-admin.ts](./lib/firebase-admin.ts) and API routes under `app/api/`. Because **Firebase Cloud Functions require the Blaze plan**, implement authoritative game actions in **Next.js API routes** (`/api/challenge/*`) authenticated with Firebase ID tokens (`adminAuth.verifyIdToken(...)`):

- **Reads / Real-Time Sync:** Clients subscribe to a **single Firestore lobby document** (`gameLobbies/{lobbyId}`) via `onSnapshot` while in an active match.
- **State Transitions & Grading:** Clients POST moves (`create`, `join`, `spin`, `answer`, `claim-timeout`, `forfeit`) to `/api/challenge/*`, where `firebase-admin` validates auth, turn ownership, timers, and answers against the server-side question banks (`Json/`), then atomically updates `gameLobbies/{lobbyId}` inside a Firestore transaction.
- **Notifications (Async Turns / Invites):** Trigger push notifications through the existing FCM pipeline ([app/api/send-notification/route.ts](./app/api/send-notification/route.ts)) rather than polling Firestore.

```mermaid
sequenceDiagram
    participant P1 as Player 1 Client
    participant API as Next.js API (/api/challenge/*)
    participant FS as Firestore (gameLobbies/{id})
    participant P2 as Player 2 Client

    P1->>API: POST /api/challenge/create (ID Token, category, mode)
    API->>FS: runTransaction -> create lobby (status: "waiting")
    P1->>FS: onSnapshot(doc("gameLobbies", id))
    P2->>API: POST /api/challenge/join (lobbyId / code)
    API->>FS: runTransaction -> set player2, status: "active", turnStartedAt
    FS-->>P1: Snapshot update (match started)
    FS-->>P2: Snapshot update (match started)
    P1->>API: POST /api/challenge/next-question
    API->>FS: Write question prompt/options WITHOUT correctIndex
    FS-->>P1: Snapshot update (question + questionStartedAt)
    P1->>API: POST /api/challenge/answer (selectedIndex)
    API->>API: Verify timing & grade against server JSON bank
    API->>FS: runTransaction -> reveal correctIndex, update score/crowns/turn
    FS-->>P1: Snapshot update (feedback + explanation)
    FS-->>P2: Snapshot update (opponent result / next turn)
```

---

## 2. Mandatory StudyOS Guardrails (`AGENTS.md` Compliance)

All Challenge Game UI, state management, and persistence **must** follow these rules from [AGENTS.md](./AGENTS.md):

1. **Forbidden Icon (`Sparkles`)**
   - **Never** import or render `Sparkles` from `lucide-react` or any equivalent SVG.
   - Use `Crown` for Pro perks/badges (note that `"Game Study Challenge"` is listed in [components/pro-view.tsx](./components/pro-view.tsx)), and `Trophy`, `Award`, or `Star` for match wins, streaks, and crowns.
2. **Zero Data Loss & Append-Only User Stats**
   - **Never** call `deleteDoc` on `/users/{uid}` or `/users/{uid}/quizResults/{resultId}`.
   - `totalQuestions`, `totalCorrect`, `quizzesTaken`, `currentStreak`, `longestStreak`, and `achievements.length` must remain **strictly monotonic non-decreasing** (consistent with `mergeProtectedStats` in [lib/user-stats.ts](./lib/user-stats.ts)).
   - **Never** execute or queue Firestore writes when `navigator.onLine === false` or during unstable network conditions (`hooks/use-network-status.ts`).
3. **Daily Streak Protection**
   - `currentStreak` and `longestStreak` must **only** increment on **Exam Practice** completions (`!isTraining` in `recordQuizResult`).
   - Winning, losing, or playing a Game Study Challenge **must never** increment, reset, or deduct `currentStreak` or `longestStreak`.
4. **Theme & Code-Splitting Standards**
   - Respect Light Mode default and never force dark-only styles onto Auth or global shells.
   - Lazy-load Challenge UI views and heavy question-bank consumers using `next/dynamic` (matching the pattern in [app/page.tsx](./app/page.tsx)) so initial FCP, LCP, and TBT remain unaffected.
5. **Git Workflow**
   - Always run `git pull` (or `git pull --rebase`) before `git push`.

---

## 3. Firestore Data Model & Spark Quota Optimization

On the Firebase **Spark (free) plan**, Firestore limits are **50,000 reads/day**, **20,000 writes/day**, **20,000 deletes/day**, **1 GiB storage**, and **10 GiB/month egress** — shared across DMs, Global Chat, Leaderboards, and Quiz Stats. Every design choice below minimizes reads, writes, and bytes transferred.

### 3.1 Single-Document State Machine (`gameLobbies/{lobbyId}`)

Keep the entire active match inside **one document** (`gameLobbies/{lobbyId}`). Do **not** create subcollections per round, per question, or per player action.

```ts
export type ChallengeStatus =
  | "waiting"    // Created, awaiting opponent
  | "active"     // Match in progress
  | "finished"   // Completed normally (winner or draw)
  | "forfeited"  // Player resigned or timed out
  | "expired"    // Waiting lobby timed out before match start

export type ChallengeMode = "live" | "async"

export interface ChallengeLobby {
  id: string
  inviteCode: string                 // Short 6-char code for direct invites
  category: "JSS" | "SSS"            // Strict syllabus isolation
  examType?: "wassce" | "neco" | "utme" // For SSS pool selection
  mode: ChallengeMode                // "live" (30s turn) vs "async" (24h turn)
  status: ChallengeStatus

  playerIds: string[]                // [hostUid] -> [hostUid, guestUid]
  players: Record<string, {
    displayName: string
    photoURL: string | null
    schoolName: string | null
    score: number                    // Correct answers / points
    crowns: string[]                 // Earned subject keys (e.g., ["mathematics", "english"])
    streakInMatch: number            // 0..3 progress toward next crown
    answeredCount: number
    forfeited?: boolean
  }>

  currentTurnUid: string
  roundNumber: number
  turnStartedAt: unknown             // Firestore serverTimestamp()
  turnDurationSeconds: number        // e.g. 25s (live) or 86400s (async)

  // Current active question ONLY (prompt + options, NEVER correctIndex until answered)
  activeQuestion: {
    questionId: string               // Reference ID in local/server JSON banks
    subject: string
    topic: string
    question: string
    options: string[]
    usesLatex: boolean
    startedAt: unknown               // serverTimestamp() when revealed
    answeredOption: number | null
    correctOption: number | null     // Populated ONLY after answer submission
    explanation: string | null       // Populated ONLY after answer submission
    submissionKey: string            // Idempotency guard: `${roundNumber}:${questionId}`
  } | null

  usedQuestionIds: string[]          // Bounded list (max ~30-50 IDs) to prevent repeats
  winnerUid: string | null           // null if draw or ongoing
  statsSettled: boolean              // Prevents double-crediting player stats
  createdAt: unknown
  updatedAt: unknown
  expiresAt: unknown                 // Used for scheduled cleanup
}
```

### 3.2 Access Tiers & Daily Quota Schema (Free: 2/day, Pro: Unlimited)

Challenge access follows a **Freemium Quota Model**:
- **StudyOS Pro Users (`isActivePro === true`):** **Unlimited** Challenge matches per day.
- **Free (Non-Pro) Users:** Limited to **2 Challenge matches per calendar day** (`FREE_DAILY_CHALLENGE_LIMIT = 2`).

#### Zero-Extra-Read Quota Storage (`users/{uid}`)
Rather than creating a separate `challengeQuotas` collection (which would double user reads/writes), store a lightweight field directly on the existing `users/{uid}` document:

```ts
// Added to UserStats in users/{uid}
challengeQuota?: {
  date: string  // UTC YYYY-MM-DD (matching todayISO() in lib/user-stats.ts)
  count: number // Number of Challenge matches consumed on `date` (0..2 for free users)
}
```

Because `/api/challenge/create` and `/api/challenge/join` already read `users/{uid}` inside `runTransaction` to fetch `displayName`, `category`, `isBanned`, and `isPro`, enforcing and incrementing `challengeQuota` requires **zero extra Firestore reads and zero extra documents**.

#### Fair Consumption, Pro Verification & Refund Rules
1. **Server-Side Pro Validation:** Compute `isActivePro` identically to `fetchUserStats` in [lib/user-stats.ts](./lib/user-stats.ts):
   - Active if `user.email === ADMIN_EMAIL`, or `user.isPro === true && (!user.proExpiresAt || Date.parse(user.proExpiresAt) > Date.now())`.
2. **Count Both Create & Join:** Increment `challengeQuota.count` inside the server transaction on **both** `/api/challenge/create` (host) and `/api/challenge/join` (guest) for non-Pro users, so free users cannot bypass the 2/day cap by only joining others' lobbies.
3. **Reset Rule:** When `challengeQuota.date !== todayUTC`, treat the current day's used count as `0` and overwrite `challengeQuota` with `{ date: todayUTC, count: 1 }`.
4. **Refund Unmatched Lobbies:** If a free host cancels a `"waiting"` lobby before any opponent joins (or a `"waiting"` lobby expires unjoined), decrement `challengeQuota.count` by `1` (clamped at `>= 0` if same `date`) so failed invites do not waste their 2 daily slots.
5. **Never Block In-Progress Matches:** Check quota **only** on `/create` and `/join`. `/next-question`, `/answer`, and `/claim-timeout` must always allow active matches to finish even if the user reached `2/2` or their Pro subscription expired mid-match.

### 3.3 Seven Strict Optimization Rules

| Rule | Why It Matters on Spark |
|---|---|
| **1. Store only 1 `activeQuestion` at a time, not 20–50 questions upfront** | Keeps document size `< 2–4 KB` (under Firestore's 1 MiB limit), cuts egress bandwidth, and prevents peeking at future questions in network payloads. |
| **2. Never write countdown timer ticks to Firestore** | Writing a timer every second burns 60 writes/min per match. Store `startedAt = serverTimestamp()` and `turnDurationSeconds`, and compute remaining time locally on the client. |
| **3. Never write presence heartbeats into `gameLobbies`** | Heartbeats waste writes and trigger `onSnapshot` reads for both players. Use `navigator.onLine` / `useNetworkStatus` locally and timeout claims on the turn timestamp. |
| **4. Never attach unbounded `onSnapshot` to the entire `gameLobbies` collection** | If 100 idle users listen to `collection(db, "gameLobbies")`, every single lobby write fans out 100 reads! Only use `onSnapshot` on `doc(db, "gameLobbies", activeLobbyId)`. For public lobby browsing, use manual/button-triggered `getDocs` with `where("status", "==", "waiting")`, `where("category", "==", category)`, `limit(12)`. |
| **5. Detach listeners immediately on exit/completion** | Return the `unsubscribe()` cleanup from `useEffect` and stop listening as soon as `status` becomes `"finished"`, `"forfeited"`, or `"expired"`. |
| **6. No `getDocFromServer` loops on weak connections** | Respect `hooks/use-network-status.ts` and forward errors through `reportFirestoreError` (`lib/quota.ts`) so quota exhaustion gracefully displays `QuotaExceededScreen` instead of spamming retries. |
| **7. Keep `usedQuestionIds` and match length bounded** | Cap matches (e.g., first to 3–5 subject crowns, max 15–20 rounds/questions) so document size and array scans stay small and matches finish quickly. |

### 3.4 Estimated Spark Quota Budget per Match

Assuming a typical 2-player, 12-question duel using the single-document model:
- **Writes per match:** ~15–28 total writes (1 create, 1 join, 12 question-draw + 12 answer-grade or combined turn updates, 1 finish/stats settle).
- **Reads per match:** ~30–60 total reads (server transaction reads + 2 clients receiving `onSnapshot` deltas).
- **Daily Spark Capacity (50k reads / 20k writes):** ~700–1,000 full matches/day before hitting writes (assuming ~20–30% of quota is reserved for existing DMs, Global Chat, Leaderboards, and Exam Quizzes).

---

## 4. Security & Anti-Cheat Hardening (`firestore.rules` Audit)

### 4.1 Critical Vulnerabilities in Current `firestore.rules`

Before launching Challenge Mode, **two existing rules in [firestore.rules](./firestore.rules) must be fixed**:

1. **Open `gameLobbies` Rule (Lines 63–66):**
   ```text
   match /gameLobbies/{lobbyId} {
     allow read, write: if isAuth();
   }
   ```
   Currently, *any* authenticated student can read private lobbies, edit another match's scores, force `winnerUid`, or delete someone else's lobby.
2. **Cross-Player `users/{userId}` Write Rule (Lines 48–53):**
   ```text
   // d) Allow players to increment each other's score/accuracy/question stats during game challenge results
   request.resource.data.diff(resource.data).affectedKeys().hasOnly(['totalCorrect', 'totalQuestions', 'accuracy', 'updatedAt'])
   ```
   Currently, *any* authenticated user can directly send an `updateDoc` against another user's `/users/{uid}` document and arbitrarily inflate `totalCorrect` or `totalQuestions` without playing a valid match.

### 4.2 Target Production Security Rules

When using the recommended **Server-Authoritative Next.js API (`/api/challenge/*` + `firebase-admin`)** architecture:

```text
// 1. In /users/{userId}:
//    - Remove rule (d) (cross-player stats writes) completely.
//      Stats updates from Challenge matches are executed exclusively by firebase-admin.
//    - Protect `challengeQuota` from client tampering alongside `isBanned` and `banReason`:
//      !request.resource.data.diff(resource.data).affectedKeys().hasAny(['isBanned', 'banReason', 'challengeQuota'])

// 2. Lock down gameLobbies/{lobbyId} from direct client writes:
match /gameLobbies/{lobbyId} {
  // Participants can read their own lobby; waiting lobbies can be queried for matchmaking
  allow read: if isAuth() && (
    request.auth.uid in resource.data.playerIds
    || resource.data.status == "waiting"
  );

  // All mutations go through verified Next.js API routes (/api/challenge/*)
  allow create, update, delete: if false;
}
```

### 4.3 Mandatory Server-Side Anti-Cheat Checks (`/api/challenge/*`)

Every API route must enforce:
1. **Authentication & Ban Check:** Verify Firebase ID token (`Authorization: Bearer <token>`), extract `uid` from the verified token (never trust a `uid` from the request body), and reject if `users/{uid}.isBanned === true`.
2. **Tier & Daily Quota Enforcement:** Inside `firestore.runTransaction` on `/create` and `/join`, compute `isActivePro` server-side (`users/{uid}.isPro` + `proExpiresAt`). For non-Pro users, reject with HTTP `403` (`code: "DAILY_CHALLENGE_LIMIT_REACHED"`) if `challengeQuota.date === todayUTC && challengeQuota.count >= 2`.
3. **Participant & Turn Ownership:** Inside `firestore.runTransaction`, assert `uid in lobby.playerIds`, `lobby.status === "active"`, and `lobby.currentTurnUid === uid`.
4. **Hidden Answer Key:** Never include `correctIndex` or `explanation` in `activeQuestion` until the server processes the submission.
5. **Server-Side Clock Enforcement:** Compare `Date.now()` (or Firestore server timestamp) against `activeQuestion.startedAt.toMillis()`. Reject or mark wrong/timed-out if elapsed time exceeds `turnDurationSeconds + NETWORK_GRACE_SECONDS` (e.g., `+3s` latency buffer).
6. **Idempotency Guard:** Require `submissionKey` (`${roundNumber}:${questionId}`) in the POST body and reject if `activeQuestion.answeredOption !== null` or `submissionKey !== activeQuestion.submissionKey`.
7. **Abuse & Farming Limits:**
   - Limit each user to max `3` concurrent `"waiting"` or `"active"` lobbies (`where("playerIds", "array-contains", uid)`).
   - Prevent leaderboard farming by either keeping a dedicated `challengeStats` map (`{ wins, losses, draws, rating }`) separate from Exam Practice accuracy, **or** capping ranked leaderboard credit per opponent per day (e.g., max 3 ranked matches against the same `opponentUid` per 24h) and requiring a minimum number of questions answered before awarding a win.

---

## 5. Curriculum, Question Pools & Fair Matchmaking

### 5.1 Syllabus Isolation (`JSS` vs `SSS`)
- Always read each player's `category` (`"JSS" | "SSS"`) from `users/{uid}` ([lib/user-stats.ts](./lib/user-stats.ts)).
- **Do not match JSS and SSS students together** in standard ranked challenges unless an explicit "Open Cross-Level" friendly mode is selected, as curricula differ significantly.

### 5.2 Validated Subject Pools (No Broken Rounds)
- **JSS Matches:** Draw from `SUBJECTS` ([lib/question-types.ts](./lib/question-types.ts)) and `MASTER_CURRICULUM` ([lib/curriculum.ts](./lib/curriculum.ts)).
- **SSS Matches:** Strictly restrict selectable/wheel subjects using `AVAILABLE_SSS_OBJECTIVE_SUBJECTS` and `isSSSPaperAvailable(...)` in [lib/sss-config.ts](./lib/sss-config.ts). Currently, only `neco` has populated objective JSON banks (`agriculture`, `biology`, `chemistry`, `crk`, `economics`, `english`, `government`); `wassce` and `utme` arrays are empty and **must not** be spun by the challenge wheel until their JSON banks are populated.
- **No-Repeat & Option Shuffling:** Exclude `lobby.usedQuestionIds` when sampling the next question. If shuffling options (`A/B/C/D`), record the permutation server-side (e.g., in a server-only private field or private subcollection `gameLobbies/{id}/_private/state` unreadable by clients) so grading uses the exact shuffled order the player saw!

> [!CAUTION]
> **Critical Security Detail:** If you store the shuffled option order or `correctIndex` on the main `gameLobbies/{lobbyId}` document while a question is active, any client subscribed to `onSnapshot` can inspect the raw JSON payload in browser DevTools. Keep `correctIndex` strictly on the server (or in a `allow read, write: if false` subcollection like `gameLobbies/{lobbyId}/serverState/current`) until the answer is submitted.

### 5.3 Math & LaTeX Rendering
- Questions with `usesLatex: true` (especially JSS/SSS Mathematics, Chemistry, Physics) **must** render both prompts, options, and post-answer explanations through [MathText](./components/math-text.tsx) so KaTeX formatting matches Exam Practice mode.

---

## 6. Gameplay Mechanics, Latency & Reliability Standards

### 6.1 State Machine Transitions

```mermaid
stateDiagram-v2
    [*] --> waiting: Host creates lobby
    waiting --> expired: No guest joins within 15m
    waiting --> active: Guest joins (server assigns Turn 1)
    active --> active: Turn answered / crown earned / turn passes
    active --> finished: Player reaches target crowns OR max rounds reached
    active --> forfeited: Player resigns OR exceeds turn timeout (claimed)
    finished --> [*]
    forfeited --> [*]
    expired --> [*]
```

### 6.2 Handling Slow Networks, Double-Taps & Disconnects
- **Optimistic Input Lock:** The instant a user taps an option (`A/B/C/D`), immediately disable all option buttons and show a subtle pending indicator while awaiting the `/api/challenge/answer` response. Never allow multiple submissions for the same `submissionKey`.
- **Network Drop Recovery:** Rely on [useNetworkStatus](./hooks/use-network-status.ts). If the player goes offline mid-turn, show a reconnection banner; when `onSnapshot` resumes on reconnect, the client automatically rehydrates the exact server state (`roundNumber`, `activeQuestion`, `remainingSeconds`).
- **Live vs. Async Timeout Claiming:**
  - In **Live Mode** (e.g., 25s per question): if Player A fails to answer before `startedAt + 25s + 3s grace`, Player B's client enables a **"Claim Timeout / Advance Turn"** button (or auto-triggers `/api/challenge/claim-timeout` once after expiry) so a disconnected player never soft-locks the match.
  - In **Async Mode** (Trivia Crack classic, 24h turn limit): when Player A completes their turn and play passes to Player B, trigger an FCM push notification via `getAdminMessaging()` ([lib/firebase-admin.ts](./lib/firebase-admin.ts)) so Player B returns without keeping the app open.
- **Educational Feedback Loop:** After each question resolves (`correctOption !== null`), show the explanation (`activeQuestion.explanation`) for at least 2–3 seconds (or until the player taps "Continue") so the game reinforces learning rather than pure guessing.

---

## 7. Frontend Bundle & UI Performance Checklist

- **Dynamic Imports:** Load `ChallengeHub`, `ChallengeArena`, and any question-bank helpers lazily with `next/dynamic` (never statically import `MASTER_CURRICULUM` or `Json/*` in `app/layout.tsx` or `app/page.tsx`).
- **Quota & Pro Tier UX:**
  - Show remaining daily duels for free users (`"2/2 left today"`, `"1/2 left today"`, `"0/2 left today"`) and an `"Unlimited"` `Crown` badge for active Pro users.
  - On `DAILY_CHALLENGE_LIMIT_REACHED`, render a clean upgrade prompt using `Crown` (never `Sparkles`) linking to `ProView`, while allowing any already-active matches to finish.
  - When shipped, update [components/pro-view.tsx](./components/pro-view.tsx) to list `"2 Game Study Challenges / day"` under free features (`FEATURES_FREE_JSS` / `FEATURES_FREE_SSS`) and mark `"Unlimited Game Study Challenges"` (`active: true`) under Pro features.
- **Animations & Audio:** Keep wheel spin and victory animations GPU-composited (`transform`, `opacity` via `framer-motion` or CSS transitions). Preload small UI sound effects lazily only after entering the arena, with a mute toggle respected across sessions.
- **Mobile-First Ergonomics:** Answer cards must have a minimum `44px–48px` tap target height, readable contrast in Light Mode (default) and Dark Mode, and `user-select: none` on active quiz timers/buttons without blocking desktop keyboard shortcuts.
- **Responsive Layout:** Support full-width stacked view on mobile (`< 768px`) and centered arena layout (`max-w-2xl` / `max-w-3xl`) inside the desktop shell (`>= 1024px`).

---

## 8. Maintenance, Cleanup & Pre-Launch Verification

### 8.1 Bounded Data Lifecycle (Preventing Storage & Delete Spikes)
- **Waiting Lobbies:** Expire after `15 minutes` if unjoined (`status: "expired"`).
- **Finished / Expired Lobbies:** Periodically prune documents older than `14 days` in small batches (`limit(200)`) from an admin tool or scheduled endpoint so total Firestore storage stays far below Spark's `1 GiB` cap and daily deletes stay far below `20,000/day`.

### 8.2 Pre-Launch Verification Checklist
- [ ] **Security Rules Verified:** `firestore.rules` blocks direct client writes to `gameLobbies`, removes cross-user `/users/{uid}` stat updates, and blocks client modification of `challengeQuota`; verified in Firebase Rules Emulator or unit tests.
- [ ] **Daily Limit & Pro Tier Tested:** Free users are capped at `2` matches/day across both `/create` and `/join`, receive refunds when cancelling unmatched `"waiting"` lobbies, and active Pro users (`!proExpiresAt` or unexpired) have unlimited access.
- [ ] **No Answer Leaks:** Network inspection confirms `correctIndex` and `explanation` are absent from `gameLobbies/{lobbyId}` snapshots before `/api/challenge/answer` resolves.
- [ ] **Race Condition Tested:** Concurrent `join` requests from two guests result in exactly one accepted `player2` and a clean `409` rejection for the second.
- [ ] **Idempotency Tested:** Submitting the same `submissionKey` twice awards points/crowns at most once.
- [ ] **Streak & Data Loss Guardrail Tested:** Completing or forfeiting a Challenge match does **not** alter `currentStreak`, `longestStreak`, or decrease any stat in `users/{uid}`.
- [ ] **Offline & Quota Tested:** Turning off network mid-match does not queue conflicting stats writes; quota errors trigger `reportFirestoreError` (`lib/quota.ts`) and `QuotaExceededScreen`.
- [ ] **UI Rules Verified:** Zero occurrences of `Sparkles` icon; Light Mode default intact; Challenge components loaded via `next/dynamic`.
