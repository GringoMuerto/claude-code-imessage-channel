// Build steps in Scott's skills repository answerable by text (Scott, 2026-12-14).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decide, isTextableBuildStep, textableBuildList, computerOnlyList } from '../dist/relay.js'

const bash = (command) => JSON.stringify({ command, description: 'x' })
const R = 'cd ~/git-repos/claude-skills && '
const A = 'cd /Users/gringomuerto/git-repos/claude-skills && '

test('the four build steps are relayed by text, with the whole command shown', () => {
  for (const c of [
    R + 'git push -u origin portia/research-mode-2026-12-14',
    A + 'git push origin leo/texting-rule',
    R + 'python3 -B plugins/athlete-agency/hooks/test_guard_portia.py',
    R + 'python3 -B plugins/athlete-agency/hooks/test_guard_sloane.py',
    R + 'python3 -B plugins/scott-agents/skills/agent-creator/scripts/validate_skill.py plugins/athlete-agency/skills/portia/SKILL.md',
    R + 'python3 -B plugins/scott-agents/skills/agent-creator/scripts/validate_skill.py plugins/scott-agents/skills/leo/SKILL.md --chat-mirror',
    R + 'python3 .github/scripts/build_leo.py',
    R + 'python3 .github/scripts/build_leo.py . --check',
  ]) {
    assert.equal(isTextableBuildStep(c), true, c)
    const d = decide('Bash', 'Push the branch', bash(c))
    assert.equal(d.relay, true, c)
    assert.equal(d.detail, c)
  }
})

test('anything else naming the skills repository stays at the Mini', () => {
  for (const c of [
    R + 'git push origin main', R + 'git push -u origin master', R + 'git push --force origin x',
    R + 'git push origin x && rm -rf ~', R + 'git push origin x; ls', R + 'git push origin refs/heads/x',
    R + 'git push origin a..b', R + 'python3 x.py', R + 'python3 -c "print(1)"',
    R + 'python3 -B plugins/athlete-agency/hooks/guard_portia.py',
    R + 'python3 -B plugins/athlete-agency/hooks/test_guard_portia.py && ls',
    R + 'python3 -B plugins/athlete-agency/hooks/test_guard_portia.py extra',
    R + 'python3 -B plugins/../../x/hooks/test_guard_a.py',
    R + 'python3 -B plugins/scott-agents/skills/agent-creator/scripts/validate_skill.py /etc/SKILL.md',
    R + 'python3 -B plugins/scott-agents/skills/agent-creator/scripts/validate_skill.py plugins/../x/SKILL.md',
    R + 'python3 -B plugins/athlete-agency/hooks/test_guard_new.py',
    R + 'python3 -B plugins/scott-agents/hooks/test_guard_portia.py',
    R + 'python3 .github/scripts/build_leo.py --write-anywhere',
    R + 'python3 .github/scripts/other.py',
    R + 'bash .github/scripts/check_skill_layout.sh',
    'cd ~/git-repos/claude-skills-wt && git push origin x',
    'cd ~/git-repos/claude-skills  && git push origin x',
    'cd /tmp/claude-skills && git push origin x',
    'cd ~/git-repos/claude-skills && cd .. && git push origin x',
    'git -C ~/git-repos/claude-skills push origin x',
    R + 'git commit -m x',
    R + 'python3 -B plugins/athlete-agency/hooks/test_guard_portia.py ⋯',
  ]) {
    assert.equal(isTextableBuildStep(c), false, c)
    assert.equal(decide('Bash', 'x', bash(c)).relay, false, c)
  }
})

test('a key in a build step still keeps it at the Mini, hidden', () => {
  const d = decide('Bash', 'x', bash(R + 'git push origin token=ghp_' + 'a'.repeat(36)))
  assert.equal(d.relay, false)
})

test('a description cannot make a step textable; only the command counts', () => {
  assert.equal(decide('Bash', R + 'git push origin x', bash('python3 x.py')).relay, false)
})

test("Leo is told the build steps beside the Mini-only list", () => {
  const list = textableBuildList()
  assert.match(list, /git push \[-u\] origin <work branch>/)
  assert.match(list, /test_guard_portia\.py/)
  assert.match(list, /validate_skill\.py/)
  assert.match(list, /build_leo\.py/)
  assert.ok(computerOnlyList().length > 0)
})
