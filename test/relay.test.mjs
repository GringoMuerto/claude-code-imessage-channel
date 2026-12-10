import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  PendingRequests,
  commandFromPreview,
  decide,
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

test('the texts carry the code, the detail, and no markdown', () => {
  const t = formatRelayText('abcde', 'Bash', 'Push branch', 'git push origin feature')
  assert.match(t, /yes abcde/)
  assert.match(t, /no abcde/)
  assert.match(t, /git push origin feature/)
  assert.doesNotMatch(t, /[*`#]/)
  const long = 'x'.repeat(1400)
  assert.ok(formatRelayText('abcde', 'Bash', 'd', long).includes(long), 'detail is never cut')
  const c = formatComputerOnlyText('Bash', 'Run shell command', 'it runs a script, which can change files unseen', false)
  assert.match(c, /only be answered there/)
  assert.match(c, /Run shell command/)
  assert.doesNotMatch(c, /yes |[a-km-z]{5}"/)
  const h = formatComputerOnlyText('Bash', 'Read the key ghp_secret', 'it handles keys or passwords', true)
  assert.doesNotMatch(h, /ghp_|Read the key/, 'hidden detail is not texted')
})
