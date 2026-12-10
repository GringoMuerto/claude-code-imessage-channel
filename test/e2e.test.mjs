// End-to-end test of the permission relay against a fake Linq server.
// Nothing leaves this machine: the add-on is started with a temporary HOME
// (so it reads no real key or allowlist) and LINQ_API_URL pointed at a local
// stand-in. Run with: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const SCOTT = '+15550001111'
const STRANGER = '+15550002222'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(cond, ms = 8000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (cond()) return true
    await sleep(50)
  }
  return false
}

async function setup(t, extraEnv = {}) {
  // --- fake Linq ---
  const posts = []          // bodies of everything the add-on sends out
  let inbox = []            // messages the add-on will "fetch"
  let chatHandles = undefined
  let groupChat = false
  const sends = []          // { url, body } of everything the add-on sends out
  let n = 0
  const fake = http.createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = Buffer.concat(chunks).toString()
    const url = req.url || ''
    res.setHeader('content-type', 'application/json')
    if (req.method === 'GET' && url.includes('/messages')) {
      return res.end(JSON.stringify({ messages: inbox }))
    }
    if (req.method === 'GET' && url.includes('/chats')) {
      return res.end(JSON.stringify({ chats: [{ id: groupChat ? 'group9' : 'chat1', ...(groupChat && { is_group: true }), ...(chatHandles && { handles: chatHandles }) }] }))
    }
    if (req.method === 'GET') return res.end(JSON.stringify({ contact_cards: [] }))
    posts.push(body)
    sends.push({ url, body })
    res.end(JSON.stringify({ chat: { id: 'chat1' }, message: { id: `out${++n}` } }))
  })
  await new Promise((r) => fake.listen(0, '127.0.0.1', r))
  const fakePort = fake.address().port

  const incoming = (text, from) => {
    const m = {
      id: `in${++n}`,
      is_from_me: false,
      sent_at: new Date(Date.now() + 2000).toISOString(),
      parts: [{ type: 'text', value: text }],
      ...(from && { from }),
    }
    inbox = [m]
    return m.id
  }

  // --- temporary HOME with an allowlist of one ---
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-e2e-'))
  const chDir = path.join(home, '.claude', 'channels', 'imessage')
  fs.mkdirSync(chDir, { recursive: true })
  fs.writeFileSync(path.join(chDir, 'access.json'), JSON.stringify({ dmPolicy: 'allowlist', allowFrom: [SCOTT] }))

  // a free port for the add-on's local listener
  const probe = http.createServer()
  await new Promise((r) => probe.listen(0, '127.0.0.1', r))
  const hookPort = probe.address().port
  await new Promise((r) => probe.close(r))

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(ROOT, 'dist', 'channel.js')],
    env: {
      PATH: process.env.PATH || '',
      HOME: home,
      LINQ_TOKEN: 'test-token',
      LINQ_FROM_PHONE: '+15559990000',
      LINQ_API_URL: `http://127.0.0.1:${fakePort}`,
      LINQ_CHANNEL_PORT: String(hookPort),
      LINQ_POLL_INTERVAL: '200',
      ...extraEnv,
    },
    stderr: 'pipe',
  })
  let log = ''
  transport.stderr?.on('data', (d) => { log += d.toString() })
  const got = []
  const client = new Client({ name: 'relay-e2e', version: '0.0.0' }, { capabilities: {} })
  client.fallbackNotificationHandler = async (note) => { got.push(note) }
  await client.connect(transport)
  t.after(async () => {
    await client.close().catch(() => {})
    fake.close()
    fs.rmSync(home, { recursive: true, force: true })
  })

  const verdicts = () => got.filter((x) => x.method === 'notifications/claude/channel/permission')
  const chats = () => got.filter((x) => x.method === 'notifications/claude/channel' && x.params?.meta?.sender !== 'system')
  const ask = (request_id, tool_name, input) => client.notification({
    method: 'notifications/claude/channel/permission_request',
    params: { request_id, tool_name, description: 'test call', input_preview: JSON.stringify(input) },
  })
  const postHook = (payload) => fetch(`http://127.0.0.1:${hookPort}`, { method: 'POST', body: JSON.stringify(payload) })

  const posts_ = posts
  const systemNotes = () => got.filter((x) => x.method === 'notifications/claude/channel' && x.params?.meta?.event_type === 'missed_approvals')
  const askAs = (request_id, tool_name, description, input) => client.notification({
    method: 'notifications/claude/channel/permission_request',
    params: { request_id, tool_name, description, input_preview: JSON.stringify(input) },
  })
  const missedFile = () => {
    try { return JSON.parse(fs.readFileSync(path.join(chDir, 'missed-approvals.json'), 'utf-8')).entries } catch { return [] }
  }
  return { posts: posts_, sends, got, client, incoming, verdicts, chats, ask, askAs, postHook, hookPort, systemNotes, missedFile, chDir,
    setGroup: (g, h) => { groupChat = g; chatHandles = h }, log: () => log }
}

test('permission relay, end to end', async (t) => {
  const { posts, sends, client, incoming, verdicts, chats, ask, postHook, hookPort, setGroup, log: getLog } = await setup(t)
  await t.test('declares the permission capability', () => {
    const exp = client.getServerCapabilities()?.experimental || {}
    assert.ok('claude/channel' in exp)
    assert.ok('claude/channel/permission' in exp)
  })

  await t.test('a branch push is texted with its code', async () => {
    await ask('abcde', 'Bash', { command: 'git push -u origin scott/test-branch' })
    assert.ok(await waitFor(() => posts.some((p) => p.includes('yes abcde'))), getLog())
    assert.ok(posts.some((p) => p.includes('git push -u origin scott/test-branch')))
  })

  await t.test('a stranger cannot answer it', async () => {
    incoming('yes abcde', STRANGER)
    await sleep(1200)
    assert.equal(verdicts().length, 0)
  })

  await t.test('the local listener cannot answer it, and does not pass it on', async () => {
    const before = chats().length
    await postHook({ text: 'yes abcde', from: SCOTT, chat_id: 'chat1' })
    await sleep(600)
    assert.equal(verdicts().length, 0)
    assert.equal(chats().length, before)
    assert.match(getLog(), /local listener dropped/)
  })

  await t.test('a text with no sender of its own cannot answer it', async () => {
    setGroup(false, [{ handle: SCOTT, is_me: false }, { handle: '+15559990000', is_me: true }])
    incoming('yes abcde', undefined)
    await sleep(1200)
    assert.equal(verdicts().length, 0)
    setGroup(false, undefined)
  })

  await t.test('that failed attempt used the code up; a fresh request answered "no" is refused', async () => {
    // The sender-less attempt above must not have consumed or approved anything
    // it should not; ask again with a new id and answer properly.
    await ask('bcdef', 'Bash', { command: 'git push origin scott/test-branch' })
    assert.ok(await waitFor(() => posts.some((p) => p.includes('yes bcdef'))), getLog())
    const before = chats().length
    incoming('No bcdef', SCOTT)
    assert.ok(await waitFor(() => verdicts().length === 1), getLog())
    assert.deepEqual(verdicts()[0].params, { request_id: 'bcdef', behavior: 'deny' })
    await sleep(400)
    assert.equal(chats().length, before, 'a verdict is not passed to Claude as a chat message')
  })

  await t.test('a code works once', async () => {
    incoming('yes bcdef', SCOTT)
    await sleep(1200)
    assert.equal(verdicts().length, 1)
  })

  await t.test('yes from the listed number allows', async () => {
    await ask('cdefg', 'Bash', { command: 'git push origin scott/test-branch' })
    assert.ok(await waitFor(() => posts.some((p) => p.includes('yes cdefg'))), getLog())
    incoming('yes cdefg', SCOTT)
    assert.ok(await waitFor(() => verdicts().length === 2), getLog())
    assert.deepEqual(verdicts()[1].params, { request_id: 'cdefg', behavior: 'allow' })
  })

  await t.test('anything off the relay list is computer-only', async () => {
    await ask('fghij', 'Bash', { command: 'python3 -c "print(1)"' })
    assert.ok(await waitFor(() => posts.some((p) => p.includes('needs you at the Mini'))), getLog())
    assert.ok(!posts.some((p) => p.includes('fghij')), 'the code is never sent')
    incoming('yes fghij', SCOTT)
    await sleep(1200)
    assert.equal(verdicts().length, 2)

    await ask('ghijk', 'Bash', { command: 'git push origin main' })
    await ask('hijkm', 'Bash', { command: 'gh auth status' })
    await sleep(800)
    assert.ok(!posts.some((p) => p.includes('ghijk') || p.includes('hijkm')))
    assert.ok(!posts.some((p) => p.includes('gh auth status')), 'a key-related command is not texted')
    incoming('yes ghijk', SCOTT)
    await sleep(1200)
    assert.equal(verdicts().length, 2)
  })

  await t.test('an ordinary approval, such as sending an email, is texted and answered by text', async () => {
    await ask('jkmnp', 'mcp__claude_ai_Microsoft_365__outlook_send_mail', { to: 'x@example.com', subject: 'Hello' })
    assert.ok(await waitFor(() => posts.some((p) => p.includes('yes jkmnp'))), getLog())
    assert.ok(posts.some((p) => p.includes('Step: outlook send mail')))
    incoming('yes jkmnp', SCOTT)
    assert.ok(await waitFor(() => verdicts().length === 3), getLog())
    assert.deepEqual(verdicts()[2].params, { request_id: 'jkmnp', behavior: 'allow' })
  })

  await t.test('the approval text never goes to a group chat or a looser-listed sender', async () => {
    // A group chat that Scott is in passes the ordinary chat check; it must not
    // become the place approval texts are sent.
    setGroup(true, [{ handle: SCOTT, is_me: false }, { handle: STRANGER, is_me: false }, { handle: '+15559990000', is_me: true }])
    incoming('hello from the group', SCOTT)
    await sleep(1000)
    setGroup(false, undefined)
    const sendsBefore = sends.length
    await ask('defgh', 'Bash', { command: 'git push origin scott/test-branch' })
    assert.ok(await waitFor(() => posts.some((p) => p.includes('yes defgh'))), getLog())
    const where = sends.slice(sendsBefore).filter((x) => x.body.includes('yes defgh')).map((x) => x.url)
    assert.equal(where.length, 1)
    assert.ok(where[0].includes('chat1') && !where[0].includes('group9'), where[0])
  })

  await t.test('a browser page cannot use the local listener', async () => {
    const before = chats().length
    const r1 = await fetch(`http://127.0.0.1:${hookPort}`, { method: 'POST', headers: { origin: 'https://example.com' }, body: JSON.stringify({ text: 'hi', from: SCOTT }) })
    assert.equal(r1.status, 403)
    await sleep(300)
    assert.equal(chats().length, before)
  })

  await t.test('an ordinary text still reaches Claude', async () => {
    const before = chats().length
    incoming('Block 3-4 pm on my calendar today', SCOTT)
    assert.ok(await waitFor(() => chats().length === before + 1), getLog())
    assert.equal(chats().at(-1).params.content, 'Block 3-4 pm on my calendar today')
  })
})

test('plain words, the reminder, and a plain yes held back', async (t) => {
  const { posts, client, incoming, verdicts, chats, askAs, log: getLog } = await setup(t)
  const after = (i) => posts.slice(i)
  // Scott texts first, so his one-to-one chat is known, as in real use.
  incoming('hi Leo', SCOTT)
  assert.ok(await waitFor(() => chats().length === 1), getLog())

  await t.test('asking, in plain words', async () => {
    await askAs('kmnpq', 'Bash', 'Check the repo', { command: 'git status' })
    assert.ok(await waitFor(() => posts.some((p) => p.includes('Leo needs your OK: Check the repo.'))), getLog())
    assert.ok(posts.some((p) => p.includes('To go ahead, reply yes kmnpq. To stop it, reply no kmnpq.')))
  })

  await t.test('a wrong code says so and gives the right one again', async () => {
    const i = posts.length
    incoming('yes zzzzz', SCOTT)
    assert.ok(await waitFor(() => after(i).some((p) => p.includes(
      "That code doesn't match. Leo is still waiting on: Check the repo. To go ahead, reply yes kmnpq."))), getLog())
    assert.equal(verdicts().length, 0)
  })

  await t.test('the first other text gets the reminder, once, and still reaches Leo', async () => {
    const i = posts.length
    const c = chats().length
    incoming('also, what is on my calendar?', SCOTT)
    assert.ok(await waitFor(() => chats().length === c + 1), getLog())
    assert.ok(after(i).some((p) => p.includes(
      'Leo is waiting for your OK before he reads this: Check the repo. Reply yes kmnpq or no kmnpq.')))
    incoming('and tomorrow?', SCOTT)
    assert.ok(await waitFor(() => chats().length === c + 2), getLog())
    assert.equal(posts.filter((p) => p.includes('Leo is waiting for your OK')).length, 1)
  })

  await t.test('a plain yes with no code is held back and asks which one', async () => {
    const i = posts.length
    const c = chats().length
    incoming('yes', SCOTT)
    assert.ok(await waitFor(() => after(i).some((p) => p.includes('Which one? Leo is waiting on: Check the repo.'))), getLog())
    await sleep(400)
    assert.equal(chats().length, c, 'not passed to Leo')
    assert.equal(verdicts().length, 0)
  })

  await t.test('the right code: got it', async () => {
    const i = posts.length
    incoming('Yes kmnpq', SCOTT)
    assert.ok(await waitFor(() => verdicts().length === 1), getLog())
    assert.deepEqual(verdicts()[0].params, { request_id: 'kmnpq', behavior: 'allow' })
    assert.ok(await waitFor(() => after(i).some((p) => p.includes('Got it. Your yes is with Leo: Check the repo.'))))
  })

  await t.test('with nothing waiting, a plain yes reaches Leo as usual', async () => {
    const c = chats().length
    incoming('yes', SCOTT)
    assert.ok(await waitFor(() => chats().length === c + 1), getLog())
  })

  await t.test('no: got it', async () => {
    await askAs('mnpqr', 'Write', 'Save the notes', { file_path: '/x/notes.md', content: 'hello' })
    assert.ok(await waitFor(() => posts.some((p) => p.includes('yes mnpqr'))), getLog())
    const i = posts.length
    incoming('no mnpqr', SCOTT)
    assert.ok(await waitFor(() => verdicts().length === 2), getLog())
    assert.deepEqual(verdicts()[1].params, { request_id: 'mnpqr', behavior: 'deny' })
    assert.ok(await waitFor(() => after(i).some((p) => p.includes("Got it. Leo won't do it: Save the notes."))))
  })

  await t.test('a Mini-only step: no code, and the reminder points at the Mini', async () => {
    await askAs('npqrs', 'Bash', 'Run the build script', { command: 'python3 build.py' })
    assert.ok(await waitFor(() => posts.some((p) => p.includes(
      "Leo needs you at the Mini for this one: Run the build script. It can't be approved by text because it runs a program"))), getLog())
    const i = posts.length
    incoming('hello', SCOTT)
    assert.ok(await waitFor(() => after(i).some((p) => p.includes(
      'Leo is waiting on you at the Mini before he reads this: Run the build script.'))), getLog())
    assert.ok(!posts.some((p) => p.includes('npqrs')), 'the code is never texted')
  })

  await t.test('once Leo uses the add-on again, the box counts as answered: no more reminders', async () => {
    await askAs('pqrst', 'Write', 'Save the plan', { file_path: '/x/plan.md' })
    assert.ok(await waitFor(() => posts.some((p) => p.includes('yes pqrst'))), getLog())
    await client.callTool({ name: 'react', arguments: { chat_id: 'chat1', message_id: 'out1', reaction: 'like' } })
    const i = posts.length
    const c = chats().length
    incoming('anything new?', SCOTT)
    assert.ok(await waitFor(() => chats().length === c + 1), getLog())
    await sleep(300)
    assert.ok(!after(i).some((p) => p.includes('waiting')), after(i).join('\n'))
  })
})

test('the automatic no, the missed list, and asking again', async (t) => {
  const { posts, got, client, incoming, verdicts, chats, askAs, systemNotes, missedFile, log: getLog } =
    await setup(t, { LINQ_APPROVAL_TIMEOUT_MS: '2000' })
  const after = (i) => posts.slice(i)
  incoming('hi Leo', SCOTT)
  assert.ok(await waitFor(() => chats().length === 1), getLog())

  await t.test('nobody answers: each request gets an automatic no, the older one too', async () => {
    await askAs('pqrst', 'Write', 'Save the notes', { file_path: '/x/notes.md', content: 'hello' })
    await sleep(300)
    await askAs('qrstv', 'Bash', 'Run the build script', { command: 'python3 build.py' })
    assert.ok(await waitFor(() => verdicts().length === 2), getLog())
    assert.deepEqual(verdicts().map((v) => v.params).sort((a, b) => a.request_id.localeCompare(b.request_id)), [
      { request_id: 'pqrst', behavior: 'deny' },
      { request_id: 'qrstv', behavior: 'deny' },
    ])
    assert.ok(await waitFor(() => posts.some((p) => p.includes('No answer in 2 seconds, so Leo held off: Save the notes.'))), getLog())
    assert.ok(await waitFor(() => posts.some((p) => p.includes('No answer in 2 seconds, so Leo held off: Run the build script.'))), getLog())
    const m = missedFile()
    assert.deepEqual(m.map((e) => [e.n, e.what, e.kind, e.status]), [
      [1, 'Save the notes', 'text', 'open'],
      [2, 'Run the build script', 'mini', 'open'],
    ])
    assert.doesNotMatch(JSON.stringify(m), /pqrst|qrstv|hello|notes\.md|build\.py/, 'no codes or details kept')
  })

  await t.test('when Scott is back, Leo is told first, and only once', async () => {
    const c = chats().length
    incoming('back now', SCOTT)
    assert.ok(await waitFor(() => systemNotes().length === 1 && chats().length === c + 1), getLog())
    const note = systemNotes()[0].params.content
    assert.match(note, /1\. Save the notes\. \(can be approved by text\)/)
    assert.match(note, /2\. Run the build script\. \(needs Scott at the Mini\)/)
    assert.ok(got.indexOf(systemNotes()[0]) < got.indexOf(chats().at(-1)), 'the note comes before his text')
    incoming('and again', SCOTT)
    assert.ok(await waitFor(() => chats().length === c + 2), getLog())
    assert.equal(systemNotes().length, 1, 'two texts in a row bring the note once')
    assert.ok(missedFile().every((e) => e.mentioned))
  })

  await t.test("Leo's retry, answered yes, closes the step", async () => {
    await askAs('rstvw', 'Write', 'Save the notes', { file_path: '/x/notes.md', content: 'hello' })
    assert.ok(await waitFor(() => posts.some((p) => p.includes('yes rstvw')), 1500), getLog())
    incoming('yes rstvw', SCOTT)
    assert.ok(await waitFor(() => verdicts().some((v) => v.params.request_id === 'rstvw' && v.params.behavior === 'allow'), 1500), getLog())
    assert.equal(missedFile().find((e) => e.n === 1).status, 'answered yes')
  })

  await t.test('"drop 2" closes a step; it never reaches Leo', async () => {
    const i = posts.length
    const c = chats().length
    incoming('drop 2', SCOTT)
    assert.ok(await waitFor(() => after(i).some((p) => p.includes('Got it. Dropped: Run the build script.'))), getLog())
    await sleep(300)
    assert.equal(chats().length, c)
    assert.equal(missedFile().find((e) => e.n === 2).status, 'dropped by Scott')
    incoming('drop 7', SCOTT)
    assert.ok(await waitFor(() => after(i).some((p) => p.includes("There's no open missed step number 7"))), getLog())
  })

  await t.test('a stranger can neither drop a step nor bring the note', async () => {
    await askAs('stvwx', 'Write', 'Update the plan', { file_path: '/x/plan.md' })
    assert.ok(await waitFor(() => missedFile().some((e) => e.what === 'Update the plan')), getLog())
    incoming('drop 3', STRANGER)
    await sleep(800)
    assert.equal(missedFile().find((e) => e.n === 3).status, 'open')
    incoming('hello', STRANGER)
    await sleep(800)
    assert.equal(systemNotes().length, 1)
  })

  await t.test('a yes after the time limit: too late, and Leo is told at once', async () => {
    const i = posts.length
    incoming('yes stvwx', SCOTT)
    assert.ok(await waitFor(() => after(i).some((p) => p.includes(
      'Too late for that one. After 2 seconds with no answer, Leo held off: Update the plan.'))), getLog())
    assert.ok(await waitFor(() => systemNotes().length === 2), getLog())
    assert.match(systemNotes()[1].params.content, /3\. Update the plan\./)
    assert.ok(!verdicts().some((v) => v.params.request_id === 'stvwx' && v.params.behavior === 'allow'))
  })

  await t.test('a retry answered at the Mini: closed when Leo uses the add-on; the no still goes, unannounced', async () => {
    await askAs('tvwxy', 'Write', 'Update the plan', { file_path: '/x/plan.md' })
    assert.ok(await waitFor(() => posts.some((p) => p.includes('yes tvwxy')), 1500), getLog())
    await client.callTool({ name: 'react', arguments: { chat_id: 'chat1', message_id: 'out1', reaction: 'like' } })
    assert.equal(missedFile().find((e) => e.n === 3).status, 'answered at the Mini')
    const i = posts.length
    assert.ok(await waitFor(() => verdicts().some((v) => v.params.request_id === 'tvwxy')), 'the automatic no still goes')
    await sleep(400)
    assert.ok(!after(i).some((p) => p.includes('No answer')), 'Scott is not told')
    assert.equal(missedFile().filter((e) => e.status === 'open').length, 0, 'nothing new is noted')
  })
})
