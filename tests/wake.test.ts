import test from 'node:test'
import assert from 'node:assert/strict'
import { matchWakePrefix } from '../src/wake.ts'

const phrases = ['大肥鱼']
test('plain and homophonic wake phrases', () => {
  assert.equal(matchWakePrefix('大肥鱼今天天气怎么样？', phrases)?.remainder, '今天天气怎么样？')
  assert.equal(matchWakePrefix('大飞鱼，今天天气怎么样？', phrases)?.remainder, '今天天气怎么样？')
})
test('repeated wake phrase collapses', () => {
  assert.equal(matchWakePrefix('大肥鱼大肥鱼。', phrases)?.remainder, '')
})
test('leading interjection is allowed, unrelated text is not', () => {
  assert.equal(matchWakePrefix('嗯，大肥鱼，打开助手', phrases)?.remainder, '打开助手')
  assert.equal(matchWakePrefix('隔皮雨，今天天气怎么样？', phrases), null)
  assert.equal(matchWakePrefix('帮我叫大肥鱼', phrases), null)
})
test('wake-only has an empty remainder', () => {
  assert.equal(matchWakePrefix('大肥鱼。', phrases)?.remainder, '')
})
