# AniCrunch

A fast, full-stack anime & manga discovery platform with an integrated OP/ED music lounge, daily trivia arena, watchlists, tier lists, and resilient upstream API fallbacks.

**Live site:** https://anicrunch.page/  
**Repository:** https://github.com/mushtak7/anicrunch

---

## Features

### Discovery & Catalog
- **Home & Hero Spotlight** — rotating featured anime carousel, trending rail, airing-today schedule slice, popularity rankings, and curated recommendations.
- **Anime & Manga Catalogs** — dedicated browsing, genre/sort filtering, pagination, and live search across anime and manga.
- **Dynamic Detail Pages** — `/anime/:id` (`anime.html`) with synopsis, ratings, trailers, characters/extras, and watchlist controls.
- **Schedule, Recent Episodes & Recommendations** — airing calendar, recent releases, and tailored picks.
- **Vibe Mixer** — mood-based anime discovery.

### Music Lounge & Streaming Engine
- **4-Tier Zero-Key OP/ED Resolver** — automatically serves playable tracks even when an upstream provider goes down:
  1. `api.animethemes.moe` (primary — creditless video + separate audio)
  2. `themes.moe` → `v.animethemes.moe` (TV-size creditless `.webm` mirrors per MAL ID, deduplicated variants)
  3. `openings.moe` (secondary catalog of 2,900+ OP/ED entries matched by title)
  4. iTunes 30-second previews (filtered against karaoke, covers, music box, lullaby, 8-bit, and lo-fi tracks)
- **Persistent Floating Player** — continuous audio playback across pages, creditless video toggle, queue management, favorites (`localStorage`), ambient rain/vinyl soundscapes, and radio mode with live AniList artwork.
- **Safe Range-Streaming Proxies** — `/api/media` and `/api/stream` enforce a strict host whitelist, validate redirects, forward HTTP `Range` headers (`206 Partial Content`), and clean up upstream sockets on client disconnect.

### Accounts, Watchlist & Trivia Arena
- **Authentication & Profiles** — signup/login (`bcryptjs` + PostgreSQL-backed `express-session` store), persistent sessions, and customizable profile settings.
- **Synced Watchlist** — add, update status/progress/score, and remove titles in PostgreSQL.
- **Daily Trivia Quiz & Leaderboard** — daily anime quiz submission wrapped in a DB transaction with duplicate prevention and global leaderboard rankings.
- **Tier Lists, Reviews & History** — interactive tier list builder, reviews page, and browsing history.

### Resilience, PWA & SEO
- **Upstream Circuit Breakers** — server-side and client-side circuit breakers automatically route Jikan outages/timeouts to AniList GraphQL (`lib/anilist.js`) and AnimeThemes `503`s to `themes.moe`, `openings.moe`, and iTunes.
- **Bounded Caching & Request Deduplication** — in-memory TTL caches (with size bounds), rate-limited Jikan slot queue, and per-request timeouts (`lib/upstream.js`).
- **Progressive Web App (PWA)** — installable `manifest.json` and Service Worker (`public/sw.js`) with network-first HTML navigation and stale-while-revalidate static assets.
- **SEO Ready** — dynamic `/sitemap.xml`, `robots.txt`, and Google Search Console verification.

---

## Architecture

```mermaid
flowchart LR
  Browser["Browser (PWA + Vanilla JS)"] --> Vercel["Vercel Static Frontend (anicrunch.page)"]
  Vercel -->|"/api/* rewrite"| Render["Render Express Server (server.js)"]
  Render --> PG[("PostgreSQL (users, sessions, watchlist, quiz)")]
  Render --> Jikan["Jikan API v4"]
  Jikan -.->|"circuit breaker fallback"| AniList["AniList GraphQL (lib/anilist.js)"]
  Render --> AT["AnimeThemes API"]
  AT -.->|"fallback"| TM["themes.moe -> v.animethemes.moe"]
  TM -.->|"fallback"| OM["openings.moe"]
  OM -.->|"fallback"| iTunes["iTunes Search API"]
```

---

## Pages

| Page | File | Purpose |
| :--- | :--- | :--- |
| Home | `public/index.html` | Hero spotlight, trending, airing today, rankings |
| Anime Catalog | `public/catalog.html` | Filterable, sortable anime directory |
| Anime Details | `public/anime.html` (`/anime/*`) | Full series details, extras, trailers |
| Manga | `public/manga.html` | Manga discovery, filtering, and search |
| Music Lounge | `public/music.html` | OP/ED browser, theme drawer, vibe stations, radio |
| Vibe Mixer | `public/vibe-mixer.html` | Mood-based recommendations |
| Trivia Arena | `public/quiz.html` | Daily anime quiz and leaderboard |
| Tier Lists | `public/tier-list.html` | Interactive anime ranking tier list |
| Schedule | `public/schedule.html` | Weekly airing schedule |
| Recent Episodes | `public/recent-episodes.html` | Latest episode releases |
| Recommendations | `public/recommendations.html` | Curated anime recommendations |
| Reviews | `public/reviews.html` | Community/featured reviews |
| Watchlist | `public/watchlist.html` | Synced personal watchlist |
| History | `public/history.html` | Recently viewed titles |
| Profile / Auth | `public/profile.html`, `public/login.html`, `public/signup.html` | Account management and authentication |

---

## API Reference

All frontend requests target same-origin `/api/*` (proxied to Render in production via `vercel.json`).

### Core & Metadata
- `GET /api/health` — backend health check
- `GET /api/jikan/*` — rate-limited, cached Jikan v4 proxy with AniList GraphQL fallback
- `GET /api/search` — unified search endpoint
- `GET /sitemap.xml` — dynamic XML sitemap

### Auth & Profile
- `POST /api/signup` — create account
- `POST /api/login` — authenticate and start session
- `POST /api/logout` — destroy session
- `GET /api/me` — current authenticated user
- `GET /api/profile` — fetch profile details
- `POST /api/profile/update` — update profile fields

### Watchlist & Trivia Arena
- `GET /api/watchlist` — list saved items
- `POST /api/watchlist/add` — add title to watchlist
- `POST /api/watchlist/update` — update status/progress/rating
- `POST /api/watchlist/remove` — remove title from watchlist
- `GET /api/quiz/today` — today's trivia questions
- `POST /api/quiz/submit` — grade and record quiz answers
- `GET /api/quiz/leaderboard` — top quiz scores

### Music & Streaming
- `GET /api/music/discovery` — trending, seasonal, classics, and vibe pools
- `GET /api/music/themes/:identifier` — resolve OP/ED tracks by MAL ID or AnimeThemes slug (4-tier fallback)
- `GET /api/music/match` — on-demand single track resolver
- `GET /api/music/search` — search anime and theme tracks across AnimeThemes, Jikan/AniList, and iTunes
- `GET /api/music/radio` — shuffled radio track pool
- `GET /api/media?u=<url>` — whitelisted range-streaming proxy for AnimeThemes / `openings.moe` video & audio
- `GET /api/stream?u=<url>` — whitelisted range-streaming proxy for iTunes preview streams
- `GET /api/music` / `POST /api/music/play` / `POST /api/music/upload` — backward-compatible local music routes

---

## Tech Stack

- **Frontend:** HTML5, CSS3, Vanilla JavaScript, Service Worker (`public/sw.js`)
- **Backend:** Node.js (`>=18`), Express 4, `express-session`, `express-rate-limit`, `bcryptjs`, `cors`, `multer`, `dotenv`
- **Database:** PostgreSQL (`pg`)
- **External APIs:** Jikan v4, AniList GraphQL, AnimeThemes, `themes.moe`, `openings.moe`, iTunes Search API
- **Hosting:** Vercel (frontend + `/api/*` proxy) & Render (Express backend + PostgreSQL)

---

## Project Structure

```text
anicrunch/
├── lib/
│   ├── anilist.js        # AniList GraphQL -> Jikan v4 fallback adapter
│   └── upstream.js       # Bounded timeout fetch helper for upstream APIs
├── public/               # Static frontend served by Vercel
│   ├── api-client.js     # Client-side API wrapper, cache & circuit breaker
│   ├── layout.js         # Shared sidebar, auth state & global music player
│   ├── script.js         # Home page logic
│   ├── style.css         # Global design system & responsive layout
│   ├── sw.js             # Service worker (bump CACHE_NAME on JS/CSS releases)
│   └── *.html            # App pages
├── tests/
│   ├── api.test.js       # Backend API, fallback & media proxy tests
│   └── frontend.test.js  # Frontend API routing & caching tests
├── .env.example          # Environment variable template
├── server.js             # Express API server & music resolver engine
├── vercel.json           # Vercel routing & /api/* proxy rules
└── package.json
```

---

## Local Development

### Prerequisites
- **Node.js** `>= 18`
- **PostgreSQL** database

### Setup

```bash
git clone https://github.com/mushtak7/anicrunch.git
cd anicrunch
npm install
cp .env.example .env
```

Fill in `.env`:

| Variable | Required | Description |
| :--- | :---: | :--- |
| `DATABASE_URL` | Yes | PostgreSQL connection string |
| `SESSION_SECRET` | Yes (prod) | Strong random secret for signing session cookies |
| `PORT` | No | Server port (defaults to `3000`) |
| `NODE_ENV` | No | `development` or `production` |
| `COOKIE_SAMESITE` | No | Optional cookie `SameSite` policy override |

Start the server:

```bash
npm run dev    # development mode (NODE_ENV=development)
# or
npm start      # production mode
```

The server serves both `/api/*` and static files from `public/` at `http://localhost:3000`.

---

## Testing

Run the built-in Node test suite (`tests/api.test.js` and `tests/frontend.test.js`):

```bash
npm test
```

The suite covers non-blocking Jikan requests, Jikan/AnimeThemes outages with `themes.moe` and iTunes fallbacks, hung-provider timeouts, `Range` streaming proxies, validated media redirects, and frontend API routing/caching rules.

---

## Deployment

- **Frontend (Vercel):** Automatically deploys from `main`. `vercel.json` serves `public/`, routes `/anime/*` to `anime.html`, sets XML headers for `/sitemap.xml`, and proxies `/api/*` to the Render backend.
- **Backend (Render):** Automatically deploys `server.js` from `main` using `npm start`. Make sure `DATABASE_URL`, `SESSION_SECRET`, and `NODE_ENV=production` are configured in Render's environment variables.
- **Cache busting:** Bump `CACHE_NAME` in `public/sw.js` whenever updating cached JS/CSS assets such as `layout.js`, `api-client.js`, or `style.css`.

---

## Contributing

1. Fork the repository
2. Create a feature branch (`git checkout -b feat/your-feature`)
3. Run `npm test` to verify changes
4. Commit and open a pull request

---

## License

This project is for educational and personal use. Anime titles, metadata, imagery, and theme audio/video belong to their respective copyright owners and upstream providers.
