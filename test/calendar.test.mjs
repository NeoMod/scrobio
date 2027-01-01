import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const TOKEN = 'annaannaannaanna';
const series = (title, ids) => ({ added_at: '2026-01-01', media: { type: 'series', title, ...ids } });
const lists = {
  1: { name: 'Watchlist', is_watchlist: true, items: [series('Imdb', { imdb_id: 'tt1', tmdb_id: 11 }), series('Tmdb', { tmdb_id: 22, tvdb_id: 222 })] },
  2: { name: 'Mine', items: [series('Tvdb', { tvdb_id: 33 }), series('Again', { imdb_id: 'tt1', tvdb_id: 111 }), series('Broken', { tmdb_id: 99 }),
    { added_at: '2026-01-01', media: { type: 'movie', title: 'Film', imdb_id: 'tt7' } }] },
  3: { name: 'Seen', items: [series('Seen', { imdb_id: 'tt4' })] },
};
const scrobPaths = { '/lists': { lists: Object.entries(lists).map(([id, list]) => ({ ...list, id: Number(id) })) }, '/shows/22': { imdb_id: 'tt2' }, '/shows/tvdb/33': { imdb_id: 'tt3' },
  '/shows/tvdb/1001': { imdb_id: 'tt1' }, '/shows/2002': { imdb_id: 'tt2' } };
for (const [id, list] of Object.entries(lists)) scrobPaths[`/lists/${id}`] = list;

let scrob, cinemeta, bridge, base;
const asked = [], lookups = [];
const listen = (server) => new Promise((done) => server.listen(0, '127.0.0.1', () => done(server.address().port)));
const json = (res, body) => res.writeHead(body ? 200 : 404, { 'Content-Type': 'application/json' }).end(JSON.stringify(body ?? {}));
const calendar = async (library) => {
  const res = await fetch(`${base}/${TOKEN}/calendar/catalog/series/calendar-videos/calendarVideosIds=${encodeURIComponent(library)}.json`);
  assert.equal(res.status, 200);
  return (await res.json()).metasDetailed.map((show) => show.id).sort();
};

before(async () => {
  scrob = createServer((req, res) => {
    const path = req.url.replace('/api/proxy', '').replace(/\/$/, '').split('?')[0];
    if (path.startsWith('/shows')) lookups.push(path);
    json(res, scrobPaths[path]);
  });
  cinemeta = createServer((req, res) => {
    const ids = decodeURIComponent(/calendarVideosIds=(.*)\.json$/.exec(req.url)[1]).split(',');
    asked.push(ids);
    json(res, { metasDetailed: ids.map((id) => ({ id, type: 'series', name: id, moviedb_id: Number(id.slice(2)) * 11, videos: [{ id: `${id}:1:1`, released: '2027-01-05T00:00:00.000Z' }] })) });
  });
  const [scrobPort, cinemetaPort] = [await listen(scrob), await listen(cinemeta)];
  const spare = createServer();
  const port = await listen(spare);
  await new Promise((done) => spare.close(done));
  base = `http://127.0.0.1:${port}`;
  bridge = spawn(process.execPath, [fileURLToPath(new URL('../bridge.mjs', import.meta.url))], {
    env: { PORT: String(port), SCROB_URL: `http://127.0.0.1:${scrobPort}`, PUBLIC_URL: 'https://x.y', SCROB_API_KEY: 'k', ACCESS_TOKEN: TOKEN, MY_LISTS_EXCLUDE: 'seen', CINEMETA_URL: `http://127.0.0.1:${cinemetaPort}` },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  await new Promise((done, fail) => { bridge.stdout.once('data', done); bridge.once('exit', fail); });
});
after(() => { bridge?.kill(); for (const server of [scrob, cinemeta]) { server?.close(); server?.closeAllConnections(); } });

test('the calendar is an addon of its own and the list addon does not mention it', async () => {
  const own = await (await fetch(`${base}/${TOKEN}/calendar/manifest.json`)).json();
  const main = await (await fetch(`${base}/${TOKEN}/manifest.json`)).json();
  assert.notEqual(own.id, main.id);
  assert.deepEqual(own.catalogs[0].extraRequired, ['calendarVideosIds']);
  assert.ok(!JSON.stringify(main).includes('calendar'));
  assert.equal((await fetch(`${base}/wrongwrongwrongwrong/calendar/manifest.json`)).status, 404);
  assert.equal((await fetch(`${base}/${TOKEN}/calendar/catalog/series/other/x.json`)).status, 404);
});

test('each addon has its own icon, readable without a token', async () => {
  for (const [manifest, icon] of [['manifest.json', 'logo.png'], ['calendar/manifest.json', 'calendar.png']]) {
    const { logo } = await (await fetch(`${base}/${TOKEN}/${manifest}`)).json();
    assert.equal(logo, `https://x.y/${icon}`);
    const res = await fetch(base + new URL(logo).pathname);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.equal(Buffer.from(await res.arrayBuffer()).toString('latin1', 1, 4), 'PNG');
  }
});

test('answers with listed shows, whatever id Scrob has, minus films, excluded lists and failed lookups', async () => {
  assert.deepEqual(await calendar('tt500'), ['tt1', 'tt2', 'tt3']);
});

test('leaves out shows the library already has, under any id', async () => {
  assert.deepEqual(await calendar('tt1'), ['tt2', 'tt3']);
  assert.deepEqual(await calendar('tmdb:11,tmdb:22,tvdb:33'), []);
});

test('leaves out library shows by ids only Scrob knows, without showing those ids in catalogs', async () => {
  assert.deepEqual(await calendar('tvdb:111'), ['tt2', 'tt3']);
  assert.deepEqual(await calendar('tvdb:222'), ['tt1', 'tt3']);
  const { metas } = await (await fetch(`${base}/${TOKEN}/catalog/all/scrob_watchlist.json`)).json();
  assert.ok(metas.length && metas.every((meta) => !('ids' in meta)));
});

test('asks Scrob about library ids that nothing else knows, and keeps shows when it has no answer', async () => {
  assert.deepEqual(await calendar('tvdb:1001'), ['tt2', 'tt3']);
  assert.deepEqual(await calendar('tmdb:2002'), ['tt1', 'tt3']);
  assert.deepEqual(await calendar('tvdb:9009'), ['tt1', 'tt2', 'tt3']);
  const before = lookups.length;
  assert.deepEqual(await calendar('kitsu:1,tmdb:../lists,tvdb:'), ['tt1', 'tt2', 'tt3']);
  assert.equal(lookups.length, before);
});

test('asks Cinemeta and Scrob once, not on every request', async () => {
  await calendar('tt500,tvdb:1001,tvdb:9009');
  assert.equal(asked.length, 1);
  assert.deepEqual(lookups, [...new Set(lookups)]);
});
