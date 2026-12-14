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
import { createHash } from 'node:crypto'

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

// --- Build steps in Scott's skills repository, answerable by text (Scott,
// 2026-12-14: "nothing stops you from getting to do what you need to do ...
// Everything is pushed to me via text for approval"). Before this, any command
// naming claude-skills was Mini-only, so no change to an agent could be finished
// by text. Defined by what is allowed: the whole command must be exactly one of
// these shapes, run from the repository by an exact cd. Anything else that names
// the repository still stays at the Mini. Scott sees the whole command.
const SKILLS_REPO_CD = String.raw`cd (?:~|/Users/gringomuerto)/git-repos/claude-skills && `
const REPO_FILE = String.raw`plugins/[A-Za-z0-9_-]+(?:/[A-Za-z0-9._-]+)*`
const BUILD_STEPS: { re: RegExp; summary: string }[] = [
  {
    re: new RegExp('^' + SKILLS_REPO_CD + String.raw`(git push(?: -u)? origin [A-Za-z0-9][A-Za-z0-9._/-]*)$`),
    summary: 'a plain push of one work branch of the skills repository: cd ~/git-repos/claude-skills && git push [-u] origin <work branch>',
  },
  {
    // Named one by one, so a check Leo has just written waits for Scott at the Mini
    // (Stevie, 46242d17b812, finding 1). A new guard test joins this list by a reviewed change.
    re: new RegExp('^' + SKILLS_REPO_CD + String.raw`python3 -B plugins/athlete-agency/hooks/test_guard_(?:portia|sloane)\.py$`),
    summary: "an existing agent guard's tests: cd ~/git-repos/claude-skills && python3 -B plugins/athlete-agency/hooks/test_guard_portia.py (or test_guard_sloane.py)",
  },
  {
    re: new RegExp('^' + SKILLS_REPO_CD + String.raw`python3 -B plugins/scott-agents/skills/agent-creator/scripts/validate_skill\.py ` + REPO_FILE + String.raw`/SKILL\.md(?: --chat-mirror)?$`),
    summary: "agent-creator's validator on one skill: cd ~/git-repos/claude-skills && python3 -B plugins/scott-agents/skills/agent-creator/scripts/validate_skill.py plugins/<...>/SKILL.md [--chat-mirror]",
  },
  {
    re: new RegExp('^' + SKILLS_REPO_CD + String.raw`python3 \.github/scripts/build_leo\.py(?: \. --check)?$`),
    summary: "rebuilding Leo's copies from his master text: cd ~/git-repos/claude-skills && python3 .github/scripts/build_leo.py [. --check]",
  },
]

/** True only for a build step above, written exactly; a push also passes the branch-push rules. */
export function isTextableBuildStep(command: string): boolean {
  const cmd = command.trim()
  if (cmd.includes('⋯') || cmd.includes('..')) return false
  for (const [i, step] of BUILD_STEPS.entries()) {
    const m = step.re.exec(cmd)
    if (!m) continue
    return i === 0 ? isRelayableBranchPush(m[1]) : true
  }
  return false
}

/** The build steps in plain words, one line each, for Leo's instructions. */
export function textableBuildList(): string {
  return BUILD_STEPS.map((b) => `  - ${b.summary}`).join('\n')
}

// --- What may be answered by text (widened 2026-12-09, Scott: approvals in the
// texting session are to "get routed to me via text"). Every approval box is
// relayed EXCEPT the computer-only classes below. Checked in this order; the
// first match wins; anything unrecognised in a dangerous class fails closed.

/** Longest preview texted whole. Over it, nothing is texted (Stevie, 954f32874cf9, 3). */
export const PREVIEW_LIMIT = 1500

/**
 * The computer-only classes: ONE list. Each carries the reason texted to Scott
 * and the plain line given to Leo when the add-on connects (Stevie,
 * 795739dc8ef8, 2). The patterns each class uses sit just below; change a
 * pattern and its line here together.
 */
export const COMPUTER_ONLY = {
  secret: { reason: 'it involves a password or key', summary: 'anything that shows or uses a password, key or token' },
  long: { reason: "it's too long to show you in full", summary: `a step too long to show whole in a text (over ${PREVIEW_LIMIT} characters, or already cut short)` },
  tool: { reason: "the step's name can't be read", summary: 'a step whose name cannot be read' },
  money: { reason: 'it may move money', summary: 'anything that may move money' },
  command: { reason: "the command can't be read", summary: 'a command that cannot be read' },
  keys: { reason: 'it handles passwords or keys', summary: 'commands that handle passwords or keys: security, op, ssh-add, ssh-keygen, gpg, gh auth, git credential' },
  setup: { reason: "it changes Leo's rules or the Mini's setup", summary: "changes to Leo's rules or the Mini's setup: Claude or Codex settings, the texting folders, the allowed-number list, Leo's skills, the vault's root files, login items, shell start-up files, crontab, sudo" },
  script: { reason: 'it runs a program that can change files without showing what', summary: 'running a script or installer: python, node, bash, sh, zsh, osascript, eval, source, npm, npx, pip, uv, brew, make, xargs and the like, or a here-document (<<)' },
  push: { reason: "it isn't a plain push of a work branch", summary: 'any git push other than exactly "git push origin <work branch>" (with or without -u), and never to main or master' },
  merge: { reason: 'it merges or deletes a branch', summary: 'merging a pull request or branch, or deleting a branch' },
} as const

/** The computer-only list in plain words, one line each, for Leo's instructions. */
export function computerOnlyList(): string {
  return Object.values(COMPUTER_ONLY).map((c) => `  - ${c.summary}`).join('\n')
}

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
  const no = (c: keyof typeof COMPUTER_ONLY, hideDetail = false): Decision => ({ relay: false, reason: COMPUTER_ONLY[c].reason, hideDetail })
  if (SECRET_RE.test(all) || REDACTED_RE.test(all)) return no('secret', true)
  if (all.includes('⋯') || /code points elided|\(value unserializable\)/.test(all) || preview.length > PREVIEW_LIMIT) return no('long')
  if (!/^[\w:.-]+$/.test(toolName)) return no('tool')
  if (MONEY_RE.test(toolName)) return no('money')
  const command = toolName === 'Bash' ? commandFromPreview(preview) : null
  if (toolName === 'Bash' && command === null) return no('command')
  if (command !== null && CREDENTIAL_CMD_RE.test(command)) return no('keys', true)
  // The build steps come before the setup, script and push rules, which would
  // otherwise keep them at the Mini; after the key, length and money rules, which still hold.
  if (command !== null && isTextableBuildStep(command)) return { relay: true, detail: command }
  if (SETUP_RE.test(`${description || ''}\n${preview}`)) return no('setup')
  if (command !== null) {
    if (SCRIPT_RE.test(command)) return no('script')
    if (GIT_PUSH_RE.test(command) && !isRelayableBranchPush(command)) return no('push')
    if (GIT_REVIEW_SKIP_RE.test(command)) return no('merge')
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

/** How long an approval box waits for Scott before the add-on says no (Scott, 2026-12-09: 15 minutes). */
export const APPROVAL_TIMEOUT_MS = 15 * 60 * 1000

/** "15 minutes"; short test timeouts read in seconds. */
export function timeoutLabel(ms: number): string {
  if (ms >= 60_000) {
    const m = Math.round(ms / 60_000)
    return `${m} minute${m === 1 ? '' : 's'}`
  }
  const s = Math.max(1, Math.round(ms / 1000))
  return `${s} second${s === 1 ? '' : 's'}`
}

/** 'text': Scott can answer by text. 'mini': only at the Mini. */
export type Kind = 'text' | 'mini'

export interface OpenRequest {
  code: string
  what: string
  kind: Kind
  /** The request text reached Scott; only then can his code count. */
  texted: boolean
  at: number
  /** One-way hash of the step, to recognise a retry; null for key or password steps. */
  fingerprint: string | null
  /** The missed step this is a retry of, if any. */
  missedN?: number
  /** Scott has had the "Leo is waiting" reminder for this one. */
  reminded: boolean
  /**
   * Leo has used one of this add-on's tools since the request came in, which he
   * cannot do while a box holds him, so it was probably answered at the Mini.
   * Claude Code does not tell the add-on (channels reference). A guess: it only
   * chooses what the reminder speaks of; the automatic no still goes.
   */
  guessedClosed: boolean
}

/**
 * Every approval request Claude Code passed to the add-on, until Scott answers
 * it by text or the time limit runs out. Every request is here, texted or
 * Mini-only, so the automatic no reaches each one (Stevie, 795739dc8ef8, 3).
 */
export class Requests {
  private open = new Map<string, OpenRequest>()
  private timedOut = new Map<string, { what: string; logged: boolean }>()
  constructor(public timeoutMs = APPROVAL_TIMEOUT_MS, private now: () => number = Date.now) {}

  add(r: { code: string; what: string; kind: Kind; fingerprint: string | null; missedN?: number }): OpenRequest {
    const entry: OpenRequest = { ...r, texted: false, at: this.now(), reminded: false, guessedClosed: false }
    this.open.set(r.code, entry)
    return entry
  }

  /** Scott's code: closes and returns the request if he can answer it by text. Once only. */
  take(code: string): OpenRequest | null {
    const r = this.open.get(code)
    if (!r || r.kind !== 'text' || !r.texted) return null
    if (this.now() - r.at >= this.timeoutMs) return null
    this.open.delete(code)
    return r
  }

  /** The newest request still believed open, for the reminder and the wrong-code reply. */
  newest(): OpenRequest | null {
    let best: OpenRequest | null = null
    for (const r of this.open.values()) {
      // A text request whose text never went out has a code Scott cannot use.
      if (r.guessedClosed || (r.kind === 'text' && !r.texted)) continue
      if (!best || r.at >= best.at) best = r
    }
    return best
  }

  /** Leo used one of the add-on's tools: mark what was open as probably answered. Returns those newly marked. */
  noteActivity(): OpenRequest[] {
    const marked: OpenRequest[] = []
    for (const r of this.open.values()) {
      if (!r.guessedClosed) { r.guessedClosed = true; marked.push(r) }
    }
    return marked
  }

  /** Removes and returns every request whose time is up, whatever is guessed about it. */
  due(): OpenRequest[] {
    const out: OpenRequest[] = []
    for (const r of this.open.values()) if (this.now() - r.at >= this.timeoutMs) out.push(r)
    for (const r of out) {
      this.open.delete(r.code)
      this.timedOut.set(r.code, { what: r.what, logged: !r.guessedClosed })
      if (this.timedOut.size > 100) this.timedOut.delete(this.timedOut.keys().next().value as string)
    }
    return out
  }

  /** A code the time limit already closed, for the "too late" reply. */
  timedOutInfo(code: string): { what: string; logged: boolean } | null {
    return this.timedOut.get(code) ?? null
  }

  get size(): number {
    return this.open.size
  }
}

/** One-way hash of a step, to recognise a retry. None for key or password steps (Stevie, 95c6ab37e05a, 4). */
export function fingerprint(toolName: string, inputPreview: string, hide: boolean): string | null {
  if (hide) return null
  return createHash('sha256').update(`${toolName}\u0000${inputPreview || ''}`).digest('hex')
}

/** "drop 2" or "drop all" from Scott: clear a missed step. Read by the add-on, never by Leo. */
export function parseDrop(text: string): number | 'all' | null {
  const m = /^\s*drop\s+(all|\d{1,3})\s*[.!]?\s*$/i.exec(text || '')
  if (!m) return null
  return m[1].toLowerCase() === 'all' ? 'all' : parseInt(m[1], 10)
}

/** A plain yes or no with no code. */
export function isBareYesNo(text: string): boolean {
  return /^\s*(y|yes|n|no)\s*[.!]?\s*$/i.test(text || '')
}

function clip(text: string, max: number): string {
  const t = (text || '').replace(/\s+/g, ' ').trim()
  if (t.length <= max) return t
  // Keep the end as well as the start: the end of a command matters.
  const head = Math.ceil(max * 0.6)
  const tail = max - head
  return `${t.slice(0, head)} [...] ${t.slice(t.length - tail)}`
}

/** Ends a phrase with a full stop unless it already has one. */
function s(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`
}

/**
 * One plain line saying what Leo wants to do. A key or password step is never
 * described; a bare "Run shell command" shows the command instead.
 */
export function whatLine(toolName: string, description: string, command: string | null, hide: boolean): string {
  if (hide) return 'a step involving a password or key'
  const d = (description || '').trim()
  if (d && d !== 'Run shell command') return clip(d, 200)
  if (command) return `run "${clip(command, 140)}"`
  return clip(toolName, 80)
}

// --- Every text the add-on sends Scott, in plain words (Scott, 2026-12-09:
// "a human thing like 'the code doesn't match, try again'").

const goAhead = (code: string) => `To go ahead, reply yes ${code}. To stop it, reply no ${code}.`

/**
 * The step's real name in plain words: "mcp__x__outlook_send_mail" reads
 * "outlook send mail". Leo's description is his own summary; this is what runs.
 */
export function stepName(toolName: string): string {
  const last = toolName.startsWith('mcp__') ? toolName.split('__').pop() || toolName : toolName
  return clip(last.replace(/[_-]+/g, ' ').trim(), 80)
}

/**
 * Asking. The detail is sent whole: decide() refuses anything over
 * PREVIEW_LIMIT, so nothing here is cut. A shell command is its own detail,
 * so it gets no "Step" line.
 */
export function formatRelayText(code: string, what: string, toolName: string, detail: string): string {
  const step = toolName === 'Bash' ? '' : `Step: ${stepName(toolName)}\n`
  return `Leo needs your OK: ${s(what)}\n${step}Details: ${detail}\n\n${goAhead(code)}`
}

/** A step only Scott at the Mini can approve. Never carries the code. */
export function formatComputerOnlyText(what: string, reason: string): string {
  return `Leo needs you at the Mini for this one: ${s(what)} It can't be approved by text because ${reason}.`
}

/** "Got it" means the answer was passed on; Claude Code confirms nothing back. */
export function formatYes(what: string): string {
  return `Got it. Your yes is with Leo: ${s(what)}`
}

export function formatNo(what: string): string {
  return `Got it. Leo won't do it: ${s(what)}`
}

type Waiting = Pick<OpenRequest, 'code' | 'what' | 'kind'> | null

export function formatWrongCode(open: Waiting): string {
  if (!open) return "That code doesn't match anything Leo is waiting on, so nothing changed."
  if (open.kind === 'mini') return `That code doesn't match. Leo is waiting on you at the Mini for: ${s(open.what)}`
  return `That code doesn't match. Leo is still waiting on: ${s(open.what)} ${goAhead(open.code)}`
}

/** A plain yes or no with no code while Leo waits. */
export function formatNeedsCode(open: NonNullable<Waiting>): string {
  if (open.kind === 'mini') return `Leo is waiting on you at the Mini for: ${s(open.what)} That one can't be answered by text.`
  return `Which one? Leo is waiting on: ${s(open.what)} ${goAhead(open.code)}`
}

/** The first other text from Scott while Leo waits. */
export function formatWaiting(open: NonNullable<Waiting>): string {
  if (open.kind === 'mini') {
    return `Leo is waiting on you at the Mini before he reads this: ${s(open.what)} Your message reaches him right after.`
  }
  return `Leo is waiting for your OK before he reads this: ${s(open.what)} Reply yes ${open.code} or no ${open.code}. Your message reaches him right after.`
}

export function formatAutoNo(what: string, limit: string): string {
  return `No answer in ${limit}, so Leo held off: ${s(what)} He'll ask you again next time you text.`
}

export function formatTooLate(what: string, limit: string, logged: boolean): string {
  if (!logged) return `That one is already closed, so nothing changed: ${s(what)}`
  return `Too late for that one. After ${limit} with no answer, Leo held off: ${s(what)} He'll ask you again now.`
}

export function formatDropped(what: string): string {
  return `Got it. Dropped: ${s(what)}`
}

export function formatDroppedAll(count: number): string {
  if (count === 0) return 'There are no missed steps to drop.'
  return `Got it. Dropped ${count === 1 ? 'the 1 missed step' : `all ${count} missed steps`}.`
}

export function formatNoSuchMissed(n: number): string {
  return `There's no open missed step number ${n}, so nothing changed.`
}

/** The note the add-on gives Leo, as sender "system", when Scott is back. */
export function missedNoteForLeo(entries: { n: number; what: string; kind: Kind }[], limit: string): string {
  const lines = entries.map((e) =>
    `${e.n}. ${s(e.what)} ${e.kind === 'text' ? '(can be approved by text)' : '(needs Scott at the Mini)'}`)
  return (
    `While Scott was away, these steps were refused because he didn't answer within ${limit}:\n` +
    `${lines.join('\n')}\n\n` +
    `Before anything else, tell Scott in one text what was held off. Try again each one that can be approved ` +
    `by text and is still wanted for the job in hand; that asks him afresh with a new code. For the others, ask ` +
    `him whether to drop them: he replies "drop <number>". One that needs him at the Mini cannot be approved by text.`
  )
}
