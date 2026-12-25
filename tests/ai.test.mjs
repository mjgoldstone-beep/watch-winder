import test from 'node:test';
import assert from 'node:assert/strict';
import { makeClient, identify, chat, usableChanges, research, tidy, explain, costOf } from '../js/ai.js';
import { ownedFor, serviceDue, range, SORTS } from '../js/format.js';

// Stands in for Claude: replays canned replies in the real streaming format.
function fake(replies) {
  const sent = [];
  const fetch = async (_url, init) => {
    sent.push({ body: JSON.parse(init.body), headers: new Headers(init.headers) });
    const r = replies.shift();
    if (r.status) return new Response(JSON.stringify({ type: 'error', error: { type: 'x', message: r.message } }), { status: r.status, headers: { 'content-type': 'application/json' } });
    const ev = [['message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [], stop_reason: null, usage: { input_tokens: 1000, output_tokens: 1 } } }]];
    r.content.forEach((b, index) => {
      const text = b.type === 'text';
      ev.push(['content_block_start', { index, content_block: text ? { type: 'text', text: '' } : b }]);
      if (text) ev.push(['content_block_delta', { index, delta: { type: 'text_delta', text: b.text } }]);
      ev.push(['content_block_stop', { index }]);
    });
    ev.push(['message_delta', { delta: { stop_reason: r.stop ?? 'end_turn', ...(r.container && { container: r.container }) }, usage: { output_tokens: 100 } }], ['message_stop', {}]);
    return new Response(ev.map(([t, d]) => `event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  };
  return { client: makeClient('test-key', { fetch, maxRetries: 0 }), sent };
}
const text = (o) => ({ type: 'text', text: typeof o === 'string' ? o : JSON.stringify(o) });
const info = (over = {}) => ({
  summary: '', specs: [], spec_sources: [], winding: { self_winding: true, turns_per_day: 800, direction: 'both' },
  new_price: { low: 10000, high: 10000, kind: 'current_retail', note: '', sources: [] },
  resale_price: { low: 8000, high: 9000, typical: 8500, note: '', sources: [] }, ...over,
});

test('identify sends every photo and returns the answer', async () => {
  const { client, sent } = fake([{ content: [text({ is_watch: true, brand: 'Omega' })] }]);
  let cost = 0;
  const r = await identify(client, ['AAA', 'BBB'], { onCost: (c) => (cost += c) });
  assert.equal(r.brand, 'Omega');
  const { body } = sent[0];
  assert.deepEqual(body.messages[0].content.map((c) => c.type), ['image', 'image', 'text']);
  assert.equal(body.output_config.format.type, 'json_schema');
  assert.equal(body.tools, undefined);
  assert.ok(cost > 0);
});

test('research resumes a paused search, reads the last text block, and drops unseen links', async () => {
  const call = { type: 'server_tool_use', id: 's1', name: 'web_search', input: {} };
  const found = { type: 'web_search_tool_result', tool_use_id: 's1', content: [{ type: 'web_search_result', url: 'https://www.shop.com/a/', title: 'A', encrypted_content: 'x' }] };
  const { client, sent } = fake([
    { content: [call, found], stop: 'pause_turn', container: { id: 'c1', expires_at: '' } },
    { content: [text('Let me check.'), text(info({ spec_sources: [{ title: 'A', url: 'https://shop.com/a' }, { title: 'Made up', url: 'https://nope.com' }] }))] },
  ]);
  const steps = [];
  const r = await research(client, { brand: 'Omega', model: 'Speedmaster', reference: '', nickname: '' }, { onSearch: (n) => steps.push(n) });
  assert.deepEqual(r.spec_sources.map((s) => s.title), ['A']);
  assert.deepEqual(steps, [1]);
  assert.equal(sent[1].body.messages.length, 2);
  assert.equal(sent[1].body.messages[1].content[1].content[0].encrypted_content, 'x');
  assert.equal(sent[1].body.container, 'c1');
});

test('a search error block does not break research', async () => {
  const { client } = fake([{ content: [{ type: 'web_search_tool_result', tool_use_id: 's', content: { type: 'web_search_tool_result_error', error_code: 'unavailable' } }, text(info())] }]);
  assert.equal((await research(client, { brand: 'X' })).resale_price.typical, 8500);
});

test('cut-off, refused and rejected requests give plain messages', async () => {
  for (const [reply, re] of [
    [{ content: [text('{"a')], stop: 'max_tokens' }, /incomplete/],
    [{ content: [], stop: 'refusal' }, /declined/],
    [{ status: 401, message: 'invalid x-api-key' }, /wasn’t accepted/],
    [{ status: 400, message: 'credit balance is too low' }, /credit balance/],
  ]) {
    const { client } = fake([reply]);
    await assert.rejects(identify(client, ['A']), (e) => re.test(explain(e)) || assert.fail(explain(e)));
  }
});

test('tidy repairs odd prices and refuses unsafe links', () => {
  const r = tidy(info({
    new_price: { low: null, high: null, kind: 'not_found', note: '', sources: [{ title: 'bad', url: 'javascript:alert(1)' }] },
    resale_price: { low: 9000, high: 7000, typical: 50000, note: '', sources: [] },
  }), new Set([null]));
  assert.deepEqual([r.new_price.low, r.new_price.sources.length], [null, 0]);
  assert.deepEqual([r.resale_price.low, r.resale_price.typical, r.resale_price.high], [7000, 9000, 9000]);
});

test('cost, ranges, service dates and sorting', () => {
  assert.equal(costOf({ input_tokens: 1e6, output_tokens: 0, server_tool_use: { web_search_requests: 10 } }), 4.1);
  assert.equal(range({ low: 5000, high: 5000 }), '$5,000');
  assert.equal(range({ low: null, high: null }), '');
  assert.equal(serviceDue({ lastService: '2020-03-01', serviceYears: 5 }).getFullYear(), 2025);
  const ws = [{ id: 1, worn: ['2026-01-02'] }, { id: 2, worn: [] }, { id: 3, manualResale: 5 }];
  assert.equal([...ws].sort(SORTS.value[1])[0].id, 3);
  assert.equal([...ws].sort(SORTS.rest[1]).at(-1).id, 1);
});

test('how long a watch has been owned, and sorting by date acquired', () => {
  const now = new Date('2026-12-25T10:00:00');
  assert.equal(ownedFor('2023-10-25', now), '3 years, 2 months');
  assert.equal(ownedFor('2025-12-26', now), '11 months');
  assert.equal(ownedFor('2026-12-24', now), '1 day');
  assert.equal(ownedFor('2026-12-25', now), 'since today');
  assert.equal(ownedFor('2027-01-01', now), '');
  assert.equal(ownedFor('', now), '');
  const ws = [{ id: 1 }, { id: 2, acquired: '2020-01-01' }, { id: 3, acquired: '2024-01-01' }];
  assert.deepEqual(ws.sort(SORTS.acquired[1]).map((w) => w.id), [3, 2, 1]);
});

const none = { brand: '', model: '', reference: '', nickname: '', acquired: '', price_paid: null, serial: '', box_papers: '', last_service: '', note_to_add: '' };

test('chat sends the photos, the record and the whole conversation, but no private fields', async () => {
  const { client, sent } = fake([{ content: [text({ reply: 'Got it.', changes: none, facts: 'Platinum.' })] }]);
  const w = { brand: 'Patek Philippe', model: 'Nautilus', reference: '5711', serial: 'SECRET1', pricePaid: 98765, notes: 'from my uncle', facts: 'Limited edition.' };
  const r = await chat(client, w, [{ me: true, text: 'It is the 40th anniversary' }, { text: 'Which metal?', declined: true }, { me: true, text: 'Platinum' }], ['AAA']);
  assert.equal(r.reply, 'Got it.');
  const [img, t] = sent[0].body.messages[0].content;
  assert.equal(img.type, 'image');
  for (const s of ['reference 5711', 'Limited edition.', 'Owner: It is the 40th anniversary', 'You: Which metal?', 'did not accept', 'Owner: Platinum']) assert.ok(t.text.includes(s), s);
  for (const s of ['SECRET1', '98765', 'uncle']) assert.ok(!t.text.includes(s), s);
});

test('what the owner says reaches identification and price research', async () => {
  const { client, sent } = fake([{ content: [text({ is_watch: true })] }, { content: [text(info())] }]);
  await identify(client, ['A'], {}, 'Platinum, 700 made');
  await research(client, { brand: 'X', facts: 'Platinum, 700 made' });
  assert.ok(sent[0].body.messages[0].content[1].text.includes('Platinum, 700 made'));
  assert.ok(sent[1].body.messages[0].content.includes('Platinum, 700 made'));
});

test('only valid suggestions that change something are offered', () => {
  const w = { brand: 'Omega', model: 'Speedmaster', notes: 'Gift' };
  assert.deepEqual(usableChanges({ ...none, brand: 'Omega', model: 'Speedmaster' }, w, '2026-12-25'), {});
  assert.deepEqual(usableChanges({ ...none, acquired: '2030-01-01', last_service: 'last May', price_paid: -5, box_papers: 'Maybe', note_to_add: 'Gift' }, w, '2026-12-25'), {});
  assert.deepEqual(usableChanges({ ...none, reference: '310.30', acquired: '2020-05-01', price_paid: 6500, box_papers: 'Full set', note_to_add: 'Bought in Geneva' }, w, '2026-12-25'),
    { reference: '310.30', acquired: '2020-05-01', boxPapers: 'Full set', pricePaid: 6500, addNote: 'Bought in Geneva' });
});
