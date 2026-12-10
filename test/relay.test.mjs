import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  COMPUTER_ONLY,
  Requests,
  commandFromPreview,
  computerOnlyList,
  decide,
  fingerprint,
  formatAutoNo,
  formatComputerOnlyText,
  formatDropped,
  formatDroppedAll,
  formatNeedsCode,
  formatNo,
  formatNoSuchMissed,
  formatRelayText,
  formatTooLate,
  formatWaiting,
  formatWrongCode,
  formatYes,
  isBareYesNo,
  isRelayable,
  isRelayableBranchPush,
  missedNoteForLeo,
  parseDrop,
  parseVerdict,
  senderMayApprove,
  stepName,
  timeoutLabel,
  whatLine,
} from '../dist/relay.js'
import { MissedList, MISSED_KEEP } from '../dist/missed.js'

const bash = (command) => JSON.stringify({ command })

test('a plain branch push is relayable', () => {
  for (const c of [
    'git push origin leo/calendar-purpose-2026-12-09',
    'git push -u origin leo/calendar-purpose-2026-12-09',
    '  git push -u origin scott/permission-relay  ',
    'git push origin fix_1.2',
  ]) assert.equal(isRelayableBranchPush(c), true, c)
})

test('everything else about a push stays at the computer', () => {
  for (const c of [
    'git push',
    'git push origin',
    'git push origin main',
    'git push origin master',
    'git push origin MAIN',
    'git push origin HEAD',
    'git push -u origin main',
    'git push origin +feature',
    'git push origin :feature',
    'git push origin feature:main',
    'git push origin refs/heads/main',
    'git push --force origin feature',
    'git push -f origin feature',
    'git push origin feature --force',
    'git push origin feature --force-with-lease',
    'git push --all origin',
    'git push --mirror origin',
    'git push --delete origin feature',
    'git push --tags origin feature',
    'git push upstream feature',
    'git push origin feature other',
    'git -C /some/where push origin feature',
    'git push origin feature && rm -rf x',
    'git push origin feature; gh pr merge 1',
    'git push origin feature | cat',
    'git push origin feature\ngh pr merge 1',
    'git push origin feature gh pr merge 1',
    'git push origin $(cat x)',
    'git push origin `cat x`',
    'git push origin feature > out',
    'git  push origin feature',
    'git push origin feature⋯',
    'cd /x && git push origin feature',
    'sudo git push origin feature',
    'git push origin a..b',
    'git push origin -feature',
    '',
  ]) assert.equal(isRelayableBranchPush(c), false, JSON.stringify(c))
})

test('a Bash call needs a readable command', () => {
  assert.equal(isRelayable('Bash', bash('git push origin feature')), true)
  assert.equal(isRelayable('Bash', 'git push origin feature'), false) // not JSON: fail closed
  assert.equal(isRelayable('Bash', '{"command": "git push origin fea'), false) // cut off
  assert.equal(isRelayable('Bash', JSON.stringify({ cmd: 'git push origin feature' })), false)
  assert.equal(isRelayable('Bash', JSON.stringify({ command: ['git push origin feature'] })), false)
  assert.equal(commandFromPreview('null'), null)
})

test('ordinary approvals are relayed (widened 2026-12-09)', () => {
  for (const [tool, input] of [
    ['Bash', { command: 'git push -u origin leo/texting-on-mini-2026-12-09' }],
    ['Bash', { command: 'git reset --hard HEAD~1' }],
    ['Bash', { command: 'git commit -m "Leo: notes"' }],
    ['Bash', { command: 'git status' }],
    ['Bash', { command: 'gh repo view GringoMuerto/madden' }],
    ['mcp__claude_ai_Microsoft_365__outlook_send_mail', { to: 'x@example.com', subject: 'Hello' }],
    ['mcp__87d20eaa-77af-40bb-9562-443c06e89486__clickup_delete_task', { task_id: 'abc' }],
    ['Agent', { subagent_type: 'athlete-agency:sloane-runtime', prompt: 'Draft a pitch' }],
    ['Write', { file_path: '/Users/x/notes/today.md', content: 'hello' }],
  ]) {
    const d = decide(tool, 'test call', JSON.stringify(input))
    assert.equal(d.relay, true, `${tool} ${JSON.stringify(input)} ${JSON.stringify(d)}`)
  }
  const d = decide('Bash', 'push', bash('git push origin feature'))
  assert.equal(d.detail, 'git push origin feature') // Bash shows the command itself
})

test('computer-only: keys, passwords and codes, never shown', () => {
  for (const [tool, input] of [
    ['Bash', { command: 'security find-generic-password -s x' }],
    ['Bash', { command: 'op read op://vault/item' }],
    ['Bash', { command: 'gh auth status' }],
    ['Bash', { command: 'git credential fill' }],
    ['Bash', { command: 'export TOKEN="' + 'q'.repeat(24) + '"' }],
    ['Write', { file_path: '/tmp/x', content: 'api_key = "' + 'q'.repeat(22) + '"' }],
    // A fake token, built at run time so no token-shaped text sits in the file.
    ['Bash', { command: 'echo ' + ['gh', 'p_'].join('') + 'x'.repeat(36) }],
    // What Claude Code actually sends once it has blanked a key (Stevie, 959f2386ac55, 1).
    ['Bash', { command: 'curl -H "Authorization: Bearer [REDACTED]" https://api.example.com' }],
    ['Write', { file_path: '/tmp/x', content: 'key = [REDACTED]' }],
    // Called by full location (Stevie, 959f2386ac55, 2).
    ['Bash', { command: '/usr/bin/security find-generic-password -s x' }],
    ['Bash', { command: '/opt/homebrew/bin/op read op://vault/item' }],
  ]) {
    const d = decide(tool, 'test call', JSON.stringify(input))
    assert.equal(d.relay, false, `${tool} ${JSON.stringify(input)}`)
    assert.equal(d.hideDetail, true, `${tool} ${JSON.stringify(input)}`)
  }
})

test("computer-only: Leo's rules and the Mac's setup", () => {
  for (const [tool, input] of [
    ['Edit', { file_path: '/Users/x/.claude/settings.json' }],
    ['Bash', { command: 'cat ~/.codex/config.toml' }],
    ['Bash', { command: 'ls ~/.linq' }],
    ['Write', { file_path: '/Users/x/.claude/channels/imessage/access.json', content: '{}' }],
    ['Edit', { file_path: '/Users/x/dev/linq-imessage-run/.claude/settings.local.json' }],
    ['Edit', { file_path: '/Users/x/dev/linq-imessage-run/phrases.md' }],
    ['Bash', { command: 'git -C ~/git-repos/claude-skills-wt/leo commit -m x' }],
    ['Edit', { file_path: "/Users/x/My Drive/Scott's Second Brain/AGENTS.md" }],
    ['Bash', { command: 'launchctl bootout gui/501/com.x' }],
    ['Bash', { command: 'echo x >> ~/.zshrc' }],
    ['Bash', { command: 'sudo ls' }],
  ]) assert.equal(decide(tool, 'test call', JSON.stringify(input)).relay, false, `${tool} ${JSON.stringify(input)}`)
  assert.equal(decide('Bash', 'Update settings.json', bash('true')).relay, false) // description counts too
})

test('computer-only: scripts, money, and skipping a pull-request review', () => {
  for (const c of [
    'python3 -c "print(1)"', 'python -c "x"', 'python3 - <<EOF\nprint(1)\nEOF', 'python3 build.py',
    'node x.js', 'bash -c "ls"', 'sh x.sh', 'osascript -e x', 'eval "$X"', 'npx tsc', 'npm install',
    'cat x | xargs rm', 'git push origin main', 'git push --force origin feature', 'git push origin :feature',
    'git push', 'cd /x && git push origin feature', 'gh pr merge 115', 'gh api repos/x/y/pulls/1/merge -X PUT',
    'git merge feature', 'git branch -D feature', 'git branch --delete feature',
    '/usr/bin/python3 -c "print(1)"', '.venv/bin/python x.py', 'pip install requests', 'pip3 install x',
    'uv pip install x', 'uvx ruff', 'pipx run x', 'make build', 'brew install jq',
  ]) assert.equal(decide('Bash', 'test call', bash(c)).relay, false, c)
  assert.equal(decide('mcp__x__paypal_create_payment', 'pay', '{}').relay, false)
  assert.equal(decide('mcp__x__stripe_refund', 'refund', '{}').relay, false)
})

test('computer-only: anything too long or cut short to show whole', () => {
  assert.equal(decide('Bash', 'x', bash('echo ' + 'a'.repeat(1600))).relay, false)
  assert.equal(decide('Bash', 'x', '{"command": "echo a ⋯ 900 code points elided ⋯ b"}').relay, false)
  assert.equal(decide('Write', 'x', '{"content": "(value unserializable)"}').relay, false)
  assert.equal(decide('Bash', 'x', bash('echo ' + 'a'.repeat(1400))).relay, true)
  assert.equal(decide('Bad Tool!', 'x', '{}').relay, false)
})

test('a texted verdict needs yes/no and a five-letter id', () => {
  assert.deepEqual(parseVerdict('yes abcde'), { requestId: 'abcde', behavior: 'allow' })
  assert.deepEqual(parseVerdict('Yes Abcde'), { requestId: 'abcde', behavior: 'allow' })
  assert.deepEqual(parseVerdict(' y abcde '), { requestId: 'abcde', behavior: 'allow' })
  assert.deepEqual(parseVerdict('no abcde'), { requestId: 'abcde', behavior: 'deny' })
  assert.deepEqual(parseVerdict('N abcde'), { requestId: 'abcde', behavior: 'deny' })
  for (const t of ['yes', 'Yes to all 3', 'yes abcd', 'yes abcdef', 'yes ablde', 'approve abcde',
    'yes abcde please', 'yes abcde\nand more', 'ok abcde', '']) {
    assert.equal(parseVerdict(t), null, JSON.stringify(t))
  }
})

test('only a sender literally on the allowlist may approve', () => {
  const allow = ['+15550001111']
  assert.equal(senderMayApprove('+15550001111', allow), true)
  assert.equal(senderMayApprove('+15550002222', allow), false)
  assert.equal(senderMayApprove('', allow), false)
  assert.equal(senderMayApprove('', ['']), false)
  assert.equal(senderMayApprove('+15550001111', []), false)
})


test('a code works once, only if texted, only for a text request, and not after the time limit', () => {
  let now = 1000
  const q = new Requests(60_000, () => now)
  assert.equal(q.take('abcde'), null) // never seen
  const a = q.add({ code: 'abcde', what: 'Check the repo', kind: 'text', fingerprint: 'f1' })
  assert.equal(q.take('abcde'), null, 'not texted yet')
  a.texted = true
  assert.equal(q.take('abcde').what, 'Check the repo')
  assert.equal(q.take('abcde'), null, 'used')
  const m = q.add({ code: 'fghij', what: 'Run a script', kind: 'mini', fingerprint: 'f2' })
  m.texted = true
  assert.equal(q.take('fghij'), null, 'a Mini-only request cannot be answered by text')
  const late = q.add({ code: 'ghijk', what: 'Late one', kind: 'text', fingerprint: null })
  late.texted = true
  now += 60_000
  assert.equal(q.take('ghijk'), null, 'past the time limit')
})

test('the automatic no reaches every request past its time, even one guessed closed', () => {
  let now = 0
  const q = new Requests(1000, () => now)
  q.add({ code: 'abcde', what: 'Older', kind: 'text', fingerprint: null })
  now = 500
  q.add({ code: 'bcdef', what: 'Newer', kind: 'mini', fingerprint: null })
  assert.equal(q.newest().code, 'bcdef')
  assert.deepEqual(q.noteActivity().map((r) => r.code).sort(), ['abcde', 'bcdef'])
  assert.equal(q.newest(), null, 'guessed closed is not spoken of')
  assert.equal(q.noteActivity().length, 0, 'marked once')
  const after = q.add({ code: 'cdefg', what: 'After', kind: 'text', fingerprint: null })
  assert.equal(q.newest(), null, 'a text that never went out is not spoken of')
  after.texted = true
  assert.equal(q.newest().code, 'cdefg')
  now = 1000
  assert.deepEqual(q.due().map((r) => r.code), ['abcde'])
  now = 1500
  assert.deepEqual(q.due().map((r) => r.code), ['bcdef', 'cdefg'])
  assert.equal(q.size, 0)
  assert.deepEqual(q.timedOutInfo('abcde'), { what: 'Older', logged: false })
  assert.deepEqual(q.timedOutInfo('cdefg'), { what: 'After', logged: true })
  assert.equal(q.timedOutInfo('zzzzz'), null)
})

test('the time limit reads in plain words', () => {
  assert.equal(timeoutLabel(15 * 60 * 1000), '15 minutes')
  assert.equal(timeoutLabel(60 * 1000), '1 minute')
  assert.equal(timeoutLabel(2000), '2 seconds')
})

test('what Leo wants, in one line; never a key or password step', () => {
  assert.equal(whatLine('Bash', 'Check the repo', 'git status', false), 'Check the repo')
  assert.equal(whatLine('Bash', 'Run shell command', 'git status', false), 'run "git status"')
  assert.equal(whatLine('Bash', '', 'git status', false), 'run "git status"')
  assert.equal(whatLine('Write', '', null, false), 'Write')
  assert.equal(whatLine('Bash', 'Read the key', 'security find-generic-password', true), 'a step involving a password or key')
})

test('a fingerprint recognises a retry, and none is kept for key or password steps', () => {
  const a = fingerprint('Write', '{"file_path":"/x"}', false)
  assert.match(a, /^[0-9a-f]{64}$/)
  assert.equal(fingerprint('Write', '{"file_path":"/x"}', false), a)
  assert.notEqual(fingerprint('Write', '{"file_path":"/y"}', false), a)
  assert.equal(fingerprint('Bash', '{"command":"op read x"}', true), null)
})

test('drop and a bare yes are read exactly', () => {
  assert.equal(parseDrop('drop 2'), 2)
  assert.equal(parseDrop(' Drop 12. '), 12)
  assert.equal(parseDrop('drop all'), 'all')
  assert.equal(parseDrop('DROP ALL!'), 'all')
  for (const t of ['drop', 'drop it', 'drop 2 and 3', 'please drop 2', 'drop 1234', '']) assert.equal(parseDrop(t), null, t)
  for (const t of ['yes', 'Yes', 'y', 'no', 'N', 'yes.', 'No!']) assert.equal(isBareYesNo(t), true, t)
  for (const t of ['yes abcde', 'yes please', 'nope', 'ok', '']) assert.equal(isBareYesNo(t), false, t)
})

test('every text is in plain words, word for word', () => {
  assert.equal(formatRelayText('abcde', 'Check the repo', 'Bash', 'git status'),
    'Leo needs your OK: Check the repo.\nDetails: git status\n\nTo go ahead, reply yes abcde. To stop it, reply no abcde.')
  assert.equal(formatRelayText('abcde', 'Send the email to Angela', 'mcp__f053__outlook_send_mail', '{"to":"a@example.com"}'),
    'Leo needs your OK: Send the email to Angela.\nStep: outlook send mail\nDetails: {"to":"a@example.com"}\n\nTo go ahead, reply yes abcde. To stop it, reply no abcde.')
  assert.equal(stepName('Write'), 'Write')
  assert.equal(stepName('mcp__87d20eaa-77af__clickup_delete_task'), 'clickup delete task')
  const long = 'x'.repeat(1400)
  assert.ok(formatRelayText('abcde', 'd', 'Bash', long).includes(long), 'detail is never cut')
  assert.equal(formatComputerOnlyText('Run a script', COMPUTER_ONLY.script.reason),
    "Leo needs you at the Mini for this one: Run a script. It can't be approved by text because it runs a program that can change files without showing what.")
  assert.equal(formatYes('Send the email to Angela'), 'Got it. Your yes is with Leo: Send the email to Angela.')
  assert.equal(formatNo('Send the email to Angela.'), "Got it. Leo won't do it: Send the email to Angela.")
  const open = { code: 'kqmtd', what: 'Send the email to Angela', kind: 'text' }
  const mini = { code: 'mnpqr', what: 'Run a script', kind: 'mini' }
  assert.equal(formatWrongCode(open),
    "That code doesn't match. Leo is still waiting on: Send the email to Angela. To go ahead, reply yes kqmtd. To stop it, reply no kqmtd.")
  assert.equal(formatWrongCode(mini), "That code doesn't match. Leo is waiting on you at the Mini for: Run a script.")
  assert.equal(formatWrongCode(null), "That code doesn't match anything Leo is waiting on, so nothing changed.")
  assert.equal(formatNeedsCode(open),
    'Which one? Leo is waiting on: Send the email to Angela. To go ahead, reply yes kqmtd. To stop it, reply no kqmtd.')
  assert.equal(formatNeedsCode(mini), "Leo is waiting on you at the Mini for: Run a script. That one can't be answered by text.")
  assert.equal(formatWaiting(open),
    'Leo is waiting for your OK before he reads this: Send the email to Angela. Reply yes kqmtd or no kqmtd. Your message reaches him right after.')
  assert.equal(formatWaiting(mini),
    'Leo is waiting on you at the Mini before he reads this: Run a script. Your message reaches him right after.')
  assert.equal(formatAutoNo('Send the email to Angela', '15 minutes'),
    "No answer in 15 minutes, so Leo held off: Send the email to Angela. He'll ask you again next time you text.")
  assert.equal(formatTooLate('Send the email to Angela', '15 minutes', true),
    "Too late for that one. After 15 minutes with no answer, Leo held off: Send the email to Angela. He'll ask you again now.")
  assert.equal(formatTooLate('Send the email to Angela', '15 minutes', false),
    'That one is already closed, so nothing changed: Send the email to Angela.')
  assert.equal(formatDropped('Send the email to Angela'), 'Got it. Dropped: Send the email to Angela.')
  assert.equal(formatDroppedAll(0), 'There are no missed steps to drop.')
  assert.equal(formatDroppedAll(1), 'Got it. Dropped the 1 missed step.')
  assert.equal(formatDroppedAll(3), 'Got it. Dropped all 3 missed steps.')
  assert.equal(formatNoSuchMissed(4), "There's no open missed step number 4, so nothing changed.")
  for (const t of [formatRelayText('abcde', 'w', 'Bash', 'git status'), formatWrongCode(open), formatWaiting(open), formatAutoNo('w', '15 minutes')]) {
    assert.doesNotMatch(t, /[*`#]/, 'no markdown')
  }
})

test('a Mini-only text never carries a code, and a key step is never described', () => {
  const d = decide('Bash', 'Read the key ' + ['gh', 'p_'].join('') + 'x'.repeat(36), bash('echo hi'))
  assert.equal(d.relay, false)
  const what = whatLine('Bash', 'Read the key', 'echo hi', d.hideDetail)
  const t = formatComputerOnlyText(what, d.reason)
  assert.doesNotMatch(t, /Read the key|gh.?p_/)
  assert.doesNotMatch(t, /\byes [a-km-z]{5}\b/)
})

test("Leo's list of Mini-only steps comes from the same list the rules use", () => {
  const list = computerOnlyList()
  for (const c of Object.values(COMPUTER_ONLY)) assert.ok(list.includes(c.summary), c.summary)
  for (const c of ['security find-generic-password', 'python3 x.py', 'git push origin main', 'gh pr merge 1']) {
    const d = decide('Bash', 'test call', bash(c))
    assert.ok(Object.values(COMPUTER_ONLY).some((x) => x.reason === d.reason), c)
  }
})

test('the note to Leo lists each missed step and says how to retry or drop', () => {
  const t = missedNoteForLeo([
    { n: 1, what: 'Save the notes', kind: 'text' },
    { n: 2, what: 'Run a script', kind: 'mini' },
  ], '15 minutes')
  assert.match(t, /didn't answer within 15 minutes/)
  assert.match(t, /1\. Save the notes\. \(can be approved by text\)/)
  assert.match(t, /2\. Run a script\. \(needs Scott at the Mini\)/)
  assert.match(t, /still wanted for the job in hand/)
  assert.match(t, /drop <number>/)
})

test('the missed list: noted, retried, closed, dropped, kept across a restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'missed-'))
  const file = path.join(dir, 'missed-approvals.json')
  try {
    let list = new MissedList(file)
    const a = list.recordMiss({ what: 'Save the notes', kind: 'text', fingerprint: 'fa' })
    const b = list.recordMiss({ what: 'Run a script', kind: 'mini', fingerprint: 'fb' })
    const c = list.recordMiss({ what: 'a step involving a password or key', kind: 'mini', fingerprint: null })
    assert.deepEqual([a.n, b.n, c.n], [1, 2, 3])
    assert.equal(list.unmentioned().length, 3)
    list.markMentioned([1, 2, 3])
    assert.equal(list.unmentioned().length, 0, 'mentioned once')
    // A missed retry of step 1 raises its count and brings it back once.
    const a2 = list.recordMiss({ what: 'Save the notes', kind: 'text', fingerprint: 'fa' })
    assert.equal(a2.n, 1)
    assert.equal(a2.misses, 2)
    assert.deepEqual(list.unmentioned().map((e) => e.n), [1])
    // Two key steps never merge: no fingerprint.
    assert.equal(list.recordMiss({ what: 'a step involving a password or key', kind: 'mini', fingerprint: null }).n, 4)
    // Survives a restart.
    list = new MissedList(file)
    assert.equal(list.open().length, 4)
    assert.equal(list.findOpenByFingerprint('fa').n, 1)
    assert.equal(list.close(1, 'answered yes').status, 'answered yes')
    assert.equal(list.close(1, 'answered no'), null, 'closed once')
    assert.equal(list.findOpenByFingerprint('fa'), null)
    assert.equal(list.close(9, 'dropped by Scott'), null)
    assert.equal(list.dropAll().length, 3)
    assert.equal(list.open().length, 0)
    list = new MissedList(file)
    assert.equal(list.all().length, 4, 'closed steps stay as a record')
    assert.deepEqual(list.all().map((e) => e.status), ['answered yes', 'dropped by Scott', 'dropped by Scott', 'dropped by Scott'])
    const saved = fs.readFileSync(file, 'utf-8')
    assert.doesNotMatch(saved, /"code"|abcde|Details/, 'no codes or details are kept')
    assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('the missed list keeps every open step and the newest closed ones, up to its limit', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'missed-'))
  const file = path.join(dir, 'missed-approvals.json')
  try {
    const list = new MissedList(file)
    for (let i = 0; i < MISSED_KEEP + 20; i++) {
      const e = list.recordMiss({ what: `Step ${i}`, kind: 'text', fingerprint: `f${i}` })
      if (i >= 5) list.close(e.n, 'dropped by Scott')
    }
    const all = new MissedList(file).all()
    assert.equal(all.length, MISSED_KEEP)
    assert.equal(all.filter((e) => e.status === 'open').length, 5, 'open steps are never trimmed')
    assert.equal(all.at(-1).what, `Step ${MISSED_KEEP + 19}`, 'newest closed kept')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
