import assert from 'node:assert/strict'
import test from 'node:test'
import { groupTurns, groupTurnItems, totalTokenUsage, turnUsage } from '../src/ui/timeline.js'

function turnOf(records) {
  return groupTurns(records.map((record, index) => ({ id: index + 1, turn_id: 'turn-1', ...record })))[0]
}

function activitiesOf(turn) {
  return groupTurnItems(turn.items).flatMap((item) => item.blocks || []).filter((block) => block.kind === 'activity')
}

test('one process counts model calls without usage, pairs tool results, and reads cumulative retries', () => {
  const turn = turnOf([
    { event_type: 'user_message', content: '问题' },
    { event_type: 'model_reply', status: 'completed', reasoning: '先调用工具', tool_calls: [{ id: 'call_1' }] },
    { event_type: 'tool_call', status: 'running', name: 'read_image', context: { id: 'call_1' }, arguments: { id: 'img_1' } },
    { event_type: 'tool_result', status: 'failed', parent_event_id: 3, tool_call_id: 'call_1' },
    { event_type: 'append_message', content: '补充' },
    { event_type: 'model_reply', status: 'completed', content: '收到。', usage: { total_tokens: 9300 } },
    { event_type: 'model_retry', retry_count: 3 },
  ])
  const items = groupTurnItems(turn.items)
  const activities = activitiesOf(turn)
  assert.equal(activities.length, 1)
  const [activity] = activities
  assert.equal(activity.modelCalls, 2)
  assert.deepEqual(activity.usage, [{ total_tokens: 9300 }])
  assert.equal(activity.toolCalls, 1)
  assert.equal(activity.blocks.find((block) => block.kind === 'tool').status, 'failed')
  assert.equal(activity.retryCount, 3)
  assert.equal(activity.outcome, 'completed')
  assert.equal(items[2].event.content, '补充')
  assert.equal(items[3].blocks[0].text, '收到。')
})

test('unfinished and cancelled processes do not claim completion', () => {
  const records = [
    { event_type: 'model_reply', status: 'running', reasoning: '思考中' },
    { event_type: 'model_retry', retry_count: 2 },
  ]
  const [incomplete] = activitiesOf(turnOf(records))
  assert.equal(incomplete.outcome, 'incomplete')
  assert.equal(incomplete.modelCalls, 1)
  assert.deepEqual(incomplete.usage, [])
  const [cancelled] = activitiesOf(turnOf([...records, { event_type: 'model_reply_cancelled', status: 'cancelled' }]))
  assert.equal(cancelled.outcome, 'cancelled')
})

test('round total includes calls that report only input/output alongside explicit totals', () => {
  const turn = turnOf([
    { event_type: 'model_reply', status: 'completed', reasoning: '思考', usage: { total_tokens: 9000 } },
    { event_type: 'model_reply', status: 'completed', content: '答复', usage: { prompt_tokens: 270, completion_tokens: 30 } },
  ])
  const [activity] = activitiesOf(turn)
  assert.equal(totalTokenUsage(turnUsage(turn)), 9300)
  assert.equal(activity.usage.reduce((total, entry) => total + totalTokenUsage(entry), 0), 9300)
})
