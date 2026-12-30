const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { once, EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const https = require('node:https');
const app = require('../server');
const { fetchUpstream } = require('../lib/upstream');
const nativeFetch = global.fetch;
let server, base;

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { global.fetch = nativeFetch; server.close(); });
const json = value => new Response(JSON.stringify(value), {headers: {'Content-Type': 'application/json'}});

test('a slow anime request does not block unrelated catalog requests', async () => {
  let release, started;
  const slowStarted = new Promise(resolve => { started = resolve; });
  global.fetch = async url => {
    if (url.includes('/anime/slow')) {
      started();
      return new Promise(resolve => { release = () => resolve(json({data: {title: 'Slow anime'}})); });
    }
    return json({data: [{mal_id: 1, title: 'Cowboy Bebop'}]});
  };
  const slow = nativeFetch(`${base}/api/jikan/anime/slow`);
  try {
    await slowStarted;
    const response = await nativeFetch(`${base}/api/jikan/top/anime`, {signal: AbortSignal.timeout(2000)});
    assert.equal((await response.json()).data[0].title, 'Cowboy Bebop');
  } finally {
    release();
    await (await slow).text();
    global.fetch = nativeFetch;
  }
});

test('music themes remain playable when Jikan rejects the metadata request', async () => {
  global.fetch = async url => {
    if (url.includes('api.jikan.moe')) throw new Error('upstream unavailable');
    if (url.includes('/resource?')) return json({resources: [{anime: [{slug: 'test-anime'}]}]});
    if (url.includes('/anime/test-anime?')) return json({anime: {
      slug: 'test-anime', name: 'Test Anime', images: [],
      animethemes: [{type: 'OP', slug: 'OP1', song: {title: 'Opening', artists: [{name: 'Artist'}]},
        animethemeentries: [{videos: [{link: 'https://v.animethemes.moe/test.webm', resolution: 720,
          audio: {link: 'https://a.animethemes.moe/test.ogg'}}]}]}]
    }});
    throw new Error(`Unexpected URL: ${url}`);
  };
  try {
    const response = await nativeFetch(`${base}/api/music/themes/123456`);
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.anime.title, 'Test Anime');
    assert.equal(data.tracks.length, 1);
    assert.equal(data.tracks[0].audioUrl, 'https://a.animethemes.moe/test.ogg');
  } finally { global.fetch = nativeFetch; }
});

test('music themes and radio fall back to filtered iTunes previews when OP/ED catalogs are unavailable', async () => {
  global.fetch = async url => {
    if (url.includes('api.jikan.moe')) throw new Error('upstream unavailable');
    if (url.includes('graphql.anilist.co')) return json({data: {Media: {
      idMal: 40748, title: {romaji: 'Jujutsu Kaisen', english: 'Jujutsu Kaisen'},
      coverImage: {large: 'https://s4.anilist.co/jjk.jpg'}, averageScore: 86, episodes: 24,
      studios: {nodes: [{name: 'MAPPA'}]}, genres: ['Action']
    }}});
    if (url.includes('api.animethemes.moe')) return new Response('Service Unavailable', {status: 503});
    if (url.includes('themes.moe')) return new Response('Service Unavailable', {status: 503});
    if (url.includes('openings.moe')) return new Response('Service Unavailable', {status: 503});
    if (url.includes('itunes.apple.com')) return json({results: [
      {trackName: 'Kaikai Kitan (Karaoke Version)', artistName: 'Karaoke Band', previewUrl: 'https://audio-ssl.itunes.apple.com/bad.m4a', artworkUrl100: 'https://is1-ssl.mzstatic.com/100x100bb.jpg', trackTimeMillis: 219000},
      {trackName: 'Kaikai Kitan', artistName: 'Eve', previewUrl: 'https://audio-ssl.itunes.apple.com/good.m4a', artworkUrl100: 'https://is1-ssl.mzstatic.com/100x100bb.jpg', trackTimeMillis: 219000}
    ]});
    throw new Error(`Unexpected URL: ${url}`);
  };
  try {
    const themesRes = await nativeFetch(`${base}/api/music/themes/40748`);
    assert.equal(themesRes.status, 200);
    const themes = await themesRes.json();
    assert.ok(themes.tracks.length > 0);
    assert.equal(themes.tracks[0].source, 'itunes');
    assert.equal(themes.tracks[0].audioUrl, 'https://audio-ssl.itunes.apple.com/good.m4a');

    const radioRes = await nativeFetch(`${base}/api/music/radio`);
    assert.equal(radioRes.status, 200);
    const radio = await radioRes.json();
    assert.ok(radio.tracks.length > 0);
    assert.equal(radio.tracks[0].source, 'itunes');
  } finally { global.fetch = nativeFetch; }
});

test('music themes fall back to deduplicated themes.moe mirrors when AnimeThemes returns 503', async () => {
  global.fetch = async url => {
    if (url.includes('api.jikan.moe')) throw new Error('upstream unavailable');
    if (url.includes('graphql.anilist.co')) return json({data: {Media: {
      idMal: 52991, title: {romaji: 'Sousou no Frieren', english: 'Frieren'},
      coverImage: {large: 'https://s4.anilist.co/frieren.jpg'}, averageScore: 93, episodes: 28,
      studios: {nodes: [{name: 'Madhouse'}]}, genres: ['Adventure']
    }}});
    if (url.includes('api.animethemes.moe')) return new Response('Service Unavailable', {status: 503});
    if (url.includes('themes.moe/api/themes/52991')) return json([{
      malID: 52991, name: 'Sousou no Frieren', year: 2023, season: 'fall',
      themes: [
        {themeType: 'OP1', themeName: 'Yuusha', mirror: {mirrorURL: 'https://v.animethemes.moe/SousouNoFrieren-OP1-NCBD1080.webm', priority: 9}},
        {themeType: 'OP1v2', themeName: 'Yuusha', mirror: {mirrorURL: 'https://v.animethemes.moe/SousouNoFrieren-OP1v2-NCBD1080.webm', priority: 9}},
        {themeType: 'OP2', themeName: 'Haru', mirror: {mirrorURL: 'https://v.animethemes.moe/SousouNoFrieren-OP2.webm', priority: 8}}
      ]
    }]);
    throw new Error(`Unexpected URL: ${url}`);
  };
  try {
    const res = await nativeFetch(`${base}/api/music/themes/52991`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.tracks.length, 2);
    assert.equal(data.tracks[0].source, 'themesmoe');
    assert.equal(data.tracks[0].themeLabel, 'OP1');
    assert.equal(data.tracks[0].artist, 'YOASOBI');
    assert.equal(data.tracks[0].videoUrl, 'https://v.animethemes.moe/SousouNoFrieren-OP1-NCBD1080.webm');
    assert.equal(data.tracks[1].themeLabel, 'OP2');
  } finally { global.fetch = nativeFetch; }
});

test('music search completes with remaining providers when other providers hang', async () => {
  global.fetch = (url, options) => {
    if (url.includes('itunes.apple.com')) return Promise.resolve(json({results: [{
      trackName: 'Opening', artistName: 'Artist', previewUrl: 'https://audio-ssl.itunes.apple.com/preview.m4a'
    }]}));
    return new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), {once: true}));
  };
  try {
    const response = await nativeFetch(`${base}/api/music/search?q=opening`, {signal: AbortSignal.timeout(11000)});
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.songs.length, 1);
    assert.equal(data.songs[0].title, 'Opening');
  } finally { global.fetch = nativeFetch; }
});

test('external requests preserve supplied cancellation signals', async () => {
  const signal = new AbortController().signal;
  global.fetch = async (url, options) => {
    assert.equal(options.signal, signal);
    assert.equal(options.headers.Accept, 'application/json');
    assert.equal(options.headers['User-Agent'], 'Custom agent');
    return json({});
  };
  try { await fetchUpstream('https://api.jikan.moe/v4/anime', {signal, headers: {'User-Agent': 'Custom agent'}}); }
  finally { global.fetch = nativeFetch; }
});

test('audio and video proxies forward ranges and deliver delayed upstream bytes', async () => {
  const originalRequest = https.request;
  https.request = (options, callback) => {
    assert.equal(options.headers.Range, 'bytes=0-3');
    const request = new EventEmitter();
    let timer;
    request.end = () => {
      timer = setTimeout(() => {
        const response = Readable.from([Buffer.from('song')]);
        response.statusCode = 206;
        response.headers = {'content-type': 'audio/ogg', 'content-length': '4', 'content-range': 'bytes 0-3/100'};
        callback(response);
      }, 40);
    };
    request.destroy = () => clearTimeout(timer);
    return request;
  };
  try {
    for (const route of ['media', 'stream']) {
      const response = await nativeFetch(`${base}/api/${route}?u=${encodeURIComponent('https://a.animethemes.moe/song.ogg')}`, {
        headers: {Range: 'bytes=0-3'}, signal: AbortSignal.timeout(2000)
      });
      assert.equal(response.status, 206);
      assert.equal(response.headers.get('content-range'), 'bytes 0-3/100');
      assert.equal(await response.text(), 'song');
    }
  } finally { https.request = originalRequest; }
});

test('media redirects resolve relative locations and retain destination checks', async () => {
  const originalRequest = https.request;
  https.request = (options, callback) => {
    const request = new EventEmitter();
    request.end = () => queueMicrotask(() => callback({statusCode: 302, headers: {location: '/new.ogg'}}));
    request.destroy = () => {};
    return request;
  };
  try {
    const response = await nativeFetch(`${base}/api/media?u=${encodeURIComponent('https://a.animethemes.moe/old.ogg')}`, {redirect: 'manual'});
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), '/api/media?u=https%3A%2F%2Fa.animethemes.moe%2Fnew.ogg');
    const forbidden = await nativeFetch(`${base}/api/media?u=https://example.com/music.ogg`);
    assert.equal(forbidden.status, 403);
  } finally { https.request = originalRequest; }
});
