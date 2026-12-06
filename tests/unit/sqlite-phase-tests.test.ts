import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { bootSequence } from '../../src/main/boot'
import type { BootOptions } from '../../src/main/boot'
import type { WakeWorkerChild } from '../../src/main/wake/supervisor'
import type { WakeWorkerCommand, WakeWorkerPackage } from '../../src/main/wake/protocol'
import {
  openSqlite,
  SQLITE_SCHEMA_VERSION,
  type SqliteDatabaseDriver,
  type SqliteDatabaseDriverFactory,
  type SqliteService,
  type SqliteServiceOptions,
} from '../../src/main/sqlite-service'
import type { PhaseTestRecord } from '../../src/shared/console-types'
import type { Result } from '../../src/shared/types'

const BASELINE_DDL =
  'CREATE TABLE app_migrations (version INTEGER NOT NULL PRIMARY KEY, name TEXT NOT NULL)'
const BASELINE_ROW = { version: 1, name: 'foundation_baseline' } as const
const V2_PHASE_TEST_MIGRATION_ROW = { version: 2, name: 'phase_test_records' } as const
const V3_PHASE_TEST_MIGRATION_ROW = { version: 3, name: 'phase_test_records_v3' } as const
const V4_PHASE_TEST_MIGRATION_ROW = { version: 4, name: 'phase_test_records_v4' } as const
const V5_PHASE_TEST_MIGRATION_ROW = { version: 5, name: 'phase_test_records_v5' } as const
const V6_PHASE_TEST_MIGRATION_ROW = { version: 6, name: 'phase_test_records_v6' } as const
const V2_PHASE_TEST_DDL =
  "CREATE TABLE phase_test_records (sequence INTEGER PRIMARY KEY AUTOINCREMENT, phase TEXT NOT NULL CHECK (phase = '0'), demo_id TEXT NOT NULL CHECK (demo_id IN ('P0-D1', 'P0-D2', 'P0-D3', 'P0-D4', 'P0-D5')), build TEXT NOT NULL, time TEXT NOT NULL, result TEXT NOT NULL CHECK (result IN ('passed', 'failed', 'mock_passed')), note TEXT NOT NULL)"
const V4_PHASE_TEST_DDL =
  "CREATE TABLE phase_test_records (sequence INTEGER PRIMARY KEY AUTOINCREMENT, phase TEXT NOT NULL CHECK (phase IN ('0', '1', '2')), demo_id TEXT NOT NULL CHECK ((phase = '0' AND demo_id IN ('P0-D1', 'P0-D2', 'P0-D3', 'P0-D4', 'P0-D5')) OR (phase = '1' AND demo_id IN ('P1-D1', 'P1-D2', 'P1-D3', 'P1-D4', 'P1-D5', 'P1-D6')) OR (phase = '2' AND demo_id IN ('P2-D1', 'P2-D2', 'P2-D3', 'P2-D4', 'P2-D5'))), build TEXT NOT NULL, time TEXT NOT NULL, result TEXT NOT NULL CHECK ((phase = '0' AND result IN ('passed', 'failed', 'mock_passed')) OR (phase IN ('1', '2') AND result IN ('passed', 'failed', 'mock_passed', 'not_executed'))), note TEXT NOT NULL)"
const V5_PHASE_TEST_DDL =
  "CREATE TABLE phase_test_records (sequence INTEGER PRIMARY KEY AUTOINCREMENT, phase TEXT NOT NULL CHECK (phase IN ('0', '1', '2', '3')), demo_id TEXT NOT NULL CHECK ((phase = '0' AND demo_id IN ('P0-D1', 'P0-D2', 'P0-D3', 'P0-D4', 'P0-D5')) OR (phase = '1' AND demo_id IN ('P1-D1', 'P1-D2', 'P1-D3', 'P1-D4', 'P1-D5', 'P1-D6')) OR (phase = '2' AND demo_id IN ('P2-D1', 'P2-D2', 'P2-D3', 'P2-D4', 'P2-D5')) OR (phase = '3' AND demo_id IN ('P3-D1', 'P3-D2', 'P3-D3', 'P3-D4'))), build TEXT NOT NULL, time TEXT NOT NULL, result TEXT NOT NULL CHECK ((phase = '0' AND result IN ('passed', 'failed', 'mock_passed')) OR (phase IN ('1', '2', '3') AND result IN ('passed', 'failed', 'mock_passed', 'not_executed'))), note TEXT NOT NULL)"
const V6_PHASE_TEST_DDL =
  "CREATE TABLE phase_test_records (sequence INTEGER PRIMARY KEY AUTOINCREMENT, phase TEXT NOT NULL CHECK (phase IN ('0', '1', '2', '3', '4')), demo_id TEXT NOT NULL CHECK ((phase = '0' AND demo_id IN ('P0-D1', 'P0-D2', 'P0-D3', 'P0-D4', 'P0-D5')) OR (phase = '1' AND demo_id IN ('P1-D1', 'P1-D2', 'P1-D3', 'P1-D4', 'P1-D5', 'P1-D6')) OR (phase = '2' AND demo_id IN ('P2-D1', 'P2-D2', 'P2-D3', 'P2-D4', 'P2-D5')) OR (phase = '3' AND demo_id IN ('P3-D1', 'P3-D2', 'P3-D3', 'P3-D4')) OR (phase = '4' AND demo_id IN ('P4-D1', 'P4-D2', 'P4-D3', 'P4-D4', 'P4-D5', 'P4-D6', 'P4-D7', 'P4-D8'))), build TEXT NOT NULL, time TEXT NOT NULL, result TEXT NOT NULL CHECK ((phase = '0' AND result IN ('passed', 'failed', 'mock_passed')) OR (phase IN ('1', '2', '3', '4') AND result IN ('passed', 'failed', 'mock_passed', 'not_executed'))), note TEXT NOT NULL)"
const FIXED_TIME = '2026-08-19T00:00:00.000Z'
const DEMO_IDS = ['P0-D1', 'P0-D2', 'P0-D3', 'P0-D4', 'P0-D5'] as const
const PHASE1_DEMO_IDS = ['P1-D1', 'P1-D2', 'P1-D3', 'P1-D4', 'P1-D5', 'P1-D6'] as const
const RESULT_VALUES = ['passed', 'failed', 'mock_passed'] as const
const PHASE1_RESULT_VALUES = ['passed', 'failed', 'mock_passed', 'not_executed'] as const
const MAX_METADATA_LENGTH = 2048

const SYNTHETIC_PRIVATE_MARKER = 'synthetic-private-marker'
const SYNTHETIC_DRIVER_FAILURE = 'synthetic-driver-failure'

type Phase0TestRecord = Extract<PhaseTestRecord, { phase: '0' }>
type Phase1TestRecord = Extract<PhaseTestRecord, { phase: '1' }>
type Phase2TestRecord = Extract<PhaseTestRecord, { phase: '2' }>
type Phase3TestRecord = Extract<PhaseTestRecord, { phase: '3' }>
type Phase4TestRecord = Extract<PhaseTestRecord, { phase: '4' }>

type PhaseTestFailure = {
  readonly code: string
  readonly reason: string
}

type PhaseTestService = SqliteService & {
  appendPhaseTestRecord(record: unknown): Result<void, PhaseTestFailure>
  readPhaseTestRecords(
    phase: unknown,
  ): Result<readonly PhaseTestRecord[], PhaseTestFailure>
}

type PhaseDriverFailure = 'migration-copy' | 'insert' | 'prune' | 'commit'
type PhaseDriverOperation = 'begin' | 'migration-copy' | 'insert' | 'prune' | 'commit' | 'rollback'

interface PhaseDriverHarness {
  readonly factory: SqliteDatabaseDriverFactory
  readonly operations: PhaseDriverOperation[]
  arm(): void
}

interface TestTelemetry {
  readonly events: unknown[]
  readonly readPage: ReturnType<typeof vi.fn>
  readonly emit: ReturnType<typeof vi.fn>
  readonly flush: ReturnType<typeof vi.fn>
  readonly close: ReturnType<typeof vi.fn>
  readonly telemetry: SqliteServiceOptions['telemetry']
}

interface OpenPhaseService {
  readonly result: Result<SqliteService, PhaseTestFailure>
  readonly service: PhaseTestService | null
  readonly telemetry: TestTelemetry
}

interface BootSqliteFake extends PhaseTestService {
  readonly readCalls: string[]
  readonly closeCalls: number
}

const activeServices: SqliteService[] = []
const temporaryDirectories: string[] = []

function normalizeSql(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim().toLowerCase()
}

function isSqlInputValue(value: unknown): value is SQLInputValue {
  return value === null
    || typeof value === 'number'
    || typeof value === 'bigint'
    || typeof value === 'string'
    || ArrayBuffer.isView(value)
}

function toSqlInputValues(params: readonly unknown[] | undefined): SQLInputValue[] {
  return (params === undefined ? [] : [...params]).map((value) => {
    if (!isSqlInputValue(value)) {
      throw new TypeError('sqlite_input_invalid')
    }
    return value
  })
}

function makeTelemetry(): TestTelemetry {
  const events: unknown[] = []
  const readPage = vi.fn(() => ({ events: [], nextBeforeSequence: null }))
  const emit = vi.fn((event: unknown) => events.push(event))
  const flush = vi.fn(async () => {})
  const close = vi.fn(async () => {})
  const telemetry = {
    emit,
    readPage,
    getStats: () => ({
      telemetryDroppedCount: 0,
      ramEvictedCount: 0,
      rejectedEventCount: 0,
      extraFieldStrippedCount: 0,
      writerFailureCount: 0,
      rotationFailureCount: 0,
      schedulerFailureCount: 0,
      ramEventCount: events.length,
      queueDepth: 0,
      closed: false,
    }),
    flush,
    close,
  }

  return {
    events,
    readPage,
    emit,
    flush,
    close,
    telemetry: telemetry as unknown as SqliteServiceOptions['telemetry'],
  }
}

async function makeTemporaryDatabasePath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'magic-mirror-task10a-'))
  temporaryDirectories.push(directory)
  return join(directory, 'mirror.sqlite')
}

function queryAll(
  database: DatabaseSync,
  sql: string,
): Array<Record<string, unknown>> {
  return database.prepare(sql).all() as Array<Record<string, unknown>>
}

function inspectDatabase(
  dbPath: string,
): {
  readonly objects: Array<Record<string, unknown>>
  readonly migrations: Array<Record<string, unknown>>
  readonly phaseTable: Record<string, unknown> | undefined
  readonly phaseColumns: Array<Record<string, unknown>>
  readonly phaseRows: Array<Record<string, unknown>>
} {
  const database = new DatabaseSync(dbPath)
  try {
    const phaseTable = database.prepare(
      "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name = 'phase_test_records'",
    ).get() as Record<string, unknown> | undefined
    return {
      objects: queryAll(
        database,
        "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name ASC",
      ),
      migrations: queryAll(
        database,
        'SELECT version, name FROM app_migrations ORDER BY version ASC',
      ),
      phaseTable,
      phaseColumns: phaseTable === undefined
        ? []
        : queryAll(database, "PRAGMA table_info('phase_test_records')"),
      phaseRows: phaseTable === undefined
        ? []
        : queryAll(
          database,
          'SELECT sequence, phase, demo_id, build, time, result, note FROM phase_test_records ORDER BY sequence ASC',
        ),
    }
  } finally {
    database.close()
  }
}

async function seedMigrationHistory(
  kind: 'v1' | 'malformed' | 'gap' | 'future',
): Promise<string> {
  const dbPath = await makeTemporaryDatabasePath()
  const database = new DatabaseSync(dbPath)
  try {
    if (kind === 'malformed') {
      database.exec(
        'CREATE TABLE app_migrations (version INTEGER NOT NULL PRIMARY KEY, name TEXT NOT NULL, extra TEXT NOT NULL)',
      )
      return dbPath
    }

    database.exec(BASELINE_DDL)
    const insert = database.prepare('INSERT INTO app_migrations (version, name) VALUES (?, ?)')
    if (kind === 'v1') {
      insert.run(BASELINE_ROW.version, BASELINE_ROW.name)
    } else if (kind === 'gap') {
      insert.run(1, BASELINE_ROW.name)
      insert.run(3, V3_PHASE_TEST_MIGRATION_ROW.name)
    } else {
      insert.run(7, 'future_migration')
    }
    return dbPath
  } finally {
    database.close()
  }
}

async function seedExactV2PhaseDatabase(
  rows: readonly { readonly sequence: number; readonly record: Phase0TestRecord }[],
): Promise<string> {
  const dbPath = await makeTemporaryDatabasePath()
  const database = new DatabaseSync(dbPath)
  try {
    database.exec(BASELINE_DDL)
    database.exec(V2_PHASE_TEST_DDL)
    const insertMigration = database.prepare('INSERT INTO app_migrations (version, name) VALUES (?, ?)')
    insertMigration.run(BASELINE_ROW.version, BASELINE_ROW.name)
    insertMigration.run(V2_PHASE_TEST_MIGRATION_ROW.version, V2_PHASE_TEST_MIGRATION_ROW.name)

    const insertRecord = database.prepare(
      'INSERT INTO phase_test_records (sequence, phase, demo_id, build, time, result, note) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    for (const row of rows) {
      insertRecord.run(
        row.sequence,
        row.record.phase,
        row.record.demoId,
        row.record.build,
        row.record.time,
        row.record.result,
        row.record.note,
      )
    }
    return dbPath
  } finally {
    database.close()
  }
}

function phaseOperation(sql: string): PhaseDriverOperation | null {
  const statement = normalizeSql(sql)
  if (statement === 'begin immediate') return 'begin'
  if (statement === 'commit') return 'commit'
  if (statement === 'rollback') return 'rollback'
  if (statement.includes('phase_test_records') && statement.includes(' select ')) return 'migration-copy'
  if (statement.includes('insert into phase_test_records')) return 'insert'
  if (statement.includes('delete from phase_test_records')) return 'prune'
  return null
}

function makePhaseDriverHarness(
  failure: PhaseDriverFailure | undefined = undefined,
): PhaseDriverHarness {
  const operations: PhaseDriverOperation[] = []
  let armed = false
  let database: DatabaseSync | null = null

  function execute(
    sql: string,
    operation: PhaseDriverOperation | null,
  ): void {
    if (operation !== null) {
      operations.push(operation)
      if (armed && operation === failure) {
        throw new Error(SYNTHETIC_DRIVER_FAILURE)
      }
    }
    if (database === null) throw new Error('driver_not_open')
    database.exec(sql)
  }

  function statement(sql: string): ReturnType<DatabaseSync['prepare']> {
    if (database === null) throw new Error('driver_not_open')
    return database.prepare(sql)
  }

  const driver: SqliteDatabaseDriver = {
    exec(sql) {
      execute(sql, phaseOperation(sql))
    },
    get(sql, params) {
      const values = toSqlInputValues(params)
      return statement(sql).get(...values) as Record<string, unknown> | undefined
    },
    all(sql, params) {
      const values = toSqlInputValues(params)
      return statement(sql).all(...values) as readonly Record<string, unknown>[]
    },
    run(sql, params) {
      const operation = phaseOperation(sql)
      if (operation !== null) {
        operations.push(operation)
        if (armed && operation === failure) {
          throw new Error(SYNTHETIC_DRIVER_FAILURE)
        }
      }
      const values = toSqlInputValues(params)
      statement(sql).run(...values)
    },
    close() {
      if (database !== null) {
        database.close()
        database = null
      }
    },
  }

  return {
    factory: (dbPath) => {
      database = new DatabaseSync(dbPath)
      return driver
    },
    operations,
    arm() {
      armed = true
    },
  }
}

function openPhaseService(
  dbPath: string,
  driverFactory?: SqliteDatabaseDriverFactory,
): OpenPhaseService {
  const telemetry = makeTelemetry()
  const options: SqliteServiceOptions = {
    dbPath,
    telemetry: telemetry.telemetry,
    ...(driverFactory === undefined ? {} : { driverFactory }),
  }
  const result = openSqlite(options) as Result<SqliteService, PhaseTestFailure>
  if (result.ok) activeServices.push(result.value)
  return {
    result,
    service: result.ok ? result.value as PhaseTestService : null,
    telemetry,
  }
}

function requireService(result: OpenPhaseService): PhaseTestService {
  expect(result.result.ok).toBe(true)
  if (!result.result.ok || result.service === null) {
    throw new Error('expected open phase-test service')
  }
  return result.service
}

function requireFailure(value: unknown): PhaseTestFailure {
  expect(value).toMatchObject({ ok: false })
  if (
    typeof value !== 'object'
    || value === null
    || (value as { ok?: unknown }).ok !== false
  ) {
    throw new Error('expected a stable failure result')
  }

  const error = (value as { error?: unknown }).error
  expect(error).toMatchObject({ code: expect.any(String), reason: expect.any(String) })
  if (typeof error !== 'object' || error === null) {
    throw new Error('expected a stable failure object')
  }
  const typed = error as PhaseTestFailure
  expect(Object.keys(typed).sort()).toEqual(['code', 'reason'])
  expect(typed.code).toMatch(/^[a-z][a-z0-9_]{1,63}$/)
  expect(typed.reason).toMatch(/^[a-z][a-z0-9_=;.%:+,/?-]{0,1023}$/)
  return typed
}

function expectNoPrivateContent(value: unknown): void {
  const serialized = JSON.stringify(value) ?? ''
  expect(serialized).not.toContain(SYNTHETIC_PRIVATE_MARKER)
  expect(serialized).not.toContain(SYNTHETIC_DRIVER_FAILURE)
  expect(serialized).not.toMatch(/(?:guest|candidate|profile|credential|transcript|audio|embedding|memory)/i)
}

function expectRecordShape(value: unknown): asserts value is Phase0TestRecord {
  expect(value).toBeTypeOf('object')
  if (typeof value !== 'object' || value === null) {
    throw new Error('expected a phase-test record')
  }
  expect(Object.keys(value).sort()).toEqual(['build', 'demoId', 'note', 'phase', 'result', 'time'])
  const record = value as Record<string, unknown>
  expect(record.phase).toBe('0')
  expect(DEMO_IDS).toContain(record.demoId)
  expect(RESULT_VALUES).toContain(record.result)
  expect(record.time).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  expect(new Date(record.time as string).toISOString()).toBe(record.time)
  expect(record.build).toMatch(/^[A-Za-z0-9._:+/-]{1,2048}$/)
  expect(record.note).toMatch(/^[A-Za-z0-9_=;.%:+,/?-]{1,2048}$/)
  expectNoPrivateContent(value)
}

function validRecord(overrides: Partial<Phase0TestRecord> = {}): Phase0TestRecord {
  return {
    phase: '0',
    demoId: 'P0-D1',
    build: 'build-abc123',
    time: FIXED_TIME,
    result: 'passed',
    note: 'phase-check',
    ...overrides,
  }
}

function validPhase1Record(overrides: Partial<Phase1TestRecord> = {}): Phase1TestRecord {
  return {
    phase: '1',
    demoId: 'P1-D1',
    build: 'phase1-build-abc123',
    time: FIXED_TIME,
    result: 'passed',
    note: 'phase1-check',
    ...overrides,
  }
}

function validPhase2Record(overrides: Partial<Phase2TestRecord> = {}): Phase2TestRecord {
  return {
    phase: '2', demoId: 'P2-D1', build: 'phase2-build-abc123', time: FIXED_TIME,
    result: 'not_executed', note: 'phase2-check', ...overrides,
  }
}

async function seedExactV4PhaseDatabase(
  rows: readonly { readonly sequence: number; readonly record: PhaseTestRecord }[],
): Promise<string> {
  const dbPath = await makeTemporaryDatabasePath()
  const database = new DatabaseSync(dbPath)
  try {
    database.exec(BASELINE_DDL)
    database.exec(V4_PHASE_TEST_DDL)
    const insertMigration = database.prepare('INSERT INTO app_migrations (version, name) VALUES (?, ?)')
    for (const migration of [
      BASELINE_ROW,
      V2_PHASE_TEST_MIGRATION_ROW,
      V3_PHASE_TEST_MIGRATION_ROW,
      V4_PHASE_TEST_MIGRATION_ROW,
    ]) {
      insertMigration.run(migration.version, migration.name)
    }
    const insertRecord = database.prepare(
      'INSERT INTO phase_test_records (sequence, phase, demo_id, build, time, result, note) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    for (const { sequence, record } of rows) {
      insertRecord.run(
        sequence,
        record.phase,
        record.demoId,
        record.build,
        record.time,
        record.result,
        record.note,
      )
    }
    return dbPath
  } finally {
    database.close()
  }
}

function validPhase3Record(overrides: Partial<Phase3TestRecord> = {}): Phase3TestRecord {
  return {
    phase: '3', demoId: 'P3-D1', build: 'phase3-build-abc123', time: FIXED_TIME,
    result: 'not_executed', note: 'phase3-check', ...overrides,
  }
}

async function seedExactV5PhaseDatabase(record: Phase3TestRecord): Promise<string> {
  const dbPath = await makeTemporaryDatabasePath()
  const database = new DatabaseSync(dbPath)
  try {
    database.exec(BASELINE_DDL)
    database.exec(V5_PHASE_TEST_DDL)
    const insertMigration = database.prepare('INSERT INTO app_migrations (version, name) VALUES (?, ?)')
    for (const migration of [
      BASELINE_ROW,
      V2_PHASE_TEST_MIGRATION_ROW,
      V3_PHASE_TEST_MIGRATION_ROW,
      V4_PHASE_TEST_MIGRATION_ROW,
      V5_PHASE_TEST_MIGRATION_ROW,
    ]) {
      insertMigration.run(migration.version, migration.name)
    }
    database.prepare(
      'INSERT INTO phase_test_records (phase, demo_id, build, time, result, note) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(record.phase, record.demoId, record.build, record.time, record.result, record.note)
    return dbPath
  } finally {
    database.close()
  }
}

function validPhase4Record(overrides: Partial<Phase4TestRecord> = {}): Phase4TestRecord {
  return {
    phase: '4', demoId: 'P4-D1', build: 'phase4-build-abc123', time: FIXED_TIME,
    result: 'not_executed', note: 'phase4-check', ...overrides,
  }
}

function readRecordsForPhase(
  service: PhaseTestService,
  phase: '0',
): readonly Phase0TestRecord[]
function readRecordsForPhase(
  service: PhaseTestService,
  phase: '1',
): readonly Phase1TestRecord[]
function readRecordsForPhase(
  service: PhaseTestService,
  phase: '2',
): readonly Phase2TestRecord[]
function readRecordsForPhase(
  service: PhaseTestService,
  phase: '3',
): readonly Phase3TestRecord[]
function readRecordsForPhase(
  service: PhaseTestService,
  phase: '4',
): readonly Phase4TestRecord[]
function readRecordsForPhase(
  service: PhaseTestService,
  phase: '0' | '1' | '2' | '3' | '4',
): readonly PhaseTestRecord[] {
  const result = service.readPhaseTestRecords(phase)
  expect(result.ok).toBe(true)
  if (!result.ok) throw new Error('expected phase-test records')
  return result.value
}

function readRecords(service: PhaseTestService): readonly Phase0TestRecord[] {
  return readRecordsForPhase(service, '0')
}

function makeBootActor(): Record<string, unknown> {
  let state = 'starting'
  const listeners = new Set<(snapshot: unknown) => void>()
  const context = {
    activationId: null,
    realtimeSessionId: null,
    sessionGeneration: 0,
    activeProfileId: null,
    lastInteractionAt: null,
    sceneInvocationId: null,
  }
  const notify = (): void => {
    for (const listener of listeners) {
      listener({ state, context: { ...context } })
    }
  }

  return {
    send(event: unknown) {
      if (typeof event === 'object' && event !== null && (event as { type?: unknown }).type === 'LOCAL_READY') {
        state = 'dormant'
        notify()
      }
    },
    getState: () => state,
    getContext: () => ({ ...context }),
    subscribe(listener: (snapshot: unknown) => void) {
      listeners.add(listener)
      return { unsubscribe: () => listeners.delete(listener) }
    },
  }
}

function makeBootOptions(
  sqliteService: unknown,
  telemetry: TestTelemetry,
): Record<string, unknown> {
  const config = {
    active: { configVersion: 1 },
    draft: { configVersion: 1 },
    previous: { configVersion: 1 },
  }
  const actor = makeBootActor()
  const moduleSnapshot = {}
  return {
    appVersion: 'synthetic-app-version',
    buildCommit: 'synthetic-build-commit',
    createTelemetry: () => telemetry,
    configService: {
      initialize: async () => config,
      read: async () => config,
    },
    resolveModelSettings: () => ({
      active: { configVersion: 1 },
      draft: { configVersion: 1 },
      previous: { configVersion: 1 },
    }),
    openSqlite: () => sqliteService,
    createMockModuleFactory: () => ({
      create: (id: string) => ({
        id,
        initialStatus: 'not_implemented',
        probe: () => 'success',
        setOutcome: () => {},
      }),
    }),
    createModuleRegistry: () => ({
      snapshot: () => moduleSnapshot,
      probe: async (module: string) => ({
        module,
        eventDelivery: 'emitted',
        kind: 'missing',
        status: 'not_implemented',
        opStatus: 'info',
        reason: 'module_missing',
        errorCode: 'module_adapter_missing',
      }),
    }),
    createLifecycleActor: () => actor,
    now: () => FIXED_TIME,
  }
}

function makeBootSqliteFake(record: Phase0TestRecord): BootSqliteFake {
  const readCalls: string[] = []
  let closeCalls = 0
  const service = {
    health: () => ({
      status: 'ready',
      schemaVersion: SQLITE_SCHEMA_VERSION,
      journalMode: 'wal',
      foreignKeys: true,
      integrity: 'ok',
      failure: null,
    }),
    appendPhaseTestRecord: () => ({ ok: true, value: undefined }),
    readPhaseTestRecords: (phase: unknown) => {
      readCalls.push(String(phase))
      return { ok: true, value: [record] }
    },
    close: () => {
      closeCalls += 1
      return { ok: true, value: undefined }
    },
    get readCalls() {
      return readCalls
    },
    get closeCalls() {
      return closeCalls
    },
  }
  return service as unknown as BootSqliteFake
}

type MainIndexHandler = (...args: unknown[]) => unknown

interface DeferredShutdown {
  readonly promise: Promise<void>
  resolve(): void
}

function makeDeferredShutdown(): DeferredShutdown {
  let resolvePromise: (() => void) | undefined
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve
  })
  return {
    promise,
    resolve: () => resolvePromise?.(),
  }
}

async function flushMicrotasks(): Promise<void> {
  // Main awaits camera, scenes, wake, runtime and memory in sequence.
  for (let i = 0; i < 40; i++) await Promise.resolve()
}

// whenReady reads userData/web-console.json with real fs I/O before it registers the Console
// shortcut and schedules the smoke timer (5c93769), so microtask flushing alone cannot reach it.
// Poll on the real timer captured before any test fakes timers, so fake time never advances here.
const realSetTimeout = globalThis.setTimeout
async function waitForMainReady(harness: { readonly globalShortcut: { readonly register: ReturnType<typeof vi.fn> } }): Promise<void> {
  for (let i = 0; i < 500 && harness.globalShortcut.register.mock.calls.length === 0; i++) {
    await flushMicrotasks()
    await new Promise(resolve => realSetTimeout(resolve, 2))
  }
  await flushMicrotasks()
  expect(harness.globalShortcut.register).toHaveBeenCalled()
}

function stubImmediateMarkerFlush(): ReturnType<typeof vi.spyOn> {
  const stdoutWrite = vi.spyOn(process.stdout, 'write')
  stdoutWrite.mockImplementation((...args: Parameters<typeof process.stdout.write>) => {
    const callback = args.find((value) => typeof value === 'function')
    if (typeof callback === 'function') callback()
    return true
  })
  return stdoutWrite
}

function defineSyntheticResourcesPath(): () => void {
  const originalDescriptor = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
  Object.defineProperty(process, 'resourcesPath', {
    configurable: true,
    enumerable: originalDescriptor?.enumerable ?? false,
    writable: true,
    value: 'C:\\synthetic-resources',
  })

  return () => {
    if (originalDescriptor === undefined) {
      Reflect.deleteProperty(process, 'resourcesPath')
      return
    }
    Object.defineProperty(process, 'resourcesPath', originalDescriptor)
  }
}

function makeMainIndexHarness(options: {
  readonly smoke?: boolean
  readonly crashGiveUp?: boolean
  readonly userData?: string
  readonly consoleLoadFailure?: boolean
  readonly sceneCleanupFailure?: boolean
  readonly wakeChild?: WakeWorkerChild
} = {}) {
  const userData = options.userData ?? mkdtempSync(join(tmpdir(), 'magic-mirror-main-index-'))
  if (options.userData === undefined) temporaryDirectories.push(userData)
  const appHandlers = new Map<string, MainIndexHandler>()
  const bootCalls: unknown[] = []
  const memoryReports: Array<(code: string) => void> = []
  const deferredShutdown = makeDeferredShutdown()
  const shutdown = vi.fn(() => deferredShutdown.promise)
  const stopOperatorControl = vi.fn()
  const windows: Array<{ readonly webContents: unknown }> = []
  const runtime = {
    ready: Promise.resolve(),
    telemetry: { emit: vi.fn() },
    console: {},
    snapshot: () => ({
      lifecycle: 'starting',
      appVersion: 'synthetic',
      buildCommit: 'synthetic',
      configVersion: null,
      modules: {},
      identityStatus: 'unassigned',
      realtimeSessionId: null,
      sessionGeneration: 0,
      lastError: null,
      maintenance: null,
    }),
    subscribe: vi.fn(() => ({ unsubscribe: vi.fn() })),
    handleSimulator: vi.fn(),
    handleMirrorRendererGone: vi.fn(),
    setAvatarRuntimeStatus: vi.fn(() => Promise.resolve()),
    setMemoryRuntimeStatus: vi.fn(() => Promise.resolve()),
    setWakeRuntimeStatus: vi.fn(() => Promise.resolve()),
    manualStart: vi.fn(async () => ({ status: 'success', reason: 'synthetic_start' })),
    ...(options.wakeChild ? { getPublishedWakeConfigForRuntime: async () => ({ phrase: 'synthetic-wake', modelVersion: 'v1', packageId: 'synthetic-package' }) } : {}),
    shutdown,
  }

  class FakeBrowserWindow {
    readonly webContents = {
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
      once: vi.fn(),
      loadURL: vi.fn(() => Promise.resolve()),
      loadFile: vi.fn(() => Promise.resolve()),
      forcefullyCrashRenderer: vi.fn(),
    }
    private destroyed = false
    private visible = false
    private readonly console: boolean

    constructor(windowOptions: unknown) {
      this.console = (windowOptions as { title?: string }).title === 'Magic Mirror Console'
      windows.push(this)
    }

    once(_event: string, _listener: (...args: unknown[]) => unknown): void {}
    loadURL(_url: string): Promise<void> { return this.console && options.consoleLoadFailure ? Promise.reject(Error('synthetic_load_failure')) : Promise.resolve() }
    loadFile(_file: string): Promise<void> { return this.loadURL(_file) }
    isDestroyed(): boolean { return this.destroyed }
    isVisible(): boolean { return this.visible }
    show(): void { this.visible = true }
    hide(): void { this.visible = false }
    focus(): void {}
    maximize(): void {}
    setSimpleFullScreen(_value: boolean): void {}
    destroy(): void { this.destroyed = true }
  }

  const app = {
    commandLine: { appendSwitch: vi.fn() },
    whenReady: vi.fn(() => Promise.resolve()),
    getPath: vi.fn((_name: string) => userData),
    getAppPath: vi.fn(() => resolve(__dirname, '../..')),
    getVersion: vi.fn(() => 'synthetic-version'),
    isPackaged: false,
    once: vi.fn(),
    on: vi.fn((event: string, handler: MainIndexHandler) => {
      appHandlers.set(event, handler)
    }),
    exit: vi.fn(),
    quit: vi.fn(),
  }
  const globalShortcut = {
    register: vi.fn((_accelerator: string, _callback: () => void) => true),
    unregisterAll: vi.fn(),
  }
  const electron = {
    app,
    BrowserWindow: FakeBrowserWindow,
    Menu: { getApplicationMenu: vi.fn(() => null) },
    globalShortcut,
    ipcMain: { handle: vi.fn(), on: vi.fn() },
    dialog: { showOpenDialog: vi.fn(() => Promise.resolve({ canceled: true, filePaths: [] })) },
    net: { fetch: vi.fn() },
    protocol: { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn() },
    screen: {
      getPrimaryDisplay: vi.fn(() => ({
        id: 1,
        bounds: { x: 0, y: 0, width: 1280, height: 800 },
      })),
      getAllDisplays: vi.fn(() => [{
        id: 1,
        bounds: { x: 0, y: 0, width: 1280, height: 800 },
      }]),
    },
    powerSaveBlocker: {
      start: vi.fn(() => 1),
      isStarted: vi.fn(() => true),
      stop: vi.fn(),
    },
    systemPreferences: {
      getMediaAccessStatus: vi.fn(() => 'granted'),
      askForMediaAccess: vi.fn(async (kind: string) => kind === 'microphone'),
    },
    utilityProcess: { fork: vi.fn(() => options.wakeChild) },
  }

  const loadWakeModelPackage = vi.fn(async () => ({ ok: false, reason: 'synthetic_model_unavailable' }))
  const wakePackage: WakeWorkerPackage = { packageId: 'synthetic-package', engine: 'sherpa', engineVersion: 'synthetic',
    modelVersion: 'v1', phrase: 'synthetic-wake', sampleRateHz: 16000, artifactPaths: { model: 'synthetic.onnx' },
    tuning: { threshold: 0.2, score: 1.5, numTrailingBlanks: 1 } }
  vi.doMock('../../src/main/wake/model-package', () => ({ loadWakeModelPackage }))
  vi.doMock('../../src/main/wake/runtime-config', () => ({ createWakeWorkerPackage: () => wakePackage, wakeTuningIsActive: () => false }))
  vi.doMock('../../src/main/memory/ipc', async importOriginal => {
    const actual = await importOriginal<typeof import('../../src/main/memory/ipc')>()
    return { registerMemoryIpc: (input: Parameters<typeof actual.registerMemoryIpc>[0]) => {
      memoryReports.push(input.report)
      return actual.registerMemoryIpc(input)
    } }
  })
  vi.doMock('electron', () => electron)
  vi.doMock('../../src/main/operator-control', () => ({
    startOperatorControl: vi.fn(async () => stopOperatorControl),
  }))
  vi.doMock('../../src/main/boot', () => ({
    bootSequence: vi.fn((bootOptions: unknown) => {
      bootCalls.push(bootOptions)
      return runtime
    }),
  }))
  vi.doMock('../../src/main/ipc', () => ({
    publishSnapshot: vi.fn(),
    registerIpcHandlers: vi.fn(() => ({ stopAll: async () => {
      if (options.sceneCleanupFailure) throw Error('synthetic_scene_cleanup_failure')
    } })),
  }))
  vi.doMock('../../src/main/avatar/youtube-player', () => ({
    createYoutubePlayer: () => ({ stop: vi.fn(), play: vi.fn() }),
  }))
  vi.doMock('../../src/main/memory/embedding', () => ({
    createMemoryEmbedder: () => ({
      embed: vi.fn(() => Promise.reject(new Error('synthetic_unavailable'))),
      close: vi.fn(() => Promise.resolve()),
    }),
  }))
  vi.doMock('../../src/main/memory/repository', async importOriginal => {
    const actual = await importOriginal<typeof import('../../src/main/memory/repository')>()
    return { ...actual, createMemoryRepository: actual.unavailableMemoryRepository }
  })
  // Main's real speaker helpers act on the venue Mac: a run beside the live app removed its
  // "Magic Mirror Speakers" device and asked Airfoil for its speakers (2026-12-06).
  vi.doMock('../../src/main/shared-music-output', () => ({
    createSharedMusicOutput: () => ({ start: vi.fn(), ready: async () => undefined, stop: vi.fn() }),
  }))
  vi.doMock('../../src/main/airfoil-route', async importOriginal => ({
    ...await importOriginal<typeof import('../../src/main/airfoil-route')>(),
    createAirfoilRoute: () => ({ start: async () => undefined, setLevel: vi.fn(), stop: vi.fn(), isActive: () => false,
      ready: async () => 'direct' as const, refreshLocal: vi.fn() }),
  }))
  vi.doMock('../../src/main/airplay-bonjour', () => ({
    createAirplayProxy: () => ({ refresh: async () => ({ speakers: 0, blind: false, proxied: 0 }), active: () => false, reap: vi.fn(), stop: vi.fn() }),
  }))
  vi.doMock('../../src/main/display-sleep-blocker', () => ({
    createDisplaySleepBlocker: () => ({ start: vi.fn(), stop: vi.fn() }),
  }))
  vi.doMock('../../src/main/crash-recovery', () => ({
    createCrashRecovery: () => ({
      decide: () => options.crashGiveUp === true
        ? { action: 'give_up', attempt: 1, reason: 'crash_limit' }
        : { action: 'ignore' },
    }),
  }))
  vi.doMock('../../src/main/log', () => ({
    marker: vi.fn(),
    formatMarker: vi.fn(() => ''),
  }))
  vi.doMock('../../src/main/smoke', () => ({
    parseSmokeMode: vi.fn(() => options.smoke === true
      ? { kind: 'on', ms: 1, raw: '1' }
      : { kind: 'off', raw: '' }),
    evaluateSmoke: vi.fn(() => ({ exitCode: 2, reason: 'criteria_unmet' })),
  }))

  return {
    app,
    appHandlers,
    bootCalls,
    deferredShutdown,
    globalShortcut,
    runtime,
    shutdown,
    stopOperatorControl,
    windows,
    loadWakeModelPackage,
    memoryReports,
    ipcMain: electron.ipcMain,
  }
}

afterEach(async () => {
  for (const service of activeServices.splice(0)) {
    service.close()
  }

  for (const directory of temporaryDirectories.splice(0)) {
    const tempRoot = resolve(tmpdir())
    const candidate = resolve(directory)
    if (!candidate.startsWith(`${tempRoot}${sep}`)) {
      throw new Error('refusing cleanup outside the OS temporary directory')
    }
    await rm(directory, { recursive: true, force: true })
  }

  vi.resetModules()
})

describe('second audit Main integration with mocked Electron only', () => {
  async function prepare(options: Parameters<typeof makeMainIndexHarness>[0] = {}) {
    const userData = await mkdtemp(join(tmpdir(), 'magic-mirror-second-audit-main-'))
    temporaryDirectories.push(userData)
    const harness = makeMainIndexHarness({ ...options, userData })
    const restoreResourcesPath = defineSyntheticResourcesPath()
    const processEvents: EventEmitter = process
    const fatalListeners = new Map(['uncaughtException', 'unhandledRejection', 'SIGTERM'].map(event => [event, new Set(processEvents.listeners(event))]))
    const close = async () => {
      harness.appHandlers.get('will-quit')?.({ preventDefault() {} })
      harness.deferredShutdown.resolve()
      await flushMicrotasks()
      await vi.advanceTimersByTimeAsync(10)
      await flushMicrotasks()
      for (const [event, original] of fatalListeners) {
        for (const listener of processEvents.listeners(event)) {
          if (!original.has(listener)) processEvents.removeListener(event, listener as (...args: unknown[]) => void)
        }
      }
      restoreResourcesPath()
      vi.clearAllTimers()
      vi.useRealTimers()
    }
    return { ...harness, close }
  }

  it.each(['file', 'url'] as const)('keeps the app running after Console %s page-load rejection', async from => {
    vi.useFakeTimers()
    if (from === 'url') vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:9999')
    const h = await prepare({ consoleLoadFailure: true })
    try {
      await import('../../src/main/index')
      await waitForMainReady(h)
      const toggle = h.globalShortcut.register.mock.calls[0]?.[1] as unknown as () => void
      toggle()
      await flushMicrotasks()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(h.runtime.telemetry.emit).toHaveBeenCalledWith(expect.objectContaining({
        event: 'console_window_load_failed', status: 'degraded', reason: 'console_page_load_failed' }))
      expect(h.shutdown).not.toHaveBeenCalled()
      expect(h.app.exit).not.toHaveBeenCalled()
      expect(h.app.quit).not.toHaveBeenCalled()
    } finally { await h.close(); vi.unstubAllEnvs() }
  })

  it.each(['null', 'reject'] as const)('evicts a %s wake-default result and caches a subsequent successful load', async failure => {
    vi.useFakeTimers()
    const h = await prepare()
    try {
      await import('../../src/main/index')
      await flushMicrotasks()
      const defaults = (h.bootCalls[0] as BootOptions).getWakeTuningDefaults!
      const wake = { phrase: 'synthetic-wake', modelVersion: 'v1', packageId: 'synthetic-package' }
      if (failure === 'reject') h.loadWakeModelPackage.mockRejectedValueOnce(Error('synthetic_load_rejection'))
      if (failure === 'null') expect(await defaults(wake)).toBeNull()
      else await expect(defaults(wake)).rejects.toThrow('synthetic_load_rejection')
      h.loadWakeModelPackage.mockResolvedValue({ ok: true, manifest: { packageId: wake.packageId } } as never)
      const expected = { packageId: wake.packageId, threshold: 0.2, score: 1.5, numTrailingBlanks: 1 }
      expect(await defaults(wake)).toEqual(expected)
      expect(await defaults(wake)).toEqual(expected)
      expect(h.loadWakeModelPackage).toHaveBeenCalledTimes(2)
      expect(h.app.exit).not.toHaveBeenCalled()
    } finally { await h.close() }
  })

  class AsynchronousWakeChild extends EventEmitter implements WakeWorkerChild {
    unplugged = true
    readonly commands: WakeWorkerCommand[] = []
    postMessage(command: WakeWorkerCommand): void {
      this.commands.push(command)
      void Promise.resolve().then(() => {
        if (command.type === 'initialize' || command.type === 'update_config') this.emit('message', { type: 'ready', requestId: command.requestId, packageId: command.package.packageId })
        else if (command.type === 'acquire_microphone') this.emit('message', this.unplugged
          ? { type: 'failed', requestId: command.requestId, reason: 'wake_microphone_device_failed' }
          : { type: 'microphone_acquired', requestId: command.requestId })
        else if (command.type === 'release_microphone') this.emit('message', { type: 'microphone_released', requestId: command.requestId })
        else if (command.type === 'shutdown') this.emit('message', { type: 'stopped', requestId: command.requestId })
      })
    }
    kill(): void { setTimeout(() => this.emit('exit', 1), 10) }
  }

  it('degrades an actual supervisor device-loss result before worker exit, then cancels device retries on release', async () => {
    vi.useFakeTimers()
    const child = new AsynchronousWakeChild(), h = await prepare({ wakeChild: child })
    h.loadWakeModelPackage.mockResolvedValue({ ok: true, manifest: { packageId: 'synthetic-package' } } as never)
    try {
      await import('../../src/main/index')
      await flushMicrotasks()
      const handoff = (h.bootCalls[0] as BootOptions).wakeMicrophoneHandoff!
      const exit = vi.fn()
      child.on('exit', exit)
      expect(await handoff.acquire()).toEqual({ status: 'degraded', reason: 'wake_microphone_device_failed' })
      expect(exit).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(10)
      expect(exit).toHaveBeenCalledOnce()
      await handoff.release()
      await vi.advanceTimersByTimeAsync(20_000)
      expect(child.commands.filter(command => command.type === 'initialize')).toHaveLength(1)
      expect(h.app.exit).not.toHaveBeenCalled()
    } finally { await h.close() }
  })

  it('continues wake activation after scene cleanup rejects and catches rejected wake configuration', async () => {
    vi.useFakeTimers()
    const child = new AsynchronousWakeChild(), h = await prepare({ wakeChild: child, sceneCleanupFailure: true })
    child.unplugged = false
    h.loadWakeModelPackage.mockResolvedValue({ ok: true, manifest: { packageId: 'synthetic-package' } } as never)
    try {
      await import('../../src/main/index')
      await flushMicrotasks()
      const options = h.bootCalls[0] as BootOptions
      await options.wakeMicrophoneHandoff!.acquire()
      vi.spyOn(h.runtime, 'snapshot').mockReturnValue({ ...h.runtime.snapshot(), lifecycle: 'dormant' })
      child.emit('message', { type: 'wake_detected', packageId: 'synthetic-package', modelVersion: 'v1' })
      await flushMicrotasks()
      expect(h.runtime.telemetry.emit).toHaveBeenCalledWith(expect.objectContaining({
        event: 'scene_cleanup_failed', status: 'degraded', reason: 'scene_cleanup_rejected' }))
      expect(h.runtime.manualStart).toHaveBeenCalledOnce()
      h.loadWakeModelPackage.mockRejectedValueOnce(Error('synthetic_config_rejection'))
      // Force a new configuration signature rather than the already installed key.
      vi.spyOn(h.runtime, 'getPublishedWakeConfigForRuntime').mockResolvedValue({ phrase: 'synthetic-other-wake', modelVersion: 'v1', packageId: 'synthetic-package' })
      await expect(options.onWakeConfigChanged!({ phrase: 'synthetic-other-wake', modelVersion: 'v1', packageId: 'synthetic-package' })).resolves.toBeUndefined()
      expect(h.runtime.setWakeRuntimeStatus).toHaveBeenCalledWith('degraded', 'wake_config_refresh_failed')
      expect(h.app.exit).not.toHaveBeenCalled()
    } finally { await h.close() }
  })

  it('marks control-cache misses as degraded events without changing healthy memory storage status', async () => {
    vi.useFakeTimers()
    const h = await prepare()
    try {
      await import('../../src/main/index')
      await flushMicrotasks()
      h.runtime.setMemoryRuntimeStatus.mockClear()
      h.memoryReports[0]!('memory_control_phrases_unavailable')
      await flushMicrotasks()
      expect(h.runtime.telemetry.emit).toHaveBeenCalledWith(expect.objectContaining({
        module: 'memory', status: 'degraded', reason: 'memory_control_phrases_unavailable' }))
      expect(h.runtime.setMemoryRuntimeStatus).not.toHaveBeenCalled()
    } finally { await h.close() }
  })

  it('hands one latched mirror boundary failure to renderer recovery, only from the mirror main frame', async () => {
    vi.useFakeTimers()
    const h = await prepare()
    try {
      await import('../../src/main/index')
      await flushMicrotasks()
      const mirror = h.windows[0] as unknown as { webContents: { forcefullyCrashRenderer: ReturnType<typeof vi.fn>; mainFrame?: unknown } }
      const boundaryFailed = h.ipcMain.on.mock.calls.find(([channel]) => channel === 'mirror:boundary-failed')?.[1] as (event: unknown) => void
      expect(boundaryFailed).toEqual(expect.any(Function))
      boundaryFailed({ sender: {}, senderFrame: mirror.webContents.mainFrame })
      boundaryFailed({ sender: mirror.webContents, senderFrame: {} })
      expect(mirror.webContents.forcefullyCrashRenderer).not.toHaveBeenCalled()
      boundaryFailed({ sender: mirror.webContents, senderFrame: mirror.webContents.mainFrame })
      boundaryFailed({ sender: mirror.webContents, senderFrame: mirror.webContents.mainFrame })
      // The forced crash reaches render-process-gone: recreate once, then exit 1.
      expect(mirror.webContents.forcefullyCrashRenderer).toHaveBeenCalledOnce()
      expect(h.runtime.telemetry.emit).toHaveBeenCalledWith(expect.objectContaining({
        module: 'app', event: 'renderer_failed', status: 'degraded', reason: 'renderer_boundary_failed' }))
      expect(h.app.exit).not.toHaveBeenCalled()
    } finally { await h.close() }
  })
})

describe('Phase 0 Task 10A authoritative SQLite phase-test records', () => {
  it('uses schema v6, applies ordered migrations, and creates the exact phase table contract', async () => {
    const dbPath = await makeTemporaryDatabasePath()
    const opened = openPhaseService(dbPath)
    const service = requireService(opened)

    expect(SQLITE_SCHEMA_VERSION).toBe(6)
    expect(service.health().schemaVersion).toBe(6)
    expect(inspectDatabase(dbPath).migrations).toEqual([
      BASELINE_ROW,
      V2_PHASE_TEST_MIGRATION_ROW,
      V3_PHASE_TEST_MIGRATION_ROW,
      V4_PHASE_TEST_MIGRATION_ROW,
      V5_PHASE_TEST_MIGRATION_ROW,
      V6_PHASE_TEST_MIGRATION_ROW,
    ])

    const snapshot = inspectDatabase(dbPath)
    expect(snapshot.objects.map((row) => row.name)).toEqual([
      'app_migrations',
      'phase_test_records',
    ])
    expect(snapshot.phaseTable).toMatchObject({
      type: 'table',
      name: 'phase_test_records',
      tbl_name: 'phase_test_records',
    })
    if (snapshot.phaseTable === undefined) return

    expect(snapshot.phaseColumns.map((row) => row.name)).toEqual([
      'sequence',
      'phase',
      'demo_id',
      'build',
      'time',
      'result',
      'note',
    ])
    expect(snapshot.phaseColumns.map((row) => row.type)).toEqual([
      'INTEGER',
      'TEXT',
      'TEXT',
      'TEXT',
      'TEXT',
      'TEXT',
      'TEXT',
    ])

    const ddl = normalizeSql(String(snapshot.phaseTable.sql))
    expect(ddl).toBe(normalizeSql(V6_PHASE_TEST_DDL))
    expect(ddl).toContain("check (phase in ('0', '1', '2', '3', '4'))")
    expect(ddl).toContain("phase = '4'")
    expect(snapshot.objects.some((row) => String(row.name).includes('temp'))).toBe(false)
    expectNoPrivateContent(snapshot)
  })

  it('migrates an existing v1 database in place without replacing its path or history', async () => {
    const dbPath = await seedMigrationHistory('v1')
    const opened = openPhaseService(dbPath)
    const service = requireService(opened)

    expect(service.health().schemaVersion).toBe(6)
    expect(inspectDatabase(dbPath).migrations).toEqual([
      BASELINE_ROW,
      V2_PHASE_TEST_MIGRATION_ROW,
      V3_PHASE_TEST_MIGRATION_ROW,
      V4_PHASE_TEST_MIGRATION_ROW,
      V5_PHASE_TEST_MIGRATION_ROW,
      V6_PHASE_TEST_MIGRATION_ROW,
    ])
    expect(inspectDatabase(dbPath).phaseTable).toBeDefined()
    expectNoPrivateContent(opened.telemetry.events)
  })

  it('migrates an exact v2 database while preserving nonconsecutive sequences, append order, and reopen state', async () => {
    const firstSeed = {
      sequence: 2,
      record: validRecord({
        demoId: 'P0-D2',
        build: 'v2-build-sequence-2',
        note: 'v2-sequence-2',
      }),
    } as const
    const secondSeed = {
      sequence: 9,
      record: validRecord({
        demoId: 'P0-D3',
        build: 'v2-build-sequence-9',
        result: 'failed',
        note: 'v2-sequence-9',
      }),
    } as const
    const dbPath = await seedExactV2PhaseDatabase([firstSeed, secondSeed])

    const seededSnapshot = inspectDatabase(dbPath)
    expect(seededSnapshot.migrations).toEqual([
      BASELINE_ROW,
      V2_PHASE_TEST_MIGRATION_ROW,
    ])
    expect(normalizeSql(String(seededSnapshot.phaseTable?.sql))).toBe(normalizeSql(V2_PHASE_TEST_DDL))

    const opened = openPhaseService(dbPath)
    const service = requireService(opened)
    expect(service.health().schemaVersion).toBe(6)
    expect(inspectDatabase(dbPath).phaseRows).toEqual([
      {
        sequence: 2,
        phase: '0',
        demo_id: 'P0-D2',
        build: 'v2-build-sequence-2',
        time: FIXED_TIME,
        result: 'passed',
        note: 'v2-sequence-2',
      },
      {
        sequence: 9,
        phase: '0',
        demo_id: 'P0-D3',
        build: 'v2-build-sequence-9',
        time: FIXED_TIME,
        result: 'failed',
        note: 'v2-sequence-9',
      },
    ])
    expect(readRecords(service)).toEqual([secondSeed.record, firstSeed.record])

    const appended = validRecord({
      demoId: 'P0-D4',
      build: 'v3-build-after-copy',
      note: 'v3-after-copy',
    })
    expect(service.appendPhaseTestRecord(appended)).toEqual({ ok: true, value: undefined })
    const afterAppend = inspectDatabase(dbPath)
    expect(afterAppend.phaseRows.at(-1)).toEqual({
      sequence: 10,
      phase: '0',
      demo_id: 'P0-D4',
      build: 'v3-build-after-copy',
      time: FIXED_TIME,
      result: 'passed',
      note: 'v3-after-copy',
    })
    expect(afterAppend.migrations).toEqual([
      BASELINE_ROW,
      V2_PHASE_TEST_MIGRATION_ROW,
      V3_PHASE_TEST_MIGRATION_ROW,
      V4_PHASE_TEST_MIGRATION_ROW,
      V5_PHASE_TEST_MIGRATION_ROW,
      V6_PHASE_TEST_MIGRATION_ROW,
    ])

    const beforeReopen = inspectDatabase(dbPath)
    expect(service.close()).toEqual({ ok: true, value: undefined })
    const reopened = requireService(openPhaseService(dbPath))
    expect(reopened.health().schemaVersion).toBe(6)
    expect(inspectDatabase(dbPath)).toEqual(beforeReopen)
    expect(readRecords(reopened)).toEqual([appended, secondSeed.record, firstSeed.record])
    expectNoPrivateContent(beforeReopen)
    expectNoPrivateContent(opened.telemetry.events)
  })

  it('rolls back an injected v3 copy failure with the exact v2 rows and schema intact', async () => {
    const firstSeed = {
      sequence: 3,
      record: validRecord({ demoId: 'P0-D1', build: 'v2-copy-build-3', note: 'v2-copy-3' }),
    } as const
    const secondSeed = {
      sequence: 8,
      record: validRecord({ demoId: 'P0-D5', build: 'v2-copy-build-8', note: 'v2-copy-8' }),
    } as const
    const dbPath = await seedExactV2PhaseDatabase([firstSeed, secondSeed])
    const before = inspectDatabase(dbPath)
    const harness = makePhaseDriverHarness('migration-copy')
    harness.arm()

    const opened = openPhaseService(dbPath, harness.factory)

    expect(opened.result).toEqual({
      ok: false,
      error: { code: 'sqlite_migration_failed', reason: 'migration_transaction_failed' },
    })
    expect(harness.operations).toContain('begin')
    expect(harness.operations).toContain('migration-copy')
    expect(harness.operations).toContain('rollback')
    expect(harness.operations).not.toContain('commit')

    const after = inspectDatabase(dbPath)
    expect(after).toEqual(before)
    expect(after.migrations).toEqual([
      BASELINE_ROW,
      V2_PHASE_TEST_MIGRATION_ROW,
    ])
    expect(after.objects.map((row) => row.name)).toEqual([
      'app_migrations',
      'phase_test_records',
    ])
    expect(after.objects.some((row) => String(row.name).includes('temp'))).toBe(false)
    expectNoPrivateContent(after)
    expectNoPrivateContent(opened.telemetry.events)
  })

  it.each([
    {
      label: 'malformed',
      kind: 'malformed' as const,
      failure: { code: 'sqlite_schema_invalid', reason: 'schema_ddl_invalid' },
      expectedMigrations: [],
    },
    {
      label: 'gapped',
      kind: 'gap' as const,
      failure: { code: 'sqlite_schema_invalid', reason: 'schema_gap' },
      expectedMigrations: [BASELINE_ROW, V3_PHASE_TEST_MIGRATION_ROW],
    },
    {
      label: 'future',
      kind: 'future' as const,
      failure: { code: 'sqlite_schema_too_new', reason: 'schema_future_version' },
      expectedMigrations: [{ version: 7, name: 'future_migration' }],
    },
  ])('rejects $label migration histories with stable metadata and no repair', async ({ kind, failure, expectedMigrations }) => {
    const dbPath = await seedMigrationHistory(kind)
    const opened = openPhaseService(dbPath)

    expect(opened.result).toEqual({ ok: false, error: failure })
    expect(opened.telemetry.events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        module: 'sqlite',
        status: 'failed',
        error_code: failure.code,
        reason: `cause=${failure.reason}`,
      }),
    ]))
    expectNoPrivateContent(opened.telemetry.events)
    expect(inspectDatabase(dbPath).migrations).toEqual(expectedMigrations)
  })

  it('rejects invalid record shapes before BEGIN IMMEDIATE and never returns input content in errors', async () => {
    const dbPath = await makeTemporaryDatabasePath()
    const harness = makePhaseDriverHarness()
    const opened = openPhaseService(dbPath, harness.factory)
    const service = requireService(opened)
    harness.arm()

    const base = validRecord()
    const recordWithoutNote = { ...base }
    Reflect.deleteProperty(recordWithoutNote, 'note')
    const invalidRecords: readonly {
      readonly record: unknown
      readonly failure: PhaseTestFailure
    }[] = [
      {
        record: { ...base, phase: 0 },
        failure: { code: 'sqlite_phase_record_invalid', reason: 'phase_invalid' },
      },
      {
        record: { ...base, phase: '5' },
        failure: { code: 'sqlite_phase_record_invalid', reason: 'phase_invalid' },
      },
      {
        record: { ...base, phase: '1' },
        failure: { code: 'sqlite_phase_record_invalid', reason: 'record_invalid' },
      },
      {
        record: { ...base, demoId: 'P1-D1', result: 'not_executed' },
        failure: { code: 'sqlite_phase_record_invalid', reason: 'record_invalid' },
      },
      {
        record: { ...validPhase1Record({ result: 'not_executed' }), demoId: 'P0-D1' },
        failure: { code: 'sqlite_phase_record_invalid', reason: 'record_invalid' },
      },
      {
        record: { ...base, result: 'not_executed' },
        failure: { code: 'sqlite_phase_record_invalid', reason: 'record_invalid' },
      },
      {
        record: { ...validPhase1Record(), demoId: 'P1-D7' },
        failure: { code: 'sqlite_phase_record_invalid', reason: 'record_invalid' },
      },
      {
        record: { ...base, result: 'unknown' },
        failure: { code: 'sqlite_phase_record_invalid', reason: 'record_invalid' },
      },
      {
        record: { ...base, time: '2026-08-19T00:00:00Z' },
        failure: { code: 'sqlite_phase_record_invalid', reason: 'record_invalid' },
      },
      {
        record: { ...base, build: 'build\nunsafe' },
        failure: { code: 'sqlite_phase_record_invalid', reason: 'record_invalid' },
      },
      {
        record: { ...base, build: 'b'.repeat(MAX_METADATA_LENGTH + 1) },
        failure: { code: 'sqlite_phase_record_invalid', reason: 'record_invalid' },
      },
      {
        record: { ...base, note: 'note\nunsafe' },
        failure: { code: 'sqlite_phase_record_invalid', reason: 'record_invalid' },
      },
      {
        record: { ...base, note: 'n'.repeat(MAX_METADATA_LENGTH + 1) },
        failure: { code: 'sqlite_phase_record_invalid', reason: 'record_invalid' },
      },
      {
        record: recordWithoutNote,
        failure: { code: 'sqlite_phase_record_invalid', reason: 'record_invalid' },
      },
      {
        record: { ...base, extra: 'unexpected' },
        failure: { code: 'sqlite_phase_record_invalid', reason: 'record_invalid' },
      },
      {
        record: { ...base, guestId: SYNTHETIC_PRIVATE_MARKER },
        failure: { code: 'sqlite_phase_record_invalid', reason: 'record_invalid' },
      },
      {
        record: { ...base, profileId: SYNTHETIC_PRIVATE_MARKER },
        failure: { code: 'sqlite_phase_record_invalid', reason: 'record_invalid' },
      },
      {
        record: { ...base, note: 'profileId=synthetic-id' },
        failure: { code: 'sqlite_phase_record_invalid', reason: 'record_invalid' },
      },
    ]

    for (const invalidRecord of invalidRecords) {
      const before = harness.operations.length
      const first = service.appendPhaseTestRecord(invalidRecord.record)
      const firstFailure = requireFailure(first)
      expect(firstFailure).toEqual(invalidRecord.failure)
      const second = service.appendPhaseTestRecord(invalidRecord.record)
      expect(second).toEqual(first)
      expect(harness.operations.slice(before)).not.toContain('begin')
      expectNoPrivateContent(firstFailure)
    }

    expect(inspectDatabase(dbPath).phaseRows).toEqual([])
    expectNoPrivateContent(opened.telemetry.events)
  })

  it('appends passed and failed attempts atomically in insert, prune, commit order', async () => {
    const dbPath = await makeTemporaryDatabasePath()
    const harness = makePhaseDriverHarness()
    const opened = openPhaseService(dbPath, harness.factory)
    const service = requireService(opened)
    harness.arm()

    expect(service.appendPhaseTestRecord(validRecord())).toEqual({ ok: true, value: undefined })
    expect(service.appendPhaseTestRecord(validRecord({
      demoId: 'P0-D2',
      result: 'failed',
      note: 'adapter-failed',
    }))).toEqual({ ok: true, value: undefined })
    expect(harness.operations.slice(-8)).toEqual([
      'begin', 'insert', 'prune', 'commit',
      'begin', 'insert', 'prune', 'commit',
    ])

    const snapshot = inspectDatabase(dbPath)
    expect(snapshot.phaseRows).toEqual([
      {
        sequence: 1,
        phase: '0',
        demo_id: 'P0-D1',
        build: 'build-abc123',
        time: FIXED_TIME,
        result: 'passed',
        note: 'phase-check',
      },
      {
        sequence: 2,
        phase: '0',
        demo_id: 'P0-D2',
        build: 'build-abc123',
        time: FIXED_TIME,
        result: 'failed',
        note: 'adapter-failed',
      },
    ])
    expectNoPrivateContent(snapshot)
    expectNoPrivateContent(opened.telemetry.events)
  })

  it('round-trips P1-D1 through P1-D6 including not_executed and isolates phase reads', async () => {
    const dbPath = await makeTemporaryDatabasePath()
    const service = requireService(openPhaseService(dbPath))
    const phase0Record = validRecord({
      demoId: 'P0-D5',
      build: 'phase0-isolated-build',
      note: 'phase0-isolated',
    })
    const phase1Records: readonly Phase1TestRecord[] = PHASE1_DEMO_IDS.map((demoId, index) => {
      const result = PHASE1_RESULT_VALUES[index % PHASE1_RESULT_VALUES.length]
      if (result === undefined) throw new Error('expected phase-one result fixture')
      return validPhase1Record({
        demoId,
        build: `phase1-build-${index + 1}`,
        result,
        note: `phase1-${index + 1}`,
      })
    })

    expect(service.appendPhaseTestRecord(phase0Record)).toEqual({ ok: true, value: undefined })
    for (const record of phase1Records) {
      expect(service.appendPhaseTestRecord(record)).toEqual({ ok: true, value: undefined })
    }

    const phase1Read = readRecordsForPhase(service, '1')
    expect(phase1Read).toEqual([...phase1Records].reverse())
    expect(phase1Read).toContainEqual(expect.objectContaining({
      demoId: 'P1-D4',
      result: 'not_executed',
    }))
    expect(readRecordsForPhase(service, '0')).toEqual([phase0Record])
    expectNoPrivateContent(phase1Read)
    expectNoPrivateContent(readRecordsForPhase(service, '0'))
  })

  it('round-trips Phase 2 evidence independently', async () => {
    const service = requireService(openPhaseService(await makeTemporaryDatabasePath()))
    const records = (['P2-D1', 'P2-D2', 'P2-D3', 'P2-D4', 'P2-D5'] as const)
      .map((demoId) => validPhase2Record({ demoId }))
    for (const record of records) {
      expect(service.appendPhaseTestRecord(record)).toEqual({ ok: true, value: undefined })
    }
    expect(readRecordsForPhase(service, '2')).toEqual([...records].reverse())
    expect(readRecordsForPhase(service, '1')).toEqual([])
  })

  it('migrates exact v4 Phase 0-2 evidence to v5 without changing records', async () => {
    const phase0 = validRecord({ demoId: 'P0-D4', note: 'v4-phase0' })
    const phase2 = validPhase2Record({ demoId: 'P2-D3', note: 'v4-phase2' })
    const dbPath = await seedExactV4PhaseDatabase([
      { sequence: 4, record: phase0 },
      { sequence: 11, record: phase2 },
    ])

    const service = requireService(openPhaseService(dbPath))
    const snapshot = inspectDatabase(dbPath)

    expect(service.health().schemaVersion).toBe(6)
    expect(snapshot.migrations).toEqual([
      BASELINE_ROW,
      V2_PHASE_TEST_MIGRATION_ROW,
      V3_PHASE_TEST_MIGRATION_ROW,
      V4_PHASE_TEST_MIGRATION_ROW,
      V5_PHASE_TEST_MIGRATION_ROW,
      V6_PHASE_TEST_MIGRATION_ROW,
    ])
    expect(snapshot.phaseRows.map(({ sequence, ...record }) => record)).toEqual([
      {
        phase: phase0.phase, demo_id: phase0.demoId, build: phase0.build,
        time: phase0.time, result: phase0.result, note: phase0.note,
      },
      {
        phase: phase2.phase, demo_id: phase2.demoId, build: phase2.build,
        time: phase2.time, result: phase2.result, note: phase2.note,
      },
    ])
    expect(readRecordsForPhase(service, '0')).toEqual([phase0])
    expect(readRecordsForPhase(service, '2')).toEqual([phase2])
  })

  it('round-trips Phase 3 evidence independently', async () => {
    const service = requireService(openPhaseService(await makeTemporaryDatabasePath()))
    const records = (['P3-D1', 'P3-D2', 'P3-D3', 'P3-D4'] as const)
      .map((demoId) => validPhase3Record({ demoId }))
    for (const record of records) {
      expect(service.appendPhaseTestRecord(record)).toEqual({ ok: true, value: undefined })
    }
    expect(readRecordsForPhase(service, '3')).toEqual([...records].reverse())
    expect(readRecordsForPhase(service, '2')).toEqual([])
  })

  it('migrates exact v5 Phase 3 evidence to v6 without changing it', async () => {
    const record = validPhase3Record({ demoId: 'P3-D4', note: 'v5-phase3' })
    const service = requireService(openPhaseService(await seedExactV5PhaseDatabase(record)))

    expect(service.health().schemaVersion).toBe(6)
    expect(readRecordsForPhase(service, '3')).toEqual([record])
    expect(readRecordsForPhase(service, '4')).toEqual([])
  })

  it('preserves legacy Phase 3 notes during migration but only exposes a metadata placeholder', async () => {
    const record = validPhase3Record({ note: 'Synthetic legacy audio check accepted' })
    const dbPath = await seedExactV5PhaseDatabase(record)
    const opened = openPhaseService(dbPath)
    const service = requireService(opened)
    expect(service.health().schemaVersion).toBe(6)
    expect(readRecordsForPhase(service, '3')).toEqual([{ ...record, note: 'legacy_note_redacted' }])
    expect(service.appendPhaseTestRecord(record).ok).toBe(false)
    const database = new DatabaseSync(dbPath, { readOnly: true })
    try {
      expect(database.prepare('SELECT note FROM phase_test_records').get()?.note).toBe(record.note)
    } finally { database.close() }
    expect(JSON.stringify(opened.telemetry.events)).not.toContain(record.note)
  })

  it('round-trips all Phase 4 demo records independently', async () => {
    const service = requireService(openPhaseService(await makeTemporaryDatabasePath()))
    const records = (['P4-D1', 'P4-D2', 'P4-D3', 'P4-D4', 'P4-D5', 'P4-D6', 'P4-D7', 'P4-D8'] as const)
      .map((demoId) => validPhase4Record({ demoId }))
    for (const record of records) {
      expect(service.appendPhaseTestRecord(record)).toEqual({ ok: true, value: undefined })
    }
    expect(readRecordsForPhase(service, '4')).toEqual([...records].reverse())
    expect(readRecordsForPhase(service, '3')).toEqual([])
  })

  it.each(['insert', 'prune', 'commit'] as const)('rolls back an append when $failure fails', async (failure) => {
    const dbPath = await makeTemporaryDatabasePath()
    const harness = makePhaseDriverHarness(failure)
    const service = requireService(openPhaseService(dbPath, harness.factory))

    if (failure === 'prune') {
      for (let index = 0; index < 20; index += 1) {
        expect(service.appendPhaseTestRecord(validRecord({
          demoId: DEMO_IDS[index % DEMO_IDS.length],
          build: `build-${index}`,
          time: new Date(Date.UTC(2026, 7, 19, 0, 0, index)).toISOString(),
          note: `attempt-${index}`,
        }))).toEqual({ ok: true, value: undefined })
      }
    }

    const before = readRecords(service)
    harness.arm()
    const failed = service.appendPhaseTestRecord(validRecord({
      demoId: 'P0-D3',
      result: 'mock_passed',
      note: 'synthetic-failure-path',
    }))
    const error = requireFailure(failed)

    expect(harness.operations).toContain('begin')
    expect(harness.operations).toContain(failure)
    expect(harness.operations).toContain('rollback')
    expect(harness.operations.lastIndexOf('rollback')).toBeGreaterThan(
      harness.operations.lastIndexOf('begin'),
    )
    expect(readRecords(service)).toEqual(before)
    expectNoPrivateContent(error)
    expect(inspectDatabase(dbPath).phaseRows.length).toBe(before.length)
  })

  it('prunes to newest twenty, reads phase zero newest-first, and returns defensive copies', async () => {
    const dbPath = await makeTemporaryDatabasePath()
    const service = requireService(openPhaseService(dbPath))

    for (let index = 0; index < 25; index += 1) {
      expect(service.appendPhaseTestRecord(validRecord({
        demoId: DEMO_IDS[index % DEMO_IDS.length],
        build: `build-${index}`,
        time: new Date(Date.UTC(2026, 7, 19, 0, 0, index)).toISOString(),
        result: RESULT_VALUES[index % RESULT_VALUES.length],
        note: `attempt-${index}`,
      }))).toEqual({ ok: true, value: undefined })
    }

    const records = readRecords(service)
    expect(records).toHaveLength(20)
    expect(records.map((record) => record.build)).toEqual(
      Array.from({ length: 20 }, (_, index) => `build-${24 - index}`),
    )
    for (const record of records) expectRecordShape(record)

    const first = records[0]
    if (first === undefined) throw new Error('expected newest phase-test record')
    const mutableFirst = first as { build: string; note?: string }
    mutableFirst.build = 'tampered-build'
    mutableFirst.note = 'tampered-note'

    const reread = readRecords(service)
    expect(reread[0]).toEqual(expect.objectContaining({
      build: 'build-24',
      note: 'attempt-24',
    }))
    expect(inspectDatabase(dbPath).phaseRows).toHaveLength(20)
  })

  it('fails closed after SQLite close with the existing stable service convention', async () => {
    const dbPath = await makeTemporaryDatabasePath()
    const service = requireService(openPhaseService(dbPath))
    expect(service.close()).toEqual({ ok: true, value: undefined })

    expect(service.appendPhaseTestRecord(validRecord())).toEqual({
      ok: false,
      error: { code: 'sqlite_closed', reason: 'service_closed' },
    })
    expect(service.readPhaseTestRecords('0')).toEqual({
      ok: false,
      error: { code: 'sqlite_closed', reason: 'service_closed' },
    })
  })

  it('supplies the SQLite reader to Console Phase Tests while telemetry remains supplementary', async () => {
    const record = validRecord({ demoId: 'P0-D4', result: 'mock_passed', note: 'sqlite-authoritative' })
    const sqlite = makeBootSqliteFake(record)
    const telemetry = makeTelemetry()
    const runtime = bootSequence(makeBootOptions(sqlite, telemetry) as never) as unknown as {
      readonly ready: Promise<void>
      readonly console: { getPhaseTests(): Promise<{ ok: boolean; value?: unknown }> }
    }

    await runtime.ready
    const result = await runtime.console.getPhaseTests()
    expect(result.ok).toBe(true)
    expect(sqlite.readCalls).toEqual(['0'])
    expect(telemetry.readPage).not.toHaveBeenCalled()
    if (result.ok) {
      expect(result.value).toEqual(expect.objectContaining({ records: [record] }))
      expectNoPrivateContent(result.value)
    }
  })

  it('flushes telemetry and closes SQLite exactly once across idempotent shutdown calls', async () => {
    const sqlite = makeBootSqliteFake(validRecord())
    const telemetry = makeTelemetry()
    const runtime = bootSequence(makeBootOptions(sqlite, telemetry) as never) as unknown as {
      readonly ready: Promise<void>
      readonly shutdown: () => Promise<void>
    }

    await runtime.ready
    expect(typeof runtime.shutdown).toBe('function')
    await runtime.shutdown()
    await runtime.shutdown()

    expect(telemetry.flush).toHaveBeenCalledTimes(1)
    expect(telemetry.close).toHaveBeenCalledTimes(1)
    expect(sqlite.closeCalls).toBe(1)
  })

  it('keeps Main SQLite at userData/mirror.sqlite and gates will-quit until idempotent shutdown settles', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'magic-mirror-main-sqlite-'))
    temporaryDirectories.push(userData)
    const harness = makeMainIndexHarness({ userData })
    const restoreResourcesPath = defineSyntheticResourcesPath()

    try {
      await import('../../src/main/index')
      await flushMicrotasks()

      expect(harness.bootCalls).toHaveLength(1)
      expect(harness.bootCalls[0]).toEqual(expect.objectContaining({
        sqlitePath: join(userData, 'mirror.sqlite'),
      }))

      const willQuit = harness.appHandlers.get('will-quit')
      expect(willQuit).toEqual(expect.any(Function))
      if (willQuit === undefined) return

      const finalEvent = { preventDefault: vi.fn() }
      harness.app.quit.mockImplementation(() => {
        const reentrantWillQuit = harness.appHandlers.get('will-quit')
        reentrantWillQuit?.(finalEvent)
      })

      const firstEvent = { preventDefault: vi.fn() }
      willQuit(firstEvent)
      expect(firstEvent.preventDefault).toHaveBeenCalledTimes(1)
      expect(harness.app.quit).not.toHaveBeenCalled()

      const repeatedEvent = { preventDefault: vi.fn() }
      willQuit(repeatedEvent)
      expect(repeatedEvent.preventDefault).toHaveBeenCalledTimes(1)
      expect(harness.app.quit).not.toHaveBeenCalled()

      await flushMicrotasks()
      expect(harness.shutdown).toHaveBeenCalledTimes(1)
      expect(harness.stopOperatorControl).toHaveBeenCalledTimes(1)
      expect(harness.app.quit).not.toHaveBeenCalled()

      harness.deferredShutdown.resolve()
      await flushMicrotasks()

      expect(harness.app.quit).toHaveBeenCalledTimes(1)
      expect(finalEvent.preventDefault).not.toHaveBeenCalled()
      expect(harness.shutdown).toHaveBeenCalledTimes(1)
    } finally {
      restoreResourcesPath()
    }
  })

  it('gates smoke exitWithMarker app.exit behind the pending shutdown and preserves code 2', async () => {
    vi.useFakeTimers()
    const stdoutWrite = stubImmediateMarkerFlush()
    const harness = makeMainIndexHarness({ smoke: true })
    const restoreResourcesPath = defineSyntheticResourcesPath()

    try {
      await import('../../src/main/index')
      await waitForMainReady(harness)
      expect(harness.shutdown).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(1)
      await flushMicrotasks()
      expect(harness.shutdown).toHaveBeenCalledTimes(1)
      expect(harness.app.exit).not.toHaveBeenCalled()

      harness.deferredShutdown.resolve()
      await flushMicrotasks()

      expect(harness.app.exit).toHaveBeenCalledTimes(1)
      expect(harness.app.exit).toHaveBeenCalledWith(2)
    } finally {
      restoreResourcesPath()
      stdoutWrite.mockRestore()
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })

  it('gates crash exitWithMarker app.exit behind the pending shutdown and preserves code 1', async () => {
    vi.useFakeTimers()
    const stdoutWrite = stubImmediateMarkerFlush()
    const harness = makeMainIndexHarness({ crashGiveUp: true })
    const restoreResourcesPath = defineSyntheticResourcesPath()

    try {
      await import('../../src/main/index')
      await flushMicrotasks()

      const renderProcessGone = harness.appHandlers.get('render-process-gone')
      const mirrorWindow = harness.windows[0]
      expect(renderProcessGone).toEqual(expect.any(Function))
      expect(mirrorWindow).toBeDefined()
      if (renderProcessGone === undefined || mirrorWindow === undefined) return

      renderProcessGone(undefined, mirrorWindow.webContents, {
        reason: 'crashed',
        exitCode: 1,
      })
      await flushMicrotasks()

      expect(harness.shutdown).toHaveBeenCalledTimes(1)
      expect(harness.app.exit).not.toHaveBeenCalled()

      harness.deferredShutdown.resolve()
      await flushMicrotasks()

      expect(harness.app.exit).toHaveBeenCalledTimes(1)
      expect(harness.app.exit).toHaveBeenCalledWith(1)
    } finally {
      restoreResourcesPath()
      stdoutWrite.mockRestore()
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })
})
