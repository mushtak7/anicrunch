const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function client(fetchImpl, hostname = 'anicrunch.page') {
  const location = {hostname, origin: `https://${hostname}`};
  const window = {location, API_BASE: ''};
  const storage = new Map();
  const context = vm.createContext({
    window, location, fetch: fetchImpl, console, URL, Date, AbortController, setTimeout, clearTimeout,
    localStorage: {getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value)}
  });
  vm.runInContext(fs.readFileSync('public/api-client.js', 'utf8'), context);
  return {window, storage};
}

test('known anime IDs request real details instead of caching incomplete sample data', async () => {
  const calls = [];
  const {window, storage} = client(async url => {
    calls.push(url);
    return {ok: true, json: async () => ({data: {mal_id: 9253, title: 'Live Steins;Gate', theme: {openings: ['Opening']}}})};
  });
  const response = await window.safeJikanFetch('https://api.jikan.moe/v4/anime/9253/full');
  assert.equal(response.data.title, 'Live Steins;Gate');
  assert.equal(response.data.theme.openings[0], 'Opening');
  assert.deepEqual(calls, ['https://anicrunch.page/api/jikan/anime/9253/full']);
  assert.equal(storage.has('anicrunch_cache_v2_https://api.jikan.moe/v4/anime/9253/full'), true);
});

test('same-origin Jikan requests work on alternate hosting domains', async () => {
  const calls = [];
  const {window} = client(async url => {
    calls.push(url);
    return {ok: true, json: async () => ({data: [{mal_id: 1, title: 'Cowboy Bebop'}]})};
  }, 'preview.example.test');
  const response = await window.safeJikanFetch('https://api.jikan.moe/v4/top/anime');
  assert.equal(response.data[0].title, 'Cowboy Bebop');
  assert.deepEqual(calls, ['https://preview.example.test/api/jikan/top/anime']);
});

test('upstream fallback responses cannot overwrite live cached data', async () => {
  const calls = [];
  const {window, storage} = client(async url => {
    calls.push(url);
    return {ok: true, json: async () => url.includes('/api/jikan/')
      ? {data: [{mal_id: 1, title: 'Sample'}], isFallback: true}
      : {data: [{mal_id: 1, title: 'Live title'}]}};
  });
  const response = await window.safeJikanFetch('https://api.jikan.moe/v4/top/anime');
  assert.equal(response.data[0].title, 'Live title');
  assert.equal(calls.length, 2);
  assert.equal([...storage.values()].some(value => value.includes('Sample')), false);
});

test('API routing uses same origin and preserves explicit hosting overrides', () => {
  const source = fs.readFileSync('public/layout.js', 'utf8').split('// Auto-inject')[0];
  for (const hostname of ['anicrunch.page', 'localhost', 'preview.example.test']) {
    const window = {};
    vm.runInNewContext(source, {window, location: {hostname}});
    assert.equal(window.API_BASE, '');
  }
  const window = {API_BASE: 'https://custom.example.test'};
  vm.runInNewContext(source, {window});
  assert.equal(window.API_BASE, 'https://custom.example.test');
  for (const path of ['vercel.json', 'public/vercel.json']) {
    const config = JSON.parse(fs.readFileSync(path, 'utf8'));
    assert.equal(config.routes[0].src, '/api/(.*)');
    assert.equal(config.routes[0].dest, 'https://anicrunch-backend.onrender.com/api/$1');
  }
});
