// Static wiring checks for the single EMBER interface.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const main = fs.readFileSync(path.join(root, 'src/ember/main.js'), 'utf8');

test('index.html loads EMBER as the only UI entry and does not use the CDN', () => {
  assert.match(html, /<script type="module" src="\/src\/ember\/main\.js"><\/script>/);
  assert.ok(!/cdnjs|three\.min\.js/.test(html), 'no CDN Three.js');
  assert.ok(!/src\/main\.js|src\/style\.css|src\/scene\.js/.test(html), 'old command-center UI is not referenced');
});

test('every element id used by the EMBER controller exists in index.html', () => {
  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const used = [...main.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]);
  assert.ok(used.length > 20, 'controller uses the EMBER element ids');
  for (const id of used) assert.ok(htmlIds.has(id), `missing #${id} in index.html`);
});

test('old command-center files are gone', () => {
  for (const file of ['src/main.js', 'src/scene.js', 'src/style.css']) {
    assert.equal(fs.existsSync(path.join(root, file)), false, `${file} removed`);
  }
});

test('EMBER has controls for every required workflow', () => {
  for (const id of ['start', 'step', 'reset', 'speed', 'preset', 'load', 'fault', 'seed', 'emergency', 'blockroad', 'fail', 'recover', 'experiments', 'batch', 'export', 'labels', 'follow', 'viewReset', 'panel']) {
    assert.ok(html.includes(`id="${id}"`), `control #${id}`);
  }
  for (const pop of [6, 8, 10, 12]) assert.ok(html.includes(`value="${pop}"`), `preset ${pop}`);
  assert.ok(html.includes('id="experiments-modal"'), 'experiments modal');
  assert.ok(html.includes('id="inspBody"'), 'inspector body');
  assert.ok(html.includes('id="tabMessages"') && html.includes('id="tabEvents"'), 'message and event tabs');
});

test('living-city UI has inspectors, city panel, voice and subtitle controls', () => {
  for (const id of ['tabCommand', 'tabCity', 'cityPanel', 'cityStats', 'cityDistrict', 'cityActivity', 'cityActivityList', 'citizenList', 'vehicleList', 'districtNav', 'voiceBtn', 'voiceVol', 'subtitle']) {
    assert.ok(html.includes(`id="${id}"`), `city control #${id}`);
  }
  for (const val of ['city', 'conversation', 'alert', 'citylog']) assert.ok(html.includes(`value="${val}"`), `feed filter ${val}`);
  assert.match(main, /scene\.setCity\(sim\.city\)/, 'scene receives the simulation city');
  assert.match(main, /city: true/, 'live UI enables the living-city layer');
  assert.match(main, /new VoiceController\(\)/, 'voice controller wired');
  assert.ok(main.includes('Citizen inspector') && main.includes('Vehicle inspector') && main.includes('Building inspector'), 'all new inspector types exist');
});

test('controller imports the real simulation engine and experiment runner', () => {
  assert.match(main, /from '\.\.\/sim\/engine\.js'/);
  assert.match(main, /from '\.\.\/sim\/experiments\.js'/);
  assert.match(main, /new Simulation\(/);
  assert.match(main, /runTrial\(/);
});
