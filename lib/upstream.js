// Bound external API requests, including response-body reads, so one unavailable
// provider cannot leave discovery or music loading indefinitely.
function fetchUpstream(url, options = {}) {
  return fetch(url, {
    ...options,
    headers: {
      Accept: 'application/json',
      'User-Agent': 'AniCrunch/2.0 (contact@anicrunch.page)',
      ...options.headers
    },
    signal: options.signal || AbortSignal.timeout(8000)
  });
}

module.exports = { fetchUpstream };
