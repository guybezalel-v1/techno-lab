# Licences

## In the app that people open

| What | Licence | Used for |
| --- | --- | --- |
| [React](https://react.dev), React DOM and Scheduler | MIT | The interface |
| [Tailwind CSS](https://tailwindcss.com) (generated styles) | MIT | Styling |
| [DM Sans](https://github.com/googlefonts/dm-fonts) (subset) | SIL Open Font License 1.1, full text in `src/assets/DM-Sans-OFL.txt` | Typeface |

Nothing else is bundled. There is no analytics, no remote font and no request to any server, apart from a model server
that someone sets up in Settings.

## Only while developing

| What | Licence |
| --- | --- |
| Vite, @vitejs/plugin-react | MIT |
| @tailwindcss/vite | MIT |
| esbuild | MIT |
| @types/react, @types/react-dom | MIT |
| TypeScript | Apache-2.0 |
| Playwright | Apache-2.0 |

## Audio

There are no audio files in this repository. All instruments are synthesised in real time (`src/dsp`), and the sample kit is
calculated by `src/core/sample-kit.ts` when it is first used. The patterns, chord loops, presets and demo tracks are original
and covered by the project's MIT licence.

The drum voices and the acid synth are modelled on the general design of analogue machines from the early 1980s. They
contain no recordings, code or data from any commercial instrument, and the names TR-909 and TB-303 belong to their owner.
