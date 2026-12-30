/**
 * Runs the built app in a real Chrome and checks it the way a person would use it: every page, every control,
 * real audio, and the files that come out. Needs `npm run build` first and Playwright (`npx playwright install chrome`).
 *
 *   node tests/browser.mjs [filter] [--headed]
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { DEMOS, openDemo } from '../src/core/demos.ts';
import { Engine } from '../src/dsp/engine.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const filter = args.find((a) => !a.startsWith('--')) ?? '';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff': 'font/woff' };

const server = createServer(async (q, r) => {
  const { pathname } = new URL(q.url ?? '/', 'http://x');
  const file = path.join(root, 'dist', path.normalize(pathname === '/' ? '/index.html' : pathname));
  try {
    r.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' }).end(await readFile(file));
  } catch {
    r.writeHead(404).end();
  }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const url = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({
  headless: !args.includes('--headed'), args: ['--autoplay-policy=no-user-gesture-required', ...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])],
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
});

/** Copies everything that reaches the speakers into memory, sample for sample, on the audio thread. */
const TAP = () => {
  const code = `registerProcessor('tap', class extends AudioWorkletProcessor {
    constructor() { super(); this.fresh(); }
    fresh() { this.L = new Float32Array(4096); this.R = new Float32Array(4096); this.n = 0; }
    process([input]) {
      const L = input[0], R = input[1] ?? input[0];
      if (L) { this.L.set(L, this.n); this.R.set(R, this.n); }
      if ((this.n += 128) === 4096) { this.port.postMessage([this.L, this.R], [this.L.buffer, this.R.buffer]); this.fresh(); }
      return true;
    }
  });`;
  const module = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  const connect = AudioNode.prototype.connect;
  const rec = { on: false, L: [], R: [], sr: 0, ctx: null };
  window.__rec = rec;
  AudioNode.prototype.connect = function (to, ...rest) {
    const ctx = this.context;
    if (to === ctx.destination && !window.__noTap) {
      rec.ctx = ctx;
      rec.sr = ctx.sampleRate;
      const tap = (Worklet.prototype.__add ?? Worklet.prototype.addModule).call(ctx.audioWorklet, module);
      tap.then(() => {
        const node = new AudioWorkletNode(ctx, 'tap', { numberOfOutputs: 0 });
        connect.call(this, node);
        node.port.onmessage = (e) => {
          if (!rec.on) return;
          rec.L.push(e.data[0]);
          rec.R.push(e.data[1]);
        };
      });
    }
    return connect.call(this, to, ...rest);
  };
};

const checks = [];
/** The page of the check that is running, for screenshots when something fails. */
let latest = null;
const check = (name, fn, options = {}) => checks.push({ name, fn, options });

/** One page with helpers around it. */
async function open(options = {}) {
  const { width = 1440, height = 900, before, phone = width < 760, permissions = [] } = options;
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: phone, isMobile: phone, deviceScaleFactor: phone ? 2 : 1, acceptDownloads: true, permissions });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.stack ?? String(e)));
  page.on('console', (m) => m.type() === 'error' && !/favicon|ERR_FAILED|ERR_CONNECTION/.test(m.text()) && errors.push(m.text()));
  await page.addInitScript(TAP);
  if (before) await page.addInitScript(before);
  await page.goto(url);
  await page.getByRole('button', { name: 'Play', exact: true }).waitFor();
  const t = {
    page, context, errors,
    button: (name, scope = page) => scope.getByRole('button', { name, exact: true }).first(),
    view: (name) => (phone ? page.locator('nav').getByRole('button', { name, exact: true }) : page.getByRole('group', { name: 'Editor' }).getByRole('button', { name, exact: true })).click(),
    shelf: (name) => page.getByRole('group', { name: 'Browser' }).getByRole('button', { name, exact: true }).click(),
    dialog: () => page.getByRole('dialog'),
    wait: (ms) => page.waitForTimeout(ms),
    /** The project as it was last autosaved. */
    async project() {
      await page.waitForTimeout(1150);
      return page.evaluate(() => new Promise((resolve, reject) => {
        const q = indexedDB.open('techno-lab');
        q.onerror = () => reject(q.error);
        q.onsuccess = () => {
          const tx = q.result.transaction(['projects', 'settings']);
          const last = tx.objectStore('settings').get('last');
          last.onsuccess = () => {
            const id = last.result?.value ?? last.result;
            const got = tx.objectStore('projects').get(id ?? '');
            got.onsuccess = () => {
              q.result.close();
              resolve(got.result ?? null);
            };
          };
        };
      }));
    },
    /** Record the output while `during` runs. */
    async record(ms, during) {
      await page.evaluate(() => {
        __rec.L = [];
        __rec.R = [];
        __rec.on = true;
      });
      const work = during?.();
      await page.waitForTimeout(ms);
      await work;
      const data = await page.evaluate(() => {
        __rec.on = false;
        const join = (list) => {
          const out = new Float32Array(list.reduce((n, x) => n + x.length, 0));
          let i = 0;
          for (const x of list) {
            out.set(x, i);
            i += x.length;
          }
          const bytes = new Uint8Array(out.buffer);
          let s = '';
          for (let k = 0; k < bytes.length; k += 32768) s += String.fromCharCode(...bytes.subarray(k, k + 32768));
          return btoa(s);
        };
        return { L: join(__rec.L), R: join(__rec.R), sr: __rec.sr };
      });
      const floats = (text) => {
        const b = Buffer.from(text, 'base64');
        return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
      };
      return { L: floats(data.L), R: floats(data.R), sr: data.sr };
    },
    async drag(target, dx, dy, steps = 6) {
      await target.scrollIntoViewIfNeeded();
      const b = await target.boundingBox();
      assert.ok(b, 'nothing to drag');
      const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
      await page.mouse.move(x, y);
      await page.mouse.down();
      for (let i = 1; i <= steps; i++) await page.mouse.move(x + (dx * i) / steps, y + (dy * i) / steps);
      await page.mouse.up();
    },
    async download(act) {
      const [d] = await Promise.all([page.waitForEvent('download', { timeout: 240_000 }), act()]);
      const file = await d.path();
      return { name: d.suggestedFilename(), bytes: await readFile(file) };
    },
  };
  latest = t;
  return t;
}

const rms = (x, a = 0, b = x.length) => {
  let s = 0;
  for (let i = a; i < b; i++) s += x[i] ** 2;
  return Math.sqrt(s / Math.max(1, b - a));
};
const peak = (x) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);


// -------------------------------------------------------------------- checks

check('opens on a demo without errors', async () => {
  const t = await open();
  assert.match(await t.page.title(), /Techno Lab/);
  assert.equal(await t.page.getByLabel('Track name').first().inputValue(), 'Sodium Lights');
  assert.equal(await t.page.locator('.pad').count() >= 15 * 16, true);
});

check('plays the arrangement, in time and at a healthy level', async () => {
  const t = await open();
  await t.button('Solo Kick').click();
  const { L, sr } = await t.record(26_000, () => t.button('Play').click());
  assert.ok(peak(L) > 0.2 && peak(L) < 1, `peak ${peak(L)}`);
  // The same passage, calculated here from the source code. If one block came late, was dropped or was played
  // at the wrong speed, the two signals would stop cancelling.
  const demo = openDemo(DEMOS[0], 0);
  const engine = new Engine(sr);
  engine.load({ ...demo, channels: { ...demo.channels, kick: { ...demo.channels.kick, solo: true } } });
  engine.play(0, 'song');
  const own = new Float32Array(Math.floor(L.length / 128) * 128);
  const side = new Float32Array(128);
  for (let i = 0; i < own.length; i += 128) engine.process(own.subarray(i, i + 128), side, 128);
  const from = own.findIndex((x) => Math.abs(x) > 0.05);
  // Both begin with the same kick, so the first loud sample shows how far apart the two recordings started.
  const lag = L.findIndex((x) => Math.abs(x) > 0.04) - from;
  const cancel = (k) => {
    let xy = 0;
    let yy = 0;
    let xx = 0;
    for (let i = from; i + k < L.length && i < own.length; i++) {
      xy += L[i + k] * own[i];
      yy += own[i] ** 2;
      xx += L[i + k] ** 2;
    }
    return 10 * Math.log10(Math.max(1e-12, 1 - xy ** 2 / (xx * yy)));
  };
  const left = Math.min(...[-1, 0, 1].map((d) => cancel(lag + d)));
  assert.ok(L.length - from - lag > sr * 15, 'too little music recorded');
  assert.ok(left < -60, `the live signal differs from the calculated one by ${left.toFixed(1)} dB`);
  await t.button('Stop').click();
  await t.wait(2500);
  assert.ok(rms((await t.record(600)).L) < 0.002, 'sound went on after Stop');
});

check('changes are heard while playing', async () => {
  const t = await open();
  await t.page.getByRole('group', { name: 'What plays' }).getByRole('button', { name: 'Loop' }).click();
  await t.button('Play').click();
  await t.wait(800);
  await t.button('Solo Kick').click();
  await t.wait(700);
  const before = rms((await t.record(1800)).L);
  await t.button('Mute Kick').click();
  await t.wait(1500);
  const muted = rms((await t.record(1000)).L);
  assert.ok(before > 0.03 && muted < before / 20, `kick ${before}, muted ${muted}`);
  await t.button('Mute Kick').click();
  // Take every kick out of the pattern by hand and it falls silent too.
  await t.wait(300);
  const row = t.page.getByRole('group', { name: 'Kick steps' });
  await t.page.getByRole('group', { name: 'Steps shown' }).getByRole('button', { name: '64' }).click();
  const lit = row.locator('.pad[data-on="true"]');
  while (await lit.count()) await lit.first().click();
  await t.wait(1800);
  assert.ok(rms((await t.record(1000)).L) < before / 20, 'an empty pattern should be silent');
});

check('writes a full track from the example prompt', async () => {
  const t = await open();
  const text = 'Create a dark melodic techno track at 135 BPM with a deep rolling bassline, atmospheric pads, hypnotic acid synths, a powerful kick, and a dramatic breakdown followed by an energetic drop.';
  await t.page.getByLabel('Describe your track').fill(text);
  await t.button('Create track').click();
  await t.page.getByText('Heard as').waitFor();
  const p = await t.project();
  assert.equal(p.bpm, 135);
  assert.equal(p.genre, 'melodic');
  assert.equal(p.prompt, text);
  assert.ok(p.sections.some((x) => x.type === 'breakdown') && p.sections.some((x) => x.type === 'drop' || x.type === 'peak'));
  assert.ok(!p.channels.acid.mute && !p.channels.pad.mute && !p.channels.bass.mute);
  // A new take must differ, and must play.
  await t.button('Create track').click();
  const q = await t.project();
  assert.notEqual(q.seed, p.seed);
  const { L } = await t.record(4000, () => t.button('Play').click());
  assert.ok(rms(L) > 0.004);
});

check('a new track plays most of its parts at once, on a phone too', async () => {
  for (const [width, height] of [[390, 844], [1440, 900]]) {
    const t = await open({ width, height });
    const phone = width < 760;
    const live = () => t.page.evaluate(() => [...document.querySelectorAll('.pads')].filter((p) => !p.classList.contains('dim')).length);
    if (phone) await t.view('Create');
    await t.button('Create track').click();
    await t.page.getByText(/^Wrote ".*with most parts in\.$/).waitFor();
    if (phone) await t.view('Steps');
    await t.button('Play').click();
    await t.wait(2500);
    assert.ok(await live() >= 5, `${await live()} rows play`);
    await t.button('Play the intro').click();
    await t.wait(1500);
    assert.ok(await t.page.getByText(/^Comes in at \d+:\d\d$/).count() > 3, 'waiting rows say when they come in');
    if (process.env.SHOTS) await t.page.screenshot({ path: `${process.env.SHOTS}/intro-${width}.png` });
    // Creating another one while playing goes straight to its full part.
    if (phone) await t.view('Create');
    await t.button('Create track').click();
    if (phone) await t.view('Steps');
    await t.wait(2500);
    assert.ok(await live() >= 5);
    if (process.env.SHOTS) await t.page.screenshot({ path: `${process.env.SHOTS}/full-${width}.png` });
    assert.deepEqual(t.errors, []);
    await t.context.close();
  }
});

check('style, length, mood, key, structure and seed all steer the generator', async () => {
  const t = await open();
  await t.page.getByLabel('Describe your track').fill('');
  for (const [style, id] of [['Hard', 'hard'], ['Psytrance', 'psy'], ['Tech house', 'house']]) {
    await t.button(style).click();
    await t.button('Create track').click();
    assert.equal((await t.project()).genre, id);
  }
  await t.page.getByLabel('Length', { exact: true }).fill('3');
  await t.page.getByText('Mood, parts, key and structure').click();
  await t.page.getByLabel('Energy').fill('0.1');
  await t.page.getByLabel('Darkness').fill('0.9');
  await t.page.getByLabel('Atmosphere').fill('0.8');
  await t.page.getByLabel('Complexity').fill('0.2');
  await t.page.getByLabel('Surprise').fill('0.7');
  await t.page.getByLabel('Polyrhythm').fill('0.9');
  const shelf = t.page.getByRole('complementary', { name: 'Browser' });
  await shelf.getByLabel('Key').selectOption({ label: 'D' });
  await shelf.getByLabel('Scale').selectOption({ label: 'Dorian' });
  await shelf.getByLabel('Breakdown').selectOption({ label: 'No breakdown' });
  await shelf.getByLabel('Chords').selectOption({ label: 'One chord' });
  await shelf.getByLabel('Bass').selectOption({ label: 'Off-beat bass' });
  await shelf.getByLabel('Melody').selectOption({ label: 'Acid line' });
  await shelf.getByLabel('Seed').fill('4242');
  await t.button('Create track').click();
  const a = await t.project();
  assert.deepEqual([a.root, a.scale, a.seed, a.spec.energy, a.spec.darkness, a.spec.randomness, a.spec.polyrhythm], [2, 'dorian', 4242, 0.1, 0.9, 0.7, 0.9]);
  assert.ok(!a.sections.some((x) => x.type === 'breakdown'));
  assert.ok(a.spec.chords === 'drone' && !a.channels.acid.mute && !a.channels.bass.mute);
  assert.ok(a.patterns[a.channels.bass.slots[0]].notes.every((n) => n.t % 4 === 2), 'an off-beat bass plays between the kicks');
  const minutes = (a.sections.reduce((n, x) => n + x.bars, 0) * 4) / a.bpm;
  assert.ok(Math.abs(minutes - 3) < 0.4, `${minutes} minutes`);
  await t.button('Create track').click();
  const b = await t.project();
  const notes = (p) => Object.values(p.patterns).map((x) => x.notes);
  assert.deepEqual(notes(b), notes(a), 'the same seed must give the same notes');
  await t.button('Reset the sliders').click();
  assert.equal(await t.page.getByText('Auto', { exact: true }).count(), 6);
});

check('transport: play, stop, start, position, loop region, modes', async () => {
  const t = await open();
  const bar = () => t.page.getByTitle('Bar and beat, and time').first().innerText().then((x) => x.split('\n')[0].trim());
  await t.button('Play').click();
  await t.wait(2600);
  assert.notEqual(await bar(), '1.1');
  await t.button('Stop').click();
  await t.wait(200);
  const held = await bar();
  await t.wait(500);
  assert.equal(await bar(), held, 'the position moved after Stop');
  await t.button('Back to the start').click();
  await t.wait(150);
  assert.equal(await bar(), '1.1');
  await t.button('Repeat part of the song').click();
  assert.equal(await t.button('Stop repeating this part of the song').getAttribute('aria-pressed'), 'true');
  await t.button('Stop repeating this part of the song').click();
  for (const mode of ['Loop', 'Live', 'Song']) {
    const b = t.page.getByRole('group', { name: 'What plays' }).getByRole('button', { name: mode });
    await b.click();
    assert.equal(await b.getAttribute('aria-pressed'), 'true');
  }
});

check('tempo, key, scale, name and swing', async () => {
  const t = await open();
  const before = await t.page.evaluate(() => document.body.innerText.length);
  assert.ok(before > 0);
  const tempo = t.page.getByLabel('Tempo');
  await tempo.click();
  await tempo.fill('128.5');
  await tempo.press('Enter');
  assert.equal((await t.project()).bpm, 128.5);
  await tempo.press('ArrowUp');
  await t.drag(tempo, 0, -40);
  const p = await t.project();
  assert.ok(p.bpm > 135, `dragging gave ${p.bpm}`);
  await t.page.locator('header').getByLabel('Key').selectOption({ label: 'A' });
  await t.page.locator('header').getByLabel('Scale').selectOption({ label: 'Phrygian' });
  const q = await t.project();
  assert.deepEqual([q.root, q.scale], [9, 'phrygian']);
  const steps = [0, 1, 3, 5, 7, 8, 10];
  assert.ok(q.patterns[q.channels.acid.sel].notes.every((n) => steps.includes((n.p - 9 + 120) % 12)), 'the notes moved to the new key');
  const name = t.page.getByLabel('Track name').first();
  await name.fill('Test Track');
  await name.press('Enter');
  await t.page.getByLabel('Swing').first().fill('0.5');
  const r = await t.project();
  assert.deepEqual([r.name, r.swing], ['Test Track', 0.5]);
});

check('step sequencer: pads, painting, lanes, slots and tools', async () => {
  const t = await open();
  const sel = (p, ch = 'kick') => p.patterns[p.channels[ch].sel];
  const row = t.page.getByRole('group', { name: 'Clap steps' });
  await row.locator('.pad').nth(2).click();
  let p = await t.project();
  assert.ok(sel(p, 'clap').notes.some((n) => n.t === 2), 'a step switched on');
  await row.locator('.pad').nth(2).click();
  p = await t.project();
  assert.ok(!sel(p, 'clap').notes.some((n) => n.t === 2), 'and off');
  // Paint across four steps in one stroke.
  const a = await row.locator('.pad').nth(5).boundingBox();
  const b = await row.locator('.pad').nth(8).boundingBox();
  await t.page.mouse.move(a.x + 8, a.y + 8);
  await t.page.mouse.down();
  await t.page.mouse.move(b.x + 8, b.y + 8, { steps: 12 });
  await t.page.mouse.up();
  p = await t.project();
  assert.ok([5, 6, 7, 8].every((k) => sel(p, 'clap').notes.some((n) => n.t === k)), 'painted steps');

  // Lanes: velocity, chance, timing, length.
  await t.page.getByLabel('Select Clap').click();
  const lane = async (name, x, y) => {
    await t.page.getByRole('button', { name: 'What the bars show' }).click();
    await t.page.getByRole('menuitem', { name }).click();
    const box = await t.page.getByRole('group', { name: `${name} per step` }).boundingBox();
    await t.page.mouse.click(box.x + (box.width * (x + 0.5)) / 16, box.y + box.height * y);
  };
  await lane('Velocity', 5, 0.7);
  await lane('Chance', 6, 0.5);
  await lane('Timing', 7, 0.1);
  await lane('Length', 8, 0.4);
  p = await t.project();
  const at = (k) => sel(p, 'clap').notes.find((n) => Math.round(n.t) === k);
  assert.ok(at(5).v < 0.45 && at(6).c < 0.7 && at(7).t > 7.1 && at(8).d > 2, JSON.stringify([at(5), at(6), at(7), at(8)]));

  // Slots.
  await t.page.getByRole('group', { name: 'Pattern slots' }).getByRole('button', { name: 'B' }).click();
  assert.equal(await t.page.getByRole('group', { name: 'Pattern slots' }).getByRole('button', { name: 'B' }).getAttribute('aria-pressed'), 'true');
  const count = p.channels.clap.slots.length;
  await t.button('New empty pattern').click();
  p = await t.project();
  assert.equal(p.channels.clap.slots.length, count + 1);
  assert.equal(sel(p, 'clap').notes.length, 0);
  await t.page.getByLabel('Pattern name').fill('Mine');
  await t.page.getByLabel('Pattern name').press('Enter');
  for (const n of [32, 16]) {
    await t.page.getByRole('button', { name: String(n), exact: true }).first().click();
    p = await t.project();
    assert.equal(sel(p, 'clap').len, n);
  }
  assert.equal(sel(p, 'clap').name, 'Mine');
  const length = t.page.getByLabel('Pattern length in steps');
  await length.click();
  await length.fill('12');
  await length.press('Enter');
  await t.button('Write a random pattern in key').click();
  p = await t.project();
  assert.equal(sel(p, 'clap').len, 12);
  assert.ok(sel(p, 'clap').notes.length > 0, 'randomise wrote something');
  const once = JSON.stringify(sel(p, 'clap').notes);
  await t.button('Vary this pattern a little').click();
  assert.notEqual(JSON.stringify(sel(await t.project(), 'clap').notes), once);

  for (const z of ['32', '64', '16']) {
    await t.page.getByRole('group', { name: 'Steps shown' }).getByRole('button', { name: z }).click();
    assert.equal(await row.locator('.pad').count(), Number(z));
  }
  await t.page.getByRole('group', { name: 'Bars shown' }).getByRole('button', { name: 'Bar 3' }).click();
  assert.equal(await row.locator('.pad').first().getAttribute('aria-label'), 'Step 33');
});

check('every command in the pattern menu works', async () => {
  const t = await open();
  const sel = (p) => p.patterns[p.channels.kick.sel];
  const run = async (name) => {
    await t.button('Pattern tools').click();
    await t.page.getByRole('menuitem', { name, exact: true }).click();
    return t.project();
  };
  await t.button('Pattern tools').click();
  await t.page.keyboard.press('Escape');
  let p = await run('Shift one step right');
  assert.equal(sel(p).notes.filter((n) => n.t % 4 === 1).length >= 14, true);
  p = await run('Shift one step left');
  assert.equal(sel(p).notes.filter((n) => n.t % 4 === 0).length >= 14, true);
  const slots = p.channels.kick.slots.length;
  p = await run('Duplicate to a new slot');
  assert.equal(p.channels.kick.slots.length, slots + 1);
  await run('Copy');
  p = await run('Clear');
  assert.equal(sel(p).notes.length, 0);
  p = await run('Paste here');
  assert.ok(sel(p).notes.length > 10);
  p = await run('Delete pattern');
  assert.equal(p.channels.kick.slots.length, slots);
  await t.button('Pattern tools').click();
  await t.page.getByRole('menuitem', { name: 'Spread hits evenly' }).click();
  await t.dialog().getByLabel('Hits').fill('5');
  await t.dialog().getByLabel('Rotate').fill('2');
  await t.button('Done').click();
  p = await t.project();
  assert.equal(sel(p).notes.length, 5);
  await run('Vary a lot');
  await run('Add to my library');
  await t.shelf('Patterns');
  await t.page.getByText(/^Kick /).first().waitFor();
  const midi = await t.download(async () => {
    await t.button('Pattern tools').click();
    await t.page.getByRole('menuitem', { name: 'Export as MIDI' }).click();
  });
  assert.equal(midi.bytes.subarray(0, 4).toString(), 'MThd');
  await t.button('Pattern tools').click();
  await t.page.getByRole('menuitem', { name: 'Open in piano roll' }).click();
  await t.page.getByLabel('Velocity').first().waitFor({ state: 'attached' });
});

check('piano roll: draw, stretch, move, shade, select, copy, erase', async () => {
  const t = await open();
  await t.page.getByLabel('Select Lead synth').click();
  await t.view('Notes');
  await t.button('New empty pattern').click();
  const roll = t.page.getByRole('application');
  const box = await roll.boundingBox();
  const len = 64;
  const px = (box.width - 50) / len;
  const at = (step, y) => [box.x + 50 + step * px, box.y + y];
  const sel = async () => {
    const p = await t.project();
    return p.patterns[p.channels.lead.sel].notes;
  };
  const drag = async ([x0, y0], [x1, y1]) => {
    await t.page.mouse.move(x0, y0);
    await t.page.mouse.down();
    await t.page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 4 });
    await t.page.mouse.move(x1, y1, { steps: 4 });
    await t.page.mouse.up();
  };
  // Free pitches first, so that the note lands exactly under the pointer.
  await t.button('In key').click();
  await t.page.mouse.click(...at(8.4, 150));
  let n = await sel();
  assert.equal(n.length, 1);
  assert.equal(n[0].t, 8);
  // Stretch by the right edge.
  await drag([at(8 + n[0].d, 150)[0] - 3, box.y + 150], [at(16, 150)[0] - 3, box.y + 150]);
  n = await sel();
  assert.ok(n[0].d >= 7 && n[0].d <= 9, `length ${n[0].d}`);
  const pitch = n[0].p;
  // Move later and higher.
  await drag(at(10, 150), at(26, 105));
  n = await sel();
  assert.equal(n[0].t, 24);
  assert.ok(n[0].p > pitch);
  assert.ok(n[0].d > 5, 'moving keeps the length');
  // Velocity lane.
  await t.page.mouse.click(at(24, 0)[0] + 1, box.y + box.height - 12);
  n = await sel();
  assert.ok(n[0].v < 0.4, `velocity ${n[0].v}`);
  // The inspector.
  await t.button('Accent').click();
  const editor = t.page.getByRole('region', { name: 'Editor' });
  await editor.getByLabel('Chance').fill('0.5');
  await editor.getByLabel('Velocity', { exact: true }).fill('0.9');
  const high = (await sel())[0];
  assert.deepEqual([high.a, high.c, high.v], [true, 0.5, 0.9]);
  await t.button('+Oct').click();
  assert.equal((await sel())[0].p, high.p + 12);
  await t.button('-Oct').click();
  await t.button('Repeat selected notes').click();
  assert.equal((await sel()).length, 2);
  await t.button('Delete selected notes').click();
  assert.equal((await sel()).length, 1);
  // Select everything with the keyboard, move it, delete it, bring it back.
  await roll.focus();
  await t.page.keyboard.press('Control+a');
  await t.page.keyboard.press('ArrowRight');
  assert.notEqual((await sel())[0].t, 24);
  await t.page.keyboard.press('Delete');
  assert.equal((await sel()).length, 0);
  await t.page.keyboard.press('Control+z');
  assert.equal((await sel()).length, 1);
  // Finer grid, eraser, other tools.
  await t.page.getByLabel('Grid', { exact: true }).selectOption({ label: '1/32' });
  await t.page.mouse.click(...at(40.6, 200));
  assert.equal((await sel()).some((x) => x.t === 40.5), true);
  await t.page.getByRole('group', { name: 'Tool' }).getByTitle('Erase').click();
  await t.page.mouse.click(...at(40.6, 200));
  assert.equal((await sel()).length, 1);
  for (const name of ['In key', 'Other parts', 'Zoom in', 'Zoom out']) await t.button(name).click();
  await t.page.getByRole('group', { name: 'Tool' }).getByTitle('Select (V)').click();
});

check('every knob and menu in the sound panel changes the project, for all fifteen channels', async () => {
  const t = await open();
  const names = await t.page.locator('main').getByLabel('Channel').first().locator('option').allInnerTexts();
  assert.equal(names.length, 15);
  const panel = t.page.getByRole('complementary', { name: 'Sound' });
  await t.button('Mute Kick').click();
  await t.button('Mute Kick').click();
  let total = 0;
  for (const name of names) {
    await t.page.locator('main').getByLabel('Channel').first().selectOption({ label: name });
    const closed = panel.locator('details:not([open]) > summary');
    while (await closed.count()) await closed.first().click();
    const knobs = await panel.locator('.knob').all();
    const targets = await Promise.all(knobs.map((k) => k.getAttribute('data-target')));
    const [ch] = targets[0].split('.');
    const before = (await t.project()).channels[ch].params;
    for (const k of knobs) {
      const high = Number(await k.getAttribute('aria-valuenow')) > 50;
      await k.focus();
      for (let i = 0; i < 3; i++) await t.page.keyboard.press(high ? 'PageDown' : 'PageUp');
    }
    const menus = await panel.locator('.fold select').all();
    for (const m of menus) await m.selectOption({ index: (Number(await m.inputValue()) + 1) % (await m.locator('option').count()) });
    const after = (await t.project()).channels[ch].params;
    const same = targets.map((x) => x.split('.')[1]).filter((id) => after[id] === before[id]);
    assert.deepEqual(same, [], `${name}: these knobs did nothing`);
    const changed = Object.keys(after).filter((id) => after[id] !== before[id]).length;
    assert.equal(changed, knobs.length + menus.length, `${name}: ${knobs.length} knobs and ${menus.length} menus, ${changed} values changed`);
    total += changed;
  }
  console.log(`      ${total} controls moved`);
  // Double-click brings a knob back to its default.
  const pan = panel.locator('.knob[data-target="fx.pan"]');
  await pan.dblclick();
  assert.equal((await t.project()).channels.fx.params.pan, 0);
});

check('sound panel: presets, new take, saving, equaliser, master', async () => {
  const t = await open();
  const panel = t.page.getByRole('complementary', { name: 'Sound' });
  const sound = panel.getByLabel('Sound', { exact: true });
  const first = await sound.inputValue();
  await t.button('Next sound').click();
  const second = await sound.inputValue();
  assert.notEqual(second, first);
  assert.equal((await t.project()).channels.kick.preset, second);
  await t.button('Previous sound').click();
  assert.equal(await sound.inputValue(), first);
  await sound.selectOption({ index: 4 });
  const p = await t.project();
  await t.button('Write a new part and pick a new sound for kick').click();
  const q = await t.project();
  assert.notDeepEqual(q.channels.kick.slots.map((id) => q.patterns[id].notes), p.channels.kick.slots.map((id) => p.patterns[id].notes));
  await t.button('Write a new kick part in a style you choose').click();
  await t.page.getByRole('menuitem', { name: 'Broken' }).click();
  const broken = await t.project();
  assert.ok(broken.patterns[broken.channels.kick.slots[0]].notes.some((n) => n.t % 4 !== 0), 'a broken kick leaves the grid');
  await t.button('Save this sound').click();
  await t.dialog().getByLabel('Name').fill('Doorbell');
  await t.dialog().getByRole('button', { name: 'Save sound' }).click();
  await t.shelf('Sounds');
  await t.page.getByRole('listitem').filter({ hasText: 'Doorbell' }).waitFor();
  assert.equal(await sound.inputValue(), 'Doorbell');
  // The curve can be bent by hand.
  const eq = panel.getByLabel('Equaliser curve', { exact: false });
  await eq.scrollIntoViewIfNeeded();
  const b = await eq.boundingBox();
  const params = (await t.project()).channels.kick.params;
  const x = b.x + (Math.log(params.eq2f / 25) / Math.log(18000 / 25)) * b.width;
  const y = b.y + b.height / 2 - (params.eq2g / 20) * (b.height / 2 - 4);
  await t.page.mouse.move(x, y);
  await t.page.mouse.down();
  await t.page.mouse.move(x + 30, y - 25, { steps: 5 });
  await t.page.mouse.up();
  const bent = (await t.project()).channels.kick.params;
  assert.ok(bent.eq2g > params.eq2g + 5 && bent.eq2f > params.eq2f, JSON.stringify([params.eq2f, params.eq2g, bent.eq2f, bent.eq2g]));

  await panel.getByRole('button', { name: 'Master, reverb, delay' }).click();
  const knobs = await panel.locator('.knob').all();
  const before = (await t.project()).master;
  for (const k of knobs) {
    const high = Number(await k.getAttribute('aria-valuenow')) > 50;
    await k.focus();
    for (let i = 0; i < 2; i++) await t.page.keyboard.press(high ? 'PageDown' : 'PageUp');
  }
  const time = panel.locator('select');
  await time.selectOption({ index: 6 });
  const after = (await t.project()).master;
  assert.deepEqual(Object.keys(after).filter((id) => after[id] === before[id]), []);
  await panel.getByRole('button', { name: 'Back to channel' }).click();
  await panel.getByRole('heading', { name: 'Kick' }).waitFor();
  await t.page.getByRole('listitem').filter({ hasText: 'Doorbell' }).getByRole('button', { name: 'Delete Doorbell' }).click();
  await t.wait(200);
  assert.equal(await t.page.getByRole('listitem').filter({ hasText: 'Doorbell' }).count(), 0);
});

check('mixer: faders, pan, mute, solo, master, automatic mix, displays', async () => {
  const t = await open();
  const mixer = t.page.getByRole('region', { name: 'Mixer' });
  const p = await t.project();
  assert.equal(p, null, 'opening a demo should not save anything');
  await t.drag(mixer.getByLabel('Kick volume'), 0, 30);
  await t.drag(mixer.getByLabel('Closed hat pan'), 0, -40);
  await mixer.getByLabel('Mute Acid synth').click();
  await mixer.getByLabel('Solo Lead synth').click();
  await t.drag(mixer.getByLabel('Master gain'), 0, 12);
  const q = await t.project();
  assert.ok(q.channels.kick.params.vol < -4 && q.channels.chh.params.pan > 0.2 && q.channels.acid.mute && q.channels.lead.solo && q.master.gain < -1, JSON.stringify([q.channels.kick.params.vol, q.channels.chh.params.pan, q.master.gain]));
  // Shift-click solos one channel alone.
  await mixer.getByLabel('Solo Pads').click({ modifiers: ['Shift'] });
  const r = await t.project();
  assert.deepEqual(Object.values(r.channels).filter((c) => c.solo).map((c) => c.id), ['pad']);
  await mixer.getByLabel('Solo Pads').click();
  await mixer.getByRole('button', { name: 'Auto mix' }).click();
  await t.page.waitForFunction(() => /Mix balanced|balanced/i.test(document.body.innerText), null, { timeout: 60_000 });
  const s = await t.project();
  assert.ok(Math.abs(s.channels.kick.params.vol - -2) < 3 && s.master.gain === 0, `kick at ${s.channels.kick.params.vol}`);
  assert.notEqual(s.channels.bass.params.vol, r.channels.bass.params.vol);
  // The displays move with the music.
  await t.button('Play').click();
  const picture = (label) => t.page.getByLabel(label).evaluate((c) => c.toDataURL().length);
  await t.wait(1500);
  const a = [await picture('Spectrum of the output'), await picture('Waveform of the output')];
  await t.wait(400);
  const b = [await picture('Spectrum of the output'), await picture('Waveform of the output')];
  assert.ok(a[0] !== b[0] && a[1] !== b[1], 'the displays stand still');
  await t.button('Waveform').click();
  assert.equal(await t.page.getByLabel('Spectrum of the output').count(), 0);
  await t.button('Spectrum').click();
  assert.equal(await t.page.getByLabel('Waveform of the output').count(), 0);
  await mixer.getByRole('button', { name: 'Master', exact: true }).click();
  await t.page.getByRole('heading', { name: 'Master' }).waitFor();
});

check('song view: paint, erase, sections, automation', async () => {
  const t = await open();
  await t.view('Song');
  const blocks = t.page.getByLabel('Arrangement blocks', { exact: false });
  const box = await blocks.boundingBox();
  let p = null;
  const read = async () => (p = await t.project());
  // Kick, first block: the intro starts without one.
  const row = box.height / 15;
  const bars = 208;
  const px = (box.width - 24) / bars;
  await t.page.mouse.click(box.x + 1.5 * px, box.y + row * 0.5);
  await read();
  assert.equal(p.sections[0].cells.kick[0], p.channels.kick.slots[0]);
  await t.page.mouse.click(box.x + 1.5 * px, box.y + row * 0.5);
  await read();
  assert.equal(p.sections[0].cells.kick[0], null, 'painting the same pattern again clears the block');
  // Paint pattern C over four blocks in one stroke.
  await t.page.getByRole('group', { name: 'Pattern to paint with' }).getByRole('button', { name: 'C', exact: true }).click();
  await t.page.mouse.move(box.x + 1.5 * px, box.y + row * 0.5);
  await t.page.mouse.down();
  await t.page.mouse.move(box.x + 14 * px, box.y + row * 0.5, { steps: 10 });
  await t.page.mouse.up();
  await read();
  assert.deepEqual(p.sections[0].cells.kick, new Array(4).fill(p.channels.kick.slots[2]));
  await t.button('Erase blocks').click();
  await t.page.mouse.click(box.x + 5.5 * px, box.y + row * 0.5);
  await read();
  assert.equal(p.sections[0].cells.kick[1], null);

  // Sections: select, rename, change type and length, repeat, duplicate, rewrite, delete.
  const names = () => p.sections.map((s) => s.name);
  const count = p.sections.length;
  await t.page.getByRole('button', { name: /^Groove 1, / }).click();
  await t.page.getByLabel('Section name').fill('Verse');
  await t.page.getByLabel('Section name').press('Enter');
  await t.page.getByLabel('Length in bars').click();
  await t.page.getByLabel('Length in bars').fill('12');
  await t.page.getByLabel('Length in bars').press('Enter');
  await read();
  assert.deepEqual([p.sections[1].name, p.sections[1].bars, p.sections[1].cells.kick.length], ['Verse', 12, 3]);
  await t.button('Duplicate section').click();
  await read();
  assert.equal(p.sections.length, count + 1);
  await t.button('Delete section').click();
  await read();
  assert.equal(p.sections.length, count);
  await t.page.getByRole('button', { name: /^Verse/ }).first().click();
  if (!(await t.page.getByLabel('Section type').count())) await t.page.getByRole('button', { name: /^Verse/ }).first().click();
  await t.page.getByLabel('Section type').selectOption({ label: 'Breakdown' });
  await read();
  assert.equal(p.sections[1].type, 'breakdown');
  assert.equal(p.sections[1].cells.kick.some(Boolean), false);
  const wrote = JSON.stringify(p.sections[1].cells);
  await t.page.getByLabel('Section type').selectOption({ label: 'Drop' });
  await t.button('Write this section again').click();
  await read();
  assert.notEqual(JSON.stringify(p.sections[1].cells), wrote);
  await t.button('Repeat this section').click();
  await t.button('Play from here').click();
  await t.wait(600);
  await t.button('Stop repeating this section').click();
  await t.button('Stop').click();

  // Shape and draw automation.
  await t.page.getByTitle(/^Shape the acid synth cutoff/i).click();
  await t.page.getByRole('menuitem', { name: 'Rise' }).click();
  await read();
  assert.deepEqual(p.sections[1].auto['acid.cut'], [{ x: 0, y: -0.25 }, { x: 1, y: 0.25 }]);
  const lane = t.page.getByLabel('Automation curve for', { exact: false });
  await lane.scrollIntoViewIfNeeded();
  const l = await lane.boundingBox();
  const now = p.sections.reduce((n, s) => n + s.bars, 0);
  const px2 = (l.width - 24) / now;
  const mid = l.x + (p.sections[0].bars + p.sections[1].bars / 2) * px2;
  await t.page.mouse.click(mid, l.y + 20);
  await read();
  assert.equal(p.sections[1].auto['acid.cut'].length, 3, 'a click adds a point');
  await t.wait(700);
  await t.page.mouse.move(mid, l.y + 20);
  await t.page.mouse.down();
  await t.page.mouse.move(mid, l.y + 70, { steps: 5 });
  await t.page.mouse.up();
  await read();
  assert.ok(p.sections[1].auto['acid.cut'][1].y < -0.2, 'dragging moves it');
  await t.page.mouse.dblclick(mid, l.y + 70);
  await read();
  assert.equal(p.sections[1].auto['acid.cut'].length, 2, 'a double click removes it');
  await t.page.getByRole('button', { name: /^Channel to automate/ }).click();
  await t.page.getByRole('menuitem', { name: 'Master' }).click();
  await t.page.getByRole('button', { name: /^Control to automate/ }).click();
  await t.page.getByRole('menuitem', { name: 'High', exact: true }).click();
  await t.page.getByRole('button', { name: /^Channel to automate/ }).click();
  await t.page.getByRole('menuitem', { name: 'Acid synth' }).click();
  await t.page.getByRole('button', { name: /^Control to automate/ }).click();
  await t.page.getByRole('menuitem', { name: 'Cutoff' }).click();
  await t.button('Clear curve').click();
  await read();
  assert.ok(p.sections.every((s) => !s.auto['acid.cut']?.length));
  await t.button('Close section options').click();

  // Drag a section to a new place, pull an edge, zoom, add, rearrange.
  const first = names()[0];
  const intro = t.page.getByRole('button', { name: /^Intro, / });
  const ib = await intro.boundingBox();
  await t.page.mouse.move(ib.x + 12, ib.y + 12);
  await t.page.mouse.down();
  await t.page.mouse.move(ib.x + ib.width + 90, ib.y + 12, { steps: 12 });
  await t.page.mouse.up();
  await read();
  assert.notEqual(names()[0], first, 'dragging moved the intro');
  await intro.focus();
  await t.page.keyboard.press('ArrowLeft');
  await read();
  const end = t.page.getByRole('button', { name: /^Outro, / });
  const eb = await end.boundingBox();
  const long = p.sections.at(-1).bars;
  await t.page.mouse.move(eb.x + eb.width - 2, eb.y + 12);
  await t.page.mouse.down();
  await t.page.mouse.move(eb.x + eb.width - 2 - 9 * px2, eb.y + 12, { steps: 6 });
  await t.page.mouse.up();
  await read();
  assert.ok(p.sections.at(-1).bars < long, 'pulling the edge changes the length');
  await t.button('Zoom in').click();
  await t.button('Zoom out').click();
  await t.page.getByTitle('Add section').click();
  await t.page.getByRole('menuitem', { name: 'Peak' }).click();
  await read();
  assert.equal(p.sections.at(-1).type, 'peak');
  await t.button('Rearrange').click();
  await read();
  assert.ok(p.sections[0].type === 'intro' && p.sections.at(-1).type === 'outro');
  // The ruler moves the playhead.
  await t.page.getByLabel('Timeline. Click to move the playhead').click({ position: { x: 300, y: 12 } });
  await t.wait(150);
  assert.notEqual((await t.page.getByTitle('Bar and beat, and time').first().innerText()).split('\n')[0].trim(), '1.1');
});

check('live view: scenes, patterns, effects, one-shots, hands-on knobs', async () => {
  const t = await open();
  await t.view('Live');
  const loud = async (ms = 900) => rms((await t.record(ms)).L);
  await t.page.getByLabel('Change on').selectOption({ label: 'the step' });
  // Launching a scene switches to Live and starts the music by itself.
  await t.button('Drop').click();
  await t.wait(1500);
  assert.equal(await t.button('Stop').count(), 1);
  assert.equal(await t.page.getByRole('group', { name: 'What plays' }).getByRole('button', { name: 'Live' }).getAttribute('aria-pressed'), 'true');
  await t.wait(1500);
  const full = await loud(1500);
  assert.ok(full > 0.05, `scene plays at ${full}`);
  const kickB = t.page.getByRole('region', { name: 'Editor' }).getByRole('button', { name: 'B', exact: true }).first();
  await kickB.click();
  await t.wait(400);
  assert.equal(await kickB.getAttribute('aria-pressed'), 'true');
  // Stop every channel: silence.
  for (const name of ['Kick', 'Sub bass', 'Rolling bass', 'Rumble bass', 'Clap', 'Snare', 'Closed hat', 'Open hat', 'Ride', 'Percussion', 'Acid synth', 'Lead synth', 'Arpeggiator', 'Pads', 'Noise and FX']) await t.button(`Stop ${name}`).click();
  await t.wait(7000);
  assert.ok((await loud()) < full / 30, 'all channels stopped');
  // One-shots sound on their own.
  for (const name of ['Riser', 'Impact', 'Crash', 'Sub drop', 'Fall', 'Zap', 'Siren', 'Swell']) {
    const { L } = await t.record(700, () => t.button(name).click());
    assert.ok(peak(L) > 0.004, `${name} is silent`);
  }
  await t.button('Drop').click();
  await t.wait(1600);
  // Held effects change the sound while held and let go afterwards.
  const hold = async (name) => {
    const b = await t.button(name).boundingBox();
    await t.page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await t.page.mouse.down();
    assert.equal(await t.button(name).getAttribute('data-on'), 'true', `${name} did not light up`);
    await t.wait(name === 'Tape stop' ? 2200 : 500);
    const during = await loud(700);
    await t.page.mouse.up();
    assert.equal(await t.button(name).getAttribute('data-on'), 'false', `${name} stayed on`);
    return during;
  };
  assert.ok((await hold('Tape stop')) < full / 8, 'tape stop should bring silence');
  await t.wait(500);
  for (const name of ['1/4', '1/8', '1/16', '1/32', 'Gate', 'Echo', 'Wash', 'Kill lows', 'Kill mids', 'Kill highs']) assert.ok((await hold(name)) > 0.001, name);
  const pad = t.page.getByLabel('Filter sweep');
  const b = await pad.boundingBox();
  await t.page.mouse.move(b.x + b.width / 2, b.y + 60);
  await t.page.mouse.down();
  await t.page.mouse.move(b.x + b.width - 6, b.y + 60, { steps: 6 });
  await t.wait(400);
  const thin = await loud();
  assert.match(await pad.getAttribute('aria-valuetext'), /Highs only/);
  await t.page.mouse.up();
  assert.match(await pad.getAttribute('aria-valuetext'), /Open/);
  await t.wait(400);
  assert.ok(thin < (await loud()) / 3, 'the sweep should take the bass away');
  await t.button('Hold').click();
  await t.button('Kill lows').click();
  assert.equal(await t.button('Kill lows').getAttribute('data-on'), 'true');
  await t.button('Kill lows').click();
  await t.page.getByLabel('Crush').fill('0.6');
  await t.page.getByLabel('Crush').fill('0');
  const editor = t.page.getByRole('region', { name: 'Editor' });
  const before = await t.project();
  for (const k of await editor.locator('.knob').all()) {
    await k.focus();
    await t.page.keyboard.press(Number(await k.getAttribute('aria-valuenow')) > 50 ? 'PageDown' : 'PageUp');
  }
  const after = await t.project();
  assert.equal(await editor.locator('.knob').count(), 12);
  assert.notDeepEqual(after.channels.kick.params, before?.channels.kick.params);
  await editor.getByTitle('Mute').first().click();
  assert.equal((await t.project()).channels.kick.mute, true);
});

check('assistant: every suggestion changes the track, and undo takes it back', async () => {
  const t = await open();
  await t.button('Change this track').click();
  const ask = t.page.getByLabel('Ask for a change');
  await ask.fill('Make the bassline darker');
  await t.button('Go').click();
  const first = await t.project();
  await t.button('Undo (Ctrl Z)').click();
  const undone = await t.project();
  assert.ok(first.channels.bass.params.cut < undone.channels.bass.params.cut, 'the bass got darker');
  const examples = await t.page.getByText('Try one').locator('xpath=following-sibling::div').getByRole('button').allInnerTexts();
  assert.ok(examples.length >= 7);
  let before = JSON.stringify({ ...undone, updatedAt: 0 });
  for (const e of examples) {
    await t.button(e).click();
    const after = JSON.stringify({ ...(await t.project()), updatedAt: 0 });
    assert.notEqual(after, before, `"${e}" changed nothing`);
    before = after;
  }
  await ask.fill('what is the weather');
  await t.button('Go').click();
  await t.wait(200);
  assert.ok((await t.page.locator('[aria-live="polite"]').allInnerTexts()).join(' ').length > 40);
});

check('a local model through Ollama, with bad answers and no answer', async () => {
  const t = await open();
  let reply = JSON.stringify({ reply: 'Faster now.', instructions: [{ op: 'set_tempo', bpm: 141 }, { op: 'set_param', channel: 'kick', param: 'nonsense', value: 2 }] });
  let asked = null;
  await t.page.route('http://localhost:11434/**', async (r) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    if (r.request().url().endsWith('/api/tags')) return r.fulfill({ json: { models: [{ name: 'llama3.1:8b' }, { name: 'qwen3:4b' }] }, headers: cors });
    asked = r.request().postDataJSON();
    if (reply === null) return r.abort();
    return r.fulfill({ json: { message: { content: reply } }, headers: cors });
  });
  await t.button('Settings').click();
  await t.dialog().getByLabel('Who answers requests').selectOption({ label: 'Ollama on this computer' });
  await t.dialog().getByRole('button', { name: 'Connect', exact: true }).first().click();
  await t.dialog().getByText('Connected. 2 models found.').waitFor();
  await t.dialog().getByLabel('Model', { exact: true }).selectOption('qwen3:4b');
  await t.button('Close').click();
  await t.button('Change this track').click();
  const ask = async (text) => {
    await t.page.getByLabel('Ask for a change').fill(text);
    await t.button('Go').click();
    return t.project();
  };
  let p = await ask('push it a bit');
  assert.equal(p.bpm, 141);
  assert.equal(asked.model, 'qwen3:4b');
  assert.ok(asked.format && asked.messages.length === 2, 'the schema goes with the request');
  // Broken answers and dead servers fall back to the built-in rules.
  reply = 'I am a teapot';
  p = await ask('set the tempo to 128');
  assert.equal(p.bpm, 128);
  reply = null;
  p = await ask('set the tempo to 126');
  assert.equal(p.bpm, 126);
  await t.page.getByText(/No answer from localhost:11434/).first().waitFor();
});

check('library: patterns, samples, tracks, files in and out', async () => {
  const t = await open();
  // Samples: hear, use, remove, import, delete.
  await t.shelf('Samples');
  const item = t.page.getByRole('listitem').first();
  const { L } = await t.record(900, () => item.getByRole('button').first().click());
  assert.ok(peak(L) > 0.01, 'the sample preview is silent');
  await item.getByRole('button', { name: 'Use' }).click();
  let p = await t.project();
  assert.ok(p.channels.kick.sample);
  await t.page.getByRole('complementary', { name: 'Sound' }).getByRole('button', { name: 'Back to synth' }).click();
  p = await t.project();
  assert.equal(p.channels.kick.sample, null);
  const sr = 22050;
  const wav = Buffer.alloc(44 + sr);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + sr, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sr, 24); wav.writeUInt32LE(sr * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(sr, 40);
  for (let i = 0; i < sr / 2; i++) wav.writeInt16LE(Math.round(Math.sin(i * 0.12) * 20000 * (1 - i / (sr / 2))), 44 + i * 2);
  await t.page.getByLabel('Add audio files').setInputFiles({ name: 'My blip.wav', mimeType: 'audio/wav', buffer: wav });
  const mine = t.page.getByRole('listitem').filter({ hasText: 'My blip' });
  await mine.waitFor();
  await mine.getByRole('button', { name: 'Use' }).click();
  p = await t.project();
  assert.ok(p.channels.kick.sample);
  await t.page.getByLabel('Search samples').fill('zzz');
  assert.equal(await t.page.getByRole('listitem').count(), 0);
  await t.page.getByLabel('Search samples').fill('');

  // The project file carries the sample with it.
  await t.shelf('Tracks');
  const file = await t.download(() => t.button('Save file').click());
  assert.match(file.name, /\.json$/);
  const data = JSON.parse(file.bytes.toString());
  assert.equal(Object.keys(data.samples).length, 1);
  await t.button('Empty track').click();
  p = await t.project();
  assert.equal(p.sections.length, 1);
  await t.button('Duplicate').click();
  const copy = await t.project();
  assert.notEqual(copy.id, p.id);
  await t.page.getByLabel('Open file').setInputFiles({ name: file.name, mimeType: 'application/json', buffer: file.bytes });
  p = await t.project();
  assert.deepEqual(p.patterns, data.project.patterns);
  await t.page.getByLabel('Open file').setInputFiles({ name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{"a":') });
  await t.page.getByText('broken.json is not valid JSON.').waitFor();
  // Demos and saved tracks.
  for (const name of ['Undertow', 'Corrosion', 'Liquid Sky']) {
    await t.page.getByRole('listitem').filter({ hasText: name }).getByRole('button').first().click();
    assert.equal(await t.page.getByLabel('Track name').first().inputValue(), name);
  }
  const saved = t.page.getByRole('listitem').filter({ hasText: copy.name }).first();
  await saved.getByRole('button').first().click();
  await t.wait(300);
  assert.equal(await t.page.getByLabel('Track name').first().inputValue(), copy.name);
  const n = await t.page.getByRole('button', { name: /^Options for/ }).count();
  await t.page.getByRole('button', { name: /^Options for/ }).first().click();
  await t.page.getByRole('menuitem', { name: 'Delete from this browser' }).click();
  await t.wait(400);
  assert.equal(await t.page.getByRole('button', { name: /^Options for/ }).count(), n - 1);

  // Pattern library.
  await t.shelf('Patterns');
  await t.page.getByRole('button', { name: /^Add kick/ }).click();
  await t.page.getByLabel('Search patterns').fill('kick');
  await t.page.getByRole('listitem').first().getByRole('button').first().click();
  const patterns = await t.download(() => t.page.getByRole('complementary', { name: 'Browser' }).getByRole('button', { name: 'Export' }).click());
  await t.page.getByRole('button', { name: /^Delete Kick/ }).first().click();
  await t.wait(200);
  assert.equal(await t.page.getByRole('listitem').count(), 0);
  await t.page.getByLabel('Import patterns').setInputFiles({ name: patterns.name, mimeType: 'application/json', buffer: patterns.bytes });
  await t.wait(400);
  assert.equal(await t.page.getByRole('listitem').count(), 1);
  // Sounds: search and choose.
  await t.shelf('Sounds');
  await t.page.getByRole('complementary', { name: 'Browser' }).getByLabel('Channel').selectOption({ label: 'Acid synth' });
  await t.page.getByLabel('Search sounds').fill('screamer');
  await t.page.getByRole('listitem').first().getByRole('button').click();
  assert.equal((await t.project()).channels.acid.preset, 'Screamer');
});

const riff = (b) => ({ id: b.subarray(0, 4).toString(), kind: b.subarray(8, 12).toString(), format: b.readUInt16LE(20), channels: b.readUInt16LE(22), rate: b.readUInt32LE(24), bits: b.readUInt16LE(34), bytes: b.readUInt32LE(40) });
const entries = (zip) => {
  const out = [];
  let at = 0;
  while (at + 4 < zip.length && zip.readUInt32LE(at) === 0x04034b50) {
    const [size, n, x] = [zip.readUInt32LE(at + 18), zip.readUInt16LE(at + 26), zip.readUInt16LE(at + 28)];
    const start = at + 30 + n + x;
    out.push({ name: zip.subarray(at + 30, at + 30 + n).toString(), bytes: zip.subarray(start, start + size) });
    at = start + size;
  }
  return out;
};

check('exports: WAV, loop, stems, MIDI, project, cancel', async () => {
  const t = await open();
  const p0 = await (async () => {
    await t.page.getByLabel('Describe your track').fill('');
    await t.button('Dark').click();
    await t.page.getByLabel('Length', { exact: true }).fill('1');
    await t.button('Create track').click();
    await t.wait(6000);
    return t.project();
  })();
  const seconds = (p0.sections.reduce((n, s) => n + s.bars, 0) * 240) / p0.bpm;
  const box = async () => {
    await t.button('Export').click();
    return t.dialog();
  };
  let d = await box();
  await d.getByRole('button', { name: '16', exact: true }).click();
  await d.getByRole('button', { name: '48 kHz' }).click();
  const wav = await t.download(() => d.getByRole('button', { name: /^Export WAV/ }).click());
  const h = riff(wav.bytes);
  assert.deepEqual([h.id, h.kind, h.format, h.channels, h.rate, h.bits], ['RIFF', 'WAVE', 1, 2, 48000, 16]);
  assert.ok(Math.abs(h.bytes / 4 / 48000 - seconds - 4) < 0.2, `${h.bytes / 4 / 48000} s for a song of ${seconds} s`);
  assert.equal(wav.bytes.length, 44 + h.bytes);
  const pcm = new Int16Array(wav.bytes.buffer.slice(wav.bytes.byteOffset + 44));
  let top = 0;
  for (const x of pcm) top = Math.max(top, Math.abs(x));
  assert.ok(top > 16000 && top < 32000, `peak ${top}`);

  d = await box();
  await d.getByRole('button', { name: 'Loop' }).click();
  await d.getByRole('group', { name: 'Repeats' }).getByRole('button', { name: '1', exact: true }).click();
  await d.getByRole('button', { name: '32 float' }).click();
  const loop = riff((await t.download(() => d.getByRole('button', { name: /^Export WAV/ }).click())).bytes);
  assert.deepEqual([loop.format, loop.bits, loop.rate], [3, 32, 44100]);

  d = await box();
  await d.getByRole('button', { name: 'Loop' }).click();
  await d.getByRole('group', { name: 'Repeats' }).getByRole('button', { name: '1', exact: true }).click();
  const stems = await t.download(() => d.getByRole('button', { name: /^Export stems/ }).click());
  const files = entries(stems.bytes);
  assert.ok(stems.name.endsWith('.zip') && files.length >= 8, `${files.length} stems`);
  for (const f of files) assert.deepEqual([riff(f.bytes).id, riff(f.bytes).bits], ['RIFF', 24], f.name);
  assert.equal(new Set(files.map((f) => f.bytes.length)).size, 1, 'all stems have the same length');

  d = await box();
  const midi = await t.download(() => d.getByRole('button', { name: 'Export MIDI' }).click());
  assert.equal(midi.bytes.subarray(0, 4).toString(), 'MThd');
  d = await box();
  const json = await t.download(() => d.getByRole('button', { name: 'Export project file' }).click());
  assert.equal(JSON.parse(json.bytes.toString()).kind, 'techno-lab/project');

  // A long export can be stopped.
  await t.shelf('Tracks');
  await t.page.getByRole('listitem').filter({ hasText: 'Long Exposure' }).getByRole('button').first().click();
  d = await box();
  await d.getByRole('button', { name: /^Export WAV/ }).click();
  await t.wait(500);
  await t.button('Cancel').click();
  await t.page.getByText('Export cancelled').waitFor();
});

check('work is saved by itself and comes back after a reload', async () => {
  const t = await open();
  await t.page.getByLabel('Track name').first().fill('Keep me');
  await t.page.getByLabel('Track name').first().press('Enter');
  await t.page.getByText('Saved in this browser').waitFor();
  await t.page.reload();
  await t.wait(700);
  assert.equal(await t.page.getByLabel('Track name').first().inputValue(), 'Keep me');
  // An edit made just before leaving is not lost either.
  await t.page.getByRole('group', { name: 'Kick steps' }).locator('.pad').nth(3).click();
  await t.page.keyboard.press('Control+s');
  await t.wait(150);
  await t.page.reload();
  await t.wait(700);
  assert.equal(await t.page.getByRole('group', { name: 'Kick steps' }).locator('.pad').nth(3).getAttribute('data-on'), 'true');
});

check('keyboard shortcuts', async () => {
  const t = await open();
  const press = (k) => t.page.keyboard.press(k);
  await press('Space');
  await t.wait(500);
  assert.equal(await t.button('Stop').count(), 1);
  await press('Space');
  await t.wait(200);
  assert.equal(await t.button('Play').count(), 1);
  for (const [key, view] of [['2', 'Notes'], ['3', 'Song'], ['4', 'Live'], ['1', 'Steps']]) {
    await press(key);
    assert.equal(await t.page.getByRole('group', { name: 'Editor' }).getByRole('button', { name: view }).getAttribute('aria-pressed'), 'true');
  }
  await press('ArrowDown');
  await press('ArrowDown');
  assert.equal(await t.page.locator('main').getByLabel('Channel').first().inputValue(), 'bass');
  await press('m');
  assert.equal((await t.project()).channels.bass.mute, true);
  await press('s');
  assert.equal((await t.project()).channels.bass.solo, true);
  await press(']');
  assert.equal(await t.page.getByRole('group', { name: 'Pattern slots' }).getByRole('button', { name: 'B' }).getAttribute('aria-pressed'), 'true');
  await press('[');
  await press('Control+z');
  assert.equal((await t.project()).channels.bass.solo, false);
  await press('Control+Shift+z');
  assert.equal((await t.project()).channels.bass.solo, true);
  await press('Control+z');
  await press('Control+y');
  const slots = (await t.project()).channels.bass.slots.length;
  await press('Control+d');
  assert.equal((await t.project()).channels.bass.slots.length, slots + 1);
  await press('Control+c');
  await press('Control+v');
  const follow = await t.button('Follow').getAttribute('aria-pressed');
  await press('f');
  assert.notEqual(await t.button('Follow').getAttribute('aria-pressed'), follow);
  await press('?');
  await t.page.getByRole('dialog', { name: 'Help' }).waitFor();
  await press('Escape');
  await press('e');
  await t.page.getByRole('dialog', { name: 'Export' }).waitFor();
  await press('Escape');
  await press('Enter');
  await t.wait(500);
  assert.equal(await t.button('Stop').count(), 1);
  await press('Home');
});

check('MIDI controllers: keys, scenes and mapped knobs', async () => {
  const t = await open({
    before: () => {
      const input = { name: 'Test pads', onmidimessage: null };
      window.__midi = (...data) => input.onmidimessage?.({ data: new Uint8Array(data) });
      navigator.requestMIDIAccess = async () => ({ inputs: new Map([['1', input]]), outputs: new Map(), onstatechange: null });
    },
  });
  await t.button('Settings').click();
  await t.dialog().getByRole('button', { name: 'Connect', exact: true }).click();
  await t.dialog().getByText('Listening to Test pads.').waitFor();
  await t.dialog().getByRole('button', { name: 'Map a control' }).click();
  await t.page.locator('.knob[data-target="kick.punch"]').click();
  await t.page.evaluate(() => window.__midi(0xb0, 21, 0));
  await t.wait(100);
  await t.page.evaluate(() => window.__midi(0xb0, 21, 127));
  assert.equal((await t.project()).channels.kick.params.punch, 1);
  await t.page.evaluate(() => window.__midi(0xb0, 21, 0));
  assert.equal((await t.project()).channels.kick.params.punch, 0);
  const { L } = await t.record(900, () => t.page.evaluate(() => window.__midi(0x90, 60, 110)));
  assert.ok(peak(L) > 0.02, 'a key plays the selected channel');
  await t.button('Settings').click();
  await t.dialog().getByRole('button', { name: 'Launch scenes' }).click();
  await t.page.evaluate(() => window.__midi(0x90, 62, 110));
  await t.wait(400);
  await t.dialog().getByRole('button', { name: 'Remove this mapping' }).click();
  await t.button('Close').click();
  assert.equal(await t.page.getByRole('group', { name: 'What plays' }).getByRole('button', { name: 'Live' }).getAttribute('aria-pressed'), 'true');
});

check('without AudioWorklet the engine streams from a worker, in time', async () => {
  const t = await open({
    before: () => {
      // Keep the real one for the recorder, hide it from the app.
      Worklet.prototype.__add = Worklet.prototype.addModule;
      Worklet.prototype.addModule = () => Promise.reject(new Error('not here'));
    },
  });
  t.page.removeAllListeners('console');
  await t.button('Solo Kick').click();
  const { L, sr } = await t.record(14_000, () => t.button('Play').click());
  assert.ok(peak(L) > 0.1, `peak ${peak(L)}`);
  const first = L.findIndex((x) => Math.abs(x) > 0.05);
  const beat = (60 / 135) * sr;
  let missing = 0;
  for (let k = 0; first + (k + 1) * beat < L.length - sr; k++) if (rms(L, Math.round(first + k * beat), Math.round(first + k * beat + sr * 0.05)) < 0.02) missing++;
  assert.ok(missing <= 1, `${missing} beats are missing`);
  await t.button('Settings').click();
  await t.dialog().getByText(/streamed from a worker/).waitFor();
});

check('without browser storage the studio still works and says so', async () => {
  const t = await open({
    before: () => Object.defineProperty(window, 'indexedDB', { get: () => { throw new DOMException('denied', 'SecurityError'); } }),
  });
  await t.page.getByRole('group', { name: 'Kick steps' }).locator('.pad').nth(3).click();
  await t.page.getByText('Kept until you close the tab').waitFor();
  await t.shelf('Tracks');
  assert.ok((await t.page.getByRole('listitem').count()) >= 12, 'the track is listed for this session');
});

for (const [name, width, height] of [['phone', 390, 844], ['small phone', 360, 640], ['tablet', 820, 1180], ['laptop', 1280, 720], ['wide screen', 1920, 1080]]) {
  check(`layout: ${name} (${width} x ${height}) fits and every page opens`, async () => {
    const t = await open({ width, height });
    const fits = async (where) => {
      const over = await t.page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(over <= 0, `${where} is ${over}px too wide`);
      // Nothing that can be pressed may sit outside the screen, unless it is in something that scrolls.
      const lost = await t.page.evaluate(() => [...document.querySelectorAll('button, input, select')].filter((el) => {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height || el.closest('.scroll-x, .scroll-y')) return false;
        return r.right > innerWidth + 1 || r.left < -1 || r.bottom > innerHeight + 1;
      }).map((el) => el.getAttribute('aria-label') || el.textContent).slice(0, 5));
      assert.deepEqual(lost, [], `${where}: out of reach`);
    };
    if (width < 760) {
      for (const page of ['Create', 'Steps', 'Notes', 'Song', 'Mix', 'Sound', 'Live']) {
        await t.view(page);
        await t.wait(150);
        await fits(page);
      }
      await t.view('Live');
      await t.button('Perform').click();
      await fits('Perform');
      await t.page.getByRole('button', { name: 'More' }).last().click();
      await t.page.getByRole('menuitem', { name: 'Export' }).click();
    } else {
      for (const page of ['Steps', 'Notes', 'Song', 'Live']) {
        await t.view(page);
        await t.wait(150);
        await fits(page);
      }
      if (width < 1180) {
        await t.button('Show the browser').click();
        await fits('browser');
        await t.button('Show the sound panel').click();
        await fits('sound panel');
        await t.button('Hide the sound panel').click();
      } else {
        // Smaller windows start with fewer panels, so press each switch twice, whichever way it stands.
        for (const x of ['browser', 'sound panel', 'mixer']) for (let i = 0; i < 2; i++) {
          await t.page.getByRole('button', { name: new RegExp(`^(Hide|Show) the ${x}$`) }).click();
          await fits(`with the ${x} switched`);
        }
      }
      await t.button('Export').click();
    }
    await t.wait(300);
    await fits('export dialog');
    await t.button('Close').click();
  });
}

// ---------------------------------------------------------------------- run

let failed = 0;
for (const { name, fn } of checks.filter((c) => c.name.includes(filter))) {
  const started = Date.now();
  latest = null;
  try {
    await fn();
    assert.deepEqual(latest?.errors ?? [], []);
    console.log(`ok    ${name}  (${((Date.now() - started) / 1000).toFixed(1)} s)`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${String(e.message ?? e).split('\n').slice(0, 40).join('\n      ')}`);
    if (latest?.errors.length) console.log(`      page errors: ${latest.errors.join('\n      ')}`);
    const picture = path.join(os.tmpdir(), `techno-lab-${name.replace(/\W+/g, '-').slice(0, 40)}.png`);
    await latest?.page.screenshot({ path: picture }).then(() => console.log(`      screenshot: ${picture}`), () => undefined);
  }
  await latest?.context.close();
}
await browser.close();
server.close();
console.log(failed ? `${failed} failed` : 'all passed');
process.exitCode = failed ? 1 : 0;
