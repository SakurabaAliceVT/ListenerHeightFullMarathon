import { createEntryId, detectHeightFromComment, EntryStore, type StoredEntry } from './entry-store.js';
import { describe, expect, jest, test } from '@jest/globals';

class FakeIndexedDB {
    private state?: StoredEntry[];
    private queue = Promise.resolve();
    openFailures = 0;
    opens = 0;
    puts = 0;
    failPuts = 0;
    readonly transactionModes: string[] = [];
    get stateSnapshot() { return this.state; }
    readonly factory = {
        open: () => {
            this.opens++;
            const request: Record<string, unknown> = {};
            const db = {
                createObjectStore: () => undefined,
                transaction: (_storeName: string, mode: string) => {
                    this.transactionModes.push(mode);
                    const transaction: Record<string, unknown> = {};
                    const previous = this.queue;
                    let release!: () => void;
                    this.queue = new Promise<void>(resolve => { release = resolve; });
                    const store = {
                        get: () => {
                            const getRequest: Record<string, unknown> = {};
                            void previous.then(() => setTimeout(() => {
                                getRequest.result = this.state ? { key: 'entries', entries: this.state } : undefined;
                                (getRequest.onsuccess as (() => void) | undefined)?.();
                                setTimeout(() => {
                                    (transaction.oncomplete as (() => void) | undefined)?.();
                                    release();
                                }, 0);
                            }, 0));
                            return getRequest;
                        },
                        put: (value: { entries: StoredEntry[] }) => {
                            this.puts++;
                            if (this.failPuts > 0) { this.failPuts--; return; }
                            this.state = value.entries;
                        },
                    };
                    transaction.objectStore = () => store;
                    return transaction;
                },
            };
            queueMicrotask(() => {
                if (this.openFailures > 0) {
                    this.openFailures--;
                    request.error = new Error('DB open failed');
                    (request.onerror as (() => void) | undefined)?.();
                    return;
                }
                request.result = db;
                (request.onupgradeneeded as (() => void) | undefined)?.();
                (request.onsuccess as (() => void) | undefined)?.();
            });
            return request;
        },
    } as unknown as IDBFactory;
}

const entry = (id: string, name: string): StoredEntry => ({ id, name, height: 170, createdAt: 1, identityKeys: [`name:${name.toLowerCase()}`] });

describe('EntryStore', () => {
    test('serializes writes from separate same-origin screens and checks current identities', async () => {
        const indexedDB = new FakeIndexedDB();
        const screenA = new EntryStore(indexedDB.factory);
        const screenB = new EntryStore(indexedDB.factory);
        const [a, b] = await Promise.all([
            screenA.update(current => [...current, entry('a', 'Alice')], []),
            screenB.update(current => [...current, entry('b', 'Bob')], []),
        ]);
        expect(b.entries.map(item => item.id)).toEqual(['a', 'b']);

        const [duplicateA, duplicateB] = await Promise.all([
            screenA.update(current => current.some(item => item.name === 'Alice') ? current : [...current, entry('a2', 'Alice')], []),
            screenB.update(current => current.some(item => item.name === 'Alice') ? current : [...current, entry('a3', 'Alice')], []),
        ]);
        expect(duplicateB.entries.map(item => item.id)).toEqual(['a', 'b']);
        expect(duplicateA.entries).toHaveLength(2);
        expect(a.entries).toHaveLength(1);
    });

    test('migrates legacy entries once and keeps a later reset committed', async () => {
        const indexedDB = new FakeIndexedDB();
        const store = new EntryStore(indexedDB.factory);
        expect((await store.read([entry('old', 'Old')])).entries.map(item => item.id)).toEqual(['old']);
        expect((await store.update(() => [], [])).entries).toEqual([]);
        expect((await store.read([entry('stale', 'Stale')])).entries).toEqual([]);
    });

    test('reads existing state readonly without putting it back', async () => {
        const indexedDB = new FakeIndexedDB();
        indexedDB['state'] = [entry('saved', 'Saved')];
        const store = new EntryStore(indexedDB.factory);
        indexedDB.failPuts = 1;

        await expect(store.read([entry('legacy', 'Legacy')])).resolves.toMatchObject({ entries: [entry('saved', 'Saved')] });
        expect(indexedDB.transactionModes).toEqual(['readonly']);
        expect(indexedDB.puts).toBe(0);
    });

    test('concurrent missing-state reads recheck before one-time migration', async () => {
        const indexedDB = new FakeIndexedDB();
        const screenA = new EntryStore(indexedDB.factory);
        const screenB = new EntryStore(indexedDB.factory);
        const [a, b] = await Promise.all([
            screenA.read([entry('legacy-a', 'Legacy A')]),
            screenB.read([entry('legacy-b', 'Legacy B')]),
        ]);
        expect(a.entries).toEqual([entry('legacy-a', 'Legacy A')]);
        expect(b.entries).toEqual([entry('legacy-a', 'Legacy A')]);
        expect(indexedDB.puts).toBe(1);
        expect(indexedDB.transactionModes).toEqual(['readonly', 'readonly', 'readwrite', 'readwrite']);
    });

    test('a concurrent reset wins over a pending legacy migration', async () => {
        const indexedDB = new FakeIndexedDB();
        const reader = new EntryStore(indexedDB.factory);
        const resetter = new EntryStore(indexedDB.factory);
        const [readResult, resetResult] = await Promise.all([
            reader.read([entry('stale-legacy', 'Stale Legacy')]),
            resetter.update(() => [], []),
        ]);
        expect(resetResult.entries).toEqual([]);
        expect(readResult.entries).toEqual([]);
        expect(indexedDB.stateSnapshot).toEqual([]);
        expect(indexedDB.puts).toBe(1);
    });

    test('reopens the database after the first open failure', async () => {
        const indexedDB = new FakeIndexedDB();
        indexedDB.openFailures = 1;
        const store = new EntryStore(indexedDB.factory);
        await expect(store.read([])).rejects.toThrow('DB open failed');
        await expect(store.update(current => [...current, entry('retry', 'Retry')], [])).resolves.toMatchObject({ entries: [entry('retry', 'Retry')] });
        expect(indexedDB.opens).toBe(2);
    });
});

describe('comment height parsing and IDs', () => {
    test.each([
        ['-170cm', null], ['1.170cm', null], ['－１７０ｃｍ', null], ['１．１７０ｃｍ', null],
        ['−170cm', null], ['1,170cm', null], ['１，１７０ｃｍ', null],
        ['身長は170cmです', 170], ['身長は、170cmです', 170], ['１７０．５５ｃｍ', 170.55], ['170.5 cm', 170.5],
    ])('parses %s', (comment, expected) => {
        expect(detectHeightFromComment(comment)).toBe(expected);
    });

    test('creates distinct IDs without crypto APIs', async () => {
        jest.spyOn(Date, 'now').mockReturnValue(1);
        jest.spyOn(Math, 'random').mockReturnValueOnce(0.1).mockReturnValueOnce(0.2).mockReturnValueOnce(0.3).mockReturnValueOnce(0.4);
        expect(createEntryId(null)).not.toBe(createEntryId(null));
        jest.restoreAllMocks();
    });
});
