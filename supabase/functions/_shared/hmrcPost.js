// The conversation with HMRC's Transaction Engine: send, ask, tidy up. Each
// gives back what to write on the hmrc_messages row, and never throws, so a
// login can never end up in an error message or a log.
import { URLS, classOf, deleteXml, outcome, pollUrl, pollXml, readReply, submitXml } from './rti.js';

const DAY = 86400000;
const clean = (xml) => String(xml || '').replace(/<(\w+:)?SenderDetails[\s\S]*?<\/(\w+:)?SenderDetails>/g, '').slice(0, 200000);

async function post(url, xml, fetcher) {
  try {
    const r = await fetcher(url, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'text/xml; charset=utf-8' }, body: xml, signal: AbortSignal.timeout(40000) });
    const text = await r.text();
    return { text, reply: readReply(text) };
  } catch { return { text: '', reply: null }; }
}
const ended = (r, status, text, now) => ({ status, done_at: now, asked_at: now, errors: r.errors, receipt: r.receipt || null, accepted_at: r.accepted || null, reply: clean(text) });

/** Sends one message. msg: { kind, mode, body }. */
export async function submit(msg, { employer, userId, password, version, fetcher = fetch, url, now = new Date().toISOString() }) {
  const xml = submitXml({ kind: msg.kind, mode: msg.mode, employer, userId, password, body: msg.body, version });
  const { text, reply: r } = await post(url || `${URLS[msg.mode]}/submission`, xml, fetcher), what = outcome(r);
  // No answer to a real one: HMRC may still have it, so it is never sent again by itself.
  if (what === 'unsure') return { status: msg.mode === 'live' ? 'unsure' : 'failed', asked_at: now, reply: clean(text), ...(r?.correlation ? { correlation_id: r.correlation } : {}), ...(msg.mode === 'live' ? {} : { done_at: now, errors: [{ number: '', text: 'HMRC did not answer. Try again in a few minutes.' }] }) };
  const at = { correlation_id: r.correlation || null, poll_url: pollUrl(r.url, msg.mode), wait: r.wait };
  return what === 'waiting' ? (r.correlation ? { ...at, status: 'waiting', asked_at: now } : { ...at, status: 'unsure', asked_at: now }) : { ...at, ...ended(r, what, text, now) };
}

/** Asks once whether there is an answer yet. No login is needed for this. */
export async function ask(m, { fetcher = fetch, now = new Date().toISOString() } = {}) {
  const old = Date.parse(now) - Date.parse(m.sent_at), cls = classOf(m.kind, m.mode), lost = { status: m.mode === 'live' ? 'unsure' : 'failed', asked_at: now, ...(m.mode === 'live' ? {} : { done_at: now, errors: [{ number: '', text: 'HMRC did not answer. Try again in a few minutes.' }] }) };
  // The function stopped before it could write down the answer to the first send.
  if (!m.correlation_id) return old > 180000 ? lost : {};
  const { text, reply: r } = await post(pollUrl(m.poll_url, m.mode), pollXml(cls, m.correlation_id, m.mode), fetcher);
  const mine = r && (!r.correlation || r.correlation === m.correlation_id), what = mine ? outcome(r) : 'none';
  // A hiccup, or an answer about something else: keep asking for two days, then say so.
  // A fault about the question itself is not an answer about the report, so it must never count as a no.
  const no = r?.own || ['3000', '3001', '1046'].includes(r?.gateway);
  if (!mine || (what !== 'unsure' && r.kind === 'error' && !no)) return old > 2 * DAY ? lost : { asked_at: now };
  if (what === 'waiting') return old > 2 * DAY ? lost : { asked_at: now, wait: r.wait, poll_url: pollUrl(r.url || m.poll_url, m.mode) };
  if (what === 'unsure') return { ...lost, reply: clean(text) };
  return ended(r, what, text, now);
}

/** HMRC asks for answers to be cleared away once they are saved here. */
export const tidy = (m, { fetcher = fetch } = {}) => (m.correlation_id ? post(`${URLS[m.mode]}/submission`, deleteXml(classOf(m.kind, m.mode), m.correlation_id, m.mode), fetcher) : null);
