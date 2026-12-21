// Ampero Sketch AI inside Hompero Studio (custom build v0.3.0).
// Ported core from Ampero Sketch v1.16.6: one free-text request, Spotify/
// YouTube link metadata, tone brief,
// two-stage generation (stage 1 picks blocks, stage 2 fills parameters),
// deterministic auto-fixes, tolerant JSON recovery, four BYOK providers,
// rubric evaluation with complaint corrections and a golden set,
// offline wizard, copy/share prompt + import, preset library, and
// generated scene differences applied per scene (v0.3.0).
// Keys live only in localStorage of this browser; they are never written to
// code, presets, backups or exports. Applying a preset uses Hompero's own
// live-edit editor (edit.js/live.js): nothing is stored on the pedal until
// the user presses Save in Hompero, and Hompero Undo covers the whole apply.
// Clone/NAM captures are not generated in this build: a capture title cannot
// be turned into pedal slot content over live edit, so such blocks are
// skipped with a clear note instead of sending unknown messages.
import { h } from './dom.js';
import { getLibrary, effect } from './library.js';

export const AI_VERSION = '0.3.0';
const LS = 'homperoAi.';
const SLOT_IDS = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'B1', 'B2', 'B3', 'B4', 'B5', 'B6'];
const RANK = { DYN: 0, FREQ: 1, WAH: 2, DRV: 3, 'PRE AMP': 4, AMP: 5, CAB: 6, IR: 6, EQ: 7, MOD: 8, DLY: 9, RVB: 10, VOL: 11 };

export const PROVIDERS = {
  openrouter: { label: 'OpenRouter', models: ['openrouter/free'], custom: true, cors: 'Very likely works from the browser (OpenRouter CORS is open to web apps).',
    endpoint: 'https://openrouter.ai/api/v1/chat/completions' },
  gemini: { label: 'Gemini', models: ['gemini-flash-latest', 'gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-3.1-pro-preview', 'gemini-4-neon', 'gemini-4-carbon'], custom: true,
    cors: 'Proven working from local Chrome with a real Stage (19 Dec 2026), including agentic mode.' },
  groq: { label: 'Groq', models: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b'], custom: true,
    cors: 'Very likely blocked by CORS from a browser; in the Ampero Sketch APK this provider works through a native bridge.',
    endpoint: 'https://api.groq.com/openai/v1/chat/completions' },
  sumopod: { label: 'Sumopod', models: ['gpt-4o-mini', 'deepseek-v4-flash', 'gemini/gemini-3.1-flash-lite', 'claude-haiku-4-5'], custom: true,
    cors: 'Browser CORS is not verified yet. Sumopod is prepaid: top up first, a key can only be created once the balance is funded.',
    endpoint: 'https://ai.sumopod.com/v1/chat/completions' },
};

// ------------------------------------------------------- Spotify/YouTube link
// Ported from Ampero Sketch v1.8.0/v1.8.1. oEmbed needs no key. Spotify
// oEmbed returns the track/album title but normally no author_name, so the
// artist fallback reads the public track/album page metadata. Every failure
// is non-blocking: generation continues with the user's raw request and the
// artist/title are never invented. Provider API keys are never sent here.
const TRACKING_PARAMS = new Set(['si', 'fbclid', 'gclid', 'dclid', 'msclkid', 'igshid', 'mc_cid', 'mc_eid', '_branch_match_id']);
const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']);
const splitUrlTrail = (raw) => {
  const m = /[)\].,;!?]+$/.exec(raw);
  return m ? [raw.slice(0, -m[0].length), m[0]] : [raw, ''];
};

/** Display-only cleanup: canonical Spotify/YouTube links and tracking
 *  parameters (si=, utm_*, fbclid, ...) removed from any pasted URL. */
export function cleanRequestForDisplay(text) {
  return String(text || '').replace(/https?:\/\/[^\s<>"']+/gi, (match) => {
    const [raw, trail] = splitUrlTrail(match);
    let u;
    try { u = new URL(raw); } catch { return match; }
    const host = u.hostname.toLowerCase();
    if (host === 'open.spotify.com') {
      const pm = /^\/(?:intl-[a-z]{2}\/)?(track|album)\/([A-Za-z0-9]+)/i.exec(u.pathname);
      if (pm) return `https://open.spotify.com/${pm[1].toLowerCase()}/${pm[2]}${trail}`;
    }
    if (host === 'youtu.be') {
      const seg = u.pathname.split('/').filter(Boolean);
      if (seg.length) return `https://www.youtube.com/watch?v=${seg[0]}${trail}`;
    }
    if (YOUTUBE_HOSTS.has(host)) {
      if (u.pathname === '/watch' && u.searchParams.get('v')) return `https://www.youtube.com/watch?v=${u.searchParams.get('v')}${trail}`;
      const mm = /^\/(?:shorts|live|embed)\/([A-Za-z0-9_-]+)/.exec(u.pathname);
      if (mm) return `https://www.youtube.com/watch?v=${mm[1]}${trail}`;
    }
    for (const key of [...u.searchParams.keys()]) {
      if (TRACKING_PARAMS.has(key.toLowerCase()) || /^utm_/i.test(key)) u.searchParams.delete(key);
    }
    return u.toString() + trail;
  });
}

/** First Spotify track/album or YouTube video link inside free text. */
export function detectMusicLink(text) {
  const re = /(https?:\/\/[^\s<>"']+|spotify:(?:track|album):[A-Za-z0-9]+)/gi;
  let m;
  while ((m = re.exec(String(text || ''))) !== null) {
    const [raw] = splitUrlTrail(m[1]);
    const sm = /^spotify:(track|album):([A-Za-z0-9]+)$/i.exec(raw);
    if (sm) return { provider: 'spotify', kind: sm[1].toLowerCase(), id: sm[2],
      url: `https://open.spotify.com/${sm[1].toLowerCase()}/${sm[2]}`, raw };
    let u;
    try { u = new URL(raw); } catch { continue; }
    const host = u.hostname.toLowerCase();
    let ytId = null;
    if (host === 'youtu.be') ytId = u.pathname.split('/').filter(Boolean)[0] || null;
    else if (YOUTUBE_HOSTS.has(host)) {
      if (u.pathname === '/watch') ytId = u.searchParams.get('v');
      else ytId = /^\/(?:shorts|live|embed)\/([A-Za-z0-9_-]+)/.exec(u.pathname)?.[1] || null;
    }
    if (ytId) return { provider: 'youtube', kind: 'video', id: ytId,
      url: `https://www.youtube.com/watch?v=${ytId}`, raw };
    if (host === 'open.spotify.com') {
      const pm = /^\/(?:intl-[a-z]{2}\/)?(track|album)\/([A-Za-z0-9]+)/i.exec(u.pathname);
      if (pm) return { provider: 'spotify', kind: pm[1].toLowerCase(), id: pm[2],
        url: `https://open.spotify.com/${pm[1].toLowerCase()}/${pm[2]}`, raw };
    }
  }
  return null;
}

export function musicLinkOembedUrl(link) {
  return link.provider === 'youtube'
    ? `https://www.youtube.com/oembed?url=${encodeURIComponent(link.url)}&format=json`
    : `https://open.spotify.com/oembed?url=${encodeURIComponent(link.url)}`;
}

const decodeHtmlEntities = (s) => String(s || '')
  .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
  .replace(/&middot;/gi, '·').replace(/&bull;/gi, '•').replace(/&nbsp;/gi, ' ')
  .replace(/&quot;/gi, '"').replace(/&apos;|&#39;/gi, "'")
  .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&amp;/gi, '&');

/** Artist from Spotify page metadata; '' when no known pattern matches. */
export function parseSpotifyArtistFromHtml(html) {
  const text = String(html || '');
  if (!text) return '';
  const metas = {};
  for (const tag of text.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = {};
    for (const am of tag[0].matchAll(/([a-zA-Z:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      attrs[am[1].toLowerCase()] = am[2] != null ? am[2] : am[3];
    }
    const key = (attrs.property || attrs.name || '').toLowerCase();
    if (key && attrs.content != null && metas[key] == null) metas[key] = attrs.content;
  }
  const cleanArtist = (a) => {
    a = decodeHtmlEntities(a).replace(/\s+/g, ' ').trim();
    return (!a || a.length > 120 || /^listen to\b/i.test(a)) ? '' : a;
  };
  if (metas['music:musician_description']) {
    const musician = cleanArtist(metas['music:musician_description']);
    if (musician) return musician;
  }
  for (const key of ['description', 'og:description', 'twitter:description']) {
    if (!metas[key]) continue;
    const desc = decodeHtmlEntities(metas[key]).replace(/\s+/g, ' ').trim();
    const m = /^(?:listen to .+? on spotify\.\s*)?(.+?)\s*[·•|]\s*(?:song|album|single|ep)\s*[·•|]\s*\d{4}\b/i.exec(desc);
    if (m) {
      const artist = cleanArtist(m[1].split(/\s*[·•|]\s*/)[0]);
      if (artist) return artist;
    }
  }
  const titleTexts = [metas['og:title'], metas['twitter:title'],
    /<title[^>]*>([^<]*)<\/title>/i.exec(text)?.[1]].filter(Boolean);
  for (const t of titleTexts) {
    const tm = /\s-\s(?:song and lyrics|song, lyrics, and music video|album|single|ep) by\s+(.+?)(?:\s*\|\s*spotify)?$/i
      .exec(decodeHtmlEntities(t).replace(/\s+/g, ' ').trim());
    if (tm) {
      const artist = cleanArtist(tm[1]);
      if (artist) return artist;
    }
  }
  return '';
}

async function fetchLinkResource(url, fetchImpl, timeoutMs) {
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') throw new Error('fetch is not available');
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await doFetch(url, { method: 'GET', signal: controller?.signal });
  } finally { if (timer) clearTimeout(timer); }
}

export function musicLinkMetaLine(meta) {
  if (!meta) return '';
  const who = meta.artist ? ` — ${meta.artist}` : '';
  if (meta.provider === 'youtube') return `Link read (YouTube): ${meta.title}${who}${meta.artist ? ' (channel)' : ''}.`;
  return `Link read (Spotify): ${meta.title}${who}${meta.kind === 'album' ? ' (album)' : ''}.`;
}

/** Resolve link metadata without ever blocking generation.
 *  Returns {link, meta, status, request, displayRequest, note}; on failure
 *  request is the user's raw text and note explains honestly. */
export async function resolveMusicLink(text, { fetchImpl, timeoutMs = 12000 } = {}) {
  const rawText = String(text || '');
  const displayRequest = cleanRequestForDisplay(rawText);
  const link = detectMusicLink(rawText);
  if (!link) return { link: null, meta: null, status: 'none', request: rawText, displayRequest, note: '' };
  const label = link.provider === 'youtube' ? 'YouTube' : 'Spotify';
  try {
    const res = await fetchLinkResource(musicLinkOembedUrl(link), fetchImpl, timeoutMs);
    if (!res?.ok) throw new Error(`oEmbed ${res?.status || 'failed'}`);
    let data = null;
    if (typeof res.json === 'function') data = await res.json().catch(() => null);
    if (!data && typeof res.text === 'function') {
      try { data = JSON.parse(await res.text()); } catch { data = null; }
    }
    const title = String(data?.title || '').trim();
    if (!title) throw new Error('oEmbed returned no title');
    let artist = String(data?.author_name || '').trim();
    let artistNote = '';
    if (link.provider === 'spotify' && !artist) {
      try {
        const page = await fetchLinkResource(link.url, fetchImpl, timeoutMs);
        if (page?.ok && typeof page.text === 'function') artist = parseSpotifyArtistFromHtml(await page.text());
      } catch { artist = ''; }
      if (!artist) artistNote = ' The Spotify title was read, but the artist name could not be read from oEmbed or the Spotify page (likely CORS); the artist is never invented, so type it in the same field if needed.';
    }
    const meta = { provider: link.provider, kind: link.kind, url: link.url, title, artist };
    const note = musicLinkMetaLine(meta) + artistNote;
    return { link, meta, status: 'ok', displayRequest, note,
      request: `${displayRequest.trim()}\n${musicLinkMetaLine(meta)}${artistNote}` };
  } catch {
    const note = `A ${label} link was detected, but its title/artist metadata could not be read from this browser (likely CORS, network, or a non-public link). Generation still runs with your request as written; title and artist are never invented. Type the artist and title in the same field if needed.`;
    return { link, meta: null, status: 'failed', request: rawText, displayRequest, note };
  }
}

// ---------------------------------------------------------------- candidates
// Algorithm identity: Hompero data/library.json and Ampero Sketch alg_db.json
// share the same numeric code and category index (verified 2026-12-19 on all
// 603 named algorithms; parameter ids are taken from Hompero by name, since
// 11 algorithms list parameters in a different order in the two databases).
const FAVORITES = { 'Custom Gate': 30, 'Green Drive': 24, 'Marshell 800': 22, 'Marshell SLP': 20, 'Marshell JTM45': 18, 'Black Twin': 20,
  'Soloist 100 Crunch': 18, 'Fryman B': 16, 'UK Vintage 4x12': 20, 'Voxy Green 2x12': 16, 'Guitar EQ 1': 18, 'Para EQ': 16,
  'Analog Delay M': 18, 'Tape Delay': 16, 'Ping-Pong': 14, '140 Plate HQ': 18, 'Small Plate': 16, 'Concert': 14, 'Aozora Chorus': 14, 'Volume': 10 };
const SYNONYMS = [
  [['petrucci', 'dream theater', 'mesa', 'mark'], ['soloist', 'fryman', 'recto', 'mark']],
  [['marshall', 'plexi', 'jcm', 'jmp', 'brit'], ['marshell', 'plexi', 'brit']],
  [['fender', 'twin', 'deluxe', 'clean'], ['twin', 'deluxe', 'tweed', 'black']],
  [['vox', 'ac30', 'chime'], ['voxy', 'ac']],
  [['metal', 'thrash', 'djent', 'heavy', 'shred'], ['hi gain', 'metal', 'recto', 'diezel', 'engl']],
  [['blues', 'srv', 'texas'], ['tweed', 'marshell', 'green']],
  [['chorus'], ['chorus', 'aozora']], [['delay', 'echo'], ['delay', 'tape', 'analog']],
  [['reverb', 'plate', 'hall'], ['plate', 'concert', 'hall']],
  [['wah'], ['wah']], [['compressor', 'sustain'], ['comprosso', 'comparoma', 'squeezer']],
  [['gate', 'noise'], ['gate']], [['eq', 'equalizer'], ['eq']],
];

export function libraryEntries(db = getLibrary()) {
  return Object.entries(db.algs)
    .filter(([, a]) => db.categories[a.c] && !['CLONE', 'NAM', 'FX SND', 'FX RTN', 'FX LOOP'].includes(db.categories[a.c]))
    .map(([code, a]) => ({ code: +code, name: a.n, group: a.g ?? '', category: db.categories[a.c], categoryIndex: a.c,
      params: a.p.map((p) => ({ id: p.i, name: p.n, min: p.min, max: p.max, step: p.s, def: p.d, options: p.o })) }));
}

/** About 67 compact candidates, scored against the request (Ampero Sketch quotas). */
export function candidatesFor(requestText, db = getLibrary()) {
  const request = String(requestText || '').toLowerCase();
  const tokens = request.split(/[^a-z0-9+]+/).filter((t) => t.length >= 3);
  const expansions = SYNONYMS.filter(([keys]) => keys.some((k) => request.includes(k))).flatMap(([, terms]) => terms);
  const wantsBass = request.includes('bass') && !request.includes('bassman');
  const wantsAcoustic = /acoustic|akustik/.test(request);
  const metal = /metal|thrash|djent|high gain|hi gain|heavy|shred/.test(request);
  const clean = /clean|funk|jazz|country|akustik|acoustic/.test(request) && !metal;
  const quotas = { DYN: 6, WAH: request.includes('wah') ? 4 : 1, FREQ: wantsAcoustic ? 4 : 1, DRV: 10, AMP: 14, CAB: 10, EQ: 4, MOD: 8, DLY: 7, RVB: 6 };
  const all = libraryEntries(db), out = [];
  for (const cat of Object.keys(quotas)) {
    const scored = all.filter((a) => a.category === cat).map((a, idx) => {
      const name = a.name.toLowerCase(), group = a.group.toLowerCase();
      let score = FAVORITES[a.name] || 0;
      for (const term of expansions) score += name.includes(term) ? 18 : group.includes(term) ? 11 : 0;
      for (const t of tokens) score += name.includes(t) ? 7 : group.includes(t) ? 4 : 0;
      if (cat === 'AMP') {
        if (metal) score += /hi gain/.test(group) ? 13 : /clean/.test(group) ? -7 : 4;
        else if (clean) score += /clean/.test(group) ? 13 : /hi gain/.test(group) ? -7 : 0;
        else if (/drive|crunch/.test(group)) score += 6;
      }
      if (!wantsBass && (name.includes('bass') || group.includes('bass'))) score -= 10;
      if (!wantsAcoustic && group.includes('acoustic')) score -= 8;
      return { ...a, score, idx };
    }).sort((x, y) => y.score - x.score || x.idx - y.idx);
    out.push(...scored.slice(0, quotas[cat]));
  }
  return out;
}

// ---------------------------------------------------------------- tolerant JSON
const fixOutsideStrings = (s, fn) => {
  let out = '', inStr = false, esc = false;
  for (const ch of s) {
    if (inStr) { out += ch; if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; }
    else if (ch === '"') { inStr = true; out += ch; }
    else out += fn(ch, out);
  }
  return out;
};
/** Recovers JSON from model text: fences, prose around it, trailing commas,
 *  single quotes, truncated output. Returns the parsed value or null. */
export function extractJson(text) {
  let t = String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/```[a-z]*/gi, '').trim();
  const start = Math.min(...['{', '['].map((c) => { const i = t.indexOf(c); return i < 0 ? Infinity : i; }));
  if (!Number.isFinite(start)) return null;
  t = t.slice(start);
  // cut prose after the balanced JSON value
  { let depth = 0, inStr = false, esc = false;
    for (let i = 0; i < t.length; i++) {
      const ch = t[i];
      if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"' || ch === "'") inStr = false; }
      else if (ch === '"' || ch === "'") inStr = true;
      else if (ch === '{' || ch === '[') depth++;
      else if ((ch === '}' || ch === ']') && --depth === 0) { t = t.slice(0, i + 1); break; }
    } }
  const tries = [t];
  tries.push(fixOutsideStrings(t, (ch, out) => (ch === "'" ? '"' : ch)).replace(/,\s*([}\]])/g, '$1'));
  // close truncated JSON: drop a dangling partial token, then balance brackets
  let cut = tries[1].replace(/,\s*"[^"]*"?\s*:?\s*[^,{}\[\]]*$/, '').replace(/:\s*$/, ': null');
  const stack = []; let inStr = false, esc = false;
  for (const ch of cut) {
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; }
    else if (ch === '"') inStr = true;
    else if (ch === '{' || ch === '[') stack.push(ch);
    else if (ch === '}' || ch === ']') stack.pop();
  }
  if (inStr) cut += '"';
  while (stack.length) cut += stack.pop() === '{' ? '}' : ']';
  tries.push(cut, cut.replace(/,\s*([}\]])/g, '$1'));
  for (const s of tries) { try { return JSON.parse(s); } catch { /* next */ } }
  return null;
}
const num = (v, fb) => { const n = typeof v === 'string' ? parseFloat(v.replace(',', '.')) : Number(v); return Number.isFinite(n) ? n : fb; };
const clamp = (v, lo, hi, fb) => Math.min(hi, Math.max(lo, num(v, fb)));

// ---------------------------------------------------------------- plan handling
export function dspOf(block) {
  const name = block.name.toLowerCase();
  if (block.category === 'AMP') return 18;
  if (block.category === 'PRE AMP') return 12;
  if (block.category === 'CAB' || block.category === 'IR') return 6;
  if (block.category === 'DRV') return 13;
  if (block.category === 'DYN') return 4;
  if (block.category === 'EQ') return 3;
  if (block.category === 'MOD') return /stereolizer|expander|freeze|feedback/.test(name) ? 12 : 8;
  if (block.category === 'DLY') return /dual|ping|multitap|infidelay/.test(name) ? 14 : 10;
  if (block.category === 'RVB') return /shimmer|cloud|velvet|140|large plate|arena/.test(name) ? 22 : 16;
  if (block.category === 'WAH') return 5;
  if (block.category === 'VOL') return 1;
  if (block.category === 'FREQ') return /pitch|harmony|detune|octa/.test(name) ? 18 : 5;
  return 6;
}
export const dspEstimate = (blocks) => blocks.reduce((s, b) => s + dspOf(b), 0);

function resolveBlock(raw, candidates) {
  const text = String(raw?.block || (raw?.category && raw?.name ? `${raw.category}/${raw.name}` : raw?.name || '')).trim();
  const [catPart, ...rest] = text.split('/');
  const cat = (rest.length ? catPart : '').trim().toUpperCase();
  const name = (rest.length ? rest.join('/') : text).trim();
  if (/^(CLONE|NAM)\b/i.test(text)) return { skipped: text };
  const pool = candidates.length ? candidates : libraryEntries();
  const hit = pool.find((a) => a.name.toLowerCase() === name.toLowerCase() && (!cat || a.category === cat))
    || pool.find((a) => a.name.toLowerCase() === name.toLowerCase());
  return hit ? { entry: hit } : { unknown: text };
}

/** Deterministic auto-fixes (Ampero Sketch v1.16.4 rules, serial routing):
 *  duplicate slot/category-amp/cab removed, cab moved after amp, signal order
 *  restored, positions made contiguous, DSP over budget drops optional
 *  MOD/DLY/RVB first. Returns {blocks, notes, errors}. */
export function autoFixBlocks(rawBlocks, candidates) {
  const notes = [], errors = [];
  let blocks = [];
  for (const raw of rawBlocks || []) {
    const r = resolveBlock(raw, candidates);
    if (r.skipped) { notes.push(`Block ${r.skipped} skipped: a clone/NAM capture cannot be loaded over live edit in this build; load it manually from the NAM & IR menu or the clone slot on the pedal.`); continue; }
    if (r.unknown) { errors.push(`Unknown block: "${r.unknown}"`); continue; }
    blocks.push({ ...r.entry, slot: String(raw.slot || '').toUpperCase(), enabled: raw.enabled !== false && raw.on !== false, values: {} });
  }
  const seenSlot = new Set();
  blocks = blocks.filter((b) => { if (b.slot && seenSlot.has(b.slot)) { notes.push(`Duplicate slot ${b.slot}; ${b.category}/${b.name} removed.`); return false; } seenSlot.add(b.slot); return true; });
  for (const [cats, label] of [[['AMP', 'PRE AMP'], 'amp'], [['CAB', 'IR'], 'cab']]) {
    let kept = false;
    blocks = blocks.filter((b) => { if (!cats.includes(b.category)) return true; if (kept) { notes.push(`Second ${label} ${b.category}/${b.name} removed (one serial path needs only one ${label}).`); return false; } kept = true; return true; });
  }
  const before = blocks.map((b) => b.name).join('|');
  blocks.sort((a, b) => (RANK[a.category] ?? 9) - (RANK[b.category] ?? 9));
  if (blocks.map((b) => b.name).join('|') !== before) notes.push('Block order tidied to follow the signal path (gate/drive, amp, cab, EQ, mod, delay, reverb); a cab placed before the amp was moved after it.');
  while (dspEstimate(blocks) > 85) {
    const i = blocks.map((b, j) => [b, j]).reverse().find(([b]) => ['MOD', 'DLY', 'RVB'].includes(b.category))?.[1];
    if (i === undefined) break;
    notes.push(`Estimated DSP over 85%; optional block ${blocks[i].category}/${blocks[i].name} removed.`);
    blocks.splice(i, 1);
  }
  blocks = blocks.slice(0, 12).map((b, i) => ({ ...b, pos: i, slot: SLOT_IDS[i] }));
  if (!blocks.some((b) => ['AMP', 'PRE AMP'].includes(b.category))) errors.push('No AMP/PRE AMP block.');
  if (!blocks.some((b) => ['CAB', 'IR'].includes(b.category))) errors.push('No CAB/IR block.');
  return { blocks, notes, errors };
}

export function normalizePlan(raw, candidates) {
  const obj = Array.isArray(raw) ? { blocks: raw } : (raw?.preset || raw?.plan || raw || {});
  const rawBlocks = obj.blocks || obj.chain || obj.slots || [];
  const { blocks, notes, errors } = autoFixBlocks(Array.isArray(rawBlocks) ? rawBlocks : Object.entries(rawBlocks).map(([slot, block]) => ({ slot, block })), candidates);
  const assumptions = String(obj.assumptions || obj.reason || obj.notes || '').trim().slice(0, 600);
  const plan = { name: String(obj.name || 'AI Preset').slice(0, 16), tempo: clamp(obj.tempo, 40, 240, 120), master: clamp(obj.master ?? obj.volume, 0, 100, 80),
    blocks, notes: assumptions ? [`AI assumptions: ${assumptions}`, ...notes] : notes, errors, dsp: dspEstimate(blocks), assumptions };
  if (obj.scenes) plan.scenes = normalizeSceneDiffs(obj.scenes, plan);
  return plan;
}

/** Stage 2 values onto a plan. Unknown parameters dropped, values clamped to
 *  the Hompero library ranges, missing values keep factory defaults. */
export function applyParams(plan, raw) {
  const notes = [...plan.notes];
  const obj = (raw && (raw.params || raw.parameters)) || raw || {};
  const bySlot = {};
  const put = (slot, name, value) => {
    const key = String(slot || '').toUpperCase();
    if (!bySlot[key]) bySlot[key] = {};
    bySlot[key][name] = value;
  };
  if (Array.isArray(obj)) {
    for (const e of obj) {
      if (!e || typeof e !== 'object') continue;
      const vals = e.params || e.values || {};
      for (const name of Object.keys(vals)) put(e.slot || e.position, name, vals[name]);
    }
  } else {
    for (const slot of Object.keys(obj)) {
      const vals = obj[slot];
      if (Array.isArray(vals)) {
        for (const e of vals) if (e && e.name !== undefined) put(slot, e.name, e.value);
      } else if (vals && typeof vals === 'object') {
        for (const name of Object.keys(vals)) {
          const v = vals[name];
          put(slot, name, v && typeof v === 'object' && 'value' in v ? v.value : v);
        }
      }
    }
  }
  for (const b of plan.blocks) {
    const vals = bySlot[b.slot] || {};
    for (const name of Object.keys(vals)) {
      const p = b.params.find((q) => q.name.toLowerCase() === String(name).toLowerCase())
        || b.params.find((q) => q.name.toLowerCase().replace(/[^a-z0-9]/g, '') === String(name).toLowerCase().replace(/[^a-z0-9]/g, ''));
      if (!p) { notes.push(`Unknown parameter ${b.slot}.${name} removed.`); continue; }
      b.values = { ...b.values, [p.name]: clamp(vals[name], p.min, p.max, p.def) };
    }
  }
  const out = { ...plan, notes };
  const rawScenes = raw?.scenes || raw?.params?.scenes;
  if (rawScenes) out.scenes = normalizeSceneDiffs(rawScenes, out);
  return out;
}

// ---------------------------------------------------------------- prompts
export function briefText(brief = {}) {
  const rows = [['Song section', brief.section], ['Guitar role', brief.role], ['Guitar/pickup', brief.guitar], ['Gain character', brief.gain],
    ['Must-have effects', brief.mustHave], ['Must-not effects', brief.mustNot], ['Ambience level', brief.ambience], ['Catatan', brief.notes]]
    .filter(([, v]) => String(v || '').trim());
  return rows.length ? `\nTone brief (patuhi ini):\n${rows.map(([k, v]) => `- ${k}: ${v}`).join('\n')}` : '';
}
export function stage1Prompt(request, brief, candidates) {
  const lines = candidates.map((c, i) => (i && candidates[i - 1].category === c.category ? '' : `${c.category}:\n`) + `- ${c.category}/${c.name}${c.group ? ` (${c.group})` : ''}`).join('\n');
  return `Build one Hotone Ampero II Stage preset (serial routing) for this request:\n${request}${briefText(brief)}\n\nRULES:\n- Choose 5-9 blocks ONLY from the candidate list. Copy "CATEGORY/Name" EXACTLY. Never invent a name.\n- Exactly one AMP (or PRE AMP) and exactly one CAB or IR. No CLONE or NAM blocks in this build.\n- Signal order: gate/compressor, wah, drive, amp, cab, EQ, modulation, delay, reverb.\n- If you do not know the song, say so in "assumptions" and build from the described style; never invent signature effects.\n- Output ONLY JSON, no markdown:\n{"name":"short name","tempo":120,"master":80,"assumptions":"...","blocks":[{"slot":"A1","block":"DYN/Custom Gate","enabled":true}]}\n\nCANDIDATES:\n${lines}`;
}
export function stage2Prompt(request, brief, plan) {
  const lines = plan.blocks.map((b) => `${b.slot} ${b.category}/${b.name}: ` +
    b.params.map((p) => `${p.name}=${p.def}${p.min === 0 && p.max === 100 ? '' : ` (${p.min}..${p.max}${p.options ? `, options ${p.options.join('|')}` : ''})`}`).join(', ')).join('\n');
  return `Set parameter values for this Ampero II Stage preset.\nRequest: ${request}${briefText(brief)}\nBlocks already chosen (do not change them):\n${lines}\n\nRULES:\n- Output ONLY JSON: {"params":{"A1":{"Threshold":35}}}\n- Parameter names EXACTLY as listed, values inside the ranges shown (0..100 unless a range is given). Set only parameters that matter; omitted ones keep factory defaults.\n- Gain staging: amp Gain and drive level together must match the requested gain character, not both maxed.${sceneDiffWanted(request, brief) ? `
- The brief asks for different song sections. Add "scenes": up to 5 entries, scene 1 is the base above; scenes 2-5 list ONLY differences from scene 1: {"scenes":[{"name":"Verse"},{"name":"Chorus","blocks":{"A2":{"enabled":true,"params":{"Gain":70}}},"master":85}]}. Scene names max 8 characters. Only bypass, parameter, master and tempo may differ; blocks are shared.` : ''}`;
}

// ---------------------------------------------------------------- providers
const SYSTEM = 'You are a guitar tone expert for the Hotone Ampero II Stage. Output only the requested JSON, using exact algorithm names from the candidate list.';
function providerError(provider, status, serverMsg, model) {
  const label = PROVIDERS[provider].label;
  const clean = String(serverMsg || '').slice(0, 220);
  if (status === 401 || status === 403) return new Error(`API key rejected by ${label} (${status}). Check the key is still active, then paste it again. ${clean}`);
  if (status === 402) return new Error(`Not enough ${label} credit/balance (402). Top up first or choose a free model. ${clean}`);
  if (status === 404) return new Error(`Model ${model} not found at ${label} (404). Check the model name exactly. ${clean}`);
  if (status === 429) return new Error(`${label} quota hit the rate limit (429). Wait a moment and try again, or switch provider/model. ${clean}`);
  if (status >= 500) return new Error(`The ${label} server is having trouble (${status}). Try again in a little while. ${clean}`);
  return new Error(`${label} rejected the request (${status}). ${clean}`);
}
export async function callProvider(provider, key, model, prompt, { maxTokens = 4000, fetchImpl = fetch, timeoutMs = 190000, beforeCall, onUsage } = {}) {
  if (beforeCall) beforeCall();
  const label = PROVIDERS[provider].label;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let res;
  try {
    if (provider === 'gemini') {
      res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST', signal: ctl.signal, headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ systemInstruction: { parts: [{ text: SYSTEM }] }, contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.45, maxOutputTokens: maxTokens } }) });
    } else {
      const payload = { model, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: prompt }], temperature: 0.45, max_tokens: maxTokens, stream: false };
      if (provider === 'openrouter') payload.reasoning = { effort: 'none', exclude: true };
      if (provider === 'groq') payload.reasoning_effort = 'low';
      res = await fetchImpl(PROVIDERS[provider].endpoint, { method: 'POST', signal: ctl.signal,
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    }
  } catch (e) {
    if (e?.name === 'AbortError') throw new Error(`${label} did not reply within ${Math.round(timeoutMs / 1000)} seconds (timeout). Try a faster model or another provider.`);
    throw new Error(`Could not reach ${label} from this browser. This is a browser limit, most likely CORS or network (${PROVIDERS[provider].cors}) Try OpenRouter, or generate in Ampero Sketch and apply it manually.`);
  } finally { clearTimeout(timer); }
  const data = await res.json().catch(() => null);
  const serverMsg = String(data?.error?.message || data?.error || '').split(key).join('[key]');
  if (!res.ok || data?.error) throw providerError(provider, res.ok ? (parseInt(data.error.code, 10) || 500) : res.status, serverMsg, model);
  const content = provider === 'gemini'
    ? (data?.candidates?.[0]?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('')
    : (typeof data?.choices?.[0]?.message?.content === 'string' ? data.choices[0].message.content
      : (data?.choices?.[0]?.message?.content || []).map((p) => p.text || '').join(''));
  if (onUsage && data?.usageMetadata) onUsage({ promptTokens: num(data.usageMetadata.promptTokenCount, 0),
    outputTokens: num(data.usageMetadata.candidatesTokenCount, 0), totalTokens: num(data.usageMetadata.totalTokenCount, 0) }, model);
  if (!String(content).trim()) throw new Error(`${label} replied empty for model ${model}. Try again or switch model.`);
  return content;
}

/** Two-stage generation with one repair round for stage 1. Stage 2 garbage
 *  still yields the stage 1 plan with factory defaults plus an honest note. */
export async function generatePreset({ provider, key, model, request, brief, onStatus = () => {}, fetchImpl, extraContext = '', beforeCall, onUsage }) {
  const fullRequest = extraContext ? `${request}\n${extraContext}` : request;
  const candidates = candidatesFor(`${fullRequest} ${briefText(brief)}`);
  onStatus(`Stage 1: ${PROVIDERS[provider].label} is choosing blocks…`);
  let text = await callProvider(provider, key, model, stage1Prompt(fullRequest, brief, candidates), { maxTokens: 4000, fetchImpl, beforeCall, onUsage });
  let plan = normalizePlan(extractJson(text), candidates);
  if (plan.errors.length) {
    onStatus('Stage 1 needs fixing; asking the model to revise…');
    text = await callProvider(provider, key, model,
      `${stage1Prompt(fullRequest, brief, candidates)}\n\nYour previous answer was:\n${text.slice(0, 3000)}\nProblems: ${plan.errors.join(' ')}\nFix them and output ONLY the corrected JSON.`,
      { maxTokens: 4000, fetchImpl, beforeCall, onUsage });
    plan = normalizePlan(extractJson(text), candidates);
    if (plan.errors.length) throw new Error(`The AI result is still not valid after one repair round: ${plan.errors.join(' ')} Generate again or switch model.`);
  }
  onStatus('Stage 2: filling in parameters…');
  try {
    const t2 = await callProvider(provider, key, model, stage2Prompt(fullRequest, brief, plan), { maxTokens: 3000, fetchImpl, beforeCall, onUsage });
    const parsed = extractJson(t2);
    if (!parsed) plan = { ...plan, notes: [...plan.notes, 'The stage 2 reply could not be read as JSON; the preset was built from the stage 1 plan with factory default parameters.'] };
    else plan = applyParams(plan, parsed);
  } catch (e) {
    plan = { ...plan, notes: [...plan.notes, `Stage 2 failed (${e.message}); the preset was built from the stage 1 plan with factory default parameters.`] };
  }
  return { ...plan, provider, model, request };
}

// ---------------------------------------------------------------- apply path
/** Converts a generated preset into Hompero editor operations. Pure: returns
 *  the operation list; applyPresetToEditor executes it on a PatchEditor /
 *  LiveEditor. Only Hompero's existing live messages are ever produced. */
export function presetToOps(preset, scene = 0) {
  const ops = [{ op: 'route', type: 'Serial' }];
  for (let pos = 0; pos < 12; pos++) {
    const b = preset.blocks.find((x) => x.pos === pos);
    if (!b) { ops.push({ op: 'remove', pos }); continue; }
    ops.push({ op: 'effect', pos, code: b.code, category: b.categoryIndex, name: b.name });
    for (const [name, value] of Object.entries(b.values || {})) ops.push({ op: 'param', pos, name, value, scene });
    ops.push({ op: 'power', pos, on: b.enabled !== false, scene });
  }
  ops.push({ op: 'volume', value: preset.master, scene }, { op: 'tempo', value: preset.tempo, scene });
  for (const [i, sc] of (preset.scenes || []).entries()) if (sc?.name) ops.push({ op: 'sceneName', scene: i, name: sc.name });
  ops.push(...sceneDiffToOps(preset, scene));
  return ops;
}
export function applyPresetToEditor(editor, preset, scene = 0) {
  const notes = [...(preset.notes || [])];
  editor.route('Serial');
  for (let pos = 0; pos < 12; pos++) {
    const b = preset.blocks.find((x) => x.pos === pos);
    if (!b) { editor.remove(pos); continue; }
    const fx = effect(b.code);
    if (!fx) { notes.push(`Block ${b.category}/${b.name} is not in the Hompero library; skipped.`); editor.remove(pos); continue; }
    editor.effect(pos, b.code, b.categoryIndex, fx.params);
    for (const [name, value] of Object.entries(b.values || {})) {
      const p = fx.params.find((q) => q.name === name);
      if (p) editor.param([scene], pos, p.id, clamp(value, p.min, p.max, p.def));
    }
    editor.power([scene], pos, b.enabled !== false);
  }
  editor.volume([scene], preset.master);
  editor.tempo([scene], preset.tempo);
  (preset.scenes || []).forEach((sc, i) => { if (sc?.name && editor.sceneName) editor.sceneName(i, sc.name.slice(0, 7)); });
  notes.push(...applySceneDiffToEditor(editor, preset, scene));
  if (scene !== 0) notes.push(`Preset applied to scene ${scene + 1}, the scene that is playing; the other scenes follow this scene's values until changed themselves. For the cleanest result, apply from Scene 1.`);
  return notes;
}
export function presetSummary(preset) {
  const chain = preset.blocks.map((b) => `${b.slot} ${b.category}/${b.name}${b.enabled === false ? ' (off)' : ''}`).join(' → ');
  const scenes = (preset.scenes || []).map((sc, i) => sc && (sc.name || Object.keys(sc.blocks || {}).length)
    ? `Scene ${i + 1}${sc.name ? ` ${sc.name}` : ''}: ${Object.entries(sc.blocks || {}).map(([slot, d]) =>
      `${slot}${d.enabled != null ? (d.enabled ? ' on' : ' off') : ''}${Object.entries(d.params || {}).map(([k, v]) => ` ${k}=${v}`).join('')}`).join('; ') || 'same as Scene 1'}`
    : null).filter(Boolean);
  return `${preset.name} · tempo ${preset.tempo} · master ${preset.master} · estimasi DSP ${preset.dsp}%\n${chain}${scenes.length ? `\n${scenes.join('\n')}` : ''}`;
}


// ---------------------------------------------------------------- scene diffs
/** True when request/brief asks for different song sections (Ampero Sketch
 *  rule: only then may generation propose scene differences). */
export function sceneDiffWanted(request, brief = {}) {
  const t = `${request || ''} ${brief.section || ''} ${brief.notes || ''}`.toLowerCase();
  return /full song|seluruh lagu|semua bagian|verse.*chorus|chorus.*verse|intro.*chorus|bagian.*berbeda|scene [1-5]|per scene|tiap bagian|antar bagian/.test(t)
    || /[,/+]/.test(String(brief.section || '')) && /(verse|chorus|intro|bridge|solo|outro)/.test(String(brief.section || '').toLowerCase());
}
const sceneParam = (block, name) => block?.params.find((q) => q.name.toLowerCase() === String(name).toLowerCase())
  || block?.params.find((q) => q.name.toLowerCase().replace(/[^a-z0-9]/g, '') === String(name).toLowerCase().replace(/[^a-z0-9]/g, ''));
/** Normalizes scene differences (array or {scene2:{...}} object, text lines
 *  already parsed) against a plan: names max 8 chars, unknown slots/params
 *  dropped, values clamped. Scene 1 entry is name-only (it is the base). */
export function normalizeSceneDiffs(raw, plan) {
  const list = Array.isArray(raw) ? raw : Object.entries(raw || {})
    .sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => ({ ...(v || {}), _n: parseInt(String(k).replace(/\D/g, ''), 10) }));
  const out = [];
  for (const entry of list.slice(0, 5)) {
    if (!entry || typeof entry !== 'object') { out.push(null); continue; }
    const idx = Number.isInteger(entry._n) && entry._n >= 1 && entry._n <= 5 ? entry._n - 1 : out.length;
    while (out.length < idx) out.push(null);
    const sc = { name: String(entry.name || '').replace(/[^\x20-\x7e]/g, '').trim().slice(0, 8), blocks: {} };
    if (entry.master != null) sc.master = clamp(entry.master, 0, 100, plan.master);
    if (entry.volume != null) sc.master = clamp(entry.volume, 0, 100, plan.master);
    if (entry.tempo != null) sc.tempo = clamp(entry.tempo, 40, 240, plan.tempo);
    if (idx > 0) {
      const rawBlocks = entry.blocks || entry.diffs || {};
      const entries = Array.isArray(rawBlocks) ? rawBlocks.map((b) => [b.slot, b]) : Object.entries(rawBlocks);
      for (const [slotRaw, d] of entries) {
        const slot = String(slotRaw || '').toUpperCase();
        const block = plan.blocks.find((b) => b.slot === slot);
        if (!block || !d || typeof d !== 'object') continue;
        const diff = { params: {} };
        if (d.enabled != null) diff.enabled = d.enabled !== false;
        else if (d.on != null) diff.enabled = d.on !== false;
        const params = d.params || d.values || Object.fromEntries(Object.entries(d).filter(([k]) => !['enabled', 'on', 'slot'].includes(k)));
        for (const [name, value] of Object.entries(params || {})) {
          const p = sceneParam(block, name);
          if (p) diff.params[p.name] = clamp(value?.value ?? value, p.min, p.max, p.def);
        }
        if (diff.enabled != null || Object.keys(diff.params).length) sc.blocks[slot] = diff;
      }
    }
    out[idx] = (sc.name || Object.keys(sc.blocks).length || sc.master != null || sc.tempo != null) ? sc : null;
  }
  while (out.length && !out[out.length - 1]) out.pop();
  return out;
}
/** Parses AmperoSketch text scene lines: scene2name: Chorus /
 *  scene2: A3 on; A2.Gain=70 (differences from Scene 1 only). */
export function parseSceneLines(lines, plan) {
  const raw = [];
  for (const { key, value } of lines || []) {
    const m = /^scene([1-5])(name)?$/.exec(key);
    if (!m) continue;
    const i = +m[1] - 1;
    raw[i] = raw[i] || { blocks: {} };
    if (m[2]) { raw[i].name = value; continue; }
    for (const part of String(value).split(';').map((x) => x.trim()).filter(Boolean)) {
      let mm = /^([AB][1-6])\s+(on|off)$/i.exec(part);
      if (mm) { const slot = mm[1].toUpperCase(); raw[i].blocks[slot] = { ...(raw[i].blocks[slot] || {}), enabled: mm[2].toLowerCase() === 'on', params: raw[i].blocks[slot]?.params || {} }; continue; }
      mm = /^([AB][1-6])\.([^=]+)=(-?[\d.,]+)$/i.exec(part);
      if (mm) { const slot = mm[1].toUpperCase(); raw[i].blocks[slot] = raw[i].blocks[slot] || { params: {} };
        raw[i].blocks[slot].params = { ...(raw[i].blocks[slot].params || {}), [mm[2].trim()]: parseFloat(mm[3].replace(',', '.')) }; }
    }
  }
  return normalizeSceneDiffs(raw, plan);
}
export function sceneDiffToOps(preset, scene = 0) {
  const sc = (preset.scenes || [])[scene];
  if (!sc || scene === 0) return [];
  const ops = [];
  for (const [slot, d] of Object.entries(sc.blocks || {})) {
    const block = preset.blocks.find((b) => b.slot === slot);
    if (!block) continue;
    for (const [name, value] of Object.entries(d.params || {})) ops.push({ op: 'param', pos: block.pos, name, value, scene });
    if (d.enabled != null) ops.push({ op: 'power', pos: block.pos, on: d.enabled, scene });
  }
  if (sc.master != null) ops.push({ op: 'volume', value: sc.master, scene });
  if (sc.tempo != null) ops.push({ op: 'tempo', value: sc.tempo, scene });
  return ops;
}
/** Applies only the difference of one scene. Hompero live messages can change
 *  param/power/volume/tempo only in the scene that is playing (live.js
 *  LiveEditor.#here), while scene names can be written for any scene. So each
 *  scene difference is applied while that scene is active; no unknown SysEx. */
export function applySceneDiffToEditor(editor, preset, scene = 0) {
  const notes = [];
  const sc = (preset.scenes || [])[scene];
  if (!sc) return notes;
  for (const [slot, d] of Object.entries(sc.blocks || {})) {
    const block = preset.blocks.find((b) => b.slot === slot);
    if (!block) continue;
    const fx = effect(block.code);
    for (const [name, value] of Object.entries(d.params || {})) {
      const p = fx?.params.find((q) => q.name === name);
      if (p) editor.param([scene], block.pos, p.id, clamp(value, p.min, p.max, p.def));
    }
    if (d.enabled != null) editor.power([scene], block.pos, d.enabled);
  }
  if (sc.master != null) editor.volume([scene], sc.master);
  if (sc.tempo != null) editor.tempo([scene], sc.tempo);
  const others = (preset.scenes || []).map((x, i) => x && i !== scene && i > 0 && Object.keys(x.blocks || {}).length ? i + 1 : null).filter(Boolean);
  if (others.length) notes.push(`Scene ${others.join(', ')} differences are not applied yet: Hompero live messages can only change parameters/bypass of the scene that is playing. Switch to that scene on the Patch tab, come back to the AI tab, then press "Apply this scene\'s differences". Scene names were written for all scenes (max 7 characters over the Hompero live path).`);
  return notes;
}

// ---------------------------------------------------------------- offline wizard
/** Rule-based preset without API key or internet, ported heuristics from
 *  Ampero Sketch wizardGenerate, adapted to Hompero serial live apply:
 *  no clone/NAM blocks and no non-serial routing (notes say so). */
export function offlineWizard(request, brief = {}, db) {
  const avoid = `${brief.mustNot || ''}`.toLowerCase();
  const text = `${request || ''} ${brief.section || ''} ${brief.role || ''} ${brief.gain || ''} ${brief.mustHave || ''} ${brief.ambience || ''} ${brief.notes || ''}`.toLowerCase();
  const has = (kws) => kws.some((k) => text.includes(k));
  const p = { gainLevel: 0, gain: 20, bass: 50, mid: 50, treble: 55, tempo: 120,
    amp: ['plexi', 'twin'], cab: ['v30', '4x12'], driveKw: ['scream', 'drive'],
    gate: false, comp: false, wah: false, boost: false, drive: false, fuzz: false,
    eq: false, chorus: false, phaser: false, tremolo: false, delay: false, reverb: false,
    delayKw: ['delay'], reverbKw: ['hall'] };
  if (has(['metal', 'thrash', 'death', 'djent', 'high gain', 'distortion', 'heavy'])) Object.assign(p, { gainLevel: 3, gain: 80, gate: true, bass: 65, mid: 40, treble: 65 });
  else if (has(['hard rock', 'rock', 'crunch', 'overdrive', 'grunge', 'punk'])) Object.assign(p, { gainLevel: 2, gain: 60, bass: 55, mid: 55, treble: 60 });
  else if (has(['blues', 'srv', 'edge of breakup', 'clean crunch'])) Object.assign(p, { gainLevel: 1, gain: 35, boost: true, bass: 55, mid: 60 });
  const gainBrief = String(brief.gain || '').toLowerCase();
  if (/high gain/.test(gainBrief)) Object.assign(p, { gainLevel: 3, gain: 80, gate: true });
  else if (/crunch/.test(gainBrief)) Object.assign(p, { gainLevel: 2, gain: 60 });
  else if (/edge/.test(gainBrief)) Object.assign(p, { gainLevel: 1, gain: 35, boost: true });
  else if (/clean/.test(gainBrief)) Object.assign(p, { gainLevel: 0, gain: 20, boost: false, drive: false, fuzz: false });
  if (has(['metallica', 'mesa', 'rectifier', 'dream theater', 'petrucci', 'djent'])) { p.amp = ['recto', 'soloist', 'fryman']; p.cab = ['v30', '4x12']; }
  else if (has(['marshall', 'plexi', 'jcm', 'slash', 'acdc', 'british', 'brit'])) { p.amp = ['marshell 800', 'marshell slp', 'plexi']; p.cab = ['uk vintage', 'green', '4x12']; }
  else if (has(['fender', 'twin', 'deluxe', 'srv', 'blues', 'country', 'twang', 'clean', 'mayer'])) { p.amp = ['black twin', 'twin', 'deluxe']; p.cab = ['voxy green', '2x12', '1x12']; }
  else if (has(['vox', 'ac30', 'brian may', 'queen'])) { p.amp = ['voxy', 'ac']; p.cab = ['voxy', '2x12']; }
  else if (has(['pink floyd', 'gilmour', 'hiwatt'])) { p.amp = ['hiwatt', 'custom']; p.cab = ['4x12']; }
  if (has(['tube screamer', 'ts9', 'ts808', 'screamer', 'srv', 'blues'])) { p.drive = true; p.driveKw = ['green drive', 'scream']; }
  else if (has(['klon', 'centaur', 'transparent'])) { p.drive = true; p.driveKw = ['pristine', 'klon']; }
  else if (has(['fuzz', 'hendrix', 'muff'])) p.fuzz = true;
  else if (p.gainLevel >= 2 && has(['boost', 'tight', 'metallica', 'thrash'])) p.boost = true;
  if (has(['chorus', 'the police', 'summers', '80s', 'clean'])) p.chorus = true;
  if (has(['phaser', 'van halen', 'phase'])) p.phaser = true;
  if (has(['tremolo', 'trem'])) p.tremolo = true;
  if (has(['wah', 'hendrix', 'clapton'])) p.wah = true;
  if (has(['delay', 'echo', 'dotted', 'u2', 'the edge', 'gilmour', 'lead', 'solo'])) {
    p.delay = true;
    p.delayKw = has(['analog', 'warm']) ? ['analog'] : has(['tape', 'vintage']) ? ['tape'] : ['analog delay', 'digital', 'delay'];
  }
  if (has(['reverb', 'hall', 'room', 'plate', 'spring', 'ambient', 'worship'])) {
    p.reverb = true;
    p.reverbKw = has(['spring', 'surf']) ? ['spring'] : has(['plate']) ? ['140 plate', 'plate'] : ['concert', 'hall', 'plate'];
  }
  if (has(['compressor', 'compression', 'funk', 'country', 'chicken', 'clean'])) p.comp = true;
  if (has(['eq', 'scoop', 'mid hump'])) p.eq = true;
  const amb = `${brief.ambience || ''} ${text}`;
  if (/kering|\bdry\b/.test(String(brief.ambience || '').toLowerCase())) { p.delay = false; p.reverb = false; }
  else if (/basah|\bwet\b/.test(String(brief.ambience || '').toLowerCase())) { p.delay = true; p.reverb = true; }
  else if (/sedang/.test(String(brief.ambience || '').toLowerCase())) p.reverb = true;
  if (/chorus|modulasi/.test(avoid)) p.chorus = false;
  if (/phaser/.test(avoid)) p.phaser = false;
  if (/tremolo/.test(avoid)) p.tremolo = false;
  if (/wah/.test(avoid)) p.wah = false;
  if (/delay|echo/.test(avoid)) p.delay = false;
  if (/reverb/.test(avoid)) p.reverb = false;
  if (/fuzz/.test(avoid)) p.fuzz = false;
  if (/compressor|kompresor/.test(avoid)) p.comp = false;
  const bpm = /(\d{2,3})\s*bpm/.exec(text);
  if (bpm) p.tempo = clamp(bpm[1], 40, 240, 120);
  else if (has(['ballad', 'slow', 'worship'])) p.tempo = 72;
  else if (has(['thrash', 'fast', 'punk'])) p.tempo = 160;
  const all = libraryEntries(db);
  const find = (cat, kws) => {
    const pool = all.filter((a) => a.category === cat);
    for (const kw of kws) { const hit = pool.find((a) => a.name.toLowerCase().includes(kw)); if (hit) return hit; }
    return pool.sort((a, b) => (FAVORITES[b.name] || 0) - (FAVORITES[a.name] || 0))[0] || null;
  };
  const raw = [];
  const add = (entry, values) => { if (entry) raw.push({ slot: SLOT_IDS[raw.length], block: `${entry.category}/${entry.name}`, values }); };
  if (p.gate) add(find('DYN', ['custom gate', 'gate']), { Threshold: 35 });
  if (p.comp) add(find('DYN', ['comprosso', 'comparoma', 'squeezer']), { Sustain: 30 });
  if (p.wah) add(find('WAH', ['wah']), { Position: 50 });
  if (p.boost) add(find('DRV', ['green drive', 'boost']), { Gain: 20, Level: 70, Tone: 55 });
  if (p.drive) add(find('DRV', p.driveKw), { Gain: Math.max(25, p.gain - 15), Tone: 55, Level: 65 });
  if (p.fuzz) add(find('DRV', ['fuzz', 'swarm']), { Gain: p.gain, Tone: 50, Level: 65 });
  const amp = find('AMP', p.amp);
  const ampValues = {};
  for (const prm of amp?.params || []) {
    const n = prm.name.toLowerCase();
    ampValues[prm.name] = /gain|drive/.test(n) ? p.gain : /bass/.test(n) ? p.bass : /mid/.test(n) ? p.mid
      : /treble|high/.test(n) ? p.treble : /presence/.test(n) ? 55 : /master|volume|level/.test(n) ? 70 : prm.def;
  }
  add(amp, ampValues);
  add(find('CAB', p.cab), {});
  if (p.eq) add(find('EQ', ['guitar eq', 'graphic']), {});
  if (p.chorus) add(find('MOD', ['aozora chorus', 'chorus']), { Mix: 35 });
  if (p.phaser) add(find('MOD', ['phaser']), { Mix: 40 });
  if (p.tremolo) add(find('MOD', ['trem', 'helicopter', 'pulser']), { Mix: 45 });
  if (p.delay) add(find('DLY', p.delayKw), { Mix: 25 });
  if (p.reverb) add(find('RVB', p.reverbKw), { Mix: 25 });
  const gainLabel = ['clean', 'low', 'crunch', 'high'][p.gainLevel];
  const name = (String(request || '').replace(/https?:\/\/\S+/g, '').trim().slice(0, 16) || `Offline ${gainLabel}`);
  let plan = normalizePlan({ name, tempo: p.tempo, master: 80, blocks: raw }, all);
  const params = {};
  raw.forEach((r, i) => { const b = plan.blocks.find((x) => x.name === r.block.split('/')[1]); if (b && r.values) params[b.slot] = r.values; });
  plan = applyParams(plan, { params });
  const notes = [`Offline wizard (no API key, no internet): Ampero Sketch keyword heuristics, ${gainLabel} gain, serial routing.`,
    'The wizard does not use clone/NAM blocks or non-serial routing in Hompero, because a capture cannot be loaded over live edit; load one manually if needed.',
    ...plan.notes];
  let scenes;
  if (sceneDiffWanted(request, brief)) {
    const driveBlock = plan.blocks.find((b) => b.category === 'DRV');
    const ampBlock = plan.blocks.find((b) => b.category === 'AMP');
    const delayBlock = plan.blocks.find((b) => b.category === 'DLY');
    const chorusDiff = { blocks: {} };
    if (driveBlock) chorusDiff.blocks[driveBlock.slot] = { enabled: true };
    if (ampBlock) chorusDiff.blocks[ampBlock.slot] = { params: { Gain: clamp(p.gain + 15, 0, 100, p.gain) } };
    if (delayBlock && /solo|lead/.test(text)) chorusDiff.blocks[delayBlock.slot] = { enabled: true, params: { Mix: 32 } };
    scenes = normalizeSceneDiffs([{ name: 'Verse' }, { name: 'Chorus', ...chorusDiff }], plan);
    notes.push('Wizard scene suggestion: Scene 1 Verse, Scene 2 Chorus (drive on, gain up). Apply the Scene 2 differences while that scene is active.');
  }
  return { ...plan, notes, scenes, provider: 'offline', model: 'wizard-offline', request: String(request || '') };
}

// ---------------------------------------------------------------- copy / import
/** Copy Prompt text in the AmperoSketch AI v1 format, scoped to what Hompero
 *  can apply live: serial routing, no clone/NAM blocks, scene diff lines. */
export function buildCopyPrompt(request, brief = {}, candidates) {
  const cands = candidates || candidatesFor(`${request} ${briefText(brief)}`);
  const lines = [
    'You are a guitar tone expert for the Hotone Ampero II Stage.',
    'Generate a preset for this free-text request (interpret the artist, song title, and tone needs from it yourself):',
    String(request || '').trim() + briefText(brief), '',
    'RULES: Use ONLY algorithm names from the catalog below. Pick 5-9 effects in signal order (gate/compressor, wah, drive, amp, cab, EQ, modulation, delay, reverb). Exactly one AMP and exactly one CAB or IR. No CLONE or NAM blocks. Routing is serial only in this build. If you do not know the song, say so in notes: and build from the described style; never invent a signature effect.',
    'Scenes share the same blocks; only bypass and parameter values differ per scene. If sections clearly differ, design Scene 1 for the dominant section and add scene2/scene3 difference lines; otherwise emit no scene lines.',
    '', 'OUTPUT FORMAT (exact, no markdown fences):',
    '# AmperoSketch AI v1', 'name: <preset name>', 'routing: serial', 'tempo: <40-240>', 'master: <0-100>',
    'dsp: <estimated total percent, must be <= 85>', 'notes: <your tone assumptions, or that you do not know the song>',
    '<SLOT>: <Category>/<Algorithm>', '<SLOT>.<Param>: <value>',
    'Optional scene difference lines, only when sections clearly differ: scene2name: <max 8 chars> and scene2: <SLOT> on|off; <SLOT>.<Param>=<value> (scene2-scene5; differences from Scene 1 only).',
    'Slots: A1-A6, B1-B6 in signal order. Example:', 'A1: DYN/Custom Gate', 'A1.Threshold: 30',
    'A2: AMP/Marshell 800', 'A2.Gain: 55', '', 'CATALOG (Category/Algorithm : params with defaults):',
  ];
  let lastCat = '';
  for (const c of cands) {
    if (c.category !== lastCat) { lines.push(`${c.category}:`); lastCat = c.category; }
    lines.push(`  - ${c.name} [${c.params.map((prm) => `${prm.name}=${prm.def}`).join(', ')}]`);
  }
  return lines.join('\n');
}
/** Parses a pasted AI result: AmperoSketch AI v1 text or JSON plan, with the
 *  same tolerant recovery and deterministic auto-fixes as generation. */
export function parseAiResult(text, candidates) {
  const rawText = String(text || '').trim();
  if (!rawText) throw new Error('Paste an AI result first ("# AmperoSketch AI v1" format or a JSON plan).');
  const cands = candidates || candidatesFor(rawText);
  if (!/AmperoSketch AI/i.test(rawText)) {
    const json = extractJson(rawText);
    if (!json) throw new Error('That result could not be read: it is neither "# AmperoSketch AI v1" format nor recoverable JSON. Paste the AI reply exactly as it came, without reformatting.');
    let plan = normalizePlan(json, cands);
    if (plan.errors.length) throw new Error(`The JSON result is not valid yet: ${plan.errors.join(' ')}`);
    plan = applyParams(plan, json);
    return { ...plan, provider: 'import', model: 'ai-result-json', request: '' };
  }
  let name = 'AI Import', tempo = 120, master = 80, notesText = '';
  const slotAlgs = {}, slotParams = {}, sceneLines = [], extraNotes = [];
  for (const lineRaw of rawText.replace(/```[a-z]*/gi, '').split('\n')) {
    const line = lineRaw.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim(), value = line.slice(colon + 1).trim(), lk = key.toLowerCase();
    if (lk === 'name') name = value;
    else if (lk === 'routing') { if (!/^serial$/i.test(value)) extraNotes.push(`Routing "${value}" is not applied in Hompero AI (serial live path); blocks are applied serially in order.`); }
    else if (lk === 'tempo') tempo = num(value, 120);
    else if (lk === 'master') master = num(value, 80);
    else if (lk === 'notes' || lk === 'assumptions') notesText = value;
    else if (/^scene[1-5](name)?$/.test(lk)) sceneLines.push({ key: lk, value });
    else if (/^(exp[12]target[1-4]|fs[1-7]|qp[1-3])$/.test(lk)) extraNotes.push(`The ${key} line is not applied by the Hompero AI path; set it manually in the Hompero editor (footswitch/expression/Quick Para).`);
    else if (/^[AB][1-6]$/i.test(key)) slotAlgs[key.toUpperCase()] = value;
    else if (/^[AB][1-6]\./i.test(key)) {
      const dot = key.indexOf('.'), slot = key.slice(0, dot).toUpperCase(), param = key.slice(dot + 1).trim();
      const v = parseFloat(value.replace(',', '.'));
      if (Number.isFinite(v)) (slotParams[slot] = slotParams[slot] || {})[param] = v;
    }
  }
  if (!Object.keys(slotAlgs).length) throw new Error('The result has no block lines (e.g. "A1: DYN/Custom Gate"). Check the paste is complete.');
  const blocks = Object.entries(slotAlgs).map(([slot, block]) => ({ slot, block }));
  let plan = normalizePlan({ name, tempo, master, blocks, assumptions: notesText }, cands);
  if (plan.errors.length) throw new Error(`The AI result is not valid yet: ${plan.errors.join(' ')}`);
  // params were keyed by the pasted slots; remap by block identity after auto-fix re-slotting
  const params = {};
  for (const b of plan.blocks) {
    const origSlot = Object.keys(slotAlgs).find((slot) => slotAlgs[slot].split('/').pop().trim().toLowerCase() === b.name.toLowerCase());
    if (origSlot && slotParams[origSlot]) params[b.slot] = slotParams[origSlot];
  }
  plan = applyParams(plan, { params });
  const scenes = sceneLines.length ? parseSceneLines(sceneLines.map((l) => {
    // scene lines reference pasted slots; remap slot tokens to final slots
    const remap = (slot) => plan.blocks.find((b) => b.name.toLowerCase() === String(slotAlgs[slot] || '').split('/').pop().trim().toLowerCase())?.slot || slot;
    return { ...l, value: l.value.replace(/\b([AB][1-6])\b/gi, (m) => remap(m.toUpperCase())) };
  }), plan) : undefined;
  return { ...plan, notes: [...extraNotes, ...plan.notes], scenes, provider: 'import', model: 'ai-result', request: '' };
}

// ---------------------------------------------------------------- AI library
export const AI_LIBRARY_KEY = 'library.v1';
export const AI_LIBRARY_MAX = 100;
export const AI_LIBRARY_MAX_BYTES = 1500000;
const stripKeysDeep = (v) => {
  if (Array.isArray(v)) return v.map(stripKeysDeep);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v)
    .filter(([k]) => !/api[-_ ]?key|secret|token|password/i.test(k)).map(([k, x]) => [k, stripKeysDeep(x)]));
  return v;
};
export function serializePreset(preset, now = new Date()) {
  return stripKeysDeep({
    id: preset.libraryId || `${now.getTime()}-${Math.floor(Math.random() * 1e6)}`,
    name: String(preset.name || 'AI Preset').slice(0, 40), savedAt: now.toISOString(),
    provider: preset.provider || '', model: preset.model || '', request: String(preset.request || '').slice(0, 2000),
    tempo: preset.tempo, master: preset.master,
    blocks: preset.blocks.map((b) => ({ slot: b.slot, category: b.category, name: b.name, enabled: b.enabled !== false, values: b.values || {} })),
    scenes: preset.scenes || undefined, notes: (preset.notes || []).slice(0, 20),
  });
}
export function deserializePreset(entry, db) {
  const all = libraryEntries(db);
  let plan = normalizePlan({ name: entry.name, tempo: entry.tempo, master: entry.master,
    blocks: (entry.blocks || []).map((b) => ({ slot: b.slot, block: `${b.category}/${b.name}`, enabled: b.enabled })) }, all);
  if (plan.errors.length) throw new Error(`Library preset "${entry.name}" is not valid yet: ${plan.errors.join(' ')}`);
  const params = {};
  for (const b of plan.blocks) {
    const orig = (entry.blocks || []).find((x) => x.name.toLowerCase() === b.name.toLowerCase());
    if (orig?.values) params[b.slot] = orig.values;
  }
  plan = applyParams(plan, { params });
  return { ...plan, scenes: entry.scenes ? normalizeSceneDiffs(entry.scenes, plan) : undefined,
    notes: [...(entry.notes || []), ...plan.notes], provider: entry.provider || 'library',
    model: entry.model || '', request: entry.request || '', libraryId: entry.id };
}
export function loadAiLibrary(storage) {
  try { const v = JSON.parse(storage.get(AI_LIBRARY_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}
export function saveAiLibrary(storage, list) {
  const clean = stripKeysDeep(list).slice(0, AI_LIBRARY_MAX);
  const text = JSON.stringify(clean);
  if (text.length > AI_LIBRARY_MAX_BYTES) throw new Error(`The AI library is too large (${text.length} characters, safe limit ${AI_LIBRARY_MAX_BYTES}). Delete old presets, or export and clear it; browser localStorage is usually about 5 MB and shared with other data.`);
  storage.set(AI_LIBRARY_KEY, text);
  return clean;
}
export function addToAiLibrary(storage, preset, now = new Date()) {
  const list = loadAiLibrary(storage);
  const entry = serializePreset(preset, now);
  const same = list.findIndex((x) => JSON.stringify(x.blocks) === JSON.stringify(entry.blocks) && x.name === entry.name);
  if (same >= 0) list.splice(same, 1);
  list.unshift(entry);
  return { list: saveAiLibrary(storage, list), entry };
}
export function exportAiLibrary(list) {
  return JSON.stringify({ app: 'Hompero AI', version: AI_VERSION, exportedAt: new Date().toISOString(),
    note: 'AI preset library. Contains no API key.', presets: stripKeysDeep(list) }, null, 2);
}
export function importAiLibrary(text) {
  const data = extractJson(text);
  const presets = Array.isArray(data) ? data : data?.presets;
  if (!Array.isArray(presets)) throw new Error('That library file could not be read: no presets list in it.');
  return stripKeysDeep(presets).filter((x) => x && Array.isArray(x.blocks)).slice(0, AI_LIBRARY_MAX)
    .map((x, i) => ({ ...x, id: x.id || `import-${i}-${Date.now()}` }));
}

// ---------------------------------------------------------------- agentic mode
// Ported from Ampero Sketch v1.14.0-v1.14.2: five Gemini agents. Three
// researchers use Google Search grounding, the designer reuses the two-stage
// path above with the research block as extra context, the critic runs
// deterministic DSP / must-have / must-not checks plus one model call and at
// most one repair round (Standar/Mendalam). Researchers default to Flash
// (gemini-3.8-flash); designer and critic use the selected model. Researcher
// budget 16000 tokens, low thinking, one 32000-token retry on empty replies
// (the v1.14.1 fix). Clone recommendations may only come from the local
// catalog below; apply still cannot set clone capture slots over live edit.
export const AGENTIC_DEPTHS = {
  hemat: { label: 'Light', researchers: ['lagu', 'hotone'], rounds: 1, maxCalls: 8, typicalCalls: 5, repair: false,
    estResearchIn: 4000, estResearchOut: 2000, estDesignIn: 5000, estDesignOut: 2500 },
  standar: { label: 'Standard', researchers: ['lagu', 'rig', 'hotone'], rounds: 1, maxCalls: 12, typicalCalls: 8, repair: true,
    estResearchIn: 7000, estResearchOut: 3500, estDesignIn: 9000, estDesignOut: 4500 },
  mendalam: { label: 'Deep', researchers: ['lagu', 'rig', 'hotone'], rounds: 2, maxCalls: 18, typicalCalls: 11, repair: true,
    estResearchIn: 14000, estResearchOut: 7000, estDesignIn: 12000, estDesignOut: 6000 },
};
export const AGENT_STEPS = [
  { key: 'lagu', label: 'Song Researcher' }, { key: 'rig', label: 'Rig and Forum Researcher' },
  { key: 'hotone', label: 'Hotone Researcher' }, { key: 'design', label: 'Preset Designer' },
  { key: 'critic', label: 'Critic' },
];
export const AGENTIC_DEFAULT_RESEARCH_MODEL = 'gemini-3.8-flash';
const AGENTIC_RESEARCH_MAX_TOKENS = 16000;
const AGENTIC_CRITIC_MAX_TOKENS = 8000;
const AGENTIC_PRICES = { 'gemini-4-hydrogen': [1.50, 7.50], 'gemini-3.1-pro-preview': [2.00, 12.00],
  'gemini-4-neon': [3.00, 15.00], 'gemini-4-carbon': [4.00, 20.00] }; // USD per 1M in/out, Dec 2026
const flashPrice = (date) => ((date ? new Date(date) : new Date()).getTime() <= new Date('2026-12-31T23:59:59').getTime()
  ? [0.75, 3.75] : [1.50, 7.50]); // 3.8 Flash promo ends 31 Dec 2026, then doubles
export function agenticPrice(model, date) {
  if (model === 'gemini-3.8-flash') return { price: flashPrice(date), proxy: false };
  if (AGENTIC_PRICES[model]) return { price: AGENTIC_PRICES[model], proxy: false };
  return { price: flashPrice(date), proxy: true }; // flash-latest / custom: Flash price as proxy
}
export function agenticTokenCost(model, promptTokens, outputTokens, totalTokens, date) {
  const [pin, pout] = agenticPrice(model, date).price;
  const thinking = Math.max(0, (totalTokens || 0) - (promptTokens || 0) - (outputTokens || 0));
  return (promptTokens || 0) / 1e6 * pin + ((outputTokens || 0) + thinking) / 1e6 * pout;
}
export function agenticEstimate(depthKey, designModel, researchModel = AGENTIC_DEFAULT_RESEARCH_MODEL, date) {
  const d = AGENTIC_DEPTHS[depthKey] || AGENTIC_DEPTHS.standar;
  const rp = agenticPrice(researchModel, date), dp = agenticPrice(designModel, date);
  const researchUsd = d.estResearchIn / 1e6 * rp.price[0] + d.estResearchOut / 1e6 * rp.price[1];
  const designUsd = d.estDesignIn / 1e6 * dp.price[0] + d.estDesignOut / 1e6 * dp.price[1];
  const researchCalls = d.researchers.length * d.rounds;
  return { depth: depthKey, maxCalls: d.maxCalls, typicalCalls: d.typicalCalls, researchCalls,
    estIn: d.estResearchIn + d.estDesignIn, estOut: d.estResearchOut + d.estDesignOut,
    researchModel, designModel, researchUsd, designUsd, tokenUsd: researchUsd + designUsd,
    proxy: rp.proxy || dp.proxy, groundingQueriesLow: researchCalls, groundingQueriesHigh: researchCalls * 3 };
}

// Local clone catalog (262 official HOTONE titles from Ampero Sketch).
// [title, kind, gain, source, tags]
export const CLONE_CATALOG = [["Cornell Plexi OD", "amp", "Overdrive", "Cornell Plexi OD channel", "plexi marshall crunch british classic rock"], ["Peavey JSX CH2/3", "amp", "Distortion", "Peavey JSX Ultra ch2+ch3", "jsx satriani high gain lead"], ["Peavey JSX CH1", "amp", "Clean", "Peavey JSX Ultra ch1", "jsx satriani clean"], ["Benson OD", "amp", "Overdrive", "Benson Chimera 30W", "boutique chimera overdrive"], ["MESA TR CH3", "amp", "Distortion", "Mesa Triple Rectifier ch3 RAW/Vintage/Modern", "mesa rectifier triple rec modern metal high gain"], ["MESA TR CH2", "amp", "Distortion", "Mesa Triple Rectifier ch2 RAW/Vintage/Modern", "mesa rectifier triple rec modern metal"], ["MESA TR CH1 PUSHED", "amp", "Overdrive", "Mesa Triple Rectifier ch1 pushed", "mesa rectifier crunch pushed"], ["MESA TR CH1 Clean", "amp", "Clean", "Mesa Triple Rectifier ch1 clean", "mesa rectifier clean"], ["Orange CR120 HI", "amp", "Distortion", "Orange CR120 dirty channel, gain max", "orange crush high gain stoner"], ["Orange CR120 Dirty", "amp", "Overdrive", "Orange CR120 dirty channel", "orange crush crunch"], ["Orange CR120 Clean", "amp", "Clean", "Orange CR120 clean channel", "orange crush clean"], ["MESA BOOGIE IIC+ Lead", "amp", "Distortion", "Mesa Mark IIC+ Lead channel", "mesa mark iic+ petrucci metallica prog metal lead"], ["MESA BOOGIE IIC+ Clean", "amp", "Clean", "Mesa Mark IIC+ clean", "mesa mark iic+ clean petrucci"], ["MARSHALL JTM45 OD", "amp", "Overdrive", "Marshall JTM45 overdrive", "marshall jtm45 plexi british crunch blues rock"], ["MARSHALL JTM45 CL", "amp", "Clean", "Marshall JTM45 clean", "marshall jtm45 plexi clean british"], ["Marshall JMP50 Crunch", "amp", "Overdrive", "Marshall JMP50 crunch", "marshall jmp plexi crunch british"], ["Marshall JMP50 Clean", "amp", "Clean", "Marshall JMP50 clean", "marshall jmp plexi clean"], ["Marshall JTM30", "amp", "Overdrive", "Marshall JTM30", "marshall jtm crunch"], ["Marshall JMP 2203 HI Gain", "amp", "Distortion", "Marshall JMP 2203 high gain", "marshall jcm800 2203 jmp high gain british metal"], ["Marshall JMP 2203 Crunch", "amp", "Overdrive", "Marshall JMP 2203 crunch", "marshall jcm800 2203 jmp crunch british"], ["ENGL Gig 15 Lead", "amp", "Distortion", "ENGL Gigmaster 15 Lead", "engl gigmaster high gain metal"], ["ENGL Gig 15 OD", "amp", "Overdrive", "ENGL Gigmaster 15 clean channel boosted", "engl gigmaster crunch"], ["ENGL Gig 15 Clean", "amp", "Clean", "ENGL Gigmaster 15 clean", "engl gigmaster clean"], ["Engl Blackmore Lead", "amp", "Distortion", "ENGL Blackmore Lead", "engl blackmore high gain metal lead"], ["Engl Blackmore Clean", "amp", "Clean", "ENGL Blackmore clean", "engl blackmore clean"], ["Engl 656 Steve Morse CH3", "amp", "Distortion", "ENGL 656 Steve Morse ch3", "engl steve morse high gain lead"], ["Engl 656 Steve Morse CH2", "amp", "Overdrive", "ENGL 656 Steve Morse ch2", "engl steve morse crunch"], ["Engl 656 Steve Morse CH1", "amp", "Clean", "ENGL 656 Steve Morse ch1", "engl steve morse clean"], ["ENGL Ironball E606 LD", "amp", "Distortion", "ENGL Ironball E606 Lead", "engl ironball high gain metal"], ["ENGL Ironball E606 CL", "amp", "Clean", "ENGL Ironball E606 clean", "engl ironball clean"], ["DSL 100H OD2", "amp", "Distortion", "Marshall DSL 100H OD2", "marshall dsl jcm2000 high gain"], ["DSL 100H OD1", "amp", "Overdrive", "Marshall DSL 100H OD1", "marshall dsl crunch"], ["DSL 100H Clean", "amp", "Clean", "Marshall DSL 100H clean", "marshall dsl clean"], ["Carvin XV214 Clean", "amp", "Distortion", "Carvin XV214 OD channel boosted (judul dan tag gain tidak selaras di situs)", "carvin xv high gain"], ["Carvin XV213 Clean", "amp", "Overdrive", "Carvin XV213 OD channel", "carvin xv crunch"], ["Carvin XV212 Clean", "amp", "Clean", "Carvin XV212 clean", "carvin xv clean"], ["5150 III LEAD", "amp", "Distortion", "EVH 5150 III Lead channel", "5150 evh van halen high gain metal lead"], ["5150 II RHYTHM", "amp", "Overdrive", "Peavey 5150 II Crunch channel", "5150 evh crunch rhythm"], ["Brownface Pro", "amp", "Clean", "Fender Brownface Pro", "fender brownface clean vintage"], ["Blues breaker Crunch", "amp", "Overdrive", "Marshall Bluesbreaker crunch", "marshall bluesbreaker crunch british blues"], ["Blues breaker CLN", "amp", "Clean", "Marshall Bluesbreaker clean", "marshall bluesbreaker clean"], ["Blues Deluxe Crunch", "amp", "Overdrive", "Fender Blues Deluxe Reissue crunch", "fender blues deluxe crunch"], ["BLUES DELUXE Clean", "amp", "Clean", "Fender Blues Deluxe clean", "fender blues deluxe clean"], ["Bogner Ecstacy CH3", "amp", "Distortion", "Bogner Ecstasy 101B ch3 (ejaan situs: Ecstacy)", "bogner ecstasy lead cair high gain"], ["Bogner Ecstacy CH2", "amp", "Overdrive", "Bogner Ecstasy 101B ch2", "bogner ecstasy crunch lead"], ["Bogner Ecstacy CH1", "amp", "Clean", "Bogner Ecstasy 101B ch1", "bogner ecstasy clean"], ["BOGNER ALCH Gain", "amp", "Distortion", "Bogner Alchemist gain channel", "bogner alchemist high gain"], ["BOGNER ALCH CLN", "amp", "Clean", "Bogner Alchemist clean", "bogner alchemist clean"], ["BG JP2C Ch-3", "amp", "Distortion", "Mesa JP2C ch3", "mesa jp2c jp-2c petrucci prog metal lead dream theater"], ["BG JP2C Ch-2", "amp", "Overdrive", "Mesa JP2C ch2", "mesa jp2c petrucci crunch rhythm"], ["BG JP2C Ch-1", "amp", "Clean", "Mesa JP2C ch1", "mesa jp2c petrucci clean"], ["68 Custom Vibrolux", "amp", "Clean", "Fender 68 Custom Vibrolux", "fender vibrolux clean vintage"], ["68 CDR OD", "amp", "Overdrive", "Fender 68 Custom Deluxe Reverb OD", "fender deluxe reverb crunch"], ["68 CDR CLN", "amp", "Clean", "Fender 68 Custom Deluxe Reverb clean", "fender deluxe reverb clean"], ["67 DLX RVB", "amp", "Overdrive", "Fender 67 Deluxe Reverb Normal+Vibrato", "fender deluxe reverb blues crunch"], ["65 TWN RVB", "amp", "Clean", "Fender 65 Twin Reverb Normal+Vibrato", "fender twin reverb clean"], ["410 OD2 RED", "amp", "Overdrive", "Marshall JCM410 OD2 RED", "marshall jcm410 jvm crunch high gain"], ["CLEAN 5", "amp", "Clean", "Mesa Lonestar Special 5W", "mesa lonestar clean low watt"], ["CLEAN 30", "amp", "Clean", "Mesa Lonestar Special 30W", "mesa lonestar clean"], ["AC15 TBX421 CRUNCH", "amp", "Overdrive", "VOX AC15 TBX crunch", "vox ac15 chime crunch british"], ["AC15 TBX421", "amp", "Clean", "VOX AC15 TBX clean", "vox ac15 chime clean"], ["AC15 HW EF86", "amp", "Clean", "VOX AC15 Handwired EF86", "vox ac15 handwired chime clean"], ["AC15 Heritage", "amp", "Overdrive", "VOX AC15 Heritage", "vox ac15 chime crunch"], ["AC15 Dirt", "amp", "Overdrive", "VOX AC15 TBX dirt", "vox ac15 dirt crunch"], ["Hotrod V30", "amp", "Clean", "Fender Hot Rod Deluxe", "fender hot rod deluxe clean"], ["Vintage 16 OD", "amp", "Overdrive", "Carvin Vintage 16 OD", "carvin vintage crunch"], ["Vintage 16 Clean", "amp", "Clean", "Carvin Vintage 16 clean", "carvin vintage clean"], ["HC30 Clean", "amp", "Clean", "Matchless HC30 ch1", "matchless hc30 chime clean vox"], ["Trace Elliot Super Tramp Crunch", "amp", "Distortion", "Trace Elliot Super Tramp crunch", "trace elliot crunch"], ["Trace Elliot Super Tramp Clean", "amp", "Clean", "Trace Elliot Super Tramp clean", "trace elliot clean"], ["BadCat Driver", "amp", "Distortion", "BadCat Driver channel dari paket video Tone Catch resmi (judul situs: 官方Tone Catch视频采集音色包; satu file, tanpa NOCAB; perangkat Ampero II)", "badcat bad cat drive", "single"], ["BadCat Clean", "amp", "Clean", "BadCat Clean channel dari paket video Tone Catch resmi (judul situs: 官方Tone Catch视频采集音色包; satu file, tanpa NOCAB; perangkat Ampero II)", "badcat bad cat clean", "single"], ["Ampeg SVT-4 Pro", "bass", "Clean", "Ampeg SVT-4 Pro", "bass ampeg svt"], ["EBS Reidmar 250", "bass", "Clean", "EBS Reidmar 250", "bass ebs"], ["VOX Pathfinder Bass 10", "bass", "Clean", "VOX Pathfinder Bass 10", "bass vox"], ["Peavey VB-2", "bass", "Clean", "Peavey VB-2", "bass peavey tube"], ["Orange Bass Terror 500", "bass", "Overdrive", "Orange Bass Terror 500", "bass orange terror drive"], ["Orange AD200 Bass MKIII", "bass", "Clean", "Orange AD200 Bass MKIII", "bass orange ad200"], ["Mesa Boogie Bass", "bass", "Clean", "Mesa Bass 400+ dan M-2000, masing-masing dengan/tanpa cab", "bass mesa"], ["MarkBass", "bass", "Clean", "MarkBass CMD 151P dan R500, masing-masing dengan/tanpa cab", "bass markbass"], ["Little Mark Tube", "bass", "Clean", "MarkBass Little Mark Tube", "bass markbass tube"], ["Hughes&Kettner Bassmaster", "bass", "Clean", "Hughes & Kettner Bassmaster", "bass hughes kettner"], ["MarkBass TA501", "bassAmp", "Clean", "MarkBass TA501, capture amp head tanpa file cab", "bass markbass"], ["YAMAHA PB-1 Preamp", "bassPre", "Clean", "Yamaha PB-1, preamp saja tanpa cab", "bass yamaha preamp"], ["CALIF HOT", "pedal", "Distortion", "Tech 21 GT-2 Hot Wired California (mic Classic/Center/Off Axis)", "gt-2 gt2 mesa california pedal preamp"], ["CALIF HI G", "pedal", "Distortion", "Tech 21 GT-2 Hi Gain California (mic Classic/Center/Off Axis)", "gt-2 gt2 mesa california pedal preamp"], ["CALIF CL", "pedal", "Clean", "Tech 21 GT-2 Clean California (mic Classic/Center/Off Axis)", "gt-2 gt2 mesa california pedal preamp clean"], ["BRIT HOT", "pedal", "Distortion", "Tech 21 GT-2 Hot Wired British (mic Classic/Center/Off Axis)", "gt-2 gt2 marshall british pedal preamp"], ["BRIT HI G", "pedal", "Distortion", "Tech 21 GT-2 Hi Gain British (mic Classic/Center/Off Axis)", "gt-2 gt2 marshall british pedal preamp"], ["BRIT CL", "pedal", "Clean", "Tech 21 GT-2 Clean British (mic Classic/Center/Off Axis)", "gt-2 gt2 marshall british pedal preamp clean"], ["TWEED HOT", "pedal", "Distortion", "Tech 21 GT-2 Hot Wired Tweed (mic Classic/Center/Off Axis)", "gt-2 gt2 fender tweed pedal preamp"], ["TWEED HI G", "pedal", "Distortion", "Tech 21 GT-2 Hi Gain Tweed (mic Classic/Center/Off Axis)", "gt-2 gt2 fender tweed pedal preamp"], ["TWEED CL", "pedal", "Clean", "Tech 21 GT-2 Clean Tweed (mic Classic/Center/Off Axis)", "gt-2 gt2 fender tweed pedal preamp clean"], ["Dominator", "pedal", "Distortion", "OKKO Dominator mode 1/2/3", "okko dominator pedal"], ["Xotic BB+", "pedal", "Distortion", "Xotic BB Plus Preamp A/B channel, Soft/Hard", "xotic bb plus pedal"], ["Diezel VH4", "pedal", "Distortion", "Diezel VH4 pedal", "diezel vh4 pedal high gain"], ["Blue Boy Deluxe", "pedal", "Distortion", "MI Audio Blue Boy Deluxe", "mi audio pedal"], ["Bogner Wessex", "pedal", "Distortion", "Bogner Wessex E/N mode", "bogner wessex pedal"], ["Triple Wreck", "pedal", "Distortion", "Wampler Triple Wreck Hard/Brutal dengan/tanpa boost", "wampler triple wreck rectifier pedal"], ["Bloody Mary", "pedal", "Distortion", "T-Rex Bloody Mary Normal/Body", "t-rex pedal"], ["Dark Matter", "pedal", "Distortion", "tc electronic Dark Matter Normal/Voice", "tc electronic pedal"], ["Angry Charlie", "pedal", "Distortion", "JHS Angry Charlie V3", "jhs angry charlie marshall pedal"], ["Timy1/2/3", "pedal", "Distortion", "Timmy V2 posisi 1/2/3 (ejaan situs: Timy)", "timmy pedal transparent"], ["Lemonade", "pedal", "Distortion", "DOD FX51 Juice Box", "dod juice box pedal"], ["Grunger", "pedal", "Distortion", "DOD FX69 Grunge", "dod grunge pedal"], ["Grand Driver", "pedal", "Distortion", "Marshall Drive Master", "marshall drive master pedal"], ["Governor", "pedal", "Distortion", "Marshall The Guv'nor", "marshall guvnor pedal"], ["BE OD100", "pedal", "Distortion", "BE-OD BE100 preamp pedal", "friedman be-od pedal"], ["OCD Lp/Hp", "pedal", "Overdrive", "Fulltone OCD V3 LP/HP", "fulltone ocd pedal"], ["Direct Touch Normal", "pedal", "Distortion", "Barber Direct Drive Normal/Fat Harmonics", "barber direct drive pedal"], ["Death", "pedal", "Distortion", "DOD Death Metal", "dod death metal pedal"], ["Crunchist", "pedal", "Distortion", "MI Audio Crunch Box", "mi crunch box pedal"], ["Blues Butter", "pedal", "Distortion", "Marshall Bluesbreaker pedal", "bluesbreaker pedal"], ["B7K", "pedal", "Distortion", "Darkglass Microtubes B7K bass preamp", "darkglass bass pedal"], ["BB", "pedal", "Overdrive", "Xotic BB Preamp", "xotic bb preamp pedal"], ["Bass OD", "pedal", "Overdrive", "Pedal bass overdrive (tanpa nama di situs)", "bass overdrive pedal"], ["Love", "pedal", "Overdrive", "Lovepedal Eternity", "lovepedal eternity pedal"], ["Ac Booster", "pedal", "Overdrive", "Xotic AC Booster", "xotic ac booster pedal"], ["Tube Zone", "pedal", "Distortion", "MI Audio Tube Zone", "mi tube zone pedal"], ["R-MAN", "pedal", "Distortion", "Pedal R-MAN", "pedal distortion"], ["Overdrive 20", "pedal", "Distortion", "Pedal distortion Jepang 2 footswitch/7 knob, mode BOOST/CRUNCH/LOUD/LEAD/METAL/STACK", "pedal distortion"], ["Yellow Drive 2", "pedal", "Overdrive", "Pedal yellow overdrive 4 knob", "yellow drive pedal"], ["Yellow Drive", "pedal", "Overdrive", "Pedal yellow overdrive 2 knob", "yellow drive pedal"], ["MUFF", "pedal", "Distortion", "Electro-Harmonix Muff", "ehx big muff fuzz pedal"], ["Metaland W", "pedal", "Distortion", "Pedal heavy metal hitam/oranye versi W, mode S/C", "metaland pedal"], ["Metaland", "pedal", "Distortion", "Pedal heavy metal Metaland", "metaland pedal"], ["HM-2", "pedal", "Distortion", "Boss HM-2 Heavy Metal", "boss hm-2 chainsaw pedal"], ["FULL DRIVE", "pedal", "Overdrive", "Fulltone Full-Drive", "fulltone full drive pedal"], ["P-RAT", "pedal", "Distortion", "ProCo RAT", "proco rat pedal"], ["TS", "pedal", "Distortion", "Ibanez Tube Screamer", "ibanez tube screamer ts9 ts808 pedal"], ["DR.Blues", "pedal", "Overdrive", "Pedal Blues OD (tanpa nama di situs)", "blues overdrive pedal"], ["JIN KE LA", "pedal", "Distortion", "Klon Centaur replika", "klon centaur transparent pedal"], ["GUV DS", "pedal", "Overdrive", "Marshall Guv'nor", "marshall guvnor pedal"], ["FZ1W", "pedal", "Distortion", "Pedal fuzz silver 3 knob, mode M/V", "fuzz pedal"], ["FUZZ FACE", "pedal", "Distortion", "Fuzz Face", "fuzz face hendrix pedal"], ["Fortin NATAS", "pedal", "Hi Gain", "Fortin NATAS pedal dari paket Tone Catch resmi (judul situs: 官方Tone Catch采集音色包)", "fortin natas hi gain pedal"], ["Fortin Cali", "ampHead", "Distortion", "Fortin Cali (kategori resmi AMP, Electric); file FORTIN CALI.tone dan FORTIN CALI NO.tone", "fortin cali marshall modern high gain metal lead"], ["1959SLP Crunch", "amp", "Overdrive", "Marshall 1959SLP crunch, file MARS 1959SLP CR (kategori AMP+CAB, Electric)", "marshall 1959slp 1959 slp super lead plexi crunch british classic rock"], ["1959SLP HI Gain", "amp", "Distortion", "Marshall 1959SLP hi gain, file MARS 1959SLP HI (kategori AMP+CAB, Electric)", "marshall 1959slp 1959 slp super lead plexi high gain british"], ["2000 CLEAN", "amp", "Clean", "Marshall JCM2000 clean, file JCM 2000 CLEAN (kategori AMP+CAB, Electric)", "marshall jcm2000 jcm 2000 dsl clean british"], ["2000 LEAD", "amp", "Distortion", "Marshall JCM2000 lead, file JCM 2000 LEAD (kategori AMP+CAB, Electric)", "marshall jcm2000 jcm 2000 dsl lead high gain british"], ["410 CLEAN GREEN", "amp", "Distortion", "Marshall JVM410 clean green channel/mode, file JVM 410 CLEAN GREEN (kategori AMP+CAB, Electric); gain mengikuti style resmi kartu", "marshall jvm410 jvm 410 jcm410 clean green british"], ["410 CLEAN ORANGE", "amp", "Overdrive", "Marshall JVM410 clean orange channel/mode, file JVM 410 CLEAN ORANGE (kategori AMP+CAB, Electric); gain mengikuti style resmi kartu", "marshall jvm410 jvm 410 jcm410 clean orange british"], ["410 CLEAN RED", "amp", "Clean", "Marshall JVM410 clean red channel/mode, file JVM 410 CLEAN RED (kategori AMP+CAB, Electric); gain mengikuti style resmi kartu", "marshall jvm410 jvm 410 jcm410 clean red british"], ["410 CRUNCH GREEN", "amp", "Overdrive", "Marshall JVM410 crunch green channel/mode, file JVM 410 CRUNCH GREEN (kategori AMP+CAB, Electric); gain mengikuti style resmi kartu", "marshall jvm410 jvm 410 jcm410 crunch green british"], ["410 CRUNCH ORANGE", "amp", "Clean", "Marshall JVM410 crunch orange channel/mode, file JVM 410 CRUNCH ORANGE (kategori AMP+CAB, Electric); gain mengikuti style resmi kartu", "marshall jvm410 jvm 410 jcm410 crunch orange british"], ["410 CRUNCH RED", "amp", "Overdrive", "Marshall JVM410 crunch red channel/mode, file JVM 410 CRUNCH RED (kategori AMP+CAB, Electric); gain mengikuti style resmi kartu", "marshall jvm410 jvm 410 jcm410 crunch red british"], ["410 OD1 GREEN", "amp", "Clean", "Marshall JVM410 od1 green channel/mode, file JVM 410 OD1 GREEN (kategori AMP+CAB, Electric); gain mengikuti style resmi kartu", "marshall jvm410 jvm 410 jcm410 od1 green british"], ["410 OD1 ORANGE", "amp", "Overdrive", "Marshall JVM410 od1 orange channel/mode, file JVM 410 OD1 ORANGE (kategori AMP+CAB, Electric); gain mengikuti style resmi kartu", "marshall jvm410 jvm 410 jcm410 od1 orange british"], ["410 OD1 RED", "amp", "Overdrive", "Marshall JVM410 od1 red channel/mode, file JVM 410 OD1 RED (kategori AMP+CAB, Electric); gain mengikuti style resmi kartu", "marshall jvm410 jvm 410 jcm410 od1 red british"], ["410 OD2 GREEN", "amp", "Overdrive", "Marshall JVM410 od2 green channel/mode, file JVM 410 OD2 GREEN (kategori AMP+CAB, Electric); gain mengikuti style resmi kartu", "marshall jvm410 jvm 410 jcm410 od2 green british"], ["410 OD2 ORANGE", "amp", "Clean", "Marshall JVM410 od2 orange channel/mode, file JVM 410 OD2 ORANGE (kategori AMP+CAB, Electric); gain mengikuti style resmi kartu", "marshall jvm410 jvm 410 jcm410 od2 orange british"], ["5150 II LEAD", "amp", "Distortion", "Peavey 5150 II Lead channel (kategori AMP+CAB, Electric)", "5150 evh van halen lead high gain metal"], ["65 DLX RVB", "amp", "Overdrive", "Fender 65 Deluxe Reverb, file 65DELUXE REVERB (kategori AMP+CAB, Electric)", "fender 65 deluxe reverb dlx clean blues crunch"], ["800 CLEAN", "amp", "Clean", "Marshall JCM800 clean, file JCM 800 CLEAN (kategori AMP+CAB, Electric)", "marshall jcm800 jcm 800 clean british"], ["800 CRUNCH", "amp", "Distortion", "Marshall JCM800 crunch, file JCM 800 CRUNCH (kategori AMP+CAB, Electric)", "marshall jcm800 jcm 800 crunch british rock"], ["900 CLEAN", "amp", "Clean", "Marshall JCM900 clean, file JCM 900 CLEAN (kategori AMP+CAB, Electric)", "marshall jcm900 jcm 900 clean british"], ["900 LEAD", "amp", "Distortion", "Marshall JCM900 lead, file JCM 900 LEAD (kategori AMP+CAB, Electric)", "marshall jcm900 jcm 900 lead high gain british"], ["AC15 C1", "amp", "Overdrive", "VOX AC15 channel 1 (kategori AMP+CAB, Electric)", "vox ac15 chime crunch british"], ["AC15 C2", "amp", "Clean", "VOX AC15 channel 2 clean (kategori AMP+CAB, Electric)", "vox ac15 chime clean british"], ["AC15 TBX421 MAX", "amp", "Distortion", "VOX AC15 TBX421 gain max (kategori AMP+CAB, Electric)", "vox ac15 tbx chime dirt high gain british"], ["AC15 TVH1", "amp", "Overdrive", "VOX AC15 TVH1 (kategori AMP+CAB, Electric)", "vox ac15 tvh1 chime crunch british"], ["AC30 6TB CLEAN", "amp", "Clean", "VOX AC30 6TB clean (kategori AMP+CAB, Electric)", "vox ac30 6tb chime clean british jangly"], ["AC30 6TB DRIVEN", "amp", "Overdrive", "VOX AC30 6TB driven, file AC30 6TB DRIVE (kategori AMP+CAB, Electric)", "vox ac30 6tb chime driven crunch british"], ["AC30 CLEAN", "amp", "Clean", "VOX AC30 clean (kategori AMP+CAB, Electric)", "vox ac30 chime clean british jangly"], ["AC30 DIRTY", "amp", "Overdrive", "VOX AC30 dirty (kategori AMP+CAB, Electric)", "vox ac30 chime dirty crunch british"], ["AC30 JMI CLEAN", "amp", "Clean", "VOX AC30 JMI clean (kategori AMP+CAB, Electric)", "vox ac30 jmi chime clean british vintage"], ["AC30 JMI CRUNCH", "amp", "Overdrive", "VOX AC30 JMI crunch (kategori AMP+CAB, Electric)", "vox ac30 jmi chime crunch british vintage"], ["AC4TV CLEAN", "amp", "Clean", "VOX AC4TV clean (kategori AMP+CAB, Electric)", "vox ac4 ac4tv clean british low watt"], ["Blues Junior III Clean", "amp", "Clean", "Fender Blues Junior III clean, file JUNIOR 3 CLN (kategori AMP+CAB, Electric)", "fender blues junior iii clean"], ["Blues Junior III Crunch", "amp", "Overdrive", "Fender Blues Junior III crunch, file JUNJOR 3 CR (ejaan file) (kategori AMP+CAB, Electric)", "fender blues junior iii crunch"], ["Carvin Legacy CLN", "amp", "Clean", "Carvin Legacy clean (kategori AMP+CAB, Electric)", "carvin legacy vai clean singing"], ["Carvin Legacy OD", "amp", "Overdrive", "Carvin Legacy OD (kategori AMP+CAB, Electric)", "carvin legacy vai overdrive lead singing"], ["Cornell Plexi Crunch", "amp", "Distortion", "Cornell Plexi crunch, file CORNELL PLX CR (kategori AMP+CAB, Electric)", "cornell plexi crunch british"], ["Cornell Romany CL", "amp", "Clean", "Cornell Romany clean (kategori AMP+CAB; manifest menandai instrumen Bass, tetapi seri Romany OD/DS Electric, jadi diperlakukan amp gitar)", "cornell romany clean boutique"], ["Cornell Romany DS", "amp", "Distortion", "Cornell Romany distortion (kategori AMP+CAB, Electric)", "cornell romany distortion boutique"], ["Cornell Romany OD", "amp", "Overdrive", "Cornell Romany overdrive, file CORNELL ROMANY CR (kategori AMP+CAB, Electric)", "cornell romany overdrive crunch boutique"], ["DiezelVH4 CH1", "amp", "Clean", "Diezel VH4 amp channel 1 clean (kategori AMP+CAB, Electric); bukan pedal Diezel VH4", "diezel vh4 amp channel 1 clean tool"], ["DiezelVH4 CH2", "amp", "Overdrive", "Diezel VH4 amp channel 2 crunch (kategori AMP+CAB, Electric); bukan pedal Diezel VH4", "diezel vh4 amp channel 2 crunch tool adam jones"], ["DiezelVH4 CH3", "amp", "Distortion", "Diezel VH4 amp channel 3 high gain (kategori AMP+CAB, Electric); bukan pedal Diezel VH4", "diezel vh4 amp channel 3 high gain metal tool adam jones"], ["DiezelVH4 CH4", "amp", "Distortion", "Diezel VH4 amp channel 4 lead (kategori AMP+CAB, Electric); bukan pedal Diezel VH4", "diezel vh4 amp channel 4 lead high gain metal"], ["ENGL Fireball CR", "amp", "Overdrive", "ENGL Fireball crunch (kategori AMP+CAB, Electric)", "engl fireball crunch high gain metal"], ["ENGL Fireball LD", "amp", "Distortion", "ENGL Fireball lead (kategori AMP+CAB, Electric)", "engl fireball lead high gain metal"], ["ENGL Powerball CL", "amp", "Clean", "ENGL Powerball clean (kategori AMP+CAB, Electric)", "engl powerball clean metal"], ["ENGL Powerball CR", "amp", "Overdrive", "ENGL Powerball crunch (kategori AMP+CAB, Electric)", "engl powerball crunch high gain metal"], ["ENGL Powerball LD", "amp", "Distortion", "ENGL Powerball lead (kategori AMP+CAB, Electric)", "engl powerball lead high gain metal"], ["Engl Savage 120 CH1", "amp", "Clean", "ENGL Savage 120 channel 1 clean (kategori AMP+CAB, Electric)", "engl savage 120 sa120 clean metal"], ["Engl Savage 120 CH2", "amp", "Overdrive", "ENGL Savage 120 channel 2 crunch (kategori AMP+CAB, Electric)", "engl savage 120 sa120 crunch metal"], ["Engl Savage 120 CH3/CH4", "amp", "Distortion", "ENGL Savage 120 channel 3 dan 4, file ENGL SA120 CH3/CH4 masing-masing With Cab/NOCAB (kategori AMP+CAB, Electric)", "engl savage 120 sa120 ch3 ch4 lead high gain metal"], ["Fender 5E3", "amp", "Clean", "Fender 5E3 tweed (kategori AMP+CAB, Electric)", "fender 5e3 tweed deluxe clean blues vintage"], ["Fender Bassman CL", "amp", "Clean", "Fender Bassman clean (kategori AMP+CAB, Electric)", "fender bassman clean tweed blues"], ["Fender Bassman OD", "amp", "Overdrive", "Fender Bassman overdrive (kategori AMP+CAB, Electric)", "fender bassman overdrive tweed blues crunch"], ["Fender Champ", "amp", "Clean", "Fender Champ (kategori AMP+CAB, Electric)", "fender champ clean tweed low watt blues"], ["Goodsell CL", "amp", "Clean", "Goodsell clean (kategori AMP+CAB, Electric)", "goodsell clean boutique"], ["Goodsell OD", "amp", "Overdrive", "Goodsell overdrive, file GOODSELL CR (kategori AMP+CAB, Electric)", "goodsell overdrive crunch boutique"], ["Groove Tubes", "amp", "Clean", "Groove Tubes amp (kategori AMP+CAB, Electric)", "groove tubes clean"], ["HIWatt 100", "amp", "Overdrive", "Hiwatt 100 (kategori AMP+CAB, Electric)", "hiwatt 100 clean headroom british gilmour rush"], ["HKBS Clean", "amp", "Clean", "Hughes & Kettner Black Spirit 200 clean, file HK BS200 CL (kategori AMP+CAB, Electric)", "hughes kettner hkbs black spirit bs200 clean"], ["HKBS Crunch", "amp", "Overdrive", "Hughes & Kettner Black Spirit 200 crunch, file HK BS200 CR (kategori AMP+CAB, Electric)", "hughes kettner hkbs black spirit bs200 crunch"], ["HKBS Lead", "amp", "Distortion", "Hughes & Kettner Black Spirit 200 lead, file HK BS200 LEAD (kategori AMP+CAB, Electric)", "hughes kettner hkbs black spirit bs200 lead high gain"], ["JC120", "amp", "Clean", "Roland JC-120 Jazz Chorus clean (kategori AMP+CAB, Electric)", "roland jc120 jc-120 jazz chorus clean solid state funk"], ["Laney IRT Clean", "amp", "Clean", "Laney Ironheart IRT clean (kategori AMP+CAB, Electric)", "laney irt ironheart clean"], ["Laney IRT Lead", "amp", "Distortion", "Laney Ironheart IRT lead (kategori AMP+CAB, Electric)", "laney irt ironheart lead high gain metal"], ["Laney IRT Rhythm", "amp", "Overdrive", "Laney Ironheart IRT rhythm (kategori AMP+CAB, Electric)", "laney irt ironheart rhythm crunch"], ["Laney L20H Clean", "amp", "Clean", "Laney L20H clean, file LANEY LH20 CL (kategori AMP+CAB, Electric)", "laney l20h lh20 clean british"], ["Laney L20H Crunch", "amp", "Overdrive", "Laney L20H crunch, file LANEY LH20 CR (kategori AMP+CAB, Electric)", "laney l20h lh20 crunch british"], ["Marshall Valvestate CL", "amp", "Clean", "Marshall Valvestate clean, file MARS VT CL (kategori AMP+CAB, Electric)", "marshall valvestate clean british"], ["Marshall Valvestate DS", "amp", "Distortion", "Marshall Valvestate distortion, file MARS VT DS (kategori AMP+CAB, Electric)", "marshall valvestate distortion british"], ["MARSHALL YJM100 CRUN", "amp", "Overdrive", "Marshall YJM100 crunch, file MARS YJM CR (kategori AMP+CAB, Electric)", "marshall yjm100 yjm malmsteen crunch plexi british"], ["Marshall YJM100 Lead", "amp", "Distortion", "Marshall YJM100 lead, file MARS YJM LD (kategori AMP+CAB, Electric)", "marshall yjm100 yjm malmsteen lead plexi british"], ["Masotti Crunch/Lead", "amp", "Distortion", "Masotti crunch dan lead, file MASOTTI CR/LD masing-masing With Cab/NOCAB (kategori AMP+CAB, Electric)", "masotti crunch lead boutique high gain"], ["Masotti OD", "amp", "Overdrive", "Masotti overdrive (kategori AMP+CAB, Electric)", "masotti overdrive boutique"], ["OD 30", "amp", "Overdrive", "Mesa Lonestar OD 30W, file Lonestar OD (kategori AMP+CAB, Electric)", "mesa lonestar od 30 overdrive crunch"], ["Peavey VK100 CH1", "amp", "Clean", "Peavey ValveKing VK100 channel 1 clean (kategori AMP+CAB, Electric)", "peavey vk100 valveking clean"], ["Peavey VK100 CH2", "amp", "Distortion", "Peavey ValveKing VK100 channel 2 OD (kategori AMP+CAB, Electric)", "peavey vk100 valveking lead high gain"], ["Spark Drive", "amp", "Overdrive", "Spark Drive satu file With Cab saja, tanpa NOCAB (kategori resmi AMP+CAB, Electric); file SPARK DRIVE.tone", "spark drive overdrive single", "single"], ["Supro Dual-Tone Clean", "amp", "Clean", "Supro Dual-Tone clean (kategori AMP+CAB, Electric)", "supro dual-tone dual tone clean vintage"], ["Supro Dual-Tone Crunch", "amp", "Overdrive", "Supro Dual-Tone crunch (kategori AMP+CAB, Electric)", "supro dual-tone dual tone crunch vintage"], ["T.Ktty Hawk CL", "amp", "Clean", "Kitty Hawk clean, file TXKTTY HAWK CL (ejaan judul/file resmi) (kategori AMP+CAB, Electric)", "kitty hawk ktty clean boutique"], ["T.Ktty Hawk OD", "amp", "Overdrive", "Kitty Hawk overdrive, file TXKITTY HAWK OD (kategori AMP+CAB, Electric)", "kitty hawk ktty overdrive boutique"], ["Traynor YCV50 CL", "amp", "Clean", "Traynor YCV50 clean (kategori AMP+CAB, Electric)", "traynor ycv50 clean"], ["Traynor YCV50 DS", "amp", "Distortion", "Traynor YCV50 distortion (kategori AMP+CAB, Electric)", "traynor ycv50 distortion lead"], ["TWO ROCK CRSV", "amp", "Clean", "Two Rock Classic Reverb Signature clean; file With Cab tertulis TWO ROCK CRSY.tone, NOCAB TWO ROCK CRSV NO.tone (kategori AMP+CAB, Electric)", "two rock crsv crsy classic reverb signature mayer clean boutique"], ["TWO ROCK Custom Reverb", "amp", "Overdrive", "Two Rock Custom Reverb, file TWO ROCK CR (kategori AMP+CAB, Electric)", "two rock custom reverb mayer clean edge breakup boutique"], ["Brownface Pro Crunch", "amp", "Overdrive", "Kartu resmi kedua berjudul Brownface Pro (Overdrive), dibedakan dari Brownface Pro clean; file BROWNFACE CR.tone / BROWNFACE CR NOCAB.tone (kategori AMP+CAB, Electric)", "fender brownface pro crunch overdrive vintage"], ["AC-3", "acousticPedal", "Clean", "Pedal akustik AC-3, mode file EN/STD/PI/Jumbo (kategori Pedal, Acoustic)", "akustik acoustic ac3 ac-3 roland pedal clean"], ["AC33", "acoustic", "Clean", "Roland AC33 amp akustik (kategori AMP+CAB, Acoustic); file ROLAND AC33.tone / ROLAND AC33 NO.tone", "akustik acoustic ac33 roland clean"], ["AC60", "acousticPre", "Clean", "Roland AC60 preamp akustik (kategori PRE AMP, Acoustic); file ROLAND AC60.tone", "akustik acoustic ac60 roland preamp clean"], ["FISHMAN", "acoustic", "Clean", "Fishman amp akustik dua rasa file PF dan LB, masing-masing With Cab/NOCAB (kategori AMP+CAB, Acoustic)", "akustik acoustic fishman clean"], ["Aguilar DB750", "bass", "Clean", "Aguilar DB750 bass (kategori AMP+CAB, Bass)", "bass aguilar db750 clean"], ["Aguilar Tonehammer 500", "bass", "Clean", "Aguilar Tone Hammer 500 bass (kategori AMP+CAB, Bass)", "bass aguilar tonehammer tone hammer 500 clean"], ["Aguilar Tonehammer 700 Clean", "bassAmp", "Clean", "Aguilar Tone Hammer 700 clean, amp bass tanpa cab (kategori AMP, Bass); file NO CAB", "bass aguilar tonehammer tone hammer 700 clean"], ["Aguilar Tonehammer 700 Distortion", "bassAmp", "Distortion", "Aguilar Tone Hammer 700 distortion, amp bass tanpa cab (kategori AMP, Bass); file NO CAB", "bass aguilar tonehammer tone hammer 700 distortion drive"], ["Ampeg SVT-6 Pro Clean", "bass", "Clean", "Ampeg SVT-6 Pro clean bass (kategori AMP+CAB, Bass)", "bass ampeg svt svt-6 pro clean"], ["Ampeg SVT-6 Pro Crunch", "bass", "Overdrive", "Ampeg SVT-6 Pro crunch bass (kategori AMP+CAB, Bass)", "bass ampeg svt svt-6 pro crunch drive"], ["EBS Classic450 OD", "bass", "Overdrive", "EBS Classic 450 OD bass (kategori AMP+CAB, Bass)", "bass ebs classic450 classic 450 overdrive"], ["EBS Fafner", "bass", "Clean", "EBS Fafner bass (kategori AMP+CAB, Bass)", "bass ebs fafner clean"], ["Fender TBP-1 Preamp", "bassPre", "Clean", "Fender TBP-1 preamp bass (kategori PRE AMP, Bass); file tertulis Fender TPB-1 Preamp.tone", "bass fender tbp-1 tpb-1 preamp clean"], ["Hartke HD50", "bass", "Clean", "Hartke HD50 bass (kategori AMP+CAB, Bass)", "bass hartke hd50 clean"], ["5150 OD PEDAL", "pedal", "Distortion", "Pedal 5150 overdrive, file 5150 OD PEDAL dan 5150 PEDAL BOOST (kategori Pedal, Electric)", "5150 evh pedal overdrive boost"], ["Clean Boost", "pedal", "Clean", "Pedal clean boost, file CJJEAN BOOST (ejaan file) (kategori Pedal, Electric)", "clean boost pedal"], ["DD11", "pedal", "Distortion", "Pedal DD11, mode file DD11 dan DD11 MID CUT (kategori Pedal, Electric)", "dd11 pedal distortion mid cut"], ["DIRTY BOY PRE", "pedal", "Distortion", "Pedal Dirty Boy preamp, file PRE/PRE BOOST/EMU/EMU BOOST (kategori Pedal, Electric)", "dirty boy preamp pedal boost"], ["DST+", "pedal", "Distortion", "Pedal DST+ (kategori Pedal, Electric)", "dst+ pedal distortion"], ["FURY HOTONE", "pedal", "Distortion", "Pedal Fury Hotone, mode file ON/OFF (kategori Pedal, Electric)", "fury hotone pedal distortion"], ["Match Drive", "pedal", "Distortion", "Pedal Match Drive, file HOT BOX.tone (kategori Pedal, Electric)", "match drive hot box pedal"], ["Messa Grid", "pedal", "Distortion", "Pedal Messa Grid, file MESSA GRID.tone (ejaan resmi) (kategori Pedal, Electric)", "messa grid pedal overdrive"], ["Messa Thettl", "pedal", "Distortion", "Pedal Messa Thettl, file MESSA THRTTL LOW dan MESSA THETTL HI (ejaan resmi) (kategori Pedal, Electric)", "messa thettl throttle pedal distortion"], ["Monkey Drive", "pedal", "Overdrive", "Pedal Monkey Drive (kategori Pedal, Electric)", "monkey drive pedal overdrive"], ["Plustortion", "pedal", "Distortion", "Pedal Plustortion, file Plustorion.tone (ejaan file) (kategori Pedal, Electric)", "plustortion pedal distortion"], ["Precise Attack", "pedal", "Distortion", "Pedal Precise Attack (kategori Pedal, Electric)", "precise attack pedal distortion"], ["Prince Od/Boost/Dist", "pedal", "Distortion", "Pedal Prince mode Boost/OD/Dist, tiga file (kategori Pedal, Electric)", "prince pedal boost overdrive distortion"], ["Purple Plexi Modern", "pedal", "Distortion", "Pedal Purple Plexi Modern, mode file M dan V (kategori Pedal, Electric)", "purple plexi modern pedal marshall"], ["RC", "pedal", "Distortion", "Pedal RC, file RC.tone (kategori Pedal, Electric)", "rc pedal boost"], ["Riot", "pedal", "Distortion", "Pedal Riot, mode file Natural/Tight/Vintage (kategori Pedal, Electric)", "riot pedal distortion"], ["Smooth Dist", "pedal", "Distortion", "Pedal Smooth Dist, file DS1.tone (kategori Pedal, Electric)", "smooth dist ds1 ds-1 pedal distortion boss"], ["Smooth Dist 40th", "pedal", "Distortion", "Pedal Smooth Dist 40th, file DS1 40th.tone (kategori Pedal, Electric)", "smooth dist 40th ds1 ds-1 pedal distortion boss"], ["Swarm Drive", "pedal", "Distortion", "Pedal Swarm Drive (kategori Pedal, Electric)", "swarm drive pedal fuzz distortion"], ["Sweet Drive", "pedal", "Overdrive", "Pedal Sweet Drive (kategori Pedal, Electric)", "sweet drive pedal overdrive"], ["Tube Clipper", "pedal", "Distortion", "Pedal Tube Clipper (kategori Pedal, Electric)", "tube clipper pedal distortion"], ["Tube Cranker", "pedal", "Distortion", "Pedal Tube Cranker (kategori Pedal, Electric)", "tube cranker pedal distortion"], ["Zengarden", "pedal", "Distortion", "Pedal Zengarden, file ZEN GARDEN.tone (kategori Pedal, Electric)", "zengarden zen garden pedal distortion"]];
export function cloneCandidatesFor(text, limit = 14) {
  const t = String(text || '').toLowerCase();
  const tokens = [...new Set(t.split(/[^a-z0-9+]+/).filter((x) => x.length >= 3))];
  const scored = CLONE_CATALOG.map((e, idx) => {
    const hay = `${e[0]} ${e[3]} ${e[4]}`.toLowerCase();
    let score = tokens.reduce((s, tok) => s + (hay.includes(tok) ? 6 : 0), 0);
    if (/metal|high gain|heavy|lead/.test(t) && /distortion|hi gain/i.test(e[2])) score += 10;
    if (/clean|funk|jazz/.test(t) && e[2] === 'Clean') score += 10;
    if (/crunch|blues|classic rock/.test(t) && e[2] === 'Overdrive') score += 10;
    return { title: e[0], kind: e[1], gain: e[2], source: e[3], score, idx };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.slice(0, limit);
}

export function parseGeminiGrounding(data) {
  const gm = data?.candidates?.[0]?.groundingMetadata;
  if (!gm) return null;
  const sources = (gm.groundingChunks || []).filter((c) => c?.web?.uri)
    .map((c) => ({ title: String(c.web.title || c.web.uri), uri: String(c.web.uri) }));
  return { queries: (gm.webSearchQueries || []).map(String), sources,
    hasSearchEntryPoint: !!gm.searchEntryPoint?.renderedContent };
}

/** One Gemini call returning content + usage + grounding. Throws errors with
 *  flags: emptyOutput (with usage/grounding), groundingUnavailable,
 *  modelUnavailable, thinkingConfigRejected. */
export async function callGeminiMeta(key, model, prompt, { maxTokens = 16000, grounding = false,
  thinkingLevel = 'LOW', system, fetchImpl = fetch, timeoutMs = 190000, beforeCall } = {}) {
  if (beforeCall) beforeCall();
  const payload = { systemInstruction: { parts: [{ text: system || 'You are a careful research agent for guitar tone. You separate sourced facts from guesses and reply with JSON only.' }] },
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { temperature: 0.35, maxOutputTokens: maxTokens } };
  if (thinkingLevel) payload.generationConfig.thinkingConfig = { thinkingLevel };
  if (grounding) payload.tools = [{ googleSearch: {} }];
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let res;
  try {
    res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      { method: 'POST', signal: ctl.signal, headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  } catch (e) {
    throw new Error(e?.name === 'AbortError'
      ? `Gemini did not reply within ${Math.round(timeoutMs / 1000)} seconds (timeout) for model ${model}.`
      : 'Could not reach Gemini from this browser, likely CORS or network. Agentic mode stops here; regular generation can still be tried.');
  } finally { clearTimeout(timer); }
  const data = await res.json().catch(() => null);
  const serverMsg = String(data?.error?.message || '').split(key).join('[key]').slice(0, 220);
  if (!res.ok || data?.error) {
    const status = res.ok ? (parseInt(data.error.code, 10) || 500) : res.status;
    const low = serverMsg.toLowerCase();
    let err;
    if (thinkingLevel && status === 400 && /thinking/.test(low)) {
      err = new Error(`Thinking configuration rejected by model ${model} (400); retrying without a thinking limit. ${serverMsg}`);
      err.thinkingConfigRejected = true;
    } else if (grounding && (status === 400 || status === 403) && /google_?search|grounding|tool|search/.test(low)) {
      err = new Error(`Google Search grounding is not available for this model/key (${status}), so agentic mode cannot research. This is not silently downgraded to regular generation: choose a Gemini model that supports grounding, check the project billing in AI Studio, or use Regular mode. ${serverMsg}`);
      err.groundingUnavailable = true;
    } else if (status === 404 || (status === 400 && /model/.test(low) && /(not found|not supported|unknown|invalid)/.test(low))) {
      err = new Error(`Model ${model} is not available for this key (${status}). Check the model name in AI Studio, or choose another model. ${serverMsg}`);
      err.modelUnavailable = true;
    } else err = providerError('gemini', status, serverMsg, model);
    err.status = status;
    throw err;
  }
  const cand = data?.candidates?.[0];
  const content = (cand?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
  const usage = data?.usageMetadata ? { promptTokens: num(data.usageMetadata.promptTokenCount, 0),
    outputTokens: num(data.usageMetadata.candidatesTokenCount, 0), totalTokens: num(data.usageMetadata.totalTokenCount, 0) } : null;
  const ground = parseGeminiGrounding(data);
  if (!content.trim() || cand?.finishReason === 'MAX_TOKENS') {
    const err = new Error(`Gemini replied empty/truncated (MAX_TOKENS) for model ${model}.`);
    err.emptyOutput = true; err.usage = usage; err.grounding = ground;
    throw err;
  }
  return { content, usage, grounding: ground };
}

export function agenticResearchPrompt(kind, request, brief, cloneTitles, round = 1, prior = '') {
  const L = ['You are a research agent for building one Hotone Ampero II Stage guitar preset. Use Google Search grounding. Write the JSON first and only: no opening prose, no markdown, no explanation outside the JSON.',
    'User request and tone brief (obey the brief; it defines section, role, guitar, gain, must-have and must-not-have effects):',
    request + briefText(brief)];
  if (round > 1 && prior) L.push('This is a deeper second research round. Verify and sharpen the first-round findings below, fill gaps, and correct anything the sources contradict:', prior.slice(0, 2500));
  if (kind === 'lagu') L.push("Task: research this song's guitar tone per section (intro, verse, chorus, bridge, solo as relevant), who plays guitar, the guitar role, gain character, signature effects, and how sections differ. Focus on the brief's target section if given.");
  else if (kind === 'rig') L.push('Task: research the original rig behind this tone: guitar and pickups, amp family and settings, pedals, recording approach, and what guitar forums or rig rundowns say. Separate sourced facts from guesses honestly.');
  else {
    L.push('Task: research Hotone Ampero II Stage specifics for this tone. Prefer community.hotone.com (official HOTONE tone clones) and Hotone manuals/documentation for the Ampero II Stage. Find relevant official clones and unit limits or quirks that matter for this preset.');
    L.push("IMPORTANT: the app's local catalog is the only source of truth for selectable clone names. Recommend clones ONLY from this exact list, copied exactly; never invent a clone title:");
    L.push((cloneTitles || []).map((t) => `- ${t}`).join('\n') || '- (no local clone candidates)');
  }
  L.push('Compact JSON shape: {"summary":"max 2 short sentences, under 600 characters","claims":[{"text":"one concrete claim, under 160 characters","basis":"sumber|dugaan"}],"toneTargets":{"gain":"short","ampFamily":"short","signatureFx":"short","space":"short","watchOut":"short"}}');
  L.push('At most 5 claims. Keep every toneTargets value under 80 characters. Compact JSON only; completeness of the JSON matters more than extra detail.');
  L.push('basis must be "sumber" only when a searched source actually supports the claim; otherwise "dugaan". If you cannot find reliable information about this specific song, say so in summary and mark claims dugaan. Never invent gear, settings, or signature effects.');
  return L.join('\n');
}
export function parseAgentFinding(text, grounding) {
  const obj = extractJson(text);
  const finding = { summary: '', claims: [], toneTargets: {},
    sources: grounding?.sources || [], queries: grounding?.queries || [],
    hasSearchEntryPoint: !!grounding?.hasSearchEntryPoint };
  if (obj) {
    finding.summary = String(obj.summary || '').slice(0, 900);
    if (Array.isArray(obj.claims)) finding.claims = obj.claims.slice(0, 5).map((c) => ({
      text: String(c?.text || c || '').slice(0, 220),
      basis: (c?.basis === 'sumber' && finding.sources.length) ? 'sumber' : 'dugaan',
    })).filter((c) => c.text);
    if (obj.toneTargets && typeof obj.toneTargets === 'object') finding.toneTargets = obj.toneTargets;
  }
  if (!finding.summary) finding.summary = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 1200);
  return finding;
}
export function findingText(label, f) {
  if (!f) return '';
  const L = [`[${label}] ${f.summary}`];
  for (const c of f.claims || []) L.push(`- (${c.basis === 'sumber' ? 'sourced' : 'guess'}) ${c.text}`);
  for (const [k, v] of Object.entries(f.toneTargets || {})) if (v) L.push(`- target ${k}: ${v}`);
  if (f.sources?.length) L.push(`- sources: ${f.sources.slice(0, 5).map((s) => `${s.title} <${s.uri}>`).join('; ')}`);
  return L.join('\n');
}
export function criticDeterministicIssues(preset, brief = {}) {
  const issues = [];
  if (preset.dsp > 85) issues.push(`Estimated DSP of about ${preset.dsp}% exceeds the 85% budget.`);
  const names = preset.blocks.map((b) => `${b.category}/${b.name}`).join(' | ').toLowerCase();
  const words = (txt) => String(txt || '').toLowerCase().split(/[,;/]+/).map((x) => x.trim()).filter((x) => x.length >= 3);
  for (const w of words(brief.mustNot)) if (names.includes(w)) issues.push(`Forbidden effect "${w}" still appears in the chain.`);
  for (const w of words(brief.mustHave)) if (!names.includes(w)) issues.push(`Must-have effect "${w}" is not in the chain yet.`);
  return issues;
}
const emptyRole = () => ({ calls: 0, promptTokens: 0, outputTokens: 0, totalTokens: 0, thinkingTokens: 0, groundingQueries: 0, costUsd: 0, models: {} });
export function agenticUsageText(u) {
  if (!u) return '';
  const fmt = (x) => x.toLocaleString('en-US');
  let txt = `${u.calls} API calls recorded, ${fmt(u.promptTokens)} tokens in, ${fmt(u.outputTokens)} tokens out, ${fmt(u.totalTokens)} total, ${u.groundingQueries} grounding queries recorded.`;
  if (u.roles) {
    const r = u.roles.research, d = u.roles.design;
    txt += ` Estimated token cost $${(r.costUsd + d.costUsd).toFixed(3)} (researchers ${r.calls} calls, ${fmt(r.totalTokens)} tokens including ${fmt(r.thinkingTokens)} thinking tokens, $${r.costUsd.toFixed(3)}; designer/critic ${d.calls} calls, ${fmt(d.totalTokens)} tokens including ${fmt(d.thinkingTokens)} thinking tokens, $${d.costUsd.toFixed(3)}), excluding grounding queries above the free quota.`;
  }
  return txt;
}

/** Full agentic run. onStep(key, state, detail, finding?) drives the UI.
 *  Returns the designed preset (same shape as generatePreset) plus
 *  .research {findings, failures, critic, usage, models, depth}. */
export async function runAgentic({ key, model, request, brief = {}, depth: depthKey = 'standar',
  researchModel = AGENTIC_DEFAULT_RESEARCH_MODEL, onStep = () => {}, fetchImpl }) {
  const depth = AGENTIC_DEPTHS[depthKey] || AGENTIC_DEPTHS.standar;
  const usage = { calls: 0, promptTokens: 0, outputTokens: 0, totalTokens: 0, groundingQueries: 0,
    roles: { research: emptyRole(), design: emptyRole() } };
  let thinkingUnsupported = false;
  const record = (role, usedModel, u, grounding) => {
    const r = usage.roles[role];
    if (u) {
      const thinking = Math.max(0, (u.totalTokens || 0) - (u.promptTokens || 0) - (u.outputTokens || 0));
      usage.promptTokens += u.promptTokens || 0; usage.outputTokens += u.outputTokens || 0;
      usage.totalTokens += u.totalTokens || ((u.promptTokens || 0) + (u.outputTokens || 0));
      r.promptTokens += u.promptTokens || 0; r.outputTokens += u.outputTokens || 0;
      r.totalTokens += u.totalTokens || ((u.promptTokens || 0) + (u.outputTokens || 0));
      r.thinkingTokens += thinking;
      r.costUsd += agenticTokenCost(usedModel, u.promptTokens, u.outputTokens, u.totalTokens);
      if (usedModel) r.models[usedModel] = (r.models[usedModel] || 0) + 1;
    }
    if (grounding) { usage.groundingQueries += (grounding.queries || []).length; r.groundingQueries += (grounding.queries || []).length; }
  };
  const guard = (role) => () => {
    if (usage.calls >= depth.maxCalls) throw new Error(`The ${depth.label} depth call limit (${depth.maxCalls}, including retries) has been reached.`);
    usage.calls++; usage.roles[role].calls++;
  };
  // One agent call with the v1.14.1 empty-reply retry (budget doubled to
  // 32000, compact-JSON reminder) and one thinking-config retry.
  const agentCall = async (usedModel, prompt, opts, role, stepKey) => {
    let maxTokens = opts.maxTokens, curPrompt = prompt, emptyRetried = false, thinkingRetried = false;
    for (;;) {
      try {
        const r = await callGeminiMeta(key, usedModel, curPrompt, { ...opts, maxTokens, fetchImpl,
          thinkingLevel: thinkingUnsupported ? null : 'LOW', beforeCall: guard(role) });
        record(role, usedModel, r.usage, r.grounding);
        return r;
      } catch (err) {
        if (err.usage || err.grounding) record(role, usedModel, err.usage, err.grounding);
        if (err.thinkingConfigRejected && !thinkingRetried) {
          thinkingRetried = true; thinkingUnsupported = true;
          onStep(stepKey, 'running', 'Thinking configuration rejected by this model; retrying without a thinking limit…');
          continue;
        }
        if (err.emptyOutput && !emptyRetried) {
          emptyRetried = true; maxTokens *= 2;
          curPrompt = `${prompt}\n\nIMPORTANT RETRY: the previous reply ran out of output budget before finishing. Reply with compact JSON only, JSON first, no opening prose, no markdown. Summary max 2 short sentences, at most 5 claims, every value short. Finish the JSON.`;
          onStep(stepKey, 'running', `Empty/truncated reply (MAX_TOKENS), retrying once with a ${maxTokens.toLocaleString('en-US')} token output budget and compact JSON…`);
          continue;
        }
        throw err;
      }
    }
  };
  const labels = Object.fromEntries(AGENT_STEPS.map((a) => [a.key, a.label]));
  for (const a of AGENT_STEPS) {
    const active = depth.researchers.includes(a.key) || a.key === 'design' || a.key === 'critic';
    onStep(a.key, active ? 'wait' : 'skip', active ? '' : `Not included at ${depth.label} depth.`);
  }
  const cloneTitles = cloneCandidatesFor(`${request} ${briefText(brief)}`, 14).map((c) => c.title);
  const findings = {}, failures = {};
  let groundingDead = null;
  for (let round = 1; round <= depth.rounds; round++) {
    for (const kind of depth.researchers) {
      onStep(kind, 'running', round > 1 ? 'Second research round, verifying the findings…' : 'Searching sources through Google Search grounding…');
      try {
        const prompt = agenticResearchPrompt(kind, request, brief, cloneTitles, round,
          findings[kind] ? findingText(labels[kind], findings[kind]) : '');
        const r = await agentCall(researchModel, prompt,
          { grounding: true, maxTokens: AGENTIC_RESEARCH_MAX_TOKENS }, 'research', kind);
        const f = parseAgentFinding(r.content, r.grounding);
        if (round > 1 && findings[kind]) {
          f.sources = findings[kind].sources.concat(f.sources);
          f.queries = findings[kind].queries.concat(f.queries);
          f.hasSearchEntryPoint = f.hasSearchEntryPoint || findings[kind].hasSearchEntryPoint;
        }
        findings[kind] = f; delete failures[kind];
        onStep(kind, 'done', `${f.summary}${f.claims.length ? `\nKlaim: ${f.claims.map((c) => `(${c.basis === 'sumber' ? 'sourced' : 'guess'}) ${c.text}`).join(' ')}` : ''}\nSumber terparse: ${f.sources.length}, query: ${f.queries.join('; ') || '-'}`, f);
      } catch (err) {
        failures[kind] = err.emptyOutput
          ? `${labels[kind]} still empty/truncated after the automatic retry with the output budget doubled to ${(AGENTIC_RESEARCH_MAX_TOKENS * 2).toLocaleString('id-ID')} tokens and thinking limited. Researcher model ${researchModel} used up its budget thinking/grounding before the JSON finished. Run again, pick a lighter Flash model for research, or shorten the brief. Continuing without this researcher.`
          : err.message;
        if (err.groundingUnavailable) groundingDead = err;
        onStep(kind, 'fail', failures[kind]);
        if (researchModel !== model && (err.modelUnavailable || err.groundingUnavailable)) {
          const dead = new Error(`Research model ${researchModel} is not available for this API key, so agentic research stops before a preset is made. This is not swapped silently: choose "Researchers use the selected model" to run again with ${model} for every agent, change the research model, or use Regular mode. Cause from Gemini: ${failures[kind]}`);
          dead.researchModelUnavailable = true; dead.usage = usage;
          throw dead;
        }
      }
    }
  }
  if (!Object.keys(findings).length) {
    const err = groundingDead || new Error(`All researchers failed (${Object.entries(failures).map(([k, v]) => `${labels[k]}: ${v}`).join(' ')}) The agentic run stops without a preset; try again or use Regular mode.`);
    err.usage = usage;
    throw err;
  }
  const researchBlock = ['HASIL RISET AGENT (klaim bersumber lebih dipercaya daripada dugaan; patuhi brief tone bila bertentangan):',
    ...depth.researchers.filter((k) => findings[k]).map((k) => findingText(labels[k], findings[k]))].join('\n');
  const designOpts = { provider: 'gemini', key, model, request, brief, fetchImpl,
    beforeCall: guard('design'), onUsage: (u, m) => record('design', m || model, u, null) };
  onStep('design', 'running', `Building the preset from the brief and ${Object.keys(findings).length} researcher findings…`);
  let preset = await generatePreset({ ...designOpts, extraContext: researchBlock,
    onStatus: (s) => onStep('design', 'running', s) });
  onStep('design', 'done', `Preset "${preset.name}" built and passed name and DSP validation.`);
  // Critic: deterministic checks + one model call, at most one repair round.
  onStep('critic', 'running', 'Checking the result against the brief, DSP, and research findings…');
  const critic = { verdict: 'ok', issues: [], fixes: [], repaired: false };
  try {
    const det = criticDeterministicIssues(preset, brief);
    const criticPrompt = ['You are the critic agent for one Hotone Ampero II Stage preset. Reply with JSON only, no markdown.',
      'User request and tone brief:', request + briefText(brief), '',
      'Research findings:', researchBlock, '',
      'Designed preset:', presetSummary(preset), '',
      `Deterministic checks already found: ${det.length ? det.join(' ') : 'no DSP or must/must-not violations.'}`,
      'Check: does the preset match the brief (section, role, gain, must-have, must-not-have, space), the sourced research, sensible DSP, and no wasteful blocks? Only flag real problems, not taste differences.',
      'JSON shape: {"verdict":"ok|perbaiki","issues":["..."],"fixes":["concrete fix instruction"]}'].join('\n');
    const cr = await agentCall(model, criticPrompt, { grounding: false, maxTokens: AGENTIC_CRITIC_MAX_TOKENS,
      system: 'You are a strict but fair preset critic. You reply with JSON only.' }, 'design', 'critic');
    const cobj = extractJson(cr.content) || {};
    critic.issues = det.concat(Array.isArray(cobj.issues) ? cobj.issues.map(String) : []);
    critic.fixes = Array.isArray(cobj.fixes) ? cobj.fixes.map(String) : [];
    critic.verdict = critic.issues.length ? 'perbaiki' : 'ok';
  } catch (err) {
    critic.issues = criticDeterministicIssues(preset, brief);
    critic.verdict = critic.issues.length ? 'perbaiki' : 'ok';
    critic.error = err.message;
  }
  if (critic.verdict === 'perbaiki' && depth.repair && usage.calls + 2 <= depth.maxCalls) {
    onStep('critic', 'running', 'Found real problems; running one targeted repair round…');
    try {
      preset = await generatePreset({ ...designOpts,
        extraContext: `${researchBlock}\n\nKOREKSI KRITIKUS AGENT (perbaiki ini, pertahankan yang sudah benar):\n- ${critic.issues.concat(critic.fixes).join('\n- ')}`,
        onStatus: (s) => onStep('critic', 'running', s) });
      critic.repaired = true;
      onStep('critic', 'done', `One repair round done. Original problems: ${critic.issues.join(' ')}`);
    } catch (err) {
      onStep('critic', 'done', `Repair failed (${err.message}); the original preset was kept. Problems: ${critic.issues.join(' ')}`);
    }
  } else {
    onStep('critic', 'done', critic.verdict === 'ok'
      ? 'No real problems against the brief, DSP, and research.'
      : `Issues noted without a repair round at this depth: ${critic.issues.join(' ')}${critic.error ? ` (Critic model failed: ${critic.error})` : ''}`);
  }
  const research = { mode: 'agentic-gemini', depth: depthKey, researchModel, designModel: model,
    at: new Date().toISOString(), findings, failures, critic, usage,
    costUsd: usage.roles.research.costUsd + usage.roles.design.costUsd };
  const notes = [...preset.notes,
    `Made with Gemini agentic mode (researchers ${researchModel}, designer/critic ${model}, ${depth.label} depth).`,
    agenticUsageText(usage)];
  if (critic.issues.length) notes.push(`Critic notes: ${critic.issues.join(' ')}${critic.repaired ? ' (one repair round ran)' : ''}`);
  return { ...preset, notes, research, usage };
}


// ---------------------------------------------------------------- rubric eval
// Ported from Ampero Sketch v1.13.0 (ampero-sketch-web.html): the user scores
// a generated preset by ear on six weighted dimensions (1 = far from target,
// 5 = nailed it), ticks complaint labels, and optionally records tweak
// distance and minutes to usable. No API call is made: scoring is manual and
// free. Entries live in localStorage of this browser only. "Save +
// buat ulang dengan koreksi" turns complaints into a correction block that
// rides along on the next generate (Biasa or Agentic) until cancelled. The
// golden set is the fixed song list for fair model/prompt comparison.
export const EVAL_DIMS = [
  { key: 'gain', label: 'Gain character', w: 25 },
  { key: 'voicing', label: 'Amp/cab voicing', w: 25 },
  { key: 'fx', label: 'Signature effects', w: 20 },
  { key: 'space', label: 'Delay/reverb space', w: 10 },
  { key: 'dynamic', label: 'Dynamics response', w: 10 },
  { key: 'ready', label: 'Readiness', w: 10 },
];
export const EVAL_COMPLAINTS = [
  { key: 'gainHigh', label: 'Too much gain', fix: 'Turunkan gain amp/drive secara nyata dan kurangi saturasi; targetkan karakter gain satu tingkat lebih bersih dari hasil sebelumnya.' },
  { key: 'gainLow', label: 'Not enough gain', fix: 'Naikkan gain amp/drive secara nyata; hasil sebelumnya terlalu bersih untuk targetnya.' },
  { key: 'ampWrong', label: 'Wrong amp family', fix: 'Ganti keluarga amp/cab ke yang sesuai karakter lagu; jangan pertahankan amp hasil sebelumnya.' },
  { key: 'modUnneed', label: 'Unneeded chorus/modulation', fix: 'Hapus chorus/modulasi yang tidak menjadi identitas lagu; jangan tambahkan modulasi hanya sebagai pengisi.' },
  { key: 'delayWet', label: 'Delay too wet', fix: 'Kurangi mix dan feedback delay secara nyata, atau hapus delay bila lagu tidak membutuhkannya.' },
  { key: 'reverbWet', label: 'Reverb too wet', fix: 'Kurangi mix dan decay reverb secara nyata; tone harus lebih kering dan dekat.' },
  { key: 'tooDry', label: 'Too dry', fix: 'Tambahkan ruang secukupnya: delay/reverb yang terasa tetapi tidak menenggelamkan nada.' },
  { key: 'gateCut', label: 'Gate cuts sustain', fix: 'Longgarkan threshold noise gate atau hapus gate; sustain dan nada pelan tidak boleh terpotong.' },
  { key: 'tooBright', label: 'Too bright', fix: 'Redam treble/presence dan frekuensi tinggi yang menusuk; voicing lebih hangat.' },
  { key: 'tooDark', label: 'Too dark', fix: 'Buka treble/presence dan kejelasan mid atas; hasil sebelumnya terlalu mendem.' },
  { key: 'dspOver', label: 'DSP over budget', fix: 'Pangkas blok sampai perkiraan DSP total maksimal 85 persen; buang blok paling tidak penting lebih dulu.' },
  { key: 'wasteBlock', label: 'Wasted block', fix: 'Buang blok yang tidak berkontribusi pada identitas tone; chain lebih ramping dan fokus.' },
];
export function evalScore(scores) {
  let total = 0;
  for (const d of EVAL_DIMS) total += Math.min(5, Math.max(1, num(scores?.[d.key], 3))) * d.w;
  return Math.round(total) / 100; // 1..5, weights 25/25/20/10/10/10
}
export function makeEvalEntry(ctx, { scores, complaintKeys = [], notes = '', tweakDistance = null, minutesToUsable = null } = {}, now = new Date()) {
  const cleanScores = {};
  for (const d of EVAL_DIMS) cleanScores[d.key] = Math.min(5, Math.max(1, Math.round(num(scores?.[d.key], 3))));
  const keys = complaintKeys.filter((k) => EVAL_COMPLAINTS.some((c) => c.key === k));
  return { id: String(now.getTime()) + Math.floor(Math.random() * 1e6), at: now.toISOString(),
    ideaId: ctx?.ideaId || null, ideaName: ctx?.ideaName || '',
    provider: ctx?.provider || 'not recorded', model: ctx?.model || '-',
    agenticDepth: ctx?.agenticDepth || null,
    agenticCalls: ctx?.agenticCalls != null ? ctx.agenticCalls : null,
    agenticModelMode: ctx?.agenticModelMode || null,
    agenticResearchModel: ctx?.agenticResearchModel || null,
    agenticDesignModel: ctx?.agenticDesignModel || null,
    agenticCostUsd: ctx?.agenticCostUsd != null ? ctx.agenticCostUsd : null,
    request: ctx?.request || '', brief: ctx?.brief || null,
    scores: cleanScores, score: evalScore(cleanScores), complaintKeys: keys,
    complaints: keys.map((k) => EVAL_COMPLAINTS.find((c) => c.key === k).label),
    notes: String(notes || '').trim(),
    tweakDistance: tweakDistance === '' || tweakDistance == null ? null : Number(tweakDistance),
    minutesToUsable: minutesToUsable === '' || minutesToUsable == null ? null : Number(minutesToUsable) };
}
export function evalAverages(log) {
  const groups = {};
  for (const e of log || []) {
    const k = `${e.provider || 'not recorded'} / ${e.model || '-'}`;
    const g = groups[k] || (groups[k] = { key: k, count: 0, scoreSum: 0, tweakSum: 0, tweakCount: 0 });
    g.count++; g.scoreSum += num(e.score, 0);
    if (e.tweakDistance != null && e.tweakDistance !== '') { g.tweakSum += num(e.tweakDistance, 0); g.tweakCount++; }
  }
  return Object.keys(groups).sort().map((k) => { const g = groups[k]; return { key: k, count: g.count,
    avgScore: Math.round(g.scoreSum / g.count * 100) / 100,
    avgTweak: g.tweakCount ? Math.round(g.tweakSum / g.tweakCount * 10) / 10 : null }; });
}
export function evalCsv(log) {
  const q = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  const head = ['time', 'preset', 'provider', 'model', 'final_score', ...EVAL_DIMS.map((d) => d.key),
    'complaints', 'tweak_distance', 'minutes_to_usable', 'notes', 'request',
    'agentic_depth', 'agentic_calls', 'agentic_model_mode',
    'agentic_research_model', 'agentic_design_model', 'agentic_cost_usd'];
  const rows = [head.map(q).join(',')];
  for (const e of log || []) rows.push([e.at, e.ideaName, e.provider, e.model, e.score,
    ...EVAL_DIMS.map((d) => (e.scores ? e.scores[d.key] : '')),
    (e.complaints || []).join('; '), e.tweakDistance, e.minutesToUsable, e.notes, e.request,
    e.agenticDepth, e.agenticCalls, e.agenticModelMode, e.agenticResearchModel,
    e.agenticDesignModel, e.agenticCostUsd].map(q).join(','));
  return rows.join('\n');
}
export function correctionTextFrom(entry) {
  const L = ['', `KOREKSI DARI PENILAIAN SEBELUMNYA (preset sebelumnya dinilai ${entry.score}/5 oleh pengguna; perbaiki keluhan ini, jangan ulangi):`];
  for (const k of entry.complaintKeys || []) {
    const c = EVAL_COMPLAINTS.find((x) => x.key === k);
    if (c) L.push(`- ${c.label}: ${c.fix}`);
  }
  if (entry.notes) L.push(`- Catatan pengguna: ${entry.notes}`);
  L.push('Pertahankan bagian yang sudah benar; ubah hanya yang dikeluhkan. Permintaan asal dan brief tone di atas tetap berlaku.');
  return L.join('\n');
}
export function defaultGolden() {
  return [{ id: 'golden-shine', title: 'Shine', artist: 'Collective Soul', section: '',
    request: 'Collective Soul - Shine',
    notes: 'First case: the generated result felt far from the target. Verse and chorus character differ a lot, so set the target section in the brief before generating, or score per section.',
    builtin: true }];
}

// ---------------------------------------------------------------- UI panel
const store = {
  get(k, fb = '') { try { return localStorage.getItem(LS + k) ?? fb; } catch { return fb; } },
  set(k, v) { try { localStorage.setItem(LS + k, v); } catch { /* private mode */ } },
  del(k) { try { localStorage.removeItem(LS + k); } catch { /* ignore */ } },
};
const field = (label, control, hint) => h('label', { class: 'ai-field' }, h('span', {}, label), control, hint ? h('small', {}, hint) : null);

export function drawAiPanel(root, { canApply, applyPreset, applySceneDiff, currentScene, toast }) {
  if (root.dataset.drawn) { root.querySelector('#ai-apply-note')?.replaceChildren(document.createTextNode(canApply() ? '' : 'Connect the pedal (or open the demo) first to apply a preset. Generation still works without the pedal.')); return; }
  root.dataset.drawn = '1';
  let preset = null, busy = false, pendingCorrection = '', lastGenMeta = null, cancelWait = null;
  const providerSel = h('select', { class: 'list', id: 'ai-provider' },
    Object.entries(PROVIDERS).map(([id, p]) => h('option', { value: id }, p.label)));
  providerSel.value = PROVIDERS[store.get('provider')] ? store.get('provider') : 'openrouter';
  const modelSel = h('select', { class: 'list', id: 'ai-model' });
  const modelCustom = h('input', { type: 'text', id: 'ai-model-custom', placeholder: 'Exact model name from the provider', autocomplete: 'off', spellcheck: false });
  const keyInput = h('input', { type: 'password', id: 'ai-key', placeholder: 'Paste your API key', autocomplete: 'off', spellcheck: false });
  const corsNote = h('p', { class: 'quiet', id: 'ai-cors' });
  const modeSel = h('select', { class: 'list', id: 'ai-mode' },
    h('option', { value: 'biasa' }, 'Regular (two stages)'),
    h('option', { value: 'agentic' }, 'Agentic Gemini (research first, then preset)'));
  modeSel.value = store.get('mode') === 'agentic' ? 'agentic' : 'biasa';
  const depthSel = h('select', { class: 'list', id: 'ai-depth' },
    Object.entries(AGENTIC_DEPTHS).map(([k, d]) => h('option', { value: k }, `${d.label} (usually ${d.typicalCalls} calls, max ${d.maxCalls})`)));
  depthSel.value = AGENTIC_DEPTHS[store.get('depth')] ? store.get('depth') : 'standar';
  const researchSel = h('select', { class: 'list', id: 'ai-research-model' },
    h('option', { value: 'flash' }, `Economical Flash researchers (${AGENTIC_DEFAULT_RESEARCH_MODEL})`),
    h('option', { value: 'sama' }, 'Researchers use the selected model'));
  researchSel.value = store.get('researchMode') === 'sama' ? 'sama' : 'flash';
  const agenticNote = h('p', { class: 'quiet', id: 'ai-agentic-note' });
  const stepsBox = h('ol', { class: 'ai-steps', id: 'ai-steps', hidden: true });
  const stepState = (key, state, detail, finding) => {
    stepsBox.hidden = false;
    let li = stepsBox.querySelector(`[data-agent="${key}"]`);
    if (!li) {
      const def = AGENT_STEPS.find((a) => a.key === key);
      li = h('li', { class: 'ai-step', 'data-agent': key },
        h('div', { class: 'ai-step-head' }, h('span', {}, def ? def.label : key), h('span', { class: 'ai-badge' })),
        h('div', { class: 'ai-step-detail' }));
      stepsBox.append(li);
    }
    li.dataset.state = state;
    li.querySelector('.ai-badge').textContent = { wait: 'waiting', running: 'running', done: 'done', fail: 'failed, run continues', skip: 'skipped' }[state] || state;
    if (detail != null) li.querySelector('.ai-step-detail').textContent = detail;
    if (finding?.sources?.length) {
      li.querySelector('.ai-sources')?.remove();
      li.append(h('ul', { class: 'ai-sources' }, finding.sources.slice(0, 8).map((src) =>
        h('li', {}, h('a', { href: src.uri, target: '_blank', rel: 'noopener noreferrer' }, src.title || src.uri)))));
    }
  };
  const refreshAgentic = () => {
    store.set('mode', modeSel.value); store.set('depth', depthSel.value); store.set('researchMode', researchSel.value);
    const agentic = modeSel.value === 'agentic';
    depthSel.disabled = researchSel.disabled = !agentic;
    if (!agentic) { agenticNote.textContent = ''; return; }
    if (providerSel.value !== 'gemini') {
      agenticNote.textContent = 'Agentic mode is Gemini only (its research uses Google Search grounding). Switch the provider to Gemini, or use Regular mode for other providers.';
      return;
    }
    const designModel = modelSel.value === '__custom' ? (modelCustom.value.trim() || 'custom model') : modelSel.value;
    const researchModel = researchSel.value === 'sama' ? designModel : AGENTIC_DEFAULT_RESEARCH_MODEL;
    const est = agenticEstimate(depthSel.value, designModel, researchModel);
    agenticNote.textContent = `The agent team uses your Gemini key: three researchers search sources through Google Search grounding, the Preset Designer builds from the brief and findings, and the Critic checks with at most one repair round (Standard/Deep). Estimate for this run (not a promise): usually ${est.typicalCalls} API calls, max ${est.maxCalls} including retries, ${est.researchCalls} grounded researcher calls. Researchers ${est.researchModel}, designer + critic ${est.designModel}. About ${est.estIn.toLocaleString('en-US')} tokens in and ${est.estOut.toLocaleString('en-US')} tokens out, token cost roughly $${est.tokenUsd.toFixed(3)} (researchers $${est.researchUsd.toFixed(3)} + designer/critic $${est.designUsd.toFixed(3)})${est.proxy ? ', partly using Flash pricing as a proxy' : ''}. Grounding queries estimated at ${est.groundingQueriesLow}-${est.groundingQueriesHigh}; free up to 5,000 queries/month on Gemini 3 and up, then $14 per 1,000 queries. Clones are only recommended from the local 262-title catalog, but still cannot be loaded over live edit.`;
  };
  const status = h('p', { class: 'ai-status', role: 'status' });
  const linkStatus = h('p', { class: 'quiet', id: 'ai-link-status', role: 'status', hidden: true });
  const result = h('div', { class: 'ai-result', hidden: true });
  const request = h('textarea', { id: 'ai-request', rows: 3, placeholder: 'E.g. Shine by Collective Soul, chorus riff, paste a Spotify/YouTube link, or: Mayer clean ballad with a touch of delay' });
  let linkCache = { text: '', promise: null, resolved: null }, linkTimer = null;
  const resolveRequestLink = () => {
    const text = request.value.trim();
    if (linkCache.text === text && linkCache.promise) return linkCache.promise;
    const link = detectMusicLink(text);
    if (!link) {
      linkStatus.hidden = true; linkStatus.textContent = '';
      const resolved = { link: null, meta: null, status: 'none', request: text, displayRequest: cleanRequestForDisplay(text), note: '' };
      linkCache = { text, promise: Promise.resolve(resolved), resolved };
      return linkCache.promise;
    }
    linkStatus.hidden = false;
    linkStatus.textContent = `Link ${link.provider === 'youtube' ? 'YouTube' : 'Spotify'} terdeteksi, membaca judul${link.provider === 'spotify' ? ' dan artisnya' : ' dan channel-nya'}…`;
    const promise = resolveMusicLink(text).then((resolved) => {
      if (linkCache.text === text) {
        linkCache.resolved = resolved;
        linkStatus.hidden = false;
        linkStatus.textContent = resolved.status === 'ok'
          ? `✓ ${resolved.note} This metadata is sent to the AI along with your description.`
          : resolved.note;
      }
      return resolved;
    });
    linkCache = { text, promise, resolved: null };
    return promise;
  };
  request.addEventListener('input', () => {
    if (linkTimer) clearTimeout(linkTimer);
    if (!detectMusicLink(request.value)) { linkStatus.hidden = true; linkStatus.textContent = ''; return; }
    linkTimer = setTimeout(resolveRequestLink, 600);
  });
  const briefInputs = {};
  const briefField = (key, label, placeholder) => {
    const input = h('input', { type: 'text', placeholder, value: store.get(`brief.${key}`) });
    input.addEventListener('input', () => store.set(`brief.${key}`, input.value));
    briefInputs[key] = input;
    return field(label, input);
  };
  const refreshProvider = () => {
    const id = providerSel.value, p = PROVIDERS[id];
    store.set('provider', id);
    modelSel.replaceChildren(...p.models.map((m) => h('option', { value: m }, m)), h('option', { value: '__custom' }, 'Other model (type it yourself)'));
    const saved = store.get(`model.${id}`);
    modelSel.value = p.models.includes(saved) ? saved : (saved ? '__custom' : p.models[0]);
    modelCustom.value = p.models.includes(saved) ? '' : saved;
    modelCustom.hidden = modelSel.value !== '__custom';
    keyInput.value = '';
    keyInput.placeholder = store.get(`key.${id}`) ? `${p.label} key saved (••••${store.get(`key.${id}`).slice(-4)}), paste to replace it` : `Paste your ${p.label} API key`;
    corsNote.textContent = p.cors;
    refreshAgentic();
  };
  providerSel.addEventListener('change', refreshProvider);
  modelSel.addEventListener('change', () => { modelCustom.hidden = modelSel.value !== '__custom'; refreshAgentic(); });
  modeSel.addEventListener('change', refreshAgentic);
  depthSel.addEventListener('change', refreshAgentic);
  researchSel.addEventListener('change', refreshAgentic);
  modelCustom.addEventListener('change', refreshAgentic);
  const saveKey = h('button', { type: 'button', onclick: () => {
    const v = keyInput.value.trim();
    if (v.length < 8) { status.textContent = 'That key looks too short; check it again.'; return; }
    store.set(`key.${providerSel.value}`, v); keyInput.value = ''; refreshProvider();
    status.textContent = `${PROVIDERS[providerSel.value].label} key saved in the localStorage of this browser only.`;
  } }, 'Save key');
  const clearKey = h('button', { type: 'button', onclick: () => { store.del(`key.${providerSel.value}`); refreshProvider(); status.textContent = 'Key removed from this browser.'; } }, 'Remove key');

  // ---- rubric evaluation, golden set, correction (Ampero Sketch v1.13.0)
  const loadJsonList = (k, fb) => { try { const v = JSON.parse(store.get(k) || 'null'); return Array.isArray(v) ? v : fb; } catch { return fb; } };
  const loadEvalLog = () => loadJsonList('evalLog.v1', []);
  const saveEvalLog = (log) => store.set('evalLog.v1', JSON.stringify(log));
  const loadGolden = () => loadJsonList('goldenSet.v1', defaultGolden());
  const saveGolden = (list) => store.set('goldenSet.v1', JSON.stringify(list));
  const downloadText = (name, text) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  };
  const correctionBanner = h('p', { class: 'ai-correction', id: 'ai-correction', hidden: true },
    'A correction from the previous scoring is active and will be sent with the next generation. ',
    h('button', { type: 'button', onclick: () => { pendingCorrection = ''; correctionBanner.hidden = true; status.textContent = 'Correction cancelled.'; } }, 'Cancel correction'));
  const evalBox = h('div', { class: 'ai-eval', id: 'ai-eval' });
  function renderEvalBox() {
    const log = loadEvalLog(), avgs = evalAverages(log), golden = loadGolden();
    const gsTitle = h('input', { type: 'text', placeholder: 'Title' });
    const gsArtist = h('input', { type: 'text', placeholder: 'Artist' });
    const gsSection = h('select', { class: 'list' },
      h('option', { value: '' }, 'Not set yet'),
      ...['intro', 'verse', 'chorus', 'bridge', 'solo', 'full song (all sections)'].map((v) => h('option', { value: v }, v)));
    const gsRequest = h('input', { type: 'text', placeholder: 'Artist - Title or a Spotify/YouTube link' });
    const gsNotes = h('input', { type: 'text', placeholder: 'e.g. clean tremolo verse, dry crunch chorus' });
    evalBox.replaceChildren(
      h('h3', {}, 'Evaluasi Generatif'),
      h('p', { class: 'quiet' }, 'Measure AI preset quality with a fixed rubric, not a passing impression. Score a generated result with the "Score this result" button under the preset. The log is stored locally in this browser, with no API calls and no extra cost.'),
      h('h4', {}, 'Rata-rata per provider/model'),
      ...(avgs.length ? avgs.map((g) => h('p', { class: 'ai-eval-row' },
        h('strong', {}, g.key), ` · ${g.count} penilaian · rata-rata ${g.avgScore.toFixed(2)}/5${g.avgTweak != null ? ` · tweak rata-rata ${g.avgTweak}` : ''}`))
        : [h('p', { class: 'quiet' }, 'No scores yet. Generate a preset, then score the result.')]),
      h('div', { class: 'buttons left' },
        h('button', { type: 'button', onclick: () => { downloadText('hompero-evaluation.json', JSON.stringify(loadEvalLog(), null, 2)); status.textContent = 'Evaluation log exported as JSON.'; } }, 'Export log (.json)'),
        h('button', { type: 'button', onclick: () => { downloadText('hompero-evaluation.csv', evalCsv(loadEvalLog())); status.textContent = 'Evaluation log exported as CSV.'; } }, 'Export log (.csv)')),
      h('h4', {}, 'Golden set lagu uji'),
      h('p', { class: 'quiet' }, 'A fixed set of songs for comparing prompts/models fairly. Set a target section per song; one preset for a whole song is often impossible when the tone differs between sections.'),
      ...(golden.length ? golden.map((g, i) => h('div', { class: 'ai-eval-row' },
        h('strong', {}, `${g.artist ? `${g.artist} - ` : ''}${g.title}`),
        h('span', { class: 'quiet' }, ` · Target section: ${g.section || 'not set yet'}${g.builtin ? ' · first case' : ''}${g.notes ? ` · ${g.notes}` : ''}`),
        h('div', { class: 'buttons left' },
          h('button', { type: 'button', onclick: () => {
            request.value = g.request || `${g.artist ? `${g.artist} - ` : ''}${g.title}`;
            if (g.section) briefInputs.section.value = g.section;
            request.dispatchEvent(new Event('input'));
            status.textContent = 'Golden set dimuat. Lengkapi brief lalu generate.';
          } }, 'Pakai di AI Preset'),
          h('button', { type: 'button', onclick: () => { const list = loadGolden(); list.splice(i, 1); saveGolden(list); renderEvalBox(); status.textContent = 'Test song removed.'; } }, 'Remove'))))
        : [h('p', { class: 'quiet' }, 'The golden set is empty. Add a test song below.')]),
      h('div', { class: 'ai-grid' },
        field('Song title', gsTitle), field('Artist', gsArtist),
        field('Target section', gsSection), field('Request / link (optional)', gsRequest)),
      field('Tone target notes', gsNotes),
      h('div', { class: 'buttons left' }, h('button', { type: 'button', onclick: () => {
        if (!gsTitle.value.trim()) { status.textContent = 'Enter the test song title first.'; return; }
        const list = loadGolden();
        list.push({ id: String(Date.now()) + Math.floor(Math.random() * 1e6), title: gsTitle.value.trim(),
          artist: gsArtist.value.trim(), section: gsSection.value,
          request: gsRequest.value.trim() || `${gsArtist.value.trim() ? `${gsArtist.value.trim()} - ` : ''}${gsTitle.value.trim()}`,
          notes: gsNotes.value.trim(), builtin: false });
        saveGolden(list); renderEvalBox(); status.textContent = 'Test song added to the golden set.';
      } }, 'Add to golden set')),
      h('h4', {}, 'Log penilaian'),
      ...(log.length ? log.map((e) => h('div', { class: 'ai-eval-row' },
        h('strong', {}, `${e.ideaName || '(unnamed)'} · ${num(e.score, 0).toFixed(2)}/5`),
        h('span', { class: 'quiet' }, ` · ${e.provider || '-'} / ${e.model || '-'} · ${String(e.at || '').slice(0, 10)}${e.complaints?.length ? ` · ${e.complaints.join(', ')}` : ''}${e.tweakDistance != null ? ` · tweak ${e.tweakDistance}` : ''}${e.notes ? ` · ${e.notes}` : ''}`),
        h('div', { class: 'buttons left' }, h('button', { type: 'button', onclick: () => {
          saveEvalLog(loadEvalLog().filter((x) => x.id !== e.id)); renderEvalBox(); status.textContent = 'Score removed.';
        } }, 'Remove score'))))
        : [h('p', { class: 'quiet' }, 'The scoring log is still empty.')]));
  }
  function evalForm(ctx) {
    const scores = {}; for (const d of EVAL_DIMS) scores[d.key] = 3;
    const chosen = new Set();
    const finalEl = h('strong', {}, `${evalScore(scores).toFixed(2)} / 5`);
    const scoreBtns = [];
    const refresh = () => {
      for (const b of scoreBtns) b.setAttribute('aria-pressed', String(scores[b.dataset.dim] === Number(b.dataset.val)));
      finalEl.textContent = `${evalScore(scores).toFixed(2)} / 5`;
    };
    const tweak = h('input', { type: 'number', min: 0, inputmode: 'numeric', placeholder: 'e.g. 7' });
    const minutes = h('input', { type: 'number', min: 0, inputmode: 'numeric', placeholder: 'e.g. 10' });
    const notes = h('textarea', { rows: 2, placeholder: 'What is furthest from the target?' });
    const box = h('div', { class: 'ai-eval-form' },
      h('h3', {}, `Score preset: ${ctx.ideaName || 'unnamed'}`),
      h('p', { class: 'quiet' }, `Provider/model: ${ctx.provider || 'not recorded'} / ${ctx.model || '-'}. Score 1 = far from target, 5 = nailed it. Weights: gain 25, voicing 25, signature effects 20, space 10, dynamics 10, readiness 10. Manual scoring after hearing it on the pedal; no API calls.`),
      ...EVAL_DIMS.map((d) => h('div', { class: 'ai-eval-dim' },
        h('span', {}, `${d.label} `, h('small', { class: 'quiet' }, `(${d.w}%)`)),
        h('span', { class: 'ai-eval-scores' }, [1, 2, 3, 4, 5].map((v) => {
          const b = h('button', { type: 'button', class: 'ai-eval-score', 'data-dim': d.key, 'data-val': v,
            'aria-pressed': String(v === 3), onclick: () => { scores[d.key] = v; refresh(); } }, String(v));
          scoreBtns.push(b); return b;
        })))),
      h('h4', {}, 'Keluhan'),
      h('div', { class: 'ai-eval-chips' }, EVAL_COMPLAINTS.map((c) =>
        h('button', { type: 'button', class: 'ai-eval-chip', 'aria-pressed': 'false', onclick: (ev) => {
          if (chosen.has(c.key)) chosen.delete(c.key); else chosen.add(c.key);
          ev.currentTarget.setAttribute('aria-pressed', String(chosen.has(c.key)));
        } }, c.label))),
      h('div', { class: 'ai-grid' },
        field('Tweak distance (parameters changed)', tweak),
        field('Minutes to usable (optional)', minutes)),
      field('Free notes', notes),
      h('p', {}, 'Final score: ', finalEl));
    const collect = () => makeEvalEntry(ctx, { scores, complaintKeys: [...chosen],
      notes: notes.value, tweakDistance: tweak.value.trim(), minutesToUsable: minutes.value.trim() });
    const save = () => { const entry = collect(); const log = loadEvalLog(); log.unshift(entry); saveEvalLog(log); return entry; };
    box.append(h('div', { class: 'buttons left' },
      h('button', { type: 'button', onclick: () => { box.remove(); } }, 'Cancel'),
      h('button', { type: 'button', onclick: () => {
        const entry = save(); box.remove(); renderEvalBox();
        status.textContent = `Score saved: ${entry.score.toFixed(2)}/5.`;
      } }, 'Save score'),
      h('button', { type: 'button', class: 'primary', onclick: () => {
        const entry = save(); box.remove(); renderEvalBox();
        pendingCorrection = correctionTextFrom(entry);
        correctionBanner.hidden = false;
        if (ctx.request) request.value = ctx.request;
        if (ctx.brief) for (const [k, el] of Object.entries(briefInputs)) if (ctx.brief[k] != null) el.value = ctx.brief[k];
        status.textContent = 'Correction ready. Press Generate to rebuild with the correction.';
      } }, 'Save + prepare regeneration with correction')));
    refresh();
    return box;
  }

  // ---- library of generated presets (localStorage, no keys)
  const libBox = h('div', { class: 'ai-eval', id: 'ai-library' });
  const libStorage = { get: (k) => store.get(k), set: (k, v) => store.set(k, v) };
  function renderLibrary() {
    const list = loadAiLibrary(libStorage);
    const fileInput = h('input', { type: 'file', accept: '.json,application/json', hidden: true });
    fileInput.addEventListener('change', async () => {
      const f = fileInput.files?.[0]; if (!f) return;
      try {
        const imported = importAiLibrary(await f.text());
        const merged = [...imported, ...loadAiLibrary(libStorage).filter((x) => !imported.some((y) => y.id === x.id))];
        saveAiLibrary(libStorage, merged); renderLibrary();
        status.textContent = `${imported.length} library presets imported (no API key).`;
      } catch (e) { status.textContent = e.message; }
    });
    libBox.replaceChildren(
      h('h3', {}, 'AI preset library'),
      h('p', { class: 'quiet' }, `Generated, offline-wizard, and imported presets are saved automatically in this browser's localStorage (max ${AI_LIBRARY_MAX} presets, safe limit ${(AI_LIBRARY_MAX_BYTES / 1000000).toFixed(1)} MB of text; browser localStorage is usually about 5 MB). Exports contain no API key.`),
      ...(list.length ? list.map((entry) => h('div', { class: 'ai-eval-row' },
        h('strong', {}, entry.name),
        h('span', { class: 'quiet' }, ` · ${entry.provider || '-'}${entry.model ? ` / ${entry.model}` : ''} · ${String(entry.savedAt || '').slice(0, 10)} · ${(entry.blocks || []).map((b) => b.name).join(' → ')}`),
        h('div', { class: 'buttons left' },
          h('button', { type: 'button', onclick: () => {
            try { preset = deserializePreset(entry); lastGenMeta = { ideaName: preset.name, provider: preset.provider, model: preset.model, request: preset.request, brief: {} };
              showResult(preset, lastGenMeta); status.textContent = `Library preset "${entry.name}" loaded. Apply it to the pedal if it fits.`; }
            catch (e) { status.textContent = e.message; }
          } }, 'Muat'),
          h('button', { type: 'button', onclick: () => {
            const name = prompt('New name for this library preset:', entry.name);
            if (!name?.trim()) return;
            const all = loadAiLibrary(libStorage); const hit = all.find((x) => x.id === entry.id);
            if (hit) hit.name = name.trim().slice(0, 40);
            try { saveAiLibrary(libStorage, all); renderLibrary(); status.textContent = 'Library preset renamed.'; } catch (e) { status.textContent = e.message; }
          } }, 'Rename'),
          h('button', { type: 'button', onclick: () => {
            saveAiLibrary(libStorage, loadAiLibrary(libStorage).filter((x) => x.id !== entry.id));
            renderLibrary(); status.textContent = 'Library preset deleted.';
          } }, 'Hapus'))))
        : [h('p', { class: 'quiet' }, 'The library is still empty. Generate, use the offline wizard, or import an AI result; it is saved here automatically.')]),
      h('div', { class: 'buttons left' },
        h('button', { type: 'button', onclick: () => { downloadText('hompero-ai-library.json', exportAiLibrary(loadAiLibrary(libStorage))); status.textContent = 'Library AI diekspor JSON tanpa API key.'; } }, 'Export library (.json)'),
        h('button', { type: 'button', onclick: () => fileInput.click() }, 'Import library (.json)'),
        fileInput));
  }
  function showResult(p, meta) {
    preset = p; lastGenMeta = meta;
    try { addToAiLibrary(libStorage, p); renderLibrary(); } catch (e) { status.textContent = e.message; }
    result.replaceChildren(...[
      h('pre', { class: 'ai-summary' }, presetSummary(p)),
      p.notes?.length ? h('ul', { class: 'ai-notes' }, p.notes.map((n) => h('li', {}, n))) : null,
      p.research ? h('div', { class: 'ai-research' },
        h('h3', {}, 'Agentic research and sources'),
        h('p', { class: 'quiet' }, `Depth ${AGENTIC_DEPTHS[p.research.depth]?.label || p.research.depth}, researchers ${p.research.researchModel}, designer/critic ${p.research.designModel}. ${agenticUsageText(p.research.usage)}`),
        AGENT_STEPS.slice(0, 3).filter((a) => p.research.findings[a.key]).map((a) => {
          const f = p.research.findings[a.key];
          return h('div', { class: 'ai-finding' }, h('strong', {}, a.label),
            h('p', {}, f.summary),
            f.claims.length ? h('ul', {}, f.claims.map((c) => h('li', {}, `(${c.basis === 'sumber' ? 'sourced' : 'guess'}) ${c.text}`))) : null,
            f.sources.length ? h('ul', { class: 'ai-sources' }, f.sources.slice(0, 10).map((src) =>
              h('li', {}, h('a', { href: src.uri, target: '_blank', rel: 'noopener noreferrer' }, src.title || src.uri))))
              : h('p', { class: 'quiet' }, 'No parsed sources for this researcher; its claims are treated as guesses.'),
            f.hasSearchEntryPoint ? h('p', { class: 'quiet' }, 'Google Search Suggestions were present in the grounding response, but their official HTML is not rendered as-is for display safety; the source links above are the provided path.') : null);
        }),
        h('p', { class: 'quiet' }, `Critic: ${p.research.critic.verdict}${p.research.critic.repaired ? ', one repair round ran' : ''}${p.research.critic.issues.length ? `. ${p.research.critic.issues.join(' ')}` : ''}`)) : null,
      p.scenes?.some((sc) => sc && Object.keys(sc.blocks || {}).length)
        ? h('p', { class: 'quiet' }, 'This preset has scene differences. "Apply to pedal" loads the chain, all scene names, and the differences of the scene that is playing. For another scene: switch scene on the Patch tab, come back here, and press "Apply this scene\'s differences". Hompero live messages can only change parameters/bypass of the active scene.')
        : null,
      h('p', { class: 'quiet', id: 'ai-apply-note' }, canApply() ? '' : 'Connect the pedal (or open the demo) first to apply the preset.'),
      h('div', { class: 'buttons left' },
        h('button', { type: 'button', class: 'primary', onclick: () => {
          if (!canApply()) { toast('Connect the pedal or open the demo first.'); return; }
          const notes = applyPreset(p);
          status.textContent = 'Preset applied to the pedal edit buffer. Not saved yet: press Save on the Patch tab if it sounds right, Undo to revert.';
          if (notes?.length) result.append(h('ul', { class: 'ai-notes' }, notes.map((n) => h('li', {}, n))));
        } }, 'Apply to pedal'),
        p.scenes?.some((sc) => sc && Object.keys(sc.blocks || {}).length)
          ? h('button', { type: 'button', onclick: () => {
            if (!canApply()) { toast('Connect the pedal or open the demo first.'); return; }
            if (!applySceneDiff) { status.textContent = 'The scene-difference path is not available in this build.'; return; }
            const notes = applySceneDiff(p);
            status.textContent = `Scene ${(currentScene ? currentScene() : 0) + 1} differences applied to the edit buffer. Not saved yet: press Save on the Patch tab to store them.`;
            if (notes?.length) result.append(h('ul', { class: 'ai-notes' }, notes.map((n) => h('li', {}, n))));
          } }, 'Apply this scene\'s differences') : null,
        h('button', { type: 'button', onclick: () => {
          result.querySelector('.ai-eval-form')?.remove();
          result.append(evalForm(meta || { ideaName: p.name, provider: p.provider, model: p.model, request: request.value, brief: {} }));
        } }, 'Score this result'))].filter(Boolean));
    result.hidden = false;
  }
  const generate = h('button', { type: 'button', class: 'primary big', onclick: async () => {
    if (busy) return;
    const id = providerSel.value;
    const model = modelSel.value === '__custom' ? modelCustom.value.trim() : modelSel.value;
    const key = keyInput.value.trim() || store.get(`key.${id}`);
    if (!request.value.trim()) { status.textContent = 'Enter a song or tone description first.'; return; }
    if (!model) { status.textContent = 'Enter the model name first.'; return; }
    if (!key) { status.textContent = `No ${PROVIDERS[id].label} API key yet. Paste your key above; it is stored only in this browser.`; return; }
    if (modeSel.value === 'agentic' && id !== 'gemini') {
      status.textContent = 'Agentic mode is Gemini only. Switch the provider to Gemini, or change the mode to Regular.';
      return;
    }
    store.set(`model.${id}`, model);
    busy = true; generate.disabled = true; result.hidden = true; stepsBox.replaceChildren(); stepsBox.hidden = true;
    cancelBtn.hidden = false;
    const brief = Object.fromEntries(Object.entries(briefInputs).map(([k, el]) => [k, el.value]));
    try {
      const linkResolved = await resolveRequestLink();
      request.value = linkResolved.displayRequest;
      const effectiveRequest = linkResolved.request + (pendingCorrection || '');
      if (modeSel.value === 'agentic') {
        status.textContent = `Agentic run at ${AGENTIC_DEPTHS[depthSel.value].label} depth started…`;
        preset = await Promise.race([runAgentic({ key, model, request: effectiveRequest, brief, depth: depthSel.value,
          researchModel: researchSel.value === 'sama' ? model : AGENTIC_DEFAULT_RESEARCH_MODEL,
          onStep: stepState }), cancelPromise()]);
        status.textContent = `Agentic preset ready. ${agenticUsageText(preset.usage)} Check the block chain, then apply it to the pedal.`;
      } else {
        preset = await Promise.race([generatePreset({ provider: id, key, model, request: effectiveRequest, brief, onStatus: (s) => { status.textContent = s; } }), cancelPromise()]);
        status.textContent = 'Preset ready. Check the block chain, then apply it to the pedal.';
      }
      if (linkResolved.note) preset = { ...preset, notes: [linkResolved.note, ...(preset.notes || [])], linkMeta: linkResolved.meta };
      lastGenMeta = { ideaName: preset.name, provider: preset.research ? 'gemini' : id, model,
        request: request.value, brief,
        agenticDepth: preset.research?.depth || null,
        agenticCalls: preset.research?.usage?.calls ?? null,
        agenticModelMode: preset.research ? (researchSel.value === 'sama' ? 'sama' : 'flash') : null,
        agenticResearchModel: preset.research?.researchModel || null,
        agenticDesignModel: preset.research?.designModel || null,
        agenticCostUsd: preset.research?.costUsd ?? null };
      showResult(preset, lastGenMeta);
    } catch (e) {
      status.textContent = e?.cancelled
        ? 'Generation cancelled. Late results will be ignored; API calls already running may still be billed by the provider. You can generate again.'
        : e.message;
    } finally { busy = false; generate.disabled = false; cancelBtn.hidden = true; cancelWait = null; }
  } }, 'Generate preset with AI');
  const cancelPromise = () => new Promise((_, reject) => { cancelWait = () => reject({ cancelled: true }); });
  const cancelBtn = h('button', { type: 'button', id: 'ai-cancel', hidden: true, onclick: () => { if (cancelWait) cancelWait(); } }, '✕ Cancel waiting for AI');

  const briefNow = () => Object.fromEntries(Object.entries(briefInputs).map(([k, el]) => [k, el.value]));
  const offlineBtn = h('button', { type: 'button', onclick: async () => {
    if (!request.value.trim()) { status.textContent = 'Enter a song or tone description first for the offline wizard.'; return; }
    const linkResolved = await resolveRequestLink();
    request.value = linkResolved.displayRequest;
    preset = offlineWizard(linkResolved.request, briefNow());
    if (linkResolved.note) preset = { ...preset, notes: [linkResolved.note, ...preset.notes] };
    lastGenMeta = { ideaName: preset.name, provider: 'offline', model: 'wizard-offline', request: request.value, brief: briefNow() };
    showResult(preset, lastGenMeta);
    status.textContent = 'Offline wizard preset ready (no API key, no internet). Check the block chain, then apply it to the pedal.';
  } }, 'Generate Offline (no API key)');
  const copyPromptBtn = h('button', { type: 'button', onclick: async () => {
    if (!request.value.trim()) { status.textContent = 'Enter a song or tone description first for Copy Prompt.'; return; }
    const linkResolved = await resolveRequestLink();
    request.value = linkResolved.displayRequest;
    const text = buildCopyPrompt(linkResolved.request + (pendingCorrection || ''), briefNow());
    try { await navigator.clipboard.writeText(text); status.textContent = 'AmperoSketch AI v1 prompt copied. Paste it into any AI chat, then paste the reply back through Import AI Result.'; }
    catch { importText.value = text; importBox.hidden = false; status.textContent = 'The browser blocked the clipboard; the prompt is shown in the import field to copy manually.'; }
  } }, 'Copy Prompt for another AI chat');
  const importText = h('textarea', { id: 'ai-import-text', rows: 8, placeholder: 'Paste the AI reply here: "# AmperoSketch AI v1" format or a JSON plan.' });
  const importBox = h('div', { class: 'ai-import', hidden: true },
    field('Import AI Result', importText, 'Slightly broken JSON is recovered (fences, trailing commas, truncation); blocks and parameters are validated with the same deterministic fixes as generation.'),
    h('div', { class: 'buttons left' }, h('button', { type: 'button', class: 'primary', onclick: () => {
      try {
        preset = parseAiResult(importText.value);
        lastGenMeta = { ideaName: preset.name, provider: 'import', model: preset.model, request: request.value, brief: briefNow() };
        showResult(preset, lastGenMeta);
        status.textContent = 'AI result imported and valid. Check the block chain, then apply it to the pedal.';
      } catch (e) { status.textContent = e.message; }
    } }, 'Import AI result')));
  const importBtn = h('button', { type: 'button', onclick: () => { importBox.hidden = !importBox.hidden; } }, 'Import AI Result');
  const sharePromptBtn = h('button', { type: 'button', onclick: async () => {
    if (!request.value.trim()) { status.textContent = 'Enter a song or tone description first for Share Prompt.'; return; }
    const linkResolved = await resolveRequestLink();
    downloadText('ampero-ai-prompt.txt', buildCopyPrompt(linkResolved.request + (pendingCorrection || ''), briefNow()));
    status.textContent = 'AmperoSketch AI v1 prompt downloaded as a .txt file.';
  } }, 'Share Prompt (.txt)');

  root.replaceChildren(h('div', { class: 'ai-panel chassis' },
    h('h2', {}, 'AI Preset ', h('span', { class: 'quiet' }, `Ampero Sketch AI in Hompero Studio v${AI_VERSION}`)),
    h('p', { class: 'note' }, 'Back up the pedal before applying an AI preset (menu ☰ → Back up the pedal). The preset is applied to the edit buffer of the active patch and is not saved until you press Save on the Patch tab. Undo reverts the whole apply.'),
    field('Tone request (one free-text field)', request,
      'Spotify/YouTube links are read through oEmbed when CORS allows. If that fails, generation still runs and title/artist are never invented.'),
    linkStatus,
    h('details', { class: 'ai-brief' }, h('summary', {}, 'Tone brief (optional, remembered in this browser)'),
      h('div', { class: 'ai-grid' },
        briefField('section', 'Song section', 'e.g. chorus / intro / solo'),
        briefField('role', 'Guitar role', 'e.g. rhythm / lead'),
        briefField('guitar', 'Guitar/pickup', 'e.g. PRS SE CE 24, bridge humbucker'),
        briefField('gain', 'Gain character', 'e.g. light crunch / tight high gain'),
        briefField('mustHave', 'Must-have effects', 'e.g. dotted-eighth delay'),
        briefField('mustNot', 'Must-not effects', 'e.g. chorus'),
        briefField('ambience', 'Ambience level', 'e.g. dry / wet'),
        briefField('notes', 'Notes', ''))),
    h('div', { class: 'ai-grid' },
      field('AI provider (your own key)', providerSel),
      field('Model', h('div', {}, modelSel, modelCustom)),
      field('API key', h('div', { class: 'ai-keyrow' }, keyInput, saveKey, clearKey),
        'The key is stored only in the localStorage of this browser, sent only to your chosen provider, and never included in backups/exports.')),
    corsNote,
    h('div', { class: 'ai-grid' },
      field('Generation mode', modeSel),
      field('Agentic depth', depthSel),
      field('Researcher model', researchSel)),
    agenticNote,
    correctionBanner,
    h('div', { class: 'buttons left' }, generate, cancelBtn, offlineBtn, copyPromptBtn, sharePromptBtn, importBtn),
    importBox,
    status, stepsBox, result, libBox, evalBox,
    h('p', { class: 'quiet' }, 'Generated routing is always serial and is applied to the scene that is playing. Clone/NAM blocks are not generated in this build (a capture cannot be loaded over live edit); the evaluation rubric, scoring log, complaint corrections, and golden set from Ampero Sketch are included below the preset result.')));
  refreshProvider();
  renderLibrary();
  renderEvalBox();
}
