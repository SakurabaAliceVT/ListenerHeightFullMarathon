import { createEntryId, detectHeightFromComment, EntryStore, type StoredEntry as Entry } from './entry-store.js';
import { createScriptLoader } from './script-loader.js';
import { YoutubeAttemptGate } from './youtube-attempt.js';
type EntryResult = 'added' | 'duplicate-message' | 'duplicate-person';
type SourceSettings = { source: 'manual' | 'onecomme' | 'youtube'; onecommeHost: string; onecommePort: number; youtubeClientId: string; youtubeVideo: string };
type OneCommeSdk = {
    setup: (config: Record<string, unknown>) => void;
    ready: () => Promise<void>;
    connect: () => Promise<void>;
    subscribe: (subscriber: { action: string; callback: (response: unknown) => void }) => number;
    unsubscribe: (subscriberId: number) => void;
};
type GoogleOAuthError = { type: string; message?: string };
declare global {
    interface Window {
        OneSDK?: OneCommeSdk;
        google?: { accounts: { oauth2: { initTokenClient: (options: { client_id: string; scope: string; callback: (response: { access_token?: string; error?: string }) => void; error_callback?: (error: GoogleOAuthError) => void }) => { requestAccessToken: () => void } } } };
    }
}
export { detectHeightFromComment };

const KEY = 'listener-height-marathon.entries.v1';
const SYNC_KEY = 'listener-height-marathon.entries.sync.v1';
const MULTIPLIER_KEY = 'listener-height-marathon.multiplier.v1';
const SOURCE_KEY = 'listener-height-marathon.source.v1';
const BASE_GOAL_METERS = 42195;
const MIN_MULTIPLIER = 0.01;
const MAX_MULTIPLIER = 4;
const readEntries = (): Entry[] => {
    try {
        const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
        return Array.isArray(value) ? (value as Entry[]).filter(item => Number.isFinite(item.height)) : [];
    } catch {
        return [];
    }
};
let entries: Entry[] = [];
const entryStore = new EntryStore();
const loadScript = createScriptLoader(document);
let multiplier = readMultiplier();
const sourceSettings = readSourceSettings();
const seenCommentIds = new Set<string>();
const inFlightCommentIds = new Set<string>();
let youtubePollTimer = 0;
const youtubeAttempts = new YoutubeAttemptGate<SourceSettings>();
let oneCommeAttempt = 0;
let oneCommeSdk: OneCommeSdk | undefined;
let oneCommeSubscription: number | undefined;
let oneCommeSdkLoadQueue: Promise<void> = Promise.resolve();
const oneCommeSdkCache = new Map<string, OneCommeSdk>();
let latestEntryId: string | null = null;
const isIncluded = (entry: Entry) => entry.included !== false;
const total = () => entries.filter(isIncluded).reduce((sum, entry) => sum + entry.height, 0);
const yen = (n: number) => new Intl.NumberFormat('ja-JP').format(n);
const metersText = (meters: number) => `${new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 2 }).format(meters)} m`;
const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector);
function readMultiplier() {
    try {
        const saved = Number(localStorage.getItem(MULTIPLIER_KEY));
        return Number.isFinite(saved) && saved >= MIN_MULTIPLIER && saved <= MAX_MULTIPLIER ? saved : 1;
    } catch {
        return 1;
    }
}
function readSourceSettings(): SourceSettings {
    try {
        const saved = JSON.parse(localStorage.getItem(SOURCE_KEY) ?? '{}') as Partial<SourceSettings>;
        return {
            source: saved.source === 'onecomme' || saved.source === 'youtube' ? saved.source : 'manual',
            onecommeHost: saved.onecommeHost || 'localhost',
            onecommePort: Number(saved.onecommePort) || 11180,
            youtubeClientId: saved.youtubeClientId || '',
            youtubeVideo: saved.youtubeVideo || '',
        };
    } catch {
        return { source: 'manual', onecommeHost: 'localhost', onecommePort: 11180, youtubeClientId: '', youtubeVideo: '' };
    }
}
const entryChannel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('listener-height-marathon.entries');
const save = () => {
    render();
    let notified = false;
    try {
        entryChannel?.postMessage('updated');
        notified = Boolean(entryChannel);
    } catch {
        // The storage event below is the fallback notification path.
    }
    try {
        localStorage.setItem(SYNC_KEY, `${Date.now()}-${createEntryId()}`);
        notified = true;
    } catch {
        if (!notified) setConnectionStatus('保存は完了しましたが、他の画面へ更新を通知できませんでした');
    }
};
const refreshEntries = async () => {
    try {
        const latest = await entryStore.read(readEntries());
        entries = latest.entries;
        render();
    } catch (error) {
        setConnectionStatus(error instanceof Error ? error.message : '参加者データを読み込めません');
    }
};
entryChannel?.addEventListener('message', () => void refreshEntries());
void refreshEntries();

function render() {
    const meters = total() / 100;
    const goalMeters = BASE_GOAL_METERS * multiplier;
    const progress = Math.min((meters / goalMeters) * 100, 100);
    const value = $('#total-height');
    if (value) value.textContent = `${(meters / 1000).toFixed(2)} km`;
    const statGoal = $('#stat-goal');
    if (statGoal) statGoal.textContent = `/ ${new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 3 }).format(goalMeters / 1000)} km`;
    const count = $('#entry-count');
    if (count) count.textContent = `${yen(entries.filter(isIncluded).length)} 人`;
    const remaining = $('#remaining');
    if (remaining) remaining.textContent = metersText(Math.max(0, goalMeters - meters));
    const bar = $('#progress-bar');
    if (bar) bar.style.width = `${progress}%`;
    $('.track')?.style.setProperty('--progress', `${progress}%`);
    document.body.classList.toggle('is-finished', progress >= 100);
    renderLatestEntry();
    const percent = $('#progress-percent');
    if (percent) percent.textContent = `${progress.toFixed(1)}%`;
    const goalLabel = $('#goal-distance');
    if (goalLabel) goalLabel.textContent = metersText(goalMeters);
    const multiplierInput = $('#multiplier') as HTMLInputElement | null;
    if (multiplierInput && document.activeElement !== multiplierInput) multiplierInput.value = multiplier.toFixed(2);
    const list = $('#entry-list');
    if (list) {
        list.innerHTML = entries.slice().reverse().map(entry => `<li class="${isIncluded(entry) ? '' : 'excluded'}"><span>${escapeHtml(entry.name)}${entry.source === 'comment' ? '<small>コメント</small>' : ''}</span><b>${entry.height} cm</b><button class="entry-toggle" type="button" data-entry-id="${escapeHtml(entry.id)}" data-action="${isIncluded(entry) ? 'exclude' : 'include'}">${isIncluded(entry) ? '除外' : '戻す'}</button></li>`).join('') || '<li class="empty">まだ参加者はいません</li>';
    }
}
function renderLatestEntry() {
    const latest = entries.filter(isIncluded).at(-1);
    const chip = $('#latest-entry');
    if (!chip) return;
    chip.hidden = !latest;
    const name = $('#latest-name');
    if (name) name.textContent = latest?.name ?? '';
    const height = $('#latest-height');
    if (height) height.textContent = latest ? `+${latest.height} cm` : '';
    const id = latest?.id ?? '';
    if (latest && latestEntryId !== null && latestEntryId !== id) {
        chip.classList.remove('is-new');
        void chip.offsetWidth;
        chip.classList.add('is-new');
    }
    latestEntryId = id;
}
function escapeHtml(value: string) {
    return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char);
}
function normalizeName(name: string) {
    return name.normalize('NFKC').toLocaleLowerCase().replace(/[\s\u3000]+/g, '');
}
async function addEntry(name: string, height: number, externalId?: string, sourcePersonId?: string, detectedComment = false): Promise<EntryResult> {
    if (externalId && (seenCommentIds.has(externalId) || inFlightCommentIds.has(externalId))) return 'duplicate-message';
    if (externalId) inFlightCommentIds.add(externalId);
    try {
        const normalizedName = normalizeName(name);
        const identityKeys = [
            ...(sourcePersonId ? [`account:${sourcePersonId}`] : []),
            ...(normalizedName ? [`name:${normalizedName}`] : []),
        ];
        if (!identityKeys.length) identityKeys.push(`anonymous:${createEntryId()}`);
        const committed = await entryStore.update(current => {
            if (externalId && current.some(entry => entry.id === externalId)) return { entries: current, result: 'duplicate-message' as const };
            const existingKeys = new Set(current.flatMap(entry => entry.identityKeys ?? (normalizeName(entry.name) ? [`name:${normalizeName(entry.name)}`] : [])));
            if (identityKeys.some(key => existingKeys.has(key))) return { entries: current, result: 'duplicate-person' as const };
            return {
                entries: [...current, { id: externalId ?? createEntryId(), name: name.trim() || '匿名ランナー', height, createdAt: Date.now(), identityKeys, source: detectedComment ? 'comment' : 'manual', included: true }],
                result: 'added' as const,
            };
        }, readEntries());
        entries = committed.entries;
        if (externalId) seenCommentIds.add(externalId);
        save();
        return committed.result ?? 'added';
    } finally {
        if (externalId) inFlightCommentIds.delete(externalId);
    }
}

window.addEventListener('storage', event => {
    if (event.key === SYNC_KEY) {
        void refreshEntries();
    } else if (event.key === MULTIPLIER_KEY) {
        multiplier = readMultiplier();
        render();
    }
});

$('#multiplier')?.addEventListener('input', event => {
    const input = event.currentTarget as HTMLInputElement;
    const value = Number(input.value);
    if (!Number.isFinite(value) || value < MIN_MULTIPLIER || value > MAX_MULTIPLIER) return;
    multiplier = Math.round(value * 100) / 100;
    try {
        localStorage.setItem(MULTIPLIER_KEY, multiplier.toFixed(2));
    } catch {
        // The in-memory multiplier still applies for this page session.
    }
    render();
});

const form = $('#height-form') as HTMLFormElement | null;
form?.addEventListener('submit', async event => {
    event.preventDefault();
    const name = ($('#runner-name') as HTMLInputElement).value;
    const height = Number(($('#runner-height') as HTMLInputElement).value);
    if (!Number.isFinite(height) || height < 50 || height > 250) return;
    const message = $('#manual-result');
    let result: EntryResult;
    try {
        result = await addEntry(name, height);
    } catch (error) {
        if (message) message.textContent = `記録を保存できませんでした: ${error instanceof Error ? error.message : '保存エラー'}`;
        return;
    }
    if (message) message.textContent = result === 'duplicate-person' ? 'この名前はすでに記録されています。' : '';
    if (result !== 'added') return;
    form.reset();
    ($('#runner-name') as HTMLInputElement).focus();
});

const commentForm = $('#comment-form') as HTMLFormElement | null;
window.addEventListener('listener-height-comment', event => {
    const detail = (event as CustomEvent<{ name?: string; message: string }>).detail;
    if (!detail || typeof detail.message !== 'string') return;
    const height = detectHeightFromComment(detail.message);
    if (height === null) return;
    void addEntry(detail.name ?? '', height, undefined, detail.name ? normalizeName(detail.name) : undefined, true)
        .catch(error => showCommentSaveError(error));
});

function setConnectionStatus(message: string, connected = false) {
    const status = $('#connection-status');
    if (status) {
        status.textContent = message;
        status.classList.toggle('is-connected', connected);
        status.classList.toggle('is-error', !connected && message !== '未接続');
    }
    const headerStatus = $('#source-status');
    if (headerStatus) headerStatus.textContent = connected ? `● ${message}` : sourceSettings.source === 'manual' ? '手動入力' : message;
}

function showCommentSaveError(error: unknown) {
    setConnectionStatus(`コメントを保存できませんでした: ${error instanceof Error ? error.message : '保存エラー'}`);
    const result = $('#comment-result');
    if (result) result.textContent = 'コメントを保存できませんでした。再度お試しください。';
}

function persistSourceSettings() {
    try {
        localStorage.setItem(SOURCE_KEY, JSON.stringify(sourceSettings));
    } catch {
        // Keep the current settings in memory when browser storage is unavailable.
    }
    renderSourceSettings();
}

function renderSourceSettings() {
    const oneCommeSettings = $('#onecomme-settings');
    const youtubeSettings = $('#youtube-settings');
    if (oneCommeSettings) oneCommeSettings.hidden = sourceSettings.source !== 'onecomme';
    if (youtubeSettings) youtubeSettings.hidden = sourceSettings.source !== 'youtube';
    setConnectionStatus('未接続');
}

function removeOneCommeSubscription() {
    if (oneCommeSdk && oneCommeSubscription !== undefined) {
        try {
            oneCommeSdk.unsubscribe(oneCommeSubscription);
        } catch {
            // A failed unsubscribe must not turn an already-invalid callback active again.
        }
    }
    oneCommeSubscription = undefined;
}

async function consumeComment(name: string, message: string, id: string, sourcePersonId?: string): Promise<boolean> {
    const height = detectHeightFromComment(message);
    if (height === null) return true;
    try {
        await addEntry(name, height, id, sourcePersonId, true);
        return true;
    } catch {
        return false;
    }
}

async function consumeOneCommePayload(payload: unknown, isCurrent: () => boolean) {
    if (!isCurrent()) return;
    if (Array.isArray(payload)) {
        await Promise.all(payload.map(item => consumeOneCommePayload(item, isCurrent)));
        return;
    }
    if (!payload || typeof payload !== 'object') return;
    const item = payload as Record<string, unknown>;
    if (Array.isArray(item.comments)) await Promise.all(item.comments.map(comment => consumeOneCommePayload(comment, isCurrent)));
    const data = item.data && typeof item.data === 'object' ? (item.data as Record<string, unknown>) : item;
    if (typeof data.comment === 'string') {
        const name = typeof data.displayName === 'string' ? data.displayName : typeof data.name === 'string' ? data.name : '';
        const id = typeof data.id === 'string' ? `onecomme:${data.id}` : `onecomme:${createEntryId()}`;
        const userId = typeof data.userId === 'string' ? `onecomme-user:${data.userId}` : undefined;
        const saved = await consumeComment(name, data.comment, id, userId);
        if (!saved && isCurrent()) showCommentSaveError(new Error('保存エラー'));
    }
}

function loadOneCommeSdk(url: string) {
    const cached = oneCommeSdkCache.get(url);
    if (cached) return Promise.resolve(cached);
    const loading = oneCommeSdkLoadQueue.then(async () => {
        const existing = oneCommeSdkCache.get(url);
        if (existing) return existing;
        await loadScript(url, 'onecomme-sdk');
        const sdk = window.OneSDK;
        if (!sdk) throw new Error('わんコメSDKが見つかりません');
        oneCommeSdkCache.set(url, sdk);
        return sdk;
    });
    oneCommeSdkLoadQueue = loading.then(() => undefined, () => undefined);
    return loading;
}

function youtubeFallbackId(pageToken: string, author: string, publishedAt: string, message: string) {
    const identity = JSON.stringify([pageToken, author, publishedAt, message]);
    let first = 2166136261;
    let second = 2246822519;
    for (let index = 0; index < identity.length; index++) {
        const code = identity.charCodeAt(index);
        first = Math.imul(first ^ code, 16777619);
        second = Math.imul(second ^ code, 3266489917);
    }
    return `youtube:fallback:${(first >>> 0).toString(16)}${(second >>> 0).toString(16)}`;
}

$('#source-mode')?.addEventListener('change', event => {
    sourceSettings.source = (event.currentTarget as HTMLSelectElement).value as SourceSettings['source'];
    youtubeAttempts.invalidate();
    oneCommeAttempt++;
    removeOneCommeSubscription();
    window.clearTimeout(youtubePollTimer);
    persistSourceSettings();
});
const sourceModeSelect = $('#source-mode') as HTMLSelectElement | null;
if (sourceModeSelect) sourceModeSelect.value = sourceSettings.source;
const oneCommeHostInput = $('#onecomme-host') as HTMLInputElement | null;
const oneCommePortInput = $('#onecomme-port') as HTMLInputElement | null;
const youtubeClientInput = $('#youtube-client-id') as HTMLInputElement | null;
const youtubeVideoInput = $('#youtube-video') as HTMLInputElement | null;
if (oneCommeHostInput) oneCommeHostInput.value = sourceSettings.onecommeHost;
if (oneCommePortInput) oneCommePortInput.value = String(sourceSettings.onecommePort);
if (youtubeClientInput) youtubeClientInput.value = sourceSettings.youtubeClientId;
if (youtubeVideoInput) youtubeVideoInput.value = sourceSettings.youtubeVideo;
renderSourceSettings();

$('#connect-onecomme')?.addEventListener('click', async () => {
    sourceSettings.onecommeHost = oneCommeHostInput?.value.trim() || 'localhost';
    sourceSettings.onecommePort = Number(oneCommePortInput?.value) || 11180;
    const settings = { host: sourceSettings.onecommeHost, port: sourceSettings.onecommePort };
    const attempt = ++oneCommeAttempt;
    removeOneCommeSubscription();
    persistSourceSettings();
    setConnectionStatus('接続中…');
    try {
        const sdk = await loadOneCommeSdk(`http://${settings.host}:${settings.port}/templates/preset/__origin/js/onesdk.js`);
        if (attempt !== oneCommeAttempt || sourceSettings.source !== 'onecomme') return;
        sdk.setup({ protocol: 'ws', host: settings.host, port: settings.port, mode: 'diff', permissions: ['comments'] });
        await sdk.ready();
        if (attempt !== oneCommeAttempt || sourceSettings.source !== 'onecomme') return;
        await sdk.connect();
        if (attempt !== oneCommeAttempt || sourceSettings.source !== 'onecomme') return;
        oneCommeSdk = sdk;
        oneCommeSubscription = sdk.subscribe({
            action: 'comments',
            callback: payload => {
                const isCurrent = () => attempt === oneCommeAttempt && sourceSettings.source === 'onecomme' && sdk === oneCommeSdk;
                if (isCurrent()) void consumeOneCommePayload(payload, isCurrent);
            },
        });
        setConnectionStatus('わんコメ接続中', true);
    } catch (error) {
        if (attempt === oneCommeAttempt) setConnectionStatus(error instanceof Error ? error.message : 'わんコメに接続できません');
    }
});

function extractYoutubeVideoId(value: string) {
    const trimmed = value.trim();
    if (/^[\w-]{11}$/.test(trimmed)) return trimmed;
    try {
        const url = new URL(trimmed);
        if (url.hostname === 'youtu.be') return url.pathname.slice(1).split('/')[0];
        return url.searchParams.get('v') || url.pathname.match(/\/(?:live|embed|shorts)\/([\w-]{11})/)?.[1] || '';
    } catch {
        return '';
    }
}

async function startYoutubeChat(accessToken: string, attempt: ReturnType<typeof youtubeAttempts.begin>) {
    if (!youtubeAttempts.isCurrent(attempt.id) || sourceSettings.source !== 'youtube') return;
    const videoId = extractYoutubeVideoId(attempt.settings.youtubeVideo);
    if (!videoId) throw new Error('YouTubeの配信URLまたは動画IDを確認してください');
    const videoResponse = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=liveStreamingDetails&id=${encodeURIComponent(videoId)}`, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (!youtubeAttempts.isCurrent(attempt.id)) return;
    const videoData = await videoResponse.json() as { error?: { message?: string }; items?: Array<{ liveStreamingDetails?: { activeLiveChatId?: string } }> };
    if (!youtubeAttempts.isCurrent(attempt.id)) return;
    if (!videoResponse.ok) throw new Error(videoData.error?.message || 'YouTube配信情報を取得できません');
    const liveChatId = videoData.items?.[0]?.liveStreamingDetails?.activeLiveChatId;
    if (!liveChatId) throw new Error('配信中のライブチャットが見つかりません');
    setConnectionStatus('YouTube接続中', true);
    await pollYoutubeChat(liveChatId, '', true, attempt, accessToken);
}

async function pollYoutubeChat(liveChatId: string, pageToken: string, isFirstPoll: boolean, attempt: ReturnType<typeof youtubeAttempts.begin>, accessToken: string) {
    if (!accessToken || sourceSettings.source !== 'youtube' || !youtubeAttempts.isCurrent(attempt.id)) return;
    const params = new URLSearchParams({ liveChatId, part: 'id,snippet,authorDetails', maxResults: '200' });
    if (pageToken) params.set('pageToken', pageToken);
    const retryDelay = 5000;
    let nextPageToken = pageToken;
    let nextDelay: number;
    let nextIsFirstPoll = isFirstPoll;
    let pageSaved = true;
    try {
        const response = await fetch(`https://www.googleapis.com/youtube/v3/liveChat/messages?${params}`, { headers: { Authorization: `Bearer ${accessToken}` } });
        if (!youtubeAttempts.isCurrent(attempt.id)) return;
        if (response.status === 401) {
            setConnectionStatus('YouTube認証の有効期限が切れました。接続ボタンから再認証してください');
            return;
        }
        const data = await response.json() as { error?: { code?: number; status?: string; message?: string; errors?: Array<{ reason?: string }> }; items?: Array<{ id?: string; snippet?: { publishedAt?: string; textMessageDetails?: { messageText?: string } }; authorDetails?: { displayName?: string; channelId?: string; authorChannelId?: { value?: string } } }>; nextPageToken?: string; pollingIntervalMillis?: number };
        if (!youtubeAttempts.isCurrent(attempt.id)) return;
        if (!response.ok) {
            const needsReauthentication = response.status === 401
                || data.error?.status === 'UNAUTHENTICATED'
                || data.error?.errors?.some(error => error.reason === 'authError' || error.reason === 'invalidCredentials');
            if (needsReauthentication) {
                setConnectionStatus('YouTube認証の有効期限が切れました。接続ボタンから再認証してください');
                return;
            }
            const reasons = data.error?.errors?.map(error => error.reason) ?? [];
            if (reasons.includes('liveChatEnded')) {
                setConnectionStatus(data.error?.message || 'YouTubeライブチャットは終了しました');
                return;
            }
            const rateLimited = response.status === 403 && reasons.some(reason => reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded');
            const error = new Error(data.error?.message || 'YouTubeコメントを取得できません') as Error & { permanent?: boolean; retryDelay?: number };
            error.permanent = !rateLimited && response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429;
            if (rateLimited) error.retryDelay = 30000;
            throw error;
        }
        nextDelay = Math.max(1000, data.pollingIntervalMillis ?? retryDelay);
        if (isFirstPoll) {
            if (data.nextPageToken) {
                nextPageToken = data.nextPageToken;
                nextIsFirstPoll = false;
            }
        } else {
            const saves = await Promise.all((data.items ?? []).map(item => {
                const message = item.snippet?.textMessageDetails?.messageText;
                if (!message) return true;
                const author = item.authorDetails?.channelId ?? item.authorDetails?.authorChannelId?.value ?? item.authorDetails?.displayName ?? '';
                const id = item.id ? `youtube:${item.id}` : youtubeFallbackId(pageToken, author, item.snippet?.publishedAt ?? '', message);
                return consumeComment(item.authorDetails?.displayName ?? '', message, id, author ? `youtube-user:${author}` : undefined);
            }));
            if (!youtubeAttempts.isCurrent(attempt.id)) return;
            pageSaved = saves.every(Boolean);
            if (!pageSaved) showCommentSaveError(new Error('YouTubeコメントを保存できませんでした'));
            nextPageToken = pageSaved ? data.nextPageToken ?? pageToken : pageToken;
        }
        if (pageSaved) setConnectionStatus('YouTube接続中', true);
    } catch (error) {
        if (!youtubeAttempts.isCurrent(attempt.id)) return;
        if (error instanceof Error && 'permanent' in error && error.permanent) {
            setConnectionStatus(error.message);
            return;
        }
        const retryIn = error instanceof Error && 'retryDelay' in error && typeof error.retryDelay === 'number' ? error.retryDelay : retryDelay;
        nextDelay = retryIn;
        setConnectionStatus(`YouTubeコメントの通信に失敗しました。${Math.ceil(retryIn / 1000)}秒後に再試行します: ${error instanceof Error ? error.message : '通信エラー'}`);
        nextPageToken = pageToken;
    }
    if (!youtubeAttempts.isCurrent(attempt.id) || sourceSettings.source !== 'youtube') return;
    youtubePollTimer = window.setTimeout(() => void pollYoutubeChat(liveChatId, nextPageToken, nextIsFirstPoll, attempt, accessToken), nextDelay);
}

$('#connect-youtube')?.addEventListener('click', async () => {
    window.clearTimeout(youtubePollTimer);
    sourceSettings.youtubeClientId = youtubeClientInput?.value.trim() ?? '';
    sourceSettings.youtubeVideo = youtubeVideoInput?.value.trim() ?? '';
    const attempt = youtubeAttempts.begin(sourceSettings);
    persistSourceSettings();
    if (!attempt.settings.youtubeClientId || !attempt.settings.youtubeVideo) {
        setConnectionStatus('OAuthクライアントIDと配信URLを入力してください');
        return;
    }
    setConnectionStatus('Google認証を準備中…');
    try {
        await loadScript('https://accounts.google.com/gsi/client', 'google-identity-services');
        if (!youtubeAttempts.isCurrent(attempt.id) || sourceSettings.source !== 'youtube') return;
        const oauth = window.google?.accounts.oauth2;
        if (!oauth) throw new Error('Google認証ライブラリを読み込めません');
        const tokenClient = oauth.initTokenClient({
            client_id: attempt.settings.youtubeClientId,
            scope: 'https://www.googleapis.com/auth/youtube.readonly',
            callback: response => {
                if (!youtubeAttempts.isCurrent(attempt.id) || sourceSettings.source !== 'youtube') return;
                if (response.error || !response.access_token) {
                    setConnectionStatus('Google認証に失敗しました');
                    return;
                }
                void startYoutubeChat(response.access_token, attempt).catch(error => {
                    if (youtubeAttempts.isCurrent(attempt.id)) setConnectionStatus(error instanceof Error ? error.message : 'YouTube接続に失敗しました');
                });
            },
            error_callback: error => {
                if (!youtubeAttempts.isCurrent(attempt.id) || sourceSettings.source !== 'youtube') return;
                const message = error.type === 'popup_closed'
                    ? 'Google認証をキャンセルしました。接続ボタンから再試行してください'
                    : error.type === 'popup_failed_to_open'
                        ? 'Google認証ポップアップを開けませんでした。ブラウザーの設定を確認して再試行してください'
                        : `Google認証を開始できませんでした（${error.type}）。接続ボタンから再試行してください`;
                setConnectionStatus(message);
            },
        });
        tokenClient.requestAccessToken();
    } catch (error) {
        if (youtubeAttempts.isCurrent(attempt.id)) setConnectionStatus(error instanceof Error ? error.message : 'YouTubeに接続できません');
    }
});

commentForm?.addEventListener('submit', async event => {
    event.preventDefault();
    const name = ($('#comment-name') as HTMLInputElement).value;
    const comment = ($('#comment-text') as HTMLInputElement).value;
    const height = detectHeightFromComment(comment);
    const result = $('#comment-result');
    if (height === null) {
        if (result) result.textContent = '「170.5cm」のような3桁の身長＋cmが見つかりませんでした。';
        return;
    }
    let added: EntryResult;
    try {
        added = await addEntry(name, height, undefined, name ? normalizeName(name) : undefined, true);
    } catch (error) {
        if (result) result.textContent = `記録を保存できませんでした: ${error instanceof Error ? error.message : '保存エラー'}`;
        return;
    }
    if (result) result.textContent = added === 'added'
        ? `${name.trim() || '匿名ランナー'}さんのコメントから ${height} cm を記録しました。`
        : 'このリスナーはすでに記録されています。';
    if (added !== 'added') return;
    commentForm.reset();
});

const participantForm = $('#participant-form') as HTMLFormElement | null;
participantForm?.addEventListener('submit', async event => {
    event.preventDefault();
    const name = ($('#participant-name') as HTMLInputElement).value;
    const height = Number(($('#participant-height') as HTMLInputElement).value);
    if (!Number.isFinite(height) || height < 50 || height > 250) return;
    try {
        await addEntry(name, height);
        participantForm.reset();
        const confirmation = $('#submit-confirmation');
        if (confirmation) confirmation.textContent = '参加ありがとう！身長を記録しました。';
    } catch {
        const confirmation = $('#submit-confirmation');
        if (confirmation) confirmation.textContent = '記録を保存できませんでした。入力内容を確認して再度お試しください。';
    }
});

$('#clear-button')?.addEventListener('click', async () => {
    try {
        const committed = await entryStore.update(() => [], readEntries());
        entries = committed.entries;
        save();
    } catch (error) {
        setConnectionStatus(`リセットを保存できませんでした: ${error instanceof Error ? error.message : '保存エラー'}`);
    }
});

$('#entry-list')?.addEventListener('click', async event => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('.entry-toggle');
    if (!button) return;
    const action = button.dataset.action;
    if (action !== 'exclude' && action !== 'include') return;
    try {
        const committed = await entryStore.update(current => {
            const found = current.some(entry => entry.id === button.dataset.entryId);
            if (!found) return { entries: current, result: false };
            return {
                entries: current.map(entry => entry.id === button.dataset.entryId ? { ...entry, included: action === 'include' } : entry),
                result: true,
            };
        }, readEntries());
        entries = committed.entries;
        save();
        if (!committed.result) setConnectionStatus('対象の記録はすでに削除されています');
    } catch (error) {
        setConnectionStatus(`参加者の状態を保存できませんでした: ${error instanceof Error ? error.message : '保存エラー'}`);
    }
});

$('#copy-url')?.addEventListener('click', async () => {
    const input = $('#participant-url') as HTMLInputElement | null;
    if (!input) return;
    await navigator.clipboard.writeText(input.value);
    const button = $('#copy-url');
    if (button) {
        button.textContent = 'コピーしました';
        window.setTimeout(() => (button.textContent = 'コピー'), 1500);
    }
});

const urlField = $('#participant-url') as HTMLInputElement | null;
if (urlField) urlField.value = `${location.href.replace(/(?:index\.html)?(?:\?.*)?$/, '')}submit.html`;

const settingsToggle = $('#overlay-settings-toggle');
settingsToggle?.addEventListener('click', () => {
    const open = document.body.classList.toggle('overlay-settings-open');
    settingsToggle.setAttribute('aria-expanded', String(open));
    settingsToggle.setAttribute('aria-label', open ? '設定を閉じる' : '設定を開く');
    settingsToggle.textContent = open ? '✕' : '⚙';
});

if (new URLSearchParams(location.search).has('overlay')) {
    document.documentElement.classList.add('overlay-root');
    document.body.classList.add('overlay-mode');
}
render();
