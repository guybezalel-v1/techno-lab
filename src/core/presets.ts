/** Factory sounds. All of them are synthesised, so there are no sample licences to worry about. */
import { mapChannels } from './types.ts';
import type { ChannelId, ParamValues } from './types.ts';
import { defaultParams, isSoundParam } from './params.ts';
import { PRESET_TRIMS } from './preset-trims.ts';

export interface Preset {
  name: string;
  /** Words that steer the generator and the search box. */
  tags: string[];
  params: ParamValues;
}

const p = (name: string, tags: string, params: ParamValues): Preset => ({ name, tags: tags.split(' '), params });

const RAW: Record<ChannelId, Preset[]> = {
  kick: [
    p('Warehouse 909', 'dark classic powerful peak', { punch: 0.62, sweep: 0.044, click: 0.32, drive: 0.3, dec: 0.42 }),
    p('Deep round', 'deep warm soft melodic', { punch: 0.42, sweep: 0.055, click: 0.12, drive: 0.14, dec: 0.46, lp: 9000 }),
    p('Tight punch', 'tight minimal clean', { punch: 0.7, sweep: 0.028, click: 0.42, drive: 0.2, dec: 0.27 }),
    p('House thump', 'house warm round', { punch: 0.5, sweep: 0.036, click: 0.3, drive: 0.22, dec: 0.33, eq2f: 160, eq2g: 1.5 }),
    p('Psy click', 'psy tight clicky fast', { punch: 0.86, sweep: 0.02, click: 0.55, drive: 0.16, dec: 0.21, eq3f: 4200, eq3g: 3 }),
    p('Hard distort', 'hard distorted aggressive raw powerful', { punch: 0.78, sweep: 0.05, click: 0.42, drive: 0.78, dec: 0.4, dist: 0.22, eq2f: 260, eq2g: -2.5, eq3f: 2600, eq3g: 2 }),
    p('Concrete', 'industrial raw distorted dark', { punch: 0.6, sweep: 0.06, click: 0.36, drive: 0.66, dec: 0.46, sat: 0.35, eq2f: 420, eq2g: -3, lp: 8000 }),
    p('Sub boom', 'deep long rumble', { punch: 0.5, sweep: 0.075, click: 0.16, drive: 0.32, dec: 0.72, lp: 7000 }),
  ],
  sub: [
    p('Pure sine', 'deep clean', { wave: 0, dec: 0.4, sus: 1, rel: 0.05, cut: 900, track: 0 }),
    p('Warm triangle', 'warm round', { wave: 1, dec: 0.5, sus: 0.9, rel: 0.06, cut: 240, drive: 0.25, track: 0.2 }),
    p('Gritty sub', 'distorted dark raw', { wave: 0, dec: 0.4, sus: 0.9, rel: 0.05, cut: 1200, drive: 0.62, track: 0 }),
    p('Plucked sub', 'tight rolling short', { wave: 0, dec: 0.2, sus: 0, rel: 0.04, cut: 1200, drive: 0.2, track: 0 }),
    p('Reese sub', 'dark moving wide', { wave: 2, uni: 2, det: 13, dec: 0.5, sus: 0.9, rel: 0.08, cut: 190, res: 0.1, drive: 0.3, width: 0.3 }),
  ],
  bass: [
    p('Rolling mono', 'rolling deep dark', { wave: 2, cut: 280, res: 0.2, env: 0.36, fdec: 0.12, dec: 0.22, sus: 0.22, rel: 0.04, sub: 0.35, drive: 0.32 }),
    p('Deep roller', 'deep warm soft rolling', { wave: 3, cut: 210, res: 0.12, env: 0.3, fdec: 0.2, dec: 0.26, sus: 0.35, rel: 0.05, sub: 0.45, drive: 0.24 }),
    p('Off-beat stab', 'tight punchy offbeat', { wave: 2, cut: 380, res: 0.22, env: 0.42, fdec: 0.12, dec: 0.18, sus: 0, rel: 0.04, sub: 0.25, drive: 0.4 }),
    p('Psy roller', 'psy fast tight rolling', { wave: 2, cut: 300, res: 0.16, env: 0.46, fdec: 0.075, dec: 0.115, sus: 0.05, rel: 0.02, sub: 0.2, drive: 0.3, track: 0.5 }),
    p('House pluck', 'house bouncy groovy warm', { wave: 3, cut: 340, res: 0.28, env: 0.4, fdec: 0.13, dec: 0.2, sus: 0.12, rel: 0.05, sub: 0.3, drive: 0.25 }),
    p('Reese', 'dark wide moving aggressive', { wave: 2, uni: 3, det: 20, cut: 520, res: 0.18, env: 0.12, fdec: 0.4, dec: 0.5, sus: 0.8, rel: 0.08, sub: 0.3, drive: 0.4, width: 0.6 }),
    p('Driven bass', 'distorted hard aggressive raw', { wave: 2, cut: 460, res: 0.25, env: 0.34, fdec: 0.12, dec: 0.2, sus: 0.15, rel: 0.03, sub: 0.25, drive: 0.85, dist: 0.2 }),
    p('FM growl', 'metallic industrial moving', { wave: 0, fm: 0.55, fmr: 1, cut: 1100, res: 0.15, env: 0.22, fdec: 0.18, dec: 0.24, sus: 0.2, rel: 0.04, sub: 0.35, drive: 0.4 }),
  ],
  rumble: [
    p('Warehouse rumble', 'dark rolling classic', { tail: 0.58, cut: 135, punch: 0.35, drive: 0.36, dec: 0.15, res: 0.1 }),
    p('Long tunnel', 'deep long atmospheric', { tail: 0.84, cut: 112, punch: 0.25, drive: 0.3, dec: 0.18, res: 0.12 }),
    p('Tight rumble', 'tight minimal punchy', { tail: 0.28, cut: 170, punch: 0.45, drive: 0.42, dec: 0.1 }),
    p('Distorted rumble', 'hard distorted industrial aggressive', { tail: 0.56, cut: 230, punch: 0.5, drive: 0.82, dec: 0.15, sat: 0.25 }),
    p('Soft swell', 'soft warm melodic', { tail: 0.72, cut: 98, punch: 0.15, drive: 0.16, dec: 0.2, atk: 0.015 }),
  ],
  clap: [
    p('909 clap', 'classic', { spread: 0.5, snap: 0.5, dec: 0.17 }),
    p('Room clap', 'wide atmospheric house', { spread: 0.6, snap: 0.35, dec: 0.32, width: 1.3 }),
    p('Tight clap', 'tight minimal short', { spread: 0.25, snap: 0.62, dec: 0.085 }),
    p('Dirty clap', 'distorted industrial raw hard', { spread: 0.52, snap: 0.45, dec: 0.2, dist: 0.42, eq2f: 700, eq2g: 3 }),
    p('Soft clap', 'soft warm deep', { spread: 0.7, snap: 0.15, dec: 0.2, lp: 5200 }),
  ],
  snare: [
    p('909 snare', 'classic', { snap: 0.55, punch: 0.4, dec: 0.17 }),
    p('Rim snare', 'tight minimal', { snap: 0.32, punch: 0.6, dec: 0.07, tune: 4 }),
    p('Industrial hit', 'industrial distorted hard raw', { snap: 0.7, punch: 0.5, dec: 0.28, tune: -3, dist: 0.5 }),
    p('Roll snare', 'build tight bright', { snap: 0.68, punch: 0.35, dec: 0.11, tune: 2 }),
    p('Noise snare', 'soft wide atmospheric', { snap: 1, punch: 0.1, dec: 0.2, width: 1.4 }),
  ],
  chh: [
    p('909 closed', 'classic', { metal: 0.42, dec: 0.075 }),
    p('808 tick', 'metallic tight', { metal: 0.85, dec: 0.055 }),
    p('Noise hat', 'soft warm house', { metal: 0.08, dec: 0.075, lp: 14000 }),
    p('Crisp', 'tight minimal bright clean', { metal: 0.32, dec: 0.045, hp: 4000, tune: 3 }),
    p('Dirty hat', 'distorted industrial hard raw', { metal: 0.55, dec: 0.08, dist: 0.34 }),
    p('Loose hat', 'shuffle groovy house', { metal: 0.3, dec: 0.12 }),
  ],
  ohh: [
    p('909 open', 'classic', { metal: 0.48, dec: 0.26 }),
    p('Short open', 'tight minimal house', { metal: 0.4, dec: 0.14 }),
    p('Long open', 'long driving peak', { metal: 0.5, dec: 0.46 }),
    p('Sizzle', 'soft wide bright', { metal: 0.2, dec: 0.32, width: 1.4 }),
    p('Dirty open', 'distorted hard industrial raw', { metal: 0.6, dec: 0.28, dist: 0.32 }),
  ],
  ride: [
    p('909 ride', 'classic driving', { metal: 0.7, dec: 0.8 }),
    p('Dark ride', 'dark low', { metal: 0.75, dec: 0.9, tune: -4, lp: 9500 }),
    p('Wash', 'wide long bright', { metal: 0.45, dec: 1.5, width: 1.4 }),
    p('Tight ride', 'tight minimal', { metal: 0.7, dec: 0.3 }),
  ],
  perc: [
    p('Low tom', 'tribal deep dark', { model: 0, dec: 0.3, bend: 0.32 }),
    p('Conga', 'house groovy warm tribal', { model: 1, dec: 0.32, bend: 0.3 }),
    p('Rimshot', 'tight classic', { model: 2, dec: 0.22, bend: 0.3 }),
    p('Woodblock', 'minimal tight clicky', { model: 3, dec: 0.2, bend: 0.25 }),
    p('Metal clang', 'metallic industrial', { model: 4, dec: 0.32, bend: 0.2 }),
    p('Shaker', 'house soft groovy', { model: 5, dec: 0.22, bend: 0 }),
    p('Cowbell', 'classic house', { model: 6, dec: 0.3, bend: 0 }),
    p('Blip', 'minimal digital', { model: 7, dec: 0.22, bend: 0.4 }),
    p('Factory pipe', 'industrial distorted dark long', { model: 4, dec: 0.75, bend: 0.12, tune: -9, dist: 0.35 }),
  ],
  acid: [
    p('Classic 303', 'classic acid hypnotic', { hp: 110, wave: 2, cut: 330, res: 0.78, env: 0.46, fdec: 0.36, acc: 0.6, drive: 0.24, dec: 1.4, sus: 0.45, rel: 0.012, glide: 0.06 }),
    p('Square acid', 'hollow deep', { hp: 110, wave: 3, cut: 300, res: 0.74, env: 0.44, fdec: 0.32, acc: 0.55, drive: 0.22, dec: 1.2, sus: 0.45, rel: 0.012, glide: 0.06 }),
    p('Deep acid', 'deep dark soft', { hp: 110, wave: 2, cut: 190, res: 0.62, env: 0.36, fdec: 0.45, acc: 0.5, drive: 0.18, dec: 1.4, sus: 0.5, rel: 0.02, glide: 0.07 }),
    p('Drip', 'hypnotic tight minimal psy', { hp: 110, wave: 2, cut: 420, res: 0.86, env: 0.34, fdec: 0.13, acc: 0.55, drive: 0.15, dec: 0.5, sus: 0.3, rel: 0.012, glide: 0.05 }),
    p('Screamer', 'aggressive peak bright hard', { hp: 110, wave: 2, cut: 520, res: 0.88, env: 0.56, fdec: 0.4, acc: 0.75, drive: 0.62, dec: 1.5, sus: 0.6, rel: 0.012, glide: 0.06 }),
    p('Overdriven', 'distorted hard industrial raw', { hp: 110, wave: 3, cut: 340, res: 0.68, env: 0.5, fdec: 0.34, acc: 0.7, drive: 0.95, dec: 1.4, sus: 0.6, rel: 0.012, glide: 0.06, dist: 0.18 }),
  ],
  lead: [
    p('Dub stab', 'dub dark deep stab', { wave: 2, uni: 3, det: 13, cut: 820, res: 0.2, env: 0.38, fdec: 0.16, dec: 0.3, sus: 0, rel: 0.22, drive: 0.15, rev: 0.45, dly: 0.55 }),
    p('Rave stab', 'hard rave bright stab aggressive', { wave: 2, uni: 5, det: 22, cut: 2600, res: 0.12, env: 0.3, fdec: 0.2, dec: 0.26, sus: 0.1, rel: 0.12, drive: 0.4, sub: 0.2, rev: 0.4, dly: 0.25 }),
    p('Melodic saw', 'melodic emotional warm', { wave: 2, uni: 3, det: 11, cut: 1900, res: 0.15, env: 0.3, fdec: 0.5, atk: 0.008, dec: 0.7, sus: 0.55, rel: 0.35, rev: 0.5, dly: 0.45, cho: 0.25 }),
    p('Glass pluck', 'melodic bright pluck bell', { wave: 0, fm: 0.46, fmr: 5, cut: 7000, env: 0.1, fdec: 0.3, dec: 0.55, sus: 0, rel: 0.5, rev: 0.55, dly: 0.5 }),
    p('Dark bell', 'dark bell metallic atmospheric', { wave: 0, fm: 0.55, fmr: 2, cut: 3600, env: 0.12, fdec: 0.5, dec: 1.1, sus: 0, rel: 1, rev: 0.6, dly: 0.45 }),
    p('Hoover', 'hard rave aggressive wide', { wave: 2, uni: 7, det: 42, cut: 3200, res: 0.12, env: 0.14, fdec: 0.5, atk: 0.012, dec: 0.6, sus: 0.7, rel: 0.12, sub: 0.45, drive: 0.35, pha: 0.35, phaR: 0.5, rev: 0.35, dly: 0.2 }),
    p('Drive riff', 'peak driving powerful', { wave: 2, uni: 5, det: 16, cut: 1350, res: 0.26, env: 0.38, fdec: 0.18, dec: 0.3, sus: 0.25, rel: 0.09, drive: 0.42, sub: 0.25, rev: 0.32, dly: 0.35 }),
    p('Organ stab', 'house warm organ stab', { wave: 0, fm: 0.42, fmr: 3, cut: 5200, env: 0.12, fdec: 0.14, dec: 0.24, sus: 0.12, rel: 0.08, sub: 0.4, drive: 0.2, rev: 0.3, dly: 0.25 }),
    p('Screech', 'industrial aggressive distorted hard', { wave: 4, uni: 2, det: 18, cut: 1500, res: 0.66, env: 0.32, fdec: 0.3, dec: 0.5, sus: 0.4, rel: 0.1, drive: 0.85, dist: 0.25, rev: 0.35, dly: 0.3 }),
    p('Hollow square', 'minimal soft hypnotic', { wave: 3, uni: 1, cut: 1300, res: 0.2, env: 0.34, fdec: 0.14, dec: 0.22, sus: 0.05, rel: 0.12, rev: 0.4, dly: 0.5 }),
  ],
  arp: [
    p('Pluck', 'melodic tight', { wave: 2, uni: 2, det: 9, cut: 1150, res: 0.2, env: 0.46, fdec: 0.12, dec: 0.2, sus: 0, rel: 0.14, rev: 0.4, dly: 0.45 }),
    p('Crystal', 'bright bell psy', { wave: 0, fm: 0.36, fmr: 6, cut: 9000, dec: 0.3, sus: 0, rel: 0.25, rev: 0.45, dly: 0.45 }),
    p('Soft keys', 'soft warm deep', { wave: 1, cut: 3000, env: 0.16, fdec: 0.2, dec: 0.34, sus: 0.05, rel: 0.25, rev: 0.5, dly: 0.45, cho: 0.3 }),
    p('Wide saw', 'wide bright emotional peak', { wave: 2, uni: 5, det: 17, cut: 2500, res: 0.12, env: 0.34, fdec: 0.16, dec: 0.22, sus: 0.08, rel: 0.16, rev: 0.45, dly: 0.4 }),
    p('Muted sequence', 'dark hypnotic minimal progressive', { wave: 3, cut: 620, res: 0.3, env: 0.36, fdec: 0.1, dec: 0.16, sus: 0, rel: 0.08, drive: 0.2, rev: 0.35, dly: 0.45 }),
    p('Digital', 'psy metallic fast', { wave: 4, uni: 2, det: 7, cut: 2200, res: 0.34, env: 0.36, fdec: 0.08, dec: 0.14, sus: 0, rel: 0.07, rev: 0.3, dly: 0.4 }),
  ],
  pad: [
    p('Dark drone', 'dark drone industrial', { wave: 2, uni: 3, det: 15, cut: 560, res: 0.14, atk: 1.1, dec: 2, sus: 0.85, rel: 2.4, noise: 0.05, drive: 0.2, lfoTo: 1, lfoRate: 1, lfoAmt: 0.3, cho: 0.35, rev: 0.6, width: 1.3 }),
    p('Warm strings', 'warm melodic emotional', { wave: 2, uni: 5, det: 13, cut: 1900, res: 0.06, atk: 0.7, dec: 2, sus: 0.85, rel: 1.7, lfoTo: 1, lfoRate: 0, lfoAmt: 0.18, cho: 0.45, rev: 0.55, width: 1.3 }),
    p('Glass air', 'bright airy ethereal atmospheric', { wave: 0, uni: 3, det: 9, fm: 0.3, fmr: 4, cut: 5200, atk: 0.9, dec: 3, sus: 0.7, rel: 2.4, cho: 0.5, rev: 0.75, dly: 0.25, width: 1.5 }),
    p('Hollow choir', 'atmospheric eerie dark', { wave: 4, uni: 3, det: 12, cut: 1100, res: 0.32, atk: 1, dec: 2, sus: 0.8, rel: 2, lfoTo: 1, lfoRate: 2, lfoAmt: 0.16, cho: 0.55, rev: 0.7, width: 1.4 }),
    p('Super wide', 'peak bright emotional big', { wave: 2, uni: 7, det: 21, cut: 4200, res: 0.04, atk: 0.25, dec: 2, sus: 0.85, rel: 1.1, cho: 0.25, rev: 0.5, width: 1.5 }),
    p('Fog', 'atmospheric noise dark deep', { wave: 1, uni: 3, det: 10, noise: 0.45, cut: 900, res: 0.36, atk: 1.6, dec: 3, sus: 0.8, rel: 3, lfoTo: 1, lfoRate: 0, lfoAmt: 0.35, rev: 0.75, width: 1.5 }),
    p('House chords', 'house warm soulful', { wave: 2, uni: 3, det: 10, cut: 1600, res: 0.12, env: 0.22, fdec: 0.4, atk: 0.01, dec: 0.8, sus: 0.45, rel: 0.35, cho: 0.45, rev: 0.4, dly: 0.2 }),
  ],
  fx: [
    p('Standard sweeps', 'classic', { tone: 0.5, motion: 0.6, dec: 0.5, rev: 0.45 }),
    p('Dark sweeps', 'dark industrial deep', { tone: 0.26, motion: 0.5, dec: 0.7, rev: 0.6 }),
    p('Bright sweeps', 'bright peak psy', { tone: 0.72, motion: 0.8, dec: 0.45, rev: 0.4 }),
    p('Huge space', 'atmospheric melodic long', { tone: 0.45, motion: 0.55, dec: 1, rev: 0.75, dly: 0.25 }),
    p('Broken machine', 'industrial distorted hard', { tone: 0.4, motion: 0.7, dec: 0.6, dist: 0.35, rev: 0.45 }),
  ],
};

export const PRESETS: Record<ChannelId, Preset[]> = mapChannels((ch) =>
  RAW[ch].map((x) => ({ ...x, params: { ...x.params, trim: PRESET_TRIMS[`${ch}/${x.name}`] ?? 0 } })));

export function findPreset(ch: ChannelId, name: string): Preset {
  return PRESETS[ch].find((x) => x.name === name) ?? (PRESETS[ch][0] as Preset);
}

/** Full parameter set for a preset. Mix settings already on the channel are kept unless the preset names them. */
export function applyPreset(ch: ChannelId, preset: Preset, current?: ParamValues): ParamValues {
  const base = defaultParams(ch);
  const kept: ParamValues = {};
  if (current) for (const [id, v] of Object.entries(current)) if (!isSoundParam(id)) kept[id] = v;
  return { ...base, ...kept, ...preset.params };
}
