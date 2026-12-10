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

// --- What may be answered by text (widened 2026-12-09, Scott: approvals in the
// texting session are to "get routed to me via text"). Every approval box is
// relayed EXCEPT the computer-only classes below. Checked in this order; the
// first match wins; anything unrecognised in a dangerous class fails closed.

/** Longest preview texted whole. Over it, nothing is texted (Stevie, 954f32874cf9, 3). */
export const PREVIEW_LIMIT = 1500

// Looks like a password, key or token. TWIN: the same patterns live in Scott's
// transcript keeper, Claude Tasks/leo-transcripts/tooling/export_texting_transcripts.py
// (SECRET). Change both together. A request matching this is never texted in detail.
const SECRET_RE = new RegExp(
  'linq_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,}' +
  '|gho_[A-Za-z0-9]{30,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY' +
  '|(?:password|passwd|api[_-]?key|secret|token)\\\\?["\']?\\s*[:=]\\s*\\\\?["\'][^"\'\\s\\\\]{12,}',
  'i',
)

// Claude Code blanks recognisable keys to "[REDACTED]" before relaying; a request
// that held one still involves a key (Stevie, 959f2386ac55, 1).
const REDACTED_RE = /\[REDACTED\]/i

// A program name, typed alone or by its full location (/usr/bin/security,
// .venv/bin/python): Stevie, 959f2386ac55, 2.
const CMD_START = '(?:^|[\\s;&|(`])(?:[^\\s;&|(`]*/)?'

// Commands that handle keys, passwords and codes.
const CREDENTIAL_CMD_RE = new RegExp(
  CMD_START + '(?:security|op|ssh-add|ssh-keygen|gpg|gh\\s+auth|git\\s+credential)(?:\\s|$)', 'i')

// Changes to the setup: Claude Code's and Codex's settings, Linq's key folder,
// the allowed-number list, the texting folders, Leo's skill files, the vault's
// root files, login items and shell start-up files.
const SETUP_RE = new RegExp(
  [
    '\\.claude\\b', '\\.codex\\b', '\\.linq\\b', 'access\\.json', 'settings(\\.local)?\\.json',
    'config\\.toml', '\\.mcp\\.json', 'Launch(Agents|Daemons)', 'launchctl', 'linq-imessage',
    'phrases\\.md', 'claude-skills', '\\b(CLAUDE|AGENTS|soul|identity|user|index)\\.md\\b',
    '\\.zshrc', '\\.zprofile', '\\.bashrc', '\\.bash_profile', '\\.gitconfig', 'crontab', '\\bsudo\\b',
  ].join('|'),
  'i',
)

// Moving money. Nothing on the Mac does this today; listed so the rule holds.
const MONEY_RE = /pay|purchase|checkout|transfer|refund|charge|invoice|stripe|venmo|zelle|wire|crypto|trade|order/i

// A script opens files itself, so no file rule stops it (Stevie, 954f32874cf9, 1).
// Package installers and build tools run the package's own setup code, so they
// count as scripts too (Stevie, 959f2386ac55, 2).
const SCRIPT_RE = new RegExp(
  CMD_START + '(?:python[0-9.]*|node|deno|bun|ruby|perl|php|osascript|bash|sh|zsh|eval|source|npx|npm' +
  '|xargs|pip[0-9.]*|uv|uvx|pipx|make|brew)(?:\\s|$)|<<', 'i')

// Skipping Scott's pull-request review: any push but a plain branch push,
// merges, and deleting branches.
const GIT_PUSH_RE = /\bgit\b[^;&|\n]*\bpush\b/i
const GIT_REVIEW_SKIP_RE = /\bgh\s+pr\s+merge\b|\bgh\s+api\b[^;&|\n]*merge|\bgit\b[^;&|\n]*\bmerge\b|\bgit\b[^;&|\n]*\bbranch\b[^;&|\n]*\s(-d|-D|--delete)\b/i

export type Decision =
  | { relay: true; detail: string }
  | { relay: false; reason: string; hideDetail: boolean }

/** Decide whether an approval box may be answered by text, and what to show. */
export function decide(toolName: string, description: string, inputPreview: string): Decision {
  const preview = inputPreview || ''
  const all = `${toolName}\n${description || ''}\n${preview}`
  if (SECRET_RE.test(all) || REDACTED_RE.test(all)) return { relay: false, reason: 'it may involve a key or password', hideDetail: true }
  if (all.includes('⋯') || /code points elided|\(value unserializable\)/.test(all) || preview.length > PREVIEW_LIMIT) {
    return { relay: false, reason: 'it is too long to show you in full', hideDetail: false }
  }
  if (!/^[\w:.-]+$/.test(toolName)) return { relay: false, reason: 'the tool name is not readable', hideDetail: false }
  if (MONEY_RE.test(toolName)) return { relay: false, reason: 'it may move money', hideDetail: false }
  const command = toolName === 'Bash' ? commandFromPreview(preview) : null
  if (toolName === 'Bash' && command === null) {
    return { relay: false, reason: 'the command is not readable', hideDetail: false }
  }
  if (command !== null && CREDENTIAL_CMD_RE.test(command)) {
    return { relay: false, reason: 'it handles keys or passwords', hideDetail: true }
  }
  if (SETUP_RE.test(`${description || ''}\n${preview}`)) {
    return { relay: false, reason: "it touches Leo's rules or the Mac's setup", hideDetail: false }
  }
  if (command !== null) {
    if (SCRIPT_RE.test(command)) return { relay: false, reason: 'it runs a script, which can change files unseen', hideDetail: false }
    if (GIT_PUSH_RE.test(command) && !isRelayableBranchPush(command)) {
      return { relay: false, reason: 'it is not a plain push of a work branch', hideDetail: false }
    }
    if (GIT_REVIEW_SKIP_RE.test(command)) return { relay: false, reason: 'it merges or deletes a branch', hideDetail: false }
  }
  return { relay: true, detail: command !== null ? command : preview }
}

/** Kept for the branch-push tests: true when decide() would relay. */
export function isRelayable(toolName: string, inputPreview: string): boolean {
  return decide(toolName, '', inputPreview).relay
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

/**
 * The text sent for a request that may be answered by text. The detail is
 * sent whole: decide() refuses anything over PREVIEW_LIMIT, so nothing here is cut.
 */
export function formatRelayText(requestId: string, toolName: string, description: string, detail: string): string {
  return (
    `Leo needs your OK on the Mini.\n` +
    `What: ${clip(description, 300)}\n` +
    `Tool: ${clip(toolName, 80)}\n` +
    `Details: ${detail}\n\n` +
    `Reply "yes ${requestId}" to allow or "no ${requestId}" to refuse. ` +
    `The box on the Mini works too.`
  )
}

/** The text sent for a request that can only be answered at the computer. */
export function formatComputerOnlyText(toolName: string, description: string, reason: string, hideDetail: boolean): string {
  const what = hideDetail ? clip(toolName, 60) : `${clip(toolName, 60)}: ${clip(description, 200)}`
  return (
    `Leo is stopped at an approval box on the Mini (${what}). ` +
    `This one can only be answered there, not by text, because ${reason}.`
  )
}
