/**
 * In-memory transactional Firestore, Auth, and Messaging mock for Challenge API tests.
 * Supports optimistic concurrency transactions, subcollections, FieldValue sentinels, and batches.
 */
interface StoredDoc {
  data: Record<string, any>
  version: number
}

function cloneData<T>(val: T): T {
  return val === undefined ? val : structuredClone(val)
}

function applyFieldSentinels(
  existing: Record<string, any> | undefined,
  patch: Record<string, any>,
  nowMs: number
): Record<string, any> {
  const out: Record<string, any> = existing ? cloneData(existing) : {}
  for (const [key, value] of Object.entries(patch)) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const ctorName = value.constructor?.name
      if (ctorName === "ServerTimestampTransform") {
        out[key] = nowMs
        continue
      }
      if (ctorName === "NumericIncrementTransform") {
        const prev = typeof out[key] === "number" ? out[key] : 0
        out[key] = prev + Number((value as any).operand || 0)
        continue
      }
      out[key] = applyFieldSentinels(
        existing && typeof existing[key] === "object" ? existing[key] : undefined,
        value,
        nowMs
      )
      continue
    }
    out[key] = cloneData(value)
  }
  return out
}

function matchesFilter(
  docData: Record<string, any>,
  field: string,
  op: string,
  value: any
): boolean {
  const actual = docData[field]
  switch (op) {
    case "==":
      return actual === value
    case "!=":
      return actual !== value
    case "<=":
      return typeof actual === "number" && actual <= value
    case "<":
      return typeof actual === "number" && actual < value
    case ">=":
      return typeof actual === "number" && actual >= value
    case ">":
      return typeof actual === "number" && actual > value
    case "array-contains":
      return Array.isArray(actual) && actual.includes(value)
    default:
      throw new Error(`Unsupported query operator in mock: ${op}`)
  }
}

class MockDocSnapshot {
  readonly id: string
  readonly ref: MockDocRef
  private readonly _data: Record<string, any> | undefined

  constructor(ref: MockDocRef, data: Record<string, any> | undefined) {
    this.ref = ref
    this.id = ref.id
    this._data = data ? cloneData(data) : undefined
  }

  get exists(): boolean {
    return this._data !== undefined
  }

  data(): Record<string, any> | undefined {
    return this._data ? cloneData(this._data) : undefined
  }
}

class MockQuerySnapshot {
  readonly docs: MockDocSnapshot[]
  constructor(docs: MockDocSnapshot[]) {
    this.docs = docs
  }
  get empty(): boolean {
    return this.docs.length === 0
  }
  get size(): number {
    return this.docs.length
  }
  forEach(cb: (doc: MockDocSnapshot) => void): void {
    this.docs.forEach(cb)
  }
}

export class MockDocRef {
  readonly id: string
  readonly path: string
  private readonly db: MockFirestore

  constructor(db: MockFirestore, docPath: string) {
    this.db = db
    this.path = docPath
    const parts = docPath.split("/")
    this.id = parts[parts.length - 1]
  }

  collection(subName: string): MockCollectionRef {
    return new MockCollectionRef(this.db, `${this.path}/${subName}`)
  }

  async get(): Promise<MockDocSnapshot> {
    const entry = this.db._getRaw(this.path)
    return new MockDocSnapshot(this, entry?.data)
  }

  async set(data: Record<string, any>, options?: { merge?: boolean }): Promise<void> {
    this.db._write(this.path, data, options?.merge ? "merge" : "set")
  }
}

class MockQuery {
  protected readonly db: MockFirestore
  protected readonly colPath: string
  protected readonly filters: Array<{ field: string; op: string; value: any }>
  protected readonly limitCount: number | null

  constructor(
    db: MockFirestore,
    colPath: string,
    filters: Array<{ field: string; op: string; value: any }> = [],
    limitCount: number | null = null
  ) {
    this.db = db
    this.colPath = colPath
    this.filters = filters
    this.limitCount = limitCount
  }

  where(field: string, op: string, value: any): MockQuery {
    return new MockQuery(
      this.db,
      this.colPath,
      [...this.filters, { field, op, value }],
      this.limitCount
    )
  }

  limit(n: number): MockQuery {
    return new MockQuery(this.db, this.colPath, this.filters, n)
  }

  async get(): Promise<MockQuerySnapshot> {
    const matched = this.db._queryDocs(this.colPath, this.filters, this.limitCount)
    return new MockQuerySnapshot(matched)
  }

  _collectPaths(): Array<{ ref: MockDocRef; version: number; data: Record<string, any> }> {
    return this.db._queryRaw(this.colPath, this.filters, this.limitCount)
  }
}

class MockCollectionRef extends MockQuery {
  constructor(db: MockFirestore, colPath: string) {
    super(db, colPath)
  }

  doc(id?: string): MockDocRef {
    const resolvedId = id || this.db._nextAutoId()
    return new MockDocRef(this.db, `${this.colPath}/${resolvedId}`)
  }
}

class MockTransaction {
  private readonly db: MockFirestore
  private readonly readVersions = new Map<string, number>()
  private readonly pendingWrites: Array<{
    type: "set" | "merge" | "update" | "delete"
    path: string
    data?: Record<string, any>
  }> = []

  constructor(db: MockFirestore) {
    this.db = db
  }

  async get(target: MockDocRef | MockQuery): Promise<any> {
    if (target instanceof MockDocRef) {
      await Promise.resolve()
      const entry = this.db._getRaw(target.path)
      if (!this.readVersions.has(target.path)) {
        this.readVersions.set(target.path, entry?.version ?? 0)
      }
      return new MockDocSnapshot(target, entry?.data)
    }
    await Promise.resolve()
    const rawMatches = target._collectPaths()
    const snaps = rawMatches.map((m) => {
      if (!this.readVersions.has(m.ref.path)) {
        this.readVersions.set(m.ref.path, m.version)
      }
      return new MockDocSnapshot(m.ref, m.data)
    })
    return new MockQuerySnapshot(snaps)
  }

  set(ref: MockDocRef, data: Record<string, any>, options?: { merge?: boolean }): this {
    this.pendingWrites.push({
      type: options?.merge ? "merge" : "set",
      path: ref.path,
      data,
    })
    return this
  }

  update(ref: MockDocRef, data: Record<string, any>): this {
    this.pendingWrites.push({
      type: "update",
      path: ref.path,
      data,
    })
    return this
  }

  delete(ref: MockDocRef): this {
    this.pendingWrites.push({ type: "delete", path: ref.path })
    return this
  }

  _commit(): boolean {
    for (const [docPath, expectedVersion] of this.readVersions.entries()) {
      const currentVersion = this.db._getRaw(docPath)?.version ?? 0
      if (currentVersion !== expectedVersion) {
        return false
      }
    }

    for (const op of this.pendingWrites) {
      if (op.type === "delete") {
        this.db._delete(op.path)
      } else {
        this.db._write(op.path, op.data || {}, op.type)
      }
    }
    return true
  }
}

class MockWriteBatch {
  private readonly db: MockFirestore
  private readonly ops: Array<{
    type: "set" | "merge" | "update" | "delete"
    path: string
    data?: Record<string, any>
  }> = []

  constructor(db: MockFirestore) {
    this.db = db
  }

  set(ref: MockDocRef, data: Record<string, any>, options?: { merge?: boolean }): this {
    this.ops.push({ type: options?.merge ? "merge" : "set", path: ref.path, data })
    return this
  }

  update(ref: MockDocRef, data: Record<string, any>): this {
    this.ops.push({ type: "update", path: ref.path, data })
    return this
  }

  delete(ref: MockDocRef): this {
    this.ops.push({ type: "delete", path: ref.path })
    return this
  }

  async commit(): Promise<void> {
    for (const op of this.ops) {
      if (op.type === "delete") this.db._delete(op.path)
      else this.db._write(op.path, op.data || {}, op.type)
    }
  }
}

export class MockFirestore {
  private store = new Map<string, StoredDoc>()
  private idCounter = 1
  public nowMsProvider: () => number = () => Date.now()

  clear(): void {
    this.store.clear()
    this.idCounter = 1
  }

  collection(colPath: string): MockCollectionRef {
    return new MockCollectionRef(this, colPath)
  }

  doc(docPath: string): MockDocRef {
    return new MockDocRef(this, docPath)
  }

  batch(): MockWriteBatch {
    return new MockWriteBatch(this)
  }

  async runTransaction<T>(fn: (tx: MockTransaction) => Promise<T>): Promise<T> {
    for (let attempt = 0; attempt < 6; attempt++) {
      const tx = new MockTransaction(this)
      const result = await fn(tx)
      if (tx._commit()) {
        return result
      }
    }
    throw new Error("Transaction aborted after max optimistic retries")
  }

  _nextAutoId(): string {
    return `mock_${this.idCounter++}`
  }

  _getRaw(docPath: string): StoredDoc | undefined {
    return this.store.get(docPath)
  }

  _write(docPath: string, data: Record<string, any>, mode: "set" | "merge" | "update"): void {
    const current = this.store.get(docPath)
    if (mode === "update" && !current) {
      throw new Error(`NOT_FOUND: Cannot update missing doc ${docPath}`)
    }
    const base = mode === "set" ? undefined : current?.data
    const nextData = applyFieldSentinels(base, data, this.nowMsProvider())
    this.store.set(docPath, {
      data: nextData,
      version: (current?.version ?? 0) + 1,
    })
  }

  _delete(docPath: string): void {
    this.store.delete(docPath)
  }

  _queryRaw(
    colPath: string,
    filters: Array<{ field: string; op: string; value: any }>,
    limitCount: number | null
  ): Array<{ ref: MockDocRef; version: number; data: Record<string, any> }> {
    const prefix = colPath + "/"
    const depth = colPath.split("/").length + 1
    const matches: Array<{ ref: MockDocRef; version: number; data: Record<string, any> }> = []
    for (const [docPath, entry] of this.store.entries()) {
      if (!docPath.startsWith(prefix)) continue
      if (docPath.split("/").length !== depth) continue
      if (filters.every((f) => matchesFilter(entry.data, f.field, f.op, f.value))) {
        matches.push({
          ref: new MockDocRef(this, docPath),
          version: entry.version,
          data: entry.data,
        })
      }
      if (limitCount !== null && matches.length >= limitCount) break
    }
    return matches
  }

  _queryDocs(
    colPath: string,
    filters: Array<{ field: string; op: string; value: any }>,
    limitCount: number | null
  ): MockDocSnapshot[] {
    return this._queryRaw(colPath, filters, limitCount).map(
      (m) => new MockDocSnapshot(m.ref, m.data)
    )
  }
}

export const mockDb = new MockFirestore()
export const sentPushMessages: Array<Record<string, any>> = []
export const mockTokens = new Map<string, { uid: string; email: string }>()
export let mockAdminConfigured = true

export function setMockAdminConfigured(configured: boolean): void {
  mockAdminConfigured = configured
}

export function resetMockEnvironment(): void {
  mockDb.clear()
  sentPushMessages.length = 0
  mockTokens.clear()
  mockAdminConfigured = true
}

export function hasAdminCredentials(): boolean {
  return mockAdminConfigured
}

export function getFirebaseAdminApp(): any {
  return mockAdminConfigured ? { name: "mock-app" } : null
}

export function getAdminAuth(): any {
  if (!mockAdminConfigured) return null
  return {
    async verifyIdToken(token: string) {
      const found = mockTokens.get(token)
      if (!found) throw new Error("Invalid mock ID token")
      return found
    },
  }
}

export function getAdminFirestore(): any {
  return mockAdminConfigured ? mockDb : null
}

export function getAdminAppCheck(): any {
  return null
}

export function getAdminMessaging(): any {
  if (!mockAdminConfigured) return null
  return {
    async sendEachForMulticast(payload: Record<string, any>) {
      sentPushMessages.push(payload)
      const count = Array.isArray(payload.tokens) ? payload.tokens.length : 0
      return { successCount: count, failureCount: 0 }
    },
  }
}
