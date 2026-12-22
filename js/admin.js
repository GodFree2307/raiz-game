import {
  SUIT_LABELS,
  getConfig,
  esc,
  safeHttpUrl,
  createToast
} from "./utils.js";

const { baseUrl: BASE_URL, apiKey: API_KEY } = getConfig();
const SESSION_KEY = "raize_admin_session_v2";
const STATUS_ORDER = ["playing", "completed", "planned", "paused", "dropped", "pending"];

const showToast = createToast("toast", 2600);

let session = loadStoredSession();
let allGames = [];
let adminStatusFilter = "all";
let refreshPromise = null;
let isSaving = false;
let isResettingVotes = false;
let coverSearchSeq = 0;
let coverSearchAbort = null;
const busyGameIds = new Set();

function loadStoredSession() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); }
  catch { return null; }
}

function saveSession(data) {
  if (!data || !data.access_token) {
    session = null;
    localStorage.removeItem(SESSION_KEY);
    return;
  }
  session = {
    access_token: data.access_token,
    refresh_token: data.refresh_token || session?.refresh_token || "",
    expires_at: data.expires_at ? data.expires_at * 1000 : Date.now() + (Number(data.expires_in || 3600) * 1000)
  };
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

async function refreshSessionIfNeeded(force = false) {
  if (!BASE_URL || !API_KEY || !session || !session.refresh_token) return false;
  if (!force && session.expires_at && Date.now() < session.expires_at - 60000) return true;
  if (refreshPromise) return refreshPromise;

  refreshPromise = (async () => {
    try {
      const res = await fetch(`${BASE_URL}/auth/v1/token?grant_type=refresh_token`, {
        method: "POST",
        headers: { "apikey": API_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: session.refresh_token })
      });
      if (res.status === 400 || res.status === 401) {
        saveSession(null);
        return false;
      }
      if (!res.ok) return false;
      const data = await res.json();
      if (!data || !data.access_token) return false;
      saveSession(data);
      return true;
    } catch {
      return false;
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
}

async function authFetch(url, options = {}) {
  await refreshSessionIfNeeded(false);
  const makeReq = () => fetch(url, {
    ...options,
    headers: {
      "apikey": API_KEY,
      "Authorization": `Bearer ${session?.access_token || ""}`,
      ...(options.headers || {})
    }
  });

  let res = await makeReq();
  if (res.status === 401 && await refreshSessionIfNeeded(true)) {
    res = await makeReq();
  }
  return res;
}

function setLoggedIn(isLoggedIn) {
  document.getElementById("loginSection").style.display = isLoggedIn ? "none" : "block";
  document.getElementById("adminSection").style.display = isLoggedIn ? "block" : "none";
  document.getElementById("btnLogout").style.display = isLoggedIn ? "inline-flex" : "none";
  document.getElementById("btnRefresh").style.display = isLoggedIn ? "inline-flex" : "none";
}

function formatGameMeta(g) {
  const parts = [SUIT_LABELS[g.status] || g.status];
  if (g.rating != null) parts.push(`★ ${g.rating}/10`);
  if (Number(g.deaths) > 0) parts.push(`💀 ${g.deaths}`);
  if (g.requested_by) parts.push(`Заказ: @${g.requested_by}`);
  return parts.join(" • ");
}

function renderSgdbLink(query) {
  const tools = document.getElementById("coverSearchTools");
  if (!tools) return;
  tools.innerHTML = "";
  const q = String(query || "").trim();
  if (!q) return;
  const link = document.createElement("a");
  link.className = "cover-sgdb-link";
  link.href = `https://www.steamgriddb.com/search/grids?term=${encodeURIComponent(q)}`;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = "Открыть на SteamGridDB ↗";
  tools.appendChild(link);
}

const coverPreviewEl = document.getElementById("coverPreview");
coverPreviewEl.addEventListener("load", () => {
  if (!coverPreviewEl.getAttribute("src")) return;
  coverPreviewEl.style.display = "block";
});
coverPreviewEl.addEventListener("error", () => {
  coverPreviewEl.style.display = "none";
  coverPreviewEl.removeAttribute("src");
});

function updateCoverPreview(url) {
  coverPreviewEl.style.display = "none";
  coverPreviewEl.removeAttribute("src");
  const safe = safeHttpUrl(url);
  if (!safe) return;
  coverPreviewEl.src = safe;
  if (coverPreviewEl.complete && coverPreviewEl.naturalWidth) {
    coverPreviewEl.style.display = "block";
  }
}
document.getElementById("fCover").addEventListener("input", (e) => updateCoverPreview(e.target.value.trim()));

document.getElementById("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!BASE_URL || !API_KEY) {
    document.getElementById("loginError").textContent = "Не загружен config.js";
    return;
  }
  const errEl = document.getElementById("loginError");
  const btnLogin = document.getElementById("btnLogin");
  const defaultText = btnLogin.textContent;
  btnLogin.disabled = true;
  btnLogin.textContent = "Проверяю...";
  errEl.textContent = "Проверяю доступ...";

  const email = document.getElementById("loginEmail").value.trim();
  const password = document.getElementById("loginPassword").value;

  try {
    const res = await fetch(`${BASE_URL}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { "apikey": API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password })
    });
    const data = await res.json();
    if (!res.ok || !data.access_token) throw new Error(data.error_description || data.msg || "Неверный email или пароль");

    saveSession(data);
    errEl.textContent = "";
    document.getElementById("loginPassword").value = "";
    setLoggedIn(true);
    await loadAdminGames();
    showToast("Доступ открыт. Сессия сохранена на устройстве.");
  } catch (err) {
    errEl.textContent = err.message;
  } finally {
    btnLogin.disabled = false;
    btnLogin.textContent = defaultText;
  }
});

document.getElementById("btnLogout").addEventListener("click", async () => {
  const btnLogout = document.getElementById("btnLogout");
  const token = session?.access_token;
  btnLogout.disabled = true;
  try {
    if (BASE_URL && API_KEY && token) {
      await fetch(`${BASE_URL}/auth/v1/logout`, {
        method: "POST",
        headers: {
          "apikey": API_KEY,
          "Authorization": `Bearer ${token}`
        }
      });
    }
  } catch {
    // Игнорируем ошибку сети при выходе: локальная сессия всё равно очищается
  } finally {
    btnLogout.disabled = false;
  }

  if (coverSearchAbort) {
    coverSearchAbort.abort();
    coverSearchAbort = null;
  }
  coverSearchSeq++;
  saveSession(null);
  allGames = [];
  adminStatusFilter = "all";
  document.querySelectorAll("#adminFilterTabs .admin-filter-btn").forEach(b => {
    b.classList.toggle("active", b.dataset.filter === "all");
  });
  resetForm();
  document.getElementById("pendingList").innerHTML = "";
  document.getElementById("pendingCount").textContent = "0";
  document.getElementById("pendingPanel").style.display = "none";
  document.getElementById("adminGamesList").innerHTML = "";
  document.getElementById("gamesCount").textContent = "0";
  renderAdminFilterCounts();
  renderAdminStats();
  document.getElementById("adminSearch").value = "";
  document.getElementById("loginPassword").value = "";
  document.getElementById("loginError").textContent = "";
  setLoggedIn(false);
});

document.getElementById("btnRefresh").addEventListener("click", loadAdminGames);

function renderAdminStats() {
  const approved = allGames.filter(g => g.status !== "pending");
  let playing = 0;
  let completed = 0;
  let planned = 0;
  let votes = 0;
  let deaths = 0;
  for (const g of approved) {
    if (g.status === "playing") playing++;
    else if (g.status === "completed") completed++;
    else if (g.status === "planned") {
      planned++;
      votes += Math.max(0, Number(g.votes) || 0);
    }
    deaths += Math.max(0, Number(g.deaths) || 0);
  }
  document.getElementById("admStatTotal").textContent = approved.length;
  document.getElementById("admStatPlaying").textContent = playing;
  document.getElementById("admStatCompleted").textContent = completed;
  document.getElementById("admStatPlanned").textContent = planned;
  document.getElementById("admStatVotes").textContent = votes;
  document.getElementById("admStatDeaths").textContent = deaths;
}

async function resetRoundVotes() {
  if (isResettingVotes) return;
  const planned = allGames.filter(g => g.status === "planned");
  const totalVotes = planned.reduce((s, g) => s + Math.max(0, Number(g.votes) || 0), 0);
  if (!planned.length || totalVotes === 0) {
    showToast("Голоса в планах уже на нуле.");
    return;
  }
  if (!confirm(`Обнулить ${totalVotes} голосов у ${planned.length} игр в статусе «В планах»?`)) return;

  const btn = document.getElementById("btnResetVotes");
  const defaultText = btn.textContent;
  isResettingVotes = true;
  btn.disabled = true;
  btn.textContent = "Сбрасываю...";

  try {
    const res = await authFetch(`${BASE_URL}/rest/v1/games?status=eq.planned`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "Prefer": "return=minimal" },
      body: JSON.stringify({ votes: 0 })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    planned.forEach(g => { g.votes = 0; });
    renderAdminStats();
    renderAdminList();
    showToast("Голоса раунда сброшены.");
  } catch (err) {
    showToast("Не удалось сбросить голоса: " + err.message);
  } finally {
    isResettingVotes = false;
    btn.disabled = false;
    btn.textContent = defaultText;
  }
}

function exportGamesJson() {
  const today = new Date().toISOString().slice(0, 10);
  const payload = {
    exported_at: new Date().toISOString(),
    count: allGames.length,
    games: allGames
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `raizedow-games-${today}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast("Экспорт JSON готов.");
}

document.getElementById("btnResetVotes").addEventListener("click", resetRoundVotes);
document.getElementById("btnExportJson").addEventListener("click", exportGamesJson);

async function loadAdminGames() {
  try {
    const res = await authFetch(`${BASE_URL}/rest/v1/games?select=*&order=created_at.desc`);
    if (res.status === 401) {
      saveSession(null);
      setLoggedIn(false);
      document.getElementById("loginError").textContent = "Сессия сброшена, войди заново.";
      return;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    allGames = await res.json();
    renderAdminStats();
    renderPending();
    renderAdminList();
  } catch (err) {
    showToast("Ошибка загрузки: " + err.message);
  }
}

function renderPending() {
  const pending = allGames.filter(g => g.status === "pending");
  const panel = document.getElementById("pendingPanel");
  document.getElementById("pendingCount").textContent = pending.length;
  if (!pending.length) { panel.style.display = "none"; return; }
  panel.style.display = "block";
  document.getElementById("pendingList").innerHTML = pending.map(g => {
    const safeId = esc(g.id);
    return `
      <div class="pending-item">
        <div>
          <strong>${esc(g.title)}</strong>
          <div style="font-size:0.8rem; color:var(--text-muted);">Заказ от <b>@${esc(g.requested_by || "зритель")}</b></div>
        </div>
        <div class="game-row-actions">
          <button type="button" class="btn btn-ok" data-action="approve" data-id="${safeId}">✔ В планы сразу</button>
          <button type="button" class="btn" data-action="edit-pending" data-id="${safeId}">🔍 Подобрать обложку</button>
          <button type="button" class="btn btn-danger" data-action="delete" data-id="${safeId}">✖ Удалить</button>
        </div>
      </div>
    `;
  }).join("");
}

function renderAdminFilterCounts() {
  const approved = allGames.filter(g => g.status !== "pending");
  const counts = { all: approved.length, playing: 0, completed: 0, planned: 0, paused: 0, dropped: 0 };
  for (const g of approved) {
    if (counts[g.status] !== undefined) counts[g.status]++;
  }
  for (const [key, val] of Object.entries(counts)) {
    const el = document.getElementById(`admin-cnt-${key}`);
    if (el) el.textContent = val;
  }
}

function createThumbFallbackEl() {
  const div = document.createElement("div");
  div.className = "game-thumb game-thumb-fallback";
  div.textContent = "♦";
  return div;
}

function renderAdminList() {
  renderAdminFilterCounts();
  const q = document.getElementById("adminSearch").value.trim().toLowerCase();
  const approved = allGames.filter(g => g.status !== "pending");
  const list = approved.filter(g => {
    if (adminStatusFilter !== "all" && g.status !== adminStatusFilter) return false;
    if (q && !String(g.title || "").toLowerCase().includes(q)) return false;
    return true;
  });

  const countEl = document.getElementById("gamesCount");
  countEl.textContent = (adminStatusFilter !== "all" || q)
    ? `${list.length} из ${approved.length}`
    : `${list.length}`;

  const container = document.getElementById("adminGamesList");
  if (!list.length) {
    container.innerHTML = `<div class="game-list-empty">По этому фильтру карт нет.</div>`;
    return;
  }

  container.innerHTML = list.map(g => {
    const safeId = esc(g.id);
    const safeCover = safeHttpUrl(g.cover_url);
    const deaths = Math.max(0, Number(g.deaths) || 0);
    const statusOpts = STATUS_ORDER.map(s =>
      `<option value="${s}" ${g.status === s ? "selected" : ""}>${esc(SUIT_LABELS[s])}</option>`
    ).join("");

    return `
      <div class="game-row" data-row-id="${safeId}">
        <div class="game-row-left">
          ${safeCover
            ? `<img class="game-thumb" src="${esc(safeCover)}" alt="" loading="lazy" />`
            : `<div class="game-thumb game-thumb-fallback">♦</div>`}
          <div>
            <div class="game-row-title">${esc(g.title)} ${g.is_dlc ? '<span style="color:var(--crimson);font-size:0.75rem;">[DLC]</span>' : ""}</div>
            <div class="game-row-meta">${esc(formatGameMeta(g))}</div>
          </div>
        </div>
        <div class="game-row-actions">
          <div class="death-stepper" aria-label="Счётчик смертей для ${esc(g.title)}">
            <button type="button" class="death-step-btn" data-action="death-dec" data-id="${safeId}" title="Убавить смерть" ${deaths <= 0 ? "disabled" : ""}>−</button>
            <span class="death-step-val" title="Смертей">💀 ${deaths}</span>
            <button type="button" class="death-step-btn" data-action="death-inc" data-id="${safeId}" title="Добавить смерть">+</button>
          </div>
          <select class="inline-status-select" data-action="quick-status" data-id="${safeId}" aria-label="Статус игры ${esc(g.title)}">
            ${statusOpts}
          </select>
          <button type="button" class="btn" data-action="edit" data-id="${safeId}">✎ Править</button>
          <button type="button" class="btn btn-danger" data-action="delete" data-id="${safeId}" aria-label="Удалить ${esc(g.title)}">🗑</button>
        </div>
      </div>
    `;
  }).join("");

  container.querySelectorAll("img.game-thumb").forEach(img => {
    img.addEventListener("error", () => img.replaceWith(createThumbFallbackEl()), { once: true });
  });
}

document.getElementById("adminSearch").addEventListener("input", renderAdminList);
document.getElementById("adminFilterTabs").addEventListener("click", (e) => {
  const btn = e.target.closest(".admin-filter-btn");
  if (!btn) return;
  document.querySelectorAll("#adminFilterTabs .admin-filter-btn").forEach(b => b.classList.remove("active"));
  btn.classList.add("active");
  adminStatusFilter = btn.dataset.filter || "all";
  renderAdminList();
});

async function adjustDeaths(id, delta, triggerBtn) {
  const key = String(id);
  if (busyGameIds.has(key)) return;
  const g = allGames.find(x => String(x.id) === key);
  if (!g) return;

  const prevDeaths = Math.max(0, Number(g.deaths) || 0);
  const nextDeaths = Math.max(0, prevDeaths + delta);
  if (nextDeaths === prevDeaths) return;

  busyGameIds.add(key);
  const row = triggerBtn?.closest(".game-row");
  const buttons = row ? [...row.querySelectorAll(".death-step-btn")] : [];
  buttons.forEach(b => { b.disabled = true; });

  try {
    const res = await authFetch(`${BASE_URL}/rest/v1/games?id=eq.${encodeURIComponent(key)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "Prefer": "return=minimal" },
      body: JSON.stringify({ deaths: nextDeaths })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    g.deaths = nextDeaths;
    if (row) {
      const valEl = row.querySelector(".death-step-val");
      if (valEl) valEl.textContent = `💀 ${nextDeaths}`;
      const metaEl = row.querySelector(".game-row-meta");
      if (metaEl) metaEl.textContent = formatGameMeta(g);
    }
    if (String(document.getElementById("gameId").value.trim()) === key) {
      document.getElementById("fDeaths").value = String(nextDeaths);
    }
    renderAdminStats();
    showToast(`${g.title}: 💀 ${nextDeaths}`);
  } catch (err) {
    showToast("Не удалось обновить смерти: " + err.message);
  } finally {
    busyGameIds.delete(key);
    buttons.forEach(b => {
      if (b.dataset.action === "death-dec") b.disabled = (Number(g.deaths) || 0) <= 0;
      else b.disabled = false;
    });
  }
}

async function quickChangeStatus(id, nextStatus, selectEl) {
  const key = String(id);
  const g = allGames.find(x => String(x.id) === key);
  if (!g) return;
  const prevStatus = g.status;
  if (nextStatus === prevStatus) return;

  if (busyGameIds.has(key)) {
    selectEl.value = prevStatus;
    return;
  }

  busyGameIds.add(key);
  selectEl.disabled = true;

  try {
    const res = await authFetch(`${BASE_URL}/rest/v1/games?id=eq.${encodeURIComponent(key)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "Prefer": "return=minimal" },
      body: JSON.stringify({ status: nextStatus })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    g.status = nextStatus;
    if (String(document.getElementById("gameId").value.trim()) === key) {
      document.getElementById("fStatus").value = nextStatus;
    }
    renderAdminStats();
    renderPending();
    renderAdminList();
    showToast(`${g.title} → ${SUIT_LABELS[nextStatus] || nextStatus}`);
  } catch (err) {
    selectEl.value = prevStatus;
    showToast("Не удалось сменить статус: " + err.message);
  } finally {
    busyGameIds.delete(key);
    if (selectEl.isConnected) selectEl.disabled = false;
  }
}

function buildSteamCoverCandidates(item) {
  const urls = [];
  if (item.steamAppID) {
    const id = encodeURIComponent(String(item.steamAppID));
    urls.push(
      `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${id}/library_600x900_2x.jpg`,
      `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${id}/library_600x900.jpg`,
      `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${id}/capsule_616x353.jpg`,
      `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${id}/header.jpg`
    );
  }
  const thumb = safeHttpUrl(item.thumb);
  if (thumb) urls.push(thumb);
  return [...new Set(urls)];
}

async function fetchCheapSharkCovers(query, signal) {
  const res = await fetch(`https://www.cheapshark.com/api/1.0/games?title=${encodeURIComponent(query)}&limit=8`, { signal });
  if (!res.ok) throw new Error(`Steam/CheapShark HTTP ${res.status}`);
  const items = await res.json();
  return (Array.isArray(items) ? items : [])
    .filter(i => i && (i.steamAppID || safeHttpUrl(i.thumb)))
    .slice(0, 6)
    .map(item => ({
      source: "Steam",
      title: String(item.external || query),
      candidates: buildSteamCoverCandidates(item)
    }))
    .filter(entry => entry.candidates.length > 0);
}

async function fetchWikipediaCovers(query, signal) {
  const url = `https://en.wikipedia.org/w/api.php?action=query&format=json&origin=*&generator=search&gsrsearch=${encodeURIComponent(query + " video game")}&gsrlimit=6&prop=pageimages&piprop=thumbnail&pilicense=any&pithumbsize=600`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Wikipedia HTTP ${res.status}`);
  const data = await res.json();
  const pages = data?.query?.pages ? Object.values(data.query.pages) : [];
  pages.sort((a, b) => (Number(a.index) || 999) - (Number(b.index) || 999));

  return pages
    .filter(p => p && p.thumbnail && p.thumbnail.source && !/^List of /i.test(String(p.title || "")))
    .map(p => ({
      source: "Wiki",
      title: String(p.title || query),
      candidates: [safeHttpUrl(p.thumbnail.source)].filter(Boolean)
    }))
    .filter(entry => entry.candidates.length > 0)
    .slice(0, 4);
}

document.getElementById("btnSearchCovers").addEventListener("click", async () => {
  const query = document.getElementById("fTitle").value.trim();
  const statusEl = document.getElementById("coverSearchStatus");
  const resultsEl = document.getElementById("coverResults");
  if (!query) {
    statusEl.textContent = "Сначала впиши название игры.";
    renderSgdbLink("");
    return;
  }

  if (coverSearchAbort) coverSearchAbort.abort();
  coverSearchAbort = new AbortController();
  const seq = ++coverSearchSeq;
  const { signal } = coverSearchAbort;

  statusEl.textContent = "Ищу постеры в Steam и Wikipedia...";
  renderSgdbLink(query);
  resultsEl.innerHTML = "";

  const [steamRes, wikiRes] = await Promise.allSettled([
    fetchCheapSharkCovers(query, signal),
    fetchWikipediaCovers(query, signal)
  ]);

  if (signal.aborted || seq !== coverSearchSeq) return;

  const combined = [];
  const seenPrimary = new Set();
  for (const res of [steamRes, wikiRes]) {
    if (res.status !== "fulfilled") continue;
    for (const entry of res.value) {
      const firstUrl = entry.candidates[0];
      if (!firstUrl || seenPrimary.has(firstUrl)) continue;
      seenPrimary.add(firstUrl);
      combined.push(entry);
    }
  }

  if (!combined.length) {
    const bothFailed = steamRes.status === "rejected" && wikiRes.status === "rejected";
    statusEl.textContent = bothFailed
      ? "Источники обложек временно недоступны. Поищи на SteamGridDB или вставь URL вручную."
      : "Ничего не нашлось. Поищи на SteamGridDB или вставь URL вручную.";
    return;
  }

  statusEl.textContent = "Кликни на нужную обложку — ссылка подставится сама:";

  const updateEmptyNotice = () => {
    if (seq !== coverSearchSeq) return;
    if (!resultsEl.children.length) {
      statusEl.textContent = "Не удалось загрузить найденные картинки. Поищи на SteamGridDB или вставь URL вручную.";
    }
  };

  for (const entry of combined) {
    const card = document.createElement("div");
    card.className = "cover-option";
    card.dataset.action = "pick-cover";
    card.tabIndex = 0;
    card.setAttribute("role", "button");

    const img = document.createElement("img");
    img.alt = entry.title;
    let idx = 0;

    const badge = document.createElement("div");
    badge.className = "cover-meta";
    badge.textContent = `${entry.source} · ...`;

    const caption = document.createElement("div");
    caption.className = "cover-title";
    caption.title = entry.title;
    caption.textContent = entry.title;

    img.addEventListener("load", () => {
      const w = img.naturalWidth || 0;
      const h = img.naturalHeight || 0;
      const isWide = w > h * 1.15;
      const isSmall = w < 220;
      let text = `${entry.source} · ${w}×${h}`;
      if (isWide) text += " ⚠ шир.";
      else if (isSmall) text += " ⚠ мал.";
      badge.textContent = text;
      badge.classList.toggle("warn", isWide || isSmall);
    });

    img.addEventListener("error", () => {
      idx++;
      if (idx < entry.candidates.length) {
        img.src = entry.candidates[idx];
      } else {
        card.remove();
        updateEmptyNotice();
      }
    });

    img.src = entry.candidates[0];
    card.append(img, badge, caption);
    resultsEl.appendChild(card);
  }
});

function pickCover(url) {
  const safe = safeHttpUrl(url);
  if (!safe) return;
  document.getElementById("fCover").value = safe;
  updateCoverPreview(safe);
  document.getElementById("coverResults").innerHTML = "";
  document.getElementById("coverSearchStatus").textContent = "Обложка выбрана.";
}

document.getElementById("gameForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (isSaving) return;

  const title = document.getElementById("fTitle").value.trim();
  if (!title) {
    showToast("Введи название игры.");
    document.getElementById("fTitle").focus();
    return;
  }

  const rawCover = document.getElementById("fCover").value.trim();
  const rawReview = document.getElementById("fReview").value.trim();
  const coverUrl = rawCover ? safeHttpUrl(rawCover) : null;
  const reviewUrl = rawReview ? safeHttpUrl(rawReview) : null;

  if (rawCover && !coverUrl) {
    showToast("URL обложки должен начинаться с http:// или https://");
    document.getElementById("fCover").focus();
    return;
  }
  if (rawReview && !reviewUrl) {
    showToast("Ссылка на пост/клип должна начинаться с http:// или https://");
    document.getElementById("fReview").focus();
    return;
  }

  const id = document.getElementById("gameId").value.trim();
  const tagsRaw = document.getElementById("fTags").value.trim();
  const ratingVal = document.getElementById("fRating").value.trim();

  const payload = {
    title,
    cover_url: coverUrl,
    status: document.getElementById("fStatus").value,
    rating: ratingVal !== "" ? Number(ratingVal) : null,
    deaths: Math.max(0, parseInt(document.getElementById("fDeaths").value, 10) || 0),
    completed_at: document.getElementById("fDate").value || null,
    requested_by: document.getElementById("fReq").value.trim().replace(/^@/, "") || null,
    is_dlc: document.getElementById("fDlc").checked,
    tags: tagsRaw ? tagsRaw.split(",").map(t => t.trim()).filter(Boolean) : [],
    review_url: reviewUrl,
    verdict: document.getElementById("fVerdict").value.trim() || null
  };

  const btnSubmit = document.getElementById("btnSubmit");
  const defaultText = btnSubmit.textContent;
  isSaving = true;
  btnSubmit.disabled = true;
  btnSubmit.textContent = "Сохраняю...";

  try {
    const url = id
      ? `${BASE_URL}/rest/v1/games?id=eq.${encodeURIComponent(id)}`
      : `${BASE_URL}/rest/v1/games`;
    const res = await authFetch(url, {
      method: id ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json", "Prefer": "return=minimal" },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    resetForm();
    await loadAdminGames();
    showToast(id ? "Карта обновлена." : "Карта добавлена.");
  } catch (err) {
    showToast("Ошибка сохранения: " + err.message);
  } finally {
    isSaving = false;
    btnSubmit.disabled = false;
    btnSubmit.textContent = defaultText;
  }
});

function editGame(id, fromPending) {
  const g = allGames.find(x => String(x.id) === String(id));
  if (!g) return;
  document.getElementById("gameId").value = g.id;
  document.getElementById("fTitle").value = g.title || "";
  document.getElementById("fCover").value = g.cover_url || "";
  updateCoverPreview(g.cover_url || "");
  document.getElementById("fStatus").value = fromPending ? "planned" : (g.status || "planned");
  document.getElementById("fRating").value = g.rating != null ? g.rating : "";
  document.getElementById("fDeaths").value = g.deaths || 0;
  document.getElementById("fDate").value = g.completed_at || "";
  document.getElementById("fReq").value = g.requested_by || "";
  document.getElementById("fDlc").checked = !!g.is_dlc;
  document.getElementById("fTags").value = (g.tags || []).join(", ");
  document.getElementById("fReview").value = g.review_url || "";
  document.getElementById("fVerdict").value = g.verdict || "";
  document.getElementById("formTitle").textContent = fromPending ? `⏳ Одобрение заказа: ${g.title}` : `✎ Редактирование: ${g.title}`;
  document.getElementById("btnResetForm").style.display = "inline-flex";
  document.getElementById("gameForm").closest(".panel").scrollIntoView({ behavior: "smooth", block: "start" });
  if (fromPending) document.getElementById("btnSearchCovers").click();
}

async function approveQuick(id, btn) {
  const key = String(id);
  if (busyGameIds.has(key)) return;
  busyGameIds.add(key);
  if (btn) btn.disabled = true;
  try {
    const res = await authFetch(`${BASE_URL}/rest/v1/games?id=eq.${encodeURIComponent(key)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "Prefer": "return=minimal" },
      body: JSON.stringify({ status: "planned" })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await loadAdminGames();
    showToast("Заказ одобрен.");
  } catch (err) {
    showToast("Ошибка: " + err.message);
  } finally {
    busyGameIds.delete(key);
    if (btn) btn.disabled = false;
  }
}

async function deleteGame(id, btn) {
  const key = String(id);
  if (busyGameIds.has(key)) return;
  if (!confirm("Точно удалить эту карту?")) return;
  busyGameIds.add(key);
  if (btn) btn.disabled = true;
  try {
    const res = await authFetch(`${BASE_URL}/rest/v1/games?id=eq.${encodeURIComponent(key)}`, { method: "DELETE" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (String(document.getElementById("gameId").value.trim()) === key) resetForm();
    await loadAdminGames();
    showToast("Карта удалена.");
  } catch (err) {
    showToast("Ошибка удаления: " + err.message);
  } finally {
    busyGameIds.delete(key);
    if (btn) btn.disabled = false;
  }
}

function resetForm() {
  if (coverSearchAbort) {
    coverSearchAbort.abort();
    coverSearchAbort = null;
  }
  coverSearchSeq++;
  document.getElementById("gameForm").reset();
  document.getElementById("gameId").value = "";
  document.getElementById("fDeaths").value = "0";
  document.getElementById("coverResults").innerHTML = "";
  document.getElementById("coverSearchStatus").textContent = "";
  renderSgdbLink("");
  updateCoverPreview("");
  document.getElementById("formTitle").textContent = "➕ Добавить новую карту";
  document.getElementById("btnResetForm").style.display = "none";
}
document.getElementById("btnResetForm").addEventListener("click", resetForm);

document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-action]");
  if (!el) return;
  const action = el.dataset.action;
  const id = el.dataset.id;
  if (action === "approve") approveQuick(id, el);
  else if (action === "edit-pending") editGame(id, true);
  else if (action === "edit") editGame(id, false);
  else if (action === "delete") deleteGame(id, el);
  else if (action === "death-dec") adjustDeaths(id, -1, el);
  else if (action === "death-inc") adjustDeaths(id, 1, el);
  else if (action === "pick-cover") {
    const img = el.querySelector("img");
    if (img) pickCover(img.currentSrc || img.src);
  }
});

document.addEventListener("change", (e) => {
  const el = e.target.closest('select[data-action="quick-status"]');
  if (!el) return;
  quickChangeStatus(el.dataset.id, el.value, el);
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    const el = e.target.closest('.cover-option[data-action="pick-cover"]');
    if (el && el === e.target) {
      e.preventDefault();
      el.click();
    }
  }
});

(async function init() {
  if (!BASE_URL || !API_KEY) {
    document.getElementById("loginError").textContent = "Не загружен config.js";
    document.getElementById("btnLogin").disabled = true;
    setLoggedIn(false);
    return;
  }
  if (session && (session.access_token || session.refresh_token)) {
    const ok = await refreshSessionIfNeeded(false);
    if (ok) {
      setLoggedIn(true);
      await loadAdminGames();
      return;
    }
  }
  setLoggedIn(false);
})();
