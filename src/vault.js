// Unlocks assets/locked/bundle.bin (made by tools/lock_assets.py) with the
// access code. The key is derived with PBKDF2-SHA256 and the bundle is
// AES-256-GCM, so a wrong code simply fails to decrypt.
//
// "Remember on this device" stores the derived key (never the code) in
// IndexedDB as a non-extractable CryptoKey.
(function (root) {
  const BUNDLE_URL = "assets/locked/bundle.bin";

  const b64 = {
    decode: (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)),
  };

  let bundle = null; // { header, ciphertext }
  const files = new Map(); // path -> { type, bytes }
  const urls = new Map();

  async function loadBundle() {
    if (bundle) return bundle;
    const res = await fetch(BUNDLE_URL);
    if (!res.ok) throw new Error(`Couldn't load the app data (${res.status}).`);
    const buf = await res.arrayBuffer();
    const headerLen = new DataView(buf).getUint32(0);
    const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, headerLen)));
    bundle = { header, ciphertext: new Uint8Array(buf, 4 + headerLen) };
    return bundle;
  }

  async function deriveKey(code) {
    const { header } = await loadBundle();
    const base = await crypto.subtle.importKey(
      "raw", new TextEncoder().encode(code.normalize("NFKC").trim()), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", hash: "SHA-256", salt: b64.decode(header.salt), iterations: header.iterations },
      base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  }

  async function open(key) {
    const { header, ciphertext } = await loadBundle();
    let plain;
    try {
      plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64.decode(header.iv) }, key, ciphertext);
    } catch {
      return false; // wrong code, or the bundle was re-encrypted with a new code
    }
    const manifestLen = new DataView(plain).getUint32(0);
    const manifest = JSON.parse(new TextDecoder().decode(new Uint8Array(plain, 4, manifestLen)));
    const start = 4 + manifestLen;
    for (const e of manifest) {
      files.set(e.path, { type: e.type, bytes: new Uint8Array(plain, start + e.offset, e.length) });
    }
    return true;
  }

  // ---- Remembered key ------------------------------------------------------
  // Kept in IndexedDB as a non-extractable CryptoKey: it never leaves the
  // device (a cookie would go to the server with every request) and page
  // scripts can use it to decrypt but can't read its bytes.

  const KEY_DB = "st-vault";
  const KEY_STORE = "keys";
  const KEY_ID = "bundle";

  function keyStore(mode, fn) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open(KEY_DB, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(KEY_STORE);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const t = db.transaction(KEY_STORE, mode);
        const req = fn(t.objectStore(KEY_STORE));
        t.oncomplete = () => { db.close(); resolve(req.result); };
        t.onerror = t.onabort = () => { db.close(); reject(t.error); };
      };
    });
  }

  // Resolves true if the key was saved.
  const rememberKey = (key) => keyStore("readwrite", (s) => s.put(key, KEY_ID)).then(() => true, (err) => {
    console.warn("Couldn't remember the key on this device:", err);
    return false;
  });
  const forgetKey = () => keyStore("readwrite", (s) => s.delete(KEY_ID)).catch(() => {});
  const rememberedKey = () => keyStore("readonly", (s) => s.get(KEY_ID)).catch(() => null);

  // Earlier versions kept the raw key in a cookie; moved into IndexedDB on
  // first use so nobody has to enter the code again.
  const LEGACY_COOKIE = "lmch_security_key";
  const cookiePath = () => location.pathname.replace(/[^/]*$/, "") || "/";
  function legacyCookie() {
    const m = document.cookie.match(new RegExp(`(?:^|; )${LEGACY_COOKIE}=([^;]+)`));
    return m ? decodeURIComponent(m[1]) : null;
  }
  function clearLegacyCookie() {
    document.cookie = `${LEGACY_COOKIE}=; Max-Age=0; Path=${cookiePath()}; SameSite=Strict`;
  }

  const Vault = {
    isSupported: () => !!(root.crypto && crypto.subtle),

    // Try the key saved on this device. Resolves true if it opened the
    // bundle. If the bundle can't be loaded (offline, server error) this
    // rejects and the saved key is kept; it's only forgotten when it no
    // longer decrypts the bundle.
    async unlockRemembered() {
      let key = await rememberedKey();
      const legacy = legacyCookie();
      if (legacy) {
        if (!key) {
          try {
            key = await crypto.subtle.importKey("raw", b64.decode(legacy), "AES-GCM", false, ["decrypt"]);
          } catch {
            clearLegacyCookie(); // malformed
            return false;
          }
          if (await rememberKey(key)) clearLegacyCookie();
        } else {
          clearLegacyCookie();
        }
      }
      if (!key) return false;
      if (await open(key)) return true;
      await forgetKey(); // the bundle was re-encrypted with a new code
      clearLegacyCookie();
      return false;
    },

    async unlock(code, remember) {
      const key = await deriveKey(code);
      if (!(await open(key))) return false;
      if (remember) await rememberKey(key);
      else await forgetKey();
      return true;
    },

    async lock() {
      await forgetKey();
      clearLegacyCookie();
      for (const u of urls.values()) URL.revokeObjectURL(u);
      urls.clear();
      files.clear();
    },

    has: (path) => files.has(path),
    bytes(path) {
      const f = files.get(path);
      if (!f) throw new Error(`Missing ${path}`);
      return f.bytes;
    },
    text: (path) => new TextDecoder().decode(Vault.bytes(path)),
    url(path) {
      if (!urls.has(path)) {
        const f = files.get(path);
        if (!f) throw new Error(`Missing ${path}`);
        urls.set(path, URL.createObjectURL(new Blob([f.bytes], { type: f.type })));
      }
      return urls.get(path);
    },
  };

  root.Vault = Vault;
})(this);
