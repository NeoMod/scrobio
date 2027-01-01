// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 NeoMod and Scrobio contributors
// Scrobio: Scrob lists as Stremio catalogs. Read-only: it only ever sends GET requests to Scrob.
//
//   /<ACCESS_TOKEN>/aiometadata.json   import this in AIOMetadata (Catalogs > Import > From URL)
//   /<ACCESS_TOKEN>/manifest.json      plain Stremio manifest
//   /<ACCESS_TOKEN>/calendar/manifest.json   optional second addon, see calendar.mjs
//   /health                            liveness, no token needed
//
// Catalogs:
//   scrob_watchlist   your Scrob Watchlist
//   scrob_lists       every other list in one row, minus the user's MY_LISTS_EXCLUDE; the genre filter picks a list
//   scrob_list_<id>   each list as a row of its own
//
// Several Scrob users: add SCROB_API_KEY_2 and ACCESS_TOKEN_2, then _3 and so on up to _9.
// Each token opens only the lists of its own API key. MY_LISTS_EXCLUDE takes the same suffixes.
//
// Needs Node 22+, no packages.

import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { calendarManifest, calendarRequest, calendarShows } from './calendar.mjs';

const icons = new Map(['/logo.png', '/calendar.png'].map((path) => [path, readFileSync(new URL(`.${path}`, import.meta.url))]));
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

const env = (name, fallback = '') => (process.env[name] ?? fallback).trim();

const SCROB_URL = env('SCROB_URL').replace(/\/+$/, '');
const PUBLIC_URL = env('PUBLIC_URL').replace(/\/+$/, '');
// The word Stremio puts after the row name ("My Lists - Mix"); it cannot be left out.
const DISPLAY_TYPE = env('DISPLAY_TYPE') || 'mix';
const PORT = Number(env('PORT') || 7010);
const CACHE_MS = Number(env('CACHE_SECONDS') || 300) * 1000;
const RETRY_MS = Math.min(CACHE_MS, 30_000);
const PAGE_SIZE = 40;

const digest = (value) => createHash('sha256').update(value).digest();

// Lists a user leaves out of their combined My Lists row (comma-separated names, case ignored). They keep their own rows.
const excluded = (suffix) => new Set(env(`MY_LISTS_EXCLUDE${suffix}`).split(',').map((name) => name.trim().toLowerCase()).filter(Boolean));

const users = ['', '_2', '_3', '_4', '_5', '_6', '_7', '_8', '_9']
  .map((suffix) => ({ suffix, apiKey: env(`SCROB_API_KEY${suffix}`), token: env(`ACCESS_TOKEN${suffix}`) }))
  .filter(({ suffix, apiKey, token }) => !suffix || apiKey || token)
  .map((user) => ({ ...user, tokenDigest: digest(user.token), exclude: excluded(user.suffix), cache: { until: 0, lists: null }, loading: null }));

const problems = [
  !/^https?:\/\//.test(SCROB_URL) && 'SCROB_URL must be a full http(s) URL',
  !/^https?:\/\//.test(PUBLIC_URL) && 'PUBLIC_URL must be the full URL this bridge is reached at',
  !(Number.isInteger(PORT) && PORT > 0 && PORT < 65536) && 'PORT must be a port number',
  !(CACHE_MS >= 0) && 'CACHE_SECONDS must be a number',
  ...users.flatMap(({ suffix, apiKey, token }) => [
    !apiKey && `SCROB_API_KEY${suffix} is missing`,
    !/^[A-Za-z0-9_-]{16,}$/.test(token) && `ACCESS_TOKEN${suffix} must be 16 or more letters, digits, - or _`,
  ]),
  new Set(users.map(({ token }) => token)).size !== users.length && 'Every user needs a different ACCESS_TOKEN',
].filter(Boolean);
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}

// ---- Scrob ----

async function scrob(user, path) {
  const res = await fetch(`${SCROB_URL}/api/proxy${path}`, {
    headers: { 'X-Api-Key': user.apiKey, Accept: 'application/json', 'User-Agent': `scrobio/${version}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Scrob answered ${res.status} for ${path}`);
  return res.json();
}

const image = (path, size) => {
  if (!path) return undefined;
  if (/^https?:\/\//.test(path)) return path;
  return path.startsWith('/') ? `https://image.tmdb.org/t/p/${size}${path}` : undefined;
};

const stremioId = (imdb, tmdb, tvdb) =>
  (/^tt\d+$/.test(imdb ?? '') && imdb) || (tmdb && `tmdb:${tmdb}`) || (tvdb && `tvdb:${tvdb}`) || null;

// The TMDB and TVDB ids Scrob has for a show. The calendar matches the library against them; catalogs leave them out.
const knownIds = (tmdb, tvdb) => [tmdb && `tmdb:${tmdb}`, tvdb && `tvdb:${tvdb}`].filter(Boolean);

/** A list entry as a Stremio meta. Seasons and episodes stand for their show. */
function toMeta(media) {
  const year = /^\d{4}/.exec(media.release_date ?? '')?.[0];
  if (media.type === 'movie') {
    const id = stremioId(media.imdb_id, media.tmdb_id, media.tvdb_id);
    return id && {
      id, type: 'movie', name: media.title,
      poster: image(media.poster_path, 'w500'), background: image(media.backdrop_path, 'w1280'), releaseInfo: year,
    };
  }
  if (media.type === 'series') {
    const id = stremioId(media.imdb_id, media.tmdb_id, media.tvdb_id);
    return id && {
      id, ids: knownIds(media.tmdb_id, media.tvdb_id), type: 'series', name: media.show_title ?? media.title,
      poster: image(media.show_poster_path ?? media.poster_path, 'w500'), background: image(media.backdrop_path, 'w1280'), releaseInfo: year,
    };
  }
  if (media.type === 'episode') {
    // The ids on an episode are the episode's own, so only the show's are usable.
    const id = stremioId(null, media.show_tmdb_id, media.show_tvdb_id);
    return id && { id, ids: knownIds(media.show_tmdb_id, media.show_tvdb_id), type: 'series', name: media.show_title, poster: image(media.show_poster_path, 'w500') };
  }
  return null;
}

function listMetas(detail) {
  const items = [...(detail.items ?? [])];
  // A list ordered by hand keeps its order; otherwise the latest additions lead.
  if (!items.some((item) => item.sort_order)) items.sort((a, b) => b.added_at.localeCompare(a.added_at));
  const byKey = new Map();
  for (const item of items) {
    const meta = toMeta(item.media);
    if (meta && !byKey.has(`${meta.type}:${meta.id}`)) byKey.set(`${meta.type}:${meta.id}`, meta);
  }
  return [...byKey.values()];
}

async function loadLists(user) {
  const { lists } = await scrob(user, '/lists?summary=true');
  const used = new Set(['none']);
  const loaded = [];
  for (const list of lists) {
    let name = list.name.trim() || `List ${list.id}`;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${list.name.trim()} (${n})`;
    used.add(name.toLowerCase());
    loaded.push({ id: list.id, name, watchlist: list.is_watchlist, metas: listMetas(await scrob(user, `/lists/${list.id}`)) });
  }
  return loaded.sort((a, b) => Number(b.watchlist) - Number(a.watchlist) || a.name.localeCompare(b.name));
}

// One load at a time per user. If Scrob is down, the last good copy keeps being
// served, and Scrob is asked again after RETRY_MS rather than on every request.
async function getLists(user) {
  if (Date.now() >= user.cache.until) {
    user.loading ??= loadLists(user)
      .then((lists) => { user.cache = { until: Date.now() + CACHE_MS, lists }; })
      .catch((error) => {
        console.error(`Could not read Scrob for user ${user.suffix.slice(1) || '1'}: ${error.message}`);
        user.cache.until = Date.now() + RETRY_MS;
      })
      .finally(() => { user.loading = null; });
    await user.loading;
  }
  if (!user.cache.lists) throw new Error('Scrob has not been read yet');
  return user.cache.lists;
}

// ---- Catalogs ----

/** One title from each list in turn, without repeats. */
function allLists(lists) {
  const out = new Map();
  const longest = Math.max(0, ...lists.map((list) => list.metas.length));
  for (let i = 0; i < longest; i++) {
    for (const { metas } of lists) {
      const meta = metas[i];
      if (meta && !out.has(`${meta.type}:${meta.id}`)) out.set(`${meta.type}:${meta.id}`, meta);
    }
  }
  return [...out.values()];
}

const inMyLists = (user, lists) => lists.filter((list) => !list.watchlist && !user.exclude.has(list.name.toLowerCase()));

function catalogMetas(user, lists, id, genre) {
  if (id === 'scrob_watchlist') return lists.find((list) => list.watchlist)?.metas ?? [];
  const own = lists.filter((list) => !list.watchlist);
  if (id === 'scrob_lists') {
    const wanted = (genre ?? '').trim().toLowerCase();
    if (!wanted || wanted === 'none') return allLists(inMyLists(user, lists));
    return own.find((list) => list.name.toLowerCase() === wanted)?.metas ?? [];
  }
  const listId = /^scrob_list_(\d+)$/.exec(id)?.[1];
  return lists.find((list) => String(list.id) === listId)?.metas ?? null;
}

function manifest(user, lists) {
  const own = lists.filter((list) => !list.watchlist);
  const row = (id, name, extra = []) => ({ id, type: 'all', name, extra: [...extra, { name: 'skip' }] });
  return {
    // The ids below keep the project's first name; changing them would orphan rows people already imported.
    // Each user's rows need ids of their own: two users can share one AIOMetadata configuration.
    id: `org.scrob.bridge${user.suffix}`,
    version,
    name: 'Scrob',
    logo: `${PUBLIC_URL}/logo.png`,
    // The AGPL asks modified versions to offer their source to the people using them: point this at yours.
    description: 'Your Scrob watchlist and lists. Source: https://github.com/NeoMod/scrobio',
    resources: ['catalog'],
    types: ['all', 'movie', 'series'],
    idPrefixes: ['tt', 'tmdb:', 'tvdb:'],
    catalogs: [
      row('scrob_watchlist', 'Watchlist'),
      ...(own.length ? [row('scrob_lists', 'My Lists', [{ name: 'genre', options: own.map((list) => list.name) }])] : []),
      ...own.map((list) => row(`scrob_list_${list.id}`, list.name)),
    ],
  };
}

/** AIOMetadata's catalog-setup format. Filters that would hide titles you listed yourself are off for these rows. */
function aiometadataSetup(user, lists) {
  const { catalogs, idPrefixes } = manifest(user, lists);
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    catalogs: catalogs.filter(({ id }) => id === 'scrob_watchlist' || id === 'scrob_lists').map((catalog) => ({
      id: `custom.org_scrob_bridge${user.suffix}.all.${catalog.id}`,
      type: 'all',
      displayType: DISPLAY_TYPE,
      name: catalog.name,
      source: 'custom',
      sourceUrl: `${PUBLIC_URL}/${user.token}/catalog/all/${catalog.id}.json`,
      enabled: true,
      showInHome: true,
      enableRatingPosters: true,
      cacheTTL: 900,
      // Never empty: AIOMetadata would go looking for genres and keep what it finds for a week.
      genres: catalog.extra.find(({ name }) => name === 'genre')?.options ?? ['None'],
      metadata: {
        hideUnreleasedDigital: false, hideUnreleasedShows: false,
        hideWatchedMdblist: false, hideWatchedTrakt: false, hideWatchedSimkl: false, hideWatchedAnilist: false,
      },
      manifestData: { ...catalog, idPrefixes },
    })),
  };
}

// ---- Calendar ----

/** Shows on the Watchlist and in My Lists. */
async function calendarMetas(user, library) {
  const lists = await getLists(user);
  const listed = [...lists.filter((list) => list.watchlist), ...inMyLists(user, lists)].flatMap(({ metas }) => metas);
  return calendarShows(listed, library, async (id) => {
    const [source, number] = id.split(':');
    return (await scrob(user, source === 'tvdb' ? `/shows/tvdb/${number}` : `/shows/${number}`)).imdb_id;
  });
}

// ---- HTTP ----

const server = createServer(async (req, res) => {
  const send = (status, body) => {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    });
    res.end(req.method === 'HEAD' ? undefined : JSON.stringify(body));
  };
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, { error: 'Method not allowed' });
    const path = req.url.split('?')[0];
    if (path === '/health') return send(200, { ok: true });
    if (icons.has(path)) {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=86400' });
      return res.end(req.method === 'HEAD' ? undefined : icons.get(path));
    }

    const [, token = '', ...rest] = path.split('/');
    const given = digest(token);
    const user = users.find(({ tokenDigest }) => timingSafeEqual(given, tokenDigest));
    if (!user) return send(404, { error: 'Not found' });

    if (rest.length === 1 && rest[0] === 'manifest.json') return send(200, manifest(user, await getLists(user)));
    if (rest.length === 1 && rest[0] === 'aiometadata.json') return send(200, aiometadataSetup(user, await getLists(user)));

    if (rest[0] === 'calendar') {
      if (rest.length === 2 && rest[1] === 'manifest.json') return send(200, calendarManifest(user, version, `${PUBLIC_URL}/calendar.png`));
      const library = calendarRequest(rest.slice(1));
      if (library) return send(200, { metasDetailed: await calendarMetas(user, library) });
    }

    if (rest[0] === 'catalog' && (rest.length === 3 || rest.length === 4) && rest.at(-1).endsWith('.json')) {
      rest[rest.length - 1] = rest.at(-1).slice(0, -'.json'.length);
      const extra = new URLSearchParams(rest[3] ?? '');
      const metas = catalogMetas(user, await getLists(user), decodeURIComponent(rest[2]), extra.get('genre'));
      if (!metas) return send(404, { error: 'No such list' });
      const skip = Math.max(0, Number.parseInt(extra.get('skip') ?? '0', 10) || 0);
      return send(200, { metas: metas.slice(skip, skip + PAGE_SIZE).map(({ ids, ...meta }) => meta) });
    }
    return send(404, { error: 'Not found' });
  } catch (error) {
    if (error instanceof URIError) return send(400, { error: 'Bad request' });
    return send(502, { error: 'Scrob could not be read' });
  }
});

server.listen(PORT, () => console.log(`Scrobio listening on ${PORT}, reading ${SCROB_URL} for ${users.length} user(s)`));
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => server.close(() => process.exit(0)));
