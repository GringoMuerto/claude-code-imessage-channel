/**
 * Permission relay rules (Scott's copy, branch scott/permission-relay).
 *
 * Claude Code can pass an approval box to a channel so it can be answered
 * from a phone (docs: channels-reference, "Relay permission prompts").
 * This file holds the pure decisions, so they can be tested without Linq:
 *
 *   - which approval requests may be answered by text at all (the relay list)
 *   - what a texted verdict looks like
 *   - which request ids are open
 *
 * Everything here fails closed: anything not recognised is NOT relayed and
 * stays answerable only at the computer.
 */

// "yes abcde" / "no abcde" / "y abcde" / "n abcde". The id alphabet is the one
// Claude Code issues: five lowercase letters, never "l". /i tolerates a phone
// capitalising the reply; the id is lowercased before use.
export const PERMISSION_REPLY_RE = /^\s*(y|yes|n|no)\s+([a-km-z]{5})\s*$/i

export interface Verdict {
  requestId: string
  behavior: 'allow' | 'deny'
}

export function parseVerdict(text: string): Verdict | null {
  const m = PERMISSION_REPLY_RE.exec(text || '')
  if (!m) return null
  return {
    requestId: m[2].toLowerCase(),
    behavior: m[1].toLowerCase().startsWith('y') ? 'allow' : 'deny',
  }
}

// The whole command must be exactly: git push [-u] origin <one plain branch>.
// Defined by what is allowed, not by what is banned (Stevie, 2026-12-09).
const BRANCH_PUSH_RE = /^git push( -u)? origin ([A-Za-z0-9][A-Za-z0-9._/-]*)$/
const REFUSED_BRANCH_NAMES = new Set(['main', 'master', 'head'])

/**
 * Pull the shell command out of Claude Code's input_preview for a Bash call.
 * The preview is "JSON-shaped display text"; if it does not parse as JSON
 * with a string `command`, there is no command and nothing is relayed.
 */
export function commandFromPreview(inputPreview: string): string | null {
  try {
    const parsed = JSON.parse(inputPreview)
    if (parsed && typeof parsed === 'object' && typeof parsed.command === 'string') {
      return parsed.command
    }
  } catch { /* not JSON: fail closed */ }
  return null
}

/** True only for a plain push of one work branch to origin. */
export function isRelayableBranchPush(command: string): boolean {
  // No trimming of inner text and no normalising: the command must already be
  // in the one allowed shape. Leading/trailing spaces alone are tolerated.
  const cmd = command.trim()
  // An elided preview means we cannot see the whole command.
  if (cmd.includes('⋯')) return false
  const m = BRANCH_PUSH_RE.exec(cmd)
  if (!m) return false
  const branch = m[2]
  if (REFUSED_BRANCH_NAMES.has(branch.toLowerCase())) return false
  if (branch.toLowerCase().startsWith('refs/')) return false
  if (branch.includes('..') || branch.endsWith('/') || branch.endsWith('.')) return false
  return true
}

/** The relay list. One entry for now: a plain branch push run through Bash. */
export function isRelayable(toolName: string, inputPreview: string): boolean {
  if (toolName !== 'Bash') return false
  const command = commandFromPreview(inputPreview)
  if (command === null) return false
  return isRelayableBranchPush(command)
}

/**
 * A verdict counts only from a sender that is literally on the allowlist.
 * The "open" policy and any fallback to "the other person in the chat" do
 * not count here: those were written for chat messages, not approvals.
 */
export function senderMayApprove(explicitSender: string, allowFrom: string[]): boolean {
  return !!explicitSender && allowFrom.includes(explicitSender)
}

/** Open relayed requests. An id is usable once and expires. */
export class PendingRequests {
  private open = new Map<string, number>()
  constructor(private ttlMs = 30 * 60 * 1000, private now: () => number = Date.now) {}

  add(requestId: string): void {
    this.open.set(requestId, this.now())
  }

  /** Returns true and closes the request if it was open and not expired. */
  take(requestId: string): boolean {
    const at = this.open.get(requestId)
    if (at === undefined) return false
    this.open.delete(requestId)
    return this.now() - at <= this.ttlMs
  }

  get size(): number {
    return this.open.size
  }
}

function clip(text: string, max: number): string {
  const t = (text || '').replace(/\s+/g, ' ').trim()
  if (t.length <= max) return t
  // Keep the end as well as the start: the end of a command matters.
  const head = Math.ceil(max * 0.6)
  const tail = max - head
  return `${t.slice(0, head)} [...] ${t.slice(t.length - tail)}`
}

/** The text sent for a request that may be answered by text. */
export function formatRelayText(requestId: string, description: string, command: string): string {
  return (
    `Leo is waiting for your OK to push to GitHub.\n` +
    `What: ${clip(description, 200)}\n` +
    `Command: ${clip(command, 1000)}\n\n` +
    `Reply "yes ${requestId}" to allow or "no ${requestId}" to refuse. ` +
    `The box on the computer works too.`
  )
}

/** The text sent for a request that can only be answered at the computer. */
export function formatComputerOnlyText(toolName: string, description: string): string {
  return (
    `Leo is stopped at an approval box on the computer (${clip(toolName, 60)}: ${clip(description, 200)}). ` +
    `This one can only be answered there, not by text.`
  )
}
