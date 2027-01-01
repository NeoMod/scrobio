# Scrobio

Shows your [Scrob](https://github.com/ellite/scrob) watchlist and personal lists as catalogs in Stremio, either through [AIOMetadata](https://github.com/cedya77/aiometadata) or as a plain Stremio addon.

Unofficial companion, not affiliated with Scrob, Stremio or AIOMetadata.

- **Stays in sync.** Add a title to a list in Scrob and it appears in Stremio.
- **Read-only.** It only sends GET requests to Scrob.
- **Several users.** One container serves up to nine Scrob users, each with a private URL.
- **You choose what gets mixed.** Each user can [keep lists out of the My Lists row](#leave-lists-out-of-my-lists).
- **Survives Scrob restarts.** The last good copy is served while Scrob is down.
- **Calendar.** An optional second addon shows [episodes of your listed series in Stremio's calendar](#show-your-lists-in-the-stremio-calendar-optional).
- **Small.** Two short scripts, no npm packages, no database.

![Stremio home screen with a Watchlist row and a My Lists row from Scrob](docs/home.png)

![The My Lists row in Discover, with a menu to pick one Scrob list](docs/pick-a-list.png)

*Scrobio installed as a plain addon in Stremio Web. Titles and posters are invented for the demo.*

> **Row names:** Stremio always adds the catalog type after a row's name. Installed as a plain addon, as shown here, rows end in "- All". Through AIOMetadata they end in "- Mix", unless you choose another word with [`DISPLAY_TYPE`](#optional-settings) or change the display type in AIOMetadata.

## Install

You need Docker, a running Scrob, and an HTTPS address for Scrobio (a reverse proxy or tunnel).

1. Copy `docker-compose.yml` and `.env.example` to a folder and rename `.env.example` to `.env`.
2. Fill in `.env`:

   | Variable | What it is |
   |---|---|
   | `SCROB_URL` | Where Scrobio finds Scrob, such as `http://scrob:7330` |
   | `PUBLIC_URL` | The HTTPS address of Scrobio, such as `https://lists.example.com` |
   | `SCROB_API_KEY` | Your Scrob API key: the `api_key=` value in the webhook URLs under **Connections** |
   | `ACCESS_TOKEN` | Secret part of your URL, 16+ characters: `openssl rand -hex 24` |

3. If Scrob or your proxy runs in Docker, join its network: see the commented lines in `docker-compose.yml`.
4. Run `docker compose up -d` and point your proxy at port 7010.
5. Open `https://lists.example.com/<ACCESS_TOKEN>/manifest.json`. You should see the names of your lists.

## Use it with AIOMetadata (recommended)

1. Go to **Catalogs > Import > From URL** and enter `https://lists.example.com/<ACCESS_TOKEN>/aiometadata.json`.
2. Choose **Replace**. It puts the Scrob rows first and keeps your other catalogs.
3. Save, then reinstall AIOMetadata in Stremio.

You get two rows: **Watchlist**, and **My Lists** with a menu in Discover to pick one list. AIOMetadata's "hide watched" and "hide unreleased" filters are off for these rows, so they don't remove titles you listed yourself.

If AIOMetadata reaches Scrobio at a private address, add that host to its `OUTBOUND_ALLOWED_PRIVATE_HOSTS`.

## Use it without AIOMetadata

Install `https://lists.example.com/<ACCESS_TOKEN>/manifest.json` as an addon. You get the two rows above plus one row per list. Titles Scrob knows only by TMDB or TVDB id need a metadata addon that understands those ids.

## Show your lists in the Stremio calendar (optional)

Stremio's calendar only follows series in your library, so shows that are only on a Scrob list don't appear in it. **Scrob Calendar** is a second, separate addon that adds them. It comes with Scrobio 1.1.0 and later, needs no extra settings, and works with or without AIOMetadata.

1. If you already run Scrobio, update it: `docker compose pull && docker compose up -d`.
2. In Stremio, install `https://lists.example.com/<ACCESS_TOKEN>/calendar/manifest.json` as an addon. Keep your list addon or AIOMetadata as it is.
3. Make sure your Stremio library has at least one series. Without one, Stremio doesn't ask addons for calendar entries.
4. Open the calendar. The first load can be slow while Scrob looks up missing IMDb ids; if it looks empty, open it again after a minute.

Good to know:

- **Which shows:** the series on your Watchlist and in My Lists. Lists in `MY_LISTS_EXCLUDE` are left out here too.
- **Duplicates:** shows already in your library are left out, because Stremio lists them itself. One can still appear twice if its library id can't be matched, or if your library is so large that Stremio doesn't send that id: it sends each addon at most 100.
- **Missing show?** If it's in your library under a TMDB or TVDB id, its episodes must come from a metadata addon with calendar support, such as AIOMetadata. Without one, remove the show from your library and Scrob Calendar will list it again, as long as it's on one of your Scrob lists.
- **Episode dates** come from Cinemeta, Stremio's own metadata addon, and are refreshed every 3 hours. Shows without an IMDb id don't appear.
- **Several users:** each person installs the link with their own token.
- **To remove it,** uninstall Scrob Calendar in Stremio. Your lists are not affected.

## What updates by itself

| Change in Scrob | What to do |
|---|---|
| Title added or removed | Nothing. It takes about 5 minutes, or 20 through AIOMetadata |
| List created, renamed or deleted | Import again in AIOMetadata, then reinstall the addon in Stremio |

Seasons and episodes in a list appear as their show.

## Leave lists out of My Lists

The My Lists row mixes all your lists except the Watchlist. To keep some out, such as long lists of titles you have already watched, name them in `.env`, separated by commas, and run `docker compose up -d`:

```bash
MY_LISTS_EXCLUDE=Watched Movies,Watched Shows
```

Excluded lists stay in the row's Discover menu and, in the plain addon, keep their own rows.

- **Each user has their own setting.** `MY_LISTS_EXCLUDE` applies only to the first user. Use `MY_LISTS_EXCLUDE_2` for the second, and so on up to `_9`.
- **Names must match in full.** Upper and lower case don't matter. If you rename a list in Scrob, update the setting too.
- **Names containing a comma don't work.** The comma always separates names, and quotes or backslashes don't change that: `Crime, Drama` is read as two lists, `Crime` and `Drama`. To exclude such a list, rename it in Scrob without the comma.

## Several users

Set `SCROB_API_KEY_2` and `ACCESS_TOKEN_2` for the second user. To leave lists out of their My Lists row, set `MY_LISTS_EXCLUDE_2`. For more users, add the same variables ending in `_3` to `_9` to both `.env` and `docker-compose.yml`. Each token opens only that user's lists. Keep the numbers stable: they are part of the catalog ids.

Users can share one AIOMetadata configuration. Tag each person's two rows with their own tag and everything else with a common one, then have each person install a link limited to their tags. AIOMetadata's plain install link ignores tags and shows everyone's rows.

## Optional settings

| Variable | Default | |
|---|---|---|
| `DISPLAY_TYPE` | `mix` | The word Stremio shows after the row name: "My Lists - Mix". Stremio always shows one |
| `CACHE_SECONDS` | `300` | How long lists are kept before Scrob is asked again |
| `MY_LISTS_EXCLUDE` | | Lists to [leave out of the My Lists row](#leave-lists-out-of-my-lists) and the calendar, separated by commas. First user only; `MY_LISTS_EXCLUDE_2` to `_9` for the others |
| `PORT` | `7010` | Port inside the container |

## Security

- **Access:** each user's lists are available only through a URL containing their `ACCESS_TOKEN`. Anyone with that URL can view the lists, so treat it like a password and serve it over HTTPS.
- **Permissions:** Scrobio never writes to Scrob, and the Scrob API key is never included in a response.
- **Outside services:** the list addon only contacts Scrob. If you use the calendar addon, Scrobio also sends the IMDb ids of the listed shows to Cinemeta, without names, tokens or list names.
- **Container:** it runs as a non-root user. The provided compose file also makes the filesystem read-only and drops all Linux capabilities.
- **Replacing a token:** set a new `ACCESS_TOKEN`, run `docker compose up -d`, then import again in AIOMetadata or reinstall the addon. The old URL stops working immediately.

## Contributing

Bug reports, ideas and pull requests are welcome. Please [open an issue](https://github.com/NeoMod/scrobio/issues/new/choose) before starting on a larger change, and remove tokens and API keys from logs and screenshots.

Scrobio is two files with no dependencies: `bridge.mjs` serves the lists and `calendar.mjs` the optional calendar addon. With Node.js 22 or later:

```bash
git clone https://github.com/NeoMod/scrobio.git
cd scrobio
npm test
```

The tests use simulated Scrob and Cinemeta servers, so you don't need a running instance. Contributions are accepted under the project's license.

Thanks to [@moedesux](https://github.com/moedesux), who contributed the `MY_LISTS_EXCLUDE` setting ([#1](https://github.com/NeoMod/scrobio/pull/1)).

## License

Copyright (C) 2026 NeoMod and Scrobio contributors.

[AGPL-3.0](LICENSE). You can use, change and share Scrobio. If you distribute a modified version, or let others use one over a network, you must offer them its source under the same license.
