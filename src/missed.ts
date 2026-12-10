/**
 * Missed approvals (Scott's copy, 2026-12-09). When Scott does not answer an
 * approval box in time, the add-on says no for him and notes the step here,
 * so Leo can ask him again when he is back. A step stays open until Scott
 * answers its retry or texts "drop <number>"; closed steps stay as a record.
 *
 * Kept in a file of the add-on's own beside its other state, so it survives a
 * restart. Never holds a code or a step's details: only a one-line "what", and
 * for steps that may be retried, a one-way hash to recognise the retry.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Kind } from './relay.js'

export type MissedStatus = 'open' | 'answered yes' | 'answered no' | 'answered at the Mini' | 'dropped by Scott'

export interface MissedEntry {
  n: number
  what: string
  kind: Kind
  fingerprint: string | null
  firstMissedAt: string
  lastMissedAt: string
  misses: number
  /** Leo has been told about this miss; told again only if a retry is missed too. */
  mentioned: boolean
  status: MissedStatus
  closedAt?: string
}

/** Entries kept in the file; open ones are always kept. */
export const MISSED_KEEP = 200

export class MissedList {
  private entries: MissedEntry[] = []

  constructor(private file: string, private now: () => Date = () => new Date()) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf-8'))
      if (Array.isArray(raw?.entries)) this.entries = raw.entries
    } catch (e: any) {
      if (e?.code !== 'ENOENT') console.error('[imessage] missed approvals: could not read the file, starting empty:', e.message)
    }
  }

  private save(): void {
    const open = this.entries.filter((e) => e.status === 'open')
    const closed = this.entries.filter((e) => e.status !== 'open')
    const room = Math.max(0, MISSED_KEEP - open.length)
    const keepClosed = new Set(closed.slice(Math.max(0, closed.length - room)))
    this.entries = this.entries.filter((e) => e.status === 'open' || keepClosed.has(e))
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      const tmp = `${this.file}.tmp`
      fs.writeFileSync(tmp, JSON.stringify({ entries: this.entries }, null, 2) + '\n', { mode: 0o600 })
      fs.renameSync(tmp, this.file)
    } catch (e: any) {
      console.error('[imessage] missed approvals: could not save:', e.message)
    }
  }

  /** Note a step that timed out. A retry of an open step raises its count instead of adding a line. */
  recordMiss(step: { what: string; kind: Kind; fingerprint: string | null }): MissedEntry {
    const at = this.now().toISOString()
    const same = step.fingerprint ? this.findOpenByFingerprint(step.fingerprint) : null
    if (same) {
      same.misses += 1
      same.lastMissedAt = at
      same.mentioned = false
      same.what = step.what
      same.kind = step.kind
      this.save()
      return same
    }
    const n = this.entries.reduce((m, e) => Math.max(m, e.n), 0) + 1
    const entry: MissedEntry = {
      n, what: step.what, kind: step.kind, fingerprint: step.fingerprint,
      firstMissedAt: at, lastMissedAt: at, misses: 1, mentioned: false, status: 'open',
    }
    this.entries.push(entry)
    this.save()
    return entry
  }

  findOpenByFingerprint(fp: string): MissedEntry | null {
    return this.entries.find((e) => e.status === 'open' && e.fingerprint === fp) ?? null
  }

  /** Close one open step. Returns it, or null if there is no such open step. */
  close(n: number, status: Exclude<MissedStatus, 'open'>): MissedEntry | null {
    const e = this.entries.find((x) => x.n === n && x.status === 'open')
    if (!e) return null
    e.status = status
    e.closedAt = this.now().toISOString()
    this.save()
    return e
  }

  dropAll(): MissedEntry[] {
    const open = this.open()
    const at = this.now().toISOString()
    for (const e of open) { e.status = 'dropped by Scott'; e.closedAt = at }
    if (open.length) this.save()
    return open
  }

  open(): MissedEntry[] {
    return this.entries.filter((e) => e.status === 'open')
  }

  /** Open steps Leo has not yet been told about. */
  unmentioned(): MissedEntry[] {
    return this.entries.filter((e) => e.status === 'open' && !e.mentioned)
  }

  markMentioned(ns: number[]): void {
    let changed = false
    for (const e of this.entries) if (ns.includes(e.n) && !e.mentioned) { e.mentioned = true; changed = true }
    if (changed) this.save()
  }

  all(): MissedEntry[] {
    return [...this.entries]
  }
}
