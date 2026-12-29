'use strict'
/**
 * Accounts created before a name was entered got the placeholder username "user"
 * (or user1, user2…). Setting a name gives them a real one; a username the person
 * picked themselves is never touched.
 */
const request = require('supertest')
const { buildApp } = require('../setup/app')
const { createUser } = require('../factories')
const { signToken, authHeader } = require('../helpers/auth')
const User = require('../../models/User.model')
const { isPlaceholderUsername } = require('../../utils/username')

let app
beforeAll(() => { app = buildApp() })

it('recognises placeholder usernames only', () => {
  expect(['user', 'user1', 'user27'].every(isPlaceholderUsername)).toBe(true)
  expect(['userbrandon', 'batita', 'user_1', ''].some(isPlaceholderUsername)).toBe(false)
})

it('replaces a placeholder username when the name is saved', async () => {
  const u = await createUser({ name: 'Batita Brandon' })
  await User.updateOne({ _id: u._id }, { $set: { username: 'user' } })
  const res = await request(app).patch('/api/v1/auth/update-profile').set(authHeader(signToken(u))).send({ name: 'Batita Brandon' })
  expect(res.status).toBe(200)
  expect(res.body.data.user.username).toBe('batitabrandon')
})

it('keeps a username the person chose', async () => {
  const u = await createUser({ name: 'Batita Brandon' })
  await User.updateOne({ _id: u._id }, { $set: { username: 'user7', username_changed_at: new Date() } })
  const res = await request(app).patch('/api/v1/auth/update-profile').set(authHeader(signToken(u))).send({ name: 'Batita B' })
  expect(res.body.data.user.username).toBe('user7')
})

it('shows the real username as soon as the account loads', async () => {
  const u = await createUser({ name: 'Batita Brandon' })
  await User.updateOne({ _id: u._id }, { $set: { username: 'user' } })
  const res = await request(app).get('/api/v1/auth/me').set(authHeader(signToken(u)))
  expect(res.body.data.user.username).toBe('batitabrandon')
  expect((await User.findById(u._id).lean()).username).toBe('batitabrandon')
})
