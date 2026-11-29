type Entry = { id: string; name: string; height: number; createdAt: number; identityKeys?: string[]; source?: 'manual' | 'comment'; included?: boolean };
type SourceSettings = { source: 'manual' | 'onecomme' | 'youtube'; onecommeHost: string; onecommePort: number; youtubeClientId: string; youtubeVideo: string };
type OneCommeSdk = {
    setup: (config: Record<string, unknown>) => void;
    ready: () => Promise<void>;
    connect: () => Promise<void>;
    subscribe: (subscriber: { action: string; callback: (response: unknown) => void }) => number;
};
declare global {
    interface Window {
        OneSDK?: OneCommeSdk;
        google?: { accounts: { oauth2: { initTokenClient: (options: { client_id: string; scope: string; callback: (response: { access_token?: string; error?: string }) => void }) => { requestAccessToken: () => void } } } };
    }
}
export function detectHeightFromComment(comment: string): number | null {
    const normalized = comment
        .replace(/[\uFF01-\uFF5E]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
        .replace(/\u3000/g, ' ');
    const match = normalized.match(/(?:^|[^\d])(\d{3}(?:\.\d{1,})?)\s*cm(?![a-z])/i);
    if (!match) return null;
    const height = Number(match[1]);
    return height >= 50 && height <= 250 ? height : null;
}

const KEY = 'listener-height-marathon.entries.v1';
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
let entries = readEntries();
let multiplier = readMultiplier();
let sourceSettings = readSourceSettings();
const seenCommentIds = new Set<string>();
let youtubeAccessToken = '';
let youtubePageToken = '';
let youtubePollTimer = 0;
let youtubeFirstPoll = true;
let latestEntryId: string | null = null;
const isIncluded = (entry: Entry) => entry.included !== false;
const total = () => entries.filter(isIncluded).reduce((sum, entry) => sum + entry.height, 0);
const yen = (n: number) => new Intl.NumberFormat('ja-JP').format(n);
const metersText = (meters: number) => `${new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 2 }).format(meters)} m`;
const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector);
function readMultiplier() {
    const saved = Number(localStorage.getItem(MULTIPLIER_KEY));
    return Number.isFinite(saved) && saved >= MIN_MULTIPLIER && saved <= MAX_MULTIPLIER ? saved : 1;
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
const save = () => {
    localStorage.setItem(KEY, JSON.stringify(entries));
    render();
};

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
        list.innerHTML = entries.slice().reverse().map(entry => `<li class="${isIncluded(entry) ? '' : 'excluded'}"><span>${escapeHtml(entry.name)}${entry.source === 'comment' ? '<small>コメント</small>' : ''}</span><b>${entry.height} cm</b><button class="entry-toggle" type="button" data-entry-id="${escapeHtml(entry.id)}">${isIncluded(entry) ? '除外' : '戻す'}</button></li>`).join('') || '<li class="empty">まだ参加者はいません</li>';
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
type AddEntryResult = 'added' | 'duplicate-message' | 'duplicate-person';
function normalizeName(name: string) {
    return name.normalize('NFKC').toLocaleLowerCase().replace(/[\s\u3000]+/g, '');
}
function addEntry(name: string, height: number, externalId?: string, sourcePersonId?: string, detectedComment = false): AddEntryResult {
    if (externalId && seenCommentIds.has(externalId)) return 'duplicate-message';
    if (externalId) seenCommentIds.add(externalId);
    const normalizedName = normalizeName(name);
    const identityKeys = [
        ...(sourcePersonId ? [`account:${sourcePersonId}`] : []),
        ...(normalizedName ? [`name:${normalizedName}`] : []),
    ];
    const existingKeys = new Set(entries.flatMap(entry => entry.identityKeys ?? (normalizeName(entry.name) ? [`name:${normalizeName(entry.name)}`] : [])));
    if (identityKeys.some(key => existingKeys.has(key))) return 'duplicate-person';
    if (!identityKeys.length) identityKeys.push(`anonymous:${crypto.randomUUID()}`);
    entries.push({ id: externalId ?? crypto.randomUUID(), name: name.trim() || '匿名ランナー', height, createdAt: Date.now(), identityKeys, source: detectedComment ? 'comment' : 'manual', included: true });
    save();
    return 'added';
}

window.addEventListener('storage', event => {
    if (event.key === KEY || event.key === MULTIPLIER_KEY) {
        entries = readEntries();
        multiplier = readMultiplier();
        render();
    }
});

$('#multiplier')?.addEventListener('input', event => {
    const input = event.currentTarget as HTMLInputElement;
    const value = Number(input.value);
    if (!Number.isFinite(value) || value < MIN_MULTIPLIER || value > MAX_MULTIPLIER) return;
    multiplier = Math.round(value * 100) / 100;
    localStorage.setItem(MULTIPLIER_KEY, multiplier.toFixed(2));
    render();
});

const form = $('#height-form') as HTMLFormElement | null;
form?.addEventListener('submit', event => {
    event.preventDefault();
    const name = ($('#runner-name') as HTMLInputElement).value;
    const height = Number(($('#runner-height') as HTMLInputElement).value);
    if (!Number.isFinite(height) || height < 50 || height > 250) return;
    const result = addEntry(name, height);
    const message = $('#manual-result');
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
    addEntry(detail.name ?? '', height, undefined, detail.name ? normalizeName(detail.name) : undefined, true);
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

function persistSourceSettings() {
    localStorage.setItem(SOURCE_KEY, JSON.stringify(sourceSettings));
    const oneCommeSettings = $('#onecomme-settings');
    const youtubeSettings = $('#youtube-settings');
    if (oneCommeSettings) oneCommeSettings.hidden = sourceSettings.source !== 'onecomme';
    if (youtubeSettings) youtubeSettings.hidden = sourceSettings.source !== 'youtube';
    setConnectionStatus('未接続');
}

function loadScript(src: string, id: string) {
    return new Promise<void>((resolve, reject) => {
        const existing = document.getElementById(id) as HTMLScriptElement | null;
        if (existing?.dataset.loaded === 'true') return resolve();
        const script = existing ?? document.createElement('script');
        script.id = id;
        script.src = src;
        script.async = true;
        script.onload = () => {
            script.dataset.loaded = 'true';
            resolve();
        };
        script.onerror = () => reject(new Error(`スクリプトを読み込めません: ${src}`));
        if (!existing) document.head.append(script);
    });
}

function consumeComment(name: string, message: string, id: string, sourcePersonId?: string) {
    const height = detectHeightFromComment(message);
    if (height !== null) addEntry(name, height, id, sourcePersonId, true);
}

function consumeOneCommePayload(payload: unknown) {
    if (sourceSettings.source !== 'onecomme') return;
    if (Array.isArray(payload)) {
        payload.forEach(consumeOneCommePayload);
        return;
    }
    if (!payload || typeof payload !== 'object') return;
    const item = payload as Record<string, unknown>;
    if (Array.isArray(item.comments)) item.comments.forEach(consumeOneCommePayload);
    const data = item.data && typeof item.data === 'object' ? (item.data as Record<string, unknown>) : item;
    if (typeof data.comment === 'string') {
        const name = typeof data.displayName === 'string' ? data.displayName : typeof data.name === 'string' ? data.name : '';
        const id = typeof data.id === 'string' ? `onecomme:${data.id}` : `onecomme:${crypto.randomUUID()}`;
        const userId = typeof data.userId === 'string' ? `onecomme-user:${data.userId}` : undefined;
        consumeComment(name, data.comment, id, userId);
    }
}

$('#source-mode')?.addEventListener('change', event => {
    sourceSettings.source = (event.currentTarget as HTMLSelectElement).value as SourceSettings['source'];
    window.clearTimeout(youtubePollTimer);
    youtubeAccessToken = '';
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
persistSourceSettings();

$('#connect-onecomme')?.addEventListener('click', async () => {
    sourceSettings.onecommeHost = oneCommeHostInput?.value.trim() || 'localhost';
    sourceSettings.onecommePort = Number(oneCommePortInput?.value) || 11180;
    persistSourceSettings();
    setConnectionStatus('接続中…');
    try {
        await loadScript(`http://${sourceSettings.onecommeHost}:${sourceSettings.onecommePort}/templates/preset/__origin/js/onesdk.js`, 'onecomme-sdk');
        const sdk = window.OneSDK;
        if (!sdk) throw new Error('わんコメSDKが見つかりません');
        sdk.setup({ protocol: 'ws', host: sourceSettings.onecommeHost, port: sourceSettings.onecommePort, mode: 'diff', permissions: ['comments'] });
        await sdk.ready();
        await sdk.connect();
        sdk.subscribe({ action: 'comments', callback: consumeOneCommePayload });
        setConnectionStatus('わんコメ接続中', true);
    } catch (error) {
        setConnectionStatus(error instanceof Error ? error.message : 'わんコメに接続できません');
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

async function startYoutubeChat(accessToken: string) {
    youtubeAccessToken = accessToken;
    const videoId = extractYoutubeVideoId(sourceSettings.youtubeVideo);
    if (!videoId) throw new Error('YouTubeの配信URLまたは動画IDを確認してください');
    const videoResponse = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=liveStreamingDetails&id=${encodeURIComponent(videoId)}`, { headers: { Authorization: `Bearer ${accessToken}` } });
    const videoData = await videoResponse.json() as { error?: { message?: string }; items?: Array<{ liveStreamingDetails?: { activeLiveChatId?: string } }> };
    if (!videoResponse.ok) throw new Error(videoData.error?.message || 'YouTube配信情報を取得できません');
    const liveChatId = videoData.items?.[0]?.liveStreamingDetails?.activeLiveChatId;
    if (!liveChatId) throw new Error('配信中のライブチャットが見つかりません');
    youtubePageToken = '';
    youtubeFirstPoll = true;
    setConnectionStatus('YouTube接続中', true);
    await pollYoutubeChat(liveChatId);
}

async function pollYoutubeChat(liveChatId: string) {
    if (!youtubeAccessToken || sourceSettings.source !== 'youtube') return;
    const params = new URLSearchParams({ liveChatId, part: 'snippet,authorDetails', maxResults: '200' });
    if (youtubePageToken) params.set('pageToken', youtubePageToken);
    try {
        const response = await fetch(`https://www.googleapis.com/youtube/v3/liveChat/messages?${params}`, { headers: { Authorization: `Bearer ${youtubeAccessToken}` } });
        const data = await response.json() as { error?: { message?: string }; items?: Array<{ id: string; snippet?: { textMessageDetails?: { messageText?: string } }; authorDetails?: { displayName?: string; channelId?: string; authorChannelId?: { value?: string } } }>; nextPageToken?: string; pollingIntervalMillis?: number };
        if (!response.ok) throw new Error(data.error?.message || 'YouTubeコメントを取得できません');
        if (!youtubeFirstPoll) {
            data.items?.forEach(item => {
                const message = item.snippet?.textMessageDetails?.messageText;
                if (message) consumeComment(item.authorDetails?.displayName ?? '', message, `youtube:${item.id}`, item.authorDetails?.channelId ?? item.authorDetails?.authorChannelId?.value);
            });
        }
        youtubeFirstPoll = false;
        youtubePageToken = data.nextPageToken ?? youtubePageToken;
        setConnectionStatus('YouTube接続中', true);
        youtubePollTimer = window.setTimeout(() => void pollYoutubeChat(liveChatId), Math.max(1000, data.pollingIntervalMillis ?? 5000));
    } catch (error) {
        setConnectionStatus(error instanceof Error ? error.message : 'YouTubeコメントを取得できません');
    }
}

$('#connect-youtube')?.addEventListener('click', async () => {
    sourceSettings.youtubeClientId = youtubeClientInput?.value.trim() ?? '';
    sourceSettings.youtubeVideo = youtubeVideoInput?.value.trim() ?? '';
    persistSourceSettings();
    if (!sourceSettings.youtubeClientId || !sourceSettings.youtubeVideo) {
        setConnectionStatus('OAuthクライアントIDと配信URLを入力してください');
        return;
    }
    setConnectionStatus('Google認証を準備中…');
    try {
        await loadScript('https://accounts.google.com/gsi/client', 'google-identity-services');
        const oauth = window.google?.accounts.oauth2;
        if (!oauth) throw new Error('Google認証ライブラリを読み込めません');
        const tokenClient = oauth.initTokenClient({
            client_id: sourceSettings.youtubeClientId,
            scope: 'https://www.googleapis.com/auth/youtube.readonly',
            callback: response => {
                if (response.error || !response.access_token) {
                    setConnectionStatus('Google認証に失敗しました');
                    return;
                }
                void startYoutubeChat(response.access_token).catch(error => setConnectionStatus(error instanceof Error ? error.message : 'YouTube接続に失敗しました'));
            },
        });
        tokenClient.requestAccessToken();
    } catch (error) {
        setConnectionStatus(error instanceof Error ? error.message : 'YouTubeに接続できません');
    }
});

commentForm?.addEventListener('submit', event => {
    event.preventDefault();
    const name = ($('#comment-name') as HTMLInputElement).value;
    const comment = ($('#comment-text') as HTMLInputElement).value;
    const height = detectHeightFromComment(comment);
    const result = $('#comment-result');
    if (height === null) {
        if (result) result.textContent = '「170.5cm」のような3桁の身長＋cmが見つかりませんでした。';
        return;
    }
    const added = addEntry(name, height, undefined, name ? normalizeName(name) : undefined, true);
    if (result) result.textContent = added === 'added'
        ? `${name.trim() || '匿名ランナー'}さんのコメントから ${height.toFixed(1)} cm を記録しました。`
        : 'このリスナーはすでに記録されています。';
    if (added !== 'added') return;
    commentForm.reset();
});

const participantForm = $('#participant-form') as HTMLFormElement | null;
participantForm?.addEventListener('submit', event => {
    event.preventDefault();
    const name = ($('#participant-name') as HTMLInputElement).value;
    const height = Number(($('#participant-height') as HTMLInputElement).value);
    if (!Number.isFinite(height) || height < 50 || height > 250) return;
    addEntry(name, height);
    participantForm.reset();
    const confirmation = $('#submit-confirmation');
    if (confirmation) confirmation.textContent = '参加ありがとう！身長を記録しました。';
});

$('#clear-button')?.addEventListener('click', () => {
    entries = [];
    save();
});

$('#entry-list')?.addEventListener('click', event => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('.entry-toggle');
    if (!button) return;
    const entry = entries.find(item => item.id === button.dataset.entryId);
    if (!entry) return;
    entry.included = !isIncluded(entry);
    save();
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
