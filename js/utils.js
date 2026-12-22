export const SUIT_META = {
  playing:   { label: "♦ Играю сейчас", order: 1 },
  completed: { label: "👑 Пройдено",    order: 2 },
  planned:   { label: "♥ В планах",     order: 3 },
  paused:    { label: "♠ На паузе",     order: 4 },
  dropped:   { label: "✂ Дропнуто",     order: 5 }
};

export const SUIT_LABELS = {
  playing:   "♦ Играю сейчас",
  completed: "👑 Пройдено",
  planned:   "♥ В планах",
  paused:    "♠ На паузе",
  dropped:   "✂ Дропнуто",
  pending:   "⏳ В очереди"
};

export function getConfig() {
  const cfg = globalThis.RAIZE_CONFIG || {};
  const baseUrl = String(cfg.SUPABASE_URL || "")
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/rest\/v1$/i, "");
  const apiKey = String(cfg.SUPABASE_KEY || "").trim();
  return { baseUrl, apiKey };
}

export function esc(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function safeHttpUrl(raw) {
  const val = String(raw || "").trim();
  if (!val) return "";
  try {
    const u = new URL(val);
    return (u.protocol === "http:" || u.protocol === "https:") ? u.href : "";
  } catch {
    return "";
  }
}

export function plural(n, [one, few, many]) {
  const abs = Math.abs(Number(n) || 0) % 100;
  const last = abs % 10;
  if (abs >= 11 && abs <= 19) return many;
  if (last === 1) return one;
  if (last >= 2 && last <= 4) return few;
  return many;
}

export function formatDate(iso) {
  if (!iso) return "";
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : String(iso);
}

export function createToast(elementId = "toast", duration = 2800) {
  let timer = null;
  return function showToast(msg) {
    const el = document.getElementById(elementId);
    if (!el) return;
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(timer);
    timer = setTimeout(() => el.classList.remove("show"), duration);
  };
}
