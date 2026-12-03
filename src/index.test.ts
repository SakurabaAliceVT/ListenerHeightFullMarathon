import { describe, expect, jest, test } from '@jest/globals';

type FakeEvent = { currentTarget: FakeElement; target: FakeElement; detail?: unknown; preventDefault: () => void };
type Handler = (event: FakeEvent) => unknown;

class FakeClassList {
    private readonly values = new Set<string>();
    add(name: string) { this.values.add(name); }
    remove(name: string) { this.values.delete(name); }
    toggle(name: string, force?: boolean) {
        const next = force ?? !this.values.has(name);
        if (next) this.values.add(name);
        else this.values.delete(name);
        return next;
    }
    contains(name: string) { return this.values.has(name); }
}

class FakeElement {
    value = '';
    textContent = '';
    innerHTML = '';
    hidden = false;
    dataset: Record<string, string> = {};
    classList = new FakeClassList();
    style = { width: '', setProperty: () => undefined };
    resetCount = 0;
    handlers = new Map<string, Handler>();
    private closestElement?: FakeElement;

    addEventListener(type: string, handler: Handler) { this.handlers.set(type, handler); }
    async fire(type: string, target = this, detail?: unknown) {
        const handler = this.handlers.get(type);
        if (!handler) return;
        return handler({ currentTarget: this, target, detail, preventDefault: () => undefined });
    }
    reset() { this.resetCount++; }
    focus() { return undefined; }
    setAttribute() { return undefined; }
    closest(selector: string) { return selector === '.entry-toggle' ? this.closestElement : null; }
    pointTo(element: FakeElement) { this.closestElement = element; }
}

class FakeIndexedDB {
    state: Array<{ id: string; name: string; height: number; createdAt: number; identityKeys?: string[]; source?: 'manual' | 'comment'; included?: boolean }> = [];
    hasState = false;
    delay = 0;
    failOpens = 0;
    failCommits = 0;
    readonly transactionModes: string[] = [];
    puts = 0;
    private queue = Promise.resolve();

    readonly factory = { open: () => {
        const request: Record<string, unknown> = {};
        const database = {
            createObjectStore: () => undefined,
            transaction: (_storeName: string, mode: string) => {
                this.transactionModes.push(mode);
                const transaction: Record<string, unknown> = {};
                const previous = this.queue;
                let release!: () => void;
                this.queue = new Promise<void>(resolve => { release = resolve; });
                let failed = false;
                const store = {
                    get: () => {
                        const getRequest: Record<string, unknown> = {};
                        void previous.then(() => setTimeout(() => {
                            getRequest.result = this.hasState ? { key: 'entries', entries: this.state } : undefined;
                            (getRequest.onsuccess as (() => void) | undefined)?.();
                            setTimeout(() => {
                                if (failed) {
                                    (transaction.onerror as (() => void) | undefined)?.();
                                    (transaction.onabort as (() => void) | undefined)?.();
                                } else {
                                    (transaction.oncomplete as (() => void) | undefined)?.();
                                }
                                release();
                            }, 0);
                        }, this.delay));
                        return getRequest;
                    },
                    put: (value: { entries: FakeIndexedDB['state'] }) => {
                        this.puts++;
                        if (this.failCommits > 0) {
                            this.failCommits--;
                            failed = true;
                        } else {
                            this.state = value.entries;
                            this.hasState = true;
                        }
                    },
                };
                transaction.objectStore = () => store;
                return transaction;
            },
        };
        queueMicrotask(() => {
            if (this.failOpens > 0) {
                this.failOpens--;
                request.error = new Error('DB open failed');
                (request.onerror as (() => void) | undefined)?.();
                return;
            }
            request.result = database;
            (request.onupgradeneeded as (() => void) | undefined)?.();
            (request.onsuccess as (() => void) | undefined)?.();
        });
        return request;
    } } as unknown as IDBFactory;
}

function makeAppEnvironment(source = 'manual', options: { legacyEntries?: Array<Record<string, unknown>>; search?: string } = {}) {
    const elements = new Map<string, FakeElement>();
    const scripts = new Map<string, FakeElement>();
    const listeners = new Map<string, Handler>();
    const storage = new Map<string, string>([['listener-height-marathon.source.v1', JSON.stringify({ source, onecommeHost: 'localhost', onecommePort: 11180, youtubeClientId: 'client', youtubeVideo: 'https://www.youtube.com/watch?v=abcdefghijk' })]]);
    if (options.legacyEntries) storage.set('listener-height-marathon.entries.v1', JSON.stringify(options.legacyEntries));
    const database = new FakeIndexedDB();
    const controls = { broadcastFails: false, syncStorageFails: false, getStorageFails: false, setStorageFails: false };
    const timers = new Map<number, () => void>();
    const timerDelays: number[] = [];
    let nextTimerId = 0;
    const doc = {
        querySelector: (selector: string) => {
            if (selector === '.track') return getElement(selector);
            return getElement(selector);
        },
        getElementById: (id: string) => scripts.get(id) ?? [...scripts.entries()].find(([key]) => key.startsWith(`${id}-`))?.[1] ?? null,
        createElement: () => {
            const script = new FakeElement() as FakeElement & { id: string; src: string; async: boolean; onload?: () => void; onerror?: () => void; remove: () => void };
            script.remove = () => { scripts.delete(script.id); };
            return script;
        },
        head: { append: (script: FakeElement & { id: string }) => scripts.set(script.id, script) },
        body: { classList: new FakeElement().classList },
        documentElement: { classList: new FakeElement().classList },
        activeElement: null,
    };
    function getElement(selector: string) {
        if (!elements.has(selector)) {
            const element = new FakeElement();
            elements.set(selector, element);
        }
        return elements.get(selector) ?? null;
    }
    const fakeWindow = {
        addEventListener: (type: string, listener: Handler) => listeners.set(type, listener),
        clearTimeout: (timer: number) => { timers.delete(timer); },
        setTimeout: (callback: () => void, delay = 0) => { const id = ++nextTimerId; timers.set(id, callback); timerDelays.push(delay); return id; },
        OneSDK: undefined as unknown,
        google: undefined as unknown,
    };
    class FakeBroadcastChannel {
        addEventListener() { return undefined; }
        postMessage() { if (controls.broadcastFails) throw new Error('Broadcast unavailable'); }
    }
    const localStorage = {
        getItem: (key: string) => { if (controls.getStorageFails) throw new Error('Storage read denied'); return storage.get(key) ?? null; },
        setItem: (key: string, value: string) => {
            if (controls.setStorageFails) throw new Error('Storage write denied');
            if (key === 'listener-height-marathon.entries.sync.v1' && controls.syncStorageFails) throw new Error('Storage event unavailable');
            storage.set(key, value);
        },
    };
    const fetchCalls: string[] = [];
    let fetchHandler: (url: string) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }> = async () => ({ ok: true, status: 200, json: async () => ({}) });
    const fakeFetch = ((input: RequestInfo | URL) => {
        const url = String(input);
        fetchCalls.push(url);
        return fetchHandler(url) as Promise<Response>;
    }) as typeof fetch;
    const globals: Record<string, unknown> = { document: doc, window: fakeWindow, localStorage, indexedDB: database.factory, BroadcastChannel: FakeBroadcastChannel, location: { href: 'http://localhost/index.html', search: options.search ?? '' }, fetch: fakeFetch };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    Object.entries(globals).forEach(([key, value]) => {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    });
    return {
        database, elements, scripts, listeners, fakeWindow, controls, timers, timerDelays, fetchCalls, doc,
        element: (selector: string) => getElement(selector)!,
        getScript(id: string) { return scripts.get(id) ?? [...scripts.entries()].find(([key]) => key.startsWith(`${id}-`))?.[1]; },
        setFetchHandler(handler: typeof fetchHandler) { fetchHandler = handler; },
        runTimer() {
            const first = timers.entries().next().value as [number, () => void] | undefined;
            if (!first) return false;
            timers.delete(first[0]);
            first[1]();
            return true;
        },
        async importApp() { await jest.isolateModulesAsync(async () => { await import('./index.js'); }); },
        async flush(delay = 10) { await new Promise(resolve => setTimeout(resolve, delay)); },
        dispose() {
            previous.forEach((descriptor, key) => {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else Reflect.deleteProperty(globalThis, key);
            });
        },
    };
}

describe('page event integration', () => {
    test('settings storage denials do not block overlay startup or IndexedDB rendering', async () => {
        const verifyDeniedStorage = async (denied: 'read' | 'write') => {
            const app = makeAppEnvironment('manual', { search: '?overlay' });
            app.database.state = [{ id: 'saved', name: 'Saved runner', height: 171, createdAt: 1 }];
            app.database.hasState = true;
            if (denied === 'read') app.controls.getStorageFails = true;
            else app.controls.setStorageFails = true;
            try {
                await app.importApp();
                await app.flush();
                expect(app.doc.documentElement.classList.contains('overlay-root')).toBe(true);
                expect(app.element('#entry-count').textContent).toBe('1 人');
                expect(app.element('#entry-list').innerHTML).toContain('Saved runner');
                if (denied === 'write') {
                    app.element('#multiplier').value = '2';
                    await app.element('#multiplier').fire('input');
                    expect(app.element('#stat-goal').textContent).toContain('84.39');
                }
            } finally {
                app.dispose();
            }
        };
        await verifyDeniedStorage('read');
        await verifyDeniedStorage('write');
    });

    test('reads existing IndexedDB records without a write transaction', async () => {
        const app = makeAppEnvironment();
        app.database.state = [{ id: 'existing', name: 'Existing', height: 172, createdAt: 1 }];
        app.database.hasState = true;
        app.database.failCommits = 1;
        try {
            await app.importApp();
            await app.flush();
            expect(app.database.transactionModes).toEqual(['readonly']);
            expect(app.database.puts).toBe(0);
            expect(app.element('#entry-list').innerHTML).toContain('Existing');
        } finally {
            app.dispose();
        }
    });

    test('accepts fractional manual heights and rejects values outside the supported range', async () => {
        const app = makeAppEnvironment();
        try {
            await app.importApp();
            await app.flush();
            const form = app.element('#height-form');
            app.element('#runner-name').value = 'Fractional';
            app.element('#runner-height').value = '170.55';
            await form.fire('submit');
            expect(app.database.state.map(entry => entry.height)).toEqual([170.55]);
            app.element('#runner-name').value = 'Minimum';
            app.element('#runner-height').value = '50';
            await form.fire('submit');
            app.element('#runner-name').value = 'Maximum';
            app.element('#runner-height').value = '250';
            await form.fire('submit');
            app.element('#runner-name').value = 'Too short';
            app.element('#runner-height').value = '49.99';
            await form.fire('submit');
            app.element('#runner-height').value = '250.01';
            await form.fire('submit');
            expect(app.database.state.map(entry => entry.height)).toEqual([170.55, 50, 250]);
        } finally {
            app.dispose();
        }
    });

    test('uses the same fractional precision in the comment list and confirmation', async () => {
        const app = makeAppEnvironment();
        try {
            await app.importApp();
            await app.flush();
            app.element('#comment-name').value = 'Fractional';
            app.element('#comment-text').value = '170.55cm';
            await app.element('#comment-form').fire('submit');
            expect(app.element('#entry-list').innerHTML).toContain('170.55 cm');
            expect(app.element('#comment-result').textContent).toContain('170.55 cm');
            expect(app.element('#comment-result').textContent).not.toContain('170.6 cm');
        } finally {
            app.dispose();
        }
    });

    test('loads and connects only the corrected OneComme host when the old script finishes late', async () => {
        const app = makeAppEnvironment('onecomme');
        const setupA = jest.fn();
        const setupB = jest.fn();
        const sdkA = { setup: setupA, ready: () => Promise.resolve(), connect: () => Promise.resolve(), subscribe: jest.fn(() => 1), unsubscribe: () => undefined };
        const sdkB = { setup: setupB, ready: () => Promise.resolve(), connect: () => Promise.resolve(), subscribe: jest.fn(() => 2), unsubscribe: () => undefined };
        try {
            await app.importApp();
            await app.flush();
            app.element('#onecomme-host').value = 'host-a.local';
            const hostA = app.element('#connect-onecomme').fire('click');
            await app.flush();
            const scriptA = app.getScript('onecomme-sdk') as FakeElement & { onload?: () => void; onerror?: () => void; src: string };
            expect(scriptA.src).toContain('host-a.local');

            app.element('#onecomme-host').value = 'host-b.local';
            const hostB = app.element('#connect-onecomme').fire('click');
            expect(app.scripts.size).toBe(1);

            (app.fakeWindow as { OneSDK?: unknown }).OneSDK = sdkA;
            scriptA.onload?.();
            await hostA;
            expect(setupA).not.toHaveBeenCalled();
            await app.flush();
            const scripts = [...app.scripts.values()] as Array<FakeElement & { onload?: () => void; onerror?: () => void; src: string }>;
            const scriptB = scripts.find(script => script.src.includes('host-b.local'))!;
            expect(scriptB).toBeDefined();
            (app.fakeWindow as { OneSDK?: unknown }).OneSDK = sdkB;
            scriptB.onload?.();
            await hostB;
            expect(setupB).toHaveBeenCalledWith(expect.objectContaining({ host: 'host-b.local' }));
            expect(sdkB.subscribe).toHaveBeenCalledTimes(1);

            app.element('#onecomme-host').value = 'host-a.local';
            await app.element('#connect-onecomme').fire('click');
            expect(setupA).toHaveBeenCalledWith(expect.objectContaining({ host: 'host-a.local' }));
            expect(app.scripts.size).toBe(2);
        } finally {
            app.dispose();
        }
    });

    test('does not let an old OneComme save failure overwrite the current source state', async () => {
        const app = makeAppEnvironment('onecomme');
        let commentCallback: ((payload: unknown) => void) | undefined;
        (app.fakeWindow as { OneSDK?: unknown }).OneSDK = {
            setup: () => undefined,
            ready: () => Promise.resolve(),
            connect: () => Promise.resolve(),
            subscribe: ({ callback }: { callback: (payload: unknown) => void }) => { commentCallback = callback; return 1; },
            unsubscribe: () => undefined,
        };
        try {
            await app.importApp();
            await app.flush();
            const connect = app.element('#connect-onecomme').fire('click');
            await app.flush();
            (app.getScript('onecomme-sdk') as (FakeElement & { onload?: () => void }) | undefined)?.onload?.();
            await connect;

            app.database.failCommits = 1;
            commentCallback?.({ data: { id: 'late-failed-message', displayName: 'Late', userId: 'late', comment: '172cm' } });
            app.element('#source-mode').value = 'manual';
            await app.element('#source-mode').fire('change');
            await app.flush();

            expect(app.element('#connection-status').textContent).toBe('未接続');
            expect(app.element('#comment-result').textContent).toBe('');
        } finally {
            app.dispose();
        }
    });

    test('uses a stable unique fallback for YouTube messages without IDs', async () => {
        const app = makeAppEnvironment('youtube');
        const missingIdPage = [
            { snippet: { publishedAt: '2026-12-04T10:00:00Z', textMessageDetails: { messageText: '170cm' } }, authorDetails: { displayName: 'No ID A', channelId: 'channel-a' } },
            { snippet: { publishedAt: '2026-12-04T10:00:01Z', textMessageDetails: { messageText: '180cm' } }, authorDetails: { displayName: 'No ID B', channelId: 'channel-b' } },
        ];
        const replacementPage = [
            missingIdPage[0],
            { snippet: { publishedAt: '2026-12-04T10:00:02Z', textMessageDetails: { messageText: '190cm' } }, authorDetails: { displayName: 'No ID C', channelId: 'channel-c' } },
        ];
        const responses = [
            response({ items: [], nextPageToken: 'new-page', pollingIntervalMillis: 1000 }),
            response({ items: missingIdPage, nextPageToken: 'new-page', pollingIntervalMillis: 1000 }),
            response({ items: replacementPage, nextPageToken: 'next-page', pollingIntervalMillis: 1000 }),
            response({ items: replacementPage, nextPageToken: 'next-page', pollingIntervalMillis: 1000 }),
        ];
        app.setFetchHandler(async url => url.includes('/videos?')
            ? response({ items: [{ liveStreamingDetails: { activeLiveChatId: 'chat-no-id' } }] })
            : responses.shift() ?? response({ items: [], nextPageToken: 'next-page', pollingIntervalMillis: 1000 }));
        try {
            await app.importApp();
            await app.flush();
            let oauthCallback: ((token: { access_token?: string; error?: string }) => void) | undefined;
            (app.fakeWindow as { google?: unknown }).google = { accounts: { oauth2: { initTokenClient: ({ callback }: { callback: typeof oauthCallback }) => { oauthCallback = callback; return { requestAccessToken: () => undefined }; } } } };
            const connect = app.element('#connect-youtube').fire('click');
            (app.getScript('google-identity-services') as (FakeElement & { onload?: () => void }) | undefined)?.onload?.();
            await connect;
            oauthCallback?.({ access_token: 'no-id-token' });
            await app.flush();
            expect(decodeURIComponent(app.fetchCalls[1])).toContain('part=id,snippet,authorDetails');
            app.database.failCommits = 1;
            app.runTimer();
            await app.flush();
            expect(app.database.state).toHaveLength(1);
            expect(decodeURIComponent(app.fetchCalls[2])).toContain('pageToken=new-page');
            app.runTimer();
            await app.flush();
            expect(app.database.state.map(entry => entry.name)).toContain('No ID C');
            expect(decodeURIComponent(app.fetchCalls[3])).toContain('pageToken=new-page');
            const countAfterRetry = app.database.state.length;
            expect(countAfterRetry).toBeGreaterThanOrEqual(2);
            app.runTimer();
            await app.flush();
            expect(app.database.state.map(entry => entry.name)).toContain('No ID C');
            expect(app.database.state).toHaveLength(countAfterRetry);
        } finally {
            app.dispose();
        }
    });

    test('retries YouTube rate limits with the same page and stops when the chat ends', async () => {
        const app = makeAppEnvironment('youtube');
        const responses = [
            response({ items: [], nextPageToken: 'fresh', pollingIntervalMillis: 1000 }),
            response({ error: { message: 'quota', errors: [{ reason: 'rateLimitExceeded' }] } }, 403),
            response({ items: [{ id: 'after-limit', snippet: { textMessageDetails: { messageText: '173cm' } }, authorDetails: { displayName: 'After limit', channelId: 'after' } }], nextPageToken: 'after', pollingIntervalMillis: 1000 }),
            response({ error: { message: 'ended', errors: [{ reason: 'liveChatEnded' }] } }, 403),
        ];
        app.setFetchHandler(async url => url.includes('/videos?')
            ? response({ items: [{ liveStreamingDetails: { activeLiveChatId: 'chat-limits' } }] })
            : responses.shift() ?? response({ items: [], nextPageToken: 'after', pollingIntervalMillis: 1000 }));
        try {
            await app.importApp();
            await app.flush();
            let oauthCallback: ((token: { access_token?: string; error?: string }) => void) | undefined;
            (app.fakeWindow as { google?: unknown }).google = { accounts: { oauth2: { initTokenClient: ({ callback }: { callback: typeof oauthCallback }) => { oauthCallback = callback; return { requestAccessToken: () => undefined }; } } } };
            const connect = app.element('#connect-youtube').fire('click');
            (app.getScript('google-identity-services') as (FakeElement & { onload?: () => void }) | undefined)?.onload?.();
            await connect;
            oauthCallback?.({ access_token: 'rate-token' });
            await app.flush();
            app.runTimer();
            await app.flush();
            expect(app.timerDelays.at(-1)).toBe(30000);
            expect(app.elements.get('#connection-status')?.textContent).toContain('30秒後に再試行');
            app.runTimer();
            await app.flush();
            expect(decodeURIComponent(app.fetchCalls[3])).toContain('pageToken=fresh');
            expect(app.database.state.map(entry => entry.name)).toEqual(['After limit']);
            app.runTimer();
            await app.flush();
            expect(app.elements.get('#connection-status')?.textContent).toContain('ended');
            expect(app.timers.size).toBe(0);
        } finally {
            app.dispose();
        }
    });

    test('shows Google popup errors and ignores a stale OAuth error after source change', async () => {
        const app = makeAppEnvironment('youtube');
        try {
            await app.importApp();
            await app.flush();
            let errorCallback: ((error: { type: string; message?: string }) => void) | undefined;
            (app.fakeWindow as { google?: unknown }).google = { accounts: { oauth2: { initTokenClient: ({ error_callback }: { error_callback?: typeof errorCallback }) => { errorCallback = error_callback; return { requestAccessToken: () => undefined }; } } } };
            const button = app.element('#connect-youtube');
            const connect = button.fire('click');
            (app.getScript('google-identity-services') as (FakeElement & { onload?: () => void }) | undefined)?.onload?.();
            await connect;
            errorCallback?.({ type: 'popup_closed' });
            expect(app.element('#connection-status').textContent).toContain('キャンセル');
            const reconnect = button.fire('click');
            await reconnect;
            errorCallback?.({ type: 'popup_failed_to_open' });
            expect(app.element('#connection-status').textContent).toContain('ポップアップを開けません');
            const staleCallback = errorCallback;
            await app.element('#source-mode').fire('change');
            staleCallback?.({ type: 'popup_closed' });
            expect(app.element('#connection-status').textContent).toBe('未接続');
        } finally {
            app.dispose();
        }
    });

    test('shows transaction failures, retries the same comment ID, and applies stale toggle intent', async () => {
        const app = makeAppEnvironment();
        try {
            app.database.failOpens = 1;
            await app.importApp();
            await app.flush();
            const heightForm = app.elements.get('#height-form')!;
            const name = app.element('#runner-name');
            const height = app.element('#runner-height');
            const message = app.element('#manual-result');
            name.value = 'Alice';
            height.value = '170';
            app.database.failCommits = 1;
            await heightForm.fire('submit');
            expect(message.textContent).toContain('保存できませんでした');
            expect(name.value).toBe('Alice');
            expect(heightForm.resetCount).toBe(0);

            app.controls.broadcastFails = true;
            app.controls.syncStorageFails = true;
            await heightForm.fire('submit');
            expect(heightForm.resetCount).toBe(1);
            expect(app.database.state).toHaveLength(1);
            expect(app.elements.get('#connection-status')?.textContent).toContain('保存は完了しました');

            const entryList = app.elements.get('#entry-list')!;
            const exclude = new FakeElement();
            exclude.textContent = '任意の表示文言';
            exclude.dataset.entryId = app.database.state[0].id;
            exclude.dataset.action = 'exclude';
            exclude.pointTo(exclude);
            await entryList.fire('click', exclude);
            await entryList.fire('click', exclude);
            expect(app.database.state[0].included).toBe(false);
            expect(app.element('#entry-count').textContent).toBe('0 人');

            const restore = new FakeElement();
            restore.textContent = '別の表示文言';
            restore.dataset.entryId = app.database.state[0].id;
            restore.dataset.action = 'include';
            restore.pointTo(restore);
            await entryList.fire('click', restore);
            await entryList.fire('click', restore);
            expect(app.database.state[0].included).toBe(true);
            expect(app.element('#entry-count').textContent).toBe('1 人');

            app.database.failCommits = 1;
            await entryList.fire('click', exclude);
            expect(app.elements.get('#connection-status')?.textContent).toContain('保存できませんでした');
            expect(app.database.state[0].included).toBe(true);

            app.database.failCommits = 1;
            await app.elements.get('#clear-button')!.fire('click');
            expect(app.database.state).toHaveLength(1);
            expect(app.elements.get('#connection-status')?.textContent).toContain('リセットを保存できませんでした');

            const commentForm = app.elements.get('#comment-form')!;
            app.element('#comment-name').value = 'Commenter';
            app.element('#comment-text').value = '身長170cm';
            app.database.failCommits = 1;
            await commentForm.fire('submit');
            expect(app.elements.get('#comment-result')?.textContent).toContain('記録を保存できませんでした');
            expect(app.element('#comment-text').value).toBe('身長170cm');
            expect(commentForm.resetCount).toBe(0);

            app.database.failCommits = 1;
            await app.elements.get('#clear-button')!.fire('click');
            expect(app.database.state).toHaveLength(1);
            await app.elements.get('#clear-button')!.fire('click');
            expect(app.database.state).toHaveLength(0);
            expect(app.element('#entry-count').textContent).toBe('0 人');
            await entryList.fire('click', restore);
            expect(app.database.state).toHaveLength(0);
            expect(app.elements.get('#connection-status')?.textContent).toContain('すでに削除');
        } finally {
            app.dispose();
        }
    });

    test('ignores delayed OAuth after switching to manual mode and guards OneComme connection and callbacks', async () => {
        const app = makeAppEnvironment('youtube');
        try {
            await app.importApp();
            await app.flush();
            const youtubeButton = app.elements.get('#connect-youtube')!;
            let oauthCallback: ((response: { access_token?: string; error?: string }) => void) | undefined;
            (app.fakeWindow as { google?: unknown }).google = { accounts: { oauth2: { initTokenClient: ({ callback }: { callback: typeof oauthCallback }) => { oauthCallback = callback; return { requestAccessToken: () => undefined }; } } } };
            const youtubeConnect = youtubeButton.fire('click');
            await Promise.resolve();
            const googleScript = app.getScript('google-identity-services') as (FakeElement & { onload?: () => void });
            googleScript.onload?.();
            await youtubeConnect;
            expect(oauthCallback).toBeDefined();
            const source = app.elements.get('#source-mode')!;
            source.value = 'manual';
            await source.fire('change');
            oauthCallback?.({ access_token: 'stale-token' });
            expect(app.fetchCalls).toHaveLength(0);
            expect(app.elements.get('#connection-status')?.textContent).toBe('未接続');

            source.value = 'onecomme';
            await source.fire('change');
            const loadStageSubscribe = jest.fn(() => 1);
            const loadStageSetup = jest.fn();
            (app.fakeWindow as { OneSDK?: unknown }).OneSDK = { setup: loadStageSetup, ready: () => Promise.resolve(), connect: () => Promise.resolve(), subscribe: loadStageSubscribe, unsubscribe: () => undefined };
            const pendingLoad = app.elements.get('#connect-onecomme')!.fire('click');
            await app.flush();
            const sdkScript = app.getScript('onecomme-sdk') as (FakeElement & { onload?: () => void });
            source.value = 'manual';
            await source.fire('change');
            sdkScript.onload?.();
            await pendingLoad;
            expect(loadStageSetup).not.toHaveBeenCalled();
            expect(loadStageSubscribe).not.toHaveBeenCalled();

            source.value = 'onecomme';
            await source.fire('change');
            app.element('#onecomme-host').value = 'ready-stage.local';
            const sdkReady = deferred<void>();
            const subscribe = jest.fn(() => 7);
            const unsubscribe = jest.fn(() => undefined);
            (app.fakeWindow as { OneSDK?: unknown }).OneSDK = {
                setup: () => undefined, ready: () => sdkReady.promise, connect: () => Promise.resolve(), subscribe, unsubscribe,
            };
            const oneCommeConnect = app.elements.get('#connect-onecomme')!.fire('click');
            await app.flush();
            ([...app.scripts.values()].find(script => (script as FakeElement & { src?: string }).src?.includes('ready-stage.local')) as (FakeElement & { onload?: () => void }) | undefined)?.onload?.();
            await Promise.resolve();
            source.value = 'manual';
            await source.fire('change');
            sdkReady.resolve();
            await oneCommeConnect;
            expect(subscribe).not.toHaveBeenCalled();
            expect(app.elements.get('#connection-status')?.textContent).toBe('未接続');

            source.value = 'onecomme';
            await source.fire('change');
            app.element('#onecomme-host').value = 'connect-stage.local';
            const connectStage = deferred<void>();
            const connectStageSubscribe = jest.fn(() => 9);
            const connectStageCall = jest.fn(() => connectStage.promise);
            (app.fakeWindow as { OneSDK?: unknown }).OneSDK = {
                setup: () => undefined, ready: () => Promise.resolve(), connect: connectStageCall,
                subscribe: connectStageSubscribe, unsubscribe: () => undefined,
            };
            const pendingConnect = app.elements.get('#connect-onecomme')!.fire('click');
            await app.flush();
            ([...app.scripts.values()].find(script => (script as FakeElement & { src?: string }).src?.includes('connect-stage.local')) as (FakeElement & { onload?: () => void }) | undefined)?.onload?.();
            await app.flush();
            expect(connectStageCall).toHaveBeenCalled();
            source.value = 'manual';
            await source.fire('change');
            connectStage.reject(new Error('late connection failure'));
            await pendingConnect;
            expect(connectStageSubscribe).not.toHaveBeenCalled();
            expect(app.elements.get('#connection-status')?.textContent).toBe('未接続');

            source.value = 'onecomme';
            await source.fire('change');
            app.element('#onecomme-host').value = 'comments-stage.local';
            const commentCallbacks: Array<(payload: unknown) => void> = [];
            const successfulSdk = {
                setup: () => undefined, ready: () => Promise.resolve(), connect: () => Promise.resolve(),
                subscribe: jest.fn(({ callback }: { callback: (payload: unknown) => void }) => { commentCallbacks.push(callback); return commentCallbacks.length; }),
                unsubscribe: jest.fn(() => undefined),
            };
            (app.fakeWindow as { OneSDK?: unknown }).OneSDK = successfulSdk;
            const commentsConnect = app.elements.get('#connect-onecomme')!.fire('click');
            await app.flush();
            ([...app.scripts.values()].find(script => (script as FakeElement & { src?: string }).src?.includes('comments-stage.local')) as (FakeElement & { onload?: () => void }) | undefined)?.onload?.();
            await commentsConnect;
            expect(commentCallbacks).toHaveLength(1);
            const payload = { data: { id: 'message-1', displayName: 'Listener', comment: '172cm', userId: 'listener-1' } };
            app.database.failCommits = 1;
            commentCallbacks[0](payload);
            await app.flush();
            expect(app.elements.get('#connection-status')?.textContent).toContain('コメントを保存できませんでした');
            commentCallbacks[0](payload);
            await app.flush();
            expect(app.database.state).toHaveLength(1);
            commentCallbacks[0](payload);
            await app.flush();
            expect(app.database.state).toHaveLength(1);

            await app.elements.get('#connect-onecomme')!.fire('click');
            expect(successfulSdk.unsubscribe).toHaveBeenCalled();
            expect(commentCallbacks).toHaveLength(2);
            commentCallbacks[0]({ data: { id: 'stale-message', displayName: 'Stale', comment: '173cm', userId: 'stale-user' } });
            commentCallbacks[1]({ data: { id: 'fresh-message', displayName: 'Fresh', comment: '174cm', userId: 'fresh-user' } });
            await app.flush();
            expect(app.database.state.map(entry => entry.name)).toEqual(['Listener', 'Fresh']);
        } finally {
            app.dispose();
        }
    });

    test('retries a partially saved YouTube page before advancing and resumes after a transient request failure', async () => {
        const app = makeAppEnvironment('youtube');
        const pageOne = [
            { id: 'message-a', snippet: { textMessageDetails: { messageText: '170cm' } }, authorDetails: { displayName: 'Listener A', channelId: 'a' } },
            { id: 'message-b', snippet: { textMessageDetails: { messageText: '180cm' } }, authorDetails: { displayName: 'Listener B', channelId: 'b' } },
        ];
        const chatResponses: Array<{ ok: boolean; status: number; json: () => Promise<unknown> } | Error> = [
            response({ items: [{ id: 'old', snippet: { textMessageDetails: { messageText: '160cm' } }, authorDetails: { displayName: 'History', channelId: 'history' } }], nextPageToken: 'page-1', pollingIntervalMillis: 1000 }),
            response({ items: pageOne, nextPageToken: 'page-2', pollingIntervalMillis: 1000 }),
            response({ items: pageOne, nextPageToken: 'page-2', pollingIntervalMillis: 1000 }),
            new Error('temporary network error'),
            response({ items: [{ id: 'message-c', snippet: { textMessageDetails: { messageText: '190cm' } }, authorDetails: { displayName: 'Listener C', channelId: 'c' } }], nextPageToken: 'page-3', pollingIntervalMillis: 1000 }),
            new Error('another temporary network error'),
        ];
        app.setFetchHandler(async url => {
            if (url.includes('/videos?')) return response({ items: [{ liveStreamingDetails: { activeLiveChatId: 'chat-1' } }] });
            const next = chatResponses.shift();
            if (next instanceof Error) throw next;
            return next ?? response({ items: [], nextPageToken: 'page-3', pollingIntervalMillis: 1000 });
        });
        try {
            await app.importApp();
            await app.flush();
            let oauthCallback: ((token: { access_token?: string; error?: string }) => void) | undefined;
            (app.fakeWindow as { google?: unknown }).google = { accounts: { oauth2: { initTokenClient: ({ callback }: { callback: typeof oauthCallback }) => { oauthCallback = callback; return { requestAccessToken: () => undefined }; } } } };
            const connect = app.element('#connect-youtube').fire('click');
            const sdkScript = app.getScript('google-identity-services') as (FakeElement & { onload?: () => void });
            sdkScript.onload?.();
            await connect;
            oauthCallback?.({ access_token: 'test-token' });
            await app.flush();

            expect(app.fetchCalls).toHaveLength(2);
            expect(app.database.state).toHaveLength(0);
            expect(app.timers.size).toBe(1);

            app.database.failCommits = 1;
            expect(app.runTimer()).toBe(true);
            await Promise.resolve();
            expect(app.timers.size).toBe(0);
            await app.flush();
            expect(app.database.state).toHaveLength(1);
            expect(app.timers.size).toBe(1);
            expect(app.timerDelays.at(-1)).toBe(1000);
            expect(app.elements.get('#connection-status')?.textContent).toContain('コメントを保存できませんでした');
            expect(decodeURIComponent(app.fetchCalls[2])).toContain('pageToken=page-1');

            app.runTimer();
            await app.flush();
            expect(app.database.state.map(entry => entry.name).sort()).toEqual(['Listener A', 'Listener B']);
            expect(app.database.state).toHaveLength(2);

            app.runTimer();
            await app.flush();
            expect(decodeURIComponent(app.fetchCalls[4])).toContain('pageToken=page-2');
            expect(app.elements.get('#connection-status')?.textContent).toContain('5秒後に再試行');
            expect(app.timers.size).toBe(1);
            expect(app.timerDelays.at(-1)).toBe(5000);

            app.runTimer();
            await app.flush();
            expect(decodeURIComponent(app.fetchCalls[5])).toContain('pageToken=page-2');
            expect(app.database.state.map(entry => entry.name).sort()).toEqual(['Listener A', 'Listener B', 'Listener C']);

            app.runTimer();
            await app.flush();
            expect(decodeURIComponent(app.fetchCalls[6])).toContain('pageToken=page-3');
            const requestCount = app.fetchCalls.length;
            const source = app.element('#source-mode');
            source.value = 'manual';
            await source.fire('change');
            expect(app.runTimer()).toBe(false);
            await app.flush();
            expect(app.fetchCalls).toHaveLength(requestCount);
        } finally {
            app.dispose();
        }
    });

    test('keeps the initial history skip active when the first YouTube chat request is retried', async () => {
        const app = makeAppEnvironment('youtube');
        const chatResponses: Array<{ ok: boolean; status: number; json: () => Promise<unknown> } | Error> = [
            new Error('first chat request failed'),
            response({
                items: [{ id: 'history-170', snippet: { textMessageDetails: { messageText: '170cm' } }, authorDetails: { displayName: 'Past listener', channelId: 'past' } }],
                nextPageToken: 'page-after-history', pollingIntervalMillis: 1000,
            }),
            response({
                items: [{ id: 'new-180', snippet: { textMessageDetails: { messageText: '180cm' } }, authorDetails: { displayName: 'New listener', channelId: 'new' } }],
                nextPageToken: 'page-after-new', pollingIntervalMillis: 1000,
            }),
        ];
        app.setFetchHandler(async url => {
            if (url.includes('/videos?')) return response({ items: [{ liveStreamingDetails: { activeLiveChatId: 'chat-first-retry' } }] });
            const next = chatResponses.shift();
            if (next instanceof Error) throw next;
            return next ?? response({ items: [], nextPageToken: 'page-after-new' });
        });
        try {
            await app.importApp();
            await app.flush();
            let oauthCallback: ((token: { access_token?: string; error?: string }) => void) | undefined;
            (app.fakeWindow as { google?: unknown }).google = { accounts: { oauth2: { initTokenClient: ({ callback }: { callback: typeof oauthCallback }) => { oauthCallback = callback; return { requestAccessToken: () => undefined }; } } } };
            const connect = app.element('#connect-youtube').fire('click');
            const sdkScript = app.getScript('google-identity-services') as (FakeElement & { onload?: () => void });
            sdkScript.onload?.();
            await connect;
            oauthCallback?.({ access_token: 'first-retry-token' });
            await app.flush();

            expect(app.fetchCalls).toHaveLength(2);
            expect(app.database.state).toHaveLength(0);
            expect(app.timers.size).toBe(1);
            expect(app.timerDelays.at(-1)).toBe(5000);

            app.runTimer();
            await app.flush();
            expect(app.fetchCalls).toHaveLength(3);
            expect(decodeURIComponent(app.fetchCalls[2])).not.toContain('pageToken=');
            expect(app.database.state).toHaveLength(0);
            expect(app.timers.size).toBe(1);

            app.runTimer();
            await app.flush();
            expect(app.fetchCalls).toHaveLength(4);
            expect(decodeURIComponent(app.fetchCalls[3])).toContain('pageToken=page-after-history');
            expect(app.database.state.map(entry => entry.name)).toEqual(['New listener']);
        } finally {
            app.dispose();
        }
    });

    test('keeps skipping YouTube history when the first successful response has no page token', async () => {
        const app = makeAppEnvironment('youtube');
        const chatResponses = [
            response({ items: [{ id: 'history-without-token', snippet: { textMessageDetails: { messageText: '166cm' } }, authorDetails: { displayName: 'History A', channelId: 'history-a' } }], pollingIntervalMillis: 1000 }),
            response({ items: [{ id: 'history-with-token', snippet: { textMessageDetails: { messageText: '168cm' } }, authorDetails: { displayName: 'History B', channelId: 'history-b' } }], nextPageToken: 'fresh-page', pollingIntervalMillis: 1000 }),
            response({ items: [{ id: 'new-comment', snippet: { textMessageDetails: { messageText: '180cm' } }, authorDetails: { displayName: 'New listener', channelId: 'new' } }], nextPageToken: 'next-page', pollingIntervalMillis: 1000 }),
        ];
        app.setFetchHandler(async url => url.includes('/videos?')
            ? response({ items: [{ liveStreamingDetails: { activeLiveChatId: 'chat-no-token' } }] })
            : chatResponses.shift() ?? response({ items: [], nextPageToken: 'next-page' }));
        try {
            await app.importApp();
            await app.flush();
            let oauthCallback: ((token: { access_token?: string; error?: string }) => void) | undefined;
            (app.fakeWindow as { google?: unknown }).google = { accounts: { oauth2: { initTokenClient: ({ callback }: { callback: typeof oauthCallback }) => { oauthCallback = callback; return { requestAccessToken: () => undefined }; } } } };
            const connect = app.element('#connect-youtube').fire('click');
            (app.getScript('google-identity-services') as (FakeElement & { onload?: () => void }) | undefined)?.onload?.();
            await connect;
            oauthCallback?.({ access_token: 'no-page-token' });
            await app.flush();
            expect(app.database.state).toHaveLength(0);

            app.runTimer();
            await app.flush();
            expect(app.database.state).toHaveLength(0);
            expect(decodeURIComponent(app.fetchCalls[2])).not.toContain('pageToken=');

            app.runTimer();
            await app.flush();
            expect(decodeURIComponent(app.fetchCalls[3])).toContain('pageToken=fresh-page');
            expect(app.database.state.map(entry => entry.name)).toEqual(['New listener']);
        } finally {
            app.dispose();
        }
    });

    test('asks for reconnection and stops polling when YouTube rejects authentication', async () => {
        const app = makeAppEnvironment('youtube');
        app.setFetchHandler(async url => url.includes('/videos?')
            ? response({ items: [{ liveStreamingDetails: { activeLiveChatId: 'chat-auth' } }] })
            : response({ error: { status: 'UNAUTHENTICATED', message: 'Unauthorized' } }, 401));
        try {
            await app.importApp();
            await app.flush();
            let oauthCallback: ((token: { access_token?: string; error?: string }) => void) | undefined;
            (app.fakeWindow as { google?: unknown }).google = { accounts: { oauth2: { initTokenClient: ({ callback }: { callback: typeof oauthCallback }) => { oauthCallback = callback; return { requestAccessToken: () => undefined }; } } } };
            const connect = app.element('#connect-youtube').fire('click');
            const sdkScript = app.getScript('google-identity-services') as (FakeElement & { onload?: () => void });
            sdkScript.onload?.();
            await connect;
            oauthCallback?.({ access_token: 'expired-token' });
            await app.flush();
            expect(app.fetchCalls).toHaveLength(2);
            expect(app.elements.get('#connection-status')?.textContent).toContain('接続ボタンから再認証');
            expect(app.timers.size).toBe(0);
        } finally {
            app.dispose();
        }
    });

    test('handles empty and non-JSON YouTube 401 responses without retrying', async () => {
        const verify401 = async (json: () => Promise<unknown>) => {
            const app = makeAppEnvironment('youtube');
            app.setFetchHandler(async url => url.includes('/videos?')
                ? response({ items: [{ liveStreamingDetails: { activeLiveChatId: 'chat-empty-401' } }] })
                : { ok: false, status: 401, json });
            try {
                await app.importApp();
                await app.flush();
                let oauthCallback: ((token: { access_token?: string; error?: string }) => void) | undefined;
                (app.fakeWindow as { google?: unknown }).google = { accounts: { oauth2: { initTokenClient: ({ callback }: { callback: typeof oauthCallback }) => { oauthCallback = callback; return { requestAccessToken: () => undefined }; } } } };
                const connect = app.element('#connect-youtube').fire('click');
                (app.getScript('google-identity-services') as (FakeElement & { onload?: () => void }) | undefined)?.onload?.();
                await connect;
                oauthCallback?.({ access_token: 'expired-token' });
                await app.flush();
                expect(app.element('#connection-status').textContent).toContain('接続ボタンから再認証');
                expect(app.timers.size).toBe(0);
            } finally {
                app.dispose();
            }
        };
        await verify401(async () => undefined);
        await verify401(async () => { throw new SyntaxError('invalid JSON'); });
    });

    test('does not render legacy records before IndexedDB confirms them in normal and overlay modes', async () => {
        const oldRecords = [
            { id: 'excluded-old', name: 'Excluded old', height: 180, createdAt: 1, included: false },
            { id: 'included-old', name: 'Included old', height: 170, createdAt: 2, included: true },
        ];
        const normal = makeAppEnvironment('manual', { legacyEntries: oldRecords });
        try {
            normal.database.delay = 40;
            await normal.importApp();
            expect(normal.element('#entry-count').textContent).toBe('0 人');
            expect(normal.element('#entry-list').innerHTML).not.toContain('Included old');
            await normal.flush(150);
            expect(normal.element('#entry-count').textContent).toBe('1 人');
            expect(normal.element('#entry-list').innerHTML).toContain('Included old');
            expect(normal.database.state.find(entry => entry.id === 'excluded-old')?.included).toBe(false);
        } finally {
            normal.dispose();
        }

        const overlay = makeAppEnvironment('manual', { legacyEntries: oldRecords, search: '?overlay' });
        try {
            overlay.database.state = [];
            overlay.database.hasState = true;
            overlay.database.delay = 40;
            await overlay.importApp();
            expect(overlay.element('#entry-count').textContent).toBe('0 人');
            expect(overlay.element('#entry-list').innerHTML).not.toContain('Included old');
            expect(overlay.doc.documentElement.classList.contains('overlay-root')).toBe(true);
            await overlay.flush(150);
            expect(overlay.element('#entry-count').textContent).toBe('0 人');
            expect(overlay.element('#remaining').textContent).toBe('42,195 m');
            expect(overlay.element('#entry-list').innerHTML).not.toContain('Included old');
        } finally {
            overlay.dispose();
        }

        const failed = makeAppEnvironment('manual', { legacyEntries: oldRecords });
        try {
            failed.database.failOpens = 1;
            await failed.importApp();
            await failed.flush();
            expect(failed.element('#entry-count').textContent).toBe('0 人');
            expect(failed.element('#remaining').textContent).toBe('42,195 m');
            expect(failed.element('#entry-list').innerHTML).not.toContain('Included old');
        } finally {
            failed.dispose();
        }
    });
});

function response(data: unknown, status = 200) {
    return { ok: status >= 200 && status < 300, status, json: async () => data };
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
    return { promise, resolve, reject };
}
