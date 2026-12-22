// ─── Constants & State ────────────────────────────────────────────────────────
const SVG_HALF_STAR = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-star"><defs><linearGradient id="half-grad-modal"><stop offset="50%" stop-color="currentColor"/><stop offset="50%" stop-color="transparent"/></linearGradient></defs><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" fill="url(#half-grad-modal)"></polygon></svg>`;

const IMG_FALLBACK = 'assets/poster_placeholder_vertical.svg';

const Store = {
    get: (key, fallback = null) => {
        try {
            const v = localStorage.getItem(key);
            return v !== null ? JSON.parse(v) : fallback;
        } catch { return fallback; }
    },
    set: (key, value) => {
        try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
    },
    remove: (key) => {
        try { localStorage.removeItem(key); } catch {}
    },
    getCache: (id) => Store.get(`tmdb_movie_${id}`) || Store.get(`tmdb_${id}`) || Store.get(`tmdb_v2_deep_movie_${id}`),
    setCache: (id, data) => {
        Store.set(`tmdb_movie_${id}`, data);
        Store.set(`tmdb_${id}`, data);
    },
};

const SELECTION_KEY = 'maSelection';
const SELECTION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function loadSelection() {
    const data = Store.get(SELECTION_KEY, null);
    if (!data || !Array.isArray(data.ids) || typeof data.updatedAt !== 'number') {
        return [];
    }
    if (Date.now() - data.updatedAt > SELECTION_TTL_MS) {
        Store.remove(SELECTION_KEY);
        return [];
    }
    return data.ids.map(Number).filter(id => !Number.isNaN(id));
}

function saveSelection(ids) {
    if (!ids || ids.length === 0) {
        Store.remove(SELECTION_KEY);
        return;
    }
    Store.set(SELECTION_KEY, { ids, updatedAt: Date.now() });
}

const state = {
    allMovies: [],
    currentOpenId: null,
    isPreviewMode: false,
    previewMovie: null,
    separateWatched: Store.get('separateWatched', true),
    alwaysShowTitles: Store.get('alwaysShowTitles', false),
    sortPref: Store.get('sortPref', 'default'),
    activeFilter: null,
    selection: loadSelection(),
};

// ─── DOM References ───────────────────────────────────────────────────────────
const grid = document.getElementById('movie-grid');
const searchInput = document.getElementById('query');
const resultsBox = document.getElementById('search-results');
const modalOverlay = document.getElementById('modal');
const sortSelect = document.getElementById('sort-select');
const clearBtn = document.getElementById('clear-btn');
const toast = document.getElementById('toast');
const fabVendeur = document.getElementById('fab-vendeur');

// ─── Utility Functions ────────────────────────────────────────────────────────
const formatRuntime = (mins) => {
    if (!mins) return '';
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `${h}h${m < 10 ? '0' : ''}${m}`;
};

let toastTimer;
const showToast = (msg) => {
    if (toastTimer) clearTimeout(toastTimer);
    const toastMsg = document.getElementById('toast-msg');
    if (toastMsg) toastMsg.textContent = msg;
    if (toast) {
        toast.classList.add('show');
        toastTimer = setTimeout(() => toast.classList.remove('show'), 3000);
    }
};

const fetchTMDB = async (endpoint, params = '', lang = 'fr-FR', options = {}) => {
    try {
        const res = await fetch(`/api/tmdb?endpoint=${encodeURIComponent(endpoint)}&params=${encodeURIComponent(params)}&lang=${lang}`, {
            signal: options.signal,
        });
        if (!res.ok) throw new Error('Network error');
        return await res.json();
    } catch (e) {
        if (e.name !== 'AbortError') console.error('TMDB Fetch Error:', e);
        return null;
    }
};

// ─── Sticky Header Observer for Modal ─────────────────────────────────────────
const stickyHeaderObserver = new IntersectionObserver(
    ([e]) => {
        const header = document.getElementById('sticky-header');
        if (header) {
            header.classList.toggle('is-stuck', !e.isIntersecting);
        }
    },
    {
        root: document.getElementById('modal-scroll-wrapper'),
        threshold: [0, 1],
    }
);

// ─── Load Movies ──────────────────────────────────────────────────────────────
async function loadMovies() {
    if (grid) {
        grid.innerHTML = Array(10).fill(0).map(() => `<div class="skeleton"></div>`).join('');
    }

    if (sortSelect) {
        sortSelect.value = state.sortPref;
        const sortLabel = document.getElementById('sort-label-text');
        if (sortLabel && sortSelect.selectedIndex >= 0) {
            sortLabel.textContent = sortSelect.options[sortSelect.selectedIndex].text;
        }
    }

    // Apply saved title visibility & sort behavior
    document.body.classList.toggle('show-titles', state.alwaysShowTitles);
    const btnTitles = document.getElementById('btn-toggle-titles');
    if (btnTitles) btnTitles.classList.toggle('active', state.alwaysShowTitles);

    const btnSortBehav = document.getElementById('btn-sort-behavior');
    if (btnSortBehav) {
        btnSortBehav.classList.toggle('active', state.separateWatched);
        btnSortBehav.innerHTML = `<i data-lucide="${state.separateWatched ? 'eye-off' : 'eye'}" size="16"></i>`;
    }

    let dbMovies = [];
    try {
        const res = await fetch(`/api/movies?t=${Date.now()}`);
        if (res.ok) {
            dbMovies = await res.json();
        } else {
            console.error('Fetch /api/movies failed with status:', res.status);
        }
    } catch (e) {
        console.error('Error loading movies from API:', e);
    }

    const moviesList = Array.isArray(dbMovies) ? dbMovies : (dbMovies?.media || dbMovies?.results || []);

    if (!moviesList || moviesList.length === 0) {
        state.allMovies = [];
        renderGrid();
        return;
    }

    let needsMigration = false;

    // Enrich items if metadata is missing
    const promises = moviesList.map(async (item) => {
        let genresArr = [];
        try {
            genresArr = typeof item.genres === 'string' ? JSON.parse(item.genres) : (item.genres || []);
        } catch { genresArr = []; }

        // If item already has rich data from D1, use it
        if (item.title && item.director && item.poster_path && genresArr.length > 0) {
            const cached = Store.getCache(item.tmdb_id);
            if (!item.overview && !cached?.overview) {
                needsMigration = true;
            }
            return {
                id: item.id,
                tmdb_id: item.tmdb_id,
                watched: !!item.watched,
                title: item.title,
                original_title: item.original_title || '',
                poster_path: item.poster_path,
                backdrop_path: item.backdrop_path,
                overview: item.overview || cached?.overview || '',
                release_date: item.release_date,
                vote_average: Number(item.vote_average) || 0,
                runtime: Number(item.runtime) || 0,
                director: item.director,
                genres: genresArr,
                imdb_id: item.imdb_id || '',
            };
        }

        needsMigration = true;

        // Otherwise check local cache or fetch TMDB
        let cached = Store.getCache(item.tmdb_id);
        if (!cached || !cached.director || !cached.genres || !cached.poster_path) {
            const data = await fetchTMDB(`movie/${item.tmdb_id}`, '&append_to_response=credits,images&include_image_language=fr,null');
            if (data) {
                const dir = data.credits?.crew?.find(p => p.job === 'Director')?.name || 'Inconnu';
                cached = {
                    title: data.title || data.original_title || item.title || 'Titre inconnu',
                    original_title: data.original_title || '',
                    poster_path: data.poster_path || (data.images?.posters?.length > 0 ? data.images.posters[0].file_path : null),
                    backdrop_path: data.backdrop_path,
                    overview: data.overview || '',
                    release_date: data.release_date,
                    vote_average: data.vote_average || 0,
                    runtime: data.runtime || 0,
                    director: dir,
                    genres: data.genres || [],
                    imdb_id: data.imdb_id || item.imdb_id || '',
                };
                Store.setCache(item.tmdb_id, cached);
            }
        }

        return {
            id: item.id,
            tmdb_id: item.tmdb_id,
            watched: !!item.watched,
            title: cached?.title || item.title || 'Titre inconnu',
            original_title: cached?.original_title || item.original_title || '',
            poster_path: cached?.poster_path || item.poster_path,
            backdrop_path: cached?.backdrop_path || item.backdrop_path,
            overview: cached?.overview || item.overview || '',
            release_date: cached?.release_date || item.release_date,
            vote_average: Number(cached?.vote_average || item.vote_average) || 0,
            runtime: Number(cached?.runtime || item.runtime) || 0,
            director: cached?.director || item.director || 'Inconnu',
            genres: cached?.genres || genresArr,
            imdb_id: cached?.imdb_id || item.imdb_id || '',
        };
    });

    state.allMovies = (await Promise.all(promises)).filter(Boolean);

    // Prune any selected movie IDs that no longer exist in the library
    const validIds = new Set(state.allMovies.map(m => Number(m.id)));
    const pruned = state.selection.filter(id => validIds.has(id));
    if (pruned.length !== state.selection.length) {
        state.selection = pruned;
        if (pruned.length === 0) {
            Store.remove(SELECTION_KEY);
        } else {
            const existing = Store.get(SELECTION_KEY, null);
            Store.set(SELECTION_KEY, { ids: pruned, updatedAt: existing?.updatedAt ?? Date.now() });
        }
    }

    applySort();
    renderSelectionShelf();

    // Trigger migration in background if any entries lacked rich data
    if (needsMigration) {
        fetch('/api/migrate').catch(() => {});
    }
}

// ─── Render Grid ──────────────────────────────────────────────────────────────
function renderGrid() {
    if (!grid) return;
    grid.innerHTML = '';

    let displayList = [...state.allMovies];

    // Filter logic
    const activeFilterChip = document.getElementById('active-filter');
    const activeFilterText = document.getElementById('active-filter-text');

    if (state.activeFilter) {
        if (state.activeFilter.type === 'genre') {
            displayList = displayList.filter(m => m.genres?.some(g => g.name === state.activeFilter.value));
        } else if (state.activeFilter.type === 'director') {
            displayList = displayList.filter(m => m.director === state.activeFilter.value);
        }
        if (activeFilterChip && activeFilterText) {
            activeFilterChip.classList.remove('hidden');
            activeFilterText.textContent = state.activeFilter.value;
        }
    } else if (activeFilterChip) {
        activeFilterChip.classList.add('hidden');
    }

    const countBadge = document.getElementById('count-badge');
    if (countBadge) countBadge.textContent = displayList.length;

    if (displayList.length === 0) {
        grid.innerHTML = `
            <div class="empty-state">
                <i data-lucide="film" class="empty-icon"></i>
                <p style="font-weight: 500; font-size: 1.05rem;">Aucun film trouvé.</p>
            </div>
        `;
        if (window.lucide) window.lucide.createIcons();
        return;
    }

    const isGenreMode = state.sortPref === 'genre' && !state.activeFilter;
    const itemsToRender = [];

    displayList.forEach(m => {
        if (isGenreMode && m.genres?.length) {
            m.genres.forEach(g => itemsToRender.push({ movie: m, groupKey: g.name }));
        } else {
            itemsToRender.push({ movie: m, groupKey: isGenreMode ? 'Non classé' : null });
        }
    });

    if (isGenreMode) {
        itemsToRender.sort((a, b) => {
            const diff = a.groupKey.localeCompare(b.groupKey);
            if (diff !== 0) return diff;
            if (state.separateWatched && a.movie.watched !== b.movie.watched) {
                return (a.movie.watched ? 1 : 0) - (b.movie.watched ? 1 : 0);
            }
            return a.movie.title.localeCompare(b.movie.title);
        });
    }

    let currentGroup = null;
    const frag = document.createDocumentFragment();

    itemsToRender.forEach(item => {
        if (isGenreMode && item.groupKey !== currentGroup) {
            const header = document.createElement('div');
            header.className = 'genre-header';
            header.innerHTML = `<i data-lucide="tag" size="16"></i> ${item.groupKey}`;
            frag.appendChild(header);
            currentGroup = item.groupKey;
        }

        const m = item.movie;
        const card = document.createElement('div');
        card.id = `movie-card-${m.id}`;
        card.className = `movie-card ${m.watched ? 'is-watched' : ''}`;
        card.setAttribute('role', 'listitem');
        card.setAttribute('tabindex', '0');
        card.setAttribute('aria-label', `${m.title}${m.watched ? ' (Vu)' : ''}`);

        const imgUrl = m.poster_path ? `https://image.tmdb.org/t/p/w342${m.poster_path}` : IMG_FALLBACK;
        const timeStr = formatRuntime(m.runtime);
        const ratingStr = m.vote_average ? m.vote_average.toFixed(1) : '';
        const yearStr = (m.release_date || '').split('-')[0];

        card.innerHTML = `
            ${m.watched ? '<div class="watched-badge" aria-label="Vu"><i data-lucide="check" size="16" stroke-width="3"></i></div>' : (isSelected(m.id) ? '<div class="selection-badge" aria-label="Dans ma sélection"><i data-lucide="bookmark" size="14"></i></div>' : '')}
            ${ratingStr ? `<div class="card-rating" aria-label="Note ${ratingStr}"><i data-lucide="star" fill="currentColor"></i> ${ratingStr}</div>` : ''}
            <img src="${imgUrl}" loading="lazy" alt="${m.title}">
            <div class="card-overlay">
                <div class="card-title">${m.title}</div>
                <div class="card-meta">
                    <span>${yearStr}</span>
                    ${timeStr ? `<span class="meta-dot"></span><span>${timeStr}</span>` : ''}
                </div>
            </div>
        `;

        card.addEventListener('click', () => openModal(m.id));
        card.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                openModal(m.id);
            }
        });

        frag.appendChild(card);
    });

    grid.appendChild(frag);
    if (window.lucide) window.lucide.createIcons();
}

// ─── Ma Sélection (1-week shortlist) ─────────────────────────────────────────
function isSelected(id) {
    return state.selection.includes(Number(id));
}

function updateModalBookmarkUI(id) {
    const btn = document.getElementById('btn-modal-bookmark');
    if (!btn) return;
    if (id === null || id === undefined || state.isPreviewMode) {
        btn.classList.add('hidden');
        return;
    }
    btn.classList.remove('hidden');
    const selected = isSelected(id);
    btn.classList.toggle('is-selected', selected);
    btn.setAttribute('aria-pressed', selected ? 'true' : 'false');
    const label = selected ? 'Retirer de ma sélection' : 'Ajouter à ma sélection';
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label);
}

function updateCardSelectionBadge(id) {
    const card = document.getElementById(`movie-card-${id}`);
    if (!card) return;
    const m = state.allMovies.find(x => Number(x.id) === Number(id));
    if (!m) return;
    card.querySelector('.selection-badge')?.remove();
    if (!m.watched && isSelected(id)) {
        const badge = document.createElement('div');
        badge.className = 'selection-badge';
        badge.setAttribute('aria-label', 'Dans ma sélection');
        badge.innerHTML = '<i data-lucide="bookmark" size="14"></i>';
        card.prepend(badge);
        if (window.lucide) window.lucide.createIcons();
    }
}

function toggleSelection(id) {
    if (id === null || id === undefined) return;
    const numId = Number(id);
    if (isSelected(numId)) {
        state.selection = state.selection.filter(x => x !== numId);
        showToast('Retiré de ma sélection');
    } else {
        state.selection = [numId, ...state.selection];
        showToast('Ajouté à ma sélection');
    }
    saveSelection(state.selection);
    updateModalBookmarkUI(numId);
    updateCardSelectionBadge(numId);
    renderSelectionShelf();
}

function removeFromSelection(id, { silent = false } = {}) {
    const numId = Number(id);
    if (!isSelected(numId)) return false;
    state.selection = state.selection.filter(x => x !== numId);
    saveSelection(state.selection);
    if (Number(state.currentOpenId) === numId) updateModalBookmarkUI(numId);
    updateCardSelectionBadge(numId);
    renderSelectionShelf();
    if (!silent) showToast('Retiré de ma sélection');
    return true;
}

function clearSelection() {
    const prev = [...state.selection];
    if (prev.length === 0) return;
    state.selection = [];
    saveSelection([]);
    prev.forEach(id => updateCardSelectionBadge(id));
    if (state.currentOpenId !== null) updateModalBookmarkUI(state.currentOpenId);
    renderSelectionShelf();
    showToast('Sélection vidée');
}

function renderSelectionShelf() {
    const shelf = document.getElementById('selection-shelf');
    const row = document.getElementById('selection-row');
    const count = document.getElementById('selection-count');
    if (!shelf || !row) return;

    const movies = state.selection
        .map(id => state.allMovies.find(m => Number(m.id) === id))
        .filter(Boolean);

    if (movies.length === 0) {
        shelf.classList.add('hidden');
        row.innerHTML = '';
        if (count) count.textContent = '0';
        return;
    }

    const voteBtn = document.getElementById('btn-vote-selection');
    const resumable = hasVoteSession();
    if (voteBtn) {
        voteBtn.classList.toggle('hidden', movies.length < 2 && !resumable);
        const label = document.getElementById('vote-selection-label');
        if (label) label.textContent = resumable ? 'Reprendre le vote' : 'Voter';
        voteBtn.setAttribute('aria-label', resumable ? 'Reprendre le vote en cours' : 'Voter pour classer ma sélection');
    }

    shelf.classList.remove('hidden');
    if (count) count.textContent = String(movies.length);
    row.innerHTML = '';

    const frag = document.createDocumentFragment();
    movies.forEach(m => {
        const card = document.createElement('div');
        card.className = 'selection-card';
        card.setAttribute('role', 'listitem');
        card.setAttribute('tabindex', '0');
        card.setAttribute('aria-label', m.title);

        const imgUrl = m.poster_path ? `https://image.tmdb.org/t/p/w342${m.poster_path}` : IMG_FALLBACK;
        card.innerHTML = `
            <img src="${imgUrl}" loading="lazy" alt="${m.title}">
            <button class="selection-card-remove" type="button" aria-label="Retirer ${m.title} de ma sélection" title="Retirer">
                <i data-lucide="x" size="12" aria-hidden="true"></i>
            </button>
            <div class="selection-card-overlay">
                <div class="selection-card-title">${m.title}</div>
            </div>
        `;

        card.querySelector('.selection-card-remove')?.addEventListener('click', (e) => {
            e.stopPropagation();
            removeFromSelection(m.id);
        });
        card.addEventListener('click', () => openModal(m.id));
        card.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                openModal(m.id);
            }
        });

        frag.appendChild(card);
    });

    row.appendChild(frag);
    if (window.lucide) window.lucide.createIcons();
}

// ─── Vote / Podium (card deck + weighted moods on Ma sélection) ───────────────
// Votes are persisted after every single action, so closing the dialog, a
// reload, a locked phone or a killed tab never costs the voters their ballots.
const VOTE_SCALE = [
    { value: -2, icon: 'ban',         label: 'Non',    desc: 'Pas envie du tout' },
    { value: -1, icon: 'thumbs-down', label: 'Bof',    desc: 'Plutôt non' },
    { value: 0,  icon: 'minus',       label: 'Neutre', desc: 'Indifférent' },
    { value: 1,  icon: 'thumbs-up',   label: 'Chaud',  desc: 'Envie de le voir' },
    { value: 2,  icon: 'flame',       label: 'Top',    desc: 'Coup de cœur' },
];

const VOTE_SESSION_KEY = 'maSelectionVote';
const VOTE_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const VOTE_INPUT_LOCK_MS = 380; // ignores the 2nd tap of a double-tap after a screen change

const formatSignedScore = (n) => (n > 0 ? `+${n}` : `${n}`);
const scoreToneClass = (n) => (n > 0 ? 'is-pos' : n < 0 ? 'is-neg' : 'is-zero');
const pluralFr = (n, one, many) => `${n} ${n > 1 ? many : one}`;

let supportsDisplayTransitionCache;
function canTransitionDisplay() {
    if (supportsDisplayTransitionCache !== undefined) return supportsDisplayTransitionCache;
    if (!window.CSS?.supports?.('transition-behavior', 'allow-discrete') || !document.body) {
        return false;
    }
    const probe = document.createElement('div');
    probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
    document.body.appendChild(probe);
    getComputedStyle(probe).display;
    probe.style.display = 'none';
    supportsDisplayTransitionCache = getComputedStyle(probe).display === 'block';
    probe.remove();
    return supportsDisplayTransitionCache;
}

function supportsTopLayerExit() {
    return Boolean(window.CSS?.supports?.('overlay', 'auto') && canTransitionDisplay());
}

async function closeTopLayerDialog(dialog) {
    if (!dialog || !dialog.open) return;
    if (!supportsTopLayerExit()) {
        dialog.setAttribute('data-closing', '');
        const animations = dialog.getAnimations({ subtree: true });
        if (animations.length > 0) {
            await Promise.race([
                Promise.allSettled(animations.map((a) => a.finished)),
                new Promise((r) => setTimeout(r, 400)),
            ]);
        }
        if (!dialog.hasAttribute('data-closing')) return;
        dialog.removeAttribute('data-closing');
    }
    dialog.close();
}

const voteState = {
    view: 'deck', // 'deck' | 'handoff' | 'results'
    movies: [],
    currentIndex: 0,
    currentScores: {}, // { [movieId]: -2..2 } for the voter currently voting
    ballots: [],       // completed ballots, one score map per voter
    winnerId: null,
    advanceTimer: null,
    lockUntil: 0,
    confirm: null,
};

// ── Persistence ──────────────────────────────────────────────────────────────
function readVoteSession() {
    const s = Store.get(VOTE_SESSION_KEY, null);
    if (!s || s.v !== 1 || !Array.isArray(s.ids) || !Array.isArray(s.ballots) || typeof s.updatedAt !== 'number') {
        return null;
    }
    if (Date.now() - s.updatedAt > VOTE_SESSION_TTL_MS) {
        Store.remove(VOTE_SESSION_KEY);
        return null;
    }
    return s;
}

function sessionHasProgress(s) {
    return Boolean(s) && (
        s.ballots.length > 0 ||
        Object.keys(s.currentScores || {}).length > 0 ||
        s.view === 'results'
    );
}

function hasVoteSession() {
    return sessionHasProgress(readVoteSession());
}

function saveVoteSession() {
    if (voteState.movies.length < 2) return;
    Store.set(VOTE_SESSION_KEY, {
        v: 1,
        ids: voteState.movies.map(m => Number(m.id)),
        view: voteState.view,
        currentIndex: voteState.currentIndex,
        currentScores: voteState.currentScores,
        ballots: voteState.ballots,
        updatedAt: Date.now(),
    });
}

function clearVoteSession() {
    Store.remove(VOTE_SESSION_KEY);
}

function allCurrentRated() {
    return voteState.movies.length > 0 &&
        voteState.movies.every(m => voteState.currentScores[Number(m.id)] !== undefined);
}

function commitCurrentBallot() {
    if (!allCurrentRated()) return false;
    voteState.ballots.push({ ...voteState.currentScores });
    voteState.currentScores = {};
    return true;
}

// Rebuilds the in-memory vote from a saved session. Movies deleted from the
// library in the meantime are dropped from every ballot instead of invalidating it.
function restoreVoteSession(s) {
    const movies = s.ids
        .map(id => state.allMovies.find(m => Number(m.id) === Number(id)))
        .filter(Boolean);
    if (movies.length < 2) return false;

    const keep = new Set(movies.map(m => Number(m.id)));
    const clean = (map) => Object.fromEntries(
        Object.entries(map || {}).filter(([k, v]) => keep.has(Number(k)) && Number.isInteger(v) && v >= -2 && v <= 2)
    );

    voteState.movies = movies;
    voteState.ballots = s.ballots.map(clean).filter(b => Object.keys(b).length === movies.length);
    voteState.currentScores = clean(s.currentScores);
    voteState.currentIndex = Math.min(Math.max(Number(s.currentIndex) || 0, 0), movies.length - 1);
    voteState.view = ['deck', 'handoff', 'results'].includes(s.view) ? s.view : 'deck';
    voteState.winnerId = null;

    if (voteState.view === 'deck' && commitCurrentBallot()) {
        voteState.view = 'handoff';
    }
    if ((voteState.view === 'handoff' || voteState.view === 'results') && voteState.ballots.length === 0) {
        voteState.view = 'deck';
        voteState.currentIndex = 0;
    }
    return true;
}

function shuffleMovies(list) {
    const arr = [...list];
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}

function startFreshVote(movies) {
    clearTimeout(voteState.advanceTimer);
    voteState.advanceTimer = null;
    voteState.view = 'deck';
    voteState.movies = shuffleMovies(movies);
    voteState.currentIndex = 0;
    voteState.currentScores = {};
    voteState.ballots = [];
    voteState.winnerId = null;
    clearVoteSession();

    movies.forEach(m => {
        if (!m.overview || m.overview === 'Pas de description.') {
            const cached = Store.getCache(m.tmdb_id);
            if (cached?.overview) m.overview = cached.overview;
        }
    });
}

function getSelectionMovies() {
    return state.selection
        .map(id => state.allMovies.find(m => Number(m.id) === id))
        .filter(Boolean);
}

// ── Input guard ──────────────────────────────────────────────────────────────
function voteLocked() {
    return Date.now() < voteState.lockUntil;
}

// ── Confirmation overlay (non-destructive default = cancel) ──────────────────
function showVoteConfirm(cfg) {
    const overlay = document.getElementById('vote-quit-confirm');
    if (!overlay) return;
    voteState.confirm = cfg;
    document.getElementById('vote-quit-title').textContent = cfg.title;
    document.getElementById('vote-quit-desc').textContent = cfg.desc;
    document.getElementById('btn-vote-quit-confirm').textContent = cfg.confirmLabel;
    document.getElementById('btn-vote-quit-cancel').textContent = cfg.cancelLabel || 'Annuler';
    overlay.classList.remove('hidden');
    overlay.setAttribute('aria-hidden', 'false');
    setVoteBackgroundInert(true);
    // A tap that was aimed at the button underneath must not confirm by accident
    voteState.lockUntil = Date.now() + VOTE_INPUT_LOCK_MS + 220;
    document.getElementById('btn-vote-quit-cancel')?.focus();
}

function hideVoteConfirm() {
    const overlay = document.getElementById('vote-quit-confirm');
    voteState.confirm = null;
    if (!overlay) return;
    overlay.classList.add('hidden');
    overlay.setAttribute('aria-hidden', 'true');
    setVoteBackgroundInert(false);
}

function setVoteBackgroundInert(on) {
    document.querySelectorAll('#vote-modal .vote-topbar, #vote-modal .vote-view').forEach(el => { el.inert = on; });
}

function resolveVoteConfirm(confirmed) {
    const cfg = voteState.confirm;
    if (!cfg) return;
    if (confirmed && voteLocked()) return; // too soon after the box appeared
    hideVoteConfirm();
    if (confirmed) cfg.onConfirm?.();
    else cfg.onCancel?.();
}

// ── Open / close ─────────────────────────────────────────────────────────────
function setVoteAmbient(movie) {
    const bg = document.getElementById('vote-ambient-bg');
    if (!bg) return;
    const path = movie?.backdrop_path || movie?.poster_path;
    if (path) {
        bg.style.backgroundImage = `url('https://image.tmdb.org/t/p/w780${path}')`;
        bg.classList.add('has-image');
    } else {
        bg.style.backgroundImage = '';
        bg.classList.remove('has-image');
    }
}

function openVoteModal() {
    const dialog = document.getElementById('vote-modal');
    if (!dialog) return;

    const selectionMovies = getSelectionMovies();
    const session = readVoteSession();
    let restored = false;
    let askWhichOne = false;

    if (sessionHasProgress(session)) {
        restored = restoreVoteSession(session);
        if (!restored) clearVoteSession();
    }

    if (restored) {
        const sessionIds = new Set(voteState.movies.map(m => Number(m.id)));
        const sameMovies = selectionMovies.length === sessionIds.size &&
            selectionMovies.every(m => sessionIds.has(Number(m.id)));
        askWhichOne = !sameMovies;
    } else {
        if (selectionMovies.length < 2) {
            showToast('Ajoutez au moins 2 films pour voter');
            return;
        }
        startFreshVote(selectionMovies);
    }

    clearTimeout(voteState.advanceTimer);
    voteState.advanceTimer = null;
    hideVoteConfirm();
    dialog.removeAttribute('data-closing');
    renderVoteView();
    if (!dialog.open) dialog.showModal();

    if (askWhichOne) {
        const n = voteState.ballots.length;
        showVoteConfirm({
            title: 'Un vote est déjà en cours',
            desc: `${pluralFr(n, 'vote enregistré', 'votes enregistrés')} sur ${voteState.movies.length} films. Votre sélection a changé depuis : reprendre ce vote, ou recommencer avec la sélection actuelle ?`,
            cancelLabel: 'Reprendre',
            confirmLabel: 'Recommencer',
            onConfirm: () => {
                if (selectionMovies.length < 2) {
                    showToast('Ajoutez au moins 2 films pour voter');
                    return;
                }
                startFreshVote(selectionMovies);
                renderVoteView();
            },
        });
    }
}

// Closing is always safe: everything is already saved.
function closeVoteModal() {
    clearTimeout(voteState.advanceTimer);
    voteState.advanceTimer = null;
    // A rating tapped less than a screen-change ago must still be committed
    if (voteState.view === 'deck' && allCurrentRated()) {
        commitCurrentBallot();
        voteState.view = 'handoff';
    }
    hideVoteConfirm();
    saveVoteSession();
    const dialog = document.getElementById('vote-modal');
    if (dialog && dialog.open) closeTopLayerDialog(dialog);
    renderSelectionShelf();
}

// ── Rendering ────────────────────────────────────────────────────────────────
function canGoBackInDeck() {
    if (voteState.view !== 'deck') return false;
    if (voteState.currentIndex > 0) return true;
    return voteState.ballots.length > 0 && Object.keys(voteState.currentScores).length === 0;
}

function renderVoteView(direction = null) {
    voteState.lockUntil = Date.now() + VOTE_INPUT_LOCK_MS;

    const completedCount = voteState.ballots.length;
    document.getElementById('vote-deck-view')?.classList.toggle('hidden', voteState.view !== 'deck');
    document.getElementById('vote-handoff-view')?.classList.toggle('hidden', voteState.view !== 'handoff');
    document.getElementById('vote-results-view')?.classList.toggle('hidden', voteState.view !== 'results');

    const voterPill = document.getElementById('vote-voter-pill');
    if (voterPill) {
        const showPill = voteState.view === 'deck' && completedCount > 0;
        voterPill.classList.toggle('hidden', !showPill);
        if (showPill) voterPill.textContent = pluralFr(completedCount, 'vote', 'votes');
    }

    const backBtn = document.getElementById('btn-vote-back');
    if (backBtn) {
        backBtn.hidden = !canGoBackInDeck();
        const toHandoff = voteState.currentIndex === 0;
        backBtn.setAttribute('aria-label', toHandoff ? 'Retour au vote enregistré' : 'Film précédent');
    }

    if (voteState.view === 'deck') {
        renderVoteDeck(direction);
    } else if (voteState.view === 'handoff') {
        renderVoteHandoff();
    } else {
        renderVoteResults();
    }
    saveVoteSession();
}

function renderVoteDeck(direction = null) {
    const movie = voteState.movies[voteState.currentIndex];
    if (!movie) return;

    const total = voteState.movies.length;
    const voterNum = voteState.ballots.length + 1;
    const titleEl = document.getElementById('vote-modal-title');
    const subEl = document.getElementById('vote-modal-subtitle');
    if (titleEl) titleEl.textContent = `Votant ${voterNum}`;
    if (subEl) subEl.textContent = `Film ${voteState.currentIndex + 1} sur ${total}`;

    setVoteAmbient(movie);

    const progressEl = document.getElementById('vote-progress');
    if (progressEl) {
        progressEl.innerHTML = '';
        voteState.movies.forEach((m, idx) => {
            const rated = voteState.currentScores[Number(m.id)] !== undefined;
            const seg = document.createElement('button');
            seg.type = 'button';
            seg.className = `vote-progress-seg${idx === voteState.currentIndex ? ' is-current' : ''}${rated ? ' is-done' : ''}`;
            seg.setAttribute('aria-label', `Aller au film ${idx + 1} : ${m.title}${rated ? ' (noté)' : ''}`);
            seg.innerHTML = '<span class="vote-progress-bar"></span>';
            seg.addEventListener('click', () => {
                if (idx === voteState.currentIndex) return;
                clearTimeout(voteState.advanceTimer);
                const dir = idx > voteState.currentIndex ? 'next' : 'prev';
                voteState.currentIndex = idx;
                renderVoteView(dir);
            });
            progressEl.appendChild(seg);
        });
    }

    const cardEl = document.getElementById('vote-card');
    if (cardEl && direction) {
        cardEl.classList.remove('is-entering-next', 'is-entering-prev');
        void cardEl.offsetWidth;
        cardEl.classList.add(direction === 'prev' ? 'is-entering-prev' : 'is-entering-next');
    }

    const imgEl = document.getElementById('vote-card-img');
    if (imgEl) {
        const imgPath = movie.backdrop_path || movie.poster_path;
        imgEl.src = imgPath ? `https://image.tmdb.org/t/p/w780${imgPath}` : IMG_FALLBACK;
        imgEl.alt = movie.title;
    }

    const genresEl = document.getElementById('vote-card-genres');
    if (genresEl) {
        const genres = (movie.genres || []).map(g => (typeof g === 'string' ? g : g.name)).filter(Boolean).slice(0, 3);
        genresEl.textContent = genres.join(' · ');
    }

    const cardTitleEl = document.getElementById('vote-card-title');
    if (cardTitleEl) cardTitleEl.textContent = movie.title;

    const metaEl = document.getElementById('vote-card-meta');
    if (metaEl) {
        const parts = [];
        const yearStr = (movie.release_date || '').split('-')[0];
        const timeStr = formatRuntime(movie.runtime);
        if (movie.vote_average) {
            parts.push(`<span class="meta-star"><i data-lucide="star" size="13" fill="currentColor" aria-hidden="true"></i>${movie.vote_average.toFixed(1)}</span>`);
        }
        if (yearStr) parts.push(`<span>${escapeHtml(yearStr)}</span>`);
        if (timeStr) parts.push(`<span>${escapeHtml(timeStr)}</span>`);
        if (movie.director && movie.director !== 'Inconnu') parts.push(`<span>${escapeHtml(movie.director)}</span>`);
        metaEl.innerHTML = parts.join('<span class="meta-dot" aria-hidden="true"></span>');
    }

    const synopsisBtn = document.getElementById('vote-card-synopsis');
    if (synopsisBtn) {
        synopsisBtn.classList.remove('is-expanded');
        synopsisBtn.setAttribute('aria-expanded', 'false');
        const renderSynopsisText = (text) => {
            const clean = text && text !== 'Pas de description.' ? text : 'Aucun résumé disponible.';
            const isLong = clean.length > 155;
            synopsisBtn.innerHTML = `<span class="vote-card-synopsis-text">${escapeHtml(clean)}</span>${isLong ? '<span class="vote-card-synopsis-hint">Toucher pour lire la suite</span>' : ''}`;
        };

        if (movie.overview && movie.overview !== 'Pas de description.') {
            renderSynopsisText(movie.overview);
        } else {
            synopsisBtn.innerHTML = '<span class="vote-card-synopsis-text">Chargement du résumé…</span>';
            const expectedId = movie.id;
            const stillShowing = () => voteState.view === 'deck' && voteState.movies[voteState.currentIndex]?.id === expectedId;
            fetchTMDB(`movie/${movie.tmdb_id}`).then(data => {
                if (data?.overview) {
                    movie.overview = data.overview;
                    const existingCache = Store.getCache(movie.tmdb_id) || {};
                    Store.setCache(movie.tmdb_id, { ...existingCache, overview: data.overview });
                }
                if (stillShowing()) renderSynopsisText(movie.overview);
            }).catch(() => {
                if (stillShowing()) renderSynopsisText('');
            });
        }
    }

    const moodBar = document.getElementById('vote-mood-bar');
    if (moodBar) {
        const currentScore = voteState.currentScores[Number(movie.id)];
        moodBar.innerHTML = '';
        VOTE_SCALE.forEach((opt, i) => {
            const isActive = currentScore === opt.value;
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `vote-mood-btn${isActive ? ' is-active' : ''}`;
            btn.dataset.score = String(opt.value);
            btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
            btn.setAttribute('aria-label', `${opt.label} : ${opt.desc}`);
            btn.setAttribute('title', `${opt.desc} (touche ${i + 1})`);
            btn.innerHTML = `
                <i data-lucide="${opt.icon}" size="19" aria-hidden="true"></i>
                <span class="vote-mood-label">${opt.label}</span>
            `;
            btn.addEventListener('click', () => handleVoteMoodSelect(opt.value));
            moodBar.appendChild(btn);
        });
    }

    if (window.lucide) window.lucide.createIcons();
}

function advanceAfterRating() {
    voteState.advanceTimer = null;
    if (allCurrentRated()) {
        commitCurrentBallot();           // ballot is safe the moment it is complete
        voteState.view = 'handoff';
        renderVoteView();
        return;
    }
    const total = voteState.movies.length;
    if (voteState.currentIndex < total - 1) {
        voteState.currentIndex += 1;
    } else {
        const firstUnrated = voteState.movies.findIndex(m => voteState.currentScores[Number(m.id)] === undefined);
        voteState.currentIndex = firstUnrated >= 0 ? firstUnrated : 0;
    }
    renderVoteView('next');
}

function handleVoteMoodSelect(score) {
    if (voteLocked() || voteState.view !== 'deck') return;
    const movie = voteState.movies[voteState.currentIndex];
    if (!movie) return;

    clearTimeout(voteState.advanceTimer);
    voteState.currentScores[Number(movie.id)] = score;
    saveVoteSession();

    document.querySelectorAll('#vote-mood-bar .vote-mood-btn').forEach(btn => {
        const active = Number(btn.dataset.score) === score;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    voteState.advanceTimer = setTimeout(advanceAfterRating, prefersReduced ? 0 : 210);
}

function renderVoteHandoff() {
    const votes = voteState.ballots.length;
    const titleEl = document.getElementById('vote-modal-title');
    const subEl = document.getElementById('vote-modal-subtitle');
    const handoffTitle = document.getElementById('vote-handoff-title');
    const handoffDesc = document.getElementById('vote-handoff-desc');
    const nextBtn = document.getElementById('btn-vote-next');
    const finishBtn = document.getElementById('btn-vote-finish');

    setVoteAmbient(null);
    if (titleEl) titleEl.textContent = `Votant ${votes}`;
    if (subEl) subEl.textContent = `${pluralFr(votes, 'vote enregistré', 'votes enregistrés')}`;
    if (handoffTitle) handoffTitle.textContent = `Vote ${votes} enregistré`;
    if (handoffDesc) {
        handoffDesc.textContent = votes === 1
            ? "Passez l'écran à la personne suivante, ou affichez le podium."
            : `${votes} personnes ont voté. Ajoutez un votant ou découvrez le gagnant.`;
    }
    if (nextBtn && finishBtn) {
        const promoteFinish = votes >= 2;
        finishBtn.className = `btn ${promoteFinish ? 'btn-primary' : 'btn-secondary'}`;
        nextBtn.className = `btn ${promoteFinish ? 'btn-secondary' : 'btn-primary'}`;
    }
    if (window.lucide) window.lucide.createIcons();
}

// ── Navigation actions ───────────────────────────────────────────────────────
function voteGoBack() {
    if (!canGoBackInDeck()) return;
    clearTimeout(voteState.advanceTimer);
    if (voteState.currentIndex > 0) {
        voteState.currentIndex -= 1;
    } else {
        voteState.view = 'handoff';
    }
    renderVoteView('prev');
}

function editLastBallot() {
    if (voteLocked() || voteState.ballots.length === 0) return;
    voteState.currentScores = voteState.ballots.pop();
    voteState.currentIndex = voteState.movies.length - 1;
    voteState.view = 'deck';
    renderVoteView('prev');
}

function startNextVoter() {
    if (voteLocked()) return;
    voteState.movies = shuffleMovies(voteState.movies);
    voteState.currentScores = {};
    voteState.currentIndex = 0;
    voteState.view = 'deck';
    renderVoteView('next');
}

function showVotePodium() {
    if (voteLocked() || voteState.ballots.length === 0) return;
    voteState.view = 'results';
    renderVoteView();
}

function askResetVote() {
    if (voteLocked()) return;
    const n = voteState.ballots.length;
    showVoteConfirm({
        title: 'Effacer ce vote ?',
        desc: `${pluralFr(n, 'vote enregistré', 'votes enregistrés')} et le podium seront supprimés. Cette action est définitive.`,
        cancelLabel: 'Garder',
        confirmLabel: 'Effacer',
        onConfirm: () => {
            const selectionMovies = getSelectionMovies();
            startFreshVote(selectionMovies.length >= 2 ? selectionMovies : voteState.movies);
            renderVoteView();
        },
    });
}

// ── Results ──────────────────────────────────────────────────────────────────
function renderVoteResults() {
    const scores = new Map();
    const vetoes = new Map();
    const negatives = new Map();
    const goods = new Map();
    const loves = new Map();

    voteState.movies.forEach(m => {
        const id = Number(m.id);
        scores.set(id, 0);
        vetoes.set(id, 0);
        negatives.set(id, 0);
        goods.set(id, 0);
        loves.set(id, 0);
    });

    voteState.ballots.forEach(ballot => {
        Object.entries(ballot).forEach(([rawId, val]) => {
            const id = Number(rawId);
            if (!scores.has(id)) return;
            scores.set(id, scores.get(id) + val);
            if (val === -2) vetoes.set(id, vetoes.get(id) + 1);
            if (val < 0) negatives.set(id, negatives.get(id) + 1);
            if (val === 1) goods.set(id, goods.get(id) + 1);
            if (val === 2) loves.set(id, loves.get(id) + 1);
        });
    });

    const ranked = [...voteState.movies].sort((a, b) => {
        const idA = Number(a.id);
        const idB = Number(b.id);
        const diff = scores.get(idB) - scores.get(idA);
        if (diff !== 0) return diff;
        const vetoDiff = vetoes.get(idA) - vetoes.get(idB);
        if (vetoDiff !== 0) return vetoDiff;
        const loveDiff = loves.get(idB) - loves.get(idA);
        if (loveDiff !== 0) return loveDiff;
        const ratingDiff = (b.vote_average || 0) - (a.vote_average || 0);
        if (ratingDiff !== 0) return ratingDiff;
        return a.title.localeCompare(b.title);
    });

    const winner = ranked[0];
    voteState.winnerId = winner?.id ?? null;
    setVoteAmbient(winner);

    const voterCount = voteState.ballots.length;
    const titleEl = document.getElementById('vote-modal-title');
    const subEl = document.getElementById('vote-modal-subtitle');
    if (titleEl) titleEl.textContent = 'Le choix du soir';
    if (subEl) subEl.textContent = `${pluralFr(voterCount, 'votant', 'votants')} · ${ranked.length} films`;

    const badgeEl = document.getElementById('vote-winner-badge');
    if (badgeEl && winner) {
        const winId = Number(winner.id);
        const winNeg = negatives.get(winId);
        const winPos = goods.get(winId) + loves.get(winId);
        const winVeto = vetoes.get(winId);
        const runnerUp = ranked[1];
        const tiedOnPoints = runnerUp && scores.get(Number(runnerUp.id)) === scores.get(winId);
        badgeEl.classList.remove('hidden', 'is-split');
        if (tiedOnPoints) {
            badgeEl.classList.add('is-split');
            badgeEl.innerHTML = `<i data-lucide="scale" size="14" aria-hidden="true"></i><span>Égalité de points avec ${escapeHtml(runnerUp.title)}</span>`;
        } else if (winPos === voterCount) {
            badgeEl.innerHTML = '<i data-lucide="sparkles" size="14" aria-hidden="true"></i><span>Unanimité</span>';
        } else if (winNeg === 0) {
            badgeEl.innerHTML = '<i data-lucide="check-circle-2" size="14" aria-hidden="true"></i><span>Sans opposition</span>';
        } else if (winVeto > 0) {
            badgeEl.classList.add('is-split');
            badgeEl.innerHTML = `<i data-lucide="alert-circle" size="14" aria-hidden="true"></i><span>Choix partagé (${winVeto} non)</span>`;
        } else {
            badgeEl.classList.add('is-split');
            badgeEl.innerHTML = '<i data-lucide="scale" size="14" aria-hidden="true"></i><span>Meilleur compromis</span>';
        }
    }

    const podiumEl = document.getElementById('vote-podium');
    if (podiumEl) {
        podiumEl.innerHTML = '';
        const topMovies = ranked.slice(0, 3);
        podiumEl.classList.toggle('is-duo', topMovies.length === 2);
        topMovies.forEach((m, idx) => {
            const place = idx + 1;
            const pts = scores.get(Number(m.id));
            const imgUrl = m.poster_path ? `https://image.tmdb.org/t/p/w342${m.poster_path}` : IMG_FALLBACK;
            const slot = document.createElement('div');
            slot.className = `podium-slot place-${place}`;
            slot.innerHTML = `
                <button class="podium-poster-btn" type="button" aria-label="Voir la fiche de ${escapeHtml(m.title)}">
                    <img src="${imgUrl}" alt="${escapeHtml(m.title)}">
                </button>
                <div class="podium-title">${escapeHtml(m.title)}</div>
                <div class="podium-pts ${scoreToneClass(pts)}">${formatSignedScore(pts)} pt${Math.abs(pts) > 1 ? 's' : ''}</div>
                <div class="podium-stand">#${place}</div>
            `;
            slot.querySelector('.podium-poster-btn')?.addEventListener('click', () => {
                closeVoteModal();
                openModal(m.id);
            });
            podiumEl.appendChild(slot);
        });
    }

    const rankingListEl = document.getElementById('vote-ranking-list');
    if (rankingListEl) {
        rankingListEl.innerHTML = '';
        ranked.forEach((m, idx) => {
            const id = Number(m.id);
            const pts = scores.get(id);
            const nTop = loves.get(id);
            const nUp = goods.get(id);
            const nVeto = vetoes.get(id);

            const chips = [];
            if (nTop > 0) chips.push(`<span class="vote-mood-chip is-top" title="${pluralFr(nTop, 'coup de cœur', 'coups de cœur')}"><i data-lucide="flame" size="11" aria-hidden="true"></i>${nTop}</span>`);
            if (nUp > 0) chips.push(`<span class="vote-mood-chip is-up" title="${pluralFr(nUp, 'chaud', 'chauds')}"><i data-lucide="thumbs-up" size="11" aria-hidden="true"></i>${nUp}</span>`);
            if (nVeto > 0) chips.push(`<span class="vote-mood-chip is-veto" title="${pluralFr(nVeto, 'non', 'non')}"><i data-lucide="ban" size="11" aria-hidden="true"></i>${nVeto}</span>`);

            const li = document.createElement('li');
            li.innerHTML = `
                <button type="button" class="vote-rank-row-btn" aria-label="Numéro ${idx + 1} : ${escapeHtml(m.title)}, ${formatSignedScore(pts)} points">
                    <span class="vote-rank-pos">${idx + 1}</span>
                    <span class="vote-rank-title">${escapeHtml(m.title)}</span>
                    <span class="vote-rank-moods">${chips.join('')}</span>
                    <span class="vote-rank-score ${scoreToneClass(pts)}">${formatSignedScore(pts)}</span>
                </button>
            `;
            li.querySelector('button')?.addEventListener('click', () => {
                closeVoteModal();
                openModal(m.id);
            });
            rankingListEl.appendChild(li);
        });
    }

    if (window.lucide) window.lucide.createIcons();
}

// ─── Filter & Sorting ─────────────────────────────────────────────────────────
function applyFilter(type, value) {
    state.activeFilter = { type, value };
    closeModal(null, true);
    applySort();
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function resetAll() {
    state.activeFilter = null;
    applySort();
}

function applySort() {
    Store.set('sortPref', state.sortPref);

    if (state.sortPref === 'genre' && !state.activeFilter) {
        state.allMovies.sort((a, b) => a.title.localeCompare(b.title));
    } else {
        state.allMovies.sort((a, b) => {
            if (state.separateWatched && a.watched !== b.watched) {
                return (a.watched ? 1 : 0) - (b.watched ? 1 : 0);
            }

            switch (state.sortPref) {
                case 'alpha':
                    return a.title.localeCompare(b.title);
                case 'recent':
                    return new Date(b.release_date || 0) - new Date(a.release_date || 0);
                case 'old':
                    return new Date(a.release_date || 0) - new Date(b.release_date || 0);
                case 'rating':
                    return (b.vote_average || 0) - (a.vote_average || 0);
                case 'short':
                    return (a.runtime || 0) - (b.runtime || 0);
                case 'long':
                    return (b.runtime || 0) - (a.runtime || 0);
                case 'random':
                    return (a._rand ??= Math.random()) - (b._rand ??= Math.random());
                case 'default':
                default:
                    return b.id - a.id;
            }
        });
    }

    renderGrid();
}

function toggleSortBehavior() {
    state.separateWatched = !state.separateWatched;
    Store.set('separateWatched', state.separateWatched);

    const btn = document.getElementById('btn-sort-behavior');
    if (btn) {
        btn.classList.toggle('active', state.separateWatched);
        btn.innerHTML = `<i data-lucide="${state.separateWatched ? 'eye-off' : 'eye'}" size="16"></i>`;
        if (window.lucide) window.lucide.createIcons();
    }

    showToast(state.separateWatched ? 'Films vus regroupés en bas' : 'Films vus mélangés');
    applySort();
}

function toggleTitleBehavior() {
    state.alwaysShowTitles = !state.alwaysShowTitles;
    Store.set('alwaysShowTitles', state.alwaysShowTitles);

    const btn = document.getElementById('btn-toggle-titles');
    if (btn) btn.classList.toggle('active', state.alwaysShowTitles);
    document.body.classList.toggle('show-titles', state.alwaysShowTitles);

    showToast(state.alwaysShowTitles ? 'Titres toujours affichés' : 'Titres au survol');
}

// ─── Search Functionality ─────────────────────────────────────────────────────
let debounceTimer;
let searchAbortController;

function openSearchAndFocus() {
    document.querySelector('.header-content')?.classList.add('search-active');
    searchInput?.focus();
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function closeSearchMobile() {
    if (searchInput) searchInput.value = '';
    if (resultsBox) resultsBox.style.display = 'none';
    clearBtn?.classList.remove('visible');
    document.querySelector('.header-content')?.classList.remove('search-active');
}

function clearSearch() {
    if (searchInput) {
        searchInput.value = '';
        searchInput.focus();
    }
    if (resultsBox) resultsBox.style.display = 'none';
    clearBtn?.classList.remove('visible');
}

if (searchInput) {
    searchInput.addEventListener('input', (e) => {
        clearTimeout(debounceTimer);
        const q = e.target.value;
        if (clearBtn) clearBtn.classList.toggle('visible', q.length > 0);

        if (searchAbortController) searchAbortController.abort();
        searchAbortController = new AbortController();

        if (q.trim().length < 2) {
            if (resultsBox) resultsBox.style.display = 'none';
            return;
        }

        debounceTimer = setTimeout(async () => {
            const queryClean = q.toLowerCase().trim();

            // 1. Local matches
            const localMatches = state.allMovies.filter(m =>
                (m.title && m.title.toLowerCase().includes(queryClean)) ||
                (m.original_title && m.original_title.toLowerCase().includes(queryClean))
            );

            // 2. Remote TMDB query
            const data = await fetchTMDB('search/movie', `&query=${encodeURIComponent(q.trim())}`, 'fr-FR', {
                signal: searchAbortController.signal,
            });

            if (searchInput.value.trim() !== q.trim()) return;

            const remoteResults = data?.results || [];

            if (!localMatches.length && !remoteResults.length) {
                if (resultsBox) {
                    resultsBox.innerHTML = '<div style="padding: 16px; text-align: center; color: var(--text-muted);">Aucun résultat</div>';
                    resultsBox.style.display = 'block';
                }
                return;
            }

            if (!resultsBox) return;
            resultsBox.innerHTML = '';
            resultsBox.style.display = 'block';

            // Render Local Matches First
            if (localMatches.length > 0) {
                localMatches.slice(0, 4).forEach(m => {
                    const div = document.createElement('div');
                    div.className = 'result-item';
                    div.style.background = 'rgba(255, 255, 255, 0.04)';

                    const img = m.poster_path ? `https://image.tmdb.org/t/p/w92${m.poster_path}` : IMG_FALLBACK;
                    const isWatched = m.watched;
                    const badgeText = isWatched ? 'Vu' : 'Dans la liste';
                    const badgeIcon = isWatched ? 'check' : 'bookmark';
                    const badgeColor = isWatched ? 'var(--green)' : '#fbbf24';
                    const badgeBg = isWatched ? 'rgba(16, 185, 129, 0.2)' : 'rgba(251, 191, 36, 0.2)';
                    const badgeBorder = isWatched ? 'rgba(16, 185, 129, 0.35)' : 'rgba(251, 191, 36, 0.35)';

                    div.innerHTML = `
                        <img src="${img}" alt="${m.title}">
                        <div class="result-info">
                            <span class="result-title">${m.title}</span>
                            <span class="result-year">${(m.release_date || '').split('-')[0]}${m.director ? ` • ${m.director}` : ''}</span>
                        </div>
                        <div class="in-library-badge" style="background: ${badgeBg}; color: ${badgeColor}; border: 1px solid ${badgeBorder}">
                            <i data-lucide="${badgeIcon}" size="12"></i> ${badgeText}
                        </div>
                    `;

                    div.addEventListener('click', () => {
                        resultsBox.style.display = 'none';
                        searchInput.value = '';
                        clearBtn?.classList.remove('visible');
                        document.querySelector('.header-content')?.classList.remove('search-active');
                        openModal(m.id);
                    });

                    resultsBox.appendChild(div);
                });
            }

            // Render Remote Matches (filtering out already local items)
            const filteredRemote = remoteResults
                .filter(m => !state.allMovies.some(local => local.tmdb_id === m.id))
                .sort((a, b) => (b.popularity || 0) - (a.popularity || 0))
                .slice(0, 8);

            filteredRemote.forEach(m => {
                const div = document.createElement('div');
                div.className = 'result-item';
                const img = m.poster_path ? `https://image.tmdb.org/t/p/w92${m.poster_path}` : IMG_FALLBACK;
                const year = (m.release_date || '').split('-')[0];

                div.innerHTML = `
                    <img src="${img}" alt="${m.title}">
                    <div class="result-info">
                        <span class="result-title">${m.title}</span>
                        <span class="result-year">${year}</span>
                    </div>
                `;

                div.addEventListener('click', () => {
                    resultsBox.style.display = 'none';
                    searchInput.value = '';
                    clearBtn?.classList.remove('visible');
                    document.querySelector('.header-content')?.classList.remove('search-active');
                    openPreviewModal(m.id);
                });

                resultsBox.appendChild(div);
            });

            if (window.lucide) window.lucide.createIcons();
        }, 280);
    });
}

// ─── Modal Implementation ─────────────────────────────────────────────────────
function updateModalOpenClass() {
    const isModalOpen = modalOverlay && modalOverlay.classList.contains('open');
    const isAssistantOpen = assistantState && assistantState.isOpen;
    const isOpen = Boolean(isModalOpen || isAssistantOpen);
    const wasOpen = document.documentElement.classList.contains('modal-open');
    const main = document.getElementById('main-content');

    if (isOpen && !wasOpen) {
        if (main) main.style.transformOrigin = `50% ${window.scrollY + window.innerHeight / 2}px`;
        document.documentElement.classList.add('modal-open');
        document.body.classList.add('modal-open');
    } else if (!isOpen && wasOpen) {
        document.documentElement.classList.remove('modal-open');
        document.body.classList.remove('modal-open');
    }
}

function openModalOverlay() {
    if (!modalOverlay) return;
    modalOverlay.style.display = 'flex';
    requestAnimationFrame(() => {
        modalOverlay.classList.add('open');
        updateModalOpenClass();
        const scrollWrapper = document.getElementById('modal-scroll-wrapper');
        if (scrollWrapper) scrollWrapper.scrollTop = 0;

        const sentinel = document.getElementById('sticky-sentinel');
        if (sentinel) stickyHeaderObserver.observe(sentinel);
    });
}

function closeModal(e, force = false) {
    if (!modalOverlay) return;
    if (force || (e && e.target === modalOverlay)) {
        modalOverlay.classList.remove('open');
        updateModalOpenClass();
        setTimeout(() => {
            modalOverlay.style.display = 'none';
            stickyHeaderObserver.disconnect();
            state.currentOpenId = null;
            state.isPreviewMode = false;
            state.previewMovie = null;
        }, 300);
    }
}

function renderStars(voteAverage) {
    const starsContainer = document.getElementById('m-rating-stars');
    if (!starsContainer) return;
    starsContainer.innerHTML = '';
    const score = (voteAverage || 0) / 2;
    const rounded = Math.round(score * 2) / 2;

    for (let i = 1; i <= 5; i++) {
        if (i <= Math.floor(rounded)) {
            starsContainer.innerHTML += `<i data-lucide="star" fill="currentColor"></i>`;
        } else if (i === Math.ceil(rounded) && !Number.isInteger(rounded)) {
            starsContainer.innerHTML += SVG_HALF_STAR;
        } else {
            starsContainer.innerHTML += `<i data-lucide="star" class="text-gray-700" style="opacity: 0.35;"></i>`;
        }
    }
    if (voteAverage) {
        starsContainer.innerHTML += `<span class="modal-rating-num">${voteAverage.toFixed(1)}</span>`;
    }
}

async function fetchAllocineLink(imdbId, title, btn) {
    if (!btn) return;
    btn.href = `https://www.allocine.fr/rechercher/?q=${encodeURIComponent(title)}`;

    if (!imdbId) return;
    try {
        const query = `SELECT ?allocine_id WHERE { ?item wdt:P345 "${imdbId}". ?item wdt:P1265 ?allocine_id. }`;
        const res = await fetch(`https://query.wikidata.org/sparql?query=${encodeURIComponent(query)}&format=json`, {
            headers: { Accept: 'application/sparql-results+json' },
        });
        if (res.ok) {
            const data = await res.json();
            const allocineId = data.results.bindings?.[0]?.allocine_id?.value;
            if (allocineId) {
                btn.href = `https://www.allocine.fr/film/fichefilm_gen_cfilm=${allocineId}.html`;
            }
        }
    } catch {}
}

function populateModalData(m) {
    const titleEl = document.getElementById('m-title');
    const synopsisEl = document.getElementById('m-synopsis');
    const dateEl = document.getElementById('m-date');
    const runtimeEl = document.getElementById('m-runtime');
    const genreEl = document.getElementById('m-genre');
    const directorEl = document.getElementById('m-director');
    const backdropEl = document.getElementById('m-backdrop');
    const ambientEl = document.getElementById('modal-ambient-bg');

    if (titleEl) titleEl.textContent = m.title;
    if (synopsisEl) synopsisEl.textContent = m.overview || 'Pas de description.';
    if (dateEl) dateEl.textContent = (m.release_date || '').split('-')[0] || '';
    if (runtimeEl) runtimeEl.textContent = formatRuntime(m.runtime);

    // Smart clickable genre links
    if (genreEl) {
        genreEl.innerHTML = (m.genres || []).map(g =>
            `<span class="smart-link" onclick="window.appUi.applyFilter('genre', '${g.name.replace(/'/g, "\\'")}')">${g.name}</span>`
        ).join(' • ');
    }

    // Smart clickable director link
    if (directorEl) {
        directorEl.innerHTML = m.director && m.director !== 'Inconnu'
            ? `De <span class="director-name smart-link" onclick="window.appUi.applyFilter('director', '${m.director.replace(/'/g, "\\'")}')">${m.director}</span>`
            : '';
    }

    const backUrl = m.backdrop_path ? `https://image.tmdb.org/t/p/w780${m.backdrop_path}` : (m.poster_path ? `https://image.tmdb.org/t/p/w780${m.poster_path}` : IMG_FALLBACK);
    if (backdropEl) backdropEl.src = backUrl;
    if (ambientEl) ambientEl.style.backgroundImage = `url(${m.poster_path ? `https://image.tmdb.org/t/p/w342${m.poster_path}` : backUrl})`;

    renderStars(m.vote_average);
}

function openModal(id) {
    const m = state.allMovies.find(x => x.id === id);
    if (!m) return;

    state.currentOpenId = id;
    state.isPreviewMode = false;
    state.previewMovie = null;

    // Check if assistant pitched this movie or if cache has overview
    if (!m.overview || m.overview === 'Pas de description.') {
        if (assistantState.currentMovie && Number(assistantState.currentMovie.id) === Number(m.id) && assistantState.currentMovie.overview) {
            m.overview = assistantState.currentMovie.overview;
        } else {
            const cached = Store.getCache(m.tmdb_id);
            if (cached && cached.overview) {
                m.overview = cached.overview;
            }
        }
    }

    populateModalData(m);

    // If overview is still missing, fetch dynamically from TMDB
    if (!m.overview || m.overview === 'Pas de description.') {
        const synopsisEl = document.getElementById('m-synopsis');
        if (synopsisEl) synopsisEl.textContent = 'Chargement du résumé...';

        fetchTMDB(`movie/${m.tmdb_id}`).then(data => {
            if (data && data.overview) {
                m.overview = data.overview;
                const existingCache = Store.getCache(m.tmdb_id) || {};
                Store.setCache(m.tmdb_id, { ...existingCache, overview: data.overview });
                if (state.currentOpenId === id && synopsisEl) {
                    synopsisEl.textContent = data.overview;
                }
            } else if (state.currentOpenId === id && synopsisEl) {
                synopsisEl.textContent = 'Pas de description disponible.';
            }
        }).catch(() => {
            if (state.currentOpenId === id && synopsisEl) {
                synopsisEl.textContent = 'Pas de description disponible.';
            }
        });
    }

    // Show Library actions, hide preview actions
    document.getElementById('library-actions')?.classList.remove('hidden');
    document.getElementById('preview-actions')?.classList.add('hidden');
    const delBtn = document.getElementById('btn-delete');
    if (delBtn) {
        delBtn.style.display = 'block';
        delBtn.innerText = 'Retirer de la liste';
    }

    updateWatchUI(m.watched);
    updateModalBookmarkUI(id);

    const allocineBtn = document.getElementById('btn-allocine');
    fetchAllocineLink(m.imdb_id, m.title, allocineBtn);

    openModalOverlay();
    if (window.lucide) window.lucide.createIcons();
}

async function openPreviewModal(tmdbId) {
    state.isPreviewMode = true;
    state.currentOpenId = null;

    // Fetch deep details for preview
    const data = await fetchTMDB(`movie/${tmdbId}`, '&append_to_response=credits,images&include_image_language=fr,null');
    if (!data) {
        showToast("Impossible de charger les détails du film");
        return;
    }

    const dir = data.credits?.crew?.find(p => p.job === 'Director')?.name || 'Inconnu';
    const previewObj = {
        tmdb_id: tmdbId,
        title: data.title || data.original_title || 'Titre inconnu',
        original_title: data.original_title || '',
        poster_path: data.poster_path || (data.images?.posters?.length > 0 ? data.images.posters[0].file_path : null),
        backdrop_path: data.backdrop_path,
        overview: data.overview || '',
        release_date: data.release_date,
        vote_average: data.vote_average || 0,
        runtime: data.runtime || 0,
        director: dir,
        genres: data.genres || [],
        imdb_id: data.imdb_id || '',
    };

    state.previewMovie = previewObj;
    populateModalData(previewObj);
    updateModalBookmarkUI(null);

    // Show preview actions, hide library actions
    document.getElementById('library-actions')?.classList.add('hidden');
    document.getElementById('preview-actions')?.classList.remove('hidden');
    const delBtn = document.getElementById('btn-delete');
    if (delBtn) delBtn.style.display = 'none';

    const allocinePreviewBtn = document.getElementById('btn-allocine-preview');
    fetchAllocineLink(previewObj.imdb_id, previewObj.title, allocinePreviewBtn);

    openModalOverlay();
    if (window.lucide) window.lucide.createIcons();
}

function updateWatchUI(isWatched) {
    const btn = document.getElementById('btn-watch');
    if (!btn) return;
    btn.innerHTML = isWatched
        ? `<i data-lucide="check-circle" size="18" aria-hidden="true"></i> <span>Vu !</span>`
        : `<i data-lucide="eye" size="18" aria-hidden="true"></i> <span>Marquer Vu</span>`;
    btn.classList.toggle('watched', isWatched);
    if (window.lucide) window.lucide.createIcons();
}

async function toggleWatchedCurrent() {
    if (!state.currentOpenId) return;
    const m = state.allMovies.find(x => x.id === state.currentOpenId);
    if (!m) return;

    const newState = !m.watched;
    m.watched = newState;
    if (newState && removeFromSelection(state.currentOpenId, { silent: true })) {
        showToast('Marqué vu et retiré de ma sélection');
    }
    updateWatchUI(m.watched);
    applySort();

    try {
        await fetch('/api/movies', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: state.currentOpenId, watched: newState }),
        });
    } catch (e) {
        console.error('Error toggling watched:', e);
    }
}

async function deleteCurrent() {
    const btn = document.getElementById('btn-delete');
    if (!btn) return;
    if (btn.innerText !== '⚠️ Confirmer ?') {
        btn.innerText = '⚠️ Confirmer ?';
        return;
    }

    const idToDelete = state.currentOpenId;
    removeFromSelection(idToDelete, { silent: true });
    state.allMovies = state.allMovies.filter(m => m.id !== idToDelete);
    applySort();
    closeModal(null, true);
    showToast('Film supprimé');

    try {
        await fetch('/api/movies', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: idToDelete }),
        });
    } catch (e) {
        console.error('Error deleting movie:', e);
    }
}

async function addCurrentPreview() {
    if (!state.previewMovie) return;
    const tmdbId = state.previewMovie.tmdb_id;

    if (state.allMovies.some(m => m.tmdb_id === tmdbId)) {
        showToast('Déjà dans la liste !');
        closeModal(null, true);
        return;
    }

    try {
        const res = await fetch('/api/movies', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tmdb_id: tmdbId }),
        });

        if (res.ok) {
            const data = await res.json();
            const newRow = Array.isArray(data) ? data[0] : data;

            const newId = newRow.id || Date.now();
            const fullMovie = {
                ...state.previewMovie,
                id: newId,
                watched: false,
            };

            state.allMovies.unshift(fullMovie);
            applySort();
            closeModal(null, true);
            showToast('Film ajouté !');
            window.scrollTo({ top: 0, behavior: 'smooth' });
        } else {
            showToast("Erreur lors de l'ajout");
        }
    } catch (e) {
        console.error('Error adding movie:', e);
        showToast("Erreur lors de l'ajout");
    }
}

// ─── Assistant ("Le Vendeur") Implementation ──────────────────────────────────
const assistantModal = document.getElementById('assistant-modal');
const btnOpenAssistant = document.getElementById('btn-open-assistant');
const btnAssistantClose = document.getElementById('btn-assistant-close');
const btnAssistantRestart = document.getElementById('btn-assistant-restart');
const assistantChatMessages = document.getElementById('assistant-chat-messages');
const assistantScrollArea = document.getElementById('assistant-scroll-area');
const assistantLoading = document.getElementById('assistant-loading');
const btnAcceptPick = document.getElementById('btn-accept-pick');
const btnPassPick = document.getElementById('btn-pass-pick');
const assistantInputForm = document.getElementById('assistant-input-form');
const assistantUserInput = document.getElementById('assistant-user-input');
const assistantCharCount = document.getElementById('assistant-char-count');
const btnAssistantSend = document.getElementById('btn-assistant-send');
const assistantCooldownBar = document.getElementById('assistant-cooldown-bar');
const assistantCooldownText = document.getElementById('assistant-cooldown-text');
const assistantMainView = document.getElementById('assistant-main-view');
const assistantTicketView = document.getElementById('assistant-ticket-view');
const ticketCardContent = document.getElementById('ticket-card-content');
const btnTicketOpenDetails = document.getElementById('btn-ticket-open-details');
const btnTicketRestart = document.getElementById('btn-ticket-restart');
const btnTicketClose = document.getElementById('btn-ticket-close');
const assistantAmbientBg = document.getElementById('assistant-ambient-bg');

const assistantState = {
    isOpen: false,
    isFirstTurn: true,
    rejectedIds: [],
    history: [],
    currentMovie: null,
    currentMessage: '',
    isLoading: false,
    cooldownRemaining: 0,
    cooldownTimer: null,
    tonightPick: Store.get('films_tonight_pick', null)
};

function escapeHtml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function openAssistantModal() {
    if (!assistantModal) return;
    assistantState.isOpen = true;
    assistantModal.style.display = 'flex';
    requestAnimationFrame(() => {
        assistantModal.classList.add('open');
        updateModalOpenClass();
    });

    if (assistantState.isFirstTurn || !assistantState.currentMovie) {
        startAssistantSession();
    }
}

function closeAssistantModal(force = false) {
    if (!assistantModal) return;
    assistantState.isOpen = false;
    assistantModal.classList.remove('open');
    updateModalOpenClass();
    setTimeout(() => {
        assistantModal.style.display = 'none';
    }, 300);
}

function startAssistantSession() {
    assistantState.isFirstTurn = true;
    assistantState.rejectedIds = [];
    assistantState.history = [];
    assistantState.currentMovie = null;
    assistantState.currentMessage = '';
    assistantState.isLoading = false;
    if (assistantState.cooldownTimer) clearInterval(assistantState.cooldownTimer);
    assistantState.cooldownRemaining = 0;

    assistantMainView?.classList.remove('hidden');
    assistantTicketView?.classList.add('hidden');
    if (assistantChatMessages) assistantChatMessages.innerHTML = '';
    if (assistantUserInput) assistantUserInput.value = '';
    updateCharCount();
    updateCooldownUI(0);
    setInputControlsEnabled(false);

    fetchAssistantTurn({
        isFirstTurn: true,
        rejectedIds: [],
        history: [],
        userInput: ''
    });
}

function scrollAssistantToBottom() {
    if (!assistantScrollArea) return;
    requestAnimationFrame(() => {
        assistantScrollArea.scrollTo({ top: assistantScrollArea.scrollHeight, behavior: 'smooth' });
    });
}

function scrollAssistantToNewTurn(element) {
    if (!assistantScrollArea) return;
    requestAnimationFrame(() => {
        if (element) {
            const targetTop = element.offsetTop - 12;
            assistantScrollArea.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
        } else {
            assistantScrollArea.scrollTo({ top: assistantScrollArea.scrollHeight, behavior: 'smooth' });
        }
    });
}

function updateCooldownUI(remaining) {
    if (remaining > 0) {
        assistantCooldownBar?.classList.remove('hidden');
        if (assistantCooldownText) {
            assistantCooldownText.textContent = `Jean-Marc réfléchit... (${remaining}s)`;
        }
    } else {
        assistantCooldownBar?.classList.add('hidden');
    }
}

function setInputControlsEnabled(enabled) {
    if (btnAcceptPick) btnAcceptPick.disabled = !enabled;
    if (btnPassPick) btnPassPick.disabled = !enabled;
    if (btnAssistantSend) btnAssistantSend.disabled = !enabled;
    if (assistantUserInput) assistantUserInput.disabled = !enabled;
}

function startCooldown(seconds = 3) {
    assistantState.cooldownRemaining = seconds;
    setInputControlsEnabled(false);
    updateCooldownUI(assistantState.cooldownRemaining);

    if (assistantState.cooldownTimer) clearInterval(assistantState.cooldownTimer);
    assistantState.cooldownTimer = setInterval(() => {
        assistantState.cooldownRemaining--;
        updateCooldownUI(assistantState.cooldownRemaining);
        if (assistantState.cooldownRemaining <= 0) {
            clearInterval(assistantState.cooldownTimer);
            assistantState.cooldownTimer = null;
            setInputControlsEnabled(true);
            if (assistantUserInput && window.innerWidth > 640) assistantUserInput.focus();
        }
    }, 1000);
}

function updateCharCount() {
    if (!assistantUserInput || !assistantCharCount) return;
    const remaining = 150 - (assistantUserInput.value.length || 0);
    assistantCharCount.textContent = remaining;
}

async function fetchAssistantTurn(payload) {
    assistantState.isLoading = true;
    setInputControlsEnabled(false);
    assistantLoading?.classList.remove('hidden');
    scrollAssistantToBottom();

    try {
        const res = await fetch('/api/assistant', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            throw new Error(errData.error || `Erreur serveur (${res.status})`);
        }

        const data = await res.json();
        if (data._debug) {
            console.log("🧠 Vendeur Debug:", data._debug);
        }
        if (!data.movie) {
            throw new Error(data.error || "Aucun film n'a été retourné");
        }

        assistantState.isFirstTurn = false;
        const matchedLocal = state.allMovies.find(m => m.id === data.movie.id);
        assistantState.currentMovie = {
            ...data.movie,
            overview: data.movie.overview || matchedLocal?.overview || 'Synopsis non disponible.',
            genres: Array.isArray(data.movie.genres) ? data.movie.genres : (matchedLocal?.genres || [])
        };
        assistantState.currentMessage = data.message || '';

        if (assistantAmbientBg) {
            const bgImg = assistantState.currentMovie.backdrop_path 
                ? `https://image.tmdb.org/t/p/w780${assistantState.currentMovie.backdrop_path}`
                : (assistantState.currentMovie.poster_path ? `https://image.tmdb.org/t/p/w342${assistantState.currentMovie.poster_path}` : '');
            if (bgImg) assistantAmbientBg.style.backgroundImage = `url(${bgImg})`;
        }

        renderPitchTurn(assistantState.currentMovie, assistantState.currentMessage);
        startCooldown(3);

    } catch (err) {
        console.error('Assistant turn error:', err);
        renderErrorBubble(err.message || 'Jean-Marc a eu un petit problème pour fouiller dans ses rayons. Réessaie dans un instant.');
        setInputControlsEnabled(true);
    } finally {
        assistantState.isLoading = false;
        assistantLoading?.classList.add('hidden');
    }
}

function renderPitchTurn(movie, message) {
    if (!assistantChatMessages) return;

    const posterUrl = movie.poster_path 
        ? `https://image.tmdb.org/t/p/w342${movie.poster_path}` 
        : IMG_FALLBACK;
    const year = (movie.release_date || '').split('-')[0] || 'Inconnue';
    const rating = Number(movie.vote_average) ? Number(movie.vote_average).toFixed(1) : '-';
    const runtime = movie.runtime ? formatRuntime(movie.runtime) : '';
    const genres = Array.isArray(movie.genres) 
        ? movie.genres.map(g => (typeof g === 'string' ? g : (g.name || ''))).filter(Boolean)
        : [];
    const genresHtml = genres.slice(0, 4).map(g => `<span class="amc-genre-tag">${escapeHtml(g)}</span>`).join('');
    const synopsis = movie.overview || 'Synopsis non disponible.';

    const div = document.createElement('div');
    div.className = 'assistant-feed-item assistant-pitch-group';
    div.dataset.movieId = movie.id;

    div.innerHTML = `
        <div class="assistant-bubble">
            <div class="bubble-header">
                <span class="bubble-author">Jean-Marc</span>
            </div>
            <p class="bubble-text">${escapeHtml(message)}</p>
        </div>

        <div class="assistant-movie-card">
            <div class="amc-poster-wrap" title="Voir la fiche complète">
                <img src="${posterUrl}" alt="${escapeHtml(movie.title || '')}" class="amc-poster" loading="lazy" onerror="this.src='${IMG_FALLBACK}'">
            </div>
            <div class="amc-details">
                <div class="amc-header">
                    <h4 class="amc-title">${escapeHtml(movie.title || movie.original_title || 'Titre inconnu')}</h4>
                    <span class="amc-year">(${year})</span>
                </div>
                <div class="amc-meta-row">
                    ${rating !== '-' ? `<span class="amc-meta-item amc-rating-pill"><i data-lucide="star" size="12" aria-hidden="true"></i> ${rating}</span>` : ''}
                    ${runtime ? `<span class="amc-meta-item"><i data-lucide="clock" size="12" aria-hidden="true"></i> ${runtime}</span>` : ''}
                    ${movie.director && movie.director !== 'Inconnu' ? `<span class="amc-meta-item amc-director" title="${escapeHtml(movie.director)}"><i data-lucide="user" size="12" aria-hidden="true"></i> ${escapeHtml(movie.director)}</span>` : ''}
                </div>
                <div class="amc-genres">
                    ${genresHtml}
                </div>
                <div class="amc-synopsis-wrap">
                    <p class="amc-synopsis ${synopsis.length > 130 ? 'collapsed' : ''}">${escapeHtml(synopsis)}</p>
                    ${synopsis.length > 130 ? '<button type="button" class="amc-expand-btn">Lire la suite</button>' : ''}
                </div>
            </div>
        </div>
    `;

    const expandBtn = div.querySelector('.amc-expand-btn');
    if (expandBtn) {
        expandBtn.addEventListener('click', () => {
            const synEl = div.querySelector('.amc-synopsis');
            if (synEl) {
                const isCollapsed = synEl.classList.contains('collapsed');
                synEl.classList.toggle('collapsed');
                expandBtn.textContent = isCollapsed ? 'Réduire' : 'Lire la suite';
            }
        });
    }

    div.querySelector('.amc-poster-wrap')?.addEventListener('click', () => {
        const localMovie = state.allMovies.find(x => x.id === movie.id);
        if (localMovie && !localMovie.overview && movie.overview) {
            localMovie.overview = movie.overview;
        }
        openModal(movie.id);
    });

    assistantChatMessages.appendChild(div);
    if (window.lucide) window.lucide.createIcons();
    scrollAssistantToNewTurn(div);
}

function renderUserBubble(text) {
    if (!assistantChatMessages) return;
    const div = document.createElement('div');
    div.className = 'assistant-feed-item user-reply-item';
    div.innerHTML = `
        <div class="user-bubble">
            <p class="user-bubble-text">${escapeHtml(text)}</p>
        </div>
    `;
    assistantChatMessages.appendChild(div);
    scrollAssistantToBottom();
}

function renderErrorBubble(errorText) {
    if (!assistantChatMessages) return;
    const div = document.createElement('div');
    div.className = 'assistant-feed-item';
    div.innerHTML = `
        <div class="assistant-bubble" style="border-color: rgba(244, 63, 94, 0.4); background: rgba(244, 63, 94, 0.08);">
            <div class="bubble-header">
                <span class="bubble-author" style="color: var(--accent);">Jean-Marc</span>
            </div>
            <p class="bubble-text">${escapeHtml(errorText)}</p>
        </div>
    `;
    assistantChatMessages.appendChild(div);
}

function renderTicketView(movie, winningPitch) {
    if (!ticketCardContent) return;
    const posterUrl = movie.poster_path 
        ? `https://image.tmdb.org/t/p/w342${movie.poster_path}` 
        : IMG_FALLBACK;
    const year = (movie.release_date || '').split('-')[0] || 'Inconnue';
    const rating = Number(movie.vote_average) ? Number(movie.vote_average).toFixed(1) : '-';
    const runtime = movie.runtime ? formatRuntime(movie.runtime) : 'Durée inconnue';
    const director = movie.director && movie.director !== 'Inconnu' ? movie.director : '';
    const genres = Array.isArray(movie.genres) 
        ? movie.genres.map(g => (typeof g === 'string' ? g : (g.name || ''))).filter(Boolean)
        : [];
    const genresStr = genres.join(' • ') || 'Film';

    ticketCardContent.innerHTML = `
        <div class="ticket-poster-wrap">
            <img src="${posterUrl}" alt="${escapeHtml(movie.title || '')}" class="ticket-poster" onerror="this.src='${IMG_FALLBACK}'">
        </div>
        <h3 class="ticket-title">${escapeHtml(movie.title || movie.original_title || 'Titre inconnu')} (${year})</h3>
        <div class="ticket-meta">
            <span>⭐ ${rating}</span>
            <span>•</span>
            <span>⏱️ ${runtime}</span>
            ${director ? `<span>•</span><span>🎬 ${escapeHtml(director)}</span>` : ''}
        </div>
        <div style="font-size: 0.8rem; color: #fbbf24; margin-bottom: 12px; font-weight: 600;">
            ${escapeHtml(genresStr)}
        </div>
        ${winningPitch ? `<div class="ticket-quote">« ${escapeHtml(winningPitch)} »</div>` : ''}
        <p class="ticket-synopsis">${escapeHtml(movie.overview || 'Bonne séance en famille !')}</p>
    `;

    if (window.lucide) window.lucide.createIcons();
}

function acceptCurrentPick() {
    if (!assistantState.currentMovie || assistantState.isLoading) return;
    
    const movie = assistantState.currentMovie;
    assistantState.tonightPick = {
        id: movie.id,
        title: movie.title || movie.original_title,
        poster_path: movie.poster_path,
        selectedAt: Date.now()
    };
    Store.set('films_tonight_pick', assistantState.tonightPick);

    renderTicketView(movie, assistantState.currentMessage);
    assistantMainView?.classList.add('hidden');
    assistantTicketView?.classList.remove('hidden');

    showToast('🎉 Film choisi pour ce soir ! Bon visionnage !');
}

function passCurrentPick() {
    if (!assistantState.currentMovie || assistantState.isLoading || assistantState.cooldownRemaining > 0) return;

    const m = assistantState.currentMovie;
    assistantState.rejectedIds.push(Number(m.id));

    const year = (m.release_date || '').split('-')[0] || 'Inconnue';
    const genresStr = Array.isArray(m.genres) 
        ? m.genres.map(g => (typeof g === 'string' ? g : (g.name || ''))).filter(Boolean).join(', ')
        : 'Général';
    const modelTurnText = `[Film proposé : #${m.id} - ${m.title || m.original_title} (${year}, ${genresStr}, ${m.runtime || 0}m)] ${assistantState.currentMessage}`;
    assistantState.history.push({ role: 'model', text: modelTurnText });

    renderUserBubble('🎲 Autre film, change de registre !');

    fetchAssistantTurn({
        isFirstTurn: false,
        rejectedIds: assistantState.rejectedIds,
        history: assistantState.history,
        userInput: 'PASS'
    });

    assistantState.history.push({ role: 'user', text: '[ACTION: PASS]' });
}

function handleUserTextSubmit(e) {
    if (e) e.preventDefault();
    if (!assistantState.currentMovie || assistantState.isLoading || assistantState.cooldownRemaining > 0) return;

    const rawText = assistantUserInput?.value || '';
    const cleanText = rawText.trim().slice(0, 150);
    if (!cleanText) return;

    if (assistantUserInput) assistantUserInput.value = '';
    updateCharCount();

    const m = assistantState.currentMovie;
    assistantState.rejectedIds.push(Number(m.id));

    const year = (m.release_date || '').split('-')[0] || 'Inconnue';
    const genresStr = Array.isArray(m.genres) 
        ? m.genres.map(g => (typeof g === 'string' ? g : (g.name || ''))).filter(Boolean).join(', ')
        : 'Général';
    const modelTurnText = `[Film proposé : #${m.id} - ${m.title || m.original_title} (${year}, ${genresStr}, ${m.runtime || 0}m)] ${assistantState.currentMessage}`;
    assistantState.history.push({ role: 'model', text: modelTurnText });

    renderUserBubble(cleanText);

    fetchAssistantTurn({
        isFirstTurn: false,
        rejectedIds: assistantState.rejectedIds,
        history: assistantState.history,
        userInput: cleanText
    });

    assistantState.history.push({ role: 'user', text: `Message du client : "${cleanText}"` });
}

// ─── Event Bindings ───────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
    // Mobile search open/close
    document.getElementById('mobile-search-trigger')?.addEventListener('click', openSearchAndFocus);
    document.getElementById('mobile-search-close')?.addEventListener('click', closeSearchMobile);
    clearBtn?.addEventListener('click', clearSearch);

    // Active filter reset
    document.getElementById('active-filter')?.addEventListener('click', resetAll);

    // Toolbar buttons
    document.getElementById('btn-toggle-titles')?.addEventListener('click', toggleTitleBehavior);
    document.getElementById('btn-sort-behavior')?.addEventListener('click', toggleSortBehavior);

    // Sort select change
    sortSelect?.addEventListener('change', (e) => {
        state.sortPref = e.target.value;
        if (state.sortPref === 'random') state.allMovies.forEach(m => { m._rand = Math.random(); });
        const sortLabel = document.getElementById('sort-label-text');
        if (sortLabel && sortSelect.selectedIndex >= 0) {
            sortLabel.textContent = sortSelect.options[sortSelect.selectedIndex].text;
        }
        applySort();
    });

    // Modal action buttons
    document.getElementById('btn-modal-bookmark')?.addEventListener('click', () => toggleSelection(state.currentOpenId));
    document.getElementById('btn-clear-selection')?.addEventListener('click', clearSelection);
    document.getElementById('btn-vote-selection')?.addEventListener('click', openVoteModal);
    document.getElementById('btn-vote-close')?.addEventListener('click', closeVoteModal);
    document.getElementById('btn-vote-results-close')?.addEventListener('click', closeVoteModal);
    document.getElementById('btn-vote-back')?.addEventListener('click', voteGoBack);
    document.getElementById('btn-vote-edit-current')?.addEventListener('click', editLastBallot);
    document.getElementById('vote-card-synopsis')?.addEventListener('click', (e) => {
        const btn = e.currentTarget;
        const expanded = btn.classList.toggle('is-expanded');
        btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
        const hint = btn.querySelector('.vote-card-synopsis-hint');
        if (hint) hint.textContent = expanded ? 'Réduire' : 'Toucher pour lire la suite';
    });
    document.getElementById('btn-vote-next')?.addEventListener('click', startNextVoter);
    document.getElementById('btn-vote-finish')?.addEventListener('click', showVotePodium);
    document.getElementById('btn-vote-add-voter')?.addEventListener('click', startNextVoter);
    document.getElementById('btn-vote-reset-all')?.addEventListener('click', askResetVote);
    document.getElementById('btn-vote-open-winner')?.addEventListener('click', () => {
        const winnerId = voteState.winnerId;
        closeVoteModal();
        if (winnerId) openModal(winnerId);
    });
    document.getElementById('btn-vote-quit-cancel')?.addEventListener('click', () => resolveVoteConfirm(false));
    document.getElementById('btn-vote-quit-confirm')?.addEventListener('click', () => resolveVoteConfirm(true));

    const voteDialog = document.getElementById('vote-modal');
    voteDialog?.addEventListener('cancel', (e) => {
        // Esc / back gesture: dismiss an open confirmation first, otherwise close (state is saved)
        e.preventDefault();
        if (voteState.confirm) {
            resolveVoteConfirm(false);
        } else {
            closeVoteModal();
        }
    });
    voteDialog?.addEventListener('keydown', (e) => {
        if (!voteDialog.open || voteState.confirm || voteState.view !== 'deck') return;
        if (e.key >= '1' && e.key <= '5') {
            e.preventDefault();
            const opt = VOTE_SCALE[Number(e.key) - 1];
            if (opt) handleVoteMoodSelect(opt.value);
        } else if (e.key === 'ArrowLeft' && canGoBackInDeck()) {
            e.preventDefault();
            voteGoBack();
        } else if (e.key === 'ArrowRight' && voteState.currentIndex < voteState.movies.length - 1) {
            const cur = voteState.movies[voteState.currentIndex];
            if (cur && voteState.currentScores[Number(cur.id)] !== undefined) {
                e.preventDefault();
                clearTimeout(voteState.advanceTimer);
                voteState.currentIndex += 1;
                renderVoteView('next');
            }
        }
    });

    // Last line of defence: persist when the page is hidden (phone lock, app switch, tab kill)
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden' && voteDialog?.open) saveVoteSession();
    });
    window.addEventListener('pagehide', () => {
        if (voteDialog?.open) saveVoteSession();
    });

    document.getElementById('btn-modal-close')?.addEventListener('click', (e) => closeModal(e, true));
    modalOverlay?.addEventListener('click', (e) => closeModal(e, false));
    document.getElementById('btn-watch')?.addEventListener('click', toggleWatchedCurrent);
    document.getElementById('btn-delete')?.addEventListener('click', deleteCurrent);
    document.getElementById('btn-add-preview')?.addEventListener('click', addCurrentPreview);

    // Assistant ("Le Vendeur") event bindings
    fabVendeur?.addEventListener('click', openAssistantModal);
    btnOpenAssistant?.addEventListener('click', openAssistantModal);
    btnAssistantClose?.addEventListener('click', () => closeAssistantModal(true));
    assistantModal?.addEventListener('click', (e) => {
        if (e.target === assistantModal) closeAssistantModal(true);
    });

    // Prevent background scrolling when dragging directly on the backdrop overlays
    ['modal', 'assistant-modal'].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.addEventListener('touchmove', (e) => {
                if (e.target === el) {
                    e.preventDefault();
                }
            }, { passive: false });
        }
    });
    btnAssistantRestart?.addEventListener('click', startAssistantSession);
    btnAcceptPick?.addEventListener('click', acceptCurrentPick);
    btnPassPick?.addEventListener('click', passCurrentPick);
    assistantInputForm?.addEventListener('submit', handleUserTextSubmit);
    assistantUserInput?.addEventListener('input', updateCharCount);

    btnTicketOpenDetails?.addEventListener('click', () => {
        const idToOpen = assistantState.tonightPick?.id || assistantState.currentMovie?.id;
        const localMovie = state.allMovies.find(x => x.id === idToOpen);
        if (localMovie && !localMovie.overview && (assistantState.tonightPick?.overview || assistantState.currentMovie?.overview)) {
            localMovie.overview = assistantState.tonightPick?.overview || assistantState.currentMovie?.overview;
        }
        closeAssistantModal(true);
        if (idToOpen) openModal(idToOpen);
    });
    btnTicketRestart?.addEventListener('click', startAssistantSession);
    btnTicketClose?.addEventListener('click', () => closeAssistantModal(true));

    // Close search dropdown on click outside
    document.addEventListener('click', (e) => {
        if (searchInput && resultsBox && !searchInput.contains(e.target) && !resultsBox.contains(e.target)) {
            resultsBox.style.display = 'none';
        }
    });

    // Register Service Worker for PWA
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('/sw.js').catch((err) => console.log('SW reg failed:', err));
    }

    // Initialize Movies
    loadMovies();
});

// ─── Global UI API for Easter Eggs & Inline handlers ──────────────────────────
window.appUi = {
    getSearchInput: () => searchInput,
    openSearchAndFocus,
    closeModal,
    openAssistant: openAssistantModal,
    closeAssistant: closeAssistantModal,
    showToast,
    applyFilter,
    resetAll,
};
window.showToast = showToast;
window.closeModal = closeModal;
