'use strict'
/** WhatsApp-style chat: react, edit, star, search, forward, attachments. */
const request = require('supertest')
const { buildApp } = require('../setup/app')
const { createUser } = require('../factories')
const { signToken, authHeader } = require('../helpers/auth')
const Message = require('../../models/Message.model')

let app, ama, ben, eve
const as = (user) => authHeader(signToken(user))
const send = (from, to, body) => request(app).post('/api/v1/chat').set(as(from)).send({ receiver_id: String(to._id), ...body })
const idOf = (res) => (res.body.data?.message || res.body.message)._id

beforeAll(() => { app = buildApp() })
beforeEach(async () => { ama = await createUser(); ben = await createUser(); eve = await createUser() })

it('keeps one reaction per person, and only lets the two people react', async () => {
  const id = idOf(await send(ama, ben, { text: 'Hello' }))
  const react = (who, emoji) => request(app).post(`/api/v1/chat/message/${id}/react`).set(as(who)).send({ emoji })
  await react(ben, '👍').expect(200)
  expect((await react(ben, '😂')).body.data.reactions.map((r) => r.emoji)).toEqual(['😂'])
  expect((await react(ama, '❤️')).body.data.reactions).toHaveLength(2)
  expect((await react(ben, '')).body.data.reactions.map((r) => r.emoji)).toEqual(['❤️'])
  await react(ben, '💣').expect(400)
  await react(eve, '👍').expect(404)
})

it('lets only the sender edit, for 15 minutes', async () => {
  const id = idOf(await send(ama, ben, { text: 'Prise 5000' }))
  const edit = (who, text) => request(app).patch(`/api/v1/chat/message/${id}`).set(as(who)).send({ text })
  await edit(ben, 'hacked').expect(403)
  await edit(eve, 'hacked').expect(404)
  await edit(ama, '   ').expect(400)
  const ok = await edit(ama, 'Price 5000').expect(200)
  expect(ok.body.data).toMatchObject({ text: 'Price 5000' })
  expect(ok.body.data.edited_at).toBeTruthy()
  await Message.collection.updateOne({ text: 'Price 5000' }, { $set: { createdAt: new Date(Date.now() - 16 * 60000) } })
  await edit(ama, 'Too late').expect(400)
})

it('keeps stars private to the person who starred', async () => {
  const id = idOf(await send(ama, ben, { text: 'Keep this' }))
  expect((await request(app).post(`/api/v1/chat/message/${id}/star`).set(as(ben))).body.data.starred).toBe(true)
  const benView = (await request(app).get(`/api/v1/chat/${ama._id}`).set(as(ben))).body.data.messages[0]
  const amaView = (await request(app).get(`/api/v1/chat/${ben._id}`).set(as(ama))).body.data.messages[0]
  expect(benView.starred).toBe(true)
  expect(amaView.starred).toBe(false)
  expect(amaView).not.toHaveProperty('starred_by')
  const starred = await request(app).get(`/api/v1/chat/${ama._id}/search?starred=1`).set(as(ben))
  expect(starred.body.data.messages).toHaveLength(1)
  expect((await request(app).get(`/api/v1/chat/${ben._id}/search?starred=1`).set(as(ama))).body.data.messages).toHaveLength(0)
})

it('searches this chat only, treating symbols as plain text', async () => {
  await send(ama, ben, { text: 'The red shoes (size 42)' })
  await send(ama, eve, { text: 'red shoes for Eve' })
  const find = async (q) => (await request(app).get(`/api/v1/chat/${ama._id}/search`).query({ q }).set(as(ben))).body.data.messages.map((m) => m.text)
  expect(await find('RED')).toEqual(['The red shoes (size 42)'])
  expect(await find('(size')).toEqual(['The red shoes (size 42)'])
  expect(await find('.*')).toEqual([])
})

it('sends documents, voice notes and places, and refuses links to other sites', async () => {
  const doc = await send(ama, ben, { attachment: { kind: 'document', url: '/uploads/chat-files/a.pdf', name: 'Invoice.pdf', size: 1200, mime: 'application/pdf' } })
  expect(doc.status).toBeLessThan(300)
  const inbox = await request(app).get('/api/v1/chat').set(as(ben))
  expect(JSON.stringify(inbox.body)).toContain('📄 Invoice.pdf')
  expect((await send(ama, ben, { attachment: { kind: 'location', lat: 3.86, lng: 11.5 } })).status).toBeLessThan(300)
  expect((await send(ama, ben, { attachment: { kind: 'document', url: 'https://evil.example/chat-files/a.pdf' } })).status).toBe(400)
  expect((await send(ama, ben, { attachment: { kind: 'location', lat: 999, lng: 0 } })).status).toBe(400)
})

it('marks forwarded messages, which cannot be edited', async () => {
  const id = idOf(await send(ama, ben, { text: 'Passed on', forwarded: true }))
  expect((await Message.findById(id).lean()).forwarded).toBe(true)
  await request(app).patch(`/api/v1/chat/message/${id}`).set(as(ama)).send({ text: 'Changed' }).expect(400)
})

it('deleting for everyone also removes the file and the reactions', async () => {
  const id = idOf(await send(ama, ben, { attachment: { kind: 'audio', url: '/uploads/chat-files/v.m4a', duration: 4 } }))
  await request(app).post(`/api/v1/chat/message/${id}/react`).set(as(ben)).send({ emoji: '👍' }).expect(200)
  await request(app).delete(`/api/v1/chat/message/${id}`).set(as(ama)).send({ type: 'everyone' }).expect(200)
  const saved = await Message.findById(id).lean()
  expect(saved.attachment).toBeNull()
  expect(saved.reactions).toEqual([])
})

it('accepts chat files only in the chat folder, and never HTML', async () => {
  const upload = (type, name, mime) => request(app).post('/api/v1/upload/single').set(as(ama)).field('type', type).attach('file', Buffer.from('hello'), { filename: name, contentType: mime })
  const ok = await upload('chat-files', 'note.txt', 'text/plain')
  expect(ok.status).toBe(200)
  expect(ok.body.data.url).toMatch(/^\/uploads\/chat-files\//)
  require('fs').rmSync(require('path').join(__dirname, '../..', ok.body.data.url), { force: true })
  expect((await upload('products', 'note.txt', 'text/plain')).status).toBe(400)
  expect((await upload('chat-files', 'x.html', 'text/html')).status).toBeGreaterThanOrEqual(400)
})
