/** Works out the smallest set of messages that brings the engine up to date with a changed project. */
import { CHANNEL_IDS } from '../core/types.ts';
import type { Project } from '../core/types.ts';
import type { EngineProject } from '../dsp/engine.ts';
import type { ToEngine } from './protocol.ts';

export const forEngine = (p: Project): EngineProject => ({
  bpm: p.bpm, swing: p.swing, seed: p.seed, channels: p.channels, patterns: p.patterns, sections: p.sections, master: p.master,
});

export function diffProject(before: Project | null, after: Project): ToEngine[] {
  if (before === after) return [];
  if (!before || before.id !== after.id) return [{ t: 'load', project: forEngine(after) }];
  const out: ToEngine[] = [];
  if (before.bpm !== after.bpm || before.swing !== after.swing || before.seed !== after.seed) {
    out.push({ t: 'globals', bpm: after.bpm, swing: after.swing, seed: after.seed });
  }
  if (before.patterns !== after.patterns) {
    const changed = Object.values(after.patterns).filter((p) => before.patterns[p.id] !== p);
    if (changed.length > 24) return [{ t: 'load', project: forEngine(after) }];
    for (const pattern of changed) out.push({ t: 'pattern', pattern });
    for (const id of Object.keys(before.patterns)) if (!after.patterns[id]) out.push({ t: 'dropPattern', id });
  }
  if (before.channels !== after.channels) {
    for (const ch of CHANNEL_IDS) {
      const a = before.channels[ch];
      const b = after.channels[ch];
      if (a === b) continue;
      const onlyKnobs = a.mute === b.mute && a.solo === b.solo && a.sample === b.sample && a.sel === b.sel && a.slots === b.slots;
      if (onlyKnobs) {
        for (const [id, value] of Object.entries(b.params)) if (a.params[id] !== value) out.push({ t: 'param', ch, id, value });
      } else out.push({ t: 'channel', channel: b });
    }
  }
  if (before.sections !== after.sections) out.push({ t: 'sections', sections: after.sections });
  if (before.master !== after.master) {
    out.push({ t: 'master', values: Object.fromEntries(Object.entries(after.master).filter(([k, v]) => before.master[k] !== v)) });
  }
  return out;
}
