const memoryStore = new Map();

export const AFTER_FIRST_UNLOCK = 'AFTER_FIRST_UNLOCK';

export async function getItemAsync(key) {
  return memoryStore.has(key) ? memoryStore.get(key) : null;
}

export async function setItemAsync(key, value) {
  memoryStore.set(key, String(value));
}

export async function deleteItemAsync(key) {
  memoryStore.delete(key);
}

export function __resetSecureStore() {
  memoryStore.clear();
}
