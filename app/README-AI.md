# Hompero Studio + Ampero Sketch AI v0.3.0

A local custom build: the Hompero Studio editor (open source, MIT, by
geppo1988 and contributors) plus an **AI Preset** tab from Ampero Sketch
v1.16.6. Generate a preset with AI, then apply it straight to an Ampero II
Stage through Hompero's live edit, with no .prst export/import and no Wine.

## How to run it

1. Extract this zip, run a simple local server from the extracted folder,
   for example `python3 -m http.server 8765`, and open
   `http://localhost:8765` in **Chrome or Edge**. Opening `index.html`
   directly from a file can fail to load the effect data because of browser
   limits, so use the local server. Firefox/Safari do not support Web MIDI.
2. Plug the pedal in over USB, switch it on, close the official Hotone
   software, then click **Connect the pedal** and allow MIDI access.
3. **Back up the pedal first**: menu ☰ → Back up the pedal. Keep the zip.
4. Open the **AI Preset** tab, type a tone request in the one free-text
   field (for example "Shine by Collective Soul, chorus riff", or paste a
   Spotify/YouTube link plus a tone description), open the Tone brief if
   you want to be more specific, choose a provider and model, paste your
   API key, save it, then **Generate preset with AI**.
5. Check the block chain and the repair notes, then **Apply to pedal**.
   The preset goes into the edit buffer of the active patch and is heard at
   once, but it is **not saved yet**. If it sounds right, press **Save** on
   the Patch tab. If not, **Undo** reverts the whole apply.

## AI providers (your own key)

- **OpenRouter** (default `openrouter/free`): very likely works from the
  browser.
- **Gemini** (`gemini-flash-latest` and the other Ampero Sketch models):
  proven working from local Chrome, including agentic mode below.
- **Groq**: very likely blocked by CORS from a browser.
- **Sumopod**: CORS not verified yet; prepaid, top up before a key can be
  created.

The key is stored only in the localStorage of this browser, sent only to
your chosen provider, and never included in backups/exports. Other models
can be typed in through the "Other model" choice.

## What works in this build

- Two-stage generation: stage 1 picks blocks from about 67 candidates,
  stage 2 fills in parameters. One automatic repair round if stage 1 is
  invalid; if stage 2 cannot be read, the preset still builds with factory
  default parameters plus an honest note.
- Deterministic auto-fixes: duplicate blocks removed, signal order tidied
  (a cab before the amp is moved), estimated DSP over 85% drops optional
  MOD/DLY/RVB blocks, unknown parameters removed, values clamped to the
  library ranges.
- Tolerant JSON: code fences, prose around the JSON, trailing commas,
  single quotes, and truncated JSON can still be read.
- Tone brief: song section, guitar role, guitar/pickup, gain character,
  must-have effects, effects to avoid, ambience, notes.
- Spotify/YouTube links in the request field (new in v0.2.1): Spotify
  track/album and YouTube video/shorts/youtu.be links are detected
  automatically, title and artist/channel are read through the official
  oEmbed endpoints with no API key, shown in the panel as "Title — Artist",
  and sent to the AI in both Regular mode and the agentic researchers.
  Spotify oEmbed does not give the artist name, so the artist is read from
  the Spotify track/album page metadata when possible. Tracking parameters
  (`si=`, `utm_*`, `fbclid`) are cleaned from the displayed request text.
  If the metadata cannot be read because of CORS, network, or a non-public
  link, generation still runs with your request as written and the panel
  shows an honest note; title and artist are never invented. Type the
  artist and title in the same field if needed. The AI provider key is
  never sent to Spotify/YouTube.
- Applying to the pedal uses Hompero's own live-edit messages, already
  tested on a Stage; no new messages are invented. Hompero Undo covers the
  whole apply.
- Ampero Sketch evaluation rubric (new in v0.2.2): after a Regular or
  Agentic generation, the "Score this result" button opens manual scoring
  on six weighted dimensions (gain character 25, amp/cab voicing 25,
  signature effects 20, delay/reverb space 10, dynamics response 10,
  readiness 10; scale 1 to 5, weighted final score). Twelve complaint
  labels, tweak distance, minutes to usable, and free notes are stored too.
  Scoring is purely manual after hearing the pedal, with no API calls and
  no extra cost. The log lives in the localStorage of this browser,
  per-provider/model averages show in the panel, and the log exports as
  hompero-evaluation.json or hompero-evaluation.csv. Agentic results record
  depth, call count, model mode, researcher and designer models, and USD
  cost on their scoring entry. "Save + prepare regeneration with
  correction" turns complaints into correction instructions sent with the
  next generation (Regular or Agentic) until cancelled from the correction
  banner. A golden set of test songs is included, starting with Shine by
  Collective Soul; "Use in AI Preset" loads its request and target section.
- Stage 1 AI assumptions are shown as the first note of the generated
  result instead of being dropped. "Cancel waiting for AI" stops waiting in
  the browser and ignores late results; API calls already running may still
  be billed by the provider. Tone brief fields save while typing, not only
  when the field loses focus.
- Offline wizard (new in v0.3.0): "Generate Offline (no API key)" builds a
  preset from keyword heuristics with no API key and no internet, honouring
  must-have/must-not effects from the tone brief. It can also suggest a
  Scene 1 Verse / Scene 2 Chorus difference.
- Copy Prompt / Share Prompt / Import AI Result (new in v0.3.0): copy or
  download an "# AmperoSketch AI v1" prompt for any AI chat, then paste the
  reply back. Import accepts that text format or a JSON plan, recovers
  lightly broken JSON, and validates blocks and parameters with the same
  deterministic fixes as generation. Non-serial routing lines and
  footswitch/expression/Quick Para lines are reported as not applied by
  this path instead of being sent blindly.
- AI preset library (new in v0.3.0): generated, offline-wizard, and
  imported presets are saved automatically in this browser's localStorage
  (max 100 presets, safe text limit about 1.5 MB), with load, rename,
  delete, and JSON export/import. Exports contain no API key.
- Generated scene differences (new in v0.3.0): when the request or brief
  asks for different song sections, generation may propose up to five
  scenes (names max 8 characters; only bypass, parameters, master, and
  tempo differ). "Apply to pedal" loads the chain, all scene names, and
  the differences of the scene that is playing. Hompero live messages can
  only change parameters/bypass of the active scene, so other scenes are
  applied one at a time: switch scene on the Patch tab, come back, and
  press "Apply this scene's differences". Scene names are written for all
  scenes (max 7 characters over the live path).

## Gemini agentic mode (new in v0.2.0)

Choose the **Gemini** provider, set **Generation mode** to **Agentic
Gemini**, then pick a depth:

- **Light**: Song Researcher + Hotone Researcher, usually 5 API calls,
  max 8. No critic repair round.
- **Standard**: three researchers, usually 8 calls, max 12, one repair
  round if the Critic finds real problems.
- **Deep**: three researchers over two research rounds, usually 11 calls,
  max 18, one repair round.

The Song Researcher, Rig and Forum Researcher, and Hotone Researcher search
sources through Google Search grounding (the Hotone Researcher is directed
at community.hotone.com and may only recommend clones from the local
262-title catalog). The Preset Designer builds the preset from the tone
brief and research findings through the same two-stage path, and the Critic
checks DSP, must-have/forbidden effects, and fit with the research. Per-agent
progress, research summaries, source links, critic notes, token usage, and
estimated cost show in the panel. Unsourced claims are marked as guesses.

The default economical model split: researchers use `gemini-3.8-flash`,
designer and critic use the Gemini model you selected, for example
`gemini-4-hydrogen`. It can be changed to "Researchers use the selected
model". A cost estimate shows in the panel before the run; the real figure
follows the recorded tokens and grounding queries. Grounding is free up to
5,000 queries/month on Gemini 3 and up, then $14 per 1,000 queries.

An agentic result is applied to the pedal exactly like Regular mode: edit
buffer, Save to store, Undo to revert. Clone recommendations from research
still cannot be loaded over live edit; load them manually from the clone
slot on the pedal.

## Honest limits

- Generated routing is always **serial**. Scene differences apply per
  scene as described above, because Hompero live messages only reach the
  active scene; there is no single message that writes all five scenes.
- **Clone/NAM blocks are not generated**: a capture title cannot be loaded
  as slot content over live edit, so such blocks are skipped with a note
  instead of being sent blindly. Load clones/NAM manually as usual.
- Agentic mode has not yet been tested with a key and a physical pedal from
  this build. What is tested: all Hompero tests and the 219-check AI suite
  (50 core including apply to a demo patch, live-message safety, and undo;
  41 agentic with a fake Gemini: grounding and sources, unsourced claims
  become guesses, empty-reply retry at 32,000 tokens, critic repair, call
  limits per depth, cost math; 32 link metadata with fake fetch:
  Spotify/YouTube oEmbed, Spotify page artist fallback succeeding and
  failing, total failure still generates, tracking parameters cleaned;
  26 rubric: weights and weighted score, agentic and regular entries,
  complaint corrections, per-provider/model averages, CSV export, golden
  set, stage 1 assumptions shown; 70 parity v0.3.0: offline wizard,
  copy/import round-trip and honest rejection, library storage/export/
  import without keys, scene-difference normalization and per-scene
  apply).
  Regular generation and apply/save are proven on a physical pedal in
  v0.1.x.
- CORS behaviour of Spotify/YouTube oEmbed and the Spotify page from local
  Chrome is not yet proven in a real browser; only the parsing logic and
  failure paths are proven through fake-fetch tests. If the browser blocks
  it, the panel shows an honest failure note and generation still runs.
- The rubric UI and flow are not yet tested in a real browser with a
  key and physical pedal; only the scoring, correction, averages, CSV, and
  golden set logic are tested automatically. The same goes for the v0.3.0
  offline wizard, copy/import, library, and scene-difference UI: logic is
  tested automatically, the real-browser and on-pedal feel is not yet.
- The generated preset name is not written to the pedal when applying; the
  name is given when you press Save, as in the normal Hompero flow.
