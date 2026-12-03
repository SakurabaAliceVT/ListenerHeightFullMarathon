export type StoredEntry = { id: string; name: string; height: number; createdAt: number; identityKeys?: string[]; source?: 'manual' | 'comment'; included?: boolean };
type StoredState = { key: 'entries'; entries: StoredEntry[] };

export function createEntryId(cryptoApi: Pick<Crypto, 'randomUUID' | 'getRandomValues'> | null = globalThis.crypto) {
    if (cryptoApi?.randomUUID) return cryptoApi.randomUUID();
    if (cryptoApi?.getRandomValues) {
        const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
        return Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
    }
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

export function detectHeightFromComment(comment: string): number | null {
    const normalized = comment
        .replace(/[\uFF01-\uFF5E]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
        .replace(/\u3000/g, ' ');
    const candidates = normalized.matchAll(/(^|[^\d.+\-−])(\d{3}(?:\.\d{1,})?)\s*cm(?![\da-z])/gi);
    for (const match of candidates) {
        const candidateStart = (match.index ?? 0) + match[1].length;
        if (normalized[candidateStart - 1] === ',' && /\d/.test(normalized[candidateStart - 2] ?? '')) continue;
        const height = Number(match[2]);
        return height >= 50 && height <= 250 ? height : null;
    }
    return null;
}

export class EntryStore {
    private database?: Promise<IDBDatabase>;

    constructor(private readonly factory: IDBFactory = indexedDB) {}

    private open() {
        if (!this.database) {
            const opening = new Promise<IDBDatabase>((resolve, reject) => {
                const request = this.factory.open('listener-height-marathon', 1);
                request.onupgradeneeded = () => request.result.createObjectStore('state', { keyPath: 'key' });
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
            this.database = opening;
            void opening.catch(() => {
                if (this.database === opening) this.database = undefined;
            });
        }
        return this.database;
    }

    read(legacyEntries: StoredEntry[]) {
        return this.readOrMigrate(legacyEntries);
    }

    private async readOrMigrate(legacyEntries: StoredEntry[]): Promise<{ entries: StoredEntry[]; result: undefined }> {
        const db = await this.open();
        const existing = await new Promise<StoredState | undefined>((resolve, reject) => {
            const transaction = db.transaction('state', 'readonly');
            const request = transaction.objectStore('state').get('entries');
            request.onsuccess = () => resolve(request.result as StoredState | undefined);
            request.onerror = () => reject(request.error);
            transaction.onerror = () => reject(transaction.error);
            transaction.onabort = () => reject(transaction.error ?? new Error('参加者データを読み込めません'));
        });
        if (existing) return { entries: existing.entries, result: undefined };

        // Recheck in a serialized write transaction before migrating, because another page may
        // have initialized or reset the store after the read-only transaction completed.
        return new Promise<{ entries: StoredEntry[]; result: undefined }>((resolve, reject) => {
            const transaction = db.transaction('state', 'readwrite');
            const store = transaction.objectStore('state');
            let entries: StoredEntry[] = [];
            const request = store.get('entries');
            request.onsuccess = () => {
                const current = request.result as StoredState | undefined;
                entries = current?.entries ?? legacyEntries;
                if (!current) store.put({ key: 'entries', entries } satisfies StoredState);
            };
            transaction.oncomplete = () => resolve({ entries, result: undefined });
            transaction.onerror = () => reject(transaction.error);
            transaction.onabort = () => reject(transaction.error ?? new Error('参加者データを移行できません'));
        });
    }

    async update<T>(mutate: (entries: StoredEntry[]) => { entries: StoredEntry[]; result: T } | StoredEntry[], legacyEntries: StoredEntry[]): Promise<{ entries: StoredEntry[]; result: T | undefined }> {
        const db = await this.open();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction('state', 'readwrite');
            const store = transaction.objectStore('state');
            let result: T | undefined;
            let committed: StoredEntry[] = [];
            const request = store.get('entries');
            request.onsuccess = () => {
                const existing = request.result as StoredState | undefined;
                const current = existing?.entries ?? legacyEntries;
                const outcome = mutate(current.map(entry => ({ ...entry, identityKeys: entry.identityKeys?.slice() })));
                if (Array.isArray(outcome)) {
                    committed = outcome;
                } else {
                    committed = outcome.entries;
                    result = outcome.result;
                }
                store.put({ key: 'entries', entries: committed } satisfies StoredState);
            };
            transaction.oncomplete = () => resolve({ entries: committed, result });
            transaction.onerror = () => reject(transaction.error);
            transaction.onabort = () => reject(transaction.error ?? new Error('参加者データを保存できません'));
        });
    }
}
