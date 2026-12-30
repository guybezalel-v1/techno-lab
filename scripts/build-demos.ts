/**
 * Balance every demo track with the real engine and store the result, so demos open instantly with a finished mix.
 *   node scripts/build-demos.ts
 */
import { writeFileSync } from 'node:fs';
import { CHANNEL_IDS } from '../src/core/types.ts';
import { composeProject } from '../src/core/generate.ts';
import { readPrompt } from '../src/core/prompt.ts';
import { DEMOS } from '../src/core/demos.ts';
import { keyName } from '../src/core/theory.ts';
import { songSeconds } from '../src/core/timing.ts';
import { balance } from '../src/engine/balance.ts';

const rows = DEMOS.map((d) => {
  const p = balance(composeProject(readPrompt(d.prompt, d.seed).spec, { name: d.name }));
  const s = songSeconds(p);
  console.log(d.name.padEnd(16), p.genre.padEnd(12), p.bpm, keyName(p.root, p.scale).padEnd(22), `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`, p.sections.map((x) => `${x.type[0]}${x.bars}`).join(' '),
    CHANNEL_IDS.filter((c) => !p.channels[c].mute && ['lead', 'acid', 'arp', 'pad', 'bass', 'rumble', 'sub'].includes(c)).map((c) => `${c}:${p.channels[c].preset}`).join(', '));
  return `  '${d.id}': { faders: [${CHANNEL_IDS.map((c) => p.channels[c].params.vol).join(', ')}], limit: ${p.master.limit} },`;
});
writeFileSync(new URL('../src/core/demo-mixes.ts', import.meta.url), `/** Written by scripts/build-demos.ts: measured fader positions (in channel order) and limiter drive for each demo. */
export const DEMO_MIXES: Record<string, { faders: number[]; limit: number }> = {\n${rows.join('\n')}\n};\n`);
