/** Demo tracks: a description, a seed and a mix. The composer writes the rest, the same way every time. */
import type { Project } from './types.ts';
import { CHANNEL_IDS } from './types.ts';
import { composeProject } from './generate.ts';
import { readPrompt } from './prompt.ts';
import { DEMO_MIXES } from './demo-mixes.ts';

export interface Demo {
  id: string;
  name: string;
  prompt: string;
  seed: number;
}

export const DEMOS: readonly Demo[] = [
  { id: 'demo-sodium', name: 'Sodium Lights', seed: 8, prompt: 'Create a dark melodic techno track at 135 BPM with a deep rolling bassline, atmospheric pads, hypnotic acid synths, a powerful kick, and a dramatic breakdown followed by an energetic drop.' },
  { id: 'demo-undertow', name: 'Undertow', seed: 8, prompt: 'Dark warehouse techno with a rolling rumble, dub stabs and cold metal percussion, 5 minutes' },
  { id: 'demo-constellation', name: 'Constellation', seed: 9, prompt: 'Melodic techno at 123 BPM in A minor, soaring lead, wide arps and a dramatic breakdown, 7 minutes' },
  { id: 'demo-corrosion', name: 'Corrosion', seed: 7, prompt: 'Acid techno at 138 BPM in F phrygian, squelchy 303 line, 909 drums, short breakdown' },
  { id: 'demo-pressure', name: 'Pressure Line', seed: 6, prompt: 'Hard techno at 151 BPM, distorted kick, hoover lead, screaming acid, 5 minutes' },
  { id: 'demo-quiet', name: 'Quiet Machine', seed: 5, prompt: 'Hypnotic minimal techno at 125 BPM, clicky percussion, polyrhythms, deep swing' },
  { id: 'demo-turbine', name: 'Turbine Hall', seed: 14, prompt: 'Industrial techno at 137 BPM, broken kick, distorted metal percussion, dark drones, 5 minutes' },
  { id: 'demo-passage', name: 'Long Exposure', seed: 5, prompt: 'Progressive techno in D minor, flowing arps, warm pads, evolving over 8 minutes' },
  { id: 'demo-strobe', name: 'Strobe', seed: 10, prompt: 'Peak time techno at 133 BPM with a driving riff, huge drops and a dramatic breakdown' },
  { id: 'demo-liquid', name: 'Liquid Sky', seed: 5, prompt: 'Psytrance at 143 BPM in D phrygian dominant, galloping psy bass, squelchy acid, crystal arps' },
  { id: 'demo-booth', name: 'Corner Booth', seed: 8, prompt: 'Groovy tech house at 127 BPM with congas, bouncy bass and organ stabs, 5 minutes' },
];

export function openDemo(demo: Demo, now = Date.now()): Project {
  const project = composeProject(readPrompt(demo.prompt, demo.seed).spec, { name: demo.name, prompt: demo.prompt, now });
  const mix = DEMO_MIXES[demo.id];
  if (mix) {
    CHANNEL_IDS.forEach((ch, i) => {
      const vol = mix.faders[i];
      if (vol !== undefined) project.channels[ch] = { ...project.channels[ch], params: { ...project.channels[ch].params, vol } };
    });
    project.master = { ...project.master, limit: mix.limit };
  }
  return project;
}
