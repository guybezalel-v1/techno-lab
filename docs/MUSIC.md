# How it writes music

Nothing is drawn note by note at random. Every decision is made in the order a producer would make it, and each one limits
the next.

1. **The wish** (`prompt.ts`, `generate.ts: specFor`). Words, dials and style become a `MusicSpec`: tempo, key, scale, length,
   energy, darkness, atmosphere, complexity, surprise, swing, polyrhythm, chords, structure, and wishes per instrument.
2. **The plan** (`generate.ts: plan`). Which instruments take part, who owns the low end, and one chord loop of eight bars
   that all parts share. Chords that would sound unstable in a loop are swapped for relatives, and over a bass that stays on
   the root, notes that would grind against it are left out.
3. **The parts** (`patterns.ts`). Each instrument has playing styles built from rhythm masks that belong to the genre, and
   pitch rules: basses lean on root, octave and flat second; melodies are motifs that are repeated, answered, moved and
   resolved, with strong beats on chord tones; arpeggios walk through voice-led chords; acid lines use few pitches, with
   accents and slides placed by euclidean rhythms. Every part is written as six related patterns: main, answer, peak,
   sparse, build and fill.
4. **The sounds** (`generate.ts: soundAndMix`). Presets are chosen by style and by words, drums are tuned to the key, and
   each part gets its place in the spectrum and the stereo field.
5. **The form** (`arrange.ts`). Section lengths follow from the requested time and never repeat the same proportions. Within
   a section, layers enter and leave, phrases answer each other in fours, drums take a breath every sixteen bars, and the
   lead voice disappears for a moment before it returns.
6. **The movement** (`arrange.ts: writeAutomation`). Filters open over whole sections, the low end drains away in a build,
   reverb blooms, risers and impacts mark the turns, and the level leans in towards the peak.
7. **The mix** (`engine/balance.ts`). The busiest bars are played through the real engine, each channel's loudness is
   measured the way broadcasters do it (ITU-R BS.1770 weighting), and the faders are set to a target balance.

## Seeds

All choices come from one seeded generator that is split by name (`rng.fork('part-bass')`), so a change in one part never
shifts the others. The same seed and settings give the same notes, sounds and arrangement on every computer. "Surprise"
widens the choices; it does not make them unrepeatable.

Notes can carry a chance below 100%. Whether such a note plays depends only on the seed and its place in the song, so
playback, WAV and MIDI agree.
