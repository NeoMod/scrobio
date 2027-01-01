// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 NeoMod and Scrobio contributors
// The optional calendar addon: episodes of listed shows in Stremio's calendar. The list addon does not depend on it.
//
// Stremio sends the ids of the series in the library and shows whatever episodes come back. Other addons
// answer for the library itself, so this one answers with the listed shows that are not in it.
// Episode dates come from Cinemeta, which only knows IMDb ids; Scrob translates the others.

const CINEMETA_URL = (process.env.CINEMETA_URL?.trim() || 'https://v3-cinemeta.strem.io').replace(/\/+$/, '');
const CATALOG_ID = 'calendar-videos';
const IDS_EXTRA = 'calendarVideosIds';
const BATCH_SIZE = 100; // Cinemeta ignores ids past the hundredth.
const LOOKUPS_AT_ONCE = 4;
const FRESH_MS = 3 * 3600_000;
const RETRY_MS = 5 * 60_000;

export function calendarManifest(user, version, logo) {
  return {
    id: `org.scrob.bridge.calendar${user.suffix}`,
    version,
    name: 'Scrob Calendar',
    logo,
    description: 'Episodes of the shows on your Scrob lists, in the Stremio calendar. Source: https://github.com/NeoMod/scrobio',
    resources: ['catalog'],
    types: ['series'],
    idPrefixes: ['tt', 'tmdb:', 'tvdb:'],
    catalogs: [{
      type: 'series', id: CATALOG_ID, name: 'Calendar',
      extra: [{ name: IDS_EXTRA, isRequired: true, optionsLimit: BATCH_SIZE }],
      extraSupported: [IDS_EXTRA], extraRequired: [IDS_EXTRA],
    }],
  };
}

/** The library ids in a calendar request, or null if the path is not one. */
export function calendarRequest([resource, type, id, extra, ...more]) {
  if (resource !== 'catalog' || type !== 'series' || id !== CATALOG_ID || !extra?.endsWith('.json') || more.length) return null;
  return (new URLSearchParams(extra.slice(0, -'.json'.length)).get(IDS_EXTRA) ?? '').split(',').filter(Boolean);
}

// Both are the same for every user: listed id -> IMDb id, and IMDb id -> Cinemeta's show. Values may be null.
const imdbIds = new Map();
const shows = new Map();
const stale = (cache, id) => !(Date.now() < cache.get(id)?.until);
const keep = (cache, id, value, ms) => cache.set(id, { value, until: Date.now() + ms });
const imdbId = (id) => (id.startsWith('tt') ? id : imdbIds.get(id)?.value);

async function findImdbIds(ids, lookUp) {
  const waiting = ids.filter((id) => !id.startsWith('tt') && stale(imdbIds, id));
  const worker = async () => {
    for (let id = waiting.pop(); id; id = waiting.pop()) {
      try {
        const found = await lookUp(id);
        const valid = /^tt\d+$/.test(found ?? '');
        keep(imdbIds, id, valid ? found : null, valid ? Infinity : FRESH_MS);
      } catch (error) {
        console.error(`Calendar: no IMDb id for ${id}: ${error.message}`);
        keep(imdbIds, id, null, RETRY_MS);
      }
    }
  };
  await Promise.all(Array.from({ length: LOOKUPS_AT_ONCE }, worker));
}

async function loadShows(ids) {
  const waiting = ids.filter((id) => stale(shows, id));
  for (let i = 0; i < waiting.length; i += BATCH_SIZE) {
    const batch = waiting.slice(i, i + BATCH_SIZE);
    try {
      const res = await fetch(`${CINEMETA_URL}/catalog/series/${CATALOG_ID}/${IDS_EXTRA}=${encodeURIComponent(batch.join(','))}.json`, {
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`Cinemeta answered ${res.status}`);
      const found = new Map((await res.json()).metasDetailed.filter(Boolean).map((show) => [show.id, show]));
      for (const id of batch) keep(shows, id, found.get(id) ?? null, FRESH_MS);
    } catch (error) {
      console.error(`Calendar: could not read episodes: ${error.message}`);
      for (const id of batch) keep(shows, id, shows.get(id)?.value ?? null, RETRY_MS);
    }
  }
}

// One refresh at a time, so a request arriving during a slow one reuses its answers.
let refreshing = Promise.resolve();

/** Shows with their episodes. lookUp turns a tmdb: or tvdb: id into an IMDb id. */
export async function calendarShows(listed, library, lookUp) {
  const series = listed.filter(({ type }) => type === 'series');
  const ids = [...new Set(series.map(({ id }) => id))];
  const listedImdb = () => [...new Set(ids.map(imdbId).filter(Boolean))];
  refreshing = refreshing.then(async () => {
    // Library ids come from the request, so only well-formed ones reach Scrob.
    await findImdbIds([...new Set([...ids, ...library.filter((id) => /^(tmdb|tvdb):\d+$/.test(id))])], lookUp);
    await loadShows(listedImdb());
  });
  await refreshing;
  // The library may hold a listed show under another of its ids, known to Scrob or Cinemeta.
  const inLibrary = new Set(library.flatMap((id) => [id, imdbId(id)]));
  const owned = new Set(series.filter((show) => show.ids.some((id) => inLibrary.has(id))).map(({ id }) => imdbId(id)));
  return listedImdb().map((id) => shows.get(id)?.value).filter((show) => show?.videos?.length && !owned.has(show.id)
    && ![show.id, `tmdb:${show.moviedb_id}`, `tvdb:${show.tvdb_id}`].some((id) => inLibrary.has(id)));
}
