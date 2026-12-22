// IndexedDB persistence: one record with the app state, one store with images (data URLs).

const DB_NAME = 'tuinplanner';
let dbPromise = null;

function open() {
  dbPromise ||= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('kv');
      req.result.createObjectStore('photos');
    };
    req.onsuccess = () => {
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function tx(stores, mode, work) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let result;
    let failure = null;
    t.oncomplete = () => resolve(result);
    t.onabort = () => reject(failure || t.error || new Error('Opslaan mislukt'));
    work(t, (value) => { result = value; }, (err) => { failure = err; t.abort(); });
  });
}

export async function load() {
  return tx(['kv'], 'readonly', (t, done) => {
    const req = t.objectStore('kv').get('state');
    req.onsuccess = () => done(req.result || null);
  });
}

/** Refuses to overwrite a newer state written by another tab or window. */
export async function save(state) {
  return tx(['kv'], 'readwrite', (t, done, abort) => {
    const kv = t.objectStore('kv');
    const req = kv.get('state');
    req.onsuccess = () => {
      if (req.result && req.result.rev !== state.rev) {
        const err = new Error('De gegevens werden in een ander venster gewijzigd.');
        err.conflict = true;
        abort(err);
        return;
      }
      state.rev += 1;
      kv.put(state, 'state');
    };
  });
}

/** Replaces everything in one transaction (restore and wipe). */
export async function replaceAll(state, photos) {
  return tx(['kv', 'photos'], 'readwrite', (t) => {
    const kv = t.objectStore('kv');
    const req = kv.get('state');
    req.onsuccess = () => {
      state.rev = (req.result?.rev || 0) + 1;
      kv.put(state, 'state');
      const store = t.objectStore('photos');
      store.clear();
      for (const [id, data] of Object.entries(photos)) store.put(data, id);
    };
  });
}

export async function putPhoto(id, dataUrl) {
  return tx(['photos'], 'readwrite', (t) => { t.objectStore('photos').put(dataUrl, id); });
}

export async function getPhoto(id) {
  return tx(['photos'], 'readonly', (t, done) => {
    const req = t.objectStore('photos').get(id);
    req.onsuccess = () => done(req.result || null);
  });
}

export async function deletePhotos(ids) {
  if (!ids.length) return undefined;
  return tx(['photos'], 'readwrite', (t) => {
    for (const id of ids) t.objectStore('photos').delete(id);
  });
}

export async function allPhotos() {
  return tx(['photos'], 'readonly', (t, done) => {
    const out = {};
    done(out);
    const req = t.objectStore('photos').openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return;
      out[cursor.key] = cursor.value;
      cursor.continue();
    };
  });
}
