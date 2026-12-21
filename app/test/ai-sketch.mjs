// node test/ai-sketch.mjs : Ampero Sketch AI core (custom build).
// JSON recovery, auto-fixes, two-stage generation with a fake provider,
// preset -> Hompero editor conversion, live-message safety, undo.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setLibrary, effect } from '../js/library.js';
import { decodePatch, analyseRouting } from '../js/stage.js';
import { PatchEditor } from '../js/edit.js';
import { LiveEditor, LIVE } from '../js/live.js';
import { DemoLink } from '../js/demo.js';
import { undoOn } from '../js/undo.js';
import { extractJson, candidatesFor, normalizePlan, applyParams, generatePreset, presetToOps, applyPresetToEditor, presetSummary } from '../js/ai-sketch.js';

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
setLibrary(JSON.parse(readFileSync(at('../data/library.json'), 'utf8')));
let n = 0; const ok = (cond, msg) => { assert.ok(cond, msg); n++; };

// ---- tolerant JSON recovery
assert.deepEqual(extractJson('```json\n{"a":1,}\n```'), { a: 1 }); n++;
assert.deepEqual(extractJson("Here is your preset: {'name':'X','blocks':[]} hope it helps"), { name: 'X', blocks: [] }); n++;
assert.deepEqual(extractJson('{"name":"Cut","tempo":94,"blocks":[{"slot":"A1","block":"DYN/Custom Gate"}'), { name: 'Cut', tempo: 94, blocks: [{ slot: 'A1', block: 'DYN/Custom Gate' }] }); n++;
assert.equal(extractJson('no json at all'), null); n++;

// ---- candidates: compact, no clone/NAM, amp+cab present
const cands = candidatesFor('Shine Collective Soul chorus riff crunch');
ok(cands.length >= 55 && cands.length <= 75, `candidates ${cands.length}`);
ok(cands.every((c) => !['CLONE', 'NAM'].includes(c.category)), 'no clone/nam candidates');
ok(cands.some((c) => c.category === 'AMP') && cands.some((c) => c.category === 'CAB'), 'amp+cab candidates');

// ---- auto-fixes: cab before amp, duplicate amp, clone skipped, order restored
const plan = normalizePlan({ name: 'Test', tempo: 94, master: 80, blocks: [
  { slot: 'A1', block: 'CAB/UK Vintage 4x12' },
  { slot: 'A2', block: 'AMP/Marshell 800' },
  { slot: 'A3', block: 'AMP/Black Twin' },
  { slot: 'A4', block: 'CLONE/BG JP2C CH3 With Cab' },
  { slot: 'A5', block: 'DYN/Custom Gate' },
  { slot: 'A6', block: 'DLY/Analog Delay M' },
] }, cands);
assert.deepEqual(plan.blocks.map((b) => b.name), ['Custom Gate', 'Marshell 800', 'UK Vintage 4x12', 'Analog Delay M']); n++;
assert.deepEqual(plan.blocks.map((b) => b.slot), ['A1', 'A2', 'A3', 'A4']); n++;
ok(plan.notes.some((x) => /clone/i.test(x)), 'clone skip noted');
ok(plan.notes.some((x) => /Second amp/i.test(x)), 'duplicate amp noted');
assert.deepEqual(plan.errors, []); n++;

// ---- stage 2 params: clamped, unknown dropped, string numbers accepted
const withParams = applyParams(plan, { params: { A2: { Gain: '250', Bogus: 3 }, A1: [{ name: 'Threshold', value: 35 }] } });
assert.equal(withParams.blocks[1].values.Gain, 100); n++;
assert.equal(withParams.blocks[0].values.Threshold, 35); n++;
ok(withParams.notes.some((x) => /Bogus/.test(x)), 'unknown param noted');

// ---- two-stage generation with a fake provider (stage 2 garbage -> defaults + note)
let calls = 0;
const fakeFetch = async (url, opts) => {
  calls++;
  const body = JSON.parse(opts.body);
  const prompt = body.messages[1].content;
  const content = prompt.includes('Set parameter values') ? 'sorry, no json'
    : JSON.stringify({ name: 'Fake Shine', tempo: 94, master: 80, blocks: [
      { slot: 'A1', block: 'DYN/Custom Gate' }, { slot: 'A2', block: 'DRV/Green Drive' },
      { slot: 'A3', block: 'AMP/Soloist 100 Crunch' }, { slot: 'A4', block: 'CAB/Voxy Green 2x12' },
      { slot: 'A5', block: 'DLY/Analog Delay M' }, { slot: 'A6', block: 'RVB/Small Plate' }] });
  return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }] }) };
};
const gen = await generatePreset({ provider: 'openrouter', key: 'test-key', model: 'openrouter/free',
  request: 'Shine Collective Soul', brief: { section: 'chorus', mustNot: 'chorus' }, fetchImpl: fakeFetch });
assert.equal(calls, 2); n++;
assert.equal(gen.blocks.length, 6); n++;
ok(gen.notes.some((x) => /factory default/.test(x)), 'stage2 garbage noted honestly');
ok(presetSummary(gen).includes('Soloist 100 Crunch'), 'summary names blocks');

// ---- preset -> ops conversion
const ops = presetToOps(withParams, 0);
assert.equal(ops[0].op, 'route'); n++;
ok(ops.some((o) => o.op === 'effect' && o.name === 'Marshell 800'), 'amp op');
ok(ops.some((o) => o.op === 'param' && o.name === 'Gain' && o.value === 100), 'param op');
assert.equal(ops.filter((o) => o.op === 'remove').length, 8); n++;

// ---- apply on a demo patch through PatchEditor, decode back
const demo = new DemoLink(JSON.parse(readFileSync(at('../data/library.json'), 'utf8')));
const raw = demo.original(0);
const e = new PatchEditor(raw);
applyPresetToEditor(e, withParams, 0);
const p = decodePatch(e.raw);
assert.equal(analyseRouting(p.routing).type, 'Serial'); n++;
assert.deepEqual(p.blocks.slice(0, 4).map((b) => effect(b.code).name), ['Custom Gate', 'Marshell 800', 'UK Vintage 4x12', 'Analog Delay M']); n++;
ok(p.blocks.slice(4).every((b) => b.empty), 'rest emptied');
assert.equal(p.scenes[0].tempo, 94); n++;
assert.equal(p.scenes[0].volume, 80); n++;
const gainId = effect(p.blocks[1].code).params.find((q) => q.name === 'Gain').id;
assert.equal(p.blocks[1].values[0][gainId], 100); n++;

// ---- live editor: every message is a known Hompero live command, undo works
const le = new LiveEditor(raw, 0);
applyPresetToEditor(le, withParams, 0);
ok(le.out.size > 10, `live messages ${le.out.size}`);
for (const [k, [cmd]] of le.out) ok(LIVE.has(cmd), `message ${k} cmd ${cmd.toString(16)} is a known live command`);
const back = new LiveEditor(le.raw, 0);
const undone = undoOn(back, raw, 0);
ok(undone === 'exact' || undone === 'scene', `undo result ${undone}`);

console.log(`ai-sketch: ${n} checks passed (core)`);

// ---- agentic mode with a fake Gemini (grounding, retry, critic, caps, cost)
import { runAgentic, agenticEstimate, agenticTokenCost, cloneCandidatesFor, AGENTIC_DEPTHS, CLONE_CATALOG } from '../js/ai-sketch.js';
assert.equal(CLONE_CATALOG.length, 262); n++;
ok(cloneCandidatesFor('Petrucci Dream Theater lead').some((c) => /JP2C/.test(c.title)), 'clone candidates from local catalog');
const est = agenticEstimate('standar', 'gemini-4-hydrogen', 'gemini-3.8-flash', '2026-12-19');
assert.equal(est.maxCalls, 12); n++;
assert.equal(est.typicalCalls, 8); n++;
ok(est.researchUsd > 0 && est.designUsd > est.researchUsd, 'per-role estimate split');
// hydrogen $1.50/$7.50: 1M in + 0.5M out + 0.5M thinking = 1.5 + 7.5 = $9
assert.equal(agenticTokenCost('gemini-4-hydrogen', 1e6, 5e5, 2e6, '2026-12-19'), 9); n++;
// flash promo price before 2027, doubled after
ok(agenticTokenCost('gemini-3.8-flash', 1e6, 0, 1e6, '2026-12-19') === 0.75, 'flash promo price');
ok(agenticTokenCost('gemini-3.8-flash', 1e6, 0, 1e6, '2027-02-01') === 1.5, 'flash post-promo price');

const geminiReply = (content, { chunks = true, queries = ['shine collective soul rig'] } = {}) => ({
  ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: content }] }, finishReason: 'STOP',
    groundingMetadata: { webSearchQueries: queries,
      groundingChunks: chunks ? [{ web: { uri: 'https://example.com/rig', title: 'Rig rundown' } }] : [],
      searchEntryPoint: { renderedContent: '<div>suggestions</div>' } } }],
    usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 200, totalTokenCount: 1500 } }) });
const finding = JSON.stringify({ summary: 'Soldano crunch, drop Db.', claims: [
  { text: 'Rickenbacker drop Db', basis: 'sumber' }, { text: 'No chorus on riff', basis: 'dugaan' }],
  toneTargets: { gain: 'crunch', ampFamily: 'Soldano' } });
const designPlan = JSON.stringify({ name: 'Shine Agentic', tempo: 94, master: 80, blocks: [
  { slot: 'A1', block: 'DYN/Custom Gate' }, { slot: 'A2', block: 'AMP/Soloist 100 Crunch' },
  { slot: 'A3', block: 'CAB/Voxy Green 2x12' }, { slot: 'A4', block: 'DLY/Analog Delay M' },
  { slot: 'A5', block: 'RVB/Small Plate' }] });

function fakeGemini({ criticIssues = [], emptyFirstResearcher = false, groundingDead = false } = {}) {
  const seen = [];
  let researcherCalls = 0, designCalls = 0;
  const fetchImpl = async (url, opts) => {
    const body = JSON.parse(opts.body);
    const prompt = body.contents[0].parts[0].text;
    seen.push({ url, body, prompt });
    if (body.tools) { // researcher with grounding
      researcherCalls++;
      if (groundingDead) return { ok: false, status: 403, json: async () => ({ error: { message: 'google_search grounding not enabled' } }) };
      if (emptyFirstResearcher && researcherCalls === 1) return { ok: true, status: 200, json: async () => ({
        candidates: [{ content: { parts: [] }, finishReason: 'MAX_TOKENS' }],
        usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 0, totalTokenCount: 3400 } }) };
      // rig researcher returns no chunks: its "sumber" claim must become dugaan
      return geminiReply(finding, { chunks: !prompt.includes('original rig') });
    }
    if (prompt.includes('critic agent')) return geminiReply(JSON.stringify(
      { verdict: criticIssues.length ? 'perbaiki' : 'ok', issues: criticIssues, fixes: criticIssues.map((i) => `Fix: ${i}`) }), { chunks: false, queries: [] });
    designCalls++;
    return geminiReply(prompt.includes('Set parameter values') ? '{"params":{"A2":{"Gain":48}}}' : designPlan, { chunks: false, queries: [] });
  };
  return { fetchImpl, seen, counts: () => ({ researcherCalls, designCalls }) };
}

// standar happy path: 3 researchers + design 2 + critic 1 = 6 calls, sources kept
{
  const fake = fakeGemini();
  const steps = [];
  const run = await runAgentic({ key: 'test', model: 'gemini-4-hydrogen', request: 'Shine Collective Soul chorus',
    brief: { mustNot: 'chorus' }, depth: 'standar', fetchImpl: fake.fetchImpl,
    onStep: (k, s) => steps.push(`${k}:${s}`) });
  assert.equal(run.blocks.length, 5); n++;
  assert.equal(run.usage.calls, 6); n++;
  assert.equal(run.usage.roles.research.calls, 3); n++;
  assert.equal(run.usage.roles.design.calls, 3); n++;
  ok(run.research.findings.lagu.sources[0].uri.includes('example.com'), 'grounding sources parsed');
  assert.equal(run.research.findings.lagu.claims[0].basis, 'sumber'); n++;
  assert.equal(run.research.findings.rig.claims[0].basis, 'dugaan'); n++; // no chunks -> dugaan
  ok(run.research.findings.hotone, 'hotone researcher ran');
  ok(fake.seen.some((x) => x.prompt.includes('community.hotone.com')), 'hotone prompt targets community site');
  ok(fake.seen.every((x) => !x.body.tools || x.body.generationConfig.thinkingConfig?.thinkingLevel === 'LOW'), 'researchers low thinking');
  ok(fake.seen.filter((x) => x.body.tools).every((x) => x.url.includes('gemini-3.8-flash')), 'researchers on Flash by default');
  ok(fake.seen.filter((x) => !x.body.tools).every((x) => x.url.includes('gemini-4-hydrogen')), 'designer/critic on selected model');
  assert.equal(run.research.critic.verdict, 'ok'); n++;
  ok(run.usage.groundingQueries >= 3, 'grounding queries counted');
  ok(run.research.costUsd > 0, 'cost computed');
  ok(steps.includes('critic:done') && steps.includes('design:done'), 'step progress reported');
  ok(run.notes.some((x) => /agentic/i.test(x)), 'agentic note on preset');
}

// empty researcher reply -> one retry at 32000 tokens, run still completes
{
  const fake = fakeGemini({ emptyFirstResearcher: true });
  const run = await runAgentic({ key: 'test', model: 'gemini-4-hydrogen', request: 'Shine',
    depth: 'standar', fetchImpl: fake.fetchImpl });
  assert.equal(fake.counts().researcherCalls, 4); n++; // 3 + 1 retry
  ok(fake.seen.some((x) => x.body.generationConfig.maxOutputTokens === 32000), 'retry budget doubled to 32000');
  ok(fake.seen.filter((x) => x.body.tools)[0].body.generationConfig.maxOutputTokens === 16000, 'researcher budget 16000');
  assert.equal(run.blocks.length, 5); n++;
}

// critic finds a real problem -> exactly one repair round (designer runs again)
{
  const fake = fakeGemini({ criticIssues: ['Delay terlalu basah untuk chorus'] });
  const run = await runAgentic({ key: 'test', model: 'gemini-4-hydrogen', request: 'Shine',
    depth: 'standar', fetchImpl: fake.fetchImpl });
  assert.equal(run.research.critic.repaired, true); n++;
  assert.equal(fake.counts().designCalls, 4); n++; // 2 + 2 repair
  ok(fake.seen.some((x) => x.prompt.includes('KOREKSI KRITIKUS')), 'repair prompt carries critic correction');
  ok(run.usage.calls <= AGENTIC_DEPTHS.standar.maxCalls, 'within standar call cap');
}

// hemat: only lagu+hotone, no repair even when critic complains
{
  const fake = fakeGemini({ criticIssues: ['Masalah nyata'] });
  const run = await runAgentic({ key: 'test', model: 'gemini-4-hydrogen', request: 'Shine',
    depth: 'hemat', fetchImpl: fake.fetchImpl });
  assert.equal(fake.counts().researcherCalls, 2); n++;
  ok(!run.research.findings.rig, 'rig researcher skipped at hemat');
  assert.equal(run.research.critic.repaired, false); n++;
  assert.equal(fake.counts().designCalls, 2); n++;
  ok(run.usage.calls <= AGENTIC_DEPTHS.hemat.maxCalls, 'within hemat call cap');
}

// mendalam: two research rounds
{
  const fake = fakeGemini();
  const run = await runAgentic({ key: 'test', model: 'gemini-4-hydrogen', request: 'Shine',
    depth: 'mendalam', fetchImpl: fake.fetchImpl });
  assert.equal(fake.counts().researcherCalls, 6); n++;
  ok(run.usage.calls <= AGENTIC_DEPTHS.mendalam.maxCalls, 'within mendalam call cap');
}

// grounding unavailable everywhere -> honest failure, no silent downgrade
{
  const fake = fakeGemini({ groundingDead: true });
  await assert.rejects(runAgentic({ key: 'test', model: 'gemini-3.8-flash', request: 'Shine',
    depth: 'hemat', researchModel: 'gemini-3.8-flash', fetchImpl: fake.fetchImpl }),
    /[Gg]rounding/); n++;
}
console.log(`ai-sketch agentic: ${n} checks passed (total)`);

// ---- Spotify/YouTube link metadata with fake fetch (never blocks generate)
import { detectMusicLink, cleanRequestForDisplay, parseSpotifyArtistFromHtml, resolveMusicLink } from '../js/ai-sketch.js';
{
  const spotifyUrl = 'https://open.spotify.com/track/1RKdVxcm267VdslzqY7msi?si=18d51dc028f4462c&utm_source=share&fbclid=abc';
  assert.equal(detectMusicLink(`tolong ${spotifyUrl} chorus`).provider, 'spotify'); n++;
  assert.equal(detectMusicLink('https://open.spotify.com/intl-id/album/AbC123?si=x').kind, 'album'); n++;
  assert.equal(detectMusicLink('spotify:track:AbC123').url, 'https://open.spotify.com/track/AbC123'); n++;
  assert.equal(detectMusicLink('https://www.youtube.com/shorts/abcDEF123_-?si=x').id, 'abcDEF123_-'); n++;
  assert.equal(detectMusicLink('https://youtu.be/abcDEF123_-?si=x').provider, 'youtube'); n++;
  assert.equal(cleanRequestForDisplay(`x ${spotifyUrl} y`), 'x https://open.spotify.com/track/1RKdVxcm267VdslzqY7msi y'); n++;
  assert.equal(cleanRequestForDisplay('https://example.com/a?si=1&utm_medium=x&fbclid=y&keep=2'), 'https://example.com/a?keep=2'); n++;
  assert.equal(cleanRequestForDisplay('https://www.youtube.com/watch?v=abc&si=x&utm_source=y'), 'https://www.youtube.com/watch?v=abc'); n++;
  assert.equal(parseSpotifyArtistFromHtml('<meta property="og:description" content="Rick Astley · Whenever You Need Somebody · Song · 1987">'), 'Rick Astley'); n++;
  assert.equal(parseSpotifyArtistFromHtml('<meta name="description" content="Listen to Shine on Spotify. Collective Soul · Song · 1994.">'), 'Collective Soul'); n++;
  assert.equal(parseSpotifyArtistFromHtml('<meta property="music:musician_description" content="Jeff Beck">'), 'Jeff Beck'); n++;
  assert.equal(parseSpotifyArtistFromHtml('<html><title>Spotify</title></html>'), ''); n++;

  // Spotify oEmbed title + page fallback artist
  const seen = [];
  const spotifyFetch = async (url) => {
    seen.push(url);
    if (url.startsWith('https://open.spotify.com/oembed?')) return { ok: true, status: 200,
      json: async () => ({ title: 'Shine' }) };
    if (url === 'https://open.spotify.com/track/1RKdVxcm267VdslzqY7msi') return { ok: true, status: 200,
      text: async () => '<meta name="description" content="Listen to Shine on Spotify. Collective Soul · Song · 1994.">' };
    throw new Error(`unexpected ${url}`);
  };
  const sp = await resolveMusicLink(`${spotifyUrl} riff chorus`, { fetchImpl: spotifyFetch });
  assert.equal(sp.status, 'ok'); n++;
  assert.equal(sp.meta.title, 'Shine'); n++;
  assert.equal(sp.meta.artist, 'Collective Soul'); n++;
  ok(sp.request.includes('Shine — Collective Soul'), 'resolved title/artist fed into request');
  ok(!/si=|utm_|fbclid/.test(sp.displayRequest), 'display request tracking cleaned');
  assert.equal(seen.length, 2); n++;

  // Spotify page fallback fails (CORS): title kept, artist not invented
  const spNoArtist = await resolveMusicLink(spotifyUrl, { fetchImpl: async (url) => {
    if (url.includes('/oembed?')) return { ok: true, status: 200, json: async () => ({ title: 'Shine' }) };
    throw new TypeError('Failed to fetch');
  } });
  assert.equal(spNoArtist.status, 'ok'); n++;
  assert.equal(spNoArtist.meta.artist, ''); n++;
  ok(/artist name could not be read/.test(spNoArtist.note) && /never invented/.test(spNoArtist.note), 'missing artist honest note');

  // YouTube oEmbed title + channel
  const yt = await resolveMusicLink('https://youtu.be/abcDEF123_-?si=tracking solo', { fetchImpl: async (url) => {
    assert.ok(url.startsWith('https://www.youtube.com/oembed?url='), 'youtube oembed url'); n++;
    return { ok: true, status: 200, json: async () => ({ title: 'Shine (Official Video)', author_name: 'Collective Soul' }) };
  } });
  assert.equal(yt.status, 'ok'); n++;
  assert.equal(yt.meta.artist, 'Collective Soul'); n++;
  ok(yt.request.includes('Shine (Official Video) — Collective Soul'), 'youtube title/channel fed into request');

  // Total link failure: raw request preserved, generation still runs on it
  const raw = `${spotifyUrl} riff chorus`;
  const failed = await resolveMusicLink(raw, { fetchImpl: async () => { throw new TypeError('Failed to fetch'); } });
  assert.equal(failed.status, 'failed'); n++;
  assert.equal(failed.request, raw); n++;
  ok(/could not be read/.test(failed.note) && /Generation still runs/.test(failed.note), 'failure note honest');
  let providerPrompt = '';
  const genAfterFail = await generatePreset({ provider: 'openrouter', key: 'test-key', model: 'openrouter/free',
    request: failed.request, brief: {}, fetchImpl: async (url, opts) => {
      providerPrompt = JSON.parse(opts.body).messages[1].content;
      const content = providerPrompt.includes('Set parameter values') ? '{"params":{}}'
        : JSON.stringify({ name: 'Tetap Jadi', tempo: 94, master: 80, blocks: [
          { slot: 'A1', block: 'AMP/Soloist 100 Crunch' }, { slot: 'A2', block: 'CAB/Voxy Green 2x12' }] });
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }] }) };
    } });
  assert.equal(genAfterFail.blocks.length, 2); n++;
  ok(providerPrompt.includes('open.spotify.com/track/'), 'raw link request reached provider after link failure');

  // No link: no fetch, request untouched
  const plain = await resolveMusicLink('clean ballad Mayer', { fetchImpl: async () => { throw new Error('must not fetch'); } });
  assert.equal(plain.status, 'none'); n++;
  assert.equal(plain.request, 'clean ballad Mayer'); n++;
}
console.log(`ai-sketch link metadata: ${n} checks passed (total)`);

// ---- rubric evaluation (v0.2.2, ported from Ampero Sketch v1.13.0)
import { EVAL_DIMS, EVAL_COMPLAINTS, evalScore, makeEvalEntry, evalAverages, evalCsv, correctionTextFrom, defaultGolden } from '../js/ai-sketch.js';
{
  assert.equal(EVAL_DIMS.reduce((s, d) => s + d.w, 0), 100); n++;
  assert.equal(EVAL_COMPLAINTS.length, 12); n++;
  assert.equal(evalScore({ gain: 5, voicing: 5, fx: 5, space: 5, dynamic: 5, ready: 5 }), 5); n++;
  assert.equal(evalScore({ gain: 1, voicing: 1, fx: 1, space: 1, dynamic: 1, ready: 1 }), 1); n++;
  assert.equal(evalScore({}), 3); n++; // defaults 3 like Ampero Sketch
  // weighted: gain5 voicing4 fx3 space2 dynamic2 ready4 = 125+100+60+20+20+40=365 -> 3.65
  assert.equal(evalScore({ gain: 5, voicing: 4, fx: 3, space: 2, dynamic: 2, ready: 4 }), 3.65); n++;
  assert.equal(evalScore({ gain: 99, voicing: -4 }), evalScore({ gain: 5, voicing: 1 })); n++; // clamped
  const entry = makeEvalEntry(
    { ideaName: 'Shine Agentic', provider: 'gemini', model: 'gemini-4-hydrogen', request: 'Shine chorus',
      brief: { section: 'chorus' }, agenticDepth: 'standar', agenticCalls: 6, agenticModelMode: 'flash',
      agenticResearchModel: 'gemini-3.8-flash', agenticDesignModel: 'gemini-4-hydrogen', agenticCostUsd: 0.22 },
    { scores: { gain: 2, voicing: 4, fx: 3, space: 2, dynamic: 3, ready: 4 },
      complaintKeys: ['gainHigh', 'delayWet', 'bogusKey'], notes: 'chorus riff kering',
      tweakDistance: '7', minutesToUsable: '' }, new Date('2026-12-20T08:00:00Z'));
  assert.equal(entry.score, 3); n++;
  assert.deepEqual(entry.complaintKeys, ['gainHigh', 'delayWet']); n++; // unknown dropped
  assert.deepEqual(entry.complaints, ['Too much gain', 'Delay too wet']); n++;
  assert.equal(entry.tweakDistance, 7); n++;
  assert.equal(entry.minutesToUsable, null); n++;
  assert.equal(entry.agenticCostUsd, 0.22); n++;
  const corr = correctionTextFrom(entry);
  ok(corr.includes('KOREKSI DARI PENILAIAN SEBELUMNYA') && corr.includes('3/5'), 'correction header with score');
  ok(corr.includes('Turunkan gain amp/drive') && corr.includes('Kurangi mix dan feedback delay'), 'complaint fixes in correction');
  ok(corr.includes('Catatan pengguna: chorus riff kering'), 'user note in correction');
  const plain = makeEvalEntry({ ideaName: 'Biasa', provider: 'openrouter', model: 'openrouter/free' },
    { scores: { gain: 4, voicing: 4, fx: 4, space: 4, dynamic: 4, ready: 4 }, tweakDistance: 3 });
  assert.equal(plain.agenticDepth, null); n++;
  const avgs = evalAverages([entry, plain, { ...plain, score: 2, tweakDistance: null }]);
  assert.equal(avgs.length, 2); n++;
  const orAvg = avgs.find((g) => g.key.startsWith('openrouter'));
  assert.equal(orAvg.count, 2); n++;
  assert.equal(orAvg.avgScore, 3); n++;
  assert.equal(orAvg.avgTweak, 3); n++;
  const csv = evalCsv([entry]);
  ok(csv.split('\n')[0].includes('"final_score"') && csv.split('\n')[0].includes('"agentic_cost_usd"'), 'csv header');
  ok(csv.includes('"Too much gain; Delay too wet"') && csv.includes('"0.22"'), 'csv row values');
  const golden = defaultGolden();
  assert.equal(golden[0].title, 'Shine'); n++;
  assert.equal(golden[0].builtin, true); n++;
  // stage 1 assumptions are kept and shown, not dropped
  const withAssump = normalizePlan({ name: 'X', assumptions: 'Tidak kenal lagu ini, dibangun dari gaya crunch.',
    blocks: [{ slot: 'A1', block: 'AMP/Soloist 100 Crunch' }, { slot: 'A2', block: 'CAB/Voxy Green 2x12' }] }, cands);
  ok(withAssump.notes[0].startsWith('AI assumptions: Tidak kenal lagu ini'), 'assumptions surfaced in notes');
}
console.log(`ai-sketch rubric: ${n} checks passed (total)`);

// ---- v0.3.0 parity: offline wizard, copy/import, library, scene diffs
import { offlineWizard, buildCopyPrompt, parseAiResult, sceneDiffWanted, normalizeSceneDiffs,
  parseSceneLines, sceneDiffToOps, applySceneDiffToEditor, serializePreset, deserializePreset,
  loadAiLibrary, addToAiLibrary, exportAiLibrary, importAiLibrary, AI_LIBRARY_MAX } from '../js/ai-sketch.js';
{
  // offline wizard: deterministic, no key, amp+cab, brief respected
  const off1 = offlineWizard('metal thrash high gain tight', { mustNot: 'chorus' });
  const off2 = offlineWizard('metal thrash high gain tight', { mustNot: 'chorus' });
  assert.deepEqual(off1.blocks.map((b) => b.name), off2.blocks.map((b) => b.name)); n++;
  ok(off1.blocks.some((b) => b.category === 'AMP') && off1.blocks.some((b) => b.category === 'CAB'), 'offline amp+cab');
  ok(off1.blocks.some((b) => /gate/i.test(b.name)), 'offline metal gate');
  ok(!off1.blocks.some((b) => /chorus/i.test(b.name)), 'offline mustNot chorus respected');
  ok(off1.notes.some((x) => /no API key/.test(x)), 'offline labeled');
  assert.equal(off1.provider, 'offline'); n++;
  const clean = offlineWizard('clean ballad mayer delay tipis', { gain: 'clean', ambience: 'kering' });
  ok(!clean.blocks.some((b) => ['DLY', 'RVB'].includes(b.category)), 'offline dry brief drops delay/reverb');
  const offScene = offlineWizard('full song verse chorus rock', { section: 'verse, chorus' });
  ok(offScene.scenes?.[1]?.name === 'Chorus', 'offline scene diff proposed');

  // copy prompt format
  const prompt = buildCopyPrompt('Shine Collective Soul chorus', { section: 'chorus', mustNot: 'chorus' });
  ok(prompt.includes('# AmperoSketch AI v1'), 'copy prompt header');
  ok(prompt.includes('routing: serial'), 'copy prompt serial');
  ok(prompt.includes('CATALOG') && prompt.includes('Marshell'), 'copy prompt catalog');
  ok(prompt.includes('scene2name'), 'copy prompt scene lines documented');
  ok(!/api[-_ ]?key/i.test(prompt.split('CATALOG')[0].replace('No CLONE', '')), 'copy prompt carries no key');

  // import text format incl scene lines, params remapped after auto-fix
  const imported = parseAiResult(`# AmperoSketch AI v1
name: Import Test
routing: serial
tempo: 94
master: 80
notes: tidak kenal lagu, dari gaya crunch
A1: CAB/UK Vintage 4x12
A2: AMP/Marshell 800
A2.Gain: 62
A3: DYN/Custom Gate
A3.Threshold: 30
A4: DLY/Analog Delay M
A4.Mix: 22
scene2name: Chorus
scene2: A4 on; A2.Gain=75`);
  assert.equal(imported.name, 'Import Test'); n++;
  assert.deepEqual(imported.blocks.map((b) => b.name), ['Custom Gate', 'Marshell 800', 'UK Vintage 4x12', 'Analog Delay M']); n++;
  assert.equal(imported.blocks[1].values.Gain, 62); n++;
  assert.equal(imported.scenes[1].name, 'Chorus'); n++;
  const delaySlot = imported.blocks.find((b) => b.category === 'DLY').slot;
  assert.equal(imported.scenes[1].blocks[delaySlot].enabled, true); n++;
  const ampSlot = imported.blocks.find((b) => b.category === 'AMP').slot;
  assert.equal(imported.scenes[1].blocks[ampSlot].params.Gain, 75); n++;
  // import JSON with fences/trailing commas/truncation recovery
  const importedJson = parseAiResult('```json\n{"name":"Json Import","tempo":100,"master":70,"blocks":[{"slot":"A1","block":"AMP/Black Twin"},{"slot":"A2","block":"CAB/Voxy Green 2x12"},],"params":{"A1":{"Volume":25}}}\n```');
  assert.equal(importedJson.blocks[0].values.Volume, 25); n++;
  assert.throws(() => parseAiResult('halo apa kabar'), /could not be read/); n++;
  assert.throws(() => parseAiResult('# AmperoSketch AI v1\nname: Kosong'), /no block lines/); n++;
  assert.throws(() => parseAiResult(''), /Paste an AI result/); n++;

  // scene diffs: wanted detection, normalization clamps, ops, live apply per scene
  ok(sceneDiffWanted('full song', { section: 'verse, chorus' }), 'scene wanted full song');
  ok(!sceneDiffWanted('chorus riff saja', { section: 'chorus' }), 'scene not wanted single section');
  const scPlan = normalizePlan({ name: 'SceneTest', blocks: [
    { slot: 'A1', block: 'DRV/Green Drive' }, { slot: 'A2', block: 'AMP/Marshell 800' }, { slot: 'A3', block: 'CAB/UK Vintage 4x12' }] }, cands);
  const diffs = normalizeSceneDiffs([{ name: 'VerseLongName' },
    { name: 'Chorus', blocks: { A1: { enabled: true }, A2: { params: { Gain: 250, Bogus: 1 } }, B6: { enabled: false } }, master: 90 }], scPlan);
  assert.equal(diffs[0].name, 'VerseLon'); n++; // max 8 chars
  assert.equal(diffs[1].blocks.A2.params.Gain, 100); n++; // clamped
  ok(!('Bogus' in diffs[1].blocks.A2.params), 'scene unknown param dropped');
  ok(!('B6' in diffs[1].blocks), 'scene unknown slot dropped');
  const scenePreset = { ...scPlan, scenes: diffs };
  const sops = sceneDiffToOps(scenePreset, 1);
  ok(sops.some((o) => o.op === 'param' && o.name === 'Gain' && o.scene === 1), 'scene diff param op');
  ok(sops.some((o) => o.op === 'power' && o.on === true), 'scene diff power op');
  assert.deepEqual(sceneDiffToOps(scenePreset, 0), []); n++;
  const parsedLines = parseSceneLines([{ key: 'scene2name', value: 'Solo' }, { key: 'scene2', value: 'A1 off; A2.Gain=70' }], scPlan);
  assert.equal(parsedLines[1].blocks.A1.enabled, false); n++;
  assert.equal(parsedLines[1].blocks.A2.params.Gain, 70); n++;
  // apply base + scene names on live editor scene 0, then diff while scene 1 active
  const le0 = new LiveEditor(raw, 0);
  const notes0 = applyPresetToEditor(le0, scenePreset, 0);
  ok(notes0.some((x) => /Scene 2 differences are not applied yet/.test(x)), 'other scene diff honestly deferred');
  for (const [k, [cmd]] of le0.out) ok(LIVE.has(cmd), `scene name message ${k} is known live`);
  const le1 = new LiveEditor(le0.raw, 1);
  applySceneDiffToEditor(le1, scenePreset, 1);
  for (const [k, [cmd]] of le1.out) ok(LIVE.has(cmd), `scene diff message ${k} is known live`);
  const pScene = decodePatch(le1.raw);
  assert.equal(pScene.scenes[1].name, 'Chorus'); n++;
  const ampPos = scenePreset.blocks.find((b) => b.category === 'AMP').pos;
  const gId = effect(pScene.blocks[ampPos].code).params.find((q) => q.name === 'Gain').id;
  assert.equal(pScene.blocks[ampPos].values[1][gId], 100); n++;

  // library CRUD, export/import without keys, limits
  const mem = new Map();
  const storage = { get: (k) => mem.get(k) ?? '', set: (k, v) => mem.set(k, v) };
  const withKey = { ...imported, apiKey: 'sk-secret-should-not-export', provider: 'gemini', model: 'gemini-4-hydrogen' };
  const { entry } = addToAiLibrary(storage, withKey, new Date('2026-12-20T10:00:00Z'));
  assert.equal(loadAiLibrary(storage).length, 1); n++;
  ok(!JSON.stringify(entry).includes('sk-secret'), 'library entry strips keys');
  const exported = exportAiLibrary(loadAiLibrary(storage));
  ok(!exported.includes('sk-secret') && !/apiKey/.test(exported), 'library export has no keys');
  const reimported = importAiLibrary(exported);
  assert.equal(reimported.length, 1); n++;
  const restored = deserializePreset(reimported[0]);
  assert.deepEqual(restored.blocks.map((b) => b.name), imported.blocks.map((b) => b.name)); n++;
  assert.equal(restored.scenes[1].name, 'Chorus'); n++;
  // rename + delete through storage list manipulation (same path UI uses)
  const list = loadAiLibrary(storage); list[0].name = 'Renamed';
  mem.set('library.v1', JSON.stringify(list));
  assert.equal(loadAiLibrary(storage)[0].name, 'Renamed'); n++;
  mem.set('library.v1', JSON.stringify(loadAiLibrary(storage).filter((x) => x.id !== entry.id)));
  assert.equal(loadAiLibrary(storage).length, 0); n++;
  assert.throws(() => importAiLibrary('bukan json'), /could not be read/); n++;
  ok(AI_LIBRARY_MAX === 100, 'library cap documented');
  const ser = serializePreset(imported);
  ok(ser.blocks.every((b) => b.category && b.name), 'serialized blocks complete');
}
console.log(`ai-sketch parity v0.3.0: ${n} checks passed (total)`);
