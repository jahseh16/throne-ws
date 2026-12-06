const KEY = "throne.token";

/** Reads `#k=<token>` from the URL once, stores it, and removes it from the address bar. */
export function takeToken(loc: { hash: string }, storage: Pick<Storage, "getItem" | "setItem">, clearHash: () => void): string | null {
  const m = /(?:^|[#&])k=([^&]+)/.exec(loc.hash);
  if (m) {
    const t = decodeURIComponent(m[1]!);
    storage.setItem(KEY, t);
    clearHash();
    return t;
  }
  return storage.getItem(KEY);
}

export function saveToken(storage: Pick<Storage, "setItem">, token: string): void {
  storage.setItem(KEY, token.trim());
}

export function forgetToken(storage: Pick<Storage, "removeItem">): void {
  storage.removeItem(KEY);
}
