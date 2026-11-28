import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
  buildBackupFromStore,
  deleteBackupSnapshot,
  loadBackups,
  parseBackupJson,
  saveBackupSnapshot,
  type FilmKitBackup,
} from '../src/backup-store.ts'
import {
  addLocalPreset,
  createStoreFromScan,
  type WorkingPreset,
} from '../src/preset-store.ts'
import { FilmSim } from '../src/profile/enums.ts'
import { PRESET_DEFAULTS } from '../src/profile/preset-translate.ts'

function createMemoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() { return map.size },
    clear() { map.clear() },
    getItem(key: string) { return map.get(key) ?? null },
    key(index: number) { return [...map.keys()][index] ?? null },
    removeItem(key: string) { map.delete(key) },
    setItem(key: string, value: string) { map.set(key, value) },
  }
}

describe('backup-store serialization, parsing, and validation', () => {
  it('builds a full backup from store including working-copy edits and local presets', () => {
    const store = createStoreFromScan([
      { slot: 1, name: 'C1 Orig', settings: [] },
      { slot: 2, name: 'C2 Orig', settings: [] },
    ])
    store.slotMap.push(null)
    const c1Id = store.slotMap[0]!
    const localId = addLocalPreset(store, 'My Local', { ...PRESET_DEFAULTS, filmSimulation: FilmSim.Velvia })

    const wc = new Map<string, WorkingPreset>([
      [c1Id, { name: 'C1 Edited', values: { ...PRESET_DEFAULTS, color: 3 } }],
      [localId, { name: 'My Local Edited', values: { ...PRESET_DEFAULTS, filmSimulation: FilmSim.Eterna } }],
    ])

    const backup = buildBackupFromStore(store, wc, 'X-T5', 'Studio Snapshot')
    assert.equal(backup.filmkitBackup, 1)
    assert.equal(backup.name, 'Studio Snapshot')
    assert.equal(backup.cameraModel, 'X-T5')
    assert.equal(backup.slots.length, 3)
    assert.equal(backup.slots[0]?.slot, 1)
    assert.equal(backup.slots[0]?.name, 'C1 Edited')
    assert.equal(backup.slots[0]?.values.color, 3)
    assert.equal(backup.slots[1]?.name, 'C2 Orig')
    assert.equal(backup.slots[2], null)
    assert.equal(backup.localPresets.length, 1)
    assert.equal(backup.localPresets[0]?.name, 'My Local Edited')
    assert.equal(backup.localPresets[0]?.values.filmSimulation, FilmSim.Eterna)
  })

  it('round-trips valid backup JSON and sanitizes untrusted/out-of-range fields', () => {
    const raw = {
      filmkitBackup: 1,
      id: 'bk_test_1',
      name: '  ' + 'B'.repeat(100),
      createdAt: '2026-01-01T00:00:00.000Z',
      cameraModel: 'X-T5 ' + 'M'.repeat(100),
      slots: [
        {
          slot: 1,
          name: 'Slot One',
          values: { highlightTone: 99, shadowTone: -99, wbColorTemp: 6500, exposure: 0.3 },
        },
        null,
        { slot: 3, name: 'Missing values' }, // invalid entry → null
      ],
      localPresets: [
        { name: 'Valid Local', values: { clarity: 99, monoWC: -50 } },
        { name: 'Broken Local' }, // missing values → filtered out
        null,
      ],
    }

    const parsed = parseBackupJson(JSON.parse(JSON.stringify(raw)))
    assert.ok(parsed)
    assert.equal(parsed.id, 'bk_test_1')
    assert.equal(parsed.name.length, 64)
    assert.equal(parsed.cameraModel?.length, 64)
    assert.equal(parsed.slots.length, 3)
    assert.equal(parsed.slots[0]?.values.highlightTone, 4)
    assert.equal(parsed.slots[0]?.values.shadowTone, -4)
    assert.equal(parsed.slots[0]?.values.wbColorTemp, 6300)
    assert.equal(parsed.slots[0]?.values.exposure, 0.333)
    assert.equal(parsed.slots[1], null)
    assert.equal(parsed.slots[2], null)
    assert.equal(parsed.localPresets.length, 1)
    assert.equal(parsed.localPresets[0]?.values.clarity, 5)
    assert.equal(parsed.localPresets[0]?.values.monoWC, -18)
  })

  it('rejects invalid backup payloads', () => {
    assert.equal(parseBackupJson(null), null)
    assert.equal(parseBackupJson('not-an-object'), null)
    assert.equal(parseBackupJson({}), null)
    assert.equal(parseBackupJson({ filmkitBackup: 2, slots: [], localPresets: [] }), null)
  })
})

describe('backup-store localStorage snapshot persistence', () => {
  const originalStorage = globalThis.localStorage

  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    })
  })

  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: originalStorage,
      configurable: true,
      writable: true,
    })
  })

  const makeBackup = (id: string, name = id): FilmKitBackup => ({
    filmkitBackup: 1,
    id,
    name,
    createdAt: '2026-01-01T00:00:00.000Z',
    slots: [],
    localPresets: [],
  })

  it('saves, deduplicates by id, deletes, and caps at 20 snapshots', () => {
    assert.deepEqual(loadBackups(), [])

    saveBackupSnapshot(makeBackup('bk_1', 'First'))
    saveBackupSnapshot(makeBackup('bk_2', 'Second'))
    saveBackupSnapshot(makeBackup('bk_1', 'First Updated'))

    let list = loadBackups()
    assert.equal(list.length, 2)
    assert.equal(list[0]?.id, 'bk_1')
    assert.equal(list[0]?.name, 'First Updated')
    assert.equal(list[1]?.id, 'bk_2')

    deleteBackupSnapshot('bk_1')
    list = loadBackups()
    assert.equal(list.length, 1)
    assert.equal(list[0]?.id, 'bk_2')

    for (let i = 0; i < 25; i++) {
      saveBackupSnapshot(makeBackup(`bk_cap_${i}`))
    }
    list = loadBackups()
    assert.equal(list.length, 20)
    assert.equal(list[0]?.id, 'bk_cap_24')
  })

  it('returns empty array if localStorage contains corrupt JSON', () => {
    globalThis.localStorage.setItem('filmkit:backups', '{not valid json')
    assert.deepEqual(loadBackups(), [])
  })
})
