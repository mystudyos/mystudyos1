import { beforeEach, describe, it } from "node:test"
import assert from "node:assert/strict"
import { NextRequest } from "next/server"
import {
  mockDb,
  mockTokens,
  resetMockEnvironment,
  sentPushMessages,
} from "./mock-firebase-admin"
import { POST as createRoute } from "@/app/api/challenge/create/route"
import { POST as joinRoute } from "@/app/api/challenge/join/route"
import { POST as cancelRoute } from "@/app/api/challenge/cancel/route"
import { POST as spinRoute } from "@/app/api/challenge/spin/route"
import { POST as answerRoute } from "@/app/api/challenge/answer/route"
import { POST as forfeitRoute } from "@/app/api/challenge/forfeit/route"
import { POST as claimTimeoutRoute } from "@/app/api/challenge/claim-timeout/route"
import { GET as cleanupGetRoute, POST as cleanupPostRoute } from "@/app/api/challenge/cleanup/route"
import {
  ASYNC_TURN_DURATION_SECONDS,
  QUESTION_GRACE_SECONDS,
  QUESTION_TIME_LIMIT_SECONDS,
  todayChallengeDateUTC,
} from "@/lib/challenge-types"
import { drawServerQuestion } from "@/lib/challenge-server-questions"
import { ADMIN_EMAIL } from "@/lib/constants"

function makeJsonReq(url: string, body?: unknown, token?: string, headers?: Record<string, string>) {
  return new NextRequest(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(headers || {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
}

async function seedUser(
  uid: string,
  overrides: Record<string, any> = {},
  email = `${uid}@student.test`
) {
  mockTokens.set(`tok-${uid}`, { uid, email })
  await mockDb.collection("users").doc(uid).set({
    uid,
    email,
    displayName: `Student ${uid}`,
    category: "JSS",
    isPro: false,
    currentStreak: 4,
    longestStreak: 7,
    totalQuestions: 50,
    totalCorrect: 40,
    quizzesTaken: 5,
    achievements: ["first-quiz"],
    fcmToken: `fcm-${uid}`,
    ...overrides,
  })
}

describe("Challenge API Server-Authoritative Integration", () => {
  beforeEach(() => {
    resetMockEnvironment()
    delete process.env.CRON_SECRET
  })

  it("enforces auth, ban checks, and daily 2/day free quota across create & join", async () => {
    await seedUser("host1")
    await seedUser("guest1")
    await seedUser("banned1", { isBanned: true })

    // Unauthenticated rejected
    const unauthRes = await createRoute(makeJsonReq("http://localhost/api/challenge/create", {}))
    assert.equal(unauthRes.status, 401)

    // Banned rejected
    const bannedRes = await createRoute(
      makeJsonReq("http://localhost/api/challenge/create", { category: "JSS" }, "tok-banned1")
    )
    assert.equal(bannedRes.status, 403)

    // Host creates 1st match (quota: 1/2)
    const c1 = await createRoute(
      makeJsonReq("http://localhost/api/challenge/create", { category: "JSS" }, "tok-host1")
    )
    assert.equal(c1.status, 201)
    const d1 = await c1.json()
    assert.equal(d1.remainingDaily, 1)

    // Host creates 2nd match (quota: 2/2)
    const c2 = await createRoute(
      makeJsonReq("http://localhost/api/challenge/create", { category: "JSS" }, "tok-host1")
    )
    assert.equal(c2.status, 201)
    const d2 = await c2.json()
    assert.equal(d2.remainingDaily, 0)

    // 3rd attempt blocked by daily limit
    const c3 = await createRoute(
      makeJsonReq("http://localhost/api/challenge/create", { category: "JSS" }, "tok-host1")
    )
    assert.equal(c3.status, 403)
    const d3 = await c3.json()
    assert.equal(d3.code, "DAILY_CHALLENGE_LIMIT_REACHED")

    // Host cancels 2nd match -> refunded to 1/2
    const cancelRes = await cancelRoute(
      makeJsonReq(
        "http://localhost/api/challenge/cancel",
        { lobbyId: d2.lobby.id },
        "tok-host1"
      )
    )
    assert.equal(cancelRes.status, 200)

    // Guest joins 1st match (consumes guest slot 1/2); host is NOT blocked from playing active match even if at 2/2
    const j1 = await joinRoute(
      makeJsonReq(
        "http://localhost/api/challenge/join",
        { lobbyId: d1.lobby.id, category: "JSS" },
        "tok-guest1"
      )
    )
    assert.equal(j1.status, 200)

    // Host creates another match using refunded slot -> succeeds (back to 2/2)
    const c4 = await createRoute(
      makeJsonReq("http://localhost/api/challenge/create", { category: "JSS" }, "tok-host1")
    )
    assert.equal(c4.status, 201)
    assert.equal((await c4.json()).remainingDaily, 0)
  })

  it("grants unlimited access to active Pro and admin users, and blocks expired Pro", async () => {
    await seedUser("pro-perm", { isPro: true, proExpiresAt: null })
    await seedUser("pro-exp", {
      isPro: true,
      proExpiresAt: new Date(Date.now() - 60_000).toISOString(),
    })
    await seedUser("admin", { isPro: false }, ADMIN_EMAIL)

    for (let i = 0; i < 3; i++) {
      const res = await createRoute(
        makeJsonReq("http://localhost/api/challenge/create", { category: "JSS" }, "tok-pro-perm")
      )
      assert.equal(res.status, 201)
      assert.equal((await res.json()).remainingDaily, "unlimited")
    }

    const adminRes = await createRoute(
      makeJsonReq("http://localhost/api/challenge/create", { category: "JSS" }, "tok-admin")
    )
    assert.equal(adminRes.status, 201)
    assert.equal((await adminRes.json()).remainingDaily, "unlimited")

    // Expired Pro is capped at 2/day
    await createRoute(
      makeJsonReq("http://localhost/api/challenge/create", { category: "JSS" }, "tok-pro-exp")
    )
    await createRoute(
      makeJsonReq("http://localhost/api/challenge/create", { category: "JSS" }, "tok-pro-exp")
    )
    const exp3 = await createRoute(
      makeJsonReq("http://localhost/api/challenge/create", { category: "JSS" }, "tok-pro-exp")
    )
    assert.equal(exp3.status, 403)
  })

  it("handles concurrent join race condition atomically without consuming loser quota", async () => {
    await seedUser("host")
    await seedUser("g1")
    await seedUser("g2")

    const created = await (
      await createRoute(
        makeJsonReq("http://localhost/api/challenge/create", { category: "JSS" }, "tok-host")
      )
    ).json()

    const [r1, r2] = await Promise.all([
      joinRoute(
        makeJsonReq(
          "http://localhost/api/challenge/join",
          { lobbyId: created.lobby.id, category: "JSS" },
          "tok-g1"
        )
      ),
      joinRoute(
        makeJsonReq(
          "http://localhost/api/challenge/join",
          { lobbyId: created.lobby.id, category: "JSS" },
          "tok-g2"
        )
      ),
    ])

    const statuses = [r1.status, r2.status].sort()
    assert.deepEqual(statuses, [200, 409])

    const loserRes = r1.status === 409 ? r1 : r2
    const winnerUid = r1.status === 200 ? "g1" : "g2"
    const loserUid = winnerUid === "g1" ? "g2" : "g1"

    assert.equal((await loserRes.json()).code, "LOBBY_UNAVAILABLE")

    const winnerUser = (await mockDb.collection("users").doc(winnerUid).get()).data()!
    const loserUser = (await mockDb.collection("users").doc(loserUid).get()).data()!
    assert.equal(winnerUser.challengeQuota.count, 1)
    assert.equal(loserUser.challengeQuota, undefined)
  })

  it("enforces strict JSS (BECE) vs SSS (NECO/WAEC/JAMB) gating and max concurrent lobbies", async () => {
    await seedUser("jss-host", { category: "JSS" })
    await seedUser("sss-guest", { category: "SSS" })

    // Spoofing body.category cannot bypass user's registered category on /create
    const spoofCreateJss = await createRoute(
      makeJsonReq("http://localhost/api/challenge/create", { category: "SSS" }, "tok-jss-host")
    )
    assert.equal(spoofCreateJss.status, 403)
    assert.equal((await spoofCreateJss.json()).code, "CATEGORY_MISMATCH")

    const spoofCreateSss = await createRoute(
      makeJsonReq("http://localhost/api/challenge/create", { category: "JSS" }, "tok-sss-guest")
    )
    assert.equal(spoofCreateSss.status, 403)
    assert.equal((await spoofCreateSss.json()).code, "CATEGORY_MISMATCH")

    // Direct challenge across JSS -> SSS is blocked
    const crossDirect = await createRoute(
      makeJsonReq(
        "http://localhost/api/challenge/create",
        { category: "JSS", visibility: "direct", targetOpponentUid: "sss-guest" },
        "tok-jss-host"
      )
    )
    assert.equal(crossDirect.status, 403)
    assert.equal((await crossDirect.json()).code, "CATEGORY_MISMATCH")

    // Unavailable SSS exam pools (WAEC / JAMB) are blocked while NECO is allowed
    const waecRes = await createRoute(
      makeJsonReq(
        "http://localhost/api/challenge/create",
        { category: "SSS", examType: "wassce" },
        "tok-sss-guest"
      )
    )
    assert.equal(waecRes.status, 400)
    assert.equal((await waecRes.json()).code, "EXAM_TYPE_UNAVAILABLE")

    const jambRes = await createRoute(
      makeJsonReq(
        "http://localhost/api/challenge/create",
        { category: "SSS", examType: "utme" },
        "tok-sss-guest"
      )
    )
    assert.equal(jambRes.status, 400)
    assert.equal((await jambRes.json()).code, "EXAM_TYPE_UNAVAILABLE")

    const necoRes = await createRoute(
      makeJsonReq(
        "http://localhost/api/challenge/create",
        { category: "SSS", examType: "neco" },
        "tok-sss-guest"
      )
    )
    assert.equal(necoRes.status, 201)
    assert.equal((await necoRes.json()).lobby.examType, "neco")

    // Valid JSS lobby created by JSS host
    const jssLobby = await (
      await createRoute(
        makeJsonReq("http://localhost/api/challenge/create", { category: "JSS" }, "tok-jss-host")
      )
    ).json()

    // SSS user cannot join JSS lobby even if spoofing body.category: "JSS"
    const spoofJoin = await joinRoute(
      makeJsonReq(
        "http://localhost/api/challenge/join",
        { lobbyId: jssLobby.lobby.id, category: "JSS" },
        "tok-sss-guest"
      )
    )
    assert.equal(spoofJoin.status, 403)
    assert.equal((await spoofJoin.json()).code, "CATEGORY_MISMATCH")

    const mismatch = await joinRoute(
      makeJsonReq(
        "http://localhost/api/challenge/join",
        { lobbyId: jssLobby.lobby.id, category: "SSS" },
        "tok-sss-guest"
      )
    )
    assert.equal(mismatch.status, 403)
    assert.equal((await mismatch.json()).code, "CATEGORY_MISMATCH")

    // Even if a lobby document had mismatched participant, /spin enforces category match
    await mockDb.collection("gameLobbies").doc("tampered_lobby").set({
      id: "tampered_lobby",
      category: "SSS",
      examType: "neco",
      status: "active",
      playerIds: ["jss-host", "sss-guest"],
      players: {
        "jss-host": { displayName: "JSS", photoURL: null, schoolName: null, score: 0, crowns: [], streakInMatch: 0, answeredCount: 0 },
        "sss-guest": { displayName: "SSS", photoURL: null, schoolName: null, score: 0, crowns: [], streakInMatch: 0, answeredCount: 0 },
      },
      wheelSubjects: [{ key: "biology", label: "Biology", shortLabel: "Biology", accentHex: "#34d399" }],
      currentTurnUid: "jss-host",
      roundNumber: 1,
      questionsInCurrentTurn: 0,
      turnStartedAtMs: Date.now(),
      turnDurationSeconds: ASYNC_TURN_DURATION_SECONDS,
      activeQuestion: null,
      usedQuestionIds: [],
    })
    const crossSpin = await spinRoute(
      makeJsonReq("http://localhost/api/challenge/spin", { lobbyId: "tampered_lobby" }, "tok-jss-host")
    )
    assert.equal(crossSpin.status, 403)
    assert.equal((await crossSpin.json()).code, "CATEGORY_MISMATCH")

    // Pro user hits MAX_OPEN_LOBBIES_PER_USER = 3
    await seedUser("pro-spam", { isPro: true })
    for (let i = 0; i < 3; i++) {
      const r = await createRoute(
        makeJsonReq("http://localhost/api/challenge/create", { category: "JSS" }, "tok-pro-spam")
      )
      assert.equal(r.status, 201)
    }
    const r4 = await createRoute(
      makeJsonReq("http://localhost/api/challenge/create", { category: "JSS" }, "tok-pro-spam")
    )
    assert.equal(r4.status, 429)
    assert.equal((await r4.json()).code, "TOO_MANY_ACTIVE_LOBBIES")
  })

  it("hides answer keys on spin, grades idempotently, and never alters Exam Practice streaks", async () => {
    await seedUser("p1", { isPro: true, currentStreak: 9, longestStreak: 12, totalQuestions: 100, totalCorrect: 80, quizzesTaken: 10 })
    await seedUser("p2", { isPro: true, currentStreak: 3, longestStreak: 5, totalQuestions: 20, totalCorrect: 15, quizzesTaken: 2 })

    const created = await (
      await createRoute(
        makeJsonReq("http://localhost/api/challenge/create", { category: "JSS" }, "tok-p1")
      )
    ).json()

    await joinRoute(
      makeJsonReq(
        "http://localhost/api/challenge/join",
        { lobbyId: created.lobby.id, category: "JSS" },
        "tok-p2"
      )
    )

    // P2 takes Turn 1 (joiner goes first)
    const spinRes = await spinRoute(
      makeJsonReq("http://localhost/api/challenge/spin", { lobbyId: created.lobby.id }, "tok-p2")
    )
    assert.equal(spinRes.status, 200)
    const spinBody = await spinRes.json()

    // Verify zero answer key leak on public lobby document
    assert.equal(spinBody.activeQuestion.correctOption, null)
    assert.equal(spinBody.activeQuestion.explanation, null)

    const publicLobby = (await mockDb.collection("gameLobbies").doc(created.lobby.id).get()).data()!
    assert.equal(publicLobby.activeQuestion.correctOption, null)
    assert.equal(publicLobby.activeQuestion.explanation, null)

    // Verify private serverState holds answer key
    const serverState = (
      await mockDb
        .collection("gameLobbies")
        .doc(created.lobby.id)
        .collection("serverState")
        .doc("current")
        .get()
    ).data()!
    assert.equal(typeof serverState.correctOption, "number")
    assert.equal(serverState.submissionKey, spinBody.activeQuestion.submissionKey)

    // Submit correct answer twice (idempotency test)
    const ans1 = await answerRoute(
      makeJsonReq(
        "http://localhost/api/challenge/answer",
        {
          lobbyId: created.lobby.id,
          submissionKey: spinBody.activeQuestion.submissionKey,
          selectedOption: serverState.correctOption,
        },
        "tok-p2"
      )
    )
    assert.equal(ans1.status, 200)
    const ans1Body = await ans1.json()
    assert.equal(ans1Body.lobby.players.p2.score, 10)
    assert.equal(ans1Body.lobby.activeQuestion.correctOption, serverState.correctOption)

    const ans2 = await answerRoute(
      makeJsonReq(
        "http://localhost/api/challenge/answer",
        {
          lobbyId: created.lobby.id,
          submissionKey: spinBody.activeQuestion.submissionKey,
          selectedOption: serverState.correctOption,
        },
        "tok-p2"
      )
    )
    assert.equal(ans2.status, 200)
    const ans2Body = await ans2.json()
    assert.equal(ans2Body.idempotent, true)
    assert.equal(ans2Body.lobby.players.p2.score, 10)

    // P2 forfeits match -> settles challengeStats only, leaving Exam Practice streaks intact
    const forfeitRes = await forfeitRoute(
      makeJsonReq(
        "http://localhost/api/challenge/forfeit",
        { lobbyId: created.lobby.id },
        "tok-p2"
      )
    )
    assert.equal(forfeitRes.status, 200)
    const forfeitBody = await forfeitRes.json()
    assert.equal(forfeitBody.lobby.winnerUid, "p1")
    assert.equal(forfeitBody.lobby.statsSettled, true)

    const p1After = (await mockDb.collection("users").doc("p1").get()).data()!
    const p2After = (await mockDb.collection("users").doc("p2").get()).data()!

    assert.deepEqual(p1After.challengeStats, { wins: 1, matchesPlayed: 1 })
    assert.deepEqual(p2After.challengeStats, { losses: 1, matchesPlayed: 1 })
    assert.equal(p1After.currentStreak, 9)
    assert.equal(p1After.longestStreak, 12)
    assert.equal(p1After.totalQuestions, 100)
    assert.equal(p2After.currentStreak, 3)
    assert.equal(p2After.longestStreak, 5)
    assert.equal(p2After.quizzesTaken, 2)
    assert.ok(sentPushMessages.length >= 2)
  })

  it("prevents question skipping on spin timeout and resolves claim-timeout", async () => {
    await seedUser("u1", { isPro: true })
    await seedUser("u2", { isPro: true })

    const created = await (
      await createRoute(
        makeJsonReq("http://localhost/api/challenge/create", { category: "JSS" }, "tok-u1")
      )
    ).json()
    await joinRoute(
      makeJsonReq(
        "http://localhost/api/challenge/join",
        { lobbyId: created.lobby.id, category: "JSS" },
        "tok-u2"
      )
    )

    await spinRoute(
      makeJsonReq("http://localhost/api/challenge/spin", { lobbyId: created.lobby.id }, "tok-u2")
    )

    // Backdate activeQuestion.startedAtMs beyond 45s + 5s grace
    const lobbyRef = mockDb.collection("gameLobbies").doc(created.lobby.id)
    const snap = (await lobbyRef.get()).data()!
    await lobbyRef.set(
      {
        activeQuestion: {
          ...snap.activeQuestion,
          startedAtMs: Date.now() - (QUESTION_TIME_LIMIT_SECONDS + QUESTION_GRACE_SECONDS + 5) * 1000,
        },
      },
      { merge: true }
    )

    // u2 tries to re-spin to skip -> 409 QUESTION_TIMED_OUT and turn passes to u1
    const respin = await spinRoute(
      makeJsonReq("http://localhost/api/challenge/spin", { lobbyId: created.lobby.id }, "tok-u2")
    )
    assert.equal(respin.status, 409)
    const respinBody = await respin.json()
    assert.equal(respinBody.code, "QUESTION_TIMED_OUT")
    assert.equal(respinBody.lobby.currentTurnUid, "u1")

    // Now u1 exceeds 24h turn window -> u2 claims timeout forfeit
    await lobbyRef.set(
      {
        turnStartedAtMs: Date.now() - (ASYNC_TURN_DURATION_SECONDS + 10) * 1000,
      },
      { merge: true }
    )
    const claimRes = await claimTimeoutRoute(
      makeJsonReq(
        "http://localhost/api/challenge/claim-timeout",
        { lobbyId: created.lobby.id },
        "tok-u2"
      )
    )
    assert.equal(claimRes.status, 200)
    const claimBody = await claimRes.json()
    assert.equal(claimBody.resolution, "turn_forfeited")
    assert.equal(claimBody.lobby.winnerUid, "u2")
  })

  it("refunds free host slot on expired waiting join and via scheduled cleanup, and prunes >14d lobbies", async () => {
    await seedUser("free-host")
    await seedUser("guest")
    await seedUser("admin", {}, ADMIN_EMAIL)

    const c1 = await (
      await createRoute(
        makeJsonReq("http://localhost/api/challenge/create", { category: "JSS" }, "tok-free-host")
      )
    ).json()
    const c2 = await (
      await createRoute(
        makeJsonReq("http://localhost/api/challenge/create", { category: "JSS" }, "tok-free-host")
      )
    ).json()

    // Expire both waiting lobbies
    const pastMs = Date.now() - 10_000
    await mockDb.collection("gameLobbies").doc(c1.lobby.id).set({ expiresAtMs: pastMs }, { merge: true })
    await mockDb.collection("gameLobbies").doc(c2.lobby.id).set({ expiresAtMs: pastMs }, { merge: true })

    // Lazy expiration via /join refunds 1 slot (2 -> 1)
    const expiredJoin = await joinRoute(
      makeJsonReq(
        "http://localhost/api/challenge/join",
        { lobbyId: c1.lobby.id, category: "JSS" },
        "tok-guest"
      )
    )
    assert.equal(expiredJoin.status, 410)
    const afterLazy = (await mockDb.collection("users").doc("free-host").get()).data()!
    assert.equal(afterLazy.challengeQuota.count, 1)
    assert.equal(afterLazy.challengeQuota.date, todayChallengeDateUTC())

    // Unauthorized cleanup rejected
    const unauthCleanup = await cleanupPostRoute(
      makeJsonReq("http://localhost/api/challenge/cleanup", {}, "tok-guest")
    )
    assert.equal(unauthCleanup.status, 403)

    // Seed an old >14d finished lobby with serverState/current
    const oldMs = Date.now() - 15 * 24 * 60 * 60 * 1000
    await mockDb.collection("gameLobbies").doc("old_finished").set({
      id: "old_finished",
      status: "finished",
      updatedAtMs: oldMs,
      playerIds: ["free-host", "guest"],
    })
    await mockDb
      .collection("gameLobbies")
      .doc("old_finished")
      .collection("serverState")
      .doc("current")
      .set({ correctOption: 1 })

    // Admin cleanup expires c2 (refunding 1 -> 0) and prunes old_finished + its serverState
    const adminCleanup = await cleanupPostRoute(
      makeJsonReq("http://localhost/api/challenge/cleanup", {}, "tok-admin")
    )
    assert.equal(adminCleanup.status, 200)
    const cleanupBody = await adminCleanup.json()
    assert.equal(cleanupBody.expiredCount, 1)
    assert.equal(cleanupBody.refundedCount, 1)
    assert.equal(cleanupBody.prunedCount, 1)

    const afterCleanupHost = (await mockDb.collection("users").doc("free-host").get()).data()!
    assert.equal(afterCleanupHost.challengeQuota.count, 0)
    assert.equal((await mockDb.collection("gameLobbies").doc("old_finished").get()).exists, false)
    assert.equal(
      (
        await mockDb
          .collection("gameLobbies")
          .doc("old_finished")
          .collection("serverState")
          .doc("current")
          .get()
      ).exists,
      false
    )

    // CRON_SECRET GET also works
    process.env.CRON_SECRET = "test-cron-secret-123"
    const cronRes = await cleanupGetRoute(
      new NextRequest("http://localhost/api/challenge/cleanup", {
        method: "GET",
        headers: { authorization: "Bearer test-cron-secret-123" },
      })
    )
    assert.equal(cronRes.status, 200)
    assert.equal((await cronRes.json()).actor, "cron")
  })

  it("draws valid SSS NECO and JSS questions without repeating usedQuestionIds", () => {
    const q1 = drawServerQuestion("SSS", "biology", [])
    assert.ok(q1)
    assert.ok(q1.options.length >= 2)
    assert.ok(q1.correctOption >= 0 && q1.correctOption < q1.options.length)

    const q2 = drawServerQuestion("JSS", "mathematics", [q1.questionId])
    assert.ok(q2)
    assert.equal(q2.usesLatex, true)
    assert.notEqual(q2.questionId, q1.questionId)
  })
})
