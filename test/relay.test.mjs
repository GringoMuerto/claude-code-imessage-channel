import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  PendingRequests,
  commandFromPreview,
  formatComputerOnlyText,
  formatRelayText,
  isRelayable,
  isRelayableBranchPush,
  parseVerdict,
  senderMayApprove,
} from '../dist/relay.js'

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

test('only a Bash call with a parseable command is relayable', () => {
  assert.equal(isRelayable('Bash', bash('git push origin feature')), true)
  assert.equal(isRelayable('Bash', bash('python3 -c "print(1)"')), false)
  assert.equal(isRelayable('Bash', bash('gh pr merge 115')), false)
  assert.equal(isRelayable('Bash', 'git push origin feature'), false) // not JSON: fail closed
  assert.equal(isRelayable('Bash', '{"command": "git push origin fea'), false) // cut off
  assert.equal(isRelayable('Bash', JSON.stringify({ cmd: 'git push origin feature' })), false)
  assert.equal(isRelayable('Bash', JSON.stringify({ command: ['git push origin feature'] })), false)
  assert.equal(isRelayable('bash', bash('git push origin feature')), false)
  assert.equal(isRelayable('mcp__claude_ai_Microsoft_365__outlook_send_mail', bash('git push origin feature')), false)
  assert.equal(isRelayable('Write', JSON.stringify({ file_path: '/x', content: 'git push origin feature' })), false)
  assert.equal(commandFromPreview('null'), null)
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

test('a request id works once, only if relayed, and expires', () => {
  let now = 1000
  const p = new PendingRequests(60_000, () => now)
  assert.equal(p.take('abcde'), false) // never relayed
  p.add('abcde')
  assert.equal(p.take('abcde'), true)
  assert.equal(p.take('abcde'), false) // used
  p.add('fghij')
  now += 60_001
  assert.equal(p.take('fghij'), false) // expired
  assert.equal(p.size, 0)
})

test('the texts carry the code, the command, and no markdown', () => {
  const t = formatRelayText('abcde', 'Push branch', 'git push origin feature')
  assert.match(t, /yes abcde/)
  assert.match(t, /no abcde/)
  assert.match(t, /git push origin feature/)
  assert.doesNotMatch(t, /[*`#]/)
  const c = formatComputerOnlyText('Bash', 'Run shell command')
  assert.match(c, /only be answered there/)
  assert.doesNotMatch(c, /yes |[a-km-z]{5}"/)
})
