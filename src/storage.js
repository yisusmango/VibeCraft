// ═══════════════════════════════════════════════════════════════
//  src/storage.js
//  Motor de persistencia de VibeCraft — IndexedDB via Promesas
//  ─────────────────────────────────────────────────────────────
//  API PÚBLICA:
//    getAllWorlds()                   → Promise<World[]>
//    saveWorld(id, name, dataOrBlocks)→ Promise<void>
//    loadWorld(id)                    → Promise<World | undefined>
//    deleteWorld(id)                  → Promise<void>
//
//  ESQUEMA del store "worlds" (v1 y v2 retrocompatible):
//  {
//    id          : number       — Date.now() al crear (keyPath)
//    name        : string       — nombre elegido por el jugador
//    version     : 1 | 2        — 1 = legacy blocks[], 2 = seed + deltas
//    seed        : number|null  — semilla procedural del mundo
//    deltas      : object|array|null — modificaciones del jugador
//    blocks      : string[]     — ["x,y,z:tipo", …] (legacy o vacío en v2)
//    gamemode    : 'creative'|'survival'
//    playerPos   : {x,y,z}|null — última posición guardada del jugador
//    dayT        : number|null  — fase del ciclo día/noche [0, 1)
//    inventory   : object|null  — snapshot del inventario y hotbar
//    lastPlayed  : string       — ISO-8601 timestamp
//  }
// ═══════════════════════════════════════════════════════════════

const DB_NAME    = 'VibeCraftDB';
const DB_VERSION = 1;
const STORE      = 'worlds';

// ── Apertura única de la BD ──────────────────────────────────────
const _dbReady = new Promise((resolve, reject) => {
  const req = indexedDB.open(DB_NAME, DB_VERSION);

  req.onupgradeneeded = (e) => {
    const db = e.target.result;
    if (!db.objectStoreNames.contains(STORE)) {
      db.createObjectStore(STORE, { keyPath: 'id' });
    }
  };

  req.onsuccess = (e) => resolve(e.target.result);
  req.onerror   = (e) => reject(
    new Error(`[VibeCraft] No se pudo abrir IndexedDB: ${e.target.error}`)
  );
});

// ── Helper de transacción IDB ────────────────────────────────────
function _tx(mode, fn) {
  return _dbReady.then(db => new Promise((resolve, reject) => {
    const tx    = db.transaction(STORE, mode);
    const store = tx.objectStore(STORE);
    const req   = fn(store);

    req.onsuccess = (e) => resolve(e.target.result);
    req.onerror   = (e) => reject(
      new Error(`[VibeCraft] Error en transacción IDB: ${e.target.error}`)
    );
    tx.onerror = (e) => reject(
      new Error(`[VibeCraft] Error de transacción: ${e.target.error}`)
    );
  }));
}

// ── Normalización retrocompatible de registros leídos ────────────
function _normalizeWorld(record) {
  if (!record || typeof record !== 'object') return record;
  return {
    ...record,
    version:  record.version ?? (record.deltas !== undefined || record.seed !== undefined ? 2 : 1),
    blocks:   Array.isArray(record.blocks) ? record.blocks : [],
    gamemode: record.gamemode === 'survival' ? 'survival' : 'creative',
    seed:     record.seed ?? null,
    deltas:   record.deltas ?? null,
    playerPos: record.playerPos ?? null,
    dayT:     typeof record.dayT === 'number' ? record.dayT : null,
    inventory: record.inventory ?? null,
  };
}

// ═══════════════════════════════════════════════════════════════
//  📋  getAllWorlds
//  Retorna todos los mundos ordenados por lastPlayed desc.
// ═══════════════════════════════════════════════════════════════
export async function getAllWorlds() {
  const worlds = await _tx('readonly', store => store.getAll());
  return (worlds ?? [])
    .map(_normalizeWorld)
    .sort((a, b) => new Date(b.lastPlayed) - new Date(a.lastPlayed));
}

// ═══════════════════════════════════════════════════════════════
//  💾  saveWorld
//  Acepta tanto el formato legacy `string[]` como el objeto v2
//  `{ seed, deltas, blocks, gamemode, playerPos, dayT, inventory }`.
// ═══════════════════════════════════════════════════════════════
export async function saveWorld(id, name, dataOrBlocks) {
  const now = new Date().toISOString();
  let record;

  if (Array.isArray(dataOrBlocks)) {
    record = {
      id,
      name,
      version:    1,
      seed:       null,
      deltas:     null,
      blocks:     dataOrBlocks,
      gamemode:   'creative',
      playerPos:  null,
      dayT:       null,
      inventory:  null,
      lastPlayed: now,
    };
  } else {
    const data = (dataOrBlocks && typeof dataOrBlocks === 'object') ? dataOrBlocks : {};
    const isV2 = data.version === 2 || data.deltas !== undefined || data.seed !== undefined;
    record = {
      id,
      name,
      version:    data.version ?? (isV2 ? 2 : 1),
      seed:       data.seed ?? null,
      deltas:     data.deltas ?? null,
      blocks:     Array.isArray(data.blocks) ? data.blocks : [],
      gamemode:   data.gamemode === 'survival' ? 'survival' : 'creative',
      playerPos:  data.playerPos ?? null,
      dayT:       typeof data.dayT === 'number' ? data.dayT : null,
      inventory:  data.inventory ?? null,
      lastPlayed: now,
    };
  }

  await _tx('readwrite', store => store.put(record));
}

// ═══════════════════════════════════════════════════════════════
//  📂  loadWorld
//  Retorna el objeto World normalizado o undefined si no existe.
// ═══════════════════════════════════════════════════════════════
export async function loadWorld(id) {
  const raw = await _tx('readonly', store => store.get(id));
  return raw ? _normalizeWorld(raw) : undefined;
}

// ═══════════════════════════════════════════════════════════════
//  🗑️  deleteWorld
//  Elimina el mundo por su id. No lanza error si no existía.
// ═══════════════════════════════════════════════════════════════
export async function deleteWorld(id) {
  await _tx('readwrite', store => store.delete(id));
}