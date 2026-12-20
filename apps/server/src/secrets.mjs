import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// Griffin's own secret store, so setting up never needs leaving the UI or the CLI. Engine keys and any other credential the app itself uses live here;
// tool credentials live in the broker's vault (see /api/secrets, scope "tools").
// At rest: AES-256-GCM with a random 32-byte key file in the data dir (0600), the same scheme
// as the broker's box (secretbox.mjs). No API and no agent tool ever returns a value — only the name, the last
// four characters and when it changed.

export const SECRET_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,100}$/;
const MAX_VALUE = 64 * 1024;

function writePrivate(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* mode bits are advisory on some filesystems */
  }
}

export function createSecretStore({ dataDir }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const keyFile = path.join(dataDir, "secrets.key");
  const storeFile = path.join(dataDir, "secrets.json");
  let key = null;

  function masterKey() {
    if (key) return key;
    if (!fs.existsSync(keyFile)) writePrivate(keyFile, crypto.randomBytes(32).toString("base64"));
    key = Buffer.from(fs.readFileSync(keyFile, "utf8").trim(), "base64");
    if (key.length !== 32) throw new Error("secret key file is corrupt");
    return key;
  }

  // Parsed once a second, not on every get/has/list: routing reads keys on every pick and the file
  // was read and parsed hundreds of times a second on a busy install (2026-12-17). Plain values are cached
  // for the same second; set/delete write both maps through.
  let items = null;
  let loadedAt = 0;
  const plain = new Map();
  // A file that exists but cannot be read or parsed (disk full, a half-written copy, EIO) is not an
  // empty store: reads keep the last good items, and no write may replace it with a near-empty one
  // (audit 2026-12: one set() after a read error wiped every engine key).
  let unreadable = null;
  function load() {
    const nowMs = Date.now();
    if (items && nowMs - loadedAt < 1000) return items;
    try {
      items = JSON.parse(fs.readFileSync(storeFile, "utf8")).items || {};
      unreadable = null;
    } catch (error) {
      if (error?.code === "ENOENT") {
        items = {};
        unreadable = null;
      } else {
        items = items || {};
        unreadable = error;
      }
    }
    loadedAt = nowMs;
    plain.clear();
    return items;
  }
  const save = (next) => {
    // Checked again here, not only from the cached load (writes are rare; the cache is a second old).
    try {
      JSON.parse(fs.readFileSync(storeFile, "utf8"));
    } catch (error) {
      if (error?.code !== "ENOENT") unreadable = error;
    }
    if (unreadable) {
      loadedAt = 0; // the next read retries the file
      throw new Error(`secrets.json could not be read (${unreadable.code || unreadable.message}); not overwriting it`);
    }
    writePrivate(storeFile, JSON.stringify({ items: next }));
    items = next;
    loadedAt = Date.now();
    plain.clear();
  };

  function encrypt(plain) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", masterKey(), iv);
    const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    return { iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
  }

  function decrypt(box) {
    const decipher = crypto.createDecipheriv("aes-256-gcm", masterKey(), Buffer.from(box.iv, "base64"));
    decipher.setAuthTag(Buffer.from(box.tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(box.data, "base64")), decipher.final()]).toString("utf8");
  }

  function check(name) {
    if (!SECRET_NAME.test(String(name || ""))) throw new Error("invalid secret name");
  }

  return {
    // Internal only: the code that uses the credential reads it at the moment it needs it.
    get(name) {
      const item = load()[name];
      if (!item) return "";
      if (plain.has(name)) return plain.get(name);
      try {
        const value = decrypt(item.box);
        plain.set(name, value);
        return value;
      } catch {
        return "";
      }
    },
    has: (name) => Boolean(load()[name]),
    set(name, value, { note } = {}) {
      check(name);
      const plain = String(value ?? "").trim();
      if (!plain) throw new Error("empty value");
      if (plain.length > MAX_VALUE) throw new Error("value too large");
      const items = load();
      items[name] = {
        box: encrypt(plain),
        last4: plain.length > 8 ? plain.slice(-4) : "",
        note: typeof note === "string" ? note.slice(0, 200) : items[name]?.note || "",
        updatedAt: new Date().toISOString(),
      };
      save({ ...items });
    },
    delete(name) {
      const items = load();
      if (!items[name]) return false;
      const next = { ...items };
      delete next[name];
      save(next);
      return true;
    },
    list() {
      return Object.entries(load())
        .map(([name, item]) => ({ name, last4: item.last4 || "", note: item.note || "", updatedAt: item.updatedAt || null }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },
  };
}
