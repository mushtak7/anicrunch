const { fetchUpstream } = require("./upstream");

const ANILIST_ENDPOINT = "https://graphql.anilist.co";

// Map MyAnimeList numeric genre/theme IDs (used by catalog.html, script.js, vibe-mixer.html) to AniList genres/tags
const MAL_GENRE_MAP = {
  1: { kind: "genre", value: "Action" },
  2: { kind: "genre", value: "Adventure" },
  4: { kind: "genre", value: "Comedy" },
  7: { kind: "genre", value: "Mystery" },
  8: { kind: "genre", value: "Drama" },
  9: { kind: "genre", value: "Ecchi" },
  10: { kind: "genre", value: "Fantasy" },
  13: { kind: "tag", value: "Historical" },
  14: { kind: "genre", value: "Horror" },
  17: { kind: "tag", value: "Martial Arts" },
  18: { kind: "genre", value: "Mecha" },
  19: { kind: "genre", value: "Music" },
  20: { kind: "tag", value: "Parody" },
  21: { kind: "tag", value: "Samurai" },
  22: { kind: "genre", value: "Romance" },
  23: { kind: "tag", value: "School" },
  24: { kind: "genre", value: "Sci-Fi" },
  26: { kind: "tag", value: "Yuri" },
  28: { kind: "tag", value: "Boys' Love" },
  29: { kind: "tag", value: "Space" },
  30: { kind: "genre", value: "Sports" },
  31: { kind: "tag", value: "Super Power" },
  32: { kind: "tag", value: "Vampire" },
  35: { kind: "tag", value: "Harem" },
  36: { kind: "genre", value: "Slice of Life" },
  37: { kind: "genre", value: "Supernatural" },
  38: { kind: "tag", value: "Military" },
  39: { kind: "tag", value: "Detective" },
  40: { kind: "genre", value: "Psychological" },
  41: { kind: "genre", value: "Thriller" },
  47: { kind: "tag", value: "Food" },
  48: { kind: "tag", value: "Work" },
  58: { kind: "tag", value: "Gore" },
  62: { kind: "tag", value: "Isekai" },
  72: { kind: "tag", value: "Reincarnation" },
  76: { kind: "tag", value: "Survival" },
  78: { kind: "tag", value: "Time Manipulation" },
  79: { kind: "tag", value: "Video Games" },
  82: { kind: "tag", value: "Urban Fantasy" },
  83: { kind: "tag", value: "Villainess" }
};

const FORMAT_TO_TYPE = {
  TV: "TV",
  TV_SHORT: "TV",
  MOVIE: "Movie",
  SPECIAL: "Special",
  OVA: "OVA",
  ONA: "ONA",
  MUSIC: "Music",
  MANGA: "Manga",
  NOVEL: "Novel",
  ONE_SHOT: "One-shot"
};

const STATUS_TO_JIKAN = {
  RELEASING: "Currently Airing",
  FINISHED: "Finished Airing",
  NOT_YET_RELEASED: "Not yet aired",
  CANCELLED: "Cancelled",
  HIATUS: "On Hiatus"
};

const MANGA_STATUS_TO_JIKAN = {
  RELEASING: "Publishing",
  FINISHED: "Finished",
  NOT_YET_RELEASED: "Upcoming",
  CANCELLED: "Discontinued",
  HIATUS: "On Hiatus"
};

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

const MEDIA_FIELDS = `
  id
  idMal
  siteUrl
  isAdult
  source
  title { romaji english native }
  description(asHtml: false)
  format
  status
  episodes
  chapters
  season
  seasonYear
  averageScore
  popularity
  favourites
  genres
  coverImage { extraLarge large medium }
  startDate { year month day }
  endDate { year month day }
  trailer { id site thumbnail }
  studios(isMain: true) { nodes { name } }
  rankings { rank type allTime }
  nextAiringEpisode { airingAt episode }
`;

function stripHtml(text) {
  if (!text) return "";
  return String(text)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?[^>]+(>|$)/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .trim();
}

function formatDateObj(d) {
  if (!d || !d.year) return null;
  const m = String(d.month || 1).padStart(2, "0");
  const day = String(d.day || 1).padStart(2, "0");
  return `${d.year}-${m}-${day}T00:00:00+00:00`;
}

function formatAiredString(start, end) {
  if (!start || !start.year) return "Unknown";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const s = `${months[(start.month || 1) - 1]} ${start.day || ""}, ${start.year}`.replace(" ,", ",");
  if (!end || !end.year) return s;
  const e = `${months[(end.month || 1) - 1]} ${end.day || ""}, ${end.year}`.replace(" ,", ",");
  return `${s} to ${e}`;
}

function getJstDayNameAndTime(unixSeconds) {
  const jstMs = unixSeconds * 1000 + 9 * 3600 * 1000;
  const d = new Date(jstMs);
  const dayIdx = d.getUTCDay();
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  const dayName = DAYS[dayIdx];
  const dayCap = dayName.charAt(0).toUpperCase() + dayName.slice(1) + "s";
  return {
    day: dayCap,
    time: `${hh}:${mm}`,
    string: `${dayCap} at ${hh}:${mm} (JST)`
  };
}

function normalizeMedia(m, isManga = false, broadcastOverride = null) {
  if (!m) return null;
  const malId = m.idMal || m.id;
  const large = m.coverImage?.extraLarge || m.coverImage?.large || m.coverImage?.medium || "";
  const med = m.coverImage?.large || m.coverImage?.medium || large;
  const small = m.coverImage?.medium || med;

  const isYtTrailer = m.trailer?.site === "youtube" && m.trailer?.id;
  const trailer = isYtTrailer
    ? {
        youtube_id: m.trailer.id,
        embed_url: `https://www.youtube.com/embed/${m.trailer.id}`,
        images: {
          maximum_image_url: m.trailer.thumbnail || `https://i.ytimg.com/vi/${m.trailer.id}/hqdefault.jpg`,
          large_image_url: m.trailer.thumbnail || `https://i.ytimg.com/vi/${m.trailer.id}/hqdefault.jpg`
        }
      }
    : { youtube_id: null, embed_url: null, images: {} };

  const ratedRank = (m.rankings || []).find(r => r.type === "RATED" && r.allTime)?.rank || null;
  const broadcast = broadcastOverride || (m.nextAiringEpisode?.airingAt ? getJstDayNameAndTime(m.nextAiringEpisode.airingAt) : undefined);

  return {
    mal_id: malId,
    url: m.idMal
      ? `https://myanimelist.net/${isManga ? "manga" : "anime"}/${m.idMal}`
      : (m.siteUrl || ""),
    title: m.title?.romaji || m.title?.english || m.title?.native || "Untitled",
    title_english: m.title?.english || m.title?.romaji || "Untitled",
    title_japanese: m.title?.native || "",
    type: FORMAT_TO_TYPE[m.format] || (isManga ? "Manga" : "TV"),
    status: (isManga ? MANGA_STATUS_TO_JIKAN : STATUS_TO_JIKAN)[m.status] || "",
    airing: m.status === "RELEASING",
    episodes: isManga ? undefined : (m.episodes || null),
    chapters: isManga ? (m.chapters || null) : undefined,
    score: m.averageScore ? Number((m.averageScore / 10).toFixed(2)) : null,
    rank: ratedRank,
    members: m.popularity || null,
    popularity: m.popularity || null,
    year: m.seasonYear || m.startDate?.year || null,
    season: m.season ? m.season.toLowerCase() : null,
    synopsis: stripHtml(m.description),
    images: {
      jpg: {
        image_url: med,
        small_image_url: small,
        large_image_url: large
      }
    },
    genres: (m.genres || []).map(name => ({ name })),
    studios: (m.studios?.nodes || []).map(s => ({ name: s.name })),
    aired: {
      from: formatDateObj(m.startDate),
      string: formatAiredString(m.startDate, m.endDate)
    },
    broadcast,
    trailer,
    source: m.source || ""
  };
}

function getCurrentSeason() {
  const m = new Date().getUTCMonth();
  const y = new Date().getUTCFullYear();
  if (m <= 2) return { season: "WINTER", year: y };
  if (m <= 5) return { season: "SPRING", year: y };
  if (m <= 8) return { season: "SUMMER", year: y };
  return { season: "FALL", year: y };
}

function getJstDayEpochBounds(dayName) {
  const targetIdx = DAYS.indexOf(String(dayName || "").toLowerCase());
  const jstOffsetSec = 9 * 3600;
  const nowSec = Math.floor(Date.now() / 1000);
  const jstNow = new Date((nowSec + jstOffsetSec) * 1000);
  const jstMidnightSec = Date.UTC(jstNow.getUTCFullYear(), jstNow.getUTCMonth(), jstNow.getUTCDate()) / 1000 - jstOffsetSec;
  const diffDays = targetIdx >= 0 ? targetIdx - jstNow.getUTCDay() : 0;
  const start = jstMidnightSec + diffDays * 86400;
  return { start, end: start + 86400 };
}

async function queryAniList(query, variables = {}) {
  const res = await fetchUpstream(ANILIST_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(4500)
  });
  if (!res.ok) {
    const err = new Error(`AniList HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const json = await res.json();
  if (json.errors && !json.data) {
    throw new Error(json.errors[0]?.message || "AniList GraphQL error");
  }
  return json.data;
}

function mapSort(orderBy, sortDir) {
  const asc = sortDir === "asc";
  switch (orderBy) {
    case "score": return asc ? ["SCORE"] : ["SCORE_DESC"];
    case "title": return asc ? ["TITLE_ROMAJI"] : ["TITLE_ROMAJI_DESC"];
    case "popularity": return asc ? ["POPULARITY_DESC"] : ["POPULARITY"];
    case "start_date": return asc ? ["START_DATE"] : ["START_DATE_DESC"];
    default: return ["POPULARITY_DESC"];
  }
}

async function fetchAniListFallback(jikanPath, queryObj = {}) {
  const cleanPath = String(jikanPath || "").replace(/^\/+/, "").replace(/\/+$/, "");
  const page = Math.max(1, parseInt(queryObj.page || "1", 10) || 1);
  const perPage = Math.min(50, Math.max(1, parseInt(queryObj.limit || "24", 10) || 24));

  // 1. Single anime details (/anime/:id or /anime/:id/full)
  const animeMatch = cleanPath.match(/^anime\/(\d+)(\/full)?$/);
  if (animeMatch) {
    const malId = Number(animeMatch[1]);
    const data = await queryAniList(
      `query ($idMal: Int) { Media(idMal: $idMal, type: ANIME) { ${MEDIA_FIELDS} } }`,
      { idMal: malId }
    );
    if (!data?.Media) {
      const err = new Error("Not found");
      err.status = 404;
      throw err;
    }
    return { data: normalizeMedia(data.Media, false), source: "anilist" };
  }

  // 2. Characters (/anime/:id/characters)
  const charMatch = cleanPath.match(/^anime\/(\d+)\/characters$/);
  if (charMatch) {
    const data = await queryAniList(
      `query ($idMal: Int) {
        Media(idMal: $idMal, type: ANIME) {
          characters(sort: [ROLE, FAVOURITES_DESC], perPage: 20) {
            edges { role node { name { full } image { large medium } } }
          }
        }
      }`,
      { idMal: Number(charMatch[1]) }
    );
    const list = (data?.Media?.characters?.edges || []).map(edge => ({
      role: edge.role === "MAIN" ? "Main" : "Supporting",
      character: {
        name: edge.node?.name?.full || "Unknown",
        images: { jpg: { image_url: edge.node?.image?.large || edge.node?.image?.medium || "" } }
      }
    }));
    return { data: list, pagination: { has_next_page: false }, source: "anilist" };
  }

  // 3. Recommendations (/anime/:id/recommendations)
  const recMatch = cleanPath.match(/^anime\/(\d+)\/recommendations$/);
  if (recMatch) {
    const data = await queryAniList(
      `query ($idMal: Int) {
        Media(idMal: $idMal, type: ANIME) {
          recommendations(sort: RATING_DESC, perPage: 12) {
            nodes { mediaRecommendation { id idMal title { romaji english } coverImage { large medium } } }
          }
        }
      }`,
      { idMal: Number(recMatch[1]) }
    );
    const list = (data?.Media?.recommendations?.nodes || [])
      .map(n => n.mediaRecommendation)
      .filter(Boolean)
      .map(rec => ({
        entry: {
          mal_id: rec.idMal || rec.id,
          title: rec.title?.english || rec.title?.romaji || "Untitled",
          images: { jpg: { image_url: rec.coverImage?.large || rec.coverImage?.medium || "" } }
        }
      }));
    return { data: list, pagination: { has_next_page: false }, source: "anilist" };
  }

  // 4. Streaming links (/anime/:id/streaming)
  const streamMatch = cleanPath.match(/^anime\/(\d+)\/streaming$/);
  if (streamMatch) {
    const data = await queryAniList(
      `query ($idMal: Int) { Media(idMal: $idMal, type: ANIME) { externalLinks { site url type } } }`,
      { idMal: Number(streamMatch[1]) }
    );
    const list = (data?.Media?.externalLinks || [])
      .filter(l => l.type === "STREAMING" && l.url)
      .map(l => ({ name: l.site, url: l.url }));
    return { data: list, pagination: { has_next_page: false }, source: "anilist" };
  }

  // 5. Episodes (/anime/:id/episodes)
  const epMatch = cleanPath.match(/^anime\/(\d+)\/episodes$/);
  if (epMatch) {
    const data = await queryAniList(
      `query ($idMal: Int) { Media(idMal: $idMal, type: ANIME) { streamingEpisodes { title url site } } }`,
      { idMal: Number(epMatch[1]) }
    );
    const list = (data?.Media?.streamingEpisodes || []).map((ep, idx) => {
      const m = String(ep.title || "").match(/^Episode\s+(\d+)\s*[-–:]?\s*(.*)$/i);
      return {
        mal_id: m ? Number(m[1]) : idx + 1,
        title: (m && m[2]) ? m[2] : (ep.title || `Episode ${idx + 1}`),
        title_japanese: "",
        aired: null,
        filler: false,
        recap: false
      };
    });
    return { data: list, pagination: { has_next_page: false }, source: "anilist" };
  }

  // 6. Top anime (/top/anime)
  if (cleanPath === "top/anime") {
    const filter = String(queryObj.filter || "").toLowerCase();
    const variables = { page, perPage, isAdult: false };
    const args = ["type: ANIME", "isAdult: $isAdult"];
    if (filter === "airing") {
      args.push("status: RELEASING", "sort: [TRENDING_DESC, POPULARITY_DESC]");
    } else if (filter === "upcoming") {
      args.push("status: NOT_YET_RELEASED", "sort: [POPULARITY_DESC]");
    } else if (filter === "favorite") {
      args.push("sort: [FAVOURITES_DESC]");
    } else if (filter === "bypopularity") {
      args.push("sort: [POPULARITY_DESC]");
    } else {
      args.push("sort: [SCORE_DESC]");
    }
    const data = await queryAniList(
      `query ($page: Int, $perPage: Int, $isAdult: Boolean) {
        Page(page: $page, perPage: $perPage) {
          pageInfo { hasNextPage }
          media(${args.join(", ")}) { ${MEDIA_FIELDS} }
        }
      }`,
      variables
    );
    return {
      data: (data?.Page?.media || []).map(m => normalizeMedia(m, false)),
      pagination: { has_next_page: Boolean(data?.Page?.pageInfo?.hasNextPage) },
      source: "anilist"
    };
  }

  // 7. Current season (/seasons/now)
  if (cleanPath === "seasons/now") {
    const { season, year } = getCurrentSeason();
    const data = await queryAniList(
      `query ($page: Int, $perPage: Int, $season: MediaSeason, $year: Int) {
        Page(page: $page, perPage: $perPage) {
          pageInfo { hasNextPage }
          media(type: ANIME, season: $season, seasonYear: $year, isAdult: false, sort: [POPULARITY_DESC]) { ${MEDIA_FIELDS} }
        }
      }`,
      { page, perPage, season, year }
    );
    return {
      data: (data?.Page?.media || []).map(m => normalizeMedia(m, false)),
      pagination: { has_next_page: Boolean(data?.Page?.pageInfo?.hasNextPage) },
      source: "anilist"
    };
  }

  // 8. Schedules (/schedules?filter=wednesday)
  if (cleanPath === "schedules") {
    const dayName = String(queryObj.filter || DAYS[new Date().getDay()]).toLowerCase();
    const { start, end } = getJstDayEpochBounds(dayName);
    const data = await queryAniList(
      `query ($page: Int, $perPage: Int, $start: Int, $end: Int) {
        Page(page: $page, perPage: $perPage) {
          pageInfo { hasNextPage }
          airingSchedules(airingAt_greater: $start, airingAt_lesser: $end, sort: [TIME]) {
            airingAt
            episode
            media { ${MEDIA_FIELDS} }
          }
        }
      }`,
      { page, perPage: Math.min(perPage, 50), start, end }
    );
    const seen = new Set();
    const list = [];
    for (const entry of data?.Page?.airingSchedules || []) {
      const m = entry.media;
      if (!m || m.isAdult || seen.has(m.id)) continue;
      seen.add(m.id);
      list.push(normalizeMedia(m, false, getJstDayNameAndTime(entry.airingAt)));
    }
    return {
      data: list,
      pagination: { has_next_page: Boolean(data?.Page?.pageInfo?.hasNextPage) },
      source: "anilist"
    };
  }

  // 9. Random anime (/random/anime)
  if (cleanPath === "random/anime") {
    const randomPage = Math.floor(Math.random() * 150) + 1;
    const data = await queryAniList(
      `query ($page: Int) {
        Page(page: $page, perPage: 5) {
          media(type: ANIME, isAdult: false, sort: [POPULARITY_DESC]) { ${MEDIA_FIELDS} }
        }
      }`,
      { page: randomPage }
    );
    const items = data?.Page?.media || [];
    const pick = items[Math.floor(Math.random() * items.length)];
    return { data: pick ? normalizeMedia(pick, false) : null, source: "anilist" };
  }

  // 10. Anime search & catalog filtering (/anime)
  if (cleanPath === "anime") {
    const variables = { page, perPage, sort: mapSort(queryObj.order_by, queryObj.sort) };
    const varDefs = ["$page: Int", "$perPage: Int", "$sort: [MediaSort]"];
    const args = ["type: ANIME", "isAdult: false", "sort: $sort"];

    if (queryObj.q && String(queryObj.q).trim()) {
      variables.search = String(queryObj.q).trim();
      varDefs.push("$search: String");
      args.push("search: $search");
    }
    if (queryObj.genres) {
      const ids = String(queryObj.genres).split(",").map(s => Number(s.trim())).filter(Boolean);
      const genreIn = [];
      const tagIn = [];
      for (const id of ids) {
        const mapped = MAL_GENRE_MAP[id];
        if (!mapped) continue;
        if (mapped.kind === "genre") genreIn.push(mapped.value);
        else tagIn.push(mapped.value);
      }
      if (genreIn.length) {
        variables.genreIn = genreIn;
        varDefs.push("$genreIn: [String]");
        args.push("genre_in: $genreIn");
      }
      if (tagIn.length) {
        variables.tagIn = tagIn;
        varDefs.push("$tagIn: [String]");
        args.push("tag_in: $tagIn");
      }
    }
    if (queryObj.type) {
      const t = String(queryObj.type).toUpperCase();
      if (["TV", "MOVIE", "OVA", "ONA", "SPECIAL"].includes(t)) {
        variables.format = t;
        varDefs.push("$format: MediaFormat");
        args.push("format: $format");
      }
    }
    if (queryObj.status) {
      const sMap = { airing: "RELEASING", complete: "FINISHED", upcoming: "NOT_YET_RELEASED" };
      const st = sMap[String(queryObj.status).toLowerCase()];
      if (st) {
        variables.status = st;
        varDefs.push("$status: MediaStatus");
        args.push("status: $status");
      }
    }

    const data = await queryAniList(
      `query (${varDefs.join(", ")}) {
        Page(page: $page, perPage: $perPage) {
          pageInfo { hasNextPage }
          media(${args.join(", ")}) { ${MEDIA_FIELDS} }
        }
      }`,
      variables
    );
    return {
      data: (data?.Page?.media || []).map(m => normalizeMedia(m, false)),
      pagination: { has_next_page: Boolean(data?.Page?.pageInfo?.hasNextPage) },
      source: "anilist"
    };
  }

  // 11. Top manga & light novels (/top/manga)
  if (cleanPath === "top/manga") {
    const typeParam = String(queryObj.type || "").toLowerCase();
    const filter = String(queryObj.filter || "").toLowerCase();
    const variables = { page, perPage };
    const varDefs = ["$page: Int", "$perPage: Int"];
    const args = ["type: MANGA", "isAdult: false"];
    if (typeParam === "novel" || typeParam === "lightnovel") {
      args.push("format: NOVEL");
    }
    if (filter === "bypopularity") args.push("sort: [POPULARITY_DESC]");
    else args.push("sort: [SCORE_DESC]");

    const data = await queryAniList(
      `query (${varDefs.join(", ")}) {
        Page(page: $page, perPage: $perPage) {
          pageInfo { hasNextPage }
          media(${args.join(", ")}) { ${MEDIA_FIELDS} }
        }
      }`,
      variables
    );
    return {
      data: (data?.Page?.media || []).map(m => normalizeMedia(m, true)),
      pagination: { has_next_page: Boolean(data?.Page?.pageInfo?.hasNextPage) },
      source: "anilist"
    };
  }

  // 12. Manga search (/manga)
  if (cleanPath === "manga") {
    const variables = { page, perPage };
    const varDefs = ["$page: Int", "$perPage: Int"];
    const args = ["type: MANGA", "isAdult: false", "sort: [POPULARITY_DESC]"];
    if (queryObj.q && String(queryObj.q).trim()) {
      variables.search = String(queryObj.q).trim();
      varDefs.push("$search: String");
      args.push("search: $search");
    }
    const data = await queryAniList(
      `query (${varDefs.join(", ")}) {
        Page(page: $page, perPage: $perPage) {
          pageInfo { hasNextPage }
          media(${args.join(", ")}) { ${MEDIA_FIELDS} }
        }
      }`,
      variables
    );
    return {
      data: (data?.Page?.media || []).map(m => normalizeMedia(m, true)),
      pagination: { has_next_page: Boolean(data?.Page?.pageInfo?.hasNextPage) },
      source: "anilist"
    };
  }

  // 13. Reviews (/reviews/anime)
  if (cleanPath === "reviews/anime") {
    const data = await queryAniList(
      `query ($page: Int, $perPage: Int) {
        Page(page: $page, perPage: $perPage) {
          pageInfo { hasNextPage }
          reviews(mediaType: ANIME, sort: [UPDATED_AT_DESC]) {
            score
            body
            siteUrl
            user { name avatar { medium large } }
            media { id idMal title { romaji english } }
          }
        }
      }`,
      { page, perPage: Math.min(perPage, 25) }
    );
    const list = (data?.Page?.reviews || []).map(r => ({
      user: {
        username: r.user?.name || "AniList User",
        images: { jpg: { image_url: r.user?.avatar?.medium || r.user?.avatar?.large || "" } }
      },
      entry: {
        mal_id: r.media?.idMal || r.media?.id,
        title: r.media?.title?.english || r.media?.title?.romaji || "Anime"
      },
      score: r.score ? Math.round(r.score / 10) : 8,
      review: r.body || "",
      url: r.siteUrl || ""
    }));
    return {
      data: list,
      pagination: { has_next_page: Boolean(data?.Page?.pageInfo?.hasNextPage) },
      source: "anilist"
    };
  }

  throw new Error(`Unsupported AniList fallback path: ${cleanPath}`);
}

module.exports = { fetchAniListFallback };
