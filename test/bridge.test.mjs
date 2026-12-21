import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BRIDGE = fileURLToPath(new URL('../bridge.mjs', import.meta.url));
const [ANNA, MARCO] = ['annaannaannaanna', 'marcomarcomarcom'];

const item = (added_at, media, sort_order = 0) => ({ added_at, sort_order, media });
const matrix = { type: 'movie', title: 'The Matrix', imdb_id: 'tt0133093', tmdb_id: 603, poster_path: '/m.jpg', release_date: '1999-03-31' };
const heat = { type: 'movie', title: 'Heat', tmdb_id: 949 };
const show = { type: 'series', title: 'Breaking Bad', tmdb_id: 1396 };
const episode = { type: 'episode', title: 'Pilot', imdb_id: 'tt0959621', tmdb_id: 62085, show_tmdb_id: 1396, show_title: 'Breaking Bad' };

const accounts = {
  'key-anna': {
    1: { name: 'Watchlist', is_watchlist: true, items: [item('2026-01-01', heat)] },
    2: { name: 'Sci-Fi / Cult 100%', items: [item('2026-01-01', matrix), item('2026-01-02', show), item('2026-01-03', episode)] },
    3: { name: 'By hand', items: [item('2026-01-01', heat, 1), item('2026-01-02', matrix, 2)] },
    4: { name: 'by hand', items: [] },
    5: { name: 'Seen', items: [item('2026-01-01', { type: 'movie', title: 'Alien', tmdb_id: 348 })] },
  },
  'key-marco': {
    9: { name: 'Anime', items: [item('2026-01-01', { type: 'series', title: 'Only TVDB', tvdb_id: 81189 })] },
    10: { name: 'Seen', items: [item('2026-01-01', { type: 'movie', title: 'Dune', tmdb_id: 438631 })] },
    11: { name: 'By hand', items: [item('2026-01-01', { type: 'movie', title: 'Tenet', tmdb_id: 577922 })] },
  },
};

let scrob, bridge, base, scrobDown = false, scrobRequests = 0;
const methods = new Set();

const listen = (server) => new Promise((done) => server.listen(0, '127.0.0.1', () => done(server.address().port)));
const get = async (path) => {
  const res = await fetch(base + path);
  return { status: res.status, body: await res.json() };
};
const names = ({ body }) => body.metas.map((meta) => meta.name);

before(async () => {
  scrob = createServer((req, res) => {
    scrobRequests++;
    methods.add(req.method);
    const lists = accounts[req.headers['x-api-key']];
    if (scrobDown || !lists) return res.writeHead(scrobDown ? 500 : 401).end();
    const id = /^\/api\/proxy\/lists\/(\d+)$/.exec(req.url)?.[1];
    const body = id ? lists[id] : { lists: Object.entries(lists).map(([key, list]) => ({ id: Number(key), name: list.name, is_watchlist: Boolean(list.is_watchlist) })) };
    res.writeHead(body ? 200 : 404, { 'Content-Type': 'application/json' }).end(JSON.stringify(body ?? {}));
  });
  const scrobPort = await listen(scrob);
  const spare = createServer();
  const port = await listen(spare);
  await new Promise((done) => spare.close(done));
  base = `http://127.0.0.1:${port}`;
  bridge = spawn(process.execPath, [BRIDGE], {
    env: {
      PORT: String(port), SCROB_URL: `http://127.0.0.1:${scrobPort}/`, PUBLIC_URL: 'https://lists.example.com/', CACHE_SECONDS: '1', MY_LISTS_EXCLUDE: ' seen ,nothing',
      SCROB_API_KEY: 'key-anna', ACCESS_TOKEN: ANNA, SCROB_API_KEY_2: 'key-marco', ACCESS_TOKEN_2: MARCO, MY_LISTS_EXCLUDE_2: 'By Hand', SCROB_API_KEY_3: '', ACCESS_TOKEN_3: '',
    },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  await new Promise((done, fail) => { bridge.stdout.once('data', done); bridge.once('exit', fail); });
});
after(() => { bridge?.kill(); scrob?.close(); scrob?.closeAllConnections(); });

test('only a valid token opens anything', async () => {
  assert.equal((await get('/health')).status, 200);
  for (const path of ['/manifest.json', '//manifest.json', '/wrongwrongwrongwrong/manifest.json']) assert.equal((await get(path)).status, 404);
});

test('manifest lists the watchlist, all lists, then each list', async () => {
  const { body } = await get(`/${ANNA}/manifest.json`);
  assert.equal(body.id, 'org.scrob.bridge');
  assert.deepEqual(body.catalogs.slice(0, 2).map((c) => c.id), ['scrob_watchlist', 'scrob_lists']);
  assert.equal(body.catalogs.length, 6);
  assert.deepEqual([...body.catalogs[1].extra[0].options].sort(), ['By hand', 'Sci-Fi / Cult 100%', 'Seen', 'by hand (2)'].sort());
});

test('picks a list by name, newest first, with an episode standing for its show', async () => {
  const result = await get(`/${ANNA}/catalog/all/scrob_lists/genre=${encodeURIComponent('Sci-Fi / Cult 100%')}.json`);
  assert.deepEqual(result.body.metas.map((m) => m.id), ['tmdb:1396', 'tt0133093']);
  assert.equal(result.body.metas[1].poster, 'https://image.tmdb.org/t/p/w500/m.jpg');
});

test('a list ordered by hand keeps its order', async () => {
  assert.deepEqual(names(await get(`/${ANNA}/catalog/all/scrob_list_3.json`)), ['Heat', 'The Matrix']);
});

test('the combined row has no repeats and pages', async () => {
  assert.deepEqual(names(await get(`/${ANNA}/catalog/all/scrob_lists.json`)).sort(), ['Breaking Bad', 'Heat', 'The Matrix']);
  assert.deepEqual(names(await get(`/${ANNA}/catalog/all/scrob_lists/skip=2.json`)).length, 1);
});

test('an excluded list stays out of the combined row but keeps its own row and picker entry', async () => {
  assert.ok(!names(await get(`/${ANNA}/catalog/all/scrob_lists.json`)).includes('Alien'));
  assert.deepEqual(names(await get(`/${ANNA}/catalog/all/scrob_lists/genre=Seen.json`)), ['Alien']);
  assert.deepEqual(names(await get(`/${ANNA}/catalog/all/scrob_list_5.json`)), ['Alien']);
});

test('each user excludes only their own lists', async () => {
  // Both have lists named Seen and By hand: Anna excludes the first, Marco the second.
  assert.deepEqual(names(await get(`/${ANNA}/catalog/all/scrob_lists.json`)).sort(), ['Breaking Bad', 'Heat', 'The Matrix']);
  assert.deepEqual(names(await get(`/${MARCO}/catalog/all/scrob_lists.json`)).sort(), ['Dune', 'Only TVDB']);
  assert.deepEqual(names(await get(`/${MARCO}/catalog/all/scrob_lists/genre=By%20hand.json`)), ['Tenet']);
});

test('users never see each other', async () => {
  const { body } = await get(`/${MARCO}/manifest.json`);
  assert.equal(body.id, 'org.scrob.bridge_2');
  assert.deepEqual([...body.catalogs[1].extra[0].options].sort(), ['Anime', 'By hand', 'Seen']);
  assert.equal((await get(`/${MARCO}/catalog/all/scrob_list_2.json`)).status, 404);
});

test('AIOMetadata setup has ids of its own per user and the right URLs', async () => {
  const anna = (await get(`/${ANNA}/aiometadata.json`)).body;
  const marco = (await get(`/${MARCO}/aiometadata.json`)).body;
  assert.equal(anna.version, 1);
  assert.equal(anna.catalogs[0].id, 'custom.org_scrob_bridge.all.scrob_watchlist');
  assert.equal(anna.catalogs[0].sourceUrl, `https://lists.example.com/${ANNA}/catalog/all/scrob_watchlist.json`);
  assert.equal(marco.catalogs[0].id, 'custom.org_scrob_bridge_2.all.scrob_watchlist');
  for (const catalog of [...anna.catalogs, ...marco.catalogs]) assert.ok(catalog.genres.length > 0);
});

test('serves the last good copy while Scrob is down, without hammering it', async () => {
  await get(`/${ANNA}/manifest.json`);
  scrobDown = true;
  await new Promise((done) => setTimeout(done, 1100));
  const seen = scrobRequests;
  for (let i = 0; i < 5; i++) assert.equal((await get(`/${ANNA}/manifest.json`)).status, 200);
  assert.equal(scrobRequests - seen, 1);
  scrobDown = false;
});

test('only ever reads from Scrob', () => assert.deepEqual([...methods], ['GET']));

test('refuses to start with bad settings', () => {
  const run = (env) => spawnSync(process.execPath, [BRIDGE], { env, encoding: 'utf8', timeout: 5000 });
  const good = { SCROB_URL: 'http://scrob', PUBLIC_URL: 'https://x.y', SCROB_API_KEY: 'k', ACCESS_TOKEN: ANNA };
  assert.match(run({}).stderr, /SCROB_URL/);
  assert.match(run({ ...good, ACCESS_TOKEN: 'short' }).stderr, /ACCESS_TOKEN must be/);
  assert.match(run({ ...good, SCROB_API_KEY_2: 'k2', ACCESS_TOKEN_2: ANNA }).stderr, /different ACCESS_TOKEN/);
  assert.match(run({ ...good, PORT: 'abc' }).stderr, /PORT/);
});
