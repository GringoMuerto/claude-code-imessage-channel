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

test('permission relay, end to end', async (t) => {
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

  await t.test('declares the permission capability', () => {
    const exp = client.getServerCapabilities()?.experimental || {}
    assert.ok('claude/channel' in exp)
    assert.ok('claude/channel/permission' in exp)
  })

  await t.test('a branch push is texted with its code', async () => {
    await ask('abcde', 'Bash', { command: 'git push -u origin scott/test-branch' })
    assert.ok(await waitFor(() => posts.some((p) => p.includes('yes abcde'))), log)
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
    assert.match(log, /local listener dropped/)
  })

  await t.test('a text with no sender of its own cannot answer it', async () => {
    chatHandles = [{ handle: SCOTT, is_me: false }, { handle: '+15559990000', is_me: true }]
    incoming('yes abcde', undefined)
    await sleep(1200)
    assert.equal(verdicts().length, 0)
    chatHandles = undefined
  })

  await t.test('that failed attempt used the code up; a fresh request answered "no" is refused', async () => {
    // The sender-less attempt above must not have consumed or approved anything
    // it should not; ask again with a new id and answer properly.
    await ask('bcdef', 'Bash', { command: 'git push origin scott/test-branch' })
    assert.ok(await waitFor(() => posts.some((p) => p.includes('yes bcdef'))), log)
    const before = chats().length
    incoming('No bcdef', SCOTT)
    assert.ok(await waitFor(() => verdicts().length === 1), log)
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
    assert.ok(await waitFor(() => posts.some((p) => p.includes('yes cdefg'))), log)
    incoming('yes cdefg', SCOTT)
    assert.ok(await waitFor(() => verdicts().length === 2), log)
    assert.deepEqual(verdicts()[1].params, { request_id: 'cdefg', behavior: 'allow' })
  })

  await t.test('anything off the relay list is computer-only', async () => {
    await ask('fghij', 'Bash', { command: 'python3 -c "print(1)"' })
    assert.ok(await waitFor(() => posts.some((p) => p.includes('only be answered there'))), log)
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
    assert.ok(await waitFor(() => posts.some((p) => p.includes('yes jkmnp'))), log)
    assert.ok(posts.some((p) => p.includes('outlook_send_mail')))
    incoming('yes jkmnp', SCOTT)
    assert.ok(await waitFor(() => verdicts().length === 3), log)
    assert.deepEqual(verdicts()[2].params, { request_id: 'jkmnp', behavior: 'allow' })
  })

  await t.test('the approval text never goes to a group chat or a looser-listed sender', async () => {
    // A group chat that Scott is in passes the ordinary chat check; it must not
    // become the place approval texts are sent.
    chatHandles = [{ handle: SCOTT, is_me: false }, { handle: STRANGER, is_me: false }, { handle: '+15559990000', is_me: true }]
    groupChat = true
    incoming('hello from the group', SCOTT)
    await sleep(1000)
    groupChat = false
    chatHandles = undefined
    const sendsBefore = sends.length
    await ask('defgh', 'Bash', { command: 'git push origin scott/test-branch' })
    assert.ok(await waitFor(() => posts.some((p) => p.includes('yes defgh'))), log)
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
    assert.ok(await waitFor(() => chats().length === before + 1), log)
    assert.equal(chats().at(-1).params.content, 'Block 3-4 pm on my calendar today')
  })
})
