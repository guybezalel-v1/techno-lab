# How Techno Lab is built

```
 interface (React)            state (store, edit history, actions)
      src/ui      ───────────────▶  src/state
                                        │ whole projects in, small messages out
                                        ▼
                                   src/engine/host.ts ── messages ──▶ AudioWorklet: src/dsp/engine.ts
                                        │                                  ▲ the same code
                                        └── jobs ──▶ Web Worker ───────────┘ exports, auto mix, fallback playback

 src/core   pure music logic: theory, patterns, arrangement, prompts, instructions, MIDI, WAV, ZIP
 src/data   IndexedDB and saving files        src/ai   model adapters        src/midi   controllers
```

`src/core` and `src/dsp` know nothing about browsers. They run in Node, which is how the tests render audio.

| Part of the brief | Where |
| --- | --- |
| Audio Engine | `src/dsp/engine.ts`, driven by `src/engine/host.ts` |
| Transport and Scheduler | `src/dsp/engine.ts` (`collect`, `notes`), `src/core/timing.ts` |
| Instrument Engine | `src/dsp/drums.ts`, `synths.ts`, `fx-voices.ts`, `strip.ts` |
| Pattern Generator | `src/core/patterns.ts`, `variation.ts` |
| Music Theory Engine | `src/core/theory.ts` |
| Arrangement Engine | `src/core/arrange.ts`, `generate.ts` |
| Effects Engine | `src/dsp/effects.ts`, `perf.ts` |
| Mixer | `src/dsp/strip.ts`, `src/engine/balance.ts`, `src/ui/Mixer.tsx` |
| AI Adapter | `src/ai`, `src/core/instructions.ts` |
| Project Repository | `src/data/repository.ts`, `src/core/project.ts` |
| Export Engine | `src/engine/render.ts`, `src/core/midi.ts`, `wav.ts`, `zip.ts` |

## Decisions worth knowing

**One engine for playback and export.** Synthesis, sequencing and effects are plain TypeScript that turns a project into
blocks of 128 samples. It runs in an AudioWorklet for playback, in a worker for exports, and in Node for tests. So an export
is the thing you heard, calculated faster, and not a second implementation that has to be kept in step. This is also why
Tone.js is not used: it schedules Web Audio nodes from the main thread, and its offline rendering would have been a
different code path.

**The sample clock is the only clock.** The position in the song is calculated from the number of samples since playback
started (`anchorPos + samples * stepsPerSample`). It is never accumulated, so it cannot drift, and notes start on the exact
sample inside a block. Interface timers play no part in it.

**Notes are found, not scheduled.** For each block the engine asks which notes fall into it. Changing a pattern, the tempo
or the arrangement during playback therefore just works, with nothing to cancel or reschedule.

**The interface sends differences.** The app edits immutable project objects. `src/engine/sync.ts` compares the old and the
new project and sends only what changed. A knob movement is one small message.

**No allocation while playing.** Voices, delay lines and filters are created once. The engine creates no Web Audio nodes
per note; the graph is one worklet, a volume control and two analysers.

**Automation is relative.** A curve moves a knob from where it stands, in knob travel. Turning the knob later keeps the
shape of the curve.

**State is one store with the shape of Zustand's.** `src/state/create-store.ts` has about forty lines and the same
interface (`create`, selectors, `getState`, `setState`, `subscribe`). To switch to Zustand, change that one import.

## A project

`Project` in `src/core/types.ts` is plain JSON:

- `channels`: one per instrument, with parameters, mute, solo, sample and pattern slots.
- `patterns`: notes with start, length, pitch, velocity, chance, slide and accent. Times are in sixteenth notes and may be fractions.
- `sections`: type, name, length in bars, and for each channel one pattern (or silence) per four bars, plus automation.
- `spec`: the musical wish it was generated from, so that parts can be written again later.

Everything that enters the app from outside passes `readProject`, which repairs what it can and explains what it cannot.

## Signal path

```
 voice → filter → saturation → distortion → EQ → compressor → chorus → phaser → width → fader, pan → master
                                                                     └ sends → reverb, delay ───────────┘
 master: gain → live effects → three-band tone → glue compressor → tape saturation → look-ahead limiter
```

The sidechain follows the kick's notes, not its audio, so its shape is the same at every volume.

## Adding things

- **A parameter:** add it to the table in `src/core/params.ts` and read it in `src/dsp`. Knob, automation, MIDI mapping,
  presets, assistant and tests pick it up from there.
- **A style:** add an entry to `src/core/genres.ts`, and its words to `src/core/prompt.ts`.
- **A sound:** add it to `src/core/presets.ts` and run `npm run calibrate`, which matches its loudness to the others.

After any change to voices, presets or the generator, run `npm run calibrate` so that preset levels and the demo mixes are
measured again.
