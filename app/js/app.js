// User interface: a display (scene + chain), a plate with the controls of the selected thing, and the pedal itself.
// The demo can be changed in every way. A real pedal is only read.
import { loadLibrary, getLibrary, effect, valueText, asRead, NOTE_DEFAULT, categoryName, categories, allEffects, loadEffectInfo, effectInfo } from './library.js';
import { posName, decodePatch, describeRouting, analyseRouting, checkPatch, fsName, isSlotFunction, midiText, lr, db, IN_CH, IN_SOURCES, OUT_TARGETS, SIDE_CHAIN } from './stage.js';
import { PatchEditor } from './edit.js';
import { STAGE, profileById } from './profile.js';
import { knob, fader, toggle, keys, stomp, treadle, select as pickList } from './controls.js';
import { settingsFor } from './settings.js';
import { eqMessage } from './globals.js';
import { drawSettings, settingWarnings } from './settings-view.js';
import { drawChain, colourOf, iconOf } from './chain.js';
import { h, svg } from './dom.js';
import { StageLink } from './link.js';
import { undoOn } from './undo.js';
import { NotLive } from './live.js';
import { DemoLink, BackupLink } from './demo.js';
import { makeBackup, patchFile, partialBackup } from './backup.js';
import { ReorderPlan, applyPlan, putBack } from './reorder.js';
import { profileOf } from './profile.js';
import { decodePrst } from './engine/prst.js';
import { drawFiles, KINDS } from './files-view.js';
import { prepareNam, prepareIr, slotName, NAME_MAX } from './files.js';
import * as T3K from './t3k.js';
import { bleAvailable } from './ble.js';
import { pickDevice } from './device-picker.js';
import { aboutBody } from './about.js';
import { isStockFirmware } from './engine/device.js';
import { startUpdateChecks } from './update.js';
import { sceneDiff, picked, applyCopy, alsoChanged } from './scenecopy.js';
import { drawAiPanel, applyPresetToEditor, applySceneDiffToEditor } from './ai-sketch.js?v=0.3.0'; // custom build: Ampero Sketch AI

const $ = (id) => document.getElementById(id);
const phone = matchMedia('(max-width: 760px)');
// On a computer the patch view needs about 880 px of height (chain, selected effect and footswitches). A laptop window is
// often lower (1920x1080 at 125 % = 730 px): scale the whole page down a little, as browser zoom 80 % would, so it all fits.
// Phones and tablets keep their own layouts (max-width 1180 px).
const FIT_H = 880, fit = () => { const z = innerWidth > 1180 ? Math.max(0.75, Math.min(1, innerHeight / FIT_H)) : 1; document.body.style.zoom = z < 1 ? z.toFixed(3) : ''; };
fit(); addEventListener('resize', fit);
const st = { raw: null, undo: [], tread: [0, 0, 0], expSel: 0, extra: {}, link: null, patch: null, index: null, fileName: null, scene: 0, sel: null, foot: 'stomp', names: [], lists: { ir: [], nam: [], clone: [] }, pages: null, group: 0, tab: 'chain', busy: false, skipAsk: false, stop: null };

// ---------------------------------------------------------------- names

/** Library name, or the name of the user file behind "User IR 3", "NAM Slot 3" or "Sound Clone 3". */
function blockName(b) {
  const name = effect(b.code)?.name ?? `Unknown (${b.code.toString(16)})`, m = /^(User IR|NAM Slot|Sound Clone)\s*(\d+)$/i.exec(name);
  return (m && st.lists[{ u: 'ir', n: 'nam', s: 'clone' }[m[1][0].toLowerCase()]][m[2] - 1]) || name;
}
const paramText = (p, v) => (p.name === 'Side Chain' ? SIDE_CHAIN[Math.round(v)] ?? String(v) : valueText(p, v));
/** What a quick knob or an expression target moves: {what, where, pos} or null. */
function target(pos, param) {
  if (pos === 0x0c) return { what: 'Patch volume', where: '' };
  if (pos === 0x0d) return { what: 'Patch tempo', where: '' };
  if (pos > 11) return null;
  const b = st.patch.blocks[pos];
  return b.empty ? { what: 'Nothing', where: `${posName(pos)} is empty`, pos } : { what: effect(b.code)?.params.find((p) => p.id === param)?.name ?? `Parameter ${param + 1}`, where: blockName(b), pos };
}
const expTargets = (e) => e.targets.map((t) => ({ ...t, t: target(t.pos, t.param) })).filter((x) => x.t);
function switchJob(f) {
  if (!isSlotFunction(f.code)) return fsName(f.code);
  const names = f.positions.map((q) => st.patch.blocks[q]).filter((b) => !b.empty).map(blockName);
  return names.length ? names.join(' + ') : 'No block chosen';
}
/** Who moves this block: footswitches, knobs, expression pedals. */
function usedBy(pos) {
  const p = st.patch;
  return [...p.footswitches.flatMap((f, i) => (f.positions.includes(pos) || f.code === pos ? [[`Footswitch ${i + 1}`, `fs:${i}`]] : [])), ...p.quick.flatMap((q, i) => (q.pos === pos ? [[`Knob ${i + 1}`, `knob:${i}`]] : [])),
    ...p.exp.flatMap((e, i) => (e.targets.some((t) => t.pos === pos) ? [[`EXP ${i + 1}`, `exp:${i}`]] : []))];
}

// ---------------------------------------------------------------- state

function show(raw, index, fileName = null) {
  const patch = decodePatch(raw);
  if (index !== st.index || fileName) Object.assign(st, { tread: [0, 0, 0], expSel: 0 });
  Object.assign(st, { raw, patch, index, fileName });
  if (!st.sel || !valid(st.sel)) st.sel = firstBlock();
  render();
}
const firstBlock = () => { const i = st.patch.blocks.findIndex((b) => !b.empty); return i < 0 ? 'in:0' : `block:${i}`; };
function valid(key) {
  const r = st.patch.routing, [k, n] = key.split(':');
  if (k === 'split') return r.split !== null && !r.serial;
  if (k === 'mix') return r.mix !== null;
  if (k === 'in') return n === '0' || (r.split === null && !r.serial);
  if (k === 'out') return n === '0' ? !r.serial : r.mix === null;
  return true;
}
const isControl = (key) => /^(fs|knob|exp)/.test(key ?? '');
const isEmptyPatch = (p) => p.blocks.every((b) => b.empty);

function select(key) {
  st.sel = key;
  renderChain(); renderDetail(); renderPedal();
  document.querySelector(`[data-key="${key}"]`)?.focus({ preventScroll: true });
}
function go(tab) {
  if (tab === 'settings' && onPedal()) st.pages = null; // they may have changed on the pedal
  st.tab = tab;
  if (phone.matches && st.patch) {
    if (tab === 'pedal' && !isControl(st.sel)) st.sel = 'fs:0';
    if (tab === 'chain' && isControl(st.sel)) st.sel = firstBlock();
  }
  render();
  scrollTo(0, 0);
  // On the phone the list is the whole page: start at the open patch.
  if (phone.matches && !$('side-patches').hidden) document.querySelector('#patches [aria-current=true]')?.scrollIntoView({ block: 'center' });
}

// ---------------------------------------------------------------- frame

function status(text, kind = '') { $('chip-text').textContent = text; $('chip').className = `chip ${kind}`; }
function render() {
  const has = Boolean(st.patch), inSettings = st.tab === 'settings', inFiles = st.tab === 'files', inAi = st.tab === 'ai';
  document.body.dataset.tab = st.tab;
  $('welcome').hidden = has || inSettings || inFiles || inAi; document.body.classList.toggle('start', !$('welcome').hidden);
  $('rig').hidden = !has || inSettings || inFiles || inAi;
  $('side-patches').hidden = inSettings || inFiles || inAi; $('side-groups').hidden = !inSettings;
  $('settings').hidden = !inSettings; $('files').hidden = !inFiles; $('ai').hidden = !inAi;
  document.querySelectorAll('[data-tab]').forEach((b) => { if (b !== document.body) b.setAttribute('aria-current', b.dataset.tab === st.tab || (b.dataset.tab === 'chain' && ['list', 'pedal'].includes(st.tab) && !phone.matches) ? 'page' : 'false'); });
  $('m-connect').hidden = Boolean(st.link) || !navigator.requestMIDIAccess; $('m-disconnect').hidden = !st.link; $('m-backup').disabled = !st.link; $('m-restore').hidden = !onPedal(); $('m-import').hidden = !canWrite();
  $('m-disconnect').textContent = st.link?.copy ? 'Close the backup' : st.link?.demo ? 'Close the demo' : 'Disconnect';
  renderList();
  if (inSettings) renderSettings();
  if (inFiles) renderFiles();
  if (inAi) drawAiPanel($('ai'), { canApply: () => canEdit(), toast, currentScene: () => st.scene,
    applyPreset: (preset) => { let notes = []; edit((e) => { notes = applyPresetToEditor(e, preset, st.scene); }); return notes; },
    applySceneDiff: (preset) => { let notes = []; edit((e) => { notes = applySceneDiffToEditor(e, preset, st.scene); }); return notes; } });
  if (!has) return;
  $('older').hidden = !st.patch.olderFile;
  const empty = isEmptyPatch(st.patch) && !canEdit();
  $('empty').hidden = !empty; $('rig').classList.toggle('is-empty', empty);
  paint();
}

// ---------------------------------------------------------------- editing: the demo, a backup, or the edit buffer of the pedal (never saved)

/** Stage or Ampero II (profile.js): the patch open now, else the device connected. */
const dev = () => st.patch?.profile ?? st.link?.profile ?? STAGE;
/** A01-1 … A60-5 on the Stage, A01-1 … A75-4 on the Ampero II. */
const patchLabel = (i, p) => (p?.label ? p : dev()).label(i);
const onPedal = () => Boolean(st.link && !st.link.demo && st.link.editing);
/** Whole patches can be written: the demo, or a Stage connected for editing (not a backup, not read only). */
const canWrite = () => Boolean(st.link && !st.link.copy && (st.link.demo || onPedal()) && st.link.restorePatch);
const isEmptyName = (n) => !n || /^empty( patch)?$/i.test(n.trim());
const canEdit = () => Boolean((st.link?.demo || (onPedal() && st.link.editing)) && !st.fileName);
const locked = () => ({ locked: !canEdit(), onLocked: () => toast(st.fileName ? 'A file opens for reading only.' : st.link && !st.link.demo && !st.link.editing ? `${dev().name}: read only.` : 'Read only.') });
let toastTimer, frame;
function toast(text) { const t = $('toast'); t.textContent = text; t.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 2600); }

/** One change. from = the part of the screen that holds the moving control: it is not redrawn during the gesture. */
function edit(fn, { from = '', first = true, undo: keep = true } = {}) {
  if (!canEdit()) { locked().onLocked(); return; }
  if (first && keep) { st.undo.push({ index: st.index, raw: st.raw, scene: st.scene }); if (st.undo.length > 60) st.undo.shift(); }
  const onIt = onPedal(), e = onIt ? st.link.editor(st.raw, st.scene) : new PatchEditor(st.raw);
  try { fn(e); } catch (x) { if (!(x instanceof NotLive)) throw x; toast(`${x.message.charAt(0).toUpperCase()}${x.message.slice(1)}.`); st.undo.pop(); paint(); return; }
  st.raw = e.raw; st.patch = decodePatch(e.raw);
  if (onIt) { setDirty(true); st.link.push(e.out, st.scene).then(() => e.reread && reread()).catch((x) => status(message(x), 'bad')); } else st.link.save(st.index, e.raw);
  cancelAnimationFrame(frame); frame = requestAnimationFrame(() => paint(from));
}
function paint(except = '') {
  if (!st.patch || st.tab === 'settings') return;
  if (!valid(st.sel)) st.sel = firstBlock();
  const focus = document.activeElement?.dataset?.ctl;
  renderChecks(); renderChain();
  if (except !== 'head') renderHead();
  if (except !== 'detail') renderDetail();
  if (except !== 'pedal') renderPedal();
  if (focus && document.activeElement?.dataset?.ctl !== focus) document.querySelector(`[data-ctl="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
}
function setDirty(on) { st.dirty = on; $('save').disabled = !on; }
/** Stores the patch on the pedal. Always asks: the version from before is gone. */
function openSave() {
  if (!onPedal() || st.busy) return;
  const old = st.names[st.index] || st.patch.name, name = h('input', { type: 'text', value: st.patch.name, maxLength: 16 }), note = h('p', { role: 'status' }), go = h('button', { type: 'submit', class: 'primary' }, `Save to ${patchLabel(st.index)}`);
  sheet('Save on the pedal', h('form', { onsubmit: async (ev) => {
    ev.preventDefault();
    if (!name.value.replace(/[^\x20-\x7e]/g, '').trim()) { note.textContent = 'Give the patch a name first.'; return; }
    const i = st.index; go.disabled = true; let ok = false;
    await run('Saving…', async () => {
      try { const raw = await st.link.savePatch(i, name.value); st.raw = raw; st.patch = decodePatch(raw); st.names[i] = st.patch.name; ok = true; } catch (e) { note.textContent = `Not saved. ${message(e)}`; throw e; }
    });
    go.disabled = false;
    if (ok) { setDirty(false); $('sheet').close(); render(); toast(`Saved in ${patchLabel(i)}.`); }
  } }, h('label', { class: 'field' }, h('span', {}, 'Name'), name), h('p', {}, `This replaces "${old}" in ${patchLabel(st.index)}. The version from before is lost, unless you have a backup.`), note, h('div', { class: 'buttons' }, h('button', { type: 'button', onclick: () => $('sheet').close() }, 'Cancel'), go)));
}
/** After a new effect the pedal may also change the routing: take its own version. */
async function reread() {
  const link = st.link, i = st.index, raw = await link.readPatch(i);
  if (st.link === link && st.index === i && !st.fileName && !link.pending.size && !link.pumping) { st.raw = raw; st.patch = decodePatch(raw); paint(); }
}
/** A scene chosen with the foot is not announced by the pedal: ask now and then. */
async function watch() {
  const link = st.link;
  if (!onPedal() || st.fileName || st.busy || st.stop || link.pumping || document.hidden) return;
  const n = await link.currentScene().catch(() => st.scene);
  if (st.link === link && !link.pumping && !st.busy && n !== st.scene) { st.scene = n; await reread(); render(); }
}
setInterval(watch, 1500);
const done = () => { cancelAnimationFrame(frame); paint(); };
async function undo() {
  const u = st.undo.pop();
  if (!u) return;
  if (onPedal()) {
    // live changes back to the patch before (undo.js); the pedal only takes changes to the patch that plays
    if (u.index !== st.index) { st.undo = st.undo.filter((x) => x.index === st.index); toast('That change was in another patch. Undo works on the patch that plays.'); render(); return; }
    if (u.scene !== st.scene) { st.undo.push(u); toast(`That change was made in ${st.patch.scenes[u.scene]?.name || `scene ${u.scene + 1}`}. Go back to that scene to undo it.`); return; }
    const e = st.link.editor(st.raw, st.scene);
    let r = false;
    try { r = undoOn(e, u.raw, st.scene); } catch (x) { if (!(x instanceof NotLive) && x.message !== 'not a number') throw x; } // nothing is sent when r is false
    if (!r) { st.undo.push(u); toast('This one cannot be undone on the pedal. Change it back by hand, or open the patch again to drop all changes.'); return; }
    st.raw = e.raw; st.patch = decodePatch(e.raw); setDirty(true);
    st.link.push(e.out, st.scene).then(() => (e.reread || r === 'scene') && reread()).catch((x) => status(message(x), 'bad'));
    if (r === 'scene') toast('Undone in this scene. The block put back starts again from scene 1\'s values in the other scenes.');
    render(); return;
  }
  st.link.save(u.index, u.raw);
  st.names[u.index] = decodePatch(u.raw).name;
  if (u.index !== st.index) { await openPatch(u.index); return; }
  st.raw = u.raw; st.patch = decodePatch(u.raw); render();
}
// A change in scene 1 reaches every scene that still follows it (manual p. 51): the patch keeps that per value, see FLAGS in stage.js.
/** A control whose value belongs to the scene. The dots on its ring are the values of the other scenes. */
const dial = (make, o, all, put, from) => make({ ...o, ...locked(), value: all[st.scene], marks: all.flatMap((v, i) => (i !== st.scene && Math.abs(v - all[st.scene]) > 1e-4 ? [{ v, title: `${st.patch.scenes[i].name}: ${o.text(v)}` }] : [])),
  onInput: (v, first) => edit((e) => put(e, [st.scene], v), { from, first }), onEnd: done });

// ---------------------------------------------------------------- checks: one chip, marks on the blocks, details on demand

let hints = [];
function renderChecks() {
  const all = st.patch.scenes.map((_, i) => checkPatch(st.patch, i, effect)), found = new Map();
  all.forEach((list, i) => list.forEach((c) => { const f = found.get(c.text) ?? { ...c, scenes: [] }; f.scenes.push(i); found.set(c.text, f); }));
  hints = [...found.values()];
  const main = hints.filter((c) => c.level !== 'info'), chip = $('check-chip');
  chip.hidden = !main.length || isEmptyPatch(st.patch);
  chip.classList.toggle('bad', main.some((c) => c.level === 'bad'));
  $('check-count').textContent = `${main.length} to check`;
}
const flagged = () => new Set(hints.filter((c) => c.level !== 'info' && c.pos !== undefined && c.scenes.includes(st.scene)).map((c) => c.pos));
function openChecks() {
  const where = (c) => (c.scenes.length === dev().scenes ? 'All scenes' : `${c.scenes.length > 1 ? 'Scenes' : 'Scene'} ${c.scenes.map((i) => i + 1).join(', ')}`);
  sheet('Things to check', h('ul', { class: 'checks' }, hints.filter((c) => c.level !== 'info').map((c) => h('li', {}, h('span', { class: `mark ${c.level}`, 'aria-hidden': 'true' }, '!'),
    h('div', {}, h('b', {}, c.level === 'bad' ? 'Can be silent' : 'May sound wrong'), h('p', {}, c.text), h('span', { class: 'quiet' }, where(c))),
    c.pos !== undefined && !st.patch.blocks[c.pos].empty && h('button', { type: 'button', onclick: () => { $('sheet').close(); st.tab = 'chain'; st.scene = c.scenes[0]; st.sel = `block:${c.pos}`; render(); } }, 'Show')))));
}

// ---------------------------------------------------------------- display: name, scenes, chain

function renderHead() {
  const p = st.patch, vol = p.scenes.map((s) => s.volume), bpm = p.scenes.map((s) => s.tempo);
  $('patch-label').textContent = st.fileName ? 'FILE' : patchLabel(st.index);
  $('patch-name').textContent = p.name || 'No name';
  $('rename').hidden = !canEdit(); $('undo').hidden = !canEdit(); $('save').hidden = !canEdit() || !onPedal(); $('save').disabled = !st.dirty; $('undo').disabled = !st.undo.length;
  $('meters').replaceChildren(dial(knob, { id: 'vol', label: 'Volume', min: 0, max: 100, def: 50, text: String }, vol, (e, n, v) => e.volume(n, v), 'head'),
    dial(knob, { id: 'bpm', label: 'Tempo', min: 40, max: 300, def: 120, text: String }, bpm, (e, n, v) => e.tempo(n, v), 'head'));
  $('scenes').replaceChildren(...p.scenes.map((x, i) => h('button', { type: 'button', 'aria-pressed': String(i === st.scene), 'data-ctl': `scene-${i}`, onclick: () => toScene(i), oncontextmenu: (e) => { e.preventDefault(); sceneMenu(e, i); } }, h('i', {}, i + 1), h('span', {}, x.name))));
}
async function toScene(i) {
  if (!onPedal() || st.fileName) { st.scene = i; paint(); return; }
  if (st.busy || i === st.scene) return;
  st.busy = true;
  try { await st.link.goScene(i); st.scene = await st.link.currentScene(); await reread(); } catch (e) { status(message(e), 'bad'); } finally { st.busy = false; }
  paint();
}

const ROUTES = { Parallel: ['M2 4H26M2 12H26', 'Two separate chains'], Serial: ['M2 4H26V8H2V12H26', 'Chain A, then chain B'], 'Split-Mix': ['M2 4H26M8 4V12H20V4', 'Split and join again'],
  'Y-A/B': ['M2 4H26M10 4V12H26', 'One input, two outputs'], 'A/B-Y': ['M2 4H26M2 12H18V4', 'Two inputs, one output'] };
function renderChain() {
  const [k, n] = st.sel.split(':'), p = st.patch, type = analyseRouting(p.routing).type;
  const linked = k === 'fs' ? [...p.footswitches[n].positions, ...(p.footswitches[n].code < 12 ? [p.footswitches[n].code] : [])] : k === 'knob' ? [p.quick[n].pos] : k === 'exp' ? p.exp[n].targets.map((t) => t.pos) : [];
  $('chain').replaceChildren(drawChain(p, { scene: st.scene, selected: st.sel, linked: new Set(linked), flagged: flagged(), compact: phone.matches, nameOf: blockName, onSelect: select, onMenu: (key, ev) => blockMenu(key, ev),
    onMove: canEdit() ? (a, b) => { if (a === b) { renderChain(); return; } st.sel = `block:${b}`; edit((e) => e.swap(a, b)); } : null }));
  $('chain-text').textContent = describeRouting(p.routing);
  $('routes').replaceChildren(...Object.entries(ROUTES).map(([name, [d, tip]]) => h('button', { type: 'button', title: tip, 'aria-pressed': String(type === name || (name === 'Parallel' && type === 'Chain A only')), 'data-ctl': `route-${name}`, onclick: () => edit((e) => e.route(name)) },
    svg('svg', { viewBox: '0 0 28 16', 'aria-hidden': 'true' }, svg('path', { d })), h('span', {}, name))));
}

/** Table of all blocks and scenes, on demand. */
function openCompare() {
  const p = st.patch, rows = [];
  for (const b of p.blocks.filter((x) => !x.empty)) {
    rows.push(h('tr', { class: 'group' }, h('th', { scope: 'row' }, blockName(b)), b.on.map((v) => h('td', { class: v ? 'lit' : 'none' }, v ? 'On' : 'Off'))));
    for (const q of effect(b.code)?.params ?? []) {
      const v = b.values.map((x) => x[q.id]);
      if (v.some((x) => Math.abs(x - v[0]) > 1e-4)) rows.push(h('tr', {}, h('th', { scope: 'row' }, q.name), v.map((x, i) => h('td', {}, paramText(asRead(q, b.values[i]), x)))));
    }
  }
  for (const [name, f] of [['Patch volume', 'volume'], ['Tempo', 'tempo']]) rows.push(h('tr', { class: 'group' }, h('th', { scope: 'row' }, name), p.scenes.map((s) => h('td', {}, String(s[f])))));
  sheet('Compare scenes', h('p', { class: 'quiet' }, 'Parameters are listed only when they change between scenes.'), h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, ''), p.scenes.map((s) => h('th', { scope: 'col' }, s.name)))), h('tbody', {}, rows))));
}
// ---------------------------------------------------------------- copy a scene into another (scenecopy.js)

const sceneTitle = (n) => { const s = st.patch.scenes[n].name; return s === `Scene ${n + 1}` ? s : `Scene ${n + 1} · ${s}`; };
function sceneMenu(e, i) {
  const N = st.patch.scenes.length, others = Array.from({ length: N }, (_, n) => n).filter((n) => n !== i), name = st.patch.scenes[i].name;
  popMenu(e, [[`Copy ${name} into…`], ...others.map((n) => [`→ ${sceneTitle(n)}`, () => openCopyScene(i, n)]), 'hr',
    [`Make ${name} like…`], ...others.map((n) => [`← ${sceneTitle(n)}`, () => openCopyScene(n, i)]), 'hr', ['Compare scenes', openCompare]]);
}
/** The dialog: from, to, and per block what changes; each block and each value can be left out. */
function openCopyScene(from = st.scene, to = (st.scene + 1) % st.patch.scenes.length) {
  if (!st.patch) return;
  const N = st.patch.scenes.length, skip = new Set(), open = new Set(), paramsOf = (c) => effect(c)?.params ?? [];
  const pick = (sel, fn) => h('select', { onchange: (ev) => { fn(+ev.target.value); skip.clear(); open.clear(); draw(); } }, st.patch.scenes.map((_, n) => h('option', { value: n, selected: n === sel }, sceneTitle(n))));
  const top = h('div', { class: 'cp-top' }), quick = h('div', { class: 'cp-quick' }), list = h('div', { class: 'cp-list' }), extra = h('div', { class: 'cp-extra' }), note = h('p', { class: 'cp-note' }), name = h('input', { type: 'checkbox', onchange: () => count() });
  const go = h('button', { type: 'button', class: 'primary', onclick: () => copy() });
  const box = (key, chip = false) => h('input', { type: 'checkbox', checked: !skip.has(key), onchange: (ev) => { if (ev.target.checked) skip.delete(key); else skip.add(key); if (!chip) draw(); else count(); } });
  let diff;
  function draw() {
    top.replaceChildren(h('span', {}, 'From'), pick(from, (v) => { from = v; }), h('span', { class: 'cp-arrow' }, '→'), h('span', {}, 'to'), pick(to, (v) => { to = v; }));
    quick.replaceChildren(h('span', {}, `Or make ${st.patch.scenes[to].name} like:`), ...st.patch.scenes.flatMap((s, n) => n === to ? [] : h('button', { type: 'button', 'aria-pressed': String(n === from), onclick: () => { from = n; skip.clear(); open.clear(); draw(); } }, s.name)));
    if (from === to) { list.replaceChildren(h('p', { class: 'quiet pad' }, 'Choose two different scenes.')); extra.replaceChildren(); count(); return; }
    diff = sceneDiff(st.patch, from, to, paramsOf);
    const rows = [...diff.blocks].sort((a, b) => (b.power || b.values.length ? 1 : 0) - (a.power || a.values.length ? 1 : 0));
    list.replaceChildren(...rows.map((d) => {
      const b = d.block, k = `${d.pos}`, off = skip.has(k), style = `--k:${colourOf(b.category)}`;
      if (!d.power && !d.values.length) return h('div', { class: 'cp-row same', style }, h('input', { type: 'checkbox', disabled: true }), h('b', {}, blockName(b)), h('small', {}, 'already the same'));
      const txt = (q, n, v) => paramText(asRead(q, b.values[n]), v);
      const chips = [d.power && h('label', { class: 'chip2 pw' }, box(`${k}:power`, true), h('b', {}, `${d.power[0] ? 'On' : 'Off'} → ${d.power[1] ? 'On' : 'Off'}`)),
        ...d.values.map((v) => h('label', { class: 'chip2' }, box(`${k}:${v.param.id}`, true), `${v.param.name} `, h('s', {}, txt(v.param, to, v.now)), ' → ', h('i', {}, txt(v.param, from, v.new))))].filter(Boolean);
      const MAX = 6, shown = open.has(k) || chips.length <= MAX + 1 ? chips : [...chips.slice(0, MAX), h('button', { type: 'button', class: 'cp-more', onclick: () => { open.add(k); draw(); } }, `+ ${chips.length - MAX} more`)];
      return h('div', { class: `cp-row${off ? ' skip' : ''}`, style }, box(k), h('b', {}, blockName(b)), h('div', { class: 'chips' }, shown));
    }));
    const pair = (label, key, v) => h('label', {}, v ? box(key, true) : h('input', { type: 'checkbox', checked: true, disabled: true }), ` ${label} `, v ? [h('s', {}, String(v[0])), ' → ', h('i', {}, String(v[1]))] : h('span', { class: 'quiet' }, 'same'));
    extra.replaceChildren(pair('Patch volume', 'volume', diff.volume), pair('Tempo', 'tempo', diff.tempo), diff.name ? h('label', {}, name, ` Name too: ${diff.name[0]} → ${diff.name[1]}`) : '');
    count();
  }
  function count() {
    const ch = from === to ? [] : picked(diff, skip, { name: name.checked }), dest = st.patch.scenes[to].name;
    go.disabled = !ch.length || !canEdit(); go.textContent = ch.length ? `Copy ${ch.length} change${ch.length === 1 ? '' : 's'} into ${dest}` : 'Nothing to copy';
    let side = [];
    if (ch.length && to === 0) { const e = new PatchEditor(st.raw); applyCopy(e, to, ch); side = alsoChanged(st.patch, decodePatch(e.raw), to); }
    note.replaceChildren(
      'Each block shows every value that is different: grey what ', h('b', {}, dest), ' has now, green what it gets. Untick a block or a single value to leave it as it is. ', h('b', { class: 'pw-text' }, 'Yellow'), ' = the block is switched on or off. Effects and amps are the same in all scenes, so they never change.',
      side.length ? h('span', { class: 'cp-warn' }, ` ${side.map((n) => st.patch.scenes[n].name).join(', ')} still follow${side.length === 1 ? 's' : ''} Scene 1 for some of these values and change${side.length === 1 ? 's' : ''} too.`) : '',
      !canEdit() ? h('span', { class: 'cp-warn' }, ' Read only here.') : onPedal() ? ` The pedal goes to ${dest} first. Press Save to keep the changes.` : '');
  }
  async function copy() {
    if (!canEdit() || st.busy || from === to) return;
    $('sheet').close();
    if (st.scene !== to) { await toScene(to); if (st.scene !== to) { toast(`The pedal did not go to ${st.patch.scenes[to].name}. Nothing was copied.`); return; } }
    const before = st.patch, d = sceneDiff(st.patch, from, to, paramsOf), ch = picked(d, skip, { name: name.checked });
    if (!ch.length) return;
    edit((e) => applyCopy(e, to, ch));
    const side = alsoChanged(before, st.patch, to).map((n) => st.patch.scenes[n].name);
    toast(`${ch.length} change${ch.length === 1 ? '' : 's'} copied from ${st.patch.scenes[from].name} into ${st.patch.scenes[to].name}.${side.length ? ` ${side.join(', ')} changed too.` : ''}${onPedal() ? ' Press Save to keep them.' : ''}`);
  }
  draw();
  sheet('Copy a scene', top, quick, list, extra, note, h('div', { class: 'buttons' }, h('button', { type: 'button', onclick: () => $('sheet').close() }, 'Cancel'), go));
}
function openRename() {
  const field = (label, value, max, put) => h('label', { class: 'field' }, h('span', {}, label), h('input', { type: 'text', value, maxLength: max, onchange: (ev) => { edit((e) => put(e, ev.target.value)); st.names[st.index] = st.patch.name; renderList(); } }));
  sheet('Names', !onPedal() && field('Patch', st.patch.name, 16, (e, v) => e.name(v)), ...st.patch.scenes.map((s, i) => field(`Scene ${i + 1}`, s.name, 7, (e, v) => e.sceneName(i, v))));
}

// ---------------------------------------------------------------- effect list

/** The card beside the list: a picture of the unit, what it is based on and what it does. */
function fxCard(x, use, current) {
  const n = blockName(x), i = effectInfo(x.name) ?? {};
  const pic = i.pic ? h('img', { src: `img/${i.pic}.webp`, alt: '', loading: 'lazy', decoding: 'async', onerror: (e) => e.target.replaceWith(h('div', { class: 'fx-noimg', style: `--k:${colourOf(x.category)}` }, iconOf(x.category))) })
    : h('div', { class: 'fx-noimg', style: `--k:${colourOf(x.category)}` }, iconOf(x.category));
  return h('div', { class: 'fx-card', style: `--k:${colourOf(x.category)}` },
    h('div', { class: 'fx-pic' }, pic),
    h('div', { class: 'fx-text' },
      h('h3', {}, n, x.sig > 0 && h('small', { class: 'tag', title: x.sig === 2 ? 'Stereo in and out' : 'Mono in, stereo out' }, 'ST')),
      h('p', { class: 'fx-based' }, i.basedOn ? `Based on ${i.basedOn}` : 'Hotone design'),
      i.about && h('p', {}, i.about),
      i.tip && h('p', { class: 'fx-tip' }, i.tip),
      h('button', { type: 'button', class: 'primary', disabled: current, onclick: use }, current ? 'In this place now' : `Use ${n}`)));
}

const TRASH = () => svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', class: 'trash' }, svg('path', { d: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6' }));
/** Takes the block out of the chain (all scenes). Undo puts it back; on the pedal Save keeps the change. */
async function removeBlock(pos) {
  const b = st.patch.blocks[pos];
  if (!canEdit() || b.empty) return;
  if (!st.link.demo && !(await ask(`Remove ${blockName(b)}?`, `${posName(pos)} becomes empty in every scene. Its settings go with it; Undo puts it back. Press Save to keep the change on the pedal.`, 'Remove'))) return;
  st.sel = `block:${pos}`; edit((e) => e.remove(pos)); toast(`${blockName(b)} removed from ${posName(pos)}.`);
}
/** Right click on a block of the chain. */
function blockMenu(key, ev) {
  const [k, n] = key.split(':'); if (k !== 'block') return;
  const pos = +n, b = st.patch.blocks[pos]; select(key);
  if (!canEdit()) return;
  popMenu(ev, b.empty ? [[`Put an effect in ${posName(pos)}`, () => openPicker(pos)]] : [['Choose another effect', () => openPicker(pos)], ['Remove from the chain', () => removeBlock(pos), TRASH]]);
}
function openPicker(pos, start) {
  const b = st.patch.blocks[pos], tabs = h('div', { class: 'cats' }), list = h('div', { class: 'fx-list' }), card = h('div', { class: 'fx-side' }), find = h('input', { type: 'search', placeholder: 'Search all effects', 'aria-label': 'Search all effects' });
  let cat = start ?? (b.empty ? 0 : b.category), seen = b.empty ? null : allEffects().find((x) => x.code === b.code);
  const put = (x) => { $('sheet').close(); st.sel = `block:${pos}`; edit((e) => e.effect(pos, x.code, x.category, effect(x.code).params)); };
  const show = (x) => { seen = x; card.replaceChildren(x ? fxCard(x, () => put(x), x.code === b.code) : h('p', { class: 'quiet' }, 'Pick an effect to see what it is. Double-click puts it in at once.')); for (const e of list.querySelectorAll('.fx-grid button')) e.classList.toggle('seen', +e.dataset.code === x?.code); };
  const item = (x) => h('button', { type: 'button', 'data-code': x.code, style: `--k:${colourOf(x.category)}`, 'aria-pressed': String(x.code === b.code), onclick: () => show(x), ondblclick: () => put(x) }, iconOf(x.category), h('span', {}, blockName(x)), x.sig > 0 && h('small', { title: x.sig === 2 ? 'Stereo in and out' : 'Mono in, stereo out' }, 'ST'));
  const draw = () => {
    const q = find.value.trim().toLowerCase(), all = allEffects().filter((x) => (q ? blockName(x).toLowerCase().includes(q) || (effectInfo(x.name)?.basedOn ?? '').toLowerCase().includes(q) : x.category === cat)), groups = new Map();
    for (const x of all) { const g = q ? categoryName(x.category) : x.group; groups.set(g, [...(groups.get(g) ?? []), x]); }
    tabs.replaceChildren(...categories().map((c, i) => h('button', { type: 'button', style: `--k:${colourOf(i)}`, 'aria-pressed': String(!q && i === cat), onclick: () => { cat = i; find.value = ''; draw(); } }, iconOf(i), c)));
    list.replaceChildren(...(all.length ? [...groups].flatMap(([g, l]) => [h('h3', {}, g), h('div', { class: 'fx-grid' }, l.map(item))]) : [h('p', { class: 'quiet' }, 'No effect with this name.')]));
    list.scrollTop = 0;
    requestAnimationFrame(() => { const t = tabs.querySelector('[aria-pressed=true]'); if (t) { tabs.scrollLeft = t.offsetLeft - tabs.offsetLeft - 8; tabs.scrollTop = t.offsetTop - tabs.offsetTop - 8; } }); // a row on the phone, a column on a wide screen
    show(all.includes(seen) ? seen : null);
  };
  find.addEventListener('input', draw); draw();
  sheet(`Effect for ${posName(pos)}`, find, tabs, h('div', { class: 'fx-pick' }, list, card), b.empty ? '' : h('div', { class: 'buttons' }, h('button', { type: 'button', onclick: () => { $('sheet').close(); edit((e) => e.remove(pos)); } }, 'Empty this place')));
}

// ---------------------------------------------------------------- the plate: the selected thing as a piece of hardware

const STEEL = '#b4bccb';
/** kind: 'fx' | 'amp' | 'cab' (coloured) or 'steel' (parts of the pedal itself). */
function plate(kind, color, { icon, title, pick, tag, side, note, power, art, body }) {
  const t = h(pick ? 'button' : 'h2', pick ? { type: 'button', class: 'title pick', onclick: pick, title: 'Choose another effect' } : { class: 'title' }, title);
  $('detail').className = `plate ${kind}${power && !power.lit ? ' off' : ''}`; $('detail').style.setProperty('--k', color);
  $('detail').replaceChildren(h('div', { class: 'plate-head' }, icon, t, tag && h('span', { class: 'tag' }, tag), h('div', { class: 'plate-side' }, side)), note ? h('p', { class: 'plate-note' }, note) : '',
    h('div', { class: 'plate-body' }, power && h('div', { class: 'power' }, h('i', { class: 'led' }), stomp({ ...power, small: true, color }), h('span', { class: 'ctl-name' }, power.lit ? 'On' : 'Off')), art, h('div', { class: 'ctls' }, body)));
}
const linkTo = ([label, key]) => h('button', { type: 'button', class: 'link', onclick: () => { if (phone.matches) { st.tab = isControl(key) ? 'pedal' : 'chain'; st.sel = key; render(); } else select(key); } }, label);

/** A control whose value is the same in all scenes. */
const one = (make, o, put) => make({ text: (v) => (o.options ? o.options[Math.round(v - o.min)] ?? String(v) : String(v)), ...o, ...locked(), onInput: (v, first) => edit((e) => put(e, v), { from: make === toggle ? '' : 'detail', first }), onEnd: done });
const PLACES = ['Before A1', 'Before A2', 'Before A3', 'Before A4', 'Before A5', 'Before A6', 'After A6'];
const levelKnob = (id, label, v, put) => one(knob, { id, label, min: -61, max: 20, def: 0, value: v, text: db }, put);
const panKnob = (id, label, v, put) => one(knob, { id, label, min: -50, max: 50, def: 0, value: v, text: lr }, put);
const pctKnob = (id, label, v, put, def = 100) => one(knob, { id, label, min: 0, max: 100, def, value: v }, put);
const wide = (label, ...kids) => h('div', { class: 'ctl wide' }, h('span', { class: 'ctl-name' }, label), kids);

function ioPlate(io) {
  const c = io.chain, o = io.out, names = o ? OUT_TARGETS : IN_SOURCES, live = o ? ![2, 3].includes(io.source) : io.source < 5;
  const items = names.map((t, i) => [i, t]).filter(([i]) => (o ? i !== 2 : i !== 5 && (c || i !== 6)));
  plate('steel', STEEL, { title: `${o ? 'Output' : 'Input'} ${c ? 'B' : 'A'}`, note: o ? 'Where the sound of this chain goes.' : 'Where this chain takes its sound from.', body: [
    wide(o ? 'Output to' : 'Source', keys({ ...locked(), id: 'src', label: 'Source', items, value: io.source, onInput: (v) => edit((e) => e.source(o, c, v)) })),
    live && !o && one(knob, { id: 'ch', label: 'Channel', min: 0, max: 3, options: IN_CH, value: io.a }, (e, v) => e.io(o, c, 0, v)),
    live && levelKnob('lev', 'Level', o ? io.a : io.b, (e, v) => e.io(o, c, o ? 0 : 1, v)), live && o && panKnob('pan', 'Pan', io.b, (e, v) => e.io(o, c, 1, v))] });
}
function splitPlate(r) {
  const [a, ba, b, bb] = r.splitParams, two = r.splitMode === 1, set = (i) => (e, v) => e.splitParam(i, v);
  plate('steel', STEEL, { title: 'Split', note: two ? 'Mode II: you choose how much left and right each chain gets.' : 'From here the signal also goes to chain B. Mode I sends the same signal to both.', body: [
    one(knob, { id: 'place', label: 'Place', min: 0, max: r.mix ?? 6, options: PLACES.slice(0, (r.mix ?? 6) + 1), value: r.split }, (e, v) => e.split(v)), one(toggle, { id: 'mode', label: 'Mode', names: ['I', 'II'], value: two }, (e, v) => e.splitMode(v)),
    pctKnob('a', 'Level A', a, set(0)), two && panKnob('ba', 'Balance A', ba, set(1)), two ? pctKnob('b', 'Level B', b, set(2)) : pctKnob('b', 'Level B', ba, set(1)), two && panKnob('bb', 'Balance B', bb, set(3))] });
}
function mixPlate(r) {
  const p = r.mixParams, set = (i) => (e, v) => e.mixParam(i, v), min = r.split ?? 0;
  plate('steel', STEEL, { title: 'Mix', note: 'Here chain B joins chain A again. Turn the pans apart to place the two sounds left and right.', body: [
    one(knob, { id: 'place', label: 'Place', min, max: 6, options: PLACES.slice(min), value: r.mix }, (e, v) => e.mix(v)), pctKnob('a', 'Level A', p[0], set(0)), panKnob('pa', 'Pan A', p[1], set(1)), pctKnob('b', 'Level B', p[2], set(2)), panKnob('pb', 'Pan B', p[3], set(3)),
    one(toggle, { id: 'pol', label: 'Polarity B', names: ['Norm', 'Rev'], value: p[4] }, set(4)), pctKnob('m', 'Master', p[5], set(5), 50), one(toggle, { id: 'sum', label: 'Mono sum', value: p[6] }, set(6))] });
}

/** Every parameter a quick knob or a pedal can move, grouped by block. */
const targetGroups = () => [['', [['255', 'Nothing']]], ['Patch', [['12', 'Patch volume'], ['13', 'Patch tempo']]],
  ...st.patch.blocks.filter((b) => !b.empty).map((b) => [`${posName(b.pos)} ${blockName(b)}`, (effect(b.code)?.params ?? []).map((q) => [`${b.pos}.${q.id}`, `${blockName(b)}: ${q.name}`])])];
const targetKey = (pos, param) => (pos > 13 ? '255' : pos > 11 ? String(pos) : `${pos}.${param}`);
const parseTarget = (s) => s.split('.').map(Number);
function targetParam(pos, param) {
  if (pos === 12) return { min: 0, max: 100, step: 1, unit: '' };
  if (pos === 13) return { min: 40, max: 300, step: 1, unit: '' };
  const b = st.patch.blocks[pos], p = b && !b.empty && effect(b.code)?.params.find((x) => x.id === param);
  return p ? asRead(p, b.values[st.scene]) : null;
}

const JOBS = () => [['', [['255', 'Nothing'], ['slots', 'Blocks on / off'], ['13', 'Tap tempo'], ['41', 'EXP 1 / 2'], ['18', 'Tuner'], ['17', 'Looper']]],
  ['Scenes', Array.from({ length: dev().scenes }, (_, n) => 27 + n).map((c) => [String(c), fsName(c)])],
  // The Stomp takes on its own footswitches only Ctrl 1-3 (blocks), scenes 1-3, tap, EXP 1/2, tuner, looper, bypass or nothing (dtnprt)
  ...(dev().id === 'stomp' ? [] : [['Patches', [16, 15, 39, 38].map((c) => [String(c), fsName(c)])]])];
/** Footswitch codes 27.. go to scene 1..; the Stage has five scenes, the Ampero II four. */
const sceneOf = (c) => (c >= 27 && c < 27 + st.patch.scenes.length ? c - 27 : -1);
function fsPlate(n) {
  if (st.foot === 'patch') { plate('steel', STEEL, { title: `Footswitch ${n + 1}`, tag: 'Patch Mode', note: footPatch(n), body: [] }); return; }
  const p = st.patch, f = p.footswitches[n], slots = isSlotFunction(f.code);
  plate('steel', STEEL, { title: `Footswitch ${n + 1}`, tag: 'Stomp Mode', note: slots ? 'The lit blocks go on and off with this switch.' : FS_TEXT(f.code), body: [
    wide('Job', pickList({ ...locked(), id: 'job', label: 'Job', groups: JOBS(), value: slots ? 'slots' : f.code, onInput: (v) => edit((e) => e.footswitch(n, v === 'slots' ? v : +v)) })),
    slots && wide('Blocks', h('div', { class: 'keys' }, p.blocks.filter((b) => !b.empty).map((b) => { const on = f.positions.includes(b.pos); return h('button', { type: 'button', style: `--k:${colourOf(b.category)}`, 'aria-pressed': String(on), 'data-ctl': `slot-${b.pos}`, onclick: () => edit((e) => e.footswitchSlot(n, b.pos, !on)) }, blockName(b)); }))),
    f.midi.length > 0 && wide('Also sends MIDI', f.midi.map((m) => h('p', {}, midiText(m))))] });
}
function knobPlate(n) {
  const q = st.patch.quick[n], t = target(q.pos, q.param);
  plate('steel', STEEL, { title: `Quick knob ${n + 1}`, side: t?.pos !== undefined && !st.patch.blocks[t.pos].empty && linkTo([t.where, `block:${t.pos}`]), note: 'One of the three knobs on the pedal. Give it the control you reach for most, such as amp gain or delay mix.', body: [
    quickDial(q, n, 'detail', 'knob'), wide('Turns', pickList({ ...locked(), id: 'turns', label: 'Turns', groups: targetGroups(), value: targetKey(q.pos, q.param), onInput: (v) => { const [a, b = 0] = parseTarget(v); edit((e) => e.quick(n, a, b)); } }))] });
}
function expPlate(n) {
  const list = st.patch.exp[n].targets, used = list.map((t, i) => [t, i]).filter(([t]) => t.pos <= 13), free = list.findIndex((t) => t.pos > 13), name = `EXP ${n + 1}`;
  const set = (i, v) => { const [a, b = 0] = parseTarget(v), np = targetParam(a, b); edit((e) => e.target(n, i, a, b, np?.min ?? 0, np?.max ?? 100)); };
  const moves = targetGroups().slice(1); // without "Nothing": Remove takes a target away
  const card = ([t, i], k) => {
    const p = targetParam(t.pos, t.param), end = (label, side, v) => one(knob, { id: `t${i}${label}`, label, min: p.min, max: p.max, step: p.step, options: p.options, value: v, text: (x) => paramText(p, x) }, (e, x) => e.targetRange(n, i, side, x));
    return h('div', { class: 'target' }, h('b', { class: 'target-no' }, k + 1),
      h('div', { class: 'target-what' }, h('span', { class: 'ctl-name' }, 'Moves'), pickList({ ...locked(), id: `t${i}`, label: `${name}, target ${k + 1}`, groups: moves, value: targetKey(t.pos, t.param), onInput: (v) => set(i, v) }),
        canEdit() && h('button', { type: 'button', class: 'link target-x', onclick: () => set(i, '255') }, 'Remove')),
      p && h('div', { class: 'ctls' }, end('Heel', 0, t.min), end('Toe', 1, t.max), t.pos < 12 && t.autoOff !== null && one(toggle, { id: `t${i}off`, label: 'Auto-off', value: t.autoOff }, (e, v) => e.autoOff(n, i, v))));
  };
  const add = free >= 0 && canEdit() && h('div', { class: 'target add' }, h('b', { class: 'target-no' }, '+'),
    h('div', { class: 'target-what' }, h('span', { class: 'ctl-name' }, used.length ? `Add another (${used.length} of 4)` : 'Add what it moves'),
      pickList({ id: `t${free}`, label: `${name}: add a target`, groups: [['', [['', 'Choose a control…']]], ...moves], value: '', onInput: (v) => v && set(free, v) })));
  const none = !used.length && h('p', { class: 'quiet' }, `${name} moves nothing in this patch yet.`);
  const swap = n < 2 ? ' The toe switch (a footswitch with the job EXP 1 / 2) changes between EXP 1 and EXP 2.' : '';
  plate('steel', STEEL, { title: `Expression pedal: ${name}`, note: `What the pedal moves in this patch: up to four controls at once, each from its heel value to its toe value. Auto-off: the block turns on as soon as you move the pedal and off again a short time after the pedal stops (the classic wah).${swap}`, body: [none, ...used.map(card), add] });
}

/** Speaker with the microphone where the cab block has it. */
function cabArt(b, e) {
  const q = e.params.find((x) => x.name === 'Position'), at = q ? b.values[st.scene][q.id] / Math.max(1, q.max - q.min) : 0, x = 60 + at * 40;
  return svg('svg', { viewBox: '0 0 120 120', class: 'speaker', role: 'img', 'aria-label': `Microphone: ${q ? paramText(q, b.values[st.scene][q.id]) : ''}` },
    ...[[54, 'rim'], [46, 'cone'], [33, 'fold'], [16, 'cap']].map(([r, c]) => svg('circle', { cx: 60, cy: 60, r, class: `sp-${c}` })),
    ...(q ? [svg('path', { d: `M${x} 60L${x + 8} 116`, class: 'sp-stand' }), svg('circle', { cx: x, cy: 60, r: 8, class: 'sp-mic' })] : []));
}

function renderDetail() {
  const p = st.patch, r = p.routing, [k, s] = st.sel.split(':'), n = +s;
  if (k !== 'block') { ({ split: () => splitPlate(r), mix: () => mixPlate(r), in: () => ioPlate(r.in[n]), out: () => ioPlate(r.out[n]), fs: () => fsPlate(n), knob: () => knobPlate(n), exp: () => expPlate(n) })[k](); return; }
  const b = p.blocks[n];
  if (b.empty) {
    plate('steel', STEEL, { title: `${posName(n)} is empty`, note: canEdit() ? 'Choose a kind of effect to put here.' : 'The signal passes through unchanged.', body: canEdit() ? h('div', { class: 'cats' }, categories().map((c, i) => h('button', { type: 'button', style: `--k:${colourOf(i)}`, onclick: () => openPicker(n, i) }, iconOf(i), c))) : [] });
    return;
  }
  const e = effect(b.code), on = b.on[st.scene], cat = categoryName(b.category), kind = ['AMP', 'PRE AMP'].includes(cat) ? 'amp' : ['CAB', 'IR'].includes(cat) ? 'cab' : 'fx';
  const body = (e?.params ?? []).map((base) => {
    const here = b.values[st.scene], q = asRead(base, here), mode = here[base.syncBy] >= 0.5, timed = base.sync && e.params.find((x) => x.syncBy === base.id);
    const all = b.values.map((v) => (base.syncBy !== undefined && (v[base.syncBy] >= 0.5) !== mode ? NaN : v[q.id])), // a time and a note length cannot be compared
      options = q.name === 'Side Chain' ? SIDE_CHAIN : q.options, o = { id: `p${q.id}`, label: q.name, min: q.min, max: q.max, step: q.step, def: q.def, options, text: (v) => paramText(q, v) };
    const put = (x, scenes, v) => { x.param(scenes, n, q.id, v); if (timed) x.param(scenes, n, timed.id, v >= 0.5 ? NOTE_DEFAULT : timed.def); };
    if (options?.length === 2) return dial(toggle, { ...o, names: options }, all, put, '');
    return dial(cat === 'EQ' && /hz$/i.test(q.name) ? fader : knob, o, all, put, 'detail');
  });
  const tips = hints.filter((c) => c.pos === n && c.scenes.includes(st.scene)).map((c) => c.text).join(' ');
  plate(kind, colourOf(b.category), { icon: iconOf(b.category), title: blockName(b), pick: canEdit() && (() => openPicker(n)), tag: cat, side: usedBy(n).map(linkTo), note: tips, art: cat === 'CAB' && e && cabArt(b, e), body: [...body, canEdit() && h('div', { class: 'ctl remove-ctl' }, h('button', { type: 'button', class: 'remove-btn', title: `Take ${blockName(b)} out of the chain`, onclick: () => removeBlock(n) }, TRASH()), h('span', { class: 'ctl-name' }, 'Remove'))],
    power: { lit: on, id: 'power', label: on ? 'Turn off in this scene' : 'Turn on in this scene', onPress: () => edit((x) => x.power([st.scene], n, !on)) } });
}

const FS_TEXT = (c) => {
  if (c === 0xff) return 'Does nothing in this patch.';
  if (sceneOf(c) >= 0) return `Goes to ${st.patch.scenes[sceneOf(c)].name} without a gap in the sound.`;
  if (c < 12) return `Turns ${posName(c)} on and off.`;
  return { 13: 'Tap the tempo with your foot.', 15: `Next bank of ${BANK()} patches.`, 16: `Previous bank of ${BANK()} patches.`, 17: 'Opens and closes the looper.', 18: 'Opens and closes the tuner.', 38: 'Next patch.', 39: 'Previous patch.', 41: 'Changes the expression pedal between EXP 1 and EXP 2.' }[c] ?? `${fsName(c)}.`;
};

// ---------------------------------------------------------------- pedal: press it, turn it, rock it

const BANK = () => ['', '', '', 'three', 'four', 'five'][dev().perBank];
function bankPatch(i) { const per = dev().perBank, n = Math.floor((st.index ?? 0) / per) * per + i; return { n, name: st.fileName ? '' : st.names[n] || (n === st.index ? st.patch.name : ''), here: !st.fileName && n === st.index }; }
function footPatch(i) {
  if (i >= dev().perBank) return i === dev().perBank ? `Previous bank of ${BANK()} patches.` : `Next bank of ${BANK()} patches.`;
  const b = bankPatch(i);
  return b.here ? 'This patch is loaded. What a second press does is the setting PATCH FS FUNC.' : `Loads ${patchLabel(b.n)}${b.name ? `, ${b.name}` : ''}.`;
}
let taps = [];
/** What the foot does. In the demo the switch works; with a pedal connected it only shows its job. */
function press(i) {
  if (!canEdit()) { select(`fs:${i}`); return; }
  const all = dev().patches, per = dev().perBank, jump = (n) => openPatch((n + all) % all);
  if (st.foot === 'patch') { if (i >= per) jump(st.index + (i === per ? -per : per)); else if (!bankPatch(i).here) jump(bankPatch(i).n); return; }
  const { code, positions } = st.patch.footswitches[i], blocks = (isSlotFunction(code) ? positions : code < 12 ? [code] : []).map((q) => st.patch.blocks[q]).filter((b) => !b.empty);
  if (blocks.length) edit((e) => blocks.forEach((b) => e.power([st.scene], b.pos, !b.on[st.scene])));
  else if (sceneOf(code) >= 0) toScene(sceneOf(code));
  else if (code === 13) {
    const t = performance.now(); taps = (t - (taps.at(-1) ?? 0) < 2000 ? taps : []).concat(t).slice(-5);
    const bpm = taps.length > 1 ? Math.round(60000 / ((t - taps[0]) / (taps.length - 1))) : 0;
    if (bpm >= 40 && bpm <= 300) edit((e) => e.tempo([st.scene], bpm), { undo: taps.length === 2 });
  } else if (code === 41) { st.expSel = 1 - st.expSel; renderPedal(); } else if (code === 15 || code === 16) jump(st.index + (code === 15 ? per : -per)); else if (code === 38 || code === 39) jump(st.index + (code === 38 ? 1 : -1));
  else { select(`fs:${i}`); if (code === 17 || code === 18) toast('The tuner and the looper are not part of the demo.'); }
}
/** A quick knob of the pedal, with the real value behind it. */
function quickDial(q, i, from = 'pedal', id = 'quick') {
  const p = targetParam(q.pos, q.param), s = st.patch.scenes;
  if (!p) return knob({ id: `${id}${i}`, label: 'Off', min: 0, max: 1, value: 0, text: () => '–', locked: true });
  const all = q.pos === 12 ? s.map((x) => x.volume) : q.pos === 13 ? s.map((x) => x.tempo) : st.patch.blocks[q.pos].values.map((v) => v[q.param]);
  return dial(knob, { id: `${id}${i}`, label: target(q.pos, q.param).what, min: p.min, max: p.max, step: p.step, def: p.def, options: p.options, text: (v) => (q.pos > 11 ? String(v) : paramText(p, v)) }, all, (e, n, v) => (q.pos === 12 ? e.volume(n, v) : q.pos === 13 ? e.tempo(n, v) : e.param(n, q.pos, q.param, v)), from);
}
let offTimer;
function rock(n, v) {
  st.tread[n] = v;
  const move = st.patch.exp[n].targets.map((t) => [t, targetParam(t.pos, t.param)]).filter(([, p]) => p), off = move.filter(([t]) => t.autoOff && t.pos < 12), here = [st.scene];
  clearTimeout(offTimer);
  if (!move.length) return;
  edit((e) => {
    for (const [t, p] of move) {
      const x = Math.min(p.max, Math.max(p.min, t.min + Math.round(((t.max - t.min) * v) / 100 / p.step) * p.step));
      if (t.pos === 12) e.volume(here, x); else if (t.pos === 13) e.tempo(here, x); else { e.param(here, t.pos, t.param, x); if (t.autoOff && v > 2) e.power(here, t.pos, true); }
    }
  }, { from: 'pedal', undo: false });
  if (v <= 2 && off.length) offTimer = setTimeout(() => edit((e) => off.forEach(([t]) => e.power(here, t.pos, false)), { undo: false }), off[0][0].offTime);
}

function renderPedal() {
  const p = st.patch, stompMode = st.foot === 'stomp';
  const label = (key, text) => h('button', { type: 'button', class: `job${text ? '' : ' none'}`, 'aria-pressed': String(st.sel === key), 'data-key': key, 'data-ctl': `job-${key}`, title: 'Show or change its job', onclick: () => select(key) }, h('span', {}, text || 'Off'));
  const sw = (i) => {
    let job, lit, c = 'var(--lime)', tap = false;
    if (stompMode) {
      const f = p.footswitches[i], pos = isSlotFunction(f.code) ? f.positions.filter((q) => !p.blocks[q].empty) : f.code < 12 ? [f.code] : [];
      job = f.code === 0xff ? '' : sceneOf(f.code) >= 0 ? p.scenes[sceneOf(f.code)].name : switchJob(f); tap = f.code === 13;
      lit = pos.length ? pos.some((q) => p.blocks[q].on[st.scene]) : sceneOf(f.code) === st.scene || tap || (f.code === 41 && st.expSel === 1);
      c = tap ? '#5a96ff' : pos.length === 1 ? colourOf(p.blocks[pos[0]].category) : pos.length > 1 ? '#ff9440' : '#f3f5f9';
    } else { const per = dev().perBank, b = i < per ? bankPatch(i) : null; job = b ? b.name || patchLabel(b.n, dev()) : i === per ? 'Bank −' : 'Bank +'; lit = b?.here; }
    const s = stomp({ lit, color: c, mark: i + 1, label: `Footswitch ${i + 1}: ${job || 'off'}`, id: `fs${i}`, onPress: () => press(i) });
    if (tap) { s.classList.add('tap'); s.style.setProperty('--beat', `${60 / p.scenes[st.scene].tempo}s`); }
    return h('div', { class: `sw fs${i + 1}` }, s, label(`fs:${i}`, job));
  };
  const flip = () => { st.foot = stompMode ? 'patch' : 'stomp'; if (onPedal() && st.link.editing) { try { st.link.setMode(st.foot === 'stomp'); } catch (e) { toast(message(e)); } } renderPedal(); if (st.sel.startsWith('fs')) renderDetail(); };
  const d = dev(); // the Ampero II has no MODE switch and no quick knobs, the Stomp no MODE switch (profile.js)
  $('floor').classList.toggle('four', p.footswitches.length === 4); $('floor').classList.toggle('three', p.footswitches.length === 3);
  $('floor').replaceChildren(...[d.modeSwitch && h('div', { class: 'sw mode' }, stomp({ lit: stompMode, color: 'var(--lime)', mark: 'M', label: 'MODE: Stomp Mode or Patch Mode', id: 'mode', onPress: flip }), h('span', { class: 'job mode-name' }, stompMode ? 'Stomp Mode' : 'Patch Mode')),
    d.quickKnobs > 0 && h('div', { class: 'quick' }, p.quick.map((q, i) => { const t = target(q.pos, q.param), d = quickDial(q, i); d.append(label(`knob:${i}`, t ? t.where || 'Patch' : `Knob ${i + 1}`)); return d; })), ...p.footswitches.map((_, i) => sw(i))].filter(Boolean));
  const pedal = (n, head) => h('div', { class: 'exp' }, head, treadle({ id: `tread${n}`, label: `Expression pedal ${n + 1}`, value: st.tread[n], ...locked(), onInput: (v) => rock(n, v), onEnd: done }),
    label(`exp:${n}`, expTargets(p.exp[n]).map((x) => (x.t.where === x.t.what ? x.t.what : `${x.t.where} ${x.t.what}`.trim())).join(', ')));
  const swap = (v) => { st.expSel = v; if (st.sel.startsWith('exp')) st.sel = `exp:${v}`; paint(); };
  $('exp').replaceChildren(pedal(st.expSel, keys({ id: 'expsel', label: 'Expression pedal', items: [[0, 'EXP 1'], [1, 'EXP 2']], value: st.expSel, onInput: swap })), ...(p.exp.length > 2 ? [pedal(2, h('span', { class: 'exp-name' }, d.builtInPedal ? 'EXP 3 (jack)' : 'EXP 3'))] : [])); // the Stomp has EXP 1 and 2 only
  $('midi').hidden = !p.patchMidi.length;
  $('midi').textContent = `Sends MIDI when loaded: ${p.patchMidi.map(midiText).join('; ')}`;
}

// ---------------------------------------------------------------- patch list

function renderList() {
  if (st.ro && !canWrite()) endReorder(false);
  $('reorder').hidden = !canWrite() || Boolean(st.ro); $('search').hidden = Boolean(st.ro); $('ro-bar').hidden = !st.ro; document.body.classList.toggle('reordering', Boolean(st.ro));
  if (st.ro) { renderReorder(); return; }
  const q = $('search').value.trim().toLowerCase(), box = $('patches');
  if (!st.names.length) { box.replaceChildren(h('li', { class: 'quiet pad' }, 'Your patches appear here when the pedal or the demo is open.')); return; }
  const isEmpty = isEmptyName;
  const item = (i) => h('li', { class: 'prow', oncontextmenu: (e) => { e.preventDefault(); rowMenu(e, i); } },
    h('button', { type: 'button', class: 'patch', 'aria-current': String(!st.fileName && i === st.index), onclick: () => openPatch(i) }, h('i', {}, (i % dev().perBank) + 1), h('span', { class: isEmpty(st.names[i]) ? 'none' : '' }, st.names[i] || 'No name')),
    !isEmpty(st.names[i]) && h('button', { type: 'button', class: 'export', title: `Export ${patchLabel(i)} as a .prst file`, 'aria-label': `Export ${patchLabel(i)}`, onclick: () => exportPatch(i) }, DOWNLOAD()));
  const out = [];
  const per = dev().perBank;
  for (let bank = 0; bank < dev().banks; bank++) {
    const ids = Array.from({ length: per }, (_, k) => bank * per + k), label = patchLabel(ids[0]).split('-')[0];
    const hits = q ? ids.filter((i) => st.names[i].toLowerCase().includes(q) || patchLabel(i).toLowerCase().includes(q)) : ids;
    if (!hits.length) continue;
    out.push(h('li', { class: 'bank' }, label), ...hits.map(item));
  }
  const top = box.scrollTop, moved = !q && box.dataset.at !== String(st.index);
  box.replaceChildren(...(out.length ? out : [h('li', { class: 'quiet pad' }, 'No patch with this name.')]));
  box.scrollTop = top;
  // A newly opened patch comes into view; otherwise the list stays where the user left it.
  const now = moved && box.querySelector('[aria-current=true]');
  if (now && box.clientHeight) {
    box.dataset.at = st.index; const a = now.getBoundingClientRect(), b = box.getBoundingClientRect();
    if (a.top < b.top || a.bottom > b.bottom) box.scrollTop += a.top - b.top - box.clientHeight / 2;
  }
}
const DOWNLOAD = () => svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, svg('path', { d: 'M12 4v11m-5-5 5 5 5-5M5 20h14' }));
/** A small menu by the mouse. items: [label, fn, icon?] | 'hr' | ['Heading'] (no fn: a heading). */
function popMenu(e, items) {
  document.querySelector('.row-menu')?.remove();
  const m = h('div', { class: 'row-menu', role: 'menu' }, items.map((x) => (x === 'hr' ? h('hr') : !x[1] ? h('p', { class: 'menu-head' }, x[0])
    : h('button', { type: 'button', role: 'menuitem', onclick: () => { close(); x[1](); } }, x[2]?.(), x[0]))));
  document.body.append(m);
  const r = m.getBoundingClientRect();
  Object.assign(m.style, { left: `${Math.max(4, Math.min(e.clientX, innerWidth - r.width - 4))}px`, top: `${Math.max(4, Math.min(e.clientY, innerHeight - r.height - 4))}px` });
  m.querySelector('button')?.focus();
  const off = (x) => { if (!m.contains(x.target) || x.key === 'Escape') close(); };
  function close() { m.remove(); removeEventListener('pointerdown', off, true); removeEventListener('keydown', off, true); }
  addEventListener('pointerdown', off, true); addEventListener('keydown', off, true);
}
/** Right click on a patch. */
const rowMenu = (e, i) => popMenu(e, [[`Open ${patchLabel(i)}`, () => openPatch(i)], ['Export as .prst file', () => exportPatch(i), DOWNLOAD],
  ...(canWrite() ? ['hr', [`Put a .prst file into ${patchLabel(i)}…`, () => pickPrst(i)], ['Reorder patches…', startReorder]] : [])]);
/** One patch to a .prst file. The open patch is saved as it is now, changes included; another one is read from the pedal. */
async function exportPatch(i) {
  if (!st.link || st.busy) return;
  const pr = st.link.profile ?? STAGE, here = !st.fileName && i === st.index;
  const give = (raw, extra = '') => { const f = patchFile(raw, i, pr), a = h('a', { href: URL.createObjectURL(new Blob([f.data], { type: 'application/octet-stream' })), download: f.fileName }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); toast(`Saved ${f.fileName}${extra}`); };
  if (here) { give(st.raw, st.dirty && !st.link.demo ? ', with the changes not yet saved on the pedal.' : '.'); return; }
  // reading another patch makes the pedal play it: unsaved changes would be lost
  if (!st.link.demo && st.dirty && !(await ask(`Export ${patchLabel(i)}?`, 'To read it the pedal switches to it and back. Changes in the current patch that you did not save are lost.', 'Export'))) return;
  const home = st.index;
  st.stop = new AbortController(); // the pedal's "patch changed" messages are ours: do not follow them
  await run(`Reading ${patchLabel(i)}…`, async () => {
    try {
      const raw = await st.link.readPatch(i); give(raw, '.');
      const back = await st.link.readPatch(home); // the demo only moves its pointer back; the pedal plays the patch again
      if (!st.link.demo) { st.scene = await st.link.currentScene(); setDirty(false); show(back, home); }
    } finally { st.stop = null; }
  });
}
async function openPatch(i) {
  if (!st.link || st.busy) return;
  if (!st.link.demo && i !== st.index && st.dirty && !st.skipAsk && !(await ask(`Open ${patchLabel(i)}?`, 'Changes in the current patch that you did not save are lost.', 'Open patch', true))) return;
  await run(`Reading ${patchLabel(i)}…`, async () => { const raw = await st.link.readPatch(i); st.scene = await st.link.currentScene(); st.tab = 'chain'; st.sel = null; setDirty(false); show(raw, i); scrollTo(0, 0); });
}

// ---------------------------------------------------------------- reorder patches and banks, a .prst file into a place

const GRIP = () => h('span', { class: 'grip', 'aria-hidden': 'true' }, '⠿');
const touchy = matchMedia('(hover: none)');
function startReorder() {
  if (!canWrite() || st.busy) { toast('Connect the pedal for editing, or open the demo, to reorder.'); return; }
  st.ro = { plan: new ReorderPlan(dev().patches, dev().perBank), kind: 'patches', how: 'swap' };
  $('search').value = ''; if (phone.matches && st.tab !== 'list') go('list');
  renderList();
}
function endReorder(draw = true) { st.ro = null; document.querySelector('.ro-ghost')?.remove(); if (draw) renderList(); }
/** The bank whose patches all came to bank b in order (b itself when it did not move as a whole). */
const bankFrom = (plan, b, per) => { const f = Math.floor(plan.at[b * per] / per); return plan.at.slice(b * per, b * per + per).every((x, k) => x === f * per + k) ? f : b; };
function renderReorder() {
  const { plan, kind } = st.ro, d = dev(), per = d.perBank, n = plan.changes().length, box = $('patches');
  const seg = (items, val, set) => h('div', { class: 'ro-seg' }, items.map(([v, t, tip]) => h('button', { type: 'button', title: tip ?? '', 'aria-pressed': String(v === val), onclick: () => { set(v); renderList(); } }, t)));
  $('ro-bar').replaceChildren(...[
    h('div', { class: 'ro-head' }, h('b', {}, 'Reorder'), h('button', { type: 'button', class: 'link', disabled: !plan.history.length, onclick: () => { if (plan.undo()) renderList(); } }, 'Undo')),
    seg([['patches', 'Patches'], ['banks', 'Banks']], kind, (v) => { st.ro.kind = v; }),
    kind === 'patches' && seg([['swap', 'Swap', 'The two patches change places'], ['move', 'Move', 'The patch goes there; the ones in between shift by one place']], st.ro.how, (v) => { st.ro.how = v; }),
    h('p', {}, kind === 'banks' ? `Drag a bank by its name onto another bank: the two change places, ${per} patches each.` : st.ro.how === 'swap' ? 'Drag a patch onto another: the two change places.' : 'Drag a patch to another place: the ones in between shift.',
      touchy.matches ? ' Hold ⠿ to drag, or use the arrows.' : '', ' Nothing is written until you press Apply.'),
    h('div', { class: 'ro-act' }, h('span', { class: 'ro-count' }, n ? `${n} place${n === 1 ? '' : 's'} change` : 'Nothing moved yet'),
      h('button', { type: 'button', onclick: () => endReorder() }, 'Cancel'), h('button', { type: 'button', class: 'primary', disabled: !n, onclick: confirmReorder }, n ? `Apply (${n})` : 'Apply'))].filter(Boolean));
  const arrows = (up, down) => h('span', { class: 'ro-arrows' }, h('button', { type: 'button', 'aria-label': 'Up', disabled: !up, ...(up ? { onclick: up } : {}) }, '↑'), h('button', { type: 'button', 'aria-label': 'Down', disabled: !down, ...(down ? { onclick: down } : {}) }, '↓'));
  const act = (f) => () => { if (f()) renderList(); };
  const out = [];
  for (let b = 0; b < d.banks; b++) {
    const label = patchLabel(b * per).split('-')[0];
    out.push(h('li', { class: `bank${kind === 'banks' ? ' ro' : ''}`, 'data-bank': b }, kind === 'banks' && GRIP(), label,
      kind === 'banks' && h('small', {}, bankFrom(plan, b, per) !== b ? `was ${patchLabel(bankFrom(plan, b, per) * per).split('-')[0]}` : ''),
      kind === 'banks' && arrows(b > 0 && act(() => plan.swapBanks(b, b - 1)), b < d.banks - 1 && act(() => plan.swapBanks(b, b + 1)))));
    for (let k = 0; k < per; k++) {
      const i = b * per + k, from = plan.at[i], name = st.names[from];
      out.push(h('li', { class: `prow ro${plan.moved(i) ? ' moved' : ''}`, 'data-place': i, 'data-bank': b },
        kind === 'patches' && GRIP(), h('span', { class: 'patch' }, h('i', {}, k + 1), h('span', { class: isEmptyName(name) ? 'none' : '' }, name || 'No name')),
        plan.moved(i) && h('small', {}, `was ${patchLabel(from)}`),
        kind === 'patches' && arrows(i > 0 && act(() => plan.swap(i, i - 1)), i < plan.at.length - 1 && act(() => plan.swap(i, i + 1)))));
    }
  }
  const top = box.scrollTop; box.replaceChildren(...out); box.scrollTop = top;
}
/** Drag with a mouse anywhere on a row, with a finger on ⠿. The row under the pointer is the target. */
function dragReorder(e) {
  if (!st.ro || e.button > 0 || e.target.closest('.ro-arrows')) return;
  const banks = st.ro.kind === 'banks', src = e.target.closest(banks ? '.bank[data-bank]' : '.prow[data-place]');
  if (!src || (e.pointerType !== 'mouse' && !e.target.closest('.grip'))) return;
  e.preventDefault();
  const box = $('patches'), per = dev().perBank, key = banks ? +src.dataset.bank : +src.dataset.place;
  const ghost = h('div', { class: `ro-ghost${banks ? ' bank' : ''}` }, banks ? [h('b', {}, '⠿ ', src.childNodes[1]?.textContent ?? ''), ...st.ro.plan.at.slice(key * per, key * per + per).map((f, k) => h('span', {}, `${k + 1} ${st.names[f] || ''}`))] : [GRIP(), src.querySelector('.patch').cloneNode(true)]);
  document.body.append(ghost);
  const lift = banks ? [...box.querySelectorAll(`[data-bank="${key}"]`)] : [src]; lift.forEach((x) => x.classList.add('lifted'));
  let target = null, y = e.clientY;
  const place = (x, yy) => { ghost.style.left = `${x + 12}px`; ghost.style.top = `${yy - 14}px`; };
  const find = (x, yy) => {
    const el = document.elementFromPoint(x, yy), hit = el?.closest(banks ? '[data-bank]' : '.prow[data-place]');
    const t = hit && box.contains(hit) ? (banks ? box.querySelector(`.bank[data-bank="${hit.dataset.bank}"]`) : hit) : null;
    if (t !== target) { target?.classList.remove('target'); target = t && t !== src ? t : null; target?.classList.add('target'); }
  };
  place(e.clientX, e.clientY);
  const scroll = setInterval(() => { // near an edge the list (computer) or the page (phone) scrolls by itself
    const r = box.getBoundingClientRect(), inside = box.scrollHeight > box.clientHeight + 2;
    const top = inside ? r.top : 60, bottom = inside ? r.bottom : innerHeight - 140, dy = y < top + 40 ? -14 : y > bottom - 40 ? 14 : 0;
    if (dy) { if (inside) box.scrollTop += dy; else scrollBy(0, dy); }
  }, 30);
  const move = (m) => { y = m.clientY; place(m.clientX, m.clientY); find(m.clientX, m.clientY); };
  const up = () => {
    clearInterval(scroll); removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up);
    ghost.remove(); lift.forEach((x) => x.classList.remove('lifted')); target?.classList.remove('target');
    if (!target || !st.ro) return;
    const p = st.ro.plan, to = banks ? +target.dataset.bank : +target.dataset.place;
    if (banks ? p.swapBanks(key, to) : st.ro.how === 'move' ? p.move(key, to) : p.swap(key, to)) renderList();
  };
  addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
}
function confirmReorder() {
  const changes = st.ro.plan.changes(), n = changes.length, banks = st.ro.kind === 'banks';
  const save = h('input', { type: 'checkbox', checked: true });
  const rows = changes.map(({ to, from }) => h('div', {}, h('b', {}, patchLabel(to)), h('span', {}, st.names[from] || 'No name'), h('em', {}, `← ${patchLabel(from)}`)));
  sheet(`Write ${n} patch${n === 1 ? '' : 'es'}?`,
    h('p', {}, `Each of these places gets the patch shown. The app reads the ${n} patches first, then writes each one and reads it back to check it.`),
    h('div', { class: 'ro-plan' }, rows),
    h('p', { class: 'ro-warn' }, 'A MIDI controller or a setlist that calls patches by number will get other sounds. NAM models and IRs stay as they are.'),
    !st.link.demo && st.dirty && h('p', { class: 'ro-warn' }, 'Changes in the current patch that you did not save are lost.'),
    h('label', { class: 'pick' }, save, h('span', {}, `Save these ${n} patches to a file first, as they are now (Restore from a backup puts them back)`)),
    h('p', { class: 'quiet' }, `A few seconds per patch over USB, more over Bluetooth${banks ? '' : ''}. Do not touch the pedal until the end. If a write fails, the app stops and offers to put everything back.`),
    h('div', { class: 'buttons' }, h('button', { type: 'button', onclick: () => $('sheet').close() }, 'Cancel'), h('button', { type: 'button', class: 'primary', onclick: () => writeReorder(changes, save.checked) }, `Write ${n} patch${n === 1 ? '' : 'es'}`)));
}
/** Reads, saves a file (if asked), writes, checks; then follows the open patch to its new place. */
async function writeReorder(changes, saveFirst) {
  if (st.busy) return;
  const plan = st.ro.plan, home = st.index, total = new Set(changes.map((c) => c.to)).size + changes.length;
  const bar = h('progress', { max: total, value: 0 }), note = h('p', { role: 'status' }, 'Reading…'), stop = h('button', { type: 'button', onclick: () => st.stop?.abort() }, 'Stop');
  sheet('Reordering…', note, bar, h('div', { class: 'buttons' }, stop));
  st.stop = new AbortController(); const { signal } = st.stop;
  const io = { read: (i) => st.link.readPatch(i), write: (i, raw) => st.link.restorePatch(i, raw) };
  let r = null, file = '';
  await run('Reordering…', async () => {
    r = await applyPlan(changes, { ...io, signal,
      progress: (phase, k, to, from) => { bar.value += 1; note.textContent = phase === 'read' ? `Reading ${patchLabel(to)}…` : `${k} of ${changes.length} written and checked: ${patchLabel(to)} ← ${patchLabel(from)}`; },
      beforeWrite: async (before) => {
        if (!saveFirst) return;
        const f = partialBackup([...before].map(([index, raw]) => ({ index, raw })), { profile: dev(), firmware: st.link.firmware, active: home });
        const a = h('a', { href: URL.createObjectURL(f.blob), download: f.fileName }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); file = f.fileName;
      } });
    await afterWrite(plan.at.indexOf(home) >= 0 && r.written.includes(plan.at.indexOf(home)) ? plan.at.indexOf(home) : home);
  });
  st.stop = null; endReorder(false); render();
  if (!r) return;
  const done = r.written.length, again = h('button', { type: 'button' }, 'Put everything back');
  again.onclick = async () => {
    const back = h('progress', { max: done, value: 0 }), msg = h('p', { role: 'status' }, 'Putting back…');
    sheet('Putting back…', msg, back); let err = '';
    await run('Putting back…', async () => { try { await putBack(r, { ...io, progress: (k, to) => { back.value = k; msg.textContent = `${patchLabel(to)} put back (${k} of ${done})`; } }); } catch (e) { err = message(e); } await afterWrite(home); });
    sheet(err ? 'Stopped' : 'Put back', h('p', {}, err ? `Stopped: ${err}` : `All ${done} places hold their old patches again, checked.`), h('div', { class: 'buttons' }, h('button', { type: 'button', class: 'primary', onclick: () => $('sheet').close() }, 'Close')));
  };
  const ok = !r.error;
  sheet(ok ? 'Reordered' : 'Stopped',
    h('p', {}, ok ? `${done} patch${done === 1 ? '' : 'es'} written and checked.` : `${r.error.message === 'stopped' ? 'Stopped' : `Stopped: ${message(r.error)}`}. ${done} of ${changes.length} places were written; they hold their new patches.`),
    file && h('p', { class: 'quiet' }, `The patches as they were before: ${file}.`),
    h('div', { class: 'buttons' }, done > 0 && again, h('button', { type: 'button', class: 'primary', onclick: () => $('sheet').close() }, 'Close')));
}
/** After whole patches were written: new names, and the pedal back on the patch that was open (maybe at its new place). */
async function afterWrite(index) {
  try { st.names = await st.link.patchNames(); } catch { /* the list stays as it was */ }
  const raw = await st.link.readPatch(index); st.scene = await st.link.currentScene(); setDirty(false); st.sel = null; show(raw, index);
}

function pickPrst(place = null) { if (!canWrite()) return; st.importAt = place; $('prst').click(); }
/** A .prst file into a place the user picks; the old patch can be put back. */
async function openImport(file, place) {
  let raw;
  try {
    raw = decodePrst(new Uint8Array(await file.arrayBuffer())); const pr = profileOf(raw);
    if (pr !== st.link.profile) throw new Error(pr ? `it is a patch for an ${pr.name}, the pedal is an ${st.link.profile.name}` : 'it comes from another firmware or device');
  } catch (e) { toast(`This file cannot be used: ${e.message}.`); return; }
  const d = dev(), per = d.perBank, name = decodePatch(raw).name, firstEmpty = st.names.findIndex(isEmptyName);
  let to = place ?? (firstEmpty >= 0 ? firstEmpty : st.index);
  const bank = h('select', { 'aria-label': 'Bank', onchange: () => { to = +bank.value * per + (to % per); draw(); } }, Array.from({ length: d.banks }, (_v, b) => {
    const free = st.names.slice(b * per, b * per + per).filter(isEmptyName).length;
    return h('option', { value: String(b) }, `Bank ${patchLabel(b * per).split('-')[0]}${free ? ` · ${free} empty` : ''}`);
  }));
  const slots = h('div', { class: 'imp-slots' }), hint = h('p', { class: 'quiet' }), go = h('button', { type: 'button', class: 'primary', onclick: () => write() });
  function draw() {
    bank.value = String(Math.floor(to / per));
    const b = Math.floor(to / per);
    slots.replaceChildren(...Array.from({ length: per }, (_v, k) => { const i = b * per + k; return h('button', { type: 'button', 'aria-pressed': String(i === to), onclick: () => { to = i; draw(); } }, h('b', {}, patchLabel(i)), h('span', { class: isEmptyName(st.names[i]) ? 'none' : '' }, st.names[i] || 'No name')); }));
    hint.textContent = isEmptyName(st.names[to]) ? `${patchLabel(to)} is empty.` : `${patchLabel(to)} holds ${st.names[to]}: it is replaced. You can put it back right after.`;
    hint.textContent += ' The app writes the patch and reads it back to check it.';
    go.textContent = `Write into ${patchLabel(to)}`;
  }
  async function write() {
    if (st.busy) return;
    if (!st.link.demo && st.dirty && !(await ask(`Write into ${patchLabel(to)}?`, 'Changes in the current patch that you did not save are lost.', 'Write'))) return;
    const home = st.index, at = to; let was = null, err = '';
    st.stop = new AbortController();
    await run(`Writing ${patchLabel(at)}…`, async () => {
      try { was = await st.link.readPatch(at); await st.link.restorePatch(at, raw); } catch (e) { err = message(e); }
      await afterWrite(at === home ? at : home);
    });
    st.stop = null;
    const back = was && !err && h('button', { type: 'button', onclick: async () => {
      let e2 = ''; await run(`Putting back ${patchLabel(at)}…`, async () => { try { await st.link.restorePatch(at, was); } catch (e) { e2 = message(e); } await afterWrite(at === home ? at : home); });
      sheet(e2 ? 'Stopped' : 'Put back', h('p', {}, e2 ? `Stopped: ${e2}` : `${patchLabel(at)} holds ${decodePatch(was).name} again.`), h('div', { class: 'buttons' }, h('button', { type: 'button', class: 'primary', onclick: () => $('sheet').close() }, 'Close')));
    } }, isEmptyName(decodePatch(was).name) ? `Make ${patchLabel(at)} empty again` : `Put ${decodePatch(was).name} back`);
    sheet(err ? 'Not written' : 'Written', h('p', {}, err ? `${patchLabel(at)} was not written: ${err}` : `${name} is now in ${patchLabel(at)}, checked.`),
      h('div', { class: 'buttons' }, back, !err && at !== st.index && h('button', { type: 'button', onclick: () => { $('sheet').close(); openPatch(at); } }, `Open ${patchLabel(at)}`), h('button', { type: 'button', class: 'primary', onclick: () => $('sheet').close() }, 'Close')));
  }
  draw();
  sheet('Put a patch on the pedal',
    h('div', { class: 'imp-file' }, h('b', {}, name || 'No name'), h('span', { class: 'quiet' }, `${file.name} · ${d.name}`)),
    h('p', {}, 'Where should it go?'), h('div', { class: 'imp-bank' }, bank, h('span', { class: 'quiet' }, 'The list counts the empty places of each bank.')), slots, hint,
    h('div', { class: 'buttons' }, h('button', { type: 'button', onclick: () => $('sheet').close() }, 'Cancel'), go));
}

// ---------------------------------------------------------------- settings

/** Settings on the pedal are kept at once: there is no Save for them. */
function pedalSettings() {
  const write = (job) => run('Writing the setting…', async () => { try { await job(); } catch (e) { toast(`Not changed. ${message(e)}`); st.pages = null; throw e; } }).then(() => { if (st.tab === 'settings') renderSettings(); });
  return { onLocked: () => toast('Change this one on the pedal.'),
    write: (s, v) => write(async () => { st.pages[s.page] = await st.link.writeSetting(s.page, s.at, v); toast(`${s.name} is set on the pedal.`); }),
    eqSend: (f) => { st.link.push(Object.entries(f).map(([i, v]) => [`eq:${i}`, eqMessage(+i, v)])).catch((e) => status(message(e), 'bad')); },
    eqCheck: (f) => write(async () => { st.pages[3] = await st.link.writeEq(f); }),
    eqGlobal: (at, v) => write(async () => { st.pages[3] = await st.link.writeEq({ [{ eq: 'main', eqout: 'output', eqvol: 30 }[at]]: v }); toast(`${{ eq: 'Global EQ', eqout: 'EQ output', eqvol: 'EQ volume' }[at]} is set on the pedal.`); }) };
}
async function renderSettings() {
  const list = settingsFor(dev()), warn = settingWarnings(st.pages, list);
  if (st.group >= list.length) st.group = 0;
  $('groups').replaceChildren(...list.map((g, i) => h('li', {}, h('button', { type: 'button', 'aria-current': String(i === st.group), onclick: () => { st.group = i; renderSettings(); scrollTo(0, 0); } }, g.title, warn[i] > 0 && h('span', { class: 'mark', 'aria-label': `${warn[i]} to check` }, '!')))));
  if (phone.matches) $('groups').querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  const shared = { pages: st.pages, extra: st.extra, real: Boolean(st.link?.copy || onPedal() || (st.link && !st.link.demo)), list, dev: dev().id, device: dev() === STAGE ? 'a Stage' : `an ${dev().name}` };
  const quiet = (t) => ({ locked: true, onLocked: () => toast(t) });
  drawSettings($('settings-body'), st.group, { ...shared, ...(st.link?.demo ? {} : st.link && !st.link.editing ? quiet(`${dev().name}: settings are read only. Change them on the pedal.`) : st.link ? pedalSettings() : quiet('Open the demo to try the settings.')) });
  $('settings-hint').hidden = Boolean(st.link);
  if (st.link && !st.pages && !st.busy) {
    await run('Reading the settings…', async () => { const pages = {}; for (const n of [1, 2, 3, 6, 7, 8, 10]) pages[n] = await st.link.globalPage(n); st.pages = pages; });
    if (st.pages && st.tab === 'settings') renderSettings();
  }
}

// ---------------------------------------------------------------- NAM models and IRs

function renderFiles() {
  const real = Boolean(st.link && !st.link.demo), canLoad = Boolean(st.link && !st.link.copy && (st.link.demo || onPedal()));
  drawFiles($('files'), { lists: st.lists, canLoad, onLoad: (kind, slot, file) => loadFile(kind, slot, file), t3k: { onPick: fromT3k, signedIn: T3K.signedIn() && !T3K.isMock(), onSignOut: () => { T3K.signOut(); toast('Signed out of TONE3000.'); renderFiles(); } },
    onLocked: () => toast(st.link?.copy ? 'A backup opens for reading only.' : 'Connect the pedal or open the demo first.'),
    note: !st.link ? 'Connect the pedal to see your own files, or open the demo to try.' : st.link.copy ? 'This is a backup: it holds only the names of the files.' : real ? 'First uploads from this app: the format is checked against uploads of Hotone\'s software, but try one slot you do not need first.' : '' });
}
/** Checks the file, asks for the name, then puts it into the slot. */
async function loadFile(kind, slot, file, note = null) {
  if (st.busy) return;
  const k = KINDS[kind], where = k.slot(slot), old = st.lists[kind]?.[slot];
  let ready;
  try { const bytes = new Uint8Array(await file.arrayBuffer()); ready = kind === 'nam' ? prepareNam(bytes) : prepareIr(bytes); } catch (e) { sheet(`Load into ${where}`, h('p', { class: 'note' }, `${file.name}: ${e.message}`)); return; }
  const name = h('input', { type: 'text', value: slotName(file.name), maxlength: NAME_MAX, 'aria-label': 'Name on the pedal', spellcheck: 'false' });
  const bad = h('p', { class: 'bad-text', role: 'alert' }), go = h('button', { type: 'button', class: 'primary' }, 'Load');
  const check = () => { const t = name.value; bad.textContent = !t.trim() ? 'Enter a name.' : /^[\x20-\x7e]*$/.test(t) ? '' : 'Only plain letters, numbers and signs (no accents).'; go.disabled = Boolean(bad.textContent); };
  name.addEventListener('input', check); check();
  go.addEventListener('click', async () => {
    if (go.disabled) return;
    $('sheet').close();
    await run(`Loading into ${where}…`, async () => {
      // Blocking: nothing else may talk to the pedal while the file goes out (several seconds, longer over Bluetooth).
      const w = work(`Loading into ${where}`, `${name.value}: sending it to the pedal…`);
      try {
        st.lists[kind] = await st.link.uploadFile(kind, slot, name.value, kind === 'nam' ? ready.namb : ready.samples, (f) => { w.set(f); if (f >= 1) w.text(`${name.value}: the pedal is storing it…`); });
      } finally { w.done(); }
      T3K.remember(kind, slot, note && { ...note, name: name.value });
      toast(`${name.value} is in ${where}.`);
    });
    renderFiles();
  });
  sheet(`Load into ${where}`, h('p', {}, h('b', {}, note ? note.tone : file.name), `: ${ready.text}.`),
    note && h('p', { class: 'quiet' }, `From TONE3000, by ${note.by}, ${note.licence}. `, h('a', { href: note.url, target: '_blank', rel: 'noopener' }, 'Tone page ↗')),
    h('p', { class: 'quiet' }, old ? `It replaces "${old}". Patches that use ${where} play the new file at once.` : `${where} is empty now.`),
    h('label', { class: 'name-field' }, h('span', {}, `Name on the pedal (at most ${NAME_MAX} characters)`), name), bad,
    h('div', { class: 'buttons' }, h('button', { type: 'button', onclick: () => $('sheet').close() }, 'Cancel'), go));
  name.focus(); name.select();
}

/** TONE3000: the popup opens in this click; then tone, model, download, and the usual Load dialog. */
async function fromT3k(kind, slot) {
  if (st.busy) return;
  const chooseModel = (tone, models) => new Promise((done) => {
    const choose = (m) => { $('sheet').removeEventListener('close', none); $('sheet').close(); done(m); }, none = () => done(null);
    sheet(`${tone.title}: which one?`, h('p', { class: 'quiet' }, `This tone has ${models.length} files. Pick the one to load.`),
      h('div', { class: 'picks' }, models.map((m) => h('button', { type: 'button', class: 'pick', onclick: () => choose(m) }, h('span', {}, m.name || `Model ${m.id}`), m.size && h('small', {}, m.size)))));
    $('sheet').addEventListener('close', none, { once: true });
  });
  const busy = async (text, fn) => { status(text, 'work'); try { return await fn(); } finally { if (st.link) ready(); } };
  let got;
  try { got = await T3K.pick(kind, { chooseModel, busy }); } catch (e) {
    if (e.kind !== 'cancel') sheet('TONE3000', h('p', { class: 'note' }, e.message)); else toast('TONE3000 closed. Nothing was loaded.');
    renderFiles(); return;
  }
  renderFiles();
  if (!got) return;
  const note = T3K.noteFor(got, ''), file = new File([got.bytes], got.fileName);
  await loadFile(kind, slot, file, note);
}

// ---------------------------------------------------------------- dialogs

function sheet(title, ...body) { $('sheet-title').textContent = title; $('sheet-body').replaceChildren(...body.filter((x) => x !== false && x != null)); if (!$('sheet').open) $('sheet').showModal(); }
function ask(title, text, yes, remember = false) {
  const d = $('ask');
  $('ask-title').textContent = title; $('ask-text').textContent = text; $('ask-yes').textContent = yes; $('ask-again').checked = false; $('ask-remember').hidden = !remember;
  d.returnValue = ''; d.showModal();
  return new Promise((ok) => d.addEventListener('close', () => { if (d.returnValue === 'yes' && remember && $('ask-again').checked) st.skipAsk = true; ok(d.returnValue === 'yes'); }, { once: true }));
}

function openBackup() {
  if (!st.link) return;
  const bar = h('progress', { max: 300, value: 0, hidden: true }), note = h('p', { role: 'status' }), start = h('button', { type: 'button', class: 'primary' }, 'Start backup'), stop = h('button', { type: 'button', hidden: true, onclick: () => st.stop?.abort() }, 'Cancel');
  start.addEventListener('click', async () => {
    if (st.busy) return;
    st.stop = new AbortController(); start.hidden = true; stop.hidden = false; bar.hidden = false;
    await run('Backup running…', async () => {
      try {
        const { blob, fileName, manifest } = await makeBackup(st.link, { signal: st.stop.signal, progress: (n, all) => { bar.max = all; bar.value = n; note.textContent = `${n} of ${all} patches`; } });
        const a = h('a', { href: URL.createObjectURL(blob), download: fileName }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
        note.textContent = `Saved ${fileName}: ${manifest.patches.length} patches${manifest.failed.length ? `. ${manifest.failed.length} items could not be read, see manifest.json` : ''}.`;
      } catch (e) { note.textContent = e.message === 'cancelled' ? 'Cancelled. No file was saved.' : `Stopped. ${message(e)}`; }
    });
    st.stop = null; stop.hidden = true; bar.hidden = true; start.hidden = false;
  });
  sheet('Back up the pedal', h('p', {}, 'Saves one ZIP file with all 300 patches, the settings and the names of your IR, NAM and Sound Clone files.'), h('p', { class: 'quiet' }, 'Those files themselves and your chain templates are not included. You can put single patches or all of them back with Restore from a backup; most settings too.'),
    !st.link.demo ? h('p', { class: 'quiet' }, 'The pedal goes through all patches. Save your edits first and do not touch it until the end.') : '', bar, note, h('div', { class: 'buttons' }, stop, start));
}
/** Puts patches of a backup back in their own places. What was there is kept until the page is closed. */
async function openRestore(file) {
  if (!onPedal() || st.busy) return;
  let b;
  try { b = await BackupLink.open(getLibrary(), new Uint8Array(await file.arrayBuffer())); b.checkFor(st.link.profile); } catch (e) { toast(`This file cannot be used: ${e.message}.`); return; }
  const list = b.manifest.patches.map(({ index: i }) => ({ i, raw: b.patches[i], name: decodePatch(b.patches[i]).name }));
  const rows = list.map((p) => { const box = h('input', { type: 'checkbox', checked: p.i === st.index, onchange: () => count() }); return { p, box, el: h('label', { class: 'pick' }, box, h('b', {}, patchLabel(p.i)), h('span', {}, p.name), st.names[p.i] !== p.name && h('small', {}, `now ${st.names[p.i]}`)) }; });
  const sets = h('input', { type: 'checkbox', onchange: () => count() });
  const shown = () => rows.filter((r) => !r.el.hidden), chosen = () => rows.filter((r) => r.box.checked).map((r) => r.p);
  const find = h('input', { type: 'search', placeholder: 'Search', 'aria-label': 'Search the backup', oninput: () => { const q = find.value.trim().toLowerCase(); rows.forEach((r) => { r.el.hidden = !`${patchLabel(r.p.i)} ${r.p.name}`.toLowerCase().includes(q); }); } });
  const all = h('button', { type: 'button', onclick: () => { const v = shown(), on = !v.every((r) => r.box.checked); v.forEach((r) => { r.box.checked = on; }); count(); } }, 'All / none');
  const bar = h('progress', { hidden: true, value: 0 }), note = h('p', { role: 'status' }), go = h('button', { type: 'button', class: 'primary', onclick: () => write(chosen(), false, sets.checked ? b.pages : null) });
  const stop = h('button', { type: 'button', hidden: true, onclick: () => st.stop?.abort() }, 'Stop'), back = h('button', { type: 'button', hidden: true }, 'Put back what was replaced');
  const count = () => { const n = chosen().length, what = n === 1 ? patchLabel(chosen()[0].i) : `${n} patches`; go.disabled = !n && !sets.checked; go.textContent = `Restore ${sets.checked ? (n ? `${what} + settings` : 'settings') : what}`; };
  async function write(todo, undoing = false, pages = null) {
    if ((!todo.length && !pages) || st.busy) return;
    const home = st.index, replaced = []; let failed = '', old = null, extra = '';
    st.stop = new AbortController(); const { signal } = st.stop;
    for (const x of [go, back, all, find, sets]) x.disabled = true;
    stop.hidden = bar.hidden = false; bar.max = todo.length || 1; bar.value = 0;
    await run('Restoring…', async () => {
      try {
        for (const p of todo) {
          if (signal.aborted) break;
          note.textContent = `${patchLabel(p.i)} ${p.name}`;
          const was = await st.link.readPatch(p.i);
          replaced.push({ i: p.i, raw: was, name: decodePatch(was).name }); // first keep it, then write
          await st.link.restorePatch(p.i, p.raw); st.names[p.i] = p.name; bar.value += 1;
        }
        if (pages && !signal.aborted) {
          note.textContent = 'Settings';
          old = await st.link.settingPages(); const x = await st.link.restoreSettings(pages);
          extra = ` Settings: ${x.changed} changed${x.skipped ? `, ${x.skipped} skipped` : ''}.`;
        }
      } catch (e) { failed = message(e); }
      try { const raw = await st.link.readPatch(home); st.scene = await st.link.currentScene(); setDirty(false); st.sel = null; st.fileName = null; show(raw, home); } catch (e) { failed ||= message(e); }
    });
    st.stop = null; stop.hidden = bar.hidden = true;
    for (const x of [all, find, back, sets]) x.disabled = false;
    count();
    st.pages = null;
    note.textContent = `${todo.length ? `${bar.value} of ${todo.length} patches ${undoing ? 'put back' : 'restored and checked'}.` : ''}${extra}${failed ? ` Stopped: ${failed}` : ''}`;
    back.hidden = undoing || !(replaced.length || old); back.onclick = () => write(replaced, true, old);
  }
  count();
  sheet('Restore from a backup', h('p', {}, `${b.title}, ${list.length} patches. Each one goes back to its own place and replaces what is there now.`),
    h('p', { class: 'quiet' }, 'Changes you did not save in the current patch are lost. IR and NAM files are not in the backup. Do not touch the pedal until the end.'),
    h('label', { class: 'pick', title: 'Inputs, outputs, EXP/CTRL jacks, display mode and Global EQ bands' }, sets, h('span', {}, 'Settings too: inputs, outputs, EXP/CTRL jacks and Global EQ bands. MIDI, USB levels and colours stay as they are.')),
    h('div', { class: 'find' }, find, all), h('div', { class: 'picks' }, rows.map((r) => r.el)), bar, note, h('div', { class: 'buttons' }, back, stop, go));
}
const openAbout = () => { const l = st.link; sheet('About', ...aboutBody(!l ? null : { kind: l.copy ? 'file' : l.demo ? 'demo' : l.bluetooth ? 'bt' : 'usb', firmware: l.firmware, title: l.title })); };

// ---------------------------------------------------------------- connection

/** One job at a time; errors end in the connection chip. */
/** Centred, blocking progress card over a blurred page. set(0..1) moves the bar; without it the bar just runs. */
function work(title, text) {
  const veil = $('work'), bar = $('work-bar');
  $('work-title').textContent = title; $('work-text').textContent = text; bar.removeAttribute('value'); veil.hidden = false;
  return { set: (f) => { bar.value = Math.min(1, f); }, text: (t) => { $('work-text').textContent = t; bar.removeAttribute('value'); }, done: () => { veil.hidden = true; } };
}
async function run(text, fn) {
  if (st.busy) return;
  st.busy = true; document.body.classList.add('busy'); status(text, 'work');
  try { await fn(); if (st.link) ready(); } catch (e) { status(message(e), 'bad'); } finally { st.busy = false; document.body.classList.remove('busy'); }
}
const ready = () => status(st.link.demo ? st.link.title : `Live, ${st.link.firmware}`, 'good');
const message = (e) => (/timeout|no answer/i.test(e.message) ? 'The pedal does not answer. Close the Hotone software, then switch the pedal off and on.' : e.message.charAt(0).toUpperCase() + e.message.slice(1));

async function attach(make) {
  await run('Connecting…', async () => {
    const link = await make();
    Object.assign(st, { link, index: link.index, pages: null, sel: null });
    link.addEventListener('close', () => { if (st.link === link) { detach(); status('Connection lost', 'bad'); } });
    setDirty(!link.demo); // the pedal may hold edits from before: better one question too many
    link.addEventListener('dirty', (e) => { if (st.link === link) setDirty(e.detail); });
    link.addEventListener('mode', (e) => { if (st.link === link && st.foot !== e.detail) { st.foot = e.detail; renderPedal(); } }); // MODE pressed on the pedal
    link.addEventListener('patch', (e) => { if (!st.stop) { setDirty(false); st.scene = 0; show(e.detail.raw, e.detail.index); link.currentScene().then((s) => { st.scene = s; render(); }).catch(() => {}); } });
    st.scene = await link.currentScene();
    if (st.tab !== 'settings') st.tab = 'chain';
    show(link.first, link.index);
    status('Reading names…', 'work');
    st.names = await link.patchNames();
    st.lists = { ir: await link.irNames(), nam: await link.namNames(), clone: await link.cloneNames() };
    render();
  });
  if (st.link && st.tab === 'settings') renderSettings();
}
function detach() { const l = st.link; Object.assign(st, { raw: null, undo: [], extra: {}, link: null, names: [], pages: null, patch: null, fileName: null, index: null }); if (st.tab !== 'settings') st.tab = 'chain'; l?.close(); status('Not connected'); render(); }
async function openFile(file) {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (/\.zip$/i.test(file.name)) { const link = await BackupLink.open(getLibrary(), bytes); if (st.link) detach(); await attach(async () => link); return; }
    const raw = decodePrst(bytes);
    st.scene = 0; st.tab = 'chain'; st.sel = null; show(raw, st.index ?? 0, file.name);
    if (!st.link) status('File');
  } catch (e) { status(`This file cannot be opened: ${e.message}`, 'bad'); }
}

// ---------------------------------------------------------------- start

await loadLibrary();
loadEffectInfo();
T3K.loadConfig().then(() => { if (st.tab === 'files') renderFiles(); });
const demo = (profile = STAGE) => { if (st.link) detach(); attach(async () => new DemoLink(getLibrary(), profile)); }, connect = async (bt = false) => { if (st.busy) return; const made = await pickDevice({ bt: bt === true, open: (ports) => StageLink.connect((t) => console.debug(t), ports) }); if (made) await attach(async () => { const link = made; link.editing = true; st.scene = await link.currentScene(); if (!link.profile.tested) return link; toast(link.bluetooth ? 'Live over Bluetooth. Press Save to keep a change. For backups and NAM/IR files a USB cable is faster.' : 'Live: what you change is heard at once. Press Save to keep it.'); return link; });
  // a device we could not test ourselves: say so once, and let the user stay read only
  const l = st.link;
  if (l && !l.demo && !l.profile.tested) {
    const go = await ask(`${l.profile.name}: not tested yet`, `Hompero Studio was made on an Ampero II Stage. The ${l.profile.name} should take the same commands, but nobody has tried them on one yet. Make a backup first (menu > Backup). Changes are heard at once and kept only with Save. If something looks wrong, switch the pedal off and on, and please report it on GitHub.`, 'Edit anyway');
    if (st.link === l) { l.editing = go; render(); toast(go ? 'Live: what you change is heard at once. Press Save to keep it.' : `${l.profile.name}: read only.`); }
  }
  // a modified (custom) firmware: say it once per connection, block nothing
  if (l && !l.demo && st.link === l && !isStockFirmware(l.firmware)) {
    sheet('This firmware does not look stock',
      h('p', {}, `The pedal says its firmware is "${l.firmware}". Hotone's own firmware answers like "V1.7.0", so this is probably a modified or custom firmware.`),
      h('p', {}, 'Hompero Studio was made and tested on the stock V1.7.0. Everything stays available, but nobody has tried it on this firmware: you use it at your own risk. Make a backup first (menu > Back up the pedal) and please report anything odd on GitHub.'),
      h('div', { class: 'buttons' }, h('button', { type: 'button', class: 'primary', onclick: () => $('sheet').close() }, 'I understand')));
  }
};
const on = (sel, fn) => document.querySelectorAll(sel).forEach((b) => b.addEventListener('click', () => { if ($('menu').matches(':popover-open')) $('menu').hidePopover(); fn(); }));
on('[data-connect]', () => connect()); on('[data-bt]', () => connect(true)); if (bleAvailable()) $('bt-hint').hidden = false; on('[data-demo]', () => demo()); on('[data-file]', () => $('file').click()); on('#m-disconnect', detach); on('#m-backup', openBackup); on('#m-restore', () => $('zip').click()); $('zip').addEventListener('change', (e) => { if (e.target.files[0]) openRestore(e.target.files[0]); e.target.value = ''; }); on('#m-about', openAbout);
on('#reorder', startReorder); $('patches').addEventListener('pointerdown', dragReorder); on('#m-import', () => pickPrst()); $('prst').addEventListener('change', (e) => { if (e.target.files[0]) openImport(e.target.files[0], st.importAt); e.target.value = ''; });
on('#check-chip', openChecks); on('#undo', undo); on('#rename', openRename); on('#save', openSave); on('#compare', openCompare); on('#copy-scene', () => openCopyScene()); on('#patch-open', () => { if (phone.matches) go('list'); });
document.querySelectorAll('button[data-tab]').forEach((b) => b.addEventListener('click', () => go(b.dataset.tab)));
$('file').addEventListener('change', (e) => { if (e.target.files[0]) openFile(e.target.files[0]); e.target.value = ''; });
$('search').addEventListener('input', renderList);
phone.addEventListener('change', () => { if (!phone.matches && !['settings', 'ai', 'files'].includes(st.tab)) st.tab = 'chain'; render(); });
addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'z' && st.patch && e.target.tagName !== 'INPUT') { e.preventDefault(); undo(); return; }
  if (!st.patch || st.tab === 'settings' || st.tab === 'ai' || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || document.querySelector('dialog[open]') || e.ctrlKey || e.altKey || e.metaKey) return;
  if (/^[1-9]$/.test(e.key) && +e.key <= st.patch.scenes.length) toScene(e.key - 1);
  const m = /^block:(\d+)$/.exec(st.sel), d = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -6, ArrowDown: 6 }[e.key];
  if (m && d && +m[1] + d >= 0 && +m[1] + d < 12) { e.preventDefault(); select(`block:${+m[1] + d}`); }
});
if (!navigator.requestMIDIAccess) { $('no-midi').hidden = false; document.querySelectorAll('[data-connect]').forEach((b) => { b.disabled = true; }); }
render();
if (new URLSearchParams(location.search).has('demo')) demo(profileById(new URLSearchParams(location.search).get('demo')) ?? STAGE); // ?demo, ?demo=ampero2, ?demo=stomp

// Windows / Android apps: "a new version is available" (update.js); nothing happens in a browser.
startUpdateChecks((r, a) => {
  const bar = $('update-bar'), btns = $('update-buttons');
  bar.hidden = !r; if (!r) return;
  $('update-title').textContent = `Hompero Studio ${r.version} is available`;
  const text = (t, bad = false) => { $('update-text').textContent = t; $('update-text').classList.toggle('bad', bad); };
  text(`You have ${a.mine}.${r.size ? ` Download: ${r.size}.` : ''}${a.kind === 'android' ? ' Android asks to install it over this app; your settings stay.' : ' The setup replaces this app; your settings stay.'}`);
  const go = h('button', { class: 'primary' }, a.kind === 'windows' ? 'Download and install' : 'Download'), wait = h('button', {}, 'Later');
  go.onclick = async () => {
    go.disabled = wait.disabled = true;
    try { await a.install((p) => text(`Downloading… ${Math.round(p * 100)} %`)); if (a.kind === 'android') { text('The download opens in the browser. Open the file when it is done.'); wait.disabled = false; wait.textContent = 'Close'; } }
    catch (x) { text(`The update did not work: ${x.message ?? x}. Try again later, or download it from the website.`, true); go.disabled = wait.disabled = false; }
  };
  wait.onclick = a.later;
  btns.replaceChildren(wait, go);
});
