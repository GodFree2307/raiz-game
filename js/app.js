import {
  SUIT_META,
  getConfig,
  esc,
  safeHttpUrl,
  plural,
  formatDate,
  createToast
} from "./utils.js";

const { baseUrl: BASE_URL, apiKey: API_KEY } = getConfig();
const REACT_KEY = "raize_reactions_v1";
const VOTE_KEY = "raize_vote_v1";

const REACTION_META = [
  { key: "fire",  emoji: "🔥", title: "Разъёб" },
  { key: "skull", emoji: "💀", title: "Страдания" },
  { key: "clown", emoji: "🤡", title: "Цирк" },
  { key: "sleep", emoji: "💤", title: "Душно" }
];

const AHA_QUOTES = [
  "Поздравляю, судьба выбрала за тебя. Если игра окажется душной — вини колоду!",
  "Опа, вот это мы запускаем. Счётчик смертей уже потирает ладошки.",
  "Либо это будет разъёб на 10/10, либо мы все дружно сойдём с ума.",
  "Чат, делайте ставки: сколько часов пройдёт до первого «да как это проходить»?",
  "Карты не врут — сегодня сценарий требует именно этого прохождения.",
  "Наконец-то руки дойдут, а то эта игра уже запылилась в планах.",
  "Отличный выбор для шоу! Попкорн готов, можно запускать.",
  "Спойлер: пообещаешь пройти за пару стримов, а потом она улетит в паузу на полгода.",
  "Карта легла ровно. Никаких переносов — сегодня страдаем красиво.",
  "Кто-то вообще помнит, зачем это добавили в планы? Вот и узнаем на стриме!",
  "Идеальный кандидат либо в любимые игры, либо в порванные карты. 50 на 50."
];

const TORN_TEXT = "✂ XXII — Порванная карта: Ой, она реально пополам порвалась... Значит, планы на сегодня отменяются! Запускай любую дичь не по списку.";

const showToast = createToast("toast", 3200);

let allGames = [];
let currentFilter = "all";
let currentSort = "default";
let searchQuery = "";
let lastDrawnGameId = null;
let voteBusy = false;
let gamesLoaded = false;
let pendingScrollToNow = false;
let pendingJumpGameId = null;
let lastModalTrigger = null;
const reactionBusy = new Set();

const getReacts = () => { try { return JSON.parse(localStorage.getItem(REACT_KEY) || "{}"); } catch { return {}; } };
const saveReacts = (m) => localStorage.setItem(REACT_KEY, JSON.stringify(m));
const getVoteId = () => localStorage.getItem(VOTE_KEY) || "";
const setVoteId = (id) => id ? localStorage.setItem(VOTE_KEY, String(id)) : localStorage.removeItem(VOTE_KEY);

// Плавный скролл с точным учётом высоты липкой шапки (только когда она sticky)
function smoothScrollToEl(el, extraOffset = 22) {
  if (!el) return;
  const topbar = document.getElementById("topbar");
  const isSticky = topbar && getComputedStyle(topbar).position === "sticky";
  const topbarH = isSticky ? topbar.offsetHeight : 0;
  const y = el.getBoundingClientRect().top + window.scrollY - topbarH - extraOffset;
  window.scrollTo({ top: Math.max(0, y), behavior: "smooth" });
}

function parseHashRoute() {
  const raw = (location.hash || "#home").replace(/^#/, "");
  const [viewPart, queryPart = ""] = raw.split("?");
  const params = new URLSearchParams(queryPart);
  return {
    view: viewPart || "home",
    gameId: params.get("id") || ""
  };
}

// SPA-роутер подстраниц
function switchView(viewName, { pushHash = true, scrollTop = true } = {}) {
  const next = ["home", "voting", "games"].includes(viewName) ? viewName : "home";
  document.querySelectorAll(".page-view").forEach(v => v.classList.toggle("active", v.id === `view-${next}`));
  document.querySelectorAll(".nav-tab[data-view-link]").forEach(b => b.classList.toggle("active", b.dataset.viewLink === next));
  if (pushHash && location.hash !== `#${next}`) history.pushState(null, "", `#${next}`);
  if (scrollTop) window.scrollTo(0, 0);
}

function syncFromHash() {
  const { view, gameId } = parseHashRoute();
  if (view === "now-playing") {
    pendingJumpGameId = null;
    switchView("home", { pushHash: false, scrollTop: false });
    if (!gamesLoaded) {
      pendingScrollToNow = true;
    } else {
      const nowEl = document.getElementById("now-playing");
      if (nowEl && nowEl.style.display !== "none") {
        requestAnimationFrame(() => smoothScrollToEl(nowEl));
      }
    }
  } else if (view === "games" && gameId) {
    pendingScrollToNow = false;
    if (!gamesLoaded) {
      pendingJumpGameId = gameId;
      switchView("games", { pushHash: false, scrollTop: false });
    } else {
      jumpToCard(gameId, { pushHash: false });
    }
  } else {
    pendingScrollToNow = false;
    pendingJumpGameId = null;
    switchView(view, { pushHash: false, scrollTop: false });
  }
}
window.addEventListener("hashchange", syncFromHash);
window.addEventListener("popstate", syncFromHash);

function renderLoadingSkeletons() {
  const kpiGrid = document.getElementById("kpiGrid");
  if (kpiGrid) kpiGrid.classList.add("is-loading");
  for (const id of ["statTotal", "statPlaying", "statCompleted", "statDeaths"]) {
    const el = document.getElementById(id);
    if (el) el.textContent = "—";
  }
  const spotBadge = document.getElementById("spotBadge");
  if (spotBadge) spotBadge.textContent = "Загрузка...";
  const spotBody = document.getElementById("spotBody");
  if (spotBody) {
    spotBody.removeAttribute("data-jump-id");
    spotBody.innerHTML = `
      <div class="skeleton skeleton-poster"></div>
      <div class="skeleton-stack">
        <div class="skeleton skeleton-line skeleton-line-lg"></div>
        <div class="skeleton skeleton-line"></div>
        <div class="skeleton skeleton-line skeleton-line-sm"></div>
      </div>
    `;
  }
  const voteBoard = document.getElementById("voteBoard");
  if (voteBoard) {
    voteBoard.innerHTML = `<div class="skeleton skeleton-row"></div>`.repeat(3);
  }
  const candGrid = document.getElementById("candidatesGrid");
  if (candGrid) {
    candGrid.innerHTML = `<div class="skeleton skeleton-row"></div>`.repeat(3);
  }
  const cardsGrid = document.getElementById("cardsGrid");
  if (cardsGrid) {
    cardsGrid.innerHTML = `<div class="skeleton skeleton-card"></div>`.repeat(4);
  }
}

function renderLoadError(message) {
  const kpiGrid = document.getElementById("kpiGrid");
  if (kpiGrid) kpiGrid.classList.remove("is-loading");
  const retryHtml = `
    <div class="state-error">
      <div>${esc(message)}</div>
      <button type="button" class="btn-secondary btn-retry" data-retry-load>↻ Повторить</button>
    </div>
  `;
  const grid = document.getElementById("cardsGrid");
  if (grid) grid.innerHTML = `<div class="state-box">${retryHtml}</div>`;
  const spotBadge = document.getElementById("spotBadge");
  if (spotBadge) spotBadge.textContent = "Ошибка";
  const spotBody = document.getElementById("spotBody");
  if (spotBody) {
    spotBody.removeAttribute("data-jump-id");
    spotBody.innerHTML = retryHtml;
  }
  const voteBoard = document.getElementById("voteBoard");
  if (voteBoard) voteBoard.innerHTML = retryHtml;
  const candGrid = document.getElementById("candidatesGrid");
  if (candGrid) candGrid.innerHTML = `<div class="state-box">${retryHtml}</div>`;
}

function renderTagChip(tag) {
  const clean = String(tag || "").trim();
  if (!clean) return "";
  return `<button type="button" class="tag-chip" data-tag="${esc(clean)}" title="Показать игры с тегом #${esc(clean)}">#${esc(clean)}</button>`;
}

function bindCoverImages(container) {
  if (!container) return;
  container.querySelectorAll("img[data-cover-mode]").forEach(img => {
    if (img.dataset.bound) return;
    img.dataset.bound = "1";

    const mode = img.dataset.coverMode;
    const symbol = img.dataset.fallbackSymbol || "♦";

    const onLoad = () => {
      if (!img.naturalWidth || !img.naturalHeight) return;
      if (img.naturalWidth > img.naturalHeight * 1.15) {
        const wrap = img.closest(".card-cover-wrap, .now-thumb-wrap, .spotlight-cover-wrap, .vote-mini-wrap");
        if (wrap && !wrap.classList.contains("is-wide")) {
          wrap.classList.add("is-wide");
          const bg = document.createElement("div");
          bg.className = "card-cover-bg";
          const safeBg = (img.currentSrc || img.src).replace(/["\\]/g, "\\$&");
          bg.style.backgroundImage = `url("${safeBg}")`;
          wrap.prepend(bg);
        }
      }
    };

    const onError = () => {
      if (mode === "card") {
        const div = document.createElement("div");
        div.className = "card-cover-fallback";
        const icon = document.createElement("span");
        icon.textContent = "♦";
        const label = document.createElement("div");
        label.textContent = img.dataset.title || "Игра";
        div.append(icon, label);
        img.replaceWith(div);
      } else {
        const wrap = img.closest(".now-thumb-wrap, .spotlight-cover-wrap, .vote-mini-wrap");
        if (wrap) {
          wrap.classList.remove("is-wide");
          wrap.querySelectorAll(".card-cover-bg").forEach(el => el.remove());
        }
        const div = document.createElement("div");
        div.className = "thumb-fallback";
        div.textContent = symbol;
        img.replaceWith(div);
      }
    };

    if (img.complete) {
      if (img.naturalWidth > 0) onLoad();
      else onError();
      return;
    }

    img.addEventListener("load", onLoad, { once: true });
    img.addEventListener("error", onError, { once: true });
  });
}

async function loadGames({ showSkeleton = false } = {}) {
  if (showSkeleton) renderLoadingSkeletons();
  if (!BASE_URL || !API_KEY) {
    renderLoadError("Не заполнен config.js.");
    return;
  }
  try {
    const res = await fetch(`${BASE_URL}/rest/v1/games?select=*&status=neq.pending&order=created_at.desc`, {
      headers: { "apikey": API_KEY }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rows = await res.json();
    allGames = (Array.isArray(rows) ? rows : []).filter(g => g && g.status !== "pending");

    allGames.sort((a, b) => {
      const oa = SUIT_META[a.status]?.order ?? 99;
      const ob = SUIT_META[b.status]?.order ?? 99;
      if (oa !== ob) return oa - ob;
      if (a.status === "planned" && b.status === "planned") {
        const diff = (Number(b.votes) || 0) - (Number(a.votes) || 0);
        if (diff !== 0) return diff;
      }
      return new Date(b.created_at) - new Date(a.created_at);
    });

    const saved = getVoteId();
    if (saved && !allGames.some(g => String(g.id) === String(saved) && g.status === "planned")) setVoteId("");

    const kpiGrid = document.getElementById("kpiGrid");
    if (kpiGrid) kpiGrid.classList.remove("is-loading");

    renderStatsAndSpotlight();
    renderNowPlaying();
    renderVoting();
    renderCards();

    gamesLoaded = true;
    if (pendingJumpGameId) {
      const targetId = pendingJumpGameId;
      pendingJumpGameId = null;
      jumpToCard(targetId, { pushHash: false });
    } else if (pendingScrollToNow) {
      pendingScrollToNow = false;
      const nowEl = document.getElementById("now-playing");
      if (nowEl && nowEl.style.display !== "none") {
        requestAnimationFrame(() => smoothScrollToEl(nowEl));
      }
    }
  } catch (err) {
    renderLoadError(`Ошибка загрузки: ${err.message}`);
  }
}

function renderStatsAndSpotlight() {
  const counts = { all: allGames.length, playing: 0, completed: 0, planned: 0, paused: 0, dropped: 0 };
  let deaths = 0;
  for (const g of allGames) {
    if (counts[g.status] !== undefined) counts[g.status]++;
    deaths += Number(g.deaths) || 0;
  }

  document.getElementById("statTotal").textContent = counts.all;
  document.getElementById("statPlaying").textContent = counts.playing;
  document.getElementById("statCompleted").textContent = counts.completed;
  document.getElementById("statDeaths").textContent = deaths;
  for (const k of Object.keys(counts)) {
    const el = document.getElementById(`cnt-${k}`);
    if (el) el.textContent = counts[k];
  }
  document.getElementById("footerTelemetry").textContent =
    `${counts.all} ${plural(counts.all, ["игра", "игры", "игр"])} · ${counts.completed} пройдено · ${deaths} ${plural(deaths, ["смерть", "смерти", "смертей"])}`;

  const planned = allGames.filter(g => g.status === "planned");
  const leader = [...planned].sort((a, b) => (Number(b.votes) || 0) - (Number(a.votes) || 0))[0];
  if (leader) {
    const lv = Number(leader.votes) || 0;
    document.getElementById("portalVoteText").textContent =
      `Сейчас лидирует «${leader.title}» (★ ${lv} ${plural(lv, ["голос", "голоса", "голосов"])}). Отдай свой голос!`;
  } else {
    document.getElementById("portalVoteText").textContent = "В планах пока пусто.";
  }
  document.getElementById("portalGamesText").textContent =
    `В списке ${counts.all} ${plural(counts.all, ["игра", "игры", "игр"])}: ${counts.completed} пройдено, ${counts.planned} в планах, ${counts.paused} на паузе.`;

  // Правый спотлайт: текущая игра, либо лидер голосования, либо первая в списке
  const playing = allGames.find(g => g.status === "playing");
  const spot = playing || leader || allGames[0];
  const spotBody = document.getElementById("spotBody");
  if (!spot) {
    spotBody.removeAttribute("data-jump-id");
    spotBody.innerHTML = `<div style="color:var(--text-muted);">Игр в базе пока нет.</div>`;
    return;
  }

  const spotDeaths = Number(spot.deaths) || 0;
  const spotVotes = Number(spot.votes) || 0;
  document.getElementById("spotKicker").textContent = playing ? "♦ ИГРАЮ СЕЙЧАС" : (leader ? "★ ЛИДЕР ГОЛОСОВАНИЯ" : "♦ ПОСЛЕДНЯЯ ИГРА");
  document.getElementById("spotBadge").textContent = playing
    ? `💀 ${spotDeaths} ${plural(spotDeaths, ["смерть", "смерти", "смертей"])}`
    : (leader ? `★ ${spotVotes} ${plural(spotVotes, ["голос", "голоса", "голосов"])}` : (SUIT_META[spot.status]?.label || ""));

  const spotCover = safeHttpUrl(spot.cover_url);
  const coverHtml = spotCover
    ? `<div class="spotlight-cover-wrap"><img class="spotlight-cover" src="${esc(spotCover)}" alt="${esc(spot.title)}" data-cover-mode="thumb" data-fallback-symbol="♦" /></div>`
    : `<div class="spotlight-cover-wrap"><div class="thumb-fallback" style="font-size:1.8rem;">♦</div></div>`;

  spotBody.dataset.jumpId = String(spot.id);
  spotBody.innerHTML = `
    ${coverHtml}
    <div class="spotlight-meta">
      <div class="spotlight-title">${esc(spot.title)}</div>
      <div class="spotlight-note">${spot.verdict ? esc(spot.verdict) : (spot.requested_by ? "Заказ от @" + esc(spot.requested_by) : "Кликни, чтобы посмотреть карточку и реакции.")}</div>
      <div style="display:flex; gap:6px; flex-wrap:wrap;">
        ${(spot.tags || []).slice(0, 3).map(renderTagChip).join("")}
      </div>
    </div>
  `;
  bindCoverImages(spotBody);
}

function renderNowPlaying() {
  const sec = document.getElementById("now-playing");
  const grid = document.getElementById("nowGrid");
  const btnGoNow = document.getElementById("btnGoNow");
  const playing = allGames.filter(g => g.status === "playing");

  if (!playing.length) {
    sec.style.display = "none";
    btnGoNow.style.display = "none";
    return;
  }
  sec.style.display = "block";
  btnGoNow.style.display = "inline-flex";

  grid.innerHTML = playing.map(g => {
    const cover = safeHttpUrl(g.cover_url);
    const thumb = cover
      ? `<div class="now-thumb-wrap"><img class="now-thumb" src="${esc(cover)}" alt="${esc(g.title)}" data-cover-mode="thumb" data-fallback-symbol="♦" /></div>`
      : `<div class="now-thumb-wrap"><div class="thumb-fallback" style="font-size:1.5rem;">♦</div></div>`;
    const tags = (g.tags && g.tags.length) ? g.tags.slice(0, 2).map(t => "#" + t).join(" ") : "—";
    return `
      <article class="now-card" data-jump-id="${esc(g.id)}" tabindex="0" role="button">
        ${thumb}
        <div class="now-info">
          <div>
            <div class="now-top-row">
              <span class="now-live-pill">● сейчас</span>
              ${g.is_dlc ? `<span class="pill-dlc">DLC</span>` : ""}
            </div>
            <div class="now-title" title="${esc(g.title)}">${esc(g.title)}</div>
          </div>
          <div class="kv-list">
            <div class="kv-row"><span>Смертей</span><span>💀 ${Number(g.deaths) || 0}</span></div>
            <div class="kv-row"><span>Заказал(а)</span><span>${g.requested_by ? "@" + esc(g.requested_by) : "Сам выбрал"}</span></div>
            <div class="kv-row"><span>Теги</span><span>${esc(tags)}</span></div>
          </div>
        </div>
      </article>
    `;
  }).join("");
  bindCoverImages(grid);
}

function renderVotingThumb(g) {
  const cover = safeHttpUrl(g.cover_url);
  return cover
    ? `<div class="vote-mini-wrap"><img class="vote-mini-cover" src="${esc(cover)}" alt="" data-cover-mode="thumb" data-fallback-symbol="♥" /></div>`
    : `<div class="vote-mini-wrap"><div class="thumb-fallback">♥</div></div>`;
}

function renderVoting() {
  const board = document.getElementById("voteBoard");
  const candGrid = document.getElementById("candidatesGrid");
  const kicker = document.getElementById("voteStatusKicker");
  const text = document.getElementById("voteStatusText");
  const btns = document.getElementById("voteStatusBtns");
  const totalEl = document.getElementById("voteTotalCount");

  const planned = allGames.filter(g => g.status === "planned");
  const myVoteId = getVoteId();
  totalEl.textContent = planned.reduce((s, g) => s + (Number(g.votes) || 0), 0);

  if (!planned.length) {
    board.innerHTML = `<div style="color:var(--text-muted); font-size:0.88rem;">В «В планах» пока нет игр для голосования.</div>`;
    candGrid.innerHTML = `<div class="state-box">Список кандидатов пуст.</div>`;
  } else {
    const sorted = [...planned].sort((a, b) => (Number(b.votes) || 0) - (Number(a.votes) || 0));
    const top = sorted.slice(0, 5);
    const maxV = Math.max(1, Number(top[0].votes) || 0);

    board.innerHTML = top.map((g, i) => {
      const v = Number(g.votes) || 0;
      const pct = v > 0 ? Math.max(6, Math.round((v / maxV) * 100)) : 0;
      const mine = String(g.id) === String(myVoteId);
      return `
        <div class="vote-row ${mine ? "voted" : ""}">
          <div class="vote-rank">${i + 1}</div>
          ${renderVotingThumb(g)}
          <div class="vote-bar-col" data-jump-id="${esc(g.id)}" title="Открыть карту" tabindex="0" role="button">
            <div class="vote-game-name">${esc(g.title)}</div>
            <div class="vote-track"><div class="vote-fill" style="width:${pct}%"></div></div>
          </div>
          <button type="button" class="vote-star-btn ${mine ? "active" : ""}" data-vote-id="${esc(g.id)}">★ <span>${v}</span></button>
        </div>
      `;
    }).join("");

    candGrid.innerHTML = sorted.map(g => {
      const v = Number(g.votes) || 0;
      const mine = String(g.id) === String(myVoteId);
      return `
        <div class="candidate-card ${mine ? "voted" : ""}">
          ${renderVotingThumb(g)}
          <div class="candidate-info" data-jump-id="${esc(g.id)}" tabindex="0" role="button">
            <div class="candidate-title" title="${esc(g.title)}">${esc(g.title)}</div>
            <div class="candidate-meta">${g.requested_by ? "Заказ @" + esc(g.requested_by) : "Из личных планов"}</div>
          </div>
          <button type="button" class="vote-star-btn ${mine ? "active" : ""}" data-vote-id="${esc(g.id)}">★ <span>${v}</span></button>
        </div>
      `;
    }).join("");

    bindCoverImages(board);
    bindCoverImages(candGrid);
  }

  const myGame = planned.find(g => String(g.id) === String(myVoteId));
  if (myGame) {
    kicker.textContent = "ТВОЙ ГОЛОС УЧТЁН ★";
    text.innerHTML = `Ты проголосовал за <strong>${esc(myGame.title)}</strong>. Можешь кликнуть по любой другой игре, чтобы переголосовать.`;
    btns.innerHTML = `
      <button type="button" class="btn-secondary" data-vote-id="${esc(myGame.id)}" style="padding:7px 14px; font-size:0.8rem;">Снять голос</button>
      <button type="button" class="btn-top-draw" data-jump-id="${esc(myGame.id)}" style="padding:7px 14px;">Открыть карту</button>
    `;
  } else {
    kicker.textContent = "ТЫ ЕЩЁ НЕ ГОЛОСОВАЛ";
    text.innerHTML = `Нажми <strong>★</strong> у любой игры в топе слева или в списке кандидатов ниже.`;
    btns.innerHTML = `<button type="button" class="btn-top-draw" id="btnDrawFromVote" style="padding:8px 16px;">♦ Тянуть случайно</button>`;
  }
}

function sortGames(list, mode) {
  const copy = [...list];
  if (mode === "rating") {
    copy.sort((a, b) => {
      const ra = a.rating != null ? Number(a.rating) : -1;
      const rb = b.rating != null ? Number(b.rating) : -1;
      if (rb !== ra) return rb - ra;
      const da = a.completed_at ? Date.parse(a.completed_at) : 0;
      const db = b.completed_at ? Date.parse(b.completed_at) : 0;
      if (db !== da) return db - da;
      return new Date(b.created_at) - new Date(a.created_at);
    });
  } else if (mode === "deaths") {
    copy.sort((a, b) => {
      const diff = (Number(b.deaths) || 0) - (Number(a.deaths) || 0);
      if (diff !== 0) return diff;
      return String(a.title || "").localeCompare(String(b.title || ""), "ru");
    });
  } else if (mode === "date") {
    copy.sort((a, b) => {
      const da = a.completed_at ? Date.parse(a.completed_at) : 0;
      const db = b.completed_at ? Date.parse(b.completed_at) : 0;
      if (db !== da) return db - da;
      return new Date(b.created_at) - new Date(a.created_at);
    });
  } else if (mode === "votes") {
    copy.sort((a, b) => {
      const diff = (Number(b.votes) || 0) - (Number(a.votes) || 0);
      if (diff !== 0) return diff;
      const pa = a.status === "planned" ? 0 : 1;
      const pb = b.status === "planned" ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return new Date(b.created_at) - new Date(a.created_at);
    });
  }
  return copy;
}

function renderCards() {
  const grid = document.getElementById("cardsGrid");
  const myReacts = getReacts();
  const myVoteId = getVoteId();

  const filtered = allGames.filter(g => {
    if (currentFilter !== "all" && g.status !== currentFilter) return false;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      const qClean = q.replace(/^[@#]+/, "");
      return (g.title || "").toLowerCase().includes(q)
        || (qClean && (g.tags || []).some(t => t.toLowerCase().includes(qClean)))
        || (qClean && (g.requested_by || "").toLowerCase().includes(qClean));
    }
    return true;
  });

  const sorted = sortGames(filtered, currentSort);

  if (!sorted.length) {
    grid.innerHTML = `<div class="state-box">По этому фильтру игр нет.</div>`;
    return;
  }

  grid.innerHTML = sorted.map(g => {
    const suit = SUIT_META[g.status] || { label: g.status };
    const reacts = g.reactions || { fire: 0, skull: 0, clown: 0, sleep: 0 };
    const clicked = myReacts[String(g.id)] || [];
    const isPlanned = g.status === "planned";
    const isVoted = isPlanned && String(g.id) === String(myVoteId);
    const safeCover = safeHttpUrl(g.cover_url);
    const safeReview = safeHttpUrl(g.review_url);
    const formattedDate = formatDate(g.completed_at);

    const cover = safeCover
      ? `<img class="card-cover" src="${esc(safeCover)}" alt="${esc(g.title)}" data-title="${esc(g.title)}" data-cover-mode="card" loading="lazy" />`
      : `<div class="card-cover-fallback"><span>♦</span><div>${esc(g.title)}</div></div>`;

    const reactBtns = REACTION_META.map(r => `
      <button type="button" class="react-btn ${clicked.includes(r.key) ? "active" : ""}" data-game-id="${esc(g.id)}" data-react="${r.key}" title="${r.title}">
        <span>${r.emoji}</span><span class="react-count">${Number(reacts[r.key] || 0)}</span>
      </button>
    `).join("");

    return `
      <article class="card-scene" data-status="${esc(g.status)}" data-id="${esc(g.id)}" tabindex="0" role="button">
        <div class="card-inner">
          <div class="card-face card-front">
            <div class="card-cover-wrap">
              ${cover}
              <div class="card-badges-top">
                <span class="suit-badge ${esc(g.status)}">${suit.label}</span>
                <div class="meta-pills">
                  ${g.rating != null ? `<div class="pill-rating">★ ${Number(g.rating).toFixed(1).replace(/\.0$/,"")}/10</div>` : ""}
                  ${g.is_dlc ? `<div class="pill-dlc">DLC</div>` : ""}
                </div>
              </div>
            </div>
            <div class="card-front-footer">
              <div class="card-title-row">
                <div class="card-title" title="${esc(g.title)}">${esc(g.title)}</div>
                ${isPlanned ? `<button type="button" class="card-vote-pill ${isVoted ? "active" : ""}" data-vote-id="${esc(g.id)}">★ <span>${Number(g.votes) || 0}</span></button>` : ""}
              </div>
              <div class="card-kv-mini">
                <span class="${g.requested_by ? "req-accent" : ""}">${g.requested_by ? "Заказ @" + esc(g.requested_by) : "Нажми для вердикта ↻"}</span>
                <span>${Number(g.deaths) > 0 ? "💀 " + Number(g.deaths) : esc(formattedDate)}</span>
              </div>
              <div class="reactions-bar">${reactBtns}</div>
            </div>
          </div>

          <div class="card-face card-back">
            <div>
              <div class="back-header">
                <div class="back-header-row">
                  <h3>${esc(g.title)}</h3>
                  <div class="back-header-actions">
                    <button type="button" class="back-share-btn" data-copy-link="${esc(g.id)}" aria-label="Скопировать ссылку на игру" title="Скопировать ссылку на карту">🔗</button>
                    <button type="button" class="back-flip-btn" aria-label="Перевернуть карту обратно" title="На лицевую сторону">↻</button>
                  </div>
                </div>
                <div class="back-sub">
                  <span>${suit.label}</span>
                  ${g.requested_by ? `<span>Заказ: @${esc(g.requested_by)}</span>` : ""}
                </div>
              </div>
              <div class="back-stats">
                ${g.rating != null ? `<span class="back-stat-chip">★ ${Number(g.rating).toFixed(1).replace(/\.0$/,"")}/10</span>` : ""}
                ${Number(g.deaths) > 0 ? `<span class="back-stat-chip">💀 Смертей: ${Number(g.deaths)}</span>` : ""}
                ${formattedDate ? `<span class="back-stat-chip">📅 ${esc(formattedDate)}</span>` : ""}
                ${isPlanned ? `<span class="back-stat-chip" data-back-votes="${esc(g.id)}">★ Голосов: ${Number(g.votes) || 0}</span>` : ""}
              </div>
            </div>
            <div class="back-verdict ${g.verdict ? "" : "empty"}">${g.verdict ? esc(g.verdict) : "Вердикт пока не написан."}</div>
            <div>
              ${(g.tags && g.tags.length) ? `<div class="back-tags">${g.tags.map(renderTagChip).join("")}</div>` : ""}
              ${safeReview ? `<a class="back-link" href="${esc(safeReview)}" target="_blank" rel="noopener noreferrer">Пост / клип по игре ↗</a>` : ""}
            </div>
          </div>
        </div>
      </article>
    `;
  }).join("");

  bindCoverImages(grid);
}

function patchCardVotes() {
  const myVote = getVoteId();
  document.querySelectorAll(".card-vote-pill[data-vote-id]").forEach(btn => {
    const g = allGames.find(x => String(x.id) === String(btn.dataset.voteId));
    if (!g) return;
    btn.classList.toggle("active", String(g.id) === String(myVote));
    const s = btn.querySelector("span");
    if (s) s.textContent = Number(g.votes) || 0;
  });
  document.querySelectorAll("[data-back-votes]").forEach(el => {
    const g = allGames.find(x => String(x.id) === String(el.dataset.backVotes));
    if (g) el.textContent = `★ Голосов: ${Number(g.votes) || 0}`;
  });
}

function syncReactionBtn(gameId, key) {
  const g = allGames.find(x => String(x.id) === String(gameId));
  const map = getReacts();
  const active = (map[String(gameId)] || []).includes(key);
  const count = g && g.reactions ? Math.max(0, Number(g.reactions[key] || 0)) : 0;
  const selector = `.react-btn[data-game-id="${CSS.escape(String(gameId))}"][data-react="${CSS.escape(String(key))}"]`;
  document.querySelectorAll(selector).forEach(btn => {
    btn.classList.toggle("active", active);
    const cnt = btn.querySelector(".react-count");
    if (cnt) cnt.textContent = count;
  });
}

async function handleVote(targetId) {
  if (voteBusy) return;
  voteBusy = true;

  const target = String(targetId);
  const oldId = getVoteId() || null;
  const newId = oldId && String(oldId) === target ? null : target;
  const oldG = oldId ? allGames.find(g => String(g.id) === String(oldId)) : null;
  const newG = newId ? allGames.find(g => String(g.id) === String(newId)) : null;

  const prevVoteId = oldId || "";
  const prevOldVotes = oldG ? (Number(oldG.votes) || 0) : 0;
  const prevNewVotes = newG ? (Number(newG.votes) || 0) : 0;

  if (oldG) oldG.votes = Math.max(0, prevOldVotes - 1);
  if (newG) newG.votes = prevNewVotes + 1;
  setVoteId(newId || "");
  renderVoting();
  patchCardVotes();
  renderStatsAndSpotlight();

  try {
    const res = await fetch(`${BASE_URL}/rest/v1/rpc/switch_vote`, {
      method: "POST",
      headers: { "apikey": API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ p_new_game_id: newId, p_old_game_id: oldId })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (oldG && data && data.old_votes != null) oldG.votes = Number(data.old_votes);
    if (newG && data && data.new_votes != null) newG.votes = Number(data.new_votes);
    renderVoting();
    patchCardVotes();
    renderStatsAndSpotlight();
  } catch (e) {
    console.error(e);
    if (oldG) oldG.votes = prevOldVotes;
    if (newG) newG.votes = prevNewVotes;
    setVoteId(prevVoteId);
    renderVoting();
    patchCardVotes();
    renderStatsAndSpotlight();
    showToast("Не удалось сохранить голос. Попробуй позже.");
  } finally {
    voteBusy = false;
  }
}

async function handleReaction(btn) {
  const id = String(btn.dataset.gameId || "");
  const key = btn.dataset.react;
  const lockKey = `${id}:${key}`;
  if (!id || !key || reactionBusy.has(lockKey)) return;
  reactionBusy.add(lockKey);

  const g = allGames.find(x => String(x.id) === id);
  const prevReactions = g && g.reactions
    ? { ...g.reactions }
    : { fire: 0, skull: 0, clown: 0, sleep: 0 };
  const map = getReacts();
  const prevHadKey = Object.prototype.hasOwnProperty.call(map, id);
  const prevList = prevHadKey ? [...(map[id] || [])] : null;

  const list = map[id] || [];
  const active = list.includes(key);
  const delta = active ? -1 : 1;

  map[id] = active ? list.filter(k => k !== key) : [...list, key];
  saveReacts(map);
  if (g) {
    g.reactions = {
      ...prevReactions,
      [key]: Math.max(0, (Number(prevReactions[key]) || 0) + delta)
    };
  }
  syncReactionBtn(id, key);

  try {
    const res = await fetch(`${BASE_URL}/rest/v1/rpc/toggle_reaction`, {
      method: "POST",
      headers: { "apikey": API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ p_game_id: id, p_reaction: key, p_delta: delta })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const updated = await res.json();
    if (g && updated) {
      g.reactions = updated;
      syncReactionBtn(id, key);
    }
  } catch (e) {
    console.error(e);
    if (g) g.reactions = prevReactions;
    const rollbackMap = getReacts();
    if (prevHadKey) rollbackMap[id] = prevList;
    else delete rollbackMap[id];
    saveReacts(rollbackMap);
    syncReactionBtn(id, key);
    showToast("Не удалось сохранить реакцию. Попробуй позже.");
  } finally {
    reactionBusy.delete(lockKey);
  }
}

function filterByTag(tag) {
  const clean = String(tag || "").trim().replace(/^#+/, "");
  if (!clean) return;
  closeDrawModal();
  switchView("games", { pushHash: true, scrollTop: false });
  currentFilter = "all";
  searchQuery = `#${clean}`;
  document.getElementById("searchInput").value = searchQuery;
  document.querySelectorAll(".tab-btn").forEach(b => b.classList.toggle("active", b.dataset.filter === "all"));
  renderCards();
  requestAnimationFrame(() => smoothScrollToEl(document.getElementById("view-games")));
  showToast(`Фильтр по тегу #${clean}`);
}

async function copyGameLink(gameId) {
  const url = `${location.origin}${location.pathname}#games?id=${encodeURIComponent(String(gameId))}`;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(url);
    } else {
      throw new Error("Clipboard API unavailable");
    }
  } catch {
    const ta = document.createElement("textarea");
    ta.value = url;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); } finally { ta.remove(); }
  }
  showToast("Ссылка на карту скопирована!");
}

function jumpToCard(gameId, { pushHash = true } = {}) {
  const targetId = String(gameId);
  const game = allGames.find(x => String(x.id) === targetId);
  switchView("games", { pushHash: false, scrollTop: false });
  if (pushHash) {
    const nextHash = `#games?id=${encodeURIComponent(targetId)}`;
    if (location.hash !== nextHash) history.pushState(null, "", nextHash);
  }
  currentFilter = "all";
  searchQuery = "";
  document.getElementById("searchInput").value = "";
  document.querySelectorAll(".tab-btn").forEach(b => b.classList.toggle("active", b.dataset.filter === "all"));
  renderCards();

  if (!game) {
    showToast("Эта игра не найдена в списке.");
    return;
  }

  const shouldFlip = Boolean(
    game.verdict || safeHttpUrl(game.review_url) || game.status === "completed" || game.status === "dropped"
  );

  requestAnimationFrame(() => {
    const card = document.querySelector(`.card-scene[data-id="${CSS.escape(targetId)}"]`);
    if (card) {
      smoothScrollToEl(card, 32);
      card.classList.add("highlight");
      if (shouldFlip) card.classList.add("flipped");
      setTimeout(() => card.classList.remove("highlight"), 2400);
    }
  });
}

// Рандомайзер
const drawModal = document.getElementById("drawModal");
const modalPoster = document.getElementById("modalPoster");
function syncModalRatio() {
  if (!modalPoster.naturalWidth || !modalPoster.naturalHeight) return;
  modalPoster.classList.toggle("is-wide", modalPoster.naturalWidth > modalPoster.naturalHeight * 1.15);
}
modalPoster.addEventListener("load", () => {
  if (!modalPoster.getAttribute("src")) return;
  modalPoster.style.display = "block";
  syncModalRatio();
});
modalPoster.addEventListener("error", () => {
  modalPoster.style.display = "none";
  modalPoster.removeAttribute("src");
});

function openDrawModal() {
  if (!drawModal.classList.contains("open")) {
    lastModalTrigger = document.activeElement;
  }
  drawModal.classList.add("open");
  document.documentElement.style.overflow = "hidden";
  document.body.style.overflow = "hidden";
  document.getElementById("modalClose").focus();
}

function closeDrawModal() {
  if (!drawModal.classList.contains("open")) return;
  drawModal.classList.remove("open");
  document.documentElement.style.overflow = "";
  document.body.style.overflow = "";
  if (lastModalTrigger && typeof lastModalTrigger.focus === "function") {
    lastModalTrigger.focus();
  }
  lastModalTrigger = null;
}

function drawCard() {
  const planned = allGames.filter(g => g.status === "planned");
  const suitEl = document.getElementById("modalSuit");
  const titleEl = document.getElementById("modalTitle");
  const tagsEl = document.getElementById("modalTags");
  const quoteEl = document.getElementById("modalQuote");
  const jumpBtn = document.getElementById("btnJumpCard");

  tagsEl.innerHTML = "";
  jumpBtn.style.display = "none";
  modalPoster.style.display = "none";
  modalPoster.classList.remove("is-wide");
  modalPoster.removeAttribute("src");
  modalPoster.alt = "";

  if (!planned.length) {
    lastDrawnGameId = null;
    suitEl.textContent = "♥ ПЛАНЫ ПУСТЫ";
    titleEl.textContent = "Нечего тянуть!";
    quoteEl.textContent = "В «В планах» пока пусто — добавь игры в админке.";
  } else if (Math.random() < 0.05) {
    lastDrawnGameId = null;
    suitEl.textContent = "✂ СЕКРЕТНАЯ КАРТА (5%)";
    titleEl.textContent = "XXII — Порванная карта";
    quoteEl.textContent = TORN_TEXT;
  } else {
    const pool = planned.length > 1 && lastDrawnGameId
      ? planned.filter(g => String(g.id) !== String(lastDrawnGameId))
      : planned;
    const pick = pool[Math.floor(Math.random() * pool.length)] || planned[0];
    lastDrawnGameId = String(pick.id);
    suitEl.textContent = pick.requested_by ? `♥ ИЗ ПЛАНОВ • ЗАКАЗ ОТ @${pick.requested_by.toUpperCase()}` : "♥ ВЫБОР КОЛОДЫ";
    titleEl.textContent = pick.title;
    quoteEl.textContent = AHA_QUOTES[Math.floor(Math.random() * AHA_QUOTES.length)];
    if (pick.tags && pick.tags.length) tagsEl.innerHTML = pick.tags.map(renderTagChip).join("");
    const cover = safeHttpUrl(pick.cover_url);
    if (cover) {
      modalPoster.alt = pick.title || "";
      modalPoster.src = cover;
      if (modalPoster.complete && modalPoster.naturalWidth) {
        modalPoster.style.display = "block";
        syncModalRatio();
      }
    }
    jumpBtn.style.display = "inline-block";
  }
  openDrawModal();
}

// Единое делегирование кликов
document.addEventListener("click", async (e) => {
  if (e.target.closest("[data-retry-load]")) {
    e.stopPropagation();
    await loadGames({ showSkeleton: true });
    return;
  }
  const tagBtn = e.target.closest("[data-tag]");
  if (tagBtn) {
    e.stopPropagation();
    filterByTag(tagBtn.dataset.tag);
    return;
  }
  const copyBtn = e.target.closest("[data-copy-link]");
  if (copyBtn) {
    e.stopPropagation();
    await copyGameLink(copyBtn.dataset.copyLink);
    return;
  }
  const viewBtn = e.target.closest("[data-view-link]");
  if (viewBtn) {
    e.preventDefault();
    switchView(viewBtn.dataset.viewLink);
    return;
  }
  if (e.target.closest("#btnGoNow")) {
    smoothScrollToEl(document.getElementById("now-playing"));
    return;
  }
  if (e.target.closest("#btnDraw, #btnTopDraw, #btnRedraw, #btnDrawFromVote")) {
    drawCard();
    return;
  }
  const flipBtn = e.target.closest(".back-flip-btn");
  if (flipBtn) {
    e.stopPropagation();
    const card = flipBtn.closest(".card-scene");
    if (card) card.classList.toggle("flipped");
    return;
  }
  const voteBtn = e.target.closest("[data-vote-id]");
  if (voteBtn) {
    e.stopPropagation();
    await handleVote(voteBtn.dataset.voteId);
    return;
  }
  const reactBtn = e.target.closest(".react-btn");
  if (reactBtn) {
    e.stopPropagation();
    await handleReaction(reactBtn);
    return;
  }
  const jumpEl = e.target.closest("[data-jump-id]");
  if (jumpEl && jumpEl.dataset.jumpId) {
    jumpToCard(jumpEl.dataset.jumpId);
    return;
  }
  const card = e.target.closest(".card-scene");
  if (card) {
    if (e.target.closest("a, button")) return;
    if (window.getSelection && window.getSelection().toString().trim()) return;
    card.classList.toggle("flipped");
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && drawModal.classList.contains("open")) {
    e.preventDefault();
    closeDrawModal();
    return;
  }
  if (e.key === "Enter" || e.key === " ") {
    const tag = (e.target.tagName || "").toLowerCase();
    if (["input", "textarea", "select", "button", "a"].includes(tag)) return;
    const interactive = e.target.closest('[tabindex="0"][role="button"]');
    if (interactive && interactive === e.target) {
      e.preventDefault();
      interactive.click();
    }
  }
});

document.getElementById("filterTabs").addEventListener("click", (e) => {
  const btn = e.target.closest(".tab-btn");
  if (!btn) return;
  document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
  btn.classList.add("active");
  currentFilter = btn.dataset.filter;
  renderCards();
});
document.getElementById("sortSelect").addEventListener("change", (e) => {
  currentSort = e.target.value || "default";
  renderCards();
});
document.getElementById("searchInput").addEventListener("input", (e) => { searchQuery = e.target.value.trim(); renderCards(); });
document.getElementById("modalClose").addEventListener("click", closeDrawModal);
document.getElementById("btnModalOk").addEventListener("click", closeDrawModal);
drawModal.addEventListener("click", (e) => { if (e.target === drawModal) closeDrawModal(); });
document.getElementById("btnJumpCard").addEventListener("click", () => {
  if (!lastDrawnGameId) return;
  const targetId = lastDrawnGameId;
  closeDrawModal();
  jumpToCard(targetId);
});

syncFromHash();
loadGames();
