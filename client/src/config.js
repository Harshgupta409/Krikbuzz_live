export const API_BASE =
  (import.meta.env.VITE_API_URL || 'http://localhost:4000').replace(/\/$/, '');

export const WS_BASE = API_BASE.replace(/^http/, 'ws');

const USER_ID_KEY = 'krikbuzz_user_id';
const DISPLAY_NAME_KEY = 'krikbuzz_display_name';

export function getOrCreateUserId() {
  let id = localStorage.getItem(USER_ID_KEY);
  if (!id) {
    id =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `fan-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(USER_ID_KEY, id);
  }
  return id;
}

export function getStoredDisplayName() {
  return localStorage.getItem(DISPLAY_NAME_KEY) || 'Cricket Fan';
}

export function saveDisplayName(name) {
  localStorage.setItem(DISPLAY_NAME_KEY, name);
}
