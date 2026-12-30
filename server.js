require("dotenv").config();

const express = require("express");
const { fetchUpstream } = require("./lib/upstream");
const { fetchAniListFallback } = require("./lib/anilist");
const path = require("path");
const crypto = require("crypto");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const cors = require("cors");
const rateLimit = require("express-rate-limit");
const { Pool } = require("pg");
const fs = require("fs");
const multer = require("multer");

// Ensure public/music directory exists
const musicDir = path.join(__dirname, "public", "music");
if (!fs.existsSync(musicDir)) {
  fs.mkdirSync(musicDir, { recursive: true });
}

// Multer storage configuration for manual music uploads
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, musicDir);
  },
  filename: function (req, file, cb) {
    const animeTitle = req.body.animeTitle?.trim() || "Local Library";
    const songTitle = req.body.songTitle?.trim() || "Uploaded Track";
    const type = req.body.type?.trim() || "Local";
    const ext = path.extname(file.originalname).toLowerCase();
    
    // Sanitize string to remove illegal path/filename characters and path traversal segments
    const sanitize = (str) => String(str).replace(/\.\./g, "").replace(/[\\/:*?"<>|\x00-\x1f]/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
    const finalName = `[${sanitize(animeTitle) || "Local Library"}] - ${sanitize(songTitle) || "Uploaded Track"} [${sanitize(type) || "Local"}]${ext}`;
    cb(null, finalName);
  }
});
// Only allow audio file types
const allowedAudioMimeTypes = [
  'audio/mpeg', 'audio/mp3', 'audio/ogg', 'audio/wav', 'audio/webm',
  'audio/mp4', 'audio/x-m4a', 'audio/aac', 'video/webm', 'video/mp4'
];
const allowedAudioExtensions = ['.mp3', '.ogg', '.wav', '.webm', '.mp4', '.m4a', '.aac'];

const upload = multer({
  storage: storage,
  limits: { fileSize: 100 * 1024 * 1024 }, // Limit: 100MB
  fileFilter: function (req, file, cb) {
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowedAudioMimeTypes.includes(file.mimetype) || allowedAudioExtensions.includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error('Only audio files are allowed (mp3, ogg, wav, webm, mp4, m4a, aac)'), false);
    }
  }
});

const app = express();
const PORT = process.env.PORT || 3000;

/* =====================
   TRUST PROXY (RENDER)
===================== */
app.set("trust proxy", 1);

/* =====================
   BASIC MIDDLEWARE
===================== */
app.use(express.json());

// Log 404 status codes to server console for easier debugging
app.use((req, res, next) => {
  res.on("finish", () => {
    if (res.statusCode === 404) {
      console.warn(`[HTTP 404] ${req.method} ${req.originalUrl}`);
    }
  });
  next();
});

/* =====================
   CORS SETUP (Secured)
===================== */
const allowedOrigins = [
  'https://anicrunch.page',
  'https://www.anicrunch.page',
  'https://anicrunch-backend.onrender.com',
  'http://localhost:3000',
  'http://127.0.0.1:3000'
];

app.use(
  cors({
    origin: function (origin, callback) {
      // Allow requests with no origin (mobile apps, curl, server-to-server)
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true
  })
);

/* =====================
   SEO DYNAMIC SITEMAP
===================== */
app.get("/sitemap.xml", async (req, res) => {
  res.header("Content-Type", "application/xml");
  try {
    const dbAnime = await pool.query("SELECT anime_id, MAX(anime_title) as anime_title FROM watchlists GROUP BY anime_id");
    
    let xml = `<?xml version="1.0" encoding="UTF-8"?>\n`;
    xml += `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n`;
    
    // Static main paths
    const staticUrls = [
      "",
      "/catalog.html",
      "/manga.html",
      "/music.html",
      "/tier-list.html",
      "/recommendations.html",
      "/reviews.html",
      "/recent-episodes.html",
      "/schedule.html",
      "/vibe-mixer.html",
      "/quiz.html",
      "/blog/",
      "/blog/anime-better-on-rewatch.html",
      "/blog/anime-overrated-but-still-good.html",
      "/blog/how-aot-changed-anime-forever.html",
      "/blog/one-piece-2026.html",
      "/blog/underrated-anime-of-all-time.html"
    ];
    
    staticUrls.forEach(url => {
      xml += `  <url>\n`;
      xml += `    <loc>https://anicrunch.page${url}</loc>\n`;
      xml += `    <changefreq>${url === "" || url === "/schedule.html" ? "daily" : "weekly"}</changefreq>\n`;
      xml += `    <priority>${url === "" ? "1.0" : "0.8"}</priority>\n`;
      xml += `  </url>\n`;
    });

    // Dynamic anime detailed paths
    dbAnime.rows.forEach(row => {
      const title = row.anime_title || "anime";
      const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
      xml += `  <url>\n`;
      xml += `    <loc>https://anicrunch.page/anime/${row.anime_id}-${slug || 'details'}</loc>\n`;
      xml += `    <changefreq>weekly</changefreq>\n`;
      xml += `    <priority>0.7</priority>\n`;
      xml += `  </url>\n`;
    });

    xml += `</urlset>`;
    res.send(xml);
  } catch (err) {
    console.error("Sitemap generation error:", err);
    res.send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>https://anicrunch.page/</loc><changefreq>daily</changefreq><priority>1.0</priority></url>\n</urlset>`);
  }
});

/* =====================
   SEO CLEAN URL ROUTING
===================== */
app.get(["/anime/:id-:slug", "/anime/:id(\\d+)"], (req, res) => {
  res.sendFile(path.join(__dirname, "public", "anime.html"));
});

app.use(express.static(path.join(__dirname, "public")));

/* =====================
   SHARED FETCH TIMEOUT & JIKAN API PROXY WITH BOUNDED LRU CACHE
   - Single rate-limited slot scheduler (never holds queue during timeouts/backoff)
   - Bounded LRU cache supporting both array and single-object Jikan responses
   - In-flight request deduplication & sorted query keys
   - Path allowlist & safe fallback handling (never caches empty/fallback/random)
===================== */
const jikanCache = new Map();
const jikanInflight = new Map();
const JIKAN_CACHE_MAX = 400;
const JIKAN_CACHE_TTL = 30 * 60 * 1000; // 30 minutes
const JIKAN_STALE_TTL = 6 * 60 * 60 * 1000; // Serve stale data for up to 6 hours
const JIKAN_MIN_INTERVAL = 360; // ~2.7 req/sec (under Jikan's 3 req/sec limit)
const ALLOWED_JIKAN_ROOTS = new Set([
  "anime", "manga", "top", "seasons", "schedules", "reviews", "random", "genres", "characters", "recommendations"
]);

let jikanSlotChain = Promise.resolve();
let lastJikanDispatch = 0;
let jikanConsecutiveFailures = 0;
let jikanCircuitOpenUntil = 0;
const JIKAN_CIRCUIT_THRESHOLD = 2;
const JIKAN_CIRCUIT_COOLDOWN = 60 * 1000; // 60 seconds before re-probing Jikan

function isJikanCircuitOpen() {
  if (jikanConsecutiveFailures < JIKAN_CIRCUIT_THRESHOLD) return false;
  if (Date.now() > jikanCircuitOpenUntil) {
    jikanConsecutiveFailures = 0;
    return false;
  }
  return true;
}

function recordJikanFailure(err) {
  if (err && err.status && err.status >= 400 && err.status < 500 && err.status !== 429) return;
  jikanConsecutiveFailures++;
  if (jikanConsecutiveFailures >= JIKAN_CIRCUIT_THRESHOLD) {
    jikanCircuitOpenUntil = Date.now() + JIKAN_CIRCUIT_COOLDOWN;
    console.warn(`[Jikan Circuit] Open for ${JIKAN_CIRCUIT_COOLDOWN / 1000}s; routing traffic to AniList fallback.`);
  }
}

function recordJikanSuccess() {
  jikanConsecutiveFailures = 0;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal
    });
  } finally {
    clearTimeout(timeout);
  }
}

function acquireJikanSlot() {
  const ticket = jikanSlotChain.catch(() => {}).then(async () => {
    const wait = Math.max(0, JIKAN_MIN_INTERVAL - (Date.now() - lastJikanDispatch));
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    lastJikanDispatch = Date.now();
  });
  jikanSlotChain = ticket;
  return ticket;
}

function getJikanCache(key) {
  const entry = jikanCache.get(key);
  if (!entry) return null;
  // Refresh insertion order (LRU)
  jikanCache.delete(key);
  jikanCache.set(key, entry);
  return entry;
}

function setJikanCache(key, data) {
  if (jikanCache.has(key)) jikanCache.delete(key);
  jikanCache.set(key, { data, timestamp: Date.now() });
  while (jikanCache.size > JIKAN_CACHE_MAX) {
    const oldestKey = jikanCache.keys().next().value;
    jikanCache.delete(oldestKey);
  }
}

function isCacheableJikanPayload(json, jikanPath) {
  if (!json || json.isFallback || !json.data) return false;
  if (/^random(\/|$)/i.test(jikanPath)) return false;
  if (Array.isArray(json.data)) return json.data.length > 0;
  return typeof json.data === "object" && Object.keys(json.data).length > 0;
}

function buildCanonicalQueryString(queryObj) {
  const params = new URLSearchParams();
  Object.keys(queryObj || {}).sort().forEach(key => {
    const val = queryObj[key];
    if (Array.isArray(val)) {
      val.forEach(v => params.append(key, String(v)));
    } else if (val !== undefined && val !== null) {
      params.append(key, String(val));
    }
  });
  return params.toString();
}

async function fetchJikanWithRetry(url, retries = 2) {
  if (isJikanCircuitOpen()) {
    const err = new Error("Jikan circuit breaker open");
    err.circuitOpen = true;
    throw err;
  }
  let lastError = null;
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      await acquireJikanSlot();
      const response = await fetchUpstream(url, {
        signal: AbortSignal.timeout(4000)
      });

      if (response.status === 429 || response.status === 503 || response.status === 504) {
        const retryAfter = parseInt(response.headers.get("retry-after") || "0", 10);
        const backoff = retryAfter > 0
          ? Math.min(retryAfter * 1000, 3000)
          : Math.pow(2, attempt) * 600 + Math.random() * 250;
        console.warn(`[Jikan Proxy] Status ${response.status} for ${url}, retrying in ${Math.round(backoff)}ms (${attempt + 1}/${retries})`);
        if (attempt < retries - 1) {
          await new Promise(r => setTimeout(r, backoff));
          continue;
        }
        const err = new Error(`HTTP ${response.status}`);
        err.status = response.status;
        recordJikanFailure(err);
        throw err;
      }

      if (!response.ok) {
        const err = new Error(`HTTP ${response.status}`);
        err.status = response.status;
        if (response.status >= 500) recordJikanFailure(err);
        throw err;
      }

      recordJikanSuccess();
      return await response.json();
    } catch (err) {
      lastError = err;
      if (err.status && err.status >= 400 && err.status < 500 && err.status !== 429) {
        throw err;
      }
      recordJikanFailure(err);
      if (isJikanCircuitOpen() || attempt >= retries - 1) {
        break;
      }
      await new Promise(r => setTimeout(r, 500 * (attempt + 1)));
    }
  }
  throw lastError || new Error("All retries failed");
}

function fetchJikanDedup(cacheKey, jikanUrl, jikanPath, retries = 2) {
  if (jikanInflight.has(cacheKey)) {
    return jikanInflight.get(cacheKey);
  }
  const p = fetchJikanWithRetry(jikanUrl, retries)
    .then(json => {
      if (isCacheableJikanPayload(json, jikanPath)) {
        setJikanCache(cacheKey, json);
      }
      return json;
    })
    .finally(() => {
      jikanInflight.delete(cacheKey);
    });
  jikanInflight.set(cacheKey, p);
  return p;
}

app.get("/api/jikan/*", async (req, res) => {
  const jikanPath = String(req.params[0] || "").replace(/^\/+/, "");
  const rootSegment = jikanPath.split("/")[0].toLowerCase();
  if (!jikanPath || jikanPath.includes("..") || !ALLOWED_JIKAN_ROOTS.has(rootSegment)) {
    return res.status(400).json({ error: "Invalid Jikan endpoint path", data: null });
  }

  const isRandom = rootSegment === "random";
  const queryString = buildCanonicalQueryString(req.query);
  const jikanUrl = `https://api.jikan.moe/v4/${jikanPath}${queryString ? "?" + queryString : ""}`;
  const cacheKey = jikanUrl;

  if (!isRandom) {
    const cached = getJikanCache(cacheKey);
    const now = Date.now();
    if (cached) {
      if (now - cached.timestamp < JIKAN_CACHE_TTL) {
        return res.json(cached.data);
      }
      if (now - cached.timestamp < JIKAN_STALE_TTL) {
        res.json(cached.data);
        fetchJikanDedup(cacheKey, jikanUrl, jikanPath, 2).catch(() => {});
        return;
      }
    }
  }

  try {
    const json = isRandom
      ? await fetchJikanWithRetry(jikanUrl, 2)
      : await fetchJikanDedup(cacheKey, jikanUrl, jikanPath, 2);
    return res.json(json);
  } catch (err) {
    console.warn(`[Jikan Proxy] Primary failed for ${jikanPath} (${err.message}); trying AniList fallback.`);
    if (!isRandom) {
      const stale = getJikanCache(cacheKey);
      if (stale) return res.json(stale.data);
    }
    if (err.status !== 404) {
      try {
        const aniData = await fetchAniListFallback(jikanPath, req.query);
        if (isCacheableJikanPayload(aniData, jikanPath)) {
          setJikanCache(cacheKey, aniData);
        }
        return res.json(aniData);
      } catch (aniErr) {
        if (aniErr.status === 404) {
          return res.status(404).json({ data: null, pagination: { has_next_page: false } });
        }
        console.error(`[AniList Fallback] Failed for ${jikanPath}:`, aniErr.message);
      }
    }
    const status = err.status === 404 ? 404 : 502;
    return res.status(status).json({
      data: isRandom || /^anime\/\d+$/.test(jikanPath) || /^manga\/\d+$/.test(jikanPath) ? null : [],
      pagination: { has_next_page: false },
      isFallback: true
    });
  }
});

/* =====================
   RATE LIMITING
===================== */
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 50,
  standardHeaders: true,
  legacyHeaders: false,
});

const apiLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 180,
  standardHeaders: true,
  legacyHeaders: false,
});

app.use("/api/jikan/", apiLimiter);
app.use("/api/search", apiLimiter);
app.use("/api/music/", apiLimiter);
app.use("/api/media", apiLimiter);
app.use("/api/stream", apiLimiter);

/* =====================
   DATABASE (SUPABASE)
===================== */
const pool = new Pool({
  connectionString: process.env.DATABASE_URL || "postgres://postgres:postgres@localhost:5432/anicrunch",
  ssl: process.env.DATABASE_URL ? { rejectUnauthorized: false } : false,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000
});

/* =====================
   SESSION SETUP (Zero-dep Postgres Session Store)
===================== */
class PostgresSessionStore extends session.Store {
  constructor(pgPool) {
    super();
    this.pool = pgPool;
    this.ready = false;
  }
  get(sid, cb) {
    this.pool
      .query("SELECT sess FROM sessions WHERE sid = $1 AND expire > NOW()", [sid])
      .then(res => cb(null, res.rows[0]?.sess || null))
      .catch(err => cb(err));
  }
  set(sid, sess, cb) {
    const maxAge = sess?.cookie?.maxAge || 7 * 24 * 60 * 60 * 1000;
    const expire = new Date(Date.now() + maxAge);
    this.pool
      .query(
        `INSERT INTO sessions (sid, sess, expire) VALUES ($1, $2::jsonb, $3)
         ON CONFLICT (sid) DO UPDATE SET sess = EXCLUDED.sess, expire = EXCLUDED.expire`,
        [sid, JSON.stringify(sess), expire]
      )
      .then(() => cb && cb(null))
      .catch(err => cb && cb(err));
  }
  destroy(sid, cb) {
    this.pool
      .query("DELETE FROM sessions WHERE sid = $1", [sid])
      .then(() => cb && cb(null))
      .catch(err => cb && cb(err));
  }
  touch(sid, sess, cb) {
    const maxAge = sess?.cookie?.maxAge || 7 * 24 * 60 * 60 * 1000;
    const expire = new Date(Date.now() + maxAge);
    this.pool
      .query("UPDATE sessions SET expire = $2 WHERE sid = $1", [sid, expire])
      .then(() => cb && cb(null))
      .catch(err => cb && cb(err));
  }
}

const isProd = process.env.NODE_ENV === "production";
if (isProd && !process.env.SESSION_SECRET) {
  console.warn("[SECURITY] SESSION_SECRET env var is missing! Using random ephemeral secret (sessions will reset on restart).");
}
const sessionSecret = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");
const cookieSameSite = process.env.COOKIE_SAMESITE || "lax";
const sessionCookieOptions = {
  httpOnly: true,
  secure: isProd,
  sameSite: cookieSameSite,
  maxAge: 7 * 24 * 60 * 60 * 1000 // 7 days
};

const sessionStore = new PostgresSessionStore(pool);
app.use(
  session({
    name: "anicrunch.sid",
    store: sessionStore,
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: sessionCookieOptions
  })
);

// Periodically purge expired DB sessions
setInterval(() => {
  pool.query("DELETE FROM sessions WHERE expire <= NOW()").catch(() => {});
}, 60 * 60 * 1000).unref();

/* =====================
   DATABASE INIT (AUTO-MIGRATION)
===================== */
async function initDB() {
  try {
    // Create persistent sessions table
    await pool.query(`
      CREATE TABLE IF NOT EXISTS sessions (
        sid VARCHAR(255) PRIMARY KEY,
        sess JSONB NOT NULL,
        expire TIMESTAMPTZ NOT NULL
      );
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS sessions_expire_idx ON sessions (expire);`);

    // Create users table if not exists
    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        username VARCHAR(50) UNIQUE NOT NULL,
        password VARCHAR(255) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // Create watchlists table if not exists
    await pool.query(`
      CREATE TABLE IF NOT EXISTS watchlists (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        anime_id INTEGER NOT NULL,
        status VARCHAR(50) DEFAULT 'plan',
        progress INTEGER DEFAULT 0,
        score INTEGER DEFAULT NULL,
        genres TEXT DEFAULT '',
        anime_title TEXT DEFAULT ''
      );
    `);

    // Ensure UNIQUE constraint on (user_id, anime_id) without aborting remaining migrations
    try {
      await pool.query(`
        DELETE FROM watchlists a USING watchlists b
        WHERE a.id < b.id AND a.user_id = b.user_id AND a.anime_id = b.anime_id;
      `);
      await pool.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = 'watchlists_user_anime_unique'
          ) THEN
            ALTER TABLE watchlists ADD CONSTRAINT watchlists_user_anime_unique UNIQUE (user_id, anime_id);
          END IF;
        END $$;
      `);
    } catch (constraintErr) {
      console.warn("Watchlist unique constraint check warning:", constraintErr.message);
    }

    // Add missing columns to watchlists table
    await pool.query(`
      ALTER TABLE watchlists 
      ADD COLUMN IF NOT EXISTS status VARCHAR(50) DEFAULT 'plan',
      ADD COLUMN IF NOT EXISTS progress INTEGER DEFAULT 0,
      ADD COLUMN IF NOT EXISTS score INTEGER DEFAULT NULL,
      ADD COLUMN IF NOT EXISTS genres TEXT DEFAULT '',
      ADD COLUMN IF NOT EXISTS anime_title TEXT DEFAULT '',
      ADD COLUMN IF NOT EXISTS image_url TEXT DEFAULT '';
    `);
    
    // Add missing columns to users table
    await pool.query(`
      ALTER TABLE users 
      ADD COLUMN IF NOT EXISTS avatar_url TEXT DEFAULT '',
      ADD COLUMN IF NOT EXISTS bio TEXT DEFAULT '';
    `);

    // Create quizzes table
    await pool.query(`
      CREATE TABLE IF NOT EXISTS quizzes (
        id SERIAL PRIMARY KEY,
        question TEXT NOT NULL,
        options TEXT[] NOT NULL,
        correct_option_index INTEGER NOT NULL,
        difficulty VARCHAR(20) DEFAULT 'medium'
      );
    `);

    // Create user_quiz_stats table
    await pool.query(`
      CREATE TABLE IF NOT EXISTS user_quiz_stats (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        points INTEGER DEFAULT 0,
        last_played DATE DEFAULT NULL
      );
    `);

    // Create user_quiz_history table
    await pool.query(`
      CREATE TABLE IF NOT EXISTS user_quiz_history (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        played_date DATE NOT NULL,
        score INTEGER NOT NULL,
        UNIQUE(user_id, played_date)
      );
    `);

    // Create music_tracks table for Supabase persistent storage
    await pool.query(`
      CREATE TABLE IF NOT EXISTS music_tracks (
        id SERIAL PRIMARY KEY,
        anime VARCHAR(255) NOT NULL,
        title VARCHAR(255) NOT NULL,
        type VARCHAR(50) NOT NULL,
        url TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    
    // Add plays column to music_tracks if not exists for popular & trending tracking
    await pool.query(`
      ALTER TABLE music_tracks 
      ADD COLUMN IF NOT EXISTS plays INTEGER DEFAULT 0;
    `);
    
    console.log("Database schema verified/updated");

    // Auto-seed quiz table if empty or has fewer questions than our curated list
    const checkQuiz = await pool.query("SELECT COUNT(*) FROM quizzes");
    console.log(`Quizzes table check: current count is ${checkQuiz.rows[0].count}`);
    
    console.log("Syncing trivia quizzes pool...");
    const sampleQuizzes = [
      {
        question: "Who is the main protagonist of 'One Piece'?",
        options: ["Roronoa Zoro", "Monkey D. Luffy", "Vinsmoke Sanji", "Portgas D. Ace"],
        correct_option_index: 1
      },
      {
        question: "In 'Naruto', what is the name of the nine-tailed fox sealed inside Naruto?",
        options: ["Gyuki", "Shukaku", "Kurama", "Matatabi"],
        correct_option_index: 2
      },
      {
        question: "Which anime features a notebook that can kill anyone whose name is written in it?",
        options: ["Bleach", "Death Note", "Code Geass", "Attack on Titan"],
        correct_option_index: 1
      },
      {
        question: "What is the name of the giant wall protecting humanity in 'Attack on Titan'?",
        options: ["Wall Maria", "Wall Sina", "Wall Rose", "All of the above"],
        correct_option_index: 3
      },
      {
        question: "In 'Fullmetal Alchemist', what is the ultimate goal of the Elric brothers?",
        options: ["Become State Alchemists", "Find the Philosopher's Stone", "Defeat the Homunculi", "Revive their father"],
        correct_option_index: 1
      },
      {
        question: "Who is known as the 'One Punch Man'?",
        options: ["Genos", "Mumen Rider", "Saitama", "Garou"],
        correct_option_index: 2
      },
      {
        question: "What is the name of the virtual world in the anime 'Sword Art Online'?",
        options: ["Alfheim Online", "Aincrad", "Gun Gale Online", "Underworld"],
        correct_option_index: 1
      },
      {
        question: "In 'Demon Slayer', what breath style does Tanjiro Kamado originally use?",
        options: ["Water Breathing", "Sun Breathing", "Flame Breathing", "Thunder Breathing"],
        correct_option_index: 0
      },
      {
        question: "Which anime features characters using 'Nen' as their primary power system?",
        options: ["Yu Yu Hakusho", "Hunter x Hunter", "My Hero Academia", "Jujutsu Kaisen"],
        correct_option_index: 1
      },
      {
        question: "In 'Jujutsu Kaisen', who is the King of Curses whose fingers Yuji Itadori swallows?",
        options: ["Ryomen Sukuna", "Mahito", "Suguru Geto", "Jogo"],
        correct_option_index: 0
      },
      {
        question: "What is the name of Goku's signature energy blast in 'Dragon Ball'?",
        options: ["Spirit Bomb", "Kamehameha", "Special Beam Cannon", "Galick Gun"],
        correct_option_index: 1
      },
      {
        question: "In 'My Hero Academia', what is All Might's Quirk named?",
        options: ["All for One", "One for All", "Explosion", "Half-Cold Half-Hot"],
        correct_option_index: 1
      },
      {
        question: "Which studio animated the movie 'Spirited Away'?",
        options: ["Studio Trigger", "Studio Ghibli", "Madhouse", "MAPPA"],
        correct_option_index: 1
      },
      {
        question: "In 'Steins;Gate', what is the name of Okabe's time machine?",
        options: ["Phone Microwave", "Time Leap Machine", "FG204", "Ibn 5100"],
        correct_option_index: 0
      },
      {
        question: "What is the primary sport played in the anime 'Haikyu!!'?",
        options: ["Basketball", "Soccer", "Volleyball", "Tennis"],
        correct_option_index: 2
      },
      {
        question: "What is the name of the main artificial human creation method in 'Evangelion'?",
        options: ["Project E", "Human Instrumentality Project", "Magi System", "Terminal Dogma"],
        correct_option_index: 1
      },
      {
        question: "In 'Cowboy Bebop', what is the name of Spike Spiegel's space spaceship?",
        options: ["Bebop", "Swordfish II", "Red Tail", "Hammer Head"],
        correct_option_index: 1
      },
      {
        question: "What power does Lelouch vi Britannia gain in 'Code Geass'?",
        options: ["Telekinesis", "Geass (Absolute Obedience)", "Invisibility", "Pyrokinesis"],
        correct_option_index: 1
      },
      {
        question: "In 'Bleach', what is the name of Ichigo Kurosaki's Zanpakuto?",
        options: ["Senbonzakura", "Zangetsu", "Hyorinmaru", "Tensa Zangetsu"],
        correct_option_index: 1
      },
      {
        question: "What is the name of the organization in 'Spy x Family' that Loid Forger works for?",
        options: ["SSS", "WISE", "Garden", "Ostania Intelligence"],
        correct_option_index: 1
      },
      {
        question: "In 'Tokyo Ghoul', what is Ken Kaneki's favorite book author?",
        options: ["Sen Takatsuki", "Osamu Dazai", "Ryunosuke Akutagawa", "Natsume Soseki"],
        correct_option_index: 0
      },
      {
        question: "What is the name of the academy in 'Kaguya-sama: Love is War'?",
        options: ["Shuchiin Academy", "Otonokizaka Academy", "UA High School", "Hyakkaou Academy"],
        correct_option_index: 0
      },
      {
        question: "In 'JoJo's Bizarre Adventure Part 3', what is Jotaro Kujo's Stand named?",
        options: ["Hermit Purple", "Star Platinum", "The World", "Silver Chariot"],
        correct_option_index: 1
      },
      {
        question: "What is the name of the protagonist in 'Cyberpunk: Edgerunners'?",
        options: ["David Martinez", "Maine", "Lucy", "Falco"],
        correct_option_index: 0
      },
      {
        question: "Which anime film directed by Makoto Shinkai features two teenagers swapping bodies?",
        options: ["Weathering with You", "Your Name", "Suzume", "5 Centimeters per Second"],
        correct_option_index: 1
      },
      {
        question: "In 'Frieren: Beyond Journey's End', who was the hero that Frieren's party accompanied?",
        options: ["Himmel", "Heiter", "Eisen", "Flamme"],
        correct_option_index: 0
      },
      {
        question: "What devil does Denji fuse with in 'Chainsaw Man'?",
        options: ["Gun Devil", "Pochita (Chainsaw Devil)", "Power (Blood Devil)", "Control Devil"],
        correct_option_index: 1
      },
      {
        question: "What is the name of Violet's occupation in 'Violet Evergarden'?",
        options: ["Auto Memory Doll", "State Letter Writer", "Librarian", "Royal Translator"],
        correct_option_index: 0
      },
      {
        question: "In 'No Game No Life', what is the name of the gaming sibling duo?",
        options: ["Sora and Shiro (Blank)", "Lelouch and Nunnally", "Edward and Alphonse", "Killua and Alluka"],
        correct_option_index: 0
      },
      {
        question: "What historical setting is 'Vinland Saga' based on?",
        options: ["Roman Empire", "Viking Age", "Sengoku Period", "French Revolution"],
        correct_option_index: 1
      },
      {
        question: "In 'Mob Psycho 100', what is Mob's real name?",
        options: ["Shigeo Kageyama", "Ritsu Kageyama", "Arataka Reigen", "Teruki Hanazawa"],
        correct_option_index: 0
      },
      {
        question: "Which game does the protagonist play in 'Yu-Gi-Oh!'?",
        options: ["Duel Monsters", "Magic the Gathering", "Vanguard", "Hearthstone"],
        correct_option_index: 0
      },
      {
        question: "In 'Fairy Tail', what kind of magic does Natsu Dragneel use?",
        options: ["Ice-Make Magic", "Fire Dragon Slayer Magic", "Celestial Spirit Magic", "Requip Magic"],
        correct_option_index: 1
      },
      {
        question: "What is the name of the main antagonist in 'Sailor Moon' Part 1?",
        options: ["Queen Beryl", "Queen Nehelenia", "Sailor Galaxia", "Mistress 9"],
        correct_option_index: 0
      },
      {
        question: "In 'Kill la Kill', what is the name of Ryuko Matoi's sentient sailor uniform?",
        options: ["Senketsu", "Junketsu", "Kamui", "Goku Uniform"],
        correct_option_index: 0
      },
      {
        question: "Which anime features a girl named Menma who returns as a ghost to reunite her friends?",
        options: ["Clannad", "Anohana: The Flower We Saw That Day", "Your Lie in April", "Angel Beats!"],
        correct_option_index: 1
      },
      {
        question: "In 'Your Lie in April', what instrument does Kaori Miyazono play?",
        options: ["Piano", "Violin", "Cello", "Flute"],
        correct_option_index: 1
      },
      {
        question: "What is the name of the main setting in 'Made in Abyss'?",
        options: ["The Abyss", "Orth", "The Great Rift", "The Depths"],
        correct_option_index: 0
      },
      {
        question: "In 'The Promised Neverland', what is the name of the orphanage the children live in?",
        options: ["Grace Field House", "Goldy Pond", "Grand Valley", "Glory Bell"],
        correct_option_index: 0
      },
      {
        question: "Which Jojo protagonist has a stand named 'Crazy Diamond'?",
        options: ["Jotaro Kujo", "Josuke Higashikata", "Giorno Giovanna", "Joseph Joestar"],
        correct_option_index: 1
      },
      {
        question: "In 'Black Clover', what is the name of the magic-less boy who wants to become the Wizard King?",
        options: ["Yuno", "Asta", "Noelle", "Yami"],
        correct_option_index: 1
      },
      {
        question: "What is the true identity of L in 'Death Note'?",
        options: ["Light Yagami", "L Lawliet", "Nate River", "Mihael Keehl"],
        correct_option_index: 1
      },
      {
        question: "In 'Re:Zero', what unique ability does Subaru Natsuki possess?",
        options: ["Return by Death", "Absolute Deflection", "Shadow Magic", "Invisibility"],
        correct_option_index: 0
      },
      {
        question: "What is the name of the high school basketball team in 'Kuroko's Basketball'?",
        options: ["Seirin", "Kaijo", "Shutoku", "Touou"],
        correct_option_index: 0
      },
      {
        question: "In 'Overlord', what is the name of the guild founded by Ainz Ooal Gown?",
        options: ["Great Tomb of Nazarick", "Ainz Ooal Gown", "Nine's Own Goal", "Pleiades"],
        correct_option_index: 1
      }
    ];

    const existingQuizRes = await pool.query("SELECT question FROM quizzes");
    const existingQuestions = new Set(existingQuizRes.rows.map(r => r.question));
    let insertedCount = 0;
    for (const q of sampleQuizzes) {
      if (!existingQuestions.has(q.question)) {
        await pool.query(
          "INSERT INTO quizzes (question, options, correct_option_index) VALUES ($1, $2, $3)",
          [q.question, q.options, q.correct_option_index]
        );
        insertedCount++;
      }
    }
    console.log(`Seeding complete! Synchronized ${insertedCount} new quizzes. Total count is now ${existingQuestions.size + insertedCount}.`);
  } catch (err) {
    console.error("Database migration error:", err);
  }
}
// Health check (does not leak internal errors or env flags)
app.get("/api/health", async (req, res) => {
  try {
    await pool.query("SELECT 1 as ok");
    res.json({ status: "ok", db: "connected" });
  } catch (err) {
    console.error("Health check DB error:", err.message);
    res.status(503).json({ status: "degraded", db: "unavailable" });
  }
});

/* =====================
   AUTH GUARD
===================== */
function requireAuth(req, res, next) {
  if (!req.session.user) {
    return res.status(401).json({ message: "Login required" });
  }
  next();
}

/* =====================
   AUTH ROUTES
===================== */
app.post("/api/signup", authLimiter, async (req, res) => {
  const username = req.body.username?.trim().toLowerCase();
  const password = req.body.password;

  if (!username || !password) {
    return res.status(400).json({ message: "Missing fields" });
  }

  // Server-side validation
  if (username.length < 3 || username.length > 30) {
    return res.status(400).json({ message: "Username must be 3-30 characters" });
  }
  if (!/^[a-z0-9_]+$/.test(username)) {
    return res.status(400).json({ message: "Username can only contain letters, numbers, and underscores" });
  }
  if (password.length < 6) {
    return res.status(400).json({ message: "Password must be at least 6 characters" });
  }
  if (password.length > 128) {
    return res.status(400).json({ message: "Password is too long" });
  }

  try {
    const hash = await bcrypt.hash(password, 10);

    const result = await pool.query(
      "INSERT INTO users (username, password) VALUES ($1, $2) RETURNING id, username",
      [username, hash]
    );

    req.session.user = {
      id: result.rows[0].id,
      username: result.rows[0].username
    };

    res.json({ user: result.rows[0].username });
  } catch (err) {
    if (err.code === "23505") { // Unique violation code
      return res.status(409).json({ message: "User already exists" });
    }
    console.error(err);
    res.status(500).json({ message: "Server error" });
  }
});

app.post("/api/login", authLimiter, async (req, res) => {
  const username = typeof req.body.username === "string" ? req.body.username.trim().toLowerCase() : "";
  const password = typeof req.body.password === "string" ? req.body.password : "";

  if (!username || !password) {
    return res.status(400).json({ message: "Username and password are required" });
  }

  try {
    const result = await pool.query(
      "SELECT id, username, password FROM users WHERE username=$1",
      [username]
    );

    if (result.rows.length === 0) {
      return res.status(401).json({ message: "Invalid credentials" });
    }

    const user = result.rows[0];
    const ok = await bcrypt.compare(password, user.password);

    if (!ok) {
      return res.status(401).json({ message: "Invalid credentials" });
    }

    req.session.user = { id: user.id, username: user.username };
    res.json({ user: user.username });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Login error" });
  }
});

app.post("/api/logout", (req, res) => {
  req.session.destroy(() => {
    res.clearCookie("anicrunch.sid", {
      httpOnly: sessionCookieOptions.httpOnly,
      secure: sessionCookieOptions.secure,
      sameSite: sessionCookieOptions.sameSite,
      path: "/"
    });
    res.json({ success: true });
  });
});

app.get("/api/me", (req, res) => {
  res.json({ user: req.session.user || null });
});

/* =====================
   WATCHLIST ROUTES
===================== */
app.get("/api/watchlist", requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT anime_id, status, progress, score, genres, anime_title, image_url FROM watchlists WHERE user_id=$1 ORDER BY id DESC",
      [req.session.user.id]
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Error fetching watchlist" });
  }
});

const VALID_WATCHLIST_STATUSES = new Set(["watching", "completed", "plan"]);

function sanitizeHttpUrl(urlStr) {
  if (typeof urlStr !== "string") return "";
  const trimmed = urlStr.trim();
  if (!trimmed) return "";
  if (trimmed.length > 2048 || !/^https?:\/\//i.test(trimmed)) return null;
  return trimmed;
}

app.post("/api/watchlist/add", requireAuth, async (req, res) => {
  const animeId = Number(req.body.animeId);
  const genres = typeof req.body.genres === "string" ? req.body.genres.slice(0, 500) : "";
  const title = typeof req.body.title === "string" ? req.body.title.trim().slice(0, 300) : "";
  const imageUrl = sanitizeHttpUrl(req.body.imageUrl || "");

  if (!Number.isInteger(animeId) || animeId <= 0) {
    return res.status(400).json({ message: "Invalid animeId" });
  }
  if (imageUrl === null) {
    return res.status(400).json({ message: "Invalid imageUrl protocol" });
  }

  try {
    await pool.query(
      `INSERT INTO watchlists (user_id, anime_id, status, progress, genres, anime_title, image_url) 
       VALUES ($1, $2, 'plan', 0, $3, $4, $5) 
       ON CONFLICT (user_id, anime_id) DO UPDATE 
       SET anime_title = CASE WHEN EXCLUDED.anime_title <> '' THEN EXCLUDED.anime_title ELSE watchlists.anime_title END,
           genres = CASE WHEN EXCLUDED.genres <> '' THEN EXCLUDED.genres ELSE watchlists.genres END,
           image_url = CASE WHEN EXCLUDED.image_url <> '' THEN EXCLUDED.image_url ELSE watchlists.image_url END`,
      [req.session.user.id, animeId, genres, title, imageUrl]
    );
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Error adding to watchlist" });
  }
});

app.post("/api/watchlist/update", requireAuth, async (req, res) => {
  const animeId = Number(req.body.animeId);
  if (!Number.isInteger(animeId) || animeId <= 0) {
    return res.status(400).json({ message: "Invalid animeId" });
  }

  let status = null;
  if (req.body.status !== undefined && req.body.status !== null) {
    if (!VALID_WATCHLIST_STATUSES.has(req.body.status)) {
      return res.status(400).json({ message: "Invalid status value" });
    }
    status = req.body.status;
  }

  let progress = null;
  if (req.body.progress !== undefined && req.body.progress !== null) {
    const p = Number(req.body.progress);
    if (!Number.isInteger(p) || p < 0 || p > 50000) {
      return res.status(400).json({ message: "Invalid progress value" });
    }
    progress = p;
  }

  let score = null;
  if (req.body.score !== undefined && req.body.score !== null) {
    const s = Number(req.body.score);
    if (!Number.isInteger(s) || s < 1 || s > 10) {
      return res.status(400).json({ message: "Invalid score value" });
    }
    score = s;
  }

  const genres = typeof req.body.genres === "string" && req.body.genres.trim() ? req.body.genres.slice(0, 500) : null;
  const title = typeof req.body.title === "string" && req.body.title.trim() ? req.body.title.trim().slice(0, 300) : null;
  let imageUrl = null;
  if (req.body.imageUrl !== undefined && req.body.imageUrl !== null && String(req.body.imageUrl).trim() !== "") {
    imageUrl = sanitizeHttpUrl(req.body.imageUrl);
    if (imageUrl === null) {
      return res.status(400).json({ message: "Invalid imageUrl protocol" });
    }
  }

  try {
    await pool.query(
      `UPDATE watchlists 
       SET status = COALESCE($3, status), 
           progress = COALESCE($4, progress),
           score = COALESCE($5, score),
           genres = COALESCE($6, genres),
           anime_title = COALESCE($7, anime_title),
           image_url = COALESCE($8, image_url)
       WHERE user_id=$1 AND anime_id=$2`,
      [req.session.user.id, animeId, status, progress, score, genres, title, imageUrl]
    );
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Error updating watchlist" });
  }
});

app.post("/api/watchlist/remove", requireAuth, async (req, res) => {
  const animeId = Number(req.body.animeId);
  if (!Number.isInteger(animeId) || animeId <= 0) {
    return res.status(400).json({ message: "Invalid animeId" });
  }

  try {
    await pool.query(
      "DELETE FROM watchlists WHERE user_id=$1 AND anime_id=$2",
      [req.session.user.id, animeId]
    );
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Error removing from watchlist" });
  }
});

/* =====================
   PROFILE ROUTES
===================== */
app.get("/api/profile", requireAuth, async (req, res) => {
  try {
    const userRes = await pool.query(
      "SELECT username, avatar_url, bio FROM users WHERE id=$1",
      [req.session.user.id]
    );
    if (userRes.rows.length === 0) return res.status(404).json({ message: "User not found" });
    
    // Get all watchlist items to calculate statistics
    const statsRes = await pool.query(
      "SELECT anime_id, status, progress, score, genres, anime_title FROM watchlists WHERE user_id=$1",
      [req.session.user.id]
    );
    
    res.json({
      user: userRes.rows[0],
      watchlist: statsRes.rows
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Error fetching profile" });
  }
});

app.post("/api/profile/update", requireAuth, async (req, res) => {
  const { avatarUrl, bio } = req.body;
  
  if (avatarUrl && !/^https?:\/\//i.test(avatarUrl)) {
    return res.status(400).json({ message: "Invalid avatar URL. Only http:// and https:// protocols are allowed." });
  }
  if (avatarUrl && avatarUrl.length > 2048) {
    return res.status(400).json({ message: "Avatar URL is too long (max 2048 characters)." });
  }
  if (bio && bio.length > 500) {
    return res.status(400).json({ message: "Bio is too long (max 500 characters)." });
  }

  try {
    await pool.query(
      "UPDATE users SET avatar_url=$1, bio=$2 WHERE id=$3",
      [avatarUrl || '', bio || '', req.session.user.id]
    );
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Error updating profile" });
  }
});

/* =====================
   QUIZ ROUTES (NEW)
===================== */
function getUtcDateString() {
  return new Date().toISOString().slice(0, 10);
}

function pickDailyQuizzes(allQuizzes) {
  const daysSinceEpoch = Math.floor(Date.now() / 86400000);
  const dailyQuestions = [];
  const totalQ = allQuizzes.length;
  for (let i = 0; i < Math.min(3, totalQ); i++) {
    const index = ((daysSinceEpoch * 3) + i) % totalQ;
    if (allQuizzes[index]) {
      dailyQuestions.push(allQuizzes[index]);
    }
  }
  return dailyQuestions;
}

app.get("/api/quiz/today", requireAuth, async (req, res) => {
  try {
    const todayUtc = getUtcDateString();
    const quizzesRes = await pool.query("SELECT id, question, options FROM quizzes ORDER BY id");
    const allQuizzes = quizzesRes.rows;

    if (allQuizzes.length === 0) {
      return res.status(404).json({ message: "No quizzes available yet." });
    }

    const dailyQuestions = pickDailyQuizzes(allQuizzes);

    // Check if user has already played today (UTC date matches countdown timer)
    const historyRes = await pool.query(
      "SELECT score FROM user_quiz_history WHERE user_id=$1 AND played_date = $2::date",
      [req.session.user.id, todayUtc]
    );
    const alreadyPlayed = historyRes.rows.length > 0;
    const score = alreadyPlayed ? historyRes.rows[0].score : 0;

    res.json({
      questions: dailyQuestions,
      alreadyPlayed,
      score
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Error loading daily quiz" });
  }
});

app.post("/api/quiz/submit", requireAuth, async (req, res) => {
  const { answers } = req.body;

  if (!Array.isArray(answers) || answers.length === 0) {
    return res.status(400).json({ message: "Invalid submission format" });
  }

  const todayUtc = getUtcDateString();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // Fetch today's valid questions and correct indices inside transaction
    const quizzesRes = await client.query("SELECT id, correct_option_index, options FROM quizzes ORDER BY id");
    const dailyQuestions = pickDailyQuizzes(quizzesRes.rows);
    const dailyMap = new Map(dailyQuestions.map(q => [Number(q.id), q]));

    // Deduplicate submitted answers and restrict to today's question IDs
    const seenIds = new Set();
    let correctCount = 0;
    const results = [];

    for (const ans of answers) {
      if (!ans || typeof ans !== "object") continue;
      const qId = Number(ans.questionId);
      if (!Number.isInteger(qId) || seenIds.has(qId) || !dailyMap.has(qId)) continue;
      seenIds.add(qId);

      const rawIdx = ans.selectedOptionIndex;
      if (rawIdx === null || rawIdx === undefined || rawIdx === "") continue;
      const selectedIdx = Number(rawIdx);
      const q = dailyMap.get(qId);
      const optionCount = Array.isArray(q.options) ? q.options.length : 4;
      if (!Number.isInteger(selectedIdx) || selectedIdx < 0 || selectedIdx >= optionCount) continue;

      const correctIdx = q.correct_option_index;
      const isCorrect = selectedIdx === correctIdx;
      if (isCorrect) correctCount++;
      results.push({
        questionId: qId,
        correct: isCorrect,
        correctOptionIndex: correctIdx
      });
    }

    // Atomically claim today's play slot first to prevent TOCTOU double-submission
    const insertHistory = await client.query(
      "INSERT INTO user_quiz_history (user_id, played_date, score) VALUES ($1, $2::date, $3) ON CONFLICT (user_id, played_date) DO NOTHING RETURNING id",
      [req.session.user.id, todayUtc, correctCount]
    );

    if (insertHistory.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(400).json({ message: "You have already completed today's quiz challenge!" });
    }

    const pointsAwarded = correctCount * 10;

    await client.query(
      `INSERT INTO user_quiz_stats (user_id, points, last_played) 
       VALUES ($1, $2, $3::date) 
       ON CONFLICT (user_id) DO UPDATE 
       SET points = user_quiz_stats.points + $2,
           last_played = $3::date`,
      [req.session.user.id, pointsAwarded, todayUtc]
    );

    await client.query("COMMIT");

    res.json({
      score: correctCount,
      pointsAwarded,
      results
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error(err);
    res.status(500).json({ message: "Error submitting answers" });
  } finally {
    client.release();
  }
});

app.get("/api/quiz/leaderboard", async (req, res) => {
  try {
    const boardRes = await pool.query(`
      SELECT u.username, u.avatar_url, COALESCE(s.points, 0) as points 
      FROM users u
      JOIN user_quiz_stats s ON u.id = s.user_id 
      ORDER BY points DESC, u.username ASC 
      LIMIT 10
    `);
    res.json(boardRes.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Error loading leaderboard" });
  }
});

/* =====================
   NEXT-GEN ANIME MUSIC RESOLVER & RANGE STREAMING ENGINE
===================== */
const https = require("https");
const http = require("http");

// Memory caches with TTL (in seconds)
const musicCache = {
  jikan: new Map(),          // TTL: 60 mins
  atSlug: new Map(),         // TTL: 24 hours
  atCatalog: new Map(),      // TTL: 12 hours
  themesMoe: new Map(),      // TTL: 12 hours
  openingsByTitle: new Map(),// TTL: 12 hours
  openingsList: null,        // TTL: 12 hours
  openingsListExpires: 0,
  itunes: new Map(),         // TTL: 24 hours
  discovery: null,           // TTL: 30 mins
  discoveryExpires: 0,
  radioPool: null,           // TTL: 15 mins
  radioExpires: 0
};

function getMemCache(map, key) {
  const item = map.get(key);
  if (item && item.expires > Date.now()) return item.data;
  if (item) map.delete(key);
  return null;
}

function setMemCache(map, key, data, ttlSeconds) {
  map.set(key, { data, expires: Date.now() + ttlSeconds * 1000 });
  if (map.size > 600) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
}

// Allowed hostname whitelist for media proxying
const ALLOWED_MEDIA_DOMAINS = [
  "animethemes.moe",
  "v.animethemes.moe",
  "a.animethemes.moe",
  "staging.animethemes.moe",
  "openings.moe",
  "audio-ssl.itunes.apple.com",
  "itunes.apple.com",
  "mzstatic.com"
];

function isDomainAllowed(urlStr) {
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_MEDIA_DOMAINS.some(d => host === d || host.endsWith("." + d));
  } catch (e) {
    return false;
  }
}

// 1. Theme String Parser
function parseThemeString(raw, type = "OP") {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  let index = "1";
  let rest = trimmed;
  const idxMatch = trimmed.match(/^(\d+):\s*(.*)$/);
  if (idxMatch) {
    index = idxMatch[1];
    rest = idxMatch[2];
  }
  
  let episodes = "";
  const epMatch = rest.match(/\((eps?\s*[\d\s\-\.,]+)\)/i);
  if (epMatch) {
    episodes = epMatch[1];
    rest = rest.replace(epMatch[0], "").trim();
  }
  
  let title = rest;
  let artist = "";
  const byMatch = rest.match(/^(.*?)\s+by\s+(.*)$/i);
  if (byMatch) {
    title = byMatch[1].trim();
    artist = byMatch[2].trim();
  }
  
  title = title.replace(/^["']|["']$/g, "").trim();
  
  return {
    index,
    title: title || trimmed,
    artist: artist || "Unknown Artist",
    episodes,
    themeType: type,
    themeLabel: `${type}${index}`
  };
}

// AnimeThemes Circuit Breaker (fails fast when api.animethemes.moe returns 503/timeouts)
let atConsecutiveFailures = 0;
let atCircuitOpenUntil = 0;
const AT_CIRCUIT_THRESHOLD = 2;
const AT_CIRCUIT_COOLDOWN = 60 * 1000; // 60 seconds before re-probing AnimeThemes

function isAnimeThemesCircuitOpen() {
  if (atConsecutiveFailures < AT_CIRCUIT_THRESHOLD) return false;
  if (Date.now() > atCircuitOpenUntil) {
    atConsecutiveFailures = 0;
    return false;
  }
  return true;
}

function recordAnimeThemesFailure(status = 0) {
  if (status >= 400 && status < 500 && status !== 429) return;
  atConsecutiveFailures++;
  if (atConsecutiveFailures === AT_CIRCUIT_THRESHOLD) {
    atCircuitOpenUntil = Date.now() + AT_CIRCUIT_COOLDOWN;
    console.warn(`[AnimeThemes Circuit] Open for ${AT_CIRCUIT_COOLDOWN / 1000}s; falling back to iTunes previews.`);
  }
}

function recordAnimeThemesSuccess() {
  atConsecutiveFailures = 0;
}

async function fetchAnimeThemes(url, headers) {
  if (isAnimeThemesCircuitOpen()) return null;
  try {
    const res = await fetchUpstream(url, { headers });
    if (!res.ok) {
      recordAnimeThemesFailure(res.status);
      return null;
    }
    recordAnimeThemesSuccess();
    return await res.json();
  } catch (err) {
    recordAnimeThemesFailure(0);
    throw err;
  }
}

// 2. AnimeThemes MAL ID -> Slug Resolver
async function getAnimeThemesSlugByMalId(malId) {
  const cached = getMemCache(musicCache.atSlug, String(malId));
  if (cached) return cached;
  if (isAnimeThemesCircuitOpen()) return null;
  
  try {
    const url = `https://api.animethemes.moe/resource?filter[site]=MyAnimeList&filter[external_id]=${malId}&include=anime`;
    const json = await fetchAnimeThemes(url, {
      "User-Agent": "AniCrunch/2.0 (Anime Music Player; contact@anicrunch.page)"
    });
    if (!json) return null;
    const resources = json.resources || [];
    for (const r of resources) {
      if (r.anime && r.anime.length > 0) {
        const slug = r.anime[0].slug;
        if (slug) {
          setMemCache(musicCache.atSlug, String(malId), slug, 86400); // 24h
          return slug;
        }
      }
    }
  } catch (err) {
    console.error(`Error resolving AnimeThemes slug for MAL ID ${malId}:`, err.message);
  }
  return null;
}

// Helper: Pick best video (1080p > 720p > 480p, prefer creditless nc=true)
function pickBestVideo(theme) {
  if (!theme || !theme.animethemeentries) return null;
  const allVideos = [];
  for (const entry of theme.animethemeentries) {
    if (entry.videos && Array.isArray(entry.videos)) {
      for (const v of entry.videos) {
        allVideos.push(v);
      }
    }
  }
  if (allVideos.length === 0) return null;
  
  allVideos.sort((a, b) => {
    const resA = a.resolution || 0;
    const resB = b.resolution || 0;
    if (resA !== resB) return resB - resA;
    // Prefer creditless
    const ncA = a.nc ? 1 : 0;
    const ncB = b.nc ? 1 : 0;
    return ncB - ncA;
  });
  
  return allVideos[0];
}

// 3. AnimeThemes Catalog Fetcher
async function getAnimeThemesBySlug(slug) {
  const cached = getMemCache(musicCache.atCatalog, slug);
  if (cached) return cached;
  if (isAnimeThemesCircuitOpen()) return null;
  
  try {
    const url = `https://api.animethemes.moe/anime/${encodeURIComponent(slug)}?include=animethemes.song.artists,animethemes.animethemeentries.videos.audio,images`;
    const json = await fetchAnimeThemes(url, {
      "User-Agent": "AniCrunch/2.0 (Anime Music Player; contact@anicrunch.page)"
    });
    if (!json) return null;
    const anime = json.anime;
    if (!anime) return null;
    
    const tracks = [];
    const themes = anime.animethemes || [];
    
    for (const theme of themes) {
      const type = theme.type; // OP or ED
      const themeLabel = theme.slug || `${type}1`; // e.g. OP1, ED2
      const song = theme.song || {};
      const artists = (song.artists || []).map(a => a.name).join(", ") || "Unknown Artist";
      const title = song.title || `${anime.name} ${themeLabel}`;
      
      const bestVid = pickBestVideo(theme);
      let audioUrl = "";
      let videoUrl = "";
      let resolution = 0;
      let isCreditless = false;
      
      if (bestVid) {
        videoUrl = bestVid.link || "";
        resolution = bestVid.resolution || 720;
        isCreditless = !!bestVid.nc;
        audioUrl = bestVid.audio?.link || bestVid.link || "";
      }
      
      if (audioUrl || videoUrl) {
        tracks.push({
          key: `at:${anime.slug}:${themeLabel}`,
          animeSlug: anime.slug,
          animeTitle: anime.name,
          title,
          artist: artists,
          themeType: type,
          themeLabel,
          audioUrl,
          videoUrl,
          resolution: resolution ? `${resolution}p` : "HD",
          isCreditless,
          source: "animethemes"
        });
      }
    }
    
    const result = {
      slug: anime.slug,
      name: anime.name,
      images: anime.images || [],
      tracks
    };
    
    setMemCache(musicCache.atCatalog, slug, result, 43200); // 12h
    return result;
  } catch (err) {
    console.error(`Error fetching AnimeThemes catalog for ${slug}:`, err.message);
  }
  return null;
}

// 3b. themes.moe Fallback Catalog (serves working v.animethemes.moe .webm URLs per MAL ID)
async function getThemesMoeByMalId(malId) {
  const key = String(malId);
  const cached = getMemCache(musicCache.themesMoe, key);
  if (cached) return cached;

  try {
    const res = await fetchUpstream(`https://themes.moe/api/themes/${encodeURIComponent(key)}`);
    if (!res.ok) return null;
    const json = await res.json();
    const anime = Array.isArray(json) ? json[0] : null;
    const rawThemes = anime?.themes || [];
    if (rawThemes.length === 0) return null;

    // Deduplicate variants like OP1v2/OP1v3, keeping the highest-priority/best-quality mirror per base label
    const byBaseLabel = new Map();
    for (const item of rawThemes) {
      const mirrorUrl = item?.mirror?.mirrorURL;
      if (!mirrorUrl || !isDomainAllowed(mirrorUrl)) continue;
      const rawLabel = (item.themeType || "OP1").trim();
      const baseLabel = rawLabel.replace(/v\d+$/i, "") || rawLabel;
      const isVariant = baseLabel !== rawLabel;
      const priority = Number(item.mirror?.priority || 0);
      const is1080 = /1080/.test(mirrorUrl);
      const isNC = /NC(BD|DVD)?/i.test(mirrorUrl);
      const score = priority * 10 + (isVariant ? 0 : 5) + (is1080 ? 3 : 0) + (isNC ? 2 : 0);

      const existing = byBaseLabel.get(baseLabel.toLowerCase());
      if (!existing || score > existing.score) {
        byBaseLabel.set(baseLabel.toLowerCase(), {
          score,
          baseLabel,
          type: baseLabel.toUpperCase().startsWith("ED") ? "ED" : "OP",
          title: (item.themeName || baseLabel).trim(),
          url: mirrorUrl,
          resolution: is1080 ? "1080p" : (/720/.test(mirrorUrl) ? "720p" : "HD"),
          isCreditless: isNC
        });
      }
    }

    const tracks = Array.from(byBaseLabel.values()).map(t => ({
      key: `tm:${key}:${t.baseLabel}`,
      malId: Number(malId),
      animeSlug: null,
      animeTitle: anime.name || "Anime Theme",
      title: t.title,
      artist: "",
      themeType: t.type,
      themeLabel: t.baseLabel,
      audioUrl: t.url,
      videoUrl: t.url,
      resolution: t.resolution,
      isCreditless: t.isCreditless,
      source: "themesmoe"
    }));

    if (tracks.length === 0) return null;
    const result = { name: anime.name || "", year: anime.year || null, season: anime.season || "", tracks };
    setMemCache(musicCache.themesMoe, key, result, 43200); // 12h
    return result;
  } catch (err) {
    console.warn(`themes.moe lookup unavailable for MAL ID ${malId}:`, err.message);
    return null;
  }
}

// 3c. openings.moe Secondary OP/ED Fallback (2,900+ entries matched by title)
function normalizeMatchTitle(str) {
  return (str || "").toLowerCase().replace(/[^a-z0-9\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/g, "");
}

async function getOpeningsMoeCatalog() {
  if (musicCache.openingsList && musicCache.openingsListExpires > Date.now()) {
    return musicCache.openingsList;
  }
  try {
    const res = await fetchUpstream("https://openings.moe/api/list.php");
    if (!res.ok) return [];
    const list = await res.json();
    if (!Array.isArray(list) || list.length === 0) return [];
    musicCache.openingsList = list;
    musicCache.openingsListExpires = Date.now() + 12 * 3600 * 1000;
    return list;
  } catch (err) {
    console.warn("openings.moe list unavailable:", err.message);
    return [];
  }
}

async function getOpeningsMoeByTitles(titles) {
  const cleanTitles = [...new Set((titles || []).map(normalizeMatchTitle).filter(t => t.length >= 3))];
  if (cleanTitles.length === 0) return [];
  const cacheKey = cleanTitles[0];
  const cached = getMemCache(musicCache.openingsByTitle, cacheKey);
  if (cached) return cached;

  const list = await getOpeningsMoeCatalog();
  if (list.length === 0) return [];

  let matches = list.filter(entry => {
    const src = normalizeMatchTitle(entry.source);
    return src && cleanTitles.includes(src);
  });
  if (matches.length === 0) {
    matches = list.filter(entry => {
      const src = normalizeMatchTitle(entry.source);
      return src.length >= 6 && cleanTitles.some(t => t.length >= 6 && (src.includes(t) || t.includes(src)));
    });
  }
  if (matches.length === 0) {
    setMemCache(musicCache.openingsByTitle, cacheKey, [], 3600);
    return [];
  }

  const sampled = matches.slice(0, 8);
  const details = await Promise.allSettled(
    sampled.map(async (entry) => {
      const res = await fetchUpstream(`https://openings.moe/api/details.php?uid=${encodeURIComponent(entry.uid)}`);
      if (!res.ok) return null;
      const json = await res.json();
      const d = json?.data;
      if (!d || !d.file) return null;
      const mimes = Array.isArray(d.mime) ? d.mime : [];
      const ext = mimes.some(m => m.includes("webm")) || mimes.length === 0 ? "webm" : "mp4";
      const pathSeg = encodeURIComponent(d.path || "video");
      const fileSeg = encodeURIComponent(d.file);
      const videoUrl = `https://openings.moe/${pathSeg}/${fileSeg}.${ext}`;
      if (!isDomainAllowed(videoUrl)) return null;
      const isED = d.type === "ED" || /^Ending/i.test(d.uid || "");
      const numMatch = (d.title || d.uid || "").match(/(\d+)/);
      const label = `${isED ? "ED" : "OP"}${numMatch ? numMatch[1] : "1"}`;
      return {
        key: `om:${d.uid || entry.uid}`,
        animeSlug: null,
        animeTitle: d.source || entry.source || "Anime Theme",
        title: d.song?.title || entry.song?.title || label,
        artist: d.song?.artist || entry.song?.artist || "",
        themeType: isED ? "ED" : "OP",
        themeLabel: label,
        audioUrl: videoUrl,
        videoUrl,
        resolution: "HD",
        isCreditless: /NC/i.test(d.file),
        source: "openingsmoe"
      };
    })
  );

  const tracks = details
    .filter(r => r.status === "fulfilled" && r.value)
    .map(r => r.value);

  if (tracks.length > 0) {
    setMemCache(musicCache.openingsByTitle, cacheKey, tracks, 43200); // 12h
  }
  return tracks;
}

// Bad-version filters shared across iTunes fallback searches
const ITUNES_BAD_TRACK_RE = /(karaoke|instrumental|cover|piano|tribute|orchestral|remix|live|soundtrack version|music box|lullaby|orgel|8-?bit|ringtone|parody|acoustic cover|lo-?fi)/i;
const ITUNES_BAD_ARTIST_RE = /(karaoke|music box|lullaby|orgel|tribute|cover|piano|8-?bit|ringtone|backing track|instrumental|soundalike|lo-?fi)/i;

// Curated OP/ED map for iTunes fallback when AnimeThemes is unavailable (e.g. HTTP 503)
// and Jikan metadata is routed through AniList (which omits OP/ED theme strings).
const CURATED_ANIME_THEMES = {
  52991: { name: "Sousou no Frieren", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "Yuusha", artist: "YOASOBI" },
    { themeType: "ED", themeLabel: "ED1", title: "Anytime Anywhere", artist: "milet" }
  ]},
  16498: { name: "Shingeki no Kyojin", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "Guren no Yumiya", artist: "Linked Horizon" },
    { themeType: "OP", themeLabel: "OP2", title: "Jiyuu no Tsubasa", artist: "Linked Horizon" },
    { themeType: "ED", themeLabel: "ED1", title: "Utsukushiki Zankoku na Sekai", artist: "Yoko Hikasa" }
  ]},
  40748: { name: "Jujutsu Kaisen", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "Kaikai Kitan", artist: "Eve" },
    { themeType: "OP", themeLabel: "OP2", title: "VIVID VICE", artist: "Who-ya Extended" },
    { themeType: "ED", themeLabel: "ED1", title: "LOST IN PARADISE", artist: "ALI" }
  ]},
  38000: { name: "Kimetsu no Yaiba", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "Gurenge", artist: "LiSA" },
    { themeType: "ED", themeLabel: "ED1", title: "from the edge", artist: "FictionJunction" }
  ]},
  44511: { name: "Chainsaw Man", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "KICK BACK", artist: "Kenshi Yonezu" },
    { themeType: "ED", themeLabel: "ED1", title: "CHAINSAW BLOOD", artist: "Vaundy" }
  ]},
  52299: { name: "Solo Leveling", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "LEveL", artist: "SawanoHiroyuki[nZk]" },
    { themeType: "ED", themeLabel: "ED1", title: "request", artist: "krage" }
  ]},
  22319: { name: "Tokyo Ghoul", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "unravel", artist: "TK from Ling tosite sigure" },
    { themeType: "ED", themeLabel: "ED1", title: "Seijatachi", artist: "People In The Box" }
  ]},
  30276: { name: "One Punch Man", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "THE HERO", artist: "JAM Project" },
    { themeType: "ED", themeLabel: "ED1", title: "Hoshi yori Saki ni Mitsukete Ageru", artist: "Hiroko Moriguchi" }
  ]},
  1535: { name: "Death Note", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "the WORLD", artist: "NIGHTMARE" },
    { themeType: "ED", themeLabel: "ED1", title: "Alumina", artist: "NIGHTMARE" }
  ]},
  5114: { name: "Fullmetal Alchemist: Brotherhood", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "again", artist: "YUI" },
    { themeType: "OP", themeLabel: "OP4", title: "Period", artist: "CHEMISTRY" },
    { themeType: "ED", themeLabel: "ED1", title: "Uso", artist: "SID" }
  ]},
  9253: { name: "Steins;Gate", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "Hacking to the Gate", artist: "Kanako Ito" },
    { themeType: "ED", themeLabel: "ED1", title: "Tokitsukasadoru Juuni no Meiyaku", artist: "Yui Sakakibara" }
  ]},
  11061: { name: "Hunter x Hunter (2011)", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "departure!", artist: "Masatoshi Ono" },
    { themeType: "ED", themeLabel: "ED1", title: "Just Awake", artist: "Fear, and Loathing in Las Vegas" }
  ]},
  21: { name: "One Piece", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "We Are!", artist: "Hiroshi Kitadani" },
    { themeType: "ED", themeLabel: "ED1", title: "memories", artist: "Maki Otsuki" }
  ]},
  20: { name: "Naruto", themes: [
    { themeType: "OP", themeLabel: "OP2", title: "Haruka Kanata", artist: "ASIAN KUNG-FU GENERATION" },
    { themeType: "OP", themeLabel: "OP4", title: "GO!!!", artist: "FLOW" },
    { themeType: "ED", themeLabel: "ED1", title: "Wind", artist: "Akeboshi" }
  ]},
  269: { name: "Bleach", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "Asterisk", artist: "ORANGE RANGE" },
    { themeType: "OP", themeLabel: "OP2", title: "D-tecnoLife", artist: "UVERworld" },
    { themeType: "ED", themeLabel: "ED1", title: "Life is Like a Boat", artist: "Rie fu" }
  ]},
  31240: { name: "Re:Zero kara Hajimeru Isekai Seikatsu", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "Redo", artist: "Konomi Suzuki" },
    { themeType: "OP", themeLabel: "OP2", title: "Paradisus-Paradoxum", artist: "MYTH & ROID" },
    { themeType: "ED", themeLabel: "ED1", title: "STYX HELIX", artist: "MYTH & ROID" }
  ]},
  35760: { name: "Darling in the FranXX", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "KISS OF DEATH", artist: "Mika Nakashima" },
    { themeType: "ED", themeLabel: "ED1", title: "Torikago", artist: "XX:me" }
  ]},
  50265: { name: "Spy x Family", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "Mixed Nuts", artist: "Official HIGE DANdism" },
    { themeType: "ED", themeLabel: "ED1", title: "Comedy", artist: "Gen Hoshino" }
  ]},
  47917: { name: "Bocchi the Rock!", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "Seishun Complex", artist: "kessoku band" },
    { themeType: "ED", themeLabel: "ED1", title: "Distortion!!", artist: "kessoku band" }
  ]},
  23273: { name: "Shigatsu wa Kimi no Uso", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "Hikaru Nara", artist: "Goose house" },
    { themeType: "ED", themeLabel: "ED1", title: "Kirameki", artist: "wacci" }
  ]},
  33352: { name: "Violet Evergarden", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "Sincerely", artist: "TRUE" },
    { themeType: "ED", themeLabel: "ED1", title: "Michishirube", artist: "Minori Chihara" }
  ]},
  28851: { name: "Koe no Katachi", themes: [
    { themeType: "ED", themeLabel: "ED1", title: "Koi wo Shita no wa", artist: "aiko" }
  ]},
  9989: { name: "Anohana", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "Aoi Shiori", artist: "Galileo Galilei" },
    { themeType: "ED", themeLabel: "ED1", title: "secret base", artist: "Ai Kayano" }
  ]},
  2167: { name: "Clannad", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "Mag Mell", artist: "eufonius" },
    { themeType: "ED", themeLabel: "ED1", title: "Dango Daikazoku", artist: "Chata" }
  ]},
  6547: { name: "Angel Beats!", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "My Soul, Your Beats!", artist: "Lia" },
    { themeType: "ED", themeLabel: "ED1", title: "Brave Song", artist: "Aoi Tada" }
  ]},
  42310: { name: "Cyberpunk: Edgerunners", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "This Fffire", artist: "Franz Ferdinand" },
    { themeType: "ED", themeLabel: "ED1", title: "Let You Down", artist: "Dawid Podsiadlo" },
    { themeType: "ED", themeLabel: "ED2", title: "I Really Want to Stay at Your House", artist: "Rosa Walton" }
  ]},
  13601: { name: "Psycho-Pass", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "abnormalize", artist: "Ling tosite sigure" },
    { themeType: "ED", themeLabel: "ED1", title: "Namae no Nai Kaibutsu", artist: "EGOIST" }
  ]},
  43: { name: "Ghost in the Shell", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "Making of Cyborg", artist: "Kenji Kawai" }
  ]},
  46102: { name: "Vivy: Fluorite Eye's Song", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "Sing My Pleasure", artist: "Vivy" }
  ]},
  1: { name: "Cowboy Bebop", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "Tank!", artist: "Seatbelts" },
    { themeType: "ED", themeLabel: "ED1", title: "THE REAL FOLK BLUES", artist: "Seatbelts" }
  ]},
  30: { name: "Neon Genesis Evangelion", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "A Cruel Angel's Thesis", artist: "Yoko Takahashi" },
    { themeType: "ED", themeLabel: "ED1", title: "Fly Me to the Moon", artist: "CLAIRE" }
  ]},
  1575: { name: "Code Geass", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "COLORS", artist: "FLOW" },
    { themeType: "ED", themeLabel: "ED1", title: "Yuukyou Seishunka", artist: "ALI PROJECT" }
  ]},
  2001: { name: "Tengen Toppa Gurren Lagann", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "Sorairo Days", artist: "Shoko Nakagawa" },
    { themeType: "ED", themeLabel: "ED1", title: "Underground", artist: "HIGH VOLTAGE" }
  ]},
  31964: { name: "Boku no Hero Academia", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "THE DAY", artist: "Porno Graffitti" },
    { themeType: "OP", themeLabel: "OP2", title: "Peace Sign", artist: "Kenshi Yonezu" },
    { themeType: "ED", themeLabel: "ED1", title: "HEROES", artist: "Brian the Sun" }
  ]},
  20507: { name: "Noragami", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "Goya no Machiawase", artist: "Hello Sleepwalkers" },
    { themeType: "ED", themeLabel: "ED1", title: "Heart Realize", artist: "Tia" }
  ]},
  34572: { name: "Black Clover", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "Haruka Mirai", artist: "Kankaku Piero" },
    { themeType: "OP", themeLabel: "OP3", title: "Black Rover", artist: "Vickeblanka" },
    { themeType: "OP", themeLabel: "OP10", title: "Black Catcher", artist: "Vickeblanka" }
  ]},
  205: { name: "Samurai Champloo", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "battlecry", artist: "Nujabes" },
    { themeType: "ED", themeLabel: "ED1", title: "Shiki no Uta", artist: "MINMI" }
  ]},
  34798: { name: "Yuru Camp", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "SHINY DAYS", artist: "Asaka" },
    { themeType: "ED", themeLabel: "ED1", title: "Fuyu Biyori", artist: "Eri Sasaki" }
  ]},
  50346: { name: "Yofukashi no Uta", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "Daten", artist: "Creepy Nuts" },
    { themeType: "ED", themeLabel: "ED1", title: "Yofukashi no Uta", artist: "Creepy Nuts" }
  ]},
  11757: { name: "Sword Art Online", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "crossing field", artist: "LiSA" },
    { themeType: "ED", themeLabel: "ED1", title: "Yume Sekai", artist: "Haruka Tomatsu" }
  ]},
  19815: { name: "No Game No Life", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "This game", artist: "Konomi Suzuki" },
    { themeType: "ED", themeLabel: "ED1", title: "Oracion", artist: "Ai Kayano" }
  ]},
  32182: { name: "Mob Psycho 100", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "99", artist: "MOB CHOIR" },
    { themeType: "ED", themeLabel: "ED1", title: "Refrain Boy", artist: "ALL OFF" }
  ]},
  32281: { name: "Kimi no Na wa.", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "Zenzenzense", artist: "RADWIMPS" },
    { themeType: "ED", themeLabel: "ED1", title: "Sparkle", artist: "RADWIMPS" }
  ]},
  52034: { name: "Oshi no Ko", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "Idol", artist: "YOASOBI" },
    { themeType: "ED", themeLabel: "ED1", title: "Mephisto", artist: "QUEEN BEE" }
  ]},
  37999: { name: "Kaguya-sama wa Kokurasetai", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "Love Dramatic", artist: "Masayuki Suzuki" },
    { themeType: "ED", themeLabel: "ED1", title: "Sentimental Crisis", artist: "halca" }
  ]},
  37521: { name: "Vinland Saga", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "MUKANJYO", artist: "Survive Said The Prophet" },
    { themeType: "ED", themeLabel: "ED1", title: "Torches", artist: "Aimer" }
  ]},
  57334: { name: "Dandadan", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "Otonoke", artist: "Creepy Nuts" },
    { themeType: "ED", themeLabel: "ED1", title: "TAIDADA", artist: "ZUTOMAYO" }
  ]},
  20583: { name: "Haikyu!!", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "Imagination", artist: "SPYAIR" },
    { themeType: "ED", themeLabel: "ED1", title: "Tenchi Gaeshi", artist: "NICO Touches the Walls" }
  ]},
  38691: { name: "Dr. Stone", themes: [
    { themeType: "OP", themeLabel: "OP1", title: "Good Morning World!", artist: "BURNOUT SYNDROMES" },
    { themeType: "ED", themeLabel: "ED1", title: "LIFE", artist: "Rude-alpha" }
  ]}
};

// 4. iTunes Search Fallback
async function searchItunesTrack(songTitle, artistName = "") {
  const cleanTitle = (songTitle || "").replace(/[^\w\s\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/gi, " ").trim();
  const cleanArtist = (artistName || "").replace(/[^\w\s\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/gi, " ").trim();
  const cacheKey = `${cleanTitle}___${cleanArtist}`.toLowerCase();
  
  const cached = getMemCache(musicCache.itunes, cacheKey);
  if (cached !== null) return cached;
  
  try {
    const term = encodeURIComponent(`${cleanTitle} ${cleanArtist}`.trim());
    const res = await fetchUpstream(`https://itunes.apple.com/search?term=${term}&media=music&entity=song&limit=10`);
    if (!res.ok) return null;
    const json = await res.json();
    const results = json.results || [];
    
    if (results.length === 0) {
      setMemCache(musicCache.itunes, cacheKey, null, 3600);
      return null;
    }
    
    let best = null;
    let highestScore = -1;
    const lowerTitle = cleanTitle.toLowerCase();
    const lowerArtist = cleanArtist.toLowerCase();
    const primaryArtistToken = lowerArtist.split(/\s+/).find(t => t.length >= 3) || "";
    
    for (const r of results) {
      if (!r.previewUrl) continue;
      let score = 0;
      const trackName = (r.trackName || "").toLowerCase();
      const artName = (r.artistName || "").toLowerCase();
      
      if (ITUNES_BAD_TRACK_RE.test(trackName) || ITUNES_BAD_ARTIST_RE.test(artName)) score -= 50;
      if (lowerTitle && trackName.includes(lowerTitle)) score += 30;
      if (lowerArtist && artName.includes(lowerArtist)) score += 40;
      else if (primaryArtistToken && artName.includes(primaryArtistToken)) score += 20;
      
      if (score > highestScore) {
        highestScore = score;
        best = r;
      }
    }
    
    if (best) {
      const match = {
        title: best.trackName,
        artist: best.artistName,
        audioUrl: best.previewUrl,
        videoUrl: "",
        artwork: best.artworkUrl100?.replace("100x100bb", "600x600bb") || best.artworkUrl100,
        duration: Math.round((best.trackTimeMillis || 30000) / 1000),
        source: "itunes",
        isCreditless: false,
        resolution: "30s Preview"
      };
      setMemCache(musicCache.itunes, cacheKey, match, 86400);
      return match;
    }
    setMemCache(musicCache.itunes, cacheKey, null, 3600);
  } catch (err) {
    console.error("iTunes search error:", err.message);
  }
  
  return null;
}

/* =====================
   SHARED RANGE STREAMING PROXY HELPER
===================== */
function proxyMediaStream(req, res, targetUrl, extraHeaders = {}, redirectDepth = 0, clientRedirect = false) {
  if (redirectDepth > 4) {
    if (!res.headersSent) res.status(502).send("Too many redirects");
    return;
  }
  if (!isDomainAllowed(targetUrl)) {
    if (!res.headersSent) res.status(403).send("Host not allowed by media proxy");
    return;
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(targetUrl);
  } catch (err) {
    if (!res.headersSent) res.status(400).send("Invalid target URL");
    return;
  }

  const options = {
    hostname: parsedUrl.hostname,
    port: parsedUrl.port || (parsedUrl.protocol === "https:" ? 443 : 80),
    path: parsedUrl.pathname + parsedUrl.search,
    method: "GET",
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 AniCrunch/2.0",
      ...extraHeaders
    }
  };

  if (req.headers.range) {
    options.headers["Range"] = req.headers.range;
  }

  const client = parsedUrl.protocol === "https:" ? https : http;
  const proxyReq = client.request(options, (proxyRes) => {
    if (proxyRes.statusCode >= 300 && proxyRes.statusCode < 400 && proxyRes.headers.location) {
      if (typeof proxyRes.resume === "function") proxyRes.resume();
      try {
        const nextUrl = new URL(proxyRes.headers.location, parsedUrl).toString();
        if (!isDomainAllowed(nextUrl)) {
          if (!res.headersSent) res.status(403).send("Redirect target not allowed");
          return;
        }
        if (clientRedirect) {
          return res.redirect(302, `/api/media?u=${encodeURIComponent(nextUrl)}`);
        }
        return proxyMediaStream(req, res, nextUrl, extraHeaders, redirectDepth + 1, false);
      } catch (e) {
        if (!res.headersSent) res.status(502).send("Invalid redirect target");
        return;
      }
    }

    const responseHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Range, Origin, X-Requested-With, Content-Type, Accept",
      "Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges",
      "Accept-Ranges": proxyRes.headers["accept-ranges"] || "bytes"
    };

    if (proxyRes.headers["content-type"]) responseHeaders["Content-Type"] = proxyRes.headers["content-type"];
    if (proxyRes.headers["content-length"]) responseHeaders["Content-Length"] = proxyRes.headers["content-length"];
    if (proxyRes.headers["content-range"]) responseHeaders["Content-Range"] = proxyRes.headers["content-range"];
    if (proxyRes.headers["cache-control"]) responseHeaders["Cache-Control"] = proxyRes.headers["cache-control"];

    res.writeHead(proxyRes.statusCode, responseHeaders);
    proxyRes.pipe(res);
  });

  if (typeof proxyReq.setTimeout === "function") {
    proxyReq.setTimeout(15000, () => {
      proxyReq.destroy(new Error("Upstream media timeout"));
    });
  }

  proxyReq.on("error", (err) => {
    console.error("Media proxy error:", err.message);
    if (!res.headersSent) {
      res.status(502).send("Bad Gateway streaming media");
    }
  });

  res.on("close", () => {
    if (!res.writableEnded) proxyReq.destroy();
  });

  proxyReq.end();
}

/* =====================
   RANGE STREAMING MEDIA PROXY (/api/media)
===================== */
app.get("/api/media", (req, res) => {
  const targetUrl = req.query.u;
  if (!targetUrl) {
    return res.status(400).send("Target URL 'u' parameter is required");
  }
  let referer = "https://animethemes.moe/";
  try {
    const host = new URL(targetUrl).hostname.toLowerCase();
    if (host === "openings.moe" || host.endsWith(".openings.moe")) {
      referer = "https://openings.moe/";
    }
  } catch (_) {}
  proxyMediaStream(req, res, targetUrl, { "Referer": referer }, 0, true);
});

/* =====================
   ITUNES PREVIEW STREAM PROXY (/api/stream)
===================== */
app.get("/api/stream", (req, res) => {
  const targetUrl = req.query.u;
  if (!targetUrl) return res.status(400).send("Target URL 'u' required");
  proxyMediaStream(req, res, targetUrl, {}, 0, false);
});

/* =====================
   THEMES CATALOG & RESOLVER ENDPOINTS
===================== */
/* =====================
   THEMES CATALOG & RESOLVER ENDPOINTS
===================== */
// 1. Get themes for an Anime by MAL ID or AnimeThemes Slug
app.get("/api/music/themes/:identifier", async (req, res) => {
  const identifier = req.params.identifier;
  const isNumeric = /^\d+$/.test(identifier);
  
  try {
    let malId = isNumeric ? Number(identifier) : null;
    let atSlug = isNumeric ? null : identifier;
    let animeData = null;
    let atCatalog = null;

    // Metadata is optional: fetch Jikan in parallel so an outage never blocks AnimeThemes playback.
    let metadataPromise = Promise.resolve(null);
    if (malId) {
      const jikanCached = getMemCache(musicCache.jikan, `anime_${malId}`);
      if (jikanCached) {
        metadataPromise = Promise.resolve(jikanCached);
      } else {
        const jikanPath = `anime/${malId}/full`;
        const jikanUrl = `https://api.jikan.moe/v4/${jikanPath}`;
        metadataPromise = fetchJikanDedup(jikanUrl, jikanUrl, jikanPath, 1)
          .catch(() => fetchAniListFallback(`anime/${malId}`, {}))
          .then(json => {
            if (json?.data) setMemCache(musicCache.jikan, `anime_${malId}`, json.data, 3600);
            return json?.data || null;
          })
          .catch(err => {
            console.warn(`Anime metadata unavailable for ${malId}:`, err.message);
            return null;
          });
      }
      atSlug = await getAnimeThemesSlugByMalId(malId);
    }

    // B. Resolve AnimeThemes Catalog
    if (atSlug) {
      atCatalog = await getAnimeThemesBySlug(atSlug);
    }

    animeData = await metadataPromise;

    // If we only have slug and no Jikan data, build fallback anime info from AnimeThemes catalog
    if (!animeData && atCatalog) {
      const art = atCatalog.images?.find(i => i.facet === 'Large Cover' || i.facet === 'Small Cover') || atCatalog.images?.[0];
      animeData = {
        title: atCatalog.name,
        title_english: atCatalog.name,
        images: { jpg: { large_image_url: art?.link || "/favicon.png", image_url: art?.link || "/favicon.png" } },
        synopsis: "",
        score: null,
        episodes: null,
        studios: [],
        genres: [],
        season: "",
        year: null
      };
    }

    // C. Parse Jikan theme strings
    const openings = animeData?.theme?.openings || [];
    const endings = animeData?.theme?.endings || [];
    const parsedJikanOPs = openings.map(s => parseThemeString(s, "OP")).filter(Boolean);
    const parsedJikanEDs = endings.map(s => parseThemeString(s, "ED")).filter(Boolean);
    const allParsedJikan = [...parsedJikanOPs, ...parsedJikanEDs];

    // D. Merge AnimeThemes full tracks with fallbacks (themes.moe -> openings.moe -> Jikan pending -> iTunes)
    const finalTracks = [];
    const atTracks = atCatalog?.tracks || [];
    const curatedForArtist = malId ? (CURATED_ANIME_THEMES[malId]?.themes || []) : [];

    const enrichTrackArtist = (trackTitle, themeLabel, existingArtist) => {
      if (existingArtist && existingArtist !== "Unknown Artist") return existingArtist;
      const lowerTitle = (trackTitle || "").toLowerCase();
      const lowerLabel = (themeLabel || "").toLowerCase();
      const jikanMatch = allParsedJikan.find(j =>
        j.themeLabel.toLowerCase() === lowerLabel ||
        (lowerTitle && (j.title.toLowerCase().includes(lowerTitle) || lowerTitle.includes(j.title.toLowerCase())))
      );
      if (jikanMatch?.artist && jikanMatch.artist !== "Unknown Artist") return jikanMatch.artist;
      const normTitle = normalizeMatchTitle(trackTitle);
      const curatedMatch = normTitle ? curatedForArtist.find(c =>
        normalizeMatchTitle(c.title) === normTitle
      ) : null;
      return curatedMatch?.artist || "";
    };

    if (atTracks.length > 0) {
      atTracks.forEach(atTrack => {
        const jikanMatch = allParsedJikan.find(j => 
          j.themeLabel.toLowerCase() === atTrack.themeLabel.toLowerCase() ||
          j.title.toLowerCase().includes(atTrack.title.toLowerCase()) ||
          atTrack.title.toLowerCase().includes(j.title.toLowerCase())
        );

        finalTracks.push({
          ...atTrack,
          malId: malId || null,
          animeSlug: atSlug,
          animeTitle: animeData?.title || atTrack.animeTitle,
          animeEnglish: animeData?.title_english || "",
          artwork: animeData?.images?.jpg?.large_image_url || animeData?.images?.jpg?.image_url || atTrack.artwork || "/favicon.png",
          episodes: jikanMatch?.episodes || "",
          source: "animethemes"
        });
      });
    }

    // Tier 2: themes.moe (full creditless OP/ED .webm via live v.animethemes.moe CDN)
    if (finalTracks.length === 0 && malId) {
      const tmCatalog = await getThemesMoeByMalId(malId);
      if (tmCatalog && tmCatalog.tracks.length > 0) {
        if (!animeData) {
          animeData = {
            title: tmCatalog.name,
            title_english: tmCatalog.name,
            images: {},
            synopsis: "",
            score: null,
            episodes: null,
            studios: [],
            genres: [],
            season: tmCatalog.season || "",
            year: tmCatalog.year || null
          };
        }
        const artwork = animeData?.images?.jpg?.large_image_url || animeData?.images?.jpg?.image_url || "/favicon.png";
        for (const tmTrack of tmCatalog.tracks) {
          const jikanMatch = allParsedJikan.find(j => j.themeLabel.toLowerCase() === tmTrack.themeLabel.toLowerCase());
          finalTracks.push({
            ...tmTrack,
            animeTitle: animeData?.title || tmTrack.animeTitle,
            animeEnglish: animeData?.title_english || "",
            artist: enrichTrackArtist(tmTrack.title, tmTrack.themeLabel, tmTrack.artist),
            episodes: jikanMatch?.episodes || "",
            artwork
          });
        }
      }
    }

    // Tier 3: openings.moe (secondary OP/ED .webm catalog matched by anime title)
    if (finalTracks.length === 0) {
      const candidateTitles = [
        animeData?.title,
        animeData?.title_english,
        malId ? CURATED_ANIME_THEMES[malId]?.name : "",
        !isNumeric ? identifier : ""
      ].filter(Boolean);
      const omTracks = await getOpeningsMoeByTitles(candidateTitles);
      if (omTracks.length > 0) {
        const artwork = animeData?.images?.jpg?.large_image_url || animeData?.images?.jpg?.image_url || "/favicon.png";
        for (const omTrack of omTracks) {
          finalTracks.push({
            ...omTrack,
            malId: malId || null,
            animeTitle: animeData?.title || omTrack.animeTitle,
            animeEnglish: animeData?.title_english || "",
            artwork
          });
        }
      }
    }

    // Add remaining Jikan entries (if Jikan returned metadata without playable media above)
    for (const jikanTheme of allParsedJikan) {
      const alreadyHas = finalTracks.some(t => t.themeLabel.toLowerCase() === jikanTheme.themeLabel.toLowerCase());
      if (!alreadyHas) {
        finalTracks.push({
          key: `jikan:${malId}:${jikanTheme.themeLabel}`,
          malId: malId || null,
          animeSlug: atSlug,
          animeTitle: animeData?.title || "Anime Theme",
          animeEnglish: animeData?.title_english || "",
          title: jikanTheme.title,
          artist: jikanTheme.artist,
          themeType: jikanTheme.themeType,
          themeLabel: jikanTheme.themeLabel,
          episodes: jikanTheme.episodes,
          audioUrl: "",
          videoUrl: "",
          artwork: animeData?.images?.jpg?.large_image_url || animeData?.images?.jpg?.image_url || "/favicon.png",
          resolution: "30s Preview",
          isCreditless: false,
          source: "pending"
        });
      }
    }

    // Tier 4: Fallback to iTunes official 30s previews when all OP/ED catalogs returned empty
    if (finalTracks.length === 0) {
      const fallbackArtwork = animeData?.images?.jpg?.large_image_url || animeData?.images?.jpg?.image_url || "/favicon.png";
      const fallbackAnimeTitle = animeData?.title || atCatalog?.name || (malId && CURATED_ANIME_THEMES[malId]?.name) || "Anime Themes";
      const curated = malId ? CURATED_ANIME_THEMES[malId] : null;

      if (curated && curated.themes.length > 0) {
        const resolved = await Promise.allSettled(
          curated.themes.map(async (entry) => {
            const match = await searchItunesTrack(entry.title, entry.artist);
            return match ? { entry, match } : null;
          })
        );
        for (const r of resolved) {
          if (r.status === "fulfilled" && r.value) {
            const { entry, match } = r.value;
            finalTracks.push({
              key: `itunes:${malId}:${entry.themeLabel}`,
              malId,
              animeSlug: atSlug,
              animeTitle: fallbackAnimeTitle,
              animeEnglish: animeData?.title_english || "",
              title: match.title,
              artist: match.artist,
              themeType: entry.themeType,
              themeLabel: entry.themeLabel,
              episodes: "",
              audioUrl: match.audioUrl,
              videoUrl: "",
              artwork: fallbackArtwork !== "/favicon.png" ? fallbackArtwork : (match.artwork || "/favicon.png"),
              duration: match.duration,
              resolution: "30s Preview",
              isCreditless: false,
              source: "itunes"
            });
          }
        }
      }

      if (finalTracks.length === 0) {
        const searchTerm = (animeData?.title_english || animeData?.title || (isNumeric ? "" : identifier) || "").trim();
        if (searchTerm && searchTerm !== "Anime Themes") {
          const itunesMatches = await searchItunesTracks(searchTerm, 6).catch(() => []);
          itunesMatches.forEach((s, idx) => {
            finalTracks.push({
              key: `itunes:${malId || identifier}:T${idx + 1}`,
              malId: malId || null,
              animeSlug: atSlug,
              animeTitle: fallbackAnimeTitle,
              animeEnglish: animeData?.title_english || "",
              title: s.title,
              artist: s.artist,
              themeType: "OP",
              themeLabel: `Theme ${idx + 1}`,
              episodes: "",
              audioUrl: s.audioUrl,
              videoUrl: "",
              artwork: fallbackArtwork !== "/favicon.png" ? fallbackArtwork : (s.artwork || "/favicon.png"),
              duration: s.duration,
              resolution: "30s Preview",
              isCreditless: false,
              source: "itunes"
            });
          });
        }
      }
    }

    res.json({
      anime: {
        mal_id: malId,
        slug: atSlug,
        title: animeData?.title || atCatalog?.name || (malId && CURATED_ANIME_THEMES[malId]?.name) || "Anime Themes",
        title_english: animeData?.title_english || "",
        images: animeData?.images || {},
        synopsis: animeData?.synopsis || "",
        score: animeData?.score || null,
        episodes: animeData?.episodes || null,
        status: animeData?.status || "",
        genres: animeData?.genres || [],
        studios: animeData?.studios || [],
        season: animeData?.season || "",
        year: animeData?.year || null
      },
      atSlug: atSlug || null,
      tracks: finalTracks
    });
  } catch (err) {
    console.error(`Error loading themes for identifier ${identifier}:`, err);
    res.status(500).json({ message: "Error fetching anime themes", error: err.message });
  }
});

// 2. On-demand single theme matcher
app.get("/api/music/match", async (req, res) => {
  const { animeId, animeTitle, songTitle, artist, themeLabel, themeType } = req.query;
  if (!songTitle && !themeLabel) {
    return res.status(400).json({ message: "songTitle or themeLabel required" });
  }

  try {
    if (animeId) {
      const slug = await getAnimeThemesSlugByMalId(animeId);
      if (slug) {
        const catalog = await getAnimeThemesBySlug(slug);
        if (catalog && catalog.tracks.length > 0) {
          let match = null;
          if (themeLabel) {
            match = catalog.tracks.find(t => t.themeLabel.toLowerCase() === themeLabel.toLowerCase() || t.themeLabel.toLowerCase().startsWith(themeLabel.toLowerCase()));
          }
          if (!match && songTitle) {
            match = catalog.tracks.find(t => t.title.toLowerCase().includes(songTitle.toLowerCase()) || songTitle.toLowerCase().includes(t.title.toLowerCase()));
          }
          if (match) {
            return res.json({
              success: true,
              track: {
                ...match,
                animeId: Number(animeId),
                animeTitle: animeTitle || catalog.name,
                source: "animethemes"
              }
            });
          }
        }
      }

      const tmCatalog = await getThemesMoeByMalId(animeId);
      if (tmCatalog && tmCatalog.tracks.length > 0) {
        let match = null;
        if (themeLabel) {
          match = tmCatalog.tracks.find(t => t.themeLabel.toLowerCase() === themeLabel.toLowerCase() || t.themeLabel.toLowerCase().startsWith(themeLabel.toLowerCase()));
        }
        if (!match && songTitle) {
          match = tmCatalog.tracks.find(t => t.title.toLowerCase().includes(songTitle.toLowerCase()) || songTitle.toLowerCase().includes(t.title.toLowerCase()));
        }
        if (match) {
          return res.json({
            success: true,
            track: {
              ...match,
              animeId: Number(animeId),
              animeTitle: animeTitle || tmCatalog.name,
              artist: artist || match.artist
            }
          });
        }
      }
    }

    const itunesMatch = await searchItunesTrack(songTitle || themeLabel, artist || animeTitle);
    if (itunesMatch) {
      return res.json({
        success: true,
        track: {
          ...itunesMatch,
          key: `itunes:${encodeURIComponent(songTitle || themeLabel)}`,
          animeId: animeId ? Number(animeId) : null,
          animeTitle: animeTitle || "Anime Song",
          themeType: themeType || "OP",
          themeLabel: themeLabel || "Theme",
          source: "itunes"
        }
      });
    }

    res.json({ success: false, message: "No stream available" });
  } catch (err) {
    console.error("Theme match error:", err);
    res.status(500).json({ success: false, message: "Error matching song" });
  }
});

// 3. Unified Search across Anime & Songs (AnimeThemes + Jikan + iTunes)
app.get("/api/music/search", async (req, res) => {
  const query = req.query.q;
  if (!query || query.trim().length < 2) {
    return res.json({ anime: [], songs: [] });
  }

  const cleanQ = query.trim();
  const atHeaders = {
    "User-Agent": "AniCrunch/2.0 (AnimeThemes Resolver; contact@anicrunch.page)",
    "Accept": "application/json"
  };

  try {
    // 1. AnimeThemes Direct Theme Search (Finds exact OP/ED tracks)
    const atThemePromise = fetchAnimeThemes(`https://api.animethemes.moe/animetheme?q=${encodeURIComponent(cleanQ)}&include=song.artists,anime.images,animethemeentries.videos.audio&page[size]=12`, atHeaders)
      .then(j => (j?.animethemes || []).map(at => {
        const bestEntry = at.animethemeentries?.[0];
        const bestVideo = bestEntry?.videos?.[0];
        const art = at.anime?.images?.find(i => i.facet === 'Large Cover' || i.facet === 'Small Cover') || at.anime?.images?.[0];
        return {
          title: at.song?.title || at.slug || "Theme",
          artist: (at.song?.artists || []).map(a => a.name).join(", ") || "Unknown Artist",
          animeTitle: at.anime?.name || "Anime",
          animeSlug: at.anime?.slug,
          themeLabel: at.slug || at.type,
          themeType: at.type || "OP",
          audioUrl: bestVideo?.audio?.link || "",
          videoUrl: bestVideo?.link || "",
          resolution: bestVideo ? `${bestVideo.resolution}p` : "1080p",
          isCreditless: bestVideo ? Boolean(bestVideo.nc) : false,
          artwork: art ? art.link : "/favicon.png",
          source: "animethemes"
        };
      }))
      .catch(() => []);

    // 2. AnimeThemes Direct Anime Search
    const atAnimePromise = fetchAnimeThemes(`https://api.animethemes.moe/anime?q=${encodeURIComponent(cleanQ)}&include=images,resources&fields[anime]=id,name,slug,year,season&page[size]=10`, atHeaders)
      .then(j => (j?.anime || []).map(a => {
        const art = a.images?.find(i => i.facet === 'Large Cover' || i.facet === 'Small Cover') || a.images?.[0];
        const malRes = (a.resources || []).find(r => r.site === 'MyAnimeList');
        return {
          mal_id: malRes ? Number(malRes.external_id) : null,
          slug: a.slug,
          title: a.name,
          image: art ? art.link : "/favicon.png",
          year: a.year
        };
      }))
      .catch(() => []);

    // 3. Jikan Anime Search (via shared rate-limited dedup queue)
    const jikanSearchPath = "anime";
    const jikanSearchQs = buildCanonicalQueryString({ q: cleanQ, limit: 10, sfw: "true" });
    const jikanSearchUrl = `https://api.jikan.moe/v4/${jikanSearchPath}?${jikanSearchQs}`;
    const jikanPromise = fetchJikanDedup(jikanSearchUrl, jikanSearchUrl, jikanSearchPath, 1)
      .catch(() => fetchAniListFallback("anime", { q: cleanQ, limit: 10 }))
      .catch(() => ({ data: [] }))
      .then(j => (j?.data || []).map(a => ({
        mal_id: a.mal_id,
        slug: null,
        title: a.title,
        title_english: a.title_english,
        image: a.images?.jpg?.large_image_url || a.images?.jpg?.image_url,
        score: a.score,
        episodes: a.episodes,
        year: a.year
      })))
      .catch(() => []);

    // 4. iTunes Song Fallback
    const itunesPromise = searchItunesTracks(cleanQ, 6).catch(() => []);

    const [atThemes, atAnime, jikanAnime, itunesSongs] = await Promise.all([
      atThemePromise,
      atAnimePromise,
      jikanPromise,
      itunesPromise
    ]);

    // Merge & Deduplicate Anime
    const animeMap = new Map();
    [...jikanAnime, ...atAnime].forEach(item => {
      const key = (item.mal_id ? `mal:${item.mal_id}` : (item.slug ? `slug:${item.slug}` : item.title)).toLowerCase();
      if (!animeMap.has(key)) {
        animeMap.set(key, item);
      }
    });
    const anime = Array.from(animeMap.values()).slice(0, 14);

    // Merge & Deduplicate Songs
    const songMap = new Map();
    atThemes.forEach(s => {
      const key = `${s.title}___${s.artist}`.toLowerCase();
      songMap.set(key, s);
    });
    itunesSongs.forEach(s => {
      const key = `${s.title}___${s.artist}`.toLowerCase();
      if (!songMap.has(key)) {
        songMap.set(key, s);
      }
    });
    const songs = Array.from(songMap.values()).slice(0, 14);

    res.json({ anime, songs });
  } catch (err) {
    console.error("Music search error:", err);
    res.status(500).json({ anime: [], songs: [] });
  }
});

// Helper for multi-track iTunes preview search
async function searchItunesTracks(query, limit = 6) {
  if (!query || !query.trim()) return [];
  try {
    const fetchLimit = Math.min(Math.max(limit * 2, 10), 25);
    const term = encodeURIComponent(query.trim());
    const res = await fetchUpstream(`https://itunes.apple.com/search?term=${term}&media=music&entity=song&limit=${fetchLimit}`);
    if (!res.ok) return [];
    const json = await res.json();
    const results = json.results || [];
    return results
      .filter(r => r.previewUrl && !ITUNES_BAD_TRACK_RE.test(r.trackName || "") && !ITUNES_BAD_ARTIST_RE.test(r.artistName || ""))
      .slice(0, limit)
      .map(r => ({
        title: r.trackName,
        artist: r.artistName,
        animeTitle: r.collectionName || "Anime Song",
        themeLabel: "Theme",
        themeType: "OP",
        audioUrl: r.previewUrl,
        videoUrl: "",
        artwork: r.artworkUrl100?.replace("100x100bb", "600x600bb") || r.artworkUrl100,
        duration: Math.round((r.trackTimeMillis || 30000) / 1000),
        source: "itunes",
        isCreditless: false,
        resolution: "30s Preview"
      }));
  } catch (err) {
    return [];
  }
}

// 4. Radio Mode Stream Pool Generator
app.get("/api/music/radio", async (req, res) => {
  try {
    // Check in-memory radio pool
    if (musicCache.radioPool && musicCache.radioPool.length > 0 && musicCache.radioExpires > Date.now()) {
      return res.json({ tracks: musicCache.radioPool });
    }
    
    // Iconic popular anime MAL IDs for curated high-quality radio mix
    const curatedMalIds = [
      52991, // Frieren: Beyond Journey's End
      16498, // Attack on Titan
      40748, // Jujutsu Kaisen
      38000, // Demon Slayer
      22319, // Tokyo Ghoul
      30276, // One Punch Man
      31240, // Re:Zero
      35760, // Darling in the Franxx
      20507, // Noragami
      34572, // Black Clover
      11061, // Hunter x Hunter (2011)
      9253,  // Steins;Gate
      5114,  // Fullmetal Alchemist: Brotherhood
      21     // One Piece
    ];
    
    // Shuffle & take 6 and resolve in parallel
    const sampledIds = [...curatedMalIds].sort(() => 0.5 - Math.random()).slice(0, 6);
    const radioTracks = [];

    const results = await Promise.allSettled(
      sampledIds.map(async (id) => {
        const slug = await getAnimeThemesSlugByMalId(id);
        if (!slug) return [];
        const catalog = await getAnimeThemesBySlug(slug);
        if (!catalog || catalog.tracks.length === 0) return [];
        const art = catalog.images?.find(i => i.facet === "Large Cover" || i.facet === "Small Cover") || catalog.images?.[0];
        return catalog.tracks.slice(0, 2).map(t => ({
          ...t,
          malId: id,
          artwork: art?.link || "/favicon.png",
          source: "animethemes"
        }));
      })
    );

    for (const r of results) {
      if (r.status === "fulfilled" && r.value.length > 0) {
        radioTracks.push(...r.value);
      }
    }

    // Tier 2: Fallback to themes.moe (full creditless OP/ED .webm) when api.animethemes.moe returns no tracks
    if (radioTracks.length === 0) {
      const tmResults = await Promise.allSettled(
        sampledIds.map(async (id) => {
          const tmCatalog = await getThemesMoeByMalId(id);
          if (!tmCatalog || tmCatalog.tracks.length === 0) return [];
          const cachedMeta = getMemCache(musicCache.jikan, `anime_${id}`);
          let artwork = cachedMeta?.images?.jpg?.large_image_url || cachedMeta?.images?.jpg?.image_url || "";
          if (!artwork) {
            const al = await fetchAniListFallback(`anime/${id}`, {}).catch(() => null);
            if (al?.data) {
              setMemCache(musicCache.jikan, `anime_${id}`, al.data, 3600);
              artwork = al.data.images?.jpg?.large_image_url || al.data.images?.jpg?.image_url || "";
            }
          }
          const curatedThemes = CURATED_ANIME_THEMES[id]?.themes || [];
          return tmCatalog.tracks.slice(0, 2).map(t => {
            const normTitle = normalizeMatchTitle(t.title);
            const curatedMatch = normTitle ? curatedThemes.find(c => normalizeMatchTitle(c.title) === normTitle) : null;
            return {
              ...t,
              malId: id,
              artist: curatedMatch?.artist || t.artist || "",
              artwork: artwork || "/favicon.png"
            };
          });
        })
      );

      for (const r of tmResults) {
        if (r.status === "fulfilled" && r.value.length > 0) {
          radioTracks.push(...r.value);
        }
      }
    }

    // Tier 3: Fallback to curated iTunes 30s previews when both AnimeThemes and themes.moe return no tracks
    if (radioTracks.length === 0) {
      const poolEntries = Object.entries(CURATED_ANIME_THEMES)
        .filter(([, meta]) => meta.themes && meta.themes.length > 0)
        .sort(() => 0.5 - Math.random())
        .slice(0, 10)
        .map(([id, meta]) => {
          const picked = meta.themes[Math.floor(Math.random() * meta.themes.length)];
          return { malId: Number(id), animeTitle: meta.name, entry: picked };
        });

      const itunesResults = await Promise.allSettled(
        poolEntries.map(async ({ malId, animeTitle, entry }) => {
          const match = await searchItunesTrack(entry.title, entry.artist);
          if (!match) return null;
          return {
            key: `itunes:radio:${malId}:${entry.themeLabel}`,
            malId,
            animeTitle,
            title: match.title,
            artist: match.artist,
            themeType: entry.themeType,
            themeLabel: entry.themeLabel,
            audioUrl: match.audioUrl,
            videoUrl: "",
            artwork: match.artwork || "/favicon.png",
            duration: match.duration,
            resolution: "30s Preview",
            isCreditless: false,
            source: "itunes"
          };
        })
      );

      for (const r of itunesResults) {
        if (r.status === "fulfilled" && r.value) {
          radioTracks.push(r.value);
        }
      }
    }
    
    // Shuffle the final radio queue and only cache non-empty results
    const shuffled = radioTracks.sort(() => 0.5 - Math.random());
    if (shuffled.length > 0) {
      musicCache.radioPool = shuffled;
      musicCache.radioExpires = Date.now() + 15 * 60 * 1000; // 15 mins
    }
    
    res.json({ tracks: shuffled });
  } catch (err) {
    console.error("Radio generator error:", err);
    res.status(500).json({ tracks: [] });
  }
});

// 5. Seasonal & Top Anime for Music Discovery (cached 30 mins & routed via rate-limited queue)
app.get("/api/music/discovery", async (req, res) => {
  try {
    if (musicCache.discovery && musicCache.discoveryExpires > Date.now()) {
      return res.json(musicCache.discovery);
    }

    const topQs = buildCanonicalQueryString({ filter: "bypopularity", limit: 18 });
    const topUrl = `https://api.jikan.moe/v4/top/anime?${topQs}`;
    const seasonalQs = buildCanonicalQueryString({ limit: 18 });
    const seasonalUrl = `https://api.jikan.moe/v4/seasons/now?${seasonalQs}`;

    const topPromise = fetchJikanDedup(topUrl, topUrl, "top/anime", 1)
      .catch(() => fetchAniListFallback("top/anime", { filter: "bypopularity", limit: 18 }))
      .catch(() => ({ data: [] }));
    const seasonalPromise = fetchJikanDedup(seasonalUrl, seasonalUrl, "seasons/now", 1)
      .catch(() => fetchAniListFallback("seasons/now", { limit: 18 }))
      .catch(() => ({ data: [] }));

    const [topJson, seasonalJson] = await Promise.all([topPromise, seasonalPromise]);
    
    const formatAnime = (a) => ({
      mal_id: a.mal_id,
      title: a.title,
      title_english: a.title_english,
      image: a.images?.jpg?.large_image_url || a.images?.jpg?.image_url,
      score: a.score,
      episodes: a.episodes,
      status: a.status,
      season: a.season,
      year: a.year,
      studios: (a.studios || []).map(s => s.name).join(", "),
      genres: (a.genres || []).map(g => g.name)
    });
    
    let trending = (topJson.data || []).map(formatAnime);
    let seasonal = (seasonalJson.data || []).map(formatAnime);

    // Curated high-quality fallback pool if Jikan is rate-limited
    if (trending.length === 0) {
      trending = [
        { mal_id: 52991, title: "Sousou no Frieren", title_english: "Frieren: Beyond Journey's End", image: "https://cdn.myanimelist.net/images/anime/1015/138006l.jpg", score: 9.3, episodes: 28, season: "Fall", year: 2023, studios: "Madhouse", genres: ["Adventure", "Fantasy"] },
        { mal_id: 16498, title: "Shingeki no Kyojin", title_english: "Attack on Titan", image: "https://cdn.myanimelist.net/images/anime/10/47347l.jpg", score: 8.5, episodes: 25, season: "Spring", year: 2013, studios: "Wit Studio", genres: ["Action", "Drama"] },
        { mal_id: 40748, title: "Jujutsu Kaisen", title_english: "Jujutsu Kaisen", image: "https://cdn.myanimelist.net/images/anime/1171/109222l.jpg", score: 8.6, episodes: 24, season: "Fall", year: 2020, studios: "MAPPA", genres: ["Action", "Fantasy"] },
        { mal_id: 38000, title: "Kimetsu no Yaiba", title_english: "Demon Slayer: Kimetsu no Yaiba", image: "https://cdn.myanimelist.net/images/anime/1286/99889l.jpg", score: 8.5, episodes: 26, season: "Spring", year: 2019, studios: "ufotable", genres: ["Action", "Supernatural"] },
        { mal_id: 22319, title: "Tokyo Ghoul", title_english: "Tokyo Ghoul", image: "https://cdn.myanimelist.net/images/anime/1498/134443l.jpg", score: 7.8, episodes: 12, season: "Summer", year: 2014, studios: "Studio Pierrot", genres: ["Action", "Horror"] },
        { mal_id: 30276, title: "One Punch Man", title_english: "One Punch Man", image: "https://cdn.myanimelist.net/images/anime/12/76049l.jpg", score: 8.5, episodes: 12, season: "Fall", year: 2015, studios: "Madhouse", genres: ["Action", "Comedy"] },
        { mal_id: 31240, title: "Re:Zero kara Hajimeru Isekai Seikatsu", title_english: "Re:ZERO -Starting Life in Another World-", image: "https://cdn.myanimelist.net/images/anime/1522/128039l.jpg", score: 8.2, episodes: 25, season: "Spring", year: 2016, studios: "White Fox", genres: ["Drama", "Fantasy"] },
        { mal_id: 35760, title: "Darling in the FranXX", title_english: "DARLING in the FRANXX", image: "https://cdn.myanimelist.net/images/anime/1614/90408l.jpg", score: 7.2, episodes: 24, season: "Winter", year: 2018, studios: "Trigger, CloverWorks", genres: ["Action", "Sci-Fi"] },
        { mal_id: 11061, title: "Hunter x Hunter (2011)", title_english: "Hunter x Hunter", image: "https://cdn.myanimelist.net/images/anime/1337/99013l.jpg", score: 9.0, episodes: 148, season: "Fall", year: 2011, studios: "Madhouse", genres: ["Action", "Adventure"] },
        { mal_id: 9253, title: "Steins;Gate", title_english: "Steins;Gate", image: "https://cdn.myanimelist.net/images/anime/1935/127974l.jpg", score: 9.1, episodes: 24, season: "Spring", year: 2011, studios: "White Fox", genres: ["Drama", "Sci-Fi"] },
        { mal_id: 5114, title: "Fullmetal Alchemist: Brotherhood", title_english: "Fullmetal Alchemist: Brotherhood", image: "https://cdn.myanimelist.net/images/anime/1223/96541l.jpg", score: 9.1, episodes: 64, season: "Spring", year: 2009, studios: "Bones", genres: ["Action", "Adventure"] },
        { mal_id: 21, title: "One Piece", title_english: "One Piece", image: "https://cdn.myanimelist.net/images/anime/1244/138851l.jpg", score: 8.7, episodes: 1100, season: "Fall", year: 1999, studios: "Toei Animation", genres: ["Action", "Adventure"] }
      ];
    }
    
    // Curated Classics Pool
    const classics = [
      { mal_id: 9253, title: "Steins;Gate", title_english: "Steins;Gate", image: "https://cdn.myanimelist.net/images/anime/1935/127974l.jpg", score: 9.1, episodes: 24, season: "Spring", year: 2011, studios: "White Fox", genres: ["Sci-Fi", "Drama"] },
      { mal_id: 5114, title: "Fullmetal Alchemist: Brotherhood", title_english: "Fullmetal Alchemist: Brotherhood", image: "https://cdn.myanimelist.net/images/anime/1223/96541l.jpg", score: 9.1, episodes: 64, season: "Spring", year: 2009, studios: "Bones", genres: ["Action", "Adventure"] },
      { mal_id: 1535, title: "Death Note", title_english: "Death Note", image: "https://cdn.myanimelist.net/images/anime/9/9453l.jpg", score: 8.6, episodes: 37, season: "Fall", year: 2006, studios: "Madhouse", genres: ["Mystery", "Supernatural"] },
      { mal_id: 1, title: "Cowboy Bebop", title_english: "Cowboy Bebop", image: "https://cdn.myanimelist.net/images/anime/4/19644l.jpg", score: 8.7, episodes: 26, season: "Spring", year: 1998, studios: "Sunrise", genres: ["Action", "Sci-Fi"] },
      { mal_id: 30, title: "Neon Genesis Evangelion", title_english: "Neon Genesis Evangelion", image: "https://cdn.myanimelist.net/images/anime/1314/108941l.jpg", score: 8.3, episodes: 26, season: "Fall", year: 1995, studios: "Gainax", genres: ["Sci-Fi", "Psychological"] },
      { mal_id: 1575, title: "Code Geass: Hangyaku no Lelouch", title_english: "Code Geass: Lelouch of the Rebellion", image: "https://cdn.myanimelist.net/images/anime/1032/135088l.jpg", score: 8.7, episodes: 25, season: "Fall", year: 2006, studios: "Sunrise", genres: ["Action", "Mecha"] },
      { mal_id: 2001, title: "Tengen Toppa Gurren Lagann", title_english: "Gurren Lagann", image: "https://cdn.myanimelist.net/images/anime/4/5123l.jpg", score: 8.6, episodes: 27, season: "Spring", year: 2007, studios: "Gainax", genres: ["Action", "Sci-Fi"] },
      { mal_id: 11061, title: "Hunter x Hunter (2011)", title_english: "Hunter x Hunter", image: "https://cdn.myanimelist.net/images/anime/1337/99013l.jpg", score: 9.0, episodes: 148, season: "Fall", year: 2011, studios: "Madhouse", genres: ["Action", "Adventure"] }
    ];

    // Curated Vibe Pools for one-click Mood Stations
    const vibes = {
      hype: [
        { mal_id: 16498, title: "Attack on Titan", title_english: "Attack on Titan", image: "https://cdn.myanimelist.net/images/anime/10/47347l.jpg", score: 8.5, year: 2013, themeHint: "Guren no Yumiya", vibe: "Battle Hype" },
        { mal_id: 40748, title: "Jujutsu Kaisen", title_english: "Jujutsu Kaisen", image: "https://cdn.myanimelist.net/images/anime/1171/109222l.jpg", score: 8.6, year: 2020, themeHint: "Kaikai Kitan", vibe: "Battle Hype" },
        { mal_id: 38000, title: "Demon Slayer", title_english: "Demon Slayer: Kimetsu no Yaiba", image: "https://cdn.myanimelist.net/images/anime/1286/99889l.jpg", score: 8.5, year: 2019, themeHint: "Gurenge", vibe: "Battle Hype" },
        { mal_id: 44511, title: "Chainsaw Man", title_english: "Chainsaw Man", image: "https://cdn.myanimelist.net/images/anime/1806/126216l.jpg", score: 8.5, year: 2022, themeHint: "Kick Back", vibe: "Battle Hype" },
        { mal_id: 52299, title: "Solo Leveling", title_english: "Solo Leveling", image: "https://cdn.myanimelist.net/images/anime/1917/141019l.jpg", score: 8.3, year: 2024, themeHint: "LEveL", vibe: "Battle Hype" },
        { mal_id: 30276, title: "One Punch Man", title_english: "One Punch Man", image: "https://cdn.myanimelist.net/images/anime/12/76049l.jpg", score: 8.5, year: 2015, themeHint: "The Hero!!", vibe: "Battle Hype" }
      ],
      chill: [
        { mal_id: 52991, title: "Sousou no Frieren", title_english: "Frieren: Beyond Journey's End", image: "https://cdn.myanimelist.net/images/anime/1015/138006l.jpg", score: 9.3, year: 2023, themeHint: "Anytime Anywhere", vibe: "Lo-Fi Chill" },
        { mal_id: 47917, title: "Bocchi the Rock!", title_english: "Bocchi the Rock!", image: "https://cdn.myanimelist.net/images/anime/1448/127956l.jpg", score: 8.8, year: 2022, themeHint: "Seishun Complex", vibe: "Lo-Fi Chill" },
        { mal_id: 50265, title: "Spy x Family", title_english: "Spy x Family", image: "https://cdn.myanimelist.net/images/anime/1441/122795l.jpg", score: 8.5, year: 2022, themeHint: "Mixed Nuts", vibe: "Lo-Fi Chill" },
        { mal_id: 34798, title: "Yuru Camp", title_english: "Laid-Back Camp", image: "https://cdn.myanimelist.net/images/anime/4/89877l.jpg", score: 8.3, year: 2018, themeHint: "Shiny Days", vibe: "Lo-Fi Chill" },
        { mal_id: 50346, title: "Yofukashi no Uta", title_english: "Call of the Night", image: "https://cdn.myanimelist.net/images/anime/1138/124701l.jpg", score: 7.9, year: 2022, themeHint: "Daten", vibe: "Lo-Fi Chill" },
        { mal_id: 205, title: "Samurai Champloo", title_english: "Samurai Champloo", image: "https://cdn.myanimelist.net/images/anime/11/29134l.jpg", score: 8.5, year: 2004, themeHint: "Battlecry", vibe: "Lo-Fi Chill" }
      ],
      emotional: [
        { mal_id: 23273, title: "Shigatsu wa Kimi no Uso", title_english: "Your Lie in April", image: "https://cdn.myanimelist.net/images/anime/1435/134442l.jpg", score: 8.7, year: 2014, themeHint: "Hikaru Nara", vibe: "Emotional" },
        { mal_id: 33352, title: "Violet Evergarden", title_english: "Violet Evergarden", image: "https://cdn.myanimelist.net/images/anime/1795/95088l.jpg", score: 8.7, year: 2018, themeHint: "Sincerely", vibe: "Emotional" },
        { mal_id: 28851, title: "Koe no Katachi", title_english: "A Silent Voice", image: "https://cdn.myanimelist.net/images/anime/1122/96442l.jpg", score: 8.9, year: 2016, themeHint: "Koi wo Shita no wa", vibe: "Emotional" },
        { mal_id: 9989, title: "Ano Hi Mita Hana", title_english: "Anohana: The Flower We Saw That Day", image: "https://cdn.myanimelist.net/images/anime/5/79697l.jpg", score: 8.3, year: 2011, themeHint: "Secret Base", vibe: "Emotional" },
        { mal_id: 2167, title: "Clannad", title_english: "Clannad", image: "https://cdn.myanimelist.net/images/anime/1804/95033l.jpg", score: 8.0, year: 2007, themeHint: "Dango Daikazoku", vibe: "Emotional" },
        { mal_id: 6547, title: "Angel Beats!", title_english: "Angel Beats!", image: "https://cdn.myanimelist.net/images/anime/10/79819l.jpg", score: 8.1, year: 2010, themeHint: "My Soul, Your Beats!", vibe: "Emotional" }
      ],
      cyberpunk: [
        { mal_id: 42310, title: "Cyberpunk: Edgerunners", title_english: "Cyberpunk: Edgerunners", image: "https://cdn.myanimelist.net/images/anime/1818/126435l.jpg", score: 8.6, year: 2022, themeHint: "I Really Want to Stay At Your House", vibe: "Cyberpunk" },
        { mal_id: 13601, title: "Psycho-Pass", title_english: "Psycho-Pass", image: "https://cdn.myanimelist.net/images/anime/1879/117906l.jpg", score: 8.3, year: 2012, themeHint: "Abnormalize", vibe: "Cyberpunk" },
        { mal_id: 43, title: "Koukaku Kidoutai", title_english: "Ghost in the Shell", image: "https://cdn.myanimelist.net/images/anime/1766/120689l.jpg", score: 8.3, year: 1995, themeHint: "Making of Cyborg", vibe: "Cyberpunk" },
        { mal_id: 46102, title: "Vivy: Fluorite Eye's Song", title_english: "Vivy: Fluorite Eye's Song", image: "https://cdn.myanimelist.net/images/anime/1447/115456l.jpg", score: 8.4, year: 2021, themeHint: "Sing My Pleasure", vibe: "Cyberpunk" }
      ]
    };
    
    const payload = { trending, seasonal, classics, vibes };
    if (topJson?.data?.length > 0 || seasonalJson?.data?.length > 0) {
      musicCache.discovery = payload;
      musicCache.discoveryExpires = Date.now() + 30 * 60 * 1000;
    }
    res.json(payload);
  } catch (err) {
    console.error("Discovery error:", err);
    res.status(500).json({ trending: [], seasonal: [], classics: [], vibes: {} });
  }
});

/* =====================
   MANUAL MUSIC ROUTES (Backward Compatible)
===================== */
app.get("/api/music", async (req, res) => {
  try {
    const localTracksList = [];

    // Scan disk files and auto-register any missing ones
    if (fs.existsSync(musicDir)) {
      const files = fs.readdirSync(musicDir);
      for (const filename of files) {
        const match = filename.match(/^\[(.*?)\]\s*-\s*(.*?)\s*\[(.*?)\]\.(mp3|webm|mp4|ogg|wav|m4a)$/i);
        const localUrl = `/music/${filename}`;
        
        if (match) {
          localTracksList.push({
            id: localTracksList.length + 1,
            anime: match[1],
            title: match[2],
            type: match[3],
            url: localUrl,
            plays: 0
          });
        } else {
          const extMatch = filename.match(/\.(mp3|webm|mp4|ogg|wav|m4a)$/i);
          if (extMatch) {
            const nameWithoutExt = filename.substring(0, filename.lastIndexOf('.'));
            localTracksList.push({
              id: localTracksList.length + 1,
              anime: "Local Library",
              title: nameWithoutExt,
              type: "Local",
              url: localUrl,
              plays: 0
            });
          }
        }
      }
    }

    try {
      const dbRes = await pool.query("SELECT id, anime, title, type, url, COALESCE(plays, 0) as plays FROM music_tracks ORDER BY id DESC");
      if (dbRes.rows && dbRes.rows.length > 0) {
        const tracks = dbRes.rows.map(t => ({
          ...t,
          id: Number(t.id),
          plays: Number(t.plays)
        }));
        return res.json(tracks);
      }
    } catch (dbErr) {
      // Fall through to localTracksList
    }

    res.json(localTracksList);
  } catch (err) {
    res.json([]);
  }
});

app.post("/api/music/play", async (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ message: "URL is required" });
  
  try {
    let cleanUrl = url;
    if (cleanUrl.startsWith("https://anicrunch-backend.onrender.com")) {
      cleanUrl = cleanUrl.replace("https://anicrunch-backend.onrender.com", "");
    }
    try {
      await pool.query(
        "UPDATE music_tracks SET plays = COALESCE(plays, 0) + 1 WHERE url = $1 OR url = $2",
        [cleanUrl, url]
      );
    } catch (e) {}
    res.json({ success: true });
  } catch (err) {
    res.json({ success: true });
  }
});

app.post("/api/music/upload", requireAuth, upload.single("musicFile"), async (req, res) => {
  try {
    const anime = req.body.animeTitle?.trim() || "Local Library";
    const title = req.body.songTitle?.trim() || "Uploaded Track";
    const type = req.body.type?.trim() || "Local";
    
    let trackUrl = "";
    if (req.file) {
      trackUrl = `/music/${req.file.filename}`;
    } else if (req.body.remoteUrl?.trim()) {
      const sanitized = sanitizeHttpUrl(req.body.remoteUrl);
      if (!sanitized) {
        return res.status(400).json({ message: "Invalid remoteUrl. Only http:// and https:// URLs are allowed." });
      }
      trackUrl = sanitized;
    } else {
      return res.status(400).json({ message: "Please upload an audio file or provide a direct track URL." });
    }

    // Save mapping directly in the Supabase PostgreSQL database
    await pool.query(
      "INSERT INTO music_tracks (anime, title, type, url) VALUES ($1, $2, $3, $4)",
      [anime, title, type, trackUrl]
    );

    res.json({ success: true, url: trackUrl });
  } catch (err) {
    console.error("Music registration error:", err);
    res.status(500).json({ message: "Error saving track to database." });
  }
});

/* =====================
   SEARCH PROXY ROUTE (Shared cache + rate-limited queue)
===================== */
app.get("/api/search", async (req, res) => {
  const query = typeof req.query.q === "string" ? req.query.q.trim() : "";
  if (query.length < 2) {
    return res.json({ data: [] });
  }

  const jikanPath = "anime";
  const qs = buildCanonicalQueryString({ q: query, limit: 24, sfw: "true" });
  const searchUrl = `https://api.jikan.moe/v4/${jikanPath}?${qs}`;

  try {
    const json = await fetchJikanDedup(searchUrl, searchUrl, jikanPath, 1);
    return res.json({ data: Array.isArray(json?.data) ? json.data : [] });
  } catch (err) {
    console.warn("Search primary failed, trying AniList fallback:", err.message);
    try {
      const ani = await fetchAniListFallback("anime", { q: query, limit: 24 });
      return res.json({ data: Array.isArray(ani?.data) ? ani.data : [], source: "anilist" });
    } catch (aniErr) {
      console.error("Search fallback error:", aniErr.message);
      return res.status(502).json({ data: [], isFallback: true, message: "Search service temporarily unavailable" });
    }
  }
});

/* =====================
   ERROR HANDLER (JSON instead of HTML stack traces)
===================== */
app.use((err, req, res, next) => {
  console.error("[Express Error]", err.message);
  if (res.headersSent) return next(err);
  if (err.type === "entity.parse.failed") {
    return res.status(400).json({ message: "Invalid JSON payload" });
  }
  if (err.name === "MulterError" || (err.message && err.message.includes("Only audio files"))) {
    return res.status(400).json({ message: err.message });
  }
  return res.status(500).json({ message: "Internal server error" });
});

/* =====================
   START SERVER (Export app for tests; only listen when invoked directly)
===================== */
if (require.main === module) {
  initDB()
    .catch(err => console.error("Initial DB setup failed:", err))
    .finally(() => {
      app.listen(PORT, () => {
        console.log(`anicrunch backend running on port ${PORT}`);
      });
    });
}

module.exports = app;
