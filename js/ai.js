// Talks to Claude. Two separate steps:
//   identify()  looks at the photos and says which watch it is
//   research()  searches the web for specifications and prices
import Anthropic from '../vendor/anthropic.js';

export const MODEL = 'claude-opus-5-6';
const MAX_SEARCHES = 10;
// US dollars per token, and per web search. Used only for the running estimate.
const RATE = { input: 4e-6, cacheRead: 0.2e-6, cacheWrite: 5e-6, output: 20e-6, search: 0.01 };

const str = { type: 'string' };
const num = { anyOf: [{ type: 'number' }, { type: 'null' }] };
const obj = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const list = (items) => ({ type: 'array', items });
const sources = list(obj({ title: str, url: str }));

export const IDENTIFY_SCHEMA = obj({
  is_watch: { type: 'boolean' },
  evidence: str,
  brand: str, model: str, reference: str, nickname: str,
  confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
  alternatives: list(obj({ brand: str, model: str, reference: str, difference: str })),
  better_photo: str,
});

export const RESEARCH_SCHEMA = obj({
  summary: str,
  specs: list(obj({ group: { type: 'string', enum: ['Case', 'Dial', 'Movement', 'Bracelet', 'General'] }, label: str, value: str })),
  spec_sources: sources,
  new_price: obj({ low: num, high: num, kind: { type: 'string', enum: ['current_retail', 'last_known_retail', 'dealer_unworn', 'not_found'] }, note: str, sources }),
  resale_price: obj({ low: num, high: num, typical: num, note: str, sources }),
  winding: obj({ self_winding: { type: 'boolean' }, turns_per_day: num, direction: { type: 'string', enum: ['both', 'clockwise', 'counterclockwise', 'unknown'] } }),
});

const point = obj({ x: { type: 'number' }, y: { type: 'number' } });
export const LOCATE_SCHEMA = obj({
  watch_visible: { type: 'boolean' },
  orientation_evidence: str,
  case_box: obj({ left: { type: 'number' }, top: { type: 'number' }, right: { type: 'number' }, bottom: { type: 'number' } }),
  center: point, twelve: point, six: point,
});

const locatePrompt = (w, h) => `Locate the watch head in this ${w} by ${h} pixel photo so the photo can be centered and straightened. Give every position in absolute pixels, with the origin at the top left.

- case_box: the tightest upright box around the case and bezel, leaving out the crown, lugs and bracelet.
- center: the middle of the dial, where the hands are attached.
- twelve: the point on the outer edge of the bezel at 12 o'clock.
- six: the point on the outer edge of the bezel at 6 o'clock, directly opposite through the center.

Find 12 o'clock from the dial itself: the 12 marker, the logo and the way the text reads. The hands do not show it, and the photo may be sideways or upside down. The crown is usually at 3 o'clock. For a photo of the caseback, use the direction in which the bracelet or lugs run and the engraving reads upright. In orientation_evidence, name briefly what shows which way is up. If several watches are visible, use the most prominent one. If no watch face or caseback is clearly visible, set watch_visible to false and use zeros.`;

const NO_VERDICT = `Do not judge or hint at whether the watch is authentic; a photo cannot settle that. Before calling a detail unusual, consider anniversary, limited, boutique and special-order editions, which often have unusual dials, markers and engravings. If a visible detail does not match the reference, name the detail and the mismatch neutrally.`;

const ownerSays = (facts) => (facts ? `\n\nThe owner has told us this about the watch:\n<owner_information>\n${facts}\n</owner_information>\nThe owner has the watch in hand, so rely on this over a guess from the photo. If it conflicts with something clearly visible, say what conflicts.` : '');

const IDENTIFY_PROMPT = `Identify the wristwatch in these photos for its owner's collection. All photos show the same watch.

Work from what is visible: dial text and logo, case and bezel shape, hands and markers, subdials and date position, bracelet, materials, and any engraving or caseback. Give the full reference number, including the suffix for metal and dial, only when the visible details support it. If several references fit, give the most likely one, set confidence to medium or low, and list the others in alternatives with the visible difference that separates them. Leave reference or nickname as an empty string when unknown.

In evidence, write one or two short sentences naming the details that led to the answer. In better_photo, name the one extra photo that would settle any doubt, or leave it empty. ${NO_VERDICT} If there is no watch, set is_watch to false and leave the other text empty.`;

const describe = (w) => [w.brand, w.model, w.reference && `reference ${w.reference}`, w.nickname && `(${w.nickname})`].filter(Boolean).join(' ') || 'not identified yet';

const researchPrompt = (w, today) => `Research this watch for its owner's collection record. Today is ${today}. The owner is in the United States, so use US dollars.

Watch: ${describe(w)}${ownerSays(w.facts)}

Search the web and report:
1. Specifications, as complete as the sources allow: case (diameter, thickness, lug to lug, material, crystal, caseback, water resistance), dial, movement (caliber, type, frequency, jewels, power reserve, functions), bracelet or strap and clasp, and general facts (production years, limited edition size). Prefer the manufacturer's site. Leave out anything you cannot find; do not guess.
2. New price: the current US retail price. If the watch is discontinued or boutique-only without a published price, use the last known retail price or unworn dealer prices, and set kind to match. Use null and not_found if nothing reliable turns up.
3. Resale price: what this exact reference in good pre-owned condition sells for now. Use recent sales and current listings from several established marketplaces, dealers or auctions. Give a realistic low, high and typical figure, leaving out outliers. Asking prices usually sit above final sale prices, so say in the note which kind you found and how recent it is.
4. Watch winder settings: turns per day and direction, if self-winding.

Every source must be a page that came up in your searches, with its exact URL. Keep summary to two sentences and each note to one or two. If the watch details above are ambiguous between references with different prices, say so in the resale note.`;

export function makeClient(apiKey, options = {}) {
  // The key belongs to the person using this phone and never leaves it except
  // to go to Anthropic, which is why calling from the browser is acceptable.
  return new Anthropic({ apiKey, dangerouslyAllowBrowser: true, ...options });
}

export function costOf(usage) {
  if (!usage) return 0;
  return (usage.input_tokens ?? 0) * RATE.input
    + (usage.cache_read_input_tokens ?? 0) * RATE.cacheRead
    + (usage.cache_creation_input_tokens ?? 0) * RATE.cacheWrite
    + (usage.output_tokens ?? 0) * RATE.output
    + (usage.server_tool_use?.web_search_requests ?? 0) * RATE.search;
}

async function ask(client, { content, schema, tools, onSearch, onCost, signal }) {
  const messages = [{ role: 'user', content }];
  const seen = new Set();
  let container;
  let searches = 0;
  for (let turn = 0; turn < 6; turn++) {
    const stream = client.beta.messages.stream({
      model: MODEL,
      max_tokens: 32000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
      messages,
      ...(tools && { tools }),
      ...(container && { container }),
    }, { signal });
    stream.on('streamEvent', (e) => {
      if (e.type === 'content_block_start' && e.content_block.type === 'server_tool_use' && e.content_block.name === 'web_search') onSearch?.(++searches);
    });
    const reply = await stream.finalMessage();
    onCost?.(costOf(reply.usage));
    for (const b of reply.content) {
      if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) b.content.forEach((r) => seen.add(cleanUrl(r.url)));
    }
    container = reply.container?.id ?? container;
    if (reply.stop_reason === 'pause_turn') { messages.push({ role: 'assistant', content: reply.content }); continue; }
    if (reply.stop_reason === 'refusal') throw new Error('Claude declined this request. Try a different photo.');
    if (reply.stop_reason !== 'end_turn') throw new Error('The answer came back incomplete. Try again.');
    const text = reply.content.filter((b) => b.type === 'text').at(-1)?.text;
    try { return { data: JSON.parse(text), seen }; } catch { throw new Error('The answer came back incomplete. Try again.'); }
  }
  throw new Error('The search took too long. Try again.');
}

export async function identify(client, photosBase64, hooks = {}, facts = '') {
  const { data } = await ask(client, {
    ...hooks,
    schema: IDENTIFY_SCHEMA,
    content: [
      ...photosBase64.map((d) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: d } })),
      { type: 'text', text: IDENTIFY_PROMPT + ownerSays(facts) },
    ],
  });
  return data;
}

// Finds where the watch is in one photo. Works on photos up to 1600 pixels,
// which Claude sees at full size, so its pixel positions need no conversion.
export async function locate(client, photoBase64, width, height, hooks = {}) {
  const { data } = await ask(client, {
    ...hooks,
    schema: LOCATE_SCHEMA,
    content: [
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: photoBase64 } },
      { type: 'text', text: locatePrompt(width, height) },
    ],
  });
  return data;
}

const BOX = ['Full set', 'Box only', 'Papers only', 'Watch only'];
export const CHAT_SCHEMA = obj({
  reply: str,
  changes: obj({
    brand: str, model: str, reference: str, nickname: str,
    acquired: str, price_paid: num, serial: str, box_papers: { type: 'string', enum: ['', ...BOX] }, last_service: str, note_to_add: str,
  }),
  facts: str,
});

const chatPrompt = (w, chat, today) => `You are the assistant inside Winder, an app where an owner keeps a record of their watches. The owner is telling you what they know about one watch, mainly to get its identification right. Today is ${today}.

Current record: ${describe(w)}${ownerSays(w.facts)}
${w.photoCount ? 'The photos of this watch are above.' : 'There are no photos of this watch.'}

Conversation so far, oldest first:
<conversation>
${chat.map((m) => `${m.me ? 'Owner' : 'You'}: ${m.text}${m.declined ? ' (the owner did not accept the suggested change)' : ''}`).join('\n')}
</conversation>

Answer the owner's last message.
- Combine what they say with what the photos show. The owner has the watch in hand, so rely on what they state, and if they give a reference outright, use it. If it conflicts with something clearly visible, say so briefly and ask one question that would settle it.
- ${NO_VERDICT}
- Search the web only when it is needed to match their information to an exact reference or to answer their question. Never put a serial number, a price they paid, or anything personal in a search.
- reply: plain, friendly text of one to three short sentences, with no formatting. If you suggest changes, say what and why; the app shows them with a button to accept, so do not claim they are already made.
- changes: only fields the record should change because of this conversation. Leave everything else as an empty string, or null for price_paid. When the identification changes, fill in brand, model and reference together. Dates are YYYY-MM-DD, and only when the owner gave a full date or clearly agreed to an approximate one; if they gave only a month or year, ask for the day or offer the first of the month. price_paid is in US dollars. Use note_to_add for things worth keeping that fit no other field.
- facts: everything the owner has stated so far, here and in the record, that helps identify, describe or price the watch, in a few short sentences. Leave out the serial number, price paid, dates of ownership and anything personal. Empty if there is nothing.`;

export async function chat(client, watch, messages, photosBase64, hooks = {}, today = new Date().toDateString()) {
  const { data } = await ask(client, {
    ...hooks,
    schema: CHAT_SCHEMA,
    tools: [{ type: 'web_search_20260318', name: 'web_search', max_uses: 4, user_location: { type: 'approximate', country: 'US' } }],
    content: [
      ...photosBase64.map((d) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: d } })),
      { type: 'text', text: chatPrompt({ ...watch, photoCount: photosBase64.length }, messages, today) },
    ],
  });
  return data;
}

// Turns Claude's suggestions into the app's own fields, keeping only valid
// values that would really change something.
export function usableChanges(c, w, todayIso) {
  const out = {};
  const put = (k, v) => { if (v && v !== (w[k] ?? '')) out[k] = v; };
  const date = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(new Date(v + 'T12:00:00')) && v <= todayIso ? v : '');
  for (const k of ['brand', 'model', 'reference', 'nickname', 'serial']) put(k, c[k]?.trim());
  put('acquired', date(c.acquired));
  put('lastService', date(c.last_service));
  put('boxPapers', BOX.includes(c.box_papers) ? c.box_papers : '');
  if (Number.isFinite(c.price_paid) && c.price_paid > 0) put('pricePaid', c.price_paid);
  const note = c.note_to_add?.trim();
  if (note && !(w.notes ?? '').includes(note)) out.addNote = note;
  return out;
}

export const isKeyProblem = (e) => e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError || e instanceof Anthropic.BadRequestError;

export async function research(client, watch, hooks = {}, today = new Date().toDateString()) {
  const { data, seen } = await ask(client, {
    ...hooks,
    schema: RESEARCH_SCHEMA,
    tools: [{ type: 'web_search_20260318', name: 'web_search', max_uses: MAX_SEARCHES, user_location: { type: 'approximate', country: 'US' } }],
    content: researchPrompt(watch, today),
  });
  return tidy(data, seen);
}

function cleanUrl(u) {
  try { const x = new URL(u); return x.protocol === 'https:' || x.protocol === 'http:' ? (x.host.replace(/^www\./, '') + x.pathname.replace(/\/$/, '') + x.search).toLowerCase() : null; } catch { return null; }
}

// Keep only links that really appeared in the search results, and make sure
// price ranges are sensible numbers.
export function tidy(d, seen) {
  const links = (l) => {
    const used = new Set();
    return l.filter((s) => { const k = cleanUrl(s.url); return k && seen.has(k) && !used.has(k) && used.add(k); });
  };
  const money = (n) => (Number.isFinite(n) && n > 0 ? Math.round(n) : null);
  const range = (p) => {
    let low = money(p.low), high = money(p.high);
    low ??= high; high ??= low;
    if (low > high) [low, high] = [high, low];
    return { ...p, low, high, sources: links(p.sources) };
  };
  const resale = range(d.resale_price);
  const typical = money(resale.typical);
  resale.typical = resale.low === null ? typical : Math.min(Math.max(typical ?? Math.round((resale.low + resale.high) / 2), resale.low), resale.high);
  if (resale.low === null) resale.low = resale.high = typical;
  return { ...d, new_price: range(d.new_price), resale_price: resale, spec_sources: links(d.spec_sources) };
}

export function explain(err) {
  if (err instanceof Anthropic.APIUserAbortError) return 'Stopped.';
  if (err instanceof Anthropic.AuthenticationError) return 'Your Claude key wasn’t accepted. Check it in Settings.';
  if (err instanceof Anthropic.PermissionDeniedError) return 'Your Claude key isn’t allowed to do this. Check it in the Claude Console.';
  if (err instanceof Anthropic.RateLimitError) return 'Claude is busy or your limit was reached. Wait a minute and try again.';
  if (err instanceof Anthropic.APIConnectionError) return 'The connection dropped. Check your signal and try again.';
  if (err instanceof Anthropic.APIError) return err.error?.error?.message ? `Claude said: ${err.error.error.message}` : 'Claude had a problem. Try again in a minute.';
  return err?.message || 'Something went wrong. Try again.';
}
