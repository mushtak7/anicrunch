// Define global API_BASE in a single shared location
// Use same-origin /api proxy on Vercel & local Express so auth cookies stay first-party;
// preserve an explicit window.API_BASE override for alternate hosting setups.
window.API_BASE = typeof window.API_BASE === "string"
  ? window.API_BASE
  : (typeof location !== "undefined" && location.protocol === "file:" ? "https://anicrunch-backend.onrender.com" : "");

// Shared deduplicated session lookup (prevents 2-3 duplicate /api/me requests per page load)
let sessionPromise = null;
window.getSessionUser = function(forceRefresh = false) {
  if (!sessionPromise || forceRefresh) {
    sessionPromise = fetch(`${window.API_BASE}/api/me`, { credentials: "include" })
      .then(r => (r.ok ? r.json() : { user: null }))
      .catch(() => ({ user: null }));
  }
  return sessionPromise;
};

// Shared escapeHtml helper
if (typeof window.escapeHtml !== "function") {
  window.escapeHtml = function(text) {
    if (text === null || text === undefined) return "";
    const div = document.createElement("div");
    div.textContent = String(text);
    return div.innerHTML;
  };
}

// Auto-inject api-client.js if safeJikanFetch is missing
if (typeof window.safeJikanFetch !== 'function' && !document.querySelector('script[src*="api-client.js"]')) {
  const apiClientScript = document.createElement('script');
  apiClientScript.src = '/api-client.js';
  apiClientScript.async = false;
  document.head.appendChild(apiClientScript);
}

// Shared image fallback helper
window.DEFAULT_POSTER_SVG = "data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22200%22%20height%3D%22300%22%20viewBox%3D%220%200%20200%20300%22%3E%3Crect%20width%3D%22100%25%22%20height%3D%22100%25%22%20fill%3D%22%231a1a2e%22%2F%3E%3Ctext%20x%3D%2250%25%22%20y%3D%2245%25%22%20fill%3D%22%23666%22%20font-size%3D%2228%22%20text-anchor%3D%22middle%22%3E%F0%9F%93%BA%3C%2Ftext%3E%3Ctext%20x%3D%2250%25%22%20y%3D%2260%25%22%20fill%3D%22%23888%22%20font-family%3D%22sans-serif%22%20font-size%3D%2212%22%20text-anchor%3D%22middle%22%3EPoster%20Unavailable%3C%2Ftext%3E%3C%2Fsvg%3E";

window.handleImageError = function(img) {
  if (!img) return;
  img.onerror = null;
  img.src = window.DEFAULT_POSTER_SVG;
};

// Global layout controller for AniCrunch
(function() {
  // 1. Initial theme selection (default to 'default' (dark))
  const savedTheme = localStorage.getItem("anicrunch_theme") || "default";
  if (savedTheme && savedTheme !== "default") {
    document.documentElement.classList.add(`theme-${savedTheme}`);
    if (document.body) {
      document.body.classList.add(`theme-${savedTheme}`);
    } else {
      document.addEventListener("DOMContentLoaded", () => {
        document.body.classList.add(`theme-${savedTheme}`);
      });
    }
  }

  // Run DOM rewrite once the body structure is parsed
  function initLayout() {
    if (document.body.classList.contains('layout-processed')) return;
    document.body.classList.add('layout-processed');

    // Skip wrapping standalone auth pages in the sidebar + media player shell
    const pathName = window.location.pathname;
    if (pathName === '/login.html' || pathName === '/signup.html') {
      document.body.classList.add('layout-ready');
      return;
    }

    // Find original structural nodes
    const origHeader = document.querySelector('header');
    const origFooter = document.querySelector('.site-footer');
    const origMobileNav = document.querySelector('.mobile-nav-bar');
    const spinOverlay = document.querySelector('.spin-overlay');
    const toast = document.querySelector('#toast');

    // Retrieve search container and authArea elements from original header
    let searchContainer = null;
    let authArea = null;
    if (origHeader) {
      searchContainer = origHeader.querySelector('.search-container');
      authArea = origHeader.querySelector('#authArea');
    }

    // Capture all original page content to wrap
    const contentNodes = [];
    Array.from(document.body.children).forEach(node => {
      // Do not move script tags, original header/footer/mobile-nav, overlays or layout nodes
      if (
        node.tagName !== 'SCRIPT' &&
        node !== origHeader &&
        node !== origFooter &&
        node !== origMobileNav &&
        node !== spinOverlay &&
        node !== toast &&
        !node.classList.contains('app-container')
      ) {
        contentNodes.push(node);
      }
    });

    // Create the new layout skeleton
    const appContainer = document.createElement('div');
    appContainer.className = 'app-container';

    // Build sidebar HTML
    const sidebarHtml = `
      <div class="sidebar-brand">
        <a href="/" class="logo">anicrunch</a>
      </div>
      <nav class="sidebar-menu">
        <a href="/" id="menuHome">
          <span class="menu-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg></span>
          <span class="menu-label">Home</span>
        </a>
        <a href="/catalog.html" id="menuAnime">
          <span class="menu-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="15" rx="2" ry="2"/><polyline points="17 2 12 7 7 2"/></svg></span>
          <span class="menu-label">Anime</span>
        </a>
        <a href="/manga.html" id="menuManga">
          <span class="menu-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg></span>
          <span class="menu-label">Manga</span>
        </a>
        <a href="/music.html" id="menuMusic">
          <span class="menu-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></span>
          <span class="menu-label">Music</span>
        </a>
        <a href="/tier-list.html" id="menuTierList">
          <span class="menu-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg></span>
          <span class="menu-label">Tier Lists</span>
        </a>
        <a href="/recommendations.html" id="menuRecs">
          <span class="menu-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg></span>
          <span class="menu-label">Recommendations</span>
        </a>
        <a href="/reviews.html" id="menuReviews">
          <span class="menu-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg></span>
          <span class="menu-label">Reviews</span>
        </a>
        <a href="/history.html" id="menuHistory">
          <span class="menu-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg></span>
          <span class="menu-label">History</span>
        </a>
        <div class="menu-group">
          <div class="menu-group-header">Others</div>
          <a href="/vibe-mixer.html" id="menuMixer">
            <span class="menu-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 2v7.31M14 9.3V1.99M8.5 2h7M14 9.3a6.5 6.5 0 1 1-4 0"/></svg></span>
            <span class="menu-label">Vibe Mixer</span>
          </a>
          <a href="/quiz.html" id="menuQuiz">
            <span class="menu-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="7"/><polyline points="8.21 13.89 7 23 12 20 17 23 15.79 13.88"/></svg></span>
            <span class="menu-label">Trivia Arena</span>
          </a>
          <a href="/schedule.html" id="menuSchedule">
            <span class="menu-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg></span>
            <span class="menu-label">Schedule</span>
          </a>
        </div>
      </nav>
      <div class="sidebar-footer">
        <div id="sidebarUserArea" style="font-size: 13px; color: var(--muted); text-align: center;"></div>
      </div>
    `;

    const sidebarNav = document.createElement('aside');
    sidebarNav.className = 'sidebar-nav';
    sidebarNav.id = 'sidebarNav';
    sidebarNav.innerHTML = sidebarHtml;

    // Build main wrapper
    const mainWrapper = document.createElement('div');
    mainWrapper.className = 'main-content-wrapper';

    // Build modern top header
    const topHeader = document.createElement('header');
    topHeader.className = 'top-header';

    const hamburgerBtn = document.createElement('button');
    hamburgerBtn.className = 'hamburger-btn';
    hamburgerBtn.id = 'sidebarToggleBtn';
    hamburgerBtn.setAttribute('aria-label', 'Toggle Menu');
    hamburgerBtn.innerHTML = '☰';

    const headerSearchTarget = document.createElement('div');
    headerSearchTarget.className = 'top-header-search';

    const headerActions = document.createElement('div');
    headerActions.className = 'top-header-actions';
    // Theme toggle button
    const themeBtn = document.createElement('button');
    themeBtn.className = 'header-action-btn';
    themeBtn.id = 'themeToggleBtn';
    themeBtn.setAttribute('aria-label', 'Toggle Visual Theme');
    themeBtn.title = 'Switch Theme (Sakura, Cyberpunk, OLED, Dark)';
    themeBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';

    // Watchlist quick button
    const watchlistBtn = document.createElement('a');
    watchlistBtn.href = '/watchlist.html';
    watchlistBtn.className = 'header-action-btn';
    watchlistBtn.id = 'watchlistHeaderBtn';
    watchlistBtn.setAttribute('aria-label', 'Watchlist');
    watchlistBtn.title = 'My Watchlist';
    watchlistBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>';

    // Target wrapper for original authentication
    const authTarget = document.createElement('div');
    authTarget.id = 'authAreaTarget';

    headerActions.appendChild(themeBtn);
    headerActions.appendChild(watchlistBtn);
    headerActions.appendChild(authTarget);

    topHeader.appendChild(hamburgerBtn);
    topHeader.appendChild(headerSearchTarget);
    topHeader.appendChild(headerActions);

    // Build content panel (avoid nesting duplicate <main> inside <main>)
    const pageContainer = document.createElement('div');
    pageContainer.className = 'page-container';
    pageContainer.id = 'pageContainer';

    // Assemble new DOM tree
    mainWrapper.appendChild(topHeader);
    mainWrapper.appendChild(pageContainer);

    appContainer.appendChild(sidebarNav);
    appContainer.appendChild(mainWrapper);

    // Move content nodes inside the new page container (prevent double padding on nested .page-container)
    contentNodes.forEach(node => {
      if (node.classList && node.classList.contains('page-container')) {
        node.style.padding = '0';
      }
      pageContainer.appendChild(node);
    });

    // Inject layout container into body
    document.body.prepend(appContainer);

    // Move existing search & auth element to maintain references
    if (searchContainer) {
      headerSearchTarget.appendChild(searchContainer);
    }
    if (authArea) {
      authTarget.appendChild(authArea);
    }

    // Remove original header/footer/mobile-nav from outer body
    if (origHeader) origHeader.remove();
    if (origFooter) pageContainer.appendChild(origFooter);
    if (origMobileNav) origMobileNav.remove(); // Relocated inside the desktop-grade sidebar layout

    // Add search listener inside top header search if search input has placeholder change
    const innerSearch = headerSearchTarget.querySelector('#search');
    if (innerSearch) {
      innerSearch.placeholder = "Search anime, manga, and reviews...";
    }

    // Mobile hamburger menu toggle handler
    hamburgerBtn.onclick = (e) => {
      e.stopPropagation();
      sidebarNav.classList.toggle('sidebar-open');
    };

    document.addEventListener('click', (e) => {
      if (!sidebarNav.contains(e.target) && !hamburgerBtn.contains(e.target)) {
        sidebarNav.classList.remove('sidebar-open');
      }
    });

    // Theme toggle cycle: sakura -> cyberpunk -> oled -> default (dark)
    const themes = ["sakura", "cyberpunk", "oled", "default"];
    themeBtn.onclick = () => {
      let currentTheme = localStorage.getItem("anicrunch_theme") || "default";
      let currentIndex = themes.indexOf(currentTheme);
      let nextIndex = (currentIndex + 1) % themes.length;
      let nextTheme = themes[nextIndex];

      localStorage.setItem("anicrunch_theme", nextTheme);

      // Clear existing theme classes
      themes.forEach(t => {
        document.documentElement.classList.remove(`theme-${t}`);
        document.body.classList.remove(`theme-${t}`);
      });

      // Apply next theme
      if (nextTheme !== "default") {
        document.documentElement.classList.add(`theme-${nextTheme}`);
        document.body.classList.add(`theme-${nextTheme}`);
      }

      // Show toast confirmation (create toast lazily if page lacks #toast)
      let toastEl = document.getElementById("toast");
      if (!toastEl) {
        toastEl = document.createElement("div");
        toastEl.id = "toast";
        toastEl.className = "toast";
        toastEl.setAttribute("role", "alert");
        toastEl.setAttribute("aria-live", "polite");
        toastEl.innerHTML = '<span class="toast-icon"></span><span class="toast-message"></span><div class="toast-progress"></div>';
        document.body.appendChild(toastEl);
      }
      if (typeof window.showToast === "function") {
        window.showToast(`Theme changed to: ${nextTheme.toUpperCase()}`, "info");
      } else {
        const toastMsg = toastEl.querySelector(".toast-message");
        const toastIcon = toastEl.querySelector(".toast-icon");
        if (toastMsg) toastMsg.textContent = `Theme changed to: ${nextTheme.toUpperCase()}`;
        if (toastIcon) toastIcon.textContent = 'ℹ';
        toastEl.className = 'toast toast-info';
        clearTimeout(window.__layoutToastTimer);
        requestAnimationFrame(() => toastEl.classList.add("show"));
        window.__layoutToastTimer = setTimeout(() => toastEl.classList.remove("show"), 2000);
      }
    };

    // Highlight current active page in sidebar menu
    const currentPath = window.location.pathname;
    const menuItems = [
      { id: 'menuHome', paths: ['/', '/index.html'] },
      { id: 'menuAnime', paths: ['/catalog.html', '/anime.html'], prefix: '/anime/' },
      { id: 'menuManga', paths: ['/manga.html'] },
      { id: 'menuMusic', paths: ['/music.html'] },
      { id: 'menuTierList', paths: ['/tier-list.html'] },
      { id: 'menuRecs', paths: ['/recommendations.html'] },
      { id: 'menuReviews', paths: ['/reviews.html'] },
      { id: 'menuHistory', paths: ['/history.html'] },
      { id: 'menuMixer', paths: ['/vibe-mixer.html'] },
      { id: 'menuQuiz', paths: ['/quiz.html'] },
      { id: 'menuSchedule', paths: ['/schedule.html', '/recent-episodes.html'] }
    ];

    menuItems.forEach(item => {
      const el = document.getElementById(item.id);
      if (el) {
        const isActive = item.paths.includes(currentPath) || (item.prefix && currentPath.startsWith(item.prefix));
        el.classList.toggle('active', Boolean(isActive));
      }
    });

    // Populate Sidebar profile display using deduplicated session lookup
    window.getSessionUser()
      .then(d => {
        const footerAreaNode = document.getElementById('sidebarUserArea');
        if (footerAreaNode) {
          if (d && d.user) {
            footerAreaNode.innerHTML = `Signed in as <strong style="color:var(--accent);" id="sidebarUsername"></strong>`;
            const usernameEl = document.getElementById('sidebarUsername');
            if (usernameEl) usernameEl.textContent = d.user.username;
          } else {
            footerAreaNode.innerHTML = `<a href="/login.html" style="text-decoration:none; color:var(--muted); font-weight:600;">Sign In</a>`;
          }
        }
      });

    /* =====================
       NEXT-GEN PERSISTENT MEDIA ENGINE (AUDIO + VIDEO)
     ===================== */
    const playerHtml = `
      <!-- Floating Main Music Bar -->
      <div id="floatingMusicPlayer" class="floating-music-player">
        <!-- Visualizer Background Overlay Canvas -->
        <canvas id="playerVisualizerCanvas" class="player-visualizer-canvas"></canvas>

        <div class="player-left-col">
          <div class="player-poster-wrap" onclick="toggleVideoMode()">
            <img id="playerPoster" src="/favicon.png" alt="" class="player-poster">
            <div class="player-poster-hover"><svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg></div>
          </div>
          <div class="player-info">
            <div class="player-title-row">
              <span id="playerTrack" class="player-track">Not Playing</span>
              <span id="playerThemeBadge" class="player-theme-badge" style="display:none;">OP1</span>
            </div>
            <div id="playerAnime" class="player-anime">-</div>
          </div>
        </div>

        <!-- Center Controls & Scrubbing Bar -->
        <div class="player-center-col">
          <div class="player-btn-row">
            <button id="playerShuffleBtn" class="player-btn-icon" title="Shuffle" onclick="togglePlayerShuffle()"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/></svg></button>
            <button id="playerPrevBtn" class="player-btn-icon" title="Previous Track" onclick="playPrevTrack()"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="19 20 9 12 19 4 19 20"/><line x1="5" y1="19" x2="5" y2="5" stroke="currentColor" stroke-width="2"/></svg></button>
            <button id="playerPlayPauseBtn" class="player-btn-play" title="Play / Pause" onclick="togglePlayerPlay()">▶</button>
            <button id="playerNextBtn" class="player-btn-icon" title="Next Track" onclick="playNextTrack()"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" y1="5" x2="19" y2="19" stroke="currentColor" stroke-width="2"/></svg></button>
            <button id="playerRepeatBtn" class="player-btn-icon" title="Repeat" onclick="cyclePlayerRepeat()"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg></button>
          </div>
          <div class="player-scrub-row">
            <span id="playerCurrentTime" class="player-time">0:00</span>
            <input type="range" id="playerSeek" class="player-seek-slider" min="0" max="100" value="0" step="0.1">
            <span id="playerTotalTime" class="player-time">0:00</span>
          </div>
        </div>

        <!-- Right Volume & Mode Toggles -->
        <div class="player-right-col">
          <button id="playerVideoToggle" class="player-feature-btn" title="Toggle OP/ED Video Mode" onclick="toggleVideoMode()">
            <span class="feature-label">Video</span>
          </button>
          <button id="playerVisualizerToggle" class="player-feature-btn" title="Toggle Audio Visualizer" onclick="toggleVisualizer()">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>
          </button>
          <button id="playerQueueToggle" class="player-feature-btn" title="Queue List" onclick="toggleQueueDrawer()">
            <span class="feature-label">Queue</span> <span id="playerQueueCount" class="queue-count-badge" style="display:none;">0</span>
          </button>

          <div class="player-volume-wrap">
            <button id="playerMuteBtn" class="player-btn-icon" title="Mute/Unmute" onclick="togglePlayerMute()"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"/></svg></button>
            <input type="range" id="playerVolume" class="player-volume-slider" min="0" max="1" step="0.02" value="1">
          </div>

          <button class="player-close-btn" onclick="closeMusicPlayer()" title="Close Player">✕</button>
        </div>
      </div>

      <!-- Floating OP/ED Video Surface Window -->
      <div id="floatingVideoSurface" class="floating-video-surface" style="display: none;">
        <div class="video-surface-header">
          <div class="video-header-title">
            <span id="videoHeaderAnime">Anime</span> • <span id="videoHeaderTrack">Opening Theme</span>
          </div>
          <div class="video-header-controls">
            <button class="video-ctrl-btn" onclick="toggleVideoFullscreen()" title="Fullscreen">⛶</button>
            <button class="video-ctrl-btn" onclick="toggleVideoMode(false)" title="Hide Video (Audio Only)">✕</button>
          </div>
        </div>
        <div class="video-media-host" id="videoMediaHost">
          <!-- The single persistent <video> element will be mounted here in video mode -->
        </div>
      </div>

      <!-- Queue Slide-out Drawer -->
      <div id="playerQueueDrawer" class="player-queue-drawer" style="display: none;">
        <div class="queue-drawer-header">
          <div style="font-weight: 700; font-size: 15px; color: white; display: flex; align-items: center; gap: 6px;">
            Upcoming Queue (<span id="queueDrawerCount">0</span>)
          </div>
          <div style="display: flex; gap: 8px;">
            <button class="queue-action-btn" onclick="clearPlayerQueue()">Clear</button>
            <button class="queue-action-btn" onclick="toggleQueueDrawer(false)">✕</button>
          </div>
        </div>
        <div id="queueDrawerList" class="queue-drawer-list">
          <div style="color: var(--muted); text-align: center; padding: 30px 10px; font-size: 13px;">Queue is empty. Select tracks from the library or start Radio mode!</div>
        </div>
      </div>

      <!-- Hidden Media Element Parking Zone -->
      <div id="mediaElementParking" style="display: none !important;">
        <video id="sharedMediaVideo" playsinline preload="auto" crossorigin="anonymous"></video>
      </div>
    `;

    // Inject styles
    const playerStyles = `
      .floating-music-player {
        position: fixed;
        bottom: 24px;
        left: 50%;
        transform: translate(-50%, 150%);
        width: min(960px, calc(100% - 32px));
        background: rgba(14, 15, 23, 0.96);
        backdrop-filter: blur(30px);
        -webkit-backdrop-filter: blur(30px);
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 18px;
        box-shadow: 0 20px 50px rgba(0, 0, 0, 0.8), 0 0 25px rgba(255, 127, 17, 0.2);
        display: grid;
        grid-template-columns: 240px 1fr 240px;
        align-items: center;
        gap: 16px;
        padding: 10px 18px;
        transition: transform 0.4s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.3s ease;
        z-index: 25000;
        overflow: hidden;
      }
      .floating-music-player.active {
        transform: translate(-50%, 0);
      }
      .player-visualizer-canvas {
        position: absolute;
        bottom: 0;
        left: 0;
        width: 100%;
        height: 100%;
        pointer-events: none;
        opacity: 0.22;
        z-index: 0;
      }
      .player-left-col, .player-center-col, .player-right-col {
        position: relative;
        z-index: 2;
      }
      .player-left-col {
        display: flex;
        align-items: center;
        gap: 12px;
        min-width: 0;
      }
      .player-poster-wrap {
        position: relative;
        width: 44px;
        height: 44px;
        border-radius: 10px;
        overflow: hidden;
        flex-shrink: 0;
        cursor: pointer;
        box-shadow: 0 4px 12px rgba(0,0,0,0.4);
      }
      .player-poster {
        width: 100%;
        height: 100%;
        object-fit: cover;
      }
      .player-poster-hover {
        position: absolute;
        inset: 0;
        background: rgba(0, 0, 0, 0.6);
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 16px;
        opacity: 0;
        transition: opacity 0.2s;
      }
      .player-poster-wrap:hover .player-poster-hover {
        opacity: 1;
      }
      .player-info {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
      }
      .player-title-row {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
      }
      .player-track {
        font-size: 13px;
        font-weight: 700;
        color: #ffffff;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .player-theme-badge {
        font-size: 9px;
        font-weight: 800;
        background: #ff7f11;
        color: #ffffff;
        padding: 2px 6px;
        border-radius: 4px;
        letter-spacing: 0.5px;
        flex-shrink: 0;
      }
      .player-anime {
        font-size: 11px;
        color: #94a3b8;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .player-center-col {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 4px;
      }
      .player-btn-row {
        display: flex;
        align-items: center;
        gap: 12px;
      }
      .player-btn-icon {
        background: none;
        border: none;
        color: #94a3b8;
        cursor: pointer;
        font-size: 15px;
        padding: 4px;
        transition: all 0.2s;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .player-btn-icon:hover {
        color: #ffffff;
        transform: scale(1.1);
      }
      .player-btn-icon.active {
        color: #ff7f11;
      }
      .player-btn-play {
        width: 36px;
        height: 36px;
        border-radius: 50%;
        background: #ff7f11;
        border: none;
        color: white;
        font-size: 14px;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        transition: transform 0.2s, box-shadow 0.2s;
        box-shadow: 0 4px 14px rgba(255, 127, 17, 0.4);
      }
      .player-btn-play:hover {
        transform: scale(1.08);
      }
      .player-scrub-row {
        display: flex;
        align-items: center;
        gap: 8px;
        width: 100%;
      }
      .player-time {
        font-size: 11px;
        font-weight: 600;
        color: #64748b;
        min-width: 32px;
        font-variant-numeric: tabular-nums;
      }
      .player-seek-slider {
        flex-grow: 1;
        height: 4px;
        -webkit-appearance: none;
        appearance: none;
        background: rgba(255, 255, 255, 0.15);
        border-radius: 4px;
        outline: none;
        cursor: pointer;
      }
      .player-seek-slider::-webkit-slider-thumb {
        -webkit-appearance: none;
        width: 12px;
        height: 12px;
        border-radius: 50%;
        background: #ff7f11;
        box-shadow: 0 0 6px rgba(255, 127, 17, 0.6);
        cursor: pointer;
      }
      .player-right-col {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 10px;
      }
      .player-feature-btn {
        background: rgba(255, 255, 255, 0.06);
        border: 1px solid rgba(255, 255, 255, 0.08);
        color: #e2e8f0;
        border-radius: 8px;
        padding: 5px 8px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        display: flex;
        align-items: center;
        gap: 4px;
        position: relative;
        transition: all 0.2s;
      }
      .player-feature-btn:hover, .player-feature-btn.active {
        background: rgba(255, 127, 17, 0.2);
        border-color: #ff7f11;
        color: #ff7f11;
      }
      .queue-count-badge {
        background: #ff7f11;
        color: white;
        font-size: 9px;
        border-radius: 10px;
        padding: 1px 5px;
      }
      .player-volume-wrap {
        display: flex;
        align-items: center;
        gap: 4px;
      }
      .player-volume-slider {
        width: 60px;
        height: 4px;
        -webkit-appearance: none;
        appearance: none;
        background: rgba(255, 255, 255, 0.15);
        border-radius: 4px;
        outline: none;
        cursor: pointer;
      }
      .player-volume-slider::-webkit-slider-thumb {
        -webkit-appearance: none;
        width: 10px;
        height: 10px;
        border-radius: 50%;
        background: #e2e8f0;
      }
      .player-close-btn {
        background: none;
        border: none;
        color: #64748b;
        cursor: pointer;
        font-size: 16px;
        padding: 4px;
        transition: color 0.2s;
      }
      .player-close-btn:hover {
        color: white;
      }

      /* Floating Video Surface */
      .floating-video-surface {
        position: fixed;
        bottom: 110px;
        right: 30px;
        width: 440px;
        height: 260px;
        background: #090a10;
        border: 1px solid rgba(255, 255, 255, 0.2);
        border-radius: 16px;
        box-shadow: 0 20px 60px rgba(0, 0, 0, 0.9), 0 0 35px rgba(255, 127, 17, 0.25);
        z-index: 25005;
        display: flex;
        flex-direction: column;
        overflow: hidden;
        animation: floatVideoIn 0.3s cubic-bezier(0.16, 1, 0.3, 1);
      }
      @keyframes floatVideoIn {
        from { opacity: 0; transform: scale(0.9) translateY(20px); }
        to { opacity: 1; transform: scale(1) translateY(0); }
      }
      .video-surface-header {
        background: rgba(15, 16, 26, 0.95);
        padding: 8px 12px;
        display: flex;
        justify-content: space-between;
        align-items: center;
        border-bottom: 1px solid rgba(255, 255, 255, 0.1);
      }
      .video-header-title {
        font-size: 12px;
        font-weight: 600;
        color: #e2e8f0;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: 320px;
      }
      .video-header-controls {
        display: flex;
        gap: 6px;
      }
      .video-ctrl-btn {
        background: none;
        border: none;
        color: #94a3b8;
        cursor: pointer;
        font-size: 14px;
        padding: 2px 6px;
        border-radius: 4px;
      }
      .video-ctrl-btn:hover {
        background: rgba(255, 255, 255, 0.1);
        color: white;
      }
      .video-media-host {
        flex-grow: 1;
        width: 100%;
        height: calc(100% - 36px);
        background: black;
        position: relative;
      }
      .video-media-host video {
        width: 100%;
        height: 100%;
        object-fit: contain;
        background: black;
      }

      /* Queue Slide-out Drawer */
      .player-queue-drawer {
        position: fixed;
        bottom: 110px;
        right: 30px;
        width: 360px;
        max-height: 420px;
        background: rgba(15, 16, 26, 0.98);
        backdrop-filter: blur(25px);
        -webkit-backdrop-filter: blur(25px);
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 16px;
        box-shadow: 0 20px 45px rgba(0, 0, 0, 0.8);
        z-index: 25006;
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      .queue-drawer-header {
        padding: 14px 16px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
      .queue-action-btn {
        background: rgba(255, 255, 255, 0.08);
        border: none;
        color: #94a3b8;
        padding: 4px 10px;
        border-radius: 6px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
      }
      .queue-action-btn:hover {
        background: rgba(255, 255, 255, 0.15);
        color: white;
      }
      .queue-drawer-list {
        flex-grow: 1;
        overflow-y: auto;
        padding: 10px;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .queue-item {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 8px 10px;
        border-radius: 8px;
        background: rgba(255, 255, 255, 0.03);
        border: 1px solid transparent;
        cursor: pointer;
        transition: all 0.2s;
      }
      .queue-item:hover {
        background: rgba(255, 255, 255, 0.08);
        border-color: rgba(255, 127, 17, 0.3);
      }
      .queue-item.active {
        background: rgba(255, 127, 17, 0.15);
        border-color: #ff7f11;
      }
      .queue-item-thumb {
        width: 32px;
        height: 32px;
        border-radius: 6px;
        object-fit: cover;
      }
      .queue-item-info {
        flex-grow: 1;
        min-width: 0;
      }
      .queue-item-title {
        font-size: 12px;
        font-weight: 600;
        color: white;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .queue-item-sub {
        font-size: 10px;
        color: #94a3b8;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      @media (max-width: 768px) {
        .floating-music-player {
          grid-template-columns: 1fr auto;
          grid-template-rows: auto auto;
          gap: 10px;
          padding: 12px;
          width: calc(100% - 24px);
          bottom: 12px;
        }
        .player-center-col {
          grid-column: 1 / -1;
          order: 2;
        }
        .player-right-col {
          order: 1;
        }
        .player-volume-wrap, .feature-label {
          display: none;
        }
        .floating-video-surface {
          width: calc(100% - 24px);
          right: 12px;
          bottom: 130px;
          height: 220px;
        }
        .player-queue-drawer {
          width: calc(100% - 24px);
          right: 12px;
          bottom: 130px;
        }
      }
    `;

    const styleEl = document.createElement("style");
    styleEl.textContent = playerStyles;
    document.head.appendChild(styleEl);

    // Inject player markup into DOM
    const playerWrapper = document.createElement("div");
    playerWrapper.innerHTML = playerHtml;
    while (playerWrapper.children.length > 0) {
      document.body.appendChild(playerWrapper.firstElementChild);
    }

    /* =====================
       PLAYER STATE & CONTROLS
    ===================== */
    const mediaEl = document.getElementById("sharedMediaVideo");
    const playerEl = document.getElementById("floatingMusicPlayer");
    const posterEl = document.getElementById("playerPoster");
    const trackEl = document.getElementById("playerTrack");
    const animeEl = document.getElementById("playerAnime");
    const badgeEl = document.getElementById("playerThemeBadge");
    const playPauseBtn = document.getElementById("playerPlayPauseBtn");
    const seekSlider = document.getElementById("playerSeek");
    const currentTimeEl = document.getElementById("playerCurrentTime");
    const totalTimeEl = document.getElementById("playerTotalTime");
    const volumeSlider = document.getElementById("playerVolume");
    const muteBtn = document.getElementById("playerMuteBtn");
    const repeatBtn = document.getElementById("playerRepeatBtn");
    const shuffleBtn = document.getElementById("playerShuffleBtn");
    const videoSurface = document.getElementById("floatingVideoSurface");
    const videoHost = document.getElementById("videoMediaHost");
    const videoToggleBtn = document.getElementById("playerVideoToggle");
    const parkingHost = document.getElementById("mediaElementParking");
    const visualizerCanvas = document.getElementById("playerVisualizerCanvas");
    const visualizerToggleBtn = document.getElementById("playerVisualizerToggle");
    const queueDrawer = document.getElementById("playerQueueDrawer");
    const queueCountBadge = document.getElementById("playerQueueCount");
    const queueDrawerCount = document.getElementById("queueDrawerCount");
    const queueDrawerList = document.getElementById("queueDrawerList");

    let currentTrack = null;
    let playQueue = [];
    let queueIndex = 0;
    let isVideoMode = false;
    let isVisualizerActive = true;
    let repeatMode = 'off'; // 'off' | 'all' | 'one'
    let isShuffled = false;
    let isRadioMode = false;

    // Web Audio API Setup (only runs rAF while actually playing & visible)
    let audioCtx = null;
    let audioSrcNode = null;
    let analyserNode = null;
    let isAudioGraphSetup = false;
    let visualizerRafId = null;
    let pendingMetadataHandler = null;
    let cachedCanvasW = 0;
    let cachedCanvasH = 0;
    let visualizerFreqData = null;

    function syncVisualizerCanvasSize() {
      if (!visualizerCanvas) return;
      const w = visualizerCanvas.offsetWidth;
      const h = visualizerCanvas.offsetHeight;
      if (w > 0 && h > 0 && (w !== cachedCanvasW || h !== cachedCanvasH)) {
        cachedCanvasW = w;
        cachedCanvasH = h;
        visualizerCanvas.width = w;
        visualizerCanvas.height = h;
      }
    }

    function stopVisualizerLoop() {
      if (visualizerRafId !== null) {
        cancelAnimationFrame(visualizerRafId);
        visualizerRafId = null;
      }
      if (visualizerCanvas && cachedCanvasW > 0 && cachedCanvasH > 0) {
        const ctx = visualizerCanvas.getContext("2d");
        ctx.clearRect(0, 0, cachedCanvasW, cachedCanvasH);
      }
    }

    function startVisualizerLoop() {
      if (!visualizerCanvas || !isVisualizerActive || !analyserNode || mediaEl.paused || document.hidden) return;
      if (visualizerRafId !== null) return;
      syncVisualizerCanvasSize();
      const ctx = visualizerCanvas.getContext("2d");
      if (!visualizerFreqData) {
        visualizerFreqData = new Uint8Array(analyserNode.frequencyBinCount);
      }

      function render() {
        if (!isVisualizerActive || !analyserNode || mediaEl.paused || document.hidden) {
          visualizerRafId = null;
          ctx.clearRect(0, 0, cachedCanvasW, cachedCanvasH);
          return;
        }
        analyserNode.getByteFrequencyData(visualizerFreqData);
        ctx.clearRect(0, 0, cachedCanvasW, cachedCanvasH);
        const len = visualizerFreqData.length;
        const barWidth = (cachedCanvasW / len) * 2;
        let x = 0;
        for (let i = 0; i < len; i++) {
          const norm = visualizerFreqData[i] / 255;
          const barHeight = norm * cachedCanvasH * 0.7;
          ctx.fillStyle = `rgba(255, 127, 17, ${0.15 + norm * 0.35})`;
          ctx.fillRect(x, cachedCanvasH - barHeight, barWidth - 1, barHeight);
          x += barWidth;
        }
        visualizerRafId = requestAnimationFrame(render);
      }
      visualizerRafId = requestAnimationFrame(render);
    }

    if (typeof ResizeObserver === "function" && visualizerCanvas) {
      new ResizeObserver(() => syncVisualizerCanvasSize()).observe(visualizerCanvas);
    }
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) stopVisualizerLoop();
      else if (!mediaEl.paused && isVisualizerActive) startVisualizerLoop();
    });

    function initAudioGraph() {
      if (isAudioGraphSetup) return;
      try {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextClass) return;
        audioCtx = new AudioContextClass();
        audioSrcNode = audioCtx.createMediaElementSource(mediaEl);
        analyserNode = audioCtx.createAnalyser();
        analyserNode.fftSize = 128;

        audioSrcNode.connect(analyserNode);
        analyserNode.connect(audioCtx.destination);
        isAudioGraphSetup = true;
      } catch (err) {
        console.warn("Web Audio API visualizer init skipped (CORS or autoplay constraint):", err.message);
      }
    }

    function resolveAbsoluteUrl(url) {
      try {
        return new URL(url, window.location.href).href;
      } catch (_) {
        return url;
      }
    }

    function clearPendingMetadataListener() {
      if (pendingMetadataHandler) {
        mediaEl.removeEventListener('loadedmetadata', pendingMetadataHandler);
        pendingMetadataHandler = null;
      }
    }

    // Helper for radio mode control
    window.setPlayerRadioMode = function(enabled) {
      isRadioMode = Boolean(enabled);
    };

    // Append a track to queue without interrupting current playback
    window.addToPlayerQueue = function(track) {
      if (!track) return false;
      const exists = playQueue.some(t =>
        (track.key && t.key && t.key === track.key) ||
        (t.title === track.title && t.animeTitle === track.animeTitle)
      );
      if (!exists) {
        playQueue.push(track);
        updateQueueUI();
      }
      return true;
    };

    // Media URL Proxy Resolver
    window.proxyMediaUrl = function(rawUrl, source) {
      if (!rawUrl) return "";
      if (rawUrl.startsWith("/music/") || rawUrl.startsWith("/api/")) {
        return rawUrl.startsWith("http") ? rawUrl : (window.API_BASE + rawUrl);
      }
      if (source === "animethemes" || source === "themesmoe" || source === "openingsmoe" || rawUrl.includes("animethemes.moe") || rawUrl.includes("openings.moe")) {
        return `${window.API_BASE}/api/media?u=${encodeURIComponent(rawUrl)}`;
      }
      if (source === "itunes" || rawUrl.includes("apple.com") || rawUrl.includes("mzstatic.com")) {
        return `${window.API_BASE}/api/stream?u=${encodeURIComponent(rawUrl)}`;
      }
      return rawUrl;
    };

    // Format seconds into MM:SS
    function formatSec(s) {
      if (isNaN(s) || s < 0) return "0:00";
      const m = Math.floor(s / 60);
      const sec = Math.floor(s % 60);
      return `${m}:${sec.toString().padStart(2, '0')}`;
    }

    // Expose Global Track Player
    window.playThemeTrack = function(track, newQueue = null, startIndex = 0, startInVideoMode = false) {
      if (!track) return;
      currentTrack = track;

      if (startInVideoMode && track.videoUrl) {
        isVideoMode = true;
      }

      if (newQueue && Array.isArray(newQueue) && newQueue.length > 0) {
        playQueue = [...newQueue];
        queueIndex = startIndex;
      } else if (!playQueue.some(t => t.title === track.title && t.animeTitle === track.animeTitle)) {
        playQueue.push(track);
        queueIndex = playQueue.length - 1;
      }

      updateQueueUI();

      // Determine appropriate audio/video source URL
      const streamSource = isVideoMode && track.videoUrl ? track.videoUrl : (track.audioUrl || track.url || track.videoUrl);
      const finalUrl = window.proxyMediaUrl(streamSource, track.source);

      if (!finalUrl) {
        if (typeof window.showToast === "function") {
          window.showToast("No playable audio or video stream available for this theme.", "warning");
        }
        return;
      }

      // Update UI elements
      trackEl.textContent = track.title || "Theme";
      animeEl.textContent = track.animeTitle || track.anime || "Anime";
      posterEl.src = track.artwork || track.poster || "/favicon.png";

      if (track.themeLabel) {
        badgeEl.textContent = track.themeLabel + (track.resolution ? ` • ${track.resolution}` : '');
        badgeEl.style.display = "inline-block";
      } else {
        badgeEl.style.display = "none";
      }

      // Update Video Header
      const vAnime = document.getElementById("videoHeaderAnime");
      const vTrack = document.getElementById("videoHeaderTrack");
      if (vAnime) vAnime.textContent = track.animeTitle || "Anime";
      if (vTrack) vTrack.textContent = track.title || "Theme";

      // Video surface placement
      if (isVideoMode) {
        videoHost.appendChild(mediaEl);
        videoSurface.style.display = "flex";
        videoToggleBtn.classList.add("active");
      } else {
        parkingHost.appendChild(mediaEl);
        videoSurface.style.display = "none";
        videoToggleBtn.classList.remove("active");
      }

      // Set media source safely (avoid reloading identical absolute URL)
      clearPendingMetadataListener();
      const targetAbsUrl = resolveAbsoluteUrl(finalUrl);
      if (mediaEl.src !== targetAbsUrl) {
        mediaEl.src = finalUrl;
      }
      playerEl.classList.add("active");

      // Auto-unlock Web Audio API context (only when proxied/same-origin so CORS never silences playback)
      const isCorsSafe = finalUrl.startsWith("/") || finalUrl.startsWith(window.location.origin) || finalUrl.includes("/api/media") || finalUrl.includes("/api/stream");
      if (isCorsSafe) {
        if (audioCtx && audioCtx.state === "suspended") {
          audioCtx.resume().catch(() => {});
        } else if (!isAudioGraphSetup) {
          initAudioGraph();
        }
      }

      mediaEl.play().catch(e => console.log("Playback interaction required:", e.message));

      // Native MediaSession API integration
      if ('mediaSession' in navigator) {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: track.title,
          artist: track.artist || "AnimeThemes",
          album: track.animeTitle || "AniCrunch",
          artwork: [
            { src: track.artwork || '/favicon.png', sizes: '512x512', type: 'image/png' }
          ]
        });
        navigator.mediaSession.setActionHandler('play', () => mediaEl.play());
        navigator.mediaSession.setActionHandler('pause', () => mediaEl.pause());
        navigator.mediaSession.setActionHandler('previoustrack', () => playPrevTrack());
        navigator.mediaSession.setActionHandler('nexttrack', () => playNextTrack());
      }

      // Log play count
      if (track.url || track.key) {
        fetch(`${API_BASE}/api/music/play`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: track.url || track.key })
        }).catch(() => {});
      }

      window.dispatchEvent(new CustomEvent("anicrunch_player_change", { detail: { track, isPlaying: true } }));
    };

    window.getCurrentThemeTrack = function() {
      return currentTrack;
    };

    window.isThemePlayerPlaying = function() {
      return mediaEl ? !mediaEl.paused : false;
    };

    // Backward-compatible alias
    window.playLocalSong = function(track) {
      window.playThemeTrack({
        ...track,
        animeTitle: track.anime || "Local Library",
        audioUrl: track.url,
        source: track.url?.includes("http") ? "itunes" : "local"
      });
    };

    // Video Mode Toggle (Preserving exact playback timestamp!)
    window.toggleVideoMode = function(forceState = null) {
      if (!currentTrack) return;
      isVideoMode = typeof forceState === "boolean" ? forceState : !isVideoMode;

      videoToggleBtn.classList.toggle("active", isVideoMode);

      if (isVideoMode) {
        // Move persistent <video> element to visible floating video surface
        videoHost.appendChild(mediaEl);
        videoSurface.style.display = "flex";

        // If track has full video, switch src to video with seamless position resume
        if (currentTrack.videoUrl) {
          const curTime = mediaEl.currentTime;
          const wasPlaying = !mediaEl.paused;
          const videoProxyUrl = window.proxyMediaUrl(currentTrack.videoUrl, currentTrack.source || "animethemes");
          const videoAbsUrl = resolveAbsoluteUrl(videoProxyUrl);

          if (mediaEl.src !== videoAbsUrl) {
            clearPendingMetadataListener();
            mediaEl.src = videoProxyUrl;
            pendingMetadataHandler = function onLoaded() {
              clearPendingMetadataListener();
              mediaEl.currentTime = curTime;
              if (wasPlaying) mediaEl.play().catch(()=>{});
            };
            mediaEl.addEventListener('loadedmetadata', pendingMetadataHandler);
          }
        }
      } else {
        // Move persistent <video> element back to parking
        parkingHost.appendChild(mediaEl);
        videoSurface.style.display = "none";

        // Switch back to audio stream if available
        if (currentTrack.audioUrl) {
          const curTime = mediaEl.currentTime;
          const wasPlaying = !mediaEl.paused;
          const audioProxyUrl = window.proxyMediaUrl(currentTrack.audioUrl, currentTrack.source);
          const audioAbsUrl = resolveAbsoluteUrl(audioProxyUrl);

          if (mediaEl.src !== audioAbsUrl) {
            clearPendingMetadataListener();
            mediaEl.src = audioProxyUrl;
            pendingMetadataHandler = function onLoaded() {
              clearPendingMetadataListener();
              mediaEl.currentTime = curTime;
              if (wasPlaying) mediaEl.play().catch(()=>{});
            };
            mediaEl.addEventListener('loadedmetadata', pendingMetadataHandler);
          }
        }
      }
    };

    window.toggleVideoFullscreen = function() {
      if (!mediaEl) return;
      if (mediaEl.requestFullscreen) {
        mediaEl.requestFullscreen();
      } else if (mediaEl.webkitRequestFullscreen) {
        mediaEl.webkitRequestFullscreen();
      }
    };

    window.toggleVisualizer = function(force = null) {
      isVisualizerActive = typeof force === "boolean" ? force : !isVisualizerActive;
      visualizerToggleBtn.classList.toggle("active", isVisualizerActive);
      if (isVisualizerActive && !mediaEl.paused) startVisualizerLoop();
      else stopVisualizerLoop();
    };

    window.toggleQueueDrawer = function(force = null) {
      const isVisible = queueDrawer.style.display === "flex";
      const target = typeof force === "boolean" ? force : !isVisible;
      queueDrawer.style.display = target ? "flex" : "none";
      document.getElementById("playerQueueToggle").classList.toggle("active", target);
    };

    window.clearPlayerQueue = function() {
      playQueue = currentTrack ? [currentTrack] : [];
      queueIndex = 0;
      updateQueueUI();
    };

    function updateQueueUI() {
      if (!queueDrawerCount || !queueDrawerList) return;
      queueDrawerCount.textContent = playQueue.length;
      queueCountBadge.textContent = playQueue.length;
      queueCountBadge.style.display = playQueue.length > 0 ? "inline-block" : "none";

      if (playQueue.length === 0) {
        queueDrawerList.innerHTML = `<div style="color: var(--muted); text-align: center; padding: 30px 10px; font-size: 13px;">Queue is empty.</div>`;
        return;
      }

      queueDrawerList.innerHTML = "";
      playQueue.forEach((t, i) => {
        const item = document.createElement("div");
        item.className = `queue-item ${i === queueIndex ? 'active' : ''}`;
        const safeArt = window.escapeHtml(t.artwork || '/favicon.png');
        const safeTitle = window.escapeHtml(t.title || 'Theme');
        const safeAnime = window.escapeHtml(t.animeTitle || 'Anime');
        const safeLabel = t.themeLabel ? ` • ${window.escapeHtml(t.themeLabel)}` : '';
        item.innerHTML = `
          <img src="${safeArt}" class="queue-item-thumb" alt="">
          <div class="queue-item-info">
            <div class="queue-item-title">${safeTitle}</div>
            <div class="queue-item-sub">${safeAnime}${safeLabel}</div>
          </div>
        `;
        item.onclick = () => {
          queueIndex = i;
          window.playThemeTrack(t);
        };
        queueDrawerList.appendChild(item);
      });
    }

    // Media Controls Logic
    window.togglePlayerPlay = function() {
      if (!mediaEl.src) return;
      if (mediaEl.paused) {
        mediaEl.play().catch(()=>{});
      } else {
        mediaEl.pause();
      }
    };

    window.playNextTrack = function() {
      if (playQueue.length === 0) return;
      if (repeatMode === 'one') {
        mediaEl.currentTime = 0;
        mediaEl.play();
        return;
      }
      
      if (queueIndex < playQueue.length - 1) {
        queueIndex++;
        window.playThemeTrack(playQueue[queueIndex]);
      } else if (repeatMode === 'all') {
        queueIndex = 0;
        window.playThemeTrack(playQueue[0]);
      } else if (isRadioMode) {
        // Fetch new radio tracks dynamically
        fetch(`${API_BASE}/api/music/radio`)
          .then(r => r.json())
          .then(d => {
            if (d.tracks && d.tracks.length > 0) {
              playQueue.push(...d.tracks);
              queueIndex++;
              window.playThemeTrack(playQueue[queueIndex]);
            }
          });
      }
    };

    window.playPrevTrack = function() {
      if (mediaEl.currentTime > 4) {
        mediaEl.currentTime = 0;
        return;
      }
      if (queueIndex > 0) {
        queueIndex--;
        window.playThemeTrack(playQueue[queueIndex]);
      }
    };

    window.cyclePlayerRepeat = function() {
      if (repeatMode === 'off') {
        repeatMode = 'all';
        repeatBtn.classList.add("active");
        repeatBtn.title = "Repeat All (On)";
      } else if (repeatMode === 'all') {
        repeatMode = 'one';
        repeatBtn.classList.add("active");
        repeatBtn.title = "Repeat Current Track";
      } else {
        repeatMode = 'off';
        repeatBtn.classList.remove("active");
        repeatBtn.title = "Repeat Off";
      }
    };

    window.togglePlayerShuffle = function() {
      isShuffled = !isShuffled;
      shuffleBtn.classList.toggle("active", isShuffled);
      if (isShuffled && playQueue.length > 1) {
        const cur = playQueue[queueIndex];
        const rest = playQueue.filter((_, i) => i !== queueIndex).sort(() => 0.5 - Math.random());
        playQueue = [cur, ...rest];
        queueIndex = 0;
        updateQueueUI();
      }
    };

    window.togglePlayerMute = function() {
      mediaEl.muted = !mediaEl.muted;
      muteBtn.classList.toggle("muted", mediaEl.muted);
      muteBtn.innerHTML = mediaEl.muted 
        ? `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`
        : `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>`;
    };

    window.closeMusicPlayer = function() {
      isRadioMode = false;
      clearPendingMetadataListener();
      stopVisualizerLoop();
      mediaEl.pause();
      mediaEl.src = "";
      playerEl.classList.remove("active");
      videoSurface.style.display = "none";
      queueDrawer.style.display = "none";
      window.dispatchEvent(new CustomEvent("anicrunch_player_change", { detail: { track: currentTrack, isPlaying: false } }));
    };

    // Event Listeners on Media Element
    mediaEl.addEventListener("play", () => {
      playPauseBtn.textContent = "⏸";
      if (isVisualizerActive) startVisualizerLoop();
      window.dispatchEvent(new CustomEvent("anicrunch_player_change", { detail: { track: currentTrack, isPlaying: true } }));
    });
    mediaEl.addEventListener("pause", () => {
      playPauseBtn.textContent = "▶";
      stopVisualizerLoop();
      window.dispatchEvent(new CustomEvent("anicrunch_player_change", { detail: { track: currentTrack, isPlaying: false } }));
    });
    mediaEl.addEventListener("timeupdate", () => {
      currentTimeEl.textContent = formatSec(mediaEl.currentTime);
      if (!isNaN(mediaEl.duration) && mediaEl.duration > 0) {
        seekSlider.value = (mediaEl.currentTime / mediaEl.duration) * 100;
        totalTimeEl.textContent = formatSec(mediaEl.duration);
      }
    });
    mediaEl.addEventListener("ended", () => {
      playNextTrack();
    });

    seekSlider.addEventListener("input", (e) => {
      if (!isNaN(mediaEl.duration)) {
        mediaEl.currentTime = (e.target.value / 100) * mediaEl.duration;
      }
    });

    volumeSlider.addEventListener("input", (e) => {
      mediaEl.volume = e.target.value;
      mediaEl.muted = false;
      muteBtn.classList.toggle("muted", e.target.value <= 0);
      muteBtn.innerHTML = e.target.value > 0 
        ? `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>`
        : `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`;
    });

    // Add layout-ready class to show layout
    document.body.classList.add('layout-ready');
  }

  // Run layout transformation
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initLayout);
  } else {
    initLayout();
  }
})();

