import { describe, expect, test } from '@jest/globals';
import { YoutubeAttemptGate } from './youtube-attempt.js';

describe('YouTube connection attempts', () => {
    test('accepts only the latest OAuth callback and keeps its settings snapshot', () => {
        const gate = new YoutubeAttemptGate<{ clientId: string; video: string }>();
        const oldConfig = { clientId: 'old-client', video: 'old-video' };
        const oldAttempt = gate.begin(oldConfig);
        oldConfig.video = 'edited-after-click';
        const currentAttempt = gate.begin({ clientId: 'new-client', video: 'new-video' });
        const apiCalls: string[] = [];
        const deliverOAuth = (attempt: typeof oldAttempt) => {
            if (gate.isCurrent(attempt.id)) apiCalls.push(attempt.settings.video);
        };

        deliverOAuth(currentAttempt);
        deliverOAuth(oldAttempt);

        expect(apiCalls).toEqual(['new-video']);
        expect(oldAttempt.settings.video).toBe('old-video');
    });

    test('ignores delayed API success and failure after a source switch or reconnect', async () => {
        const gate = new YoutubeAttemptGate<{ video: string }>();
        const first = gate.begin({ video: 'first' });
        let finishRequest!: (value: string) => void;
        const request = new Promise<string>(resolve => { finishRequest = resolve; });
        const statusUpdates: string[] = [];
        const applyResponse = async () => {
            try {
                const response = await request;
                if (gate.isCurrent(first.id)) statusUpdates.push(response);
            } catch {
                if (gate.isCurrent(first.id)) statusUpdates.push('error');
            }
        };
        const pending = applyResponse();
        gate.begin({ video: 'second' });
        finishRequest('stale success');
        await pending;
        expect(statusUpdates).toEqual([]);

        const second = gate.begin({ video: 'third' });
        let failRequest!: (reason: Error) => void;
        const failedRequest = new Promise<string>((_resolve, reject) => { failRequest = reject; });
        const applyFailure = async () => {
            try {
                await failedRequest;
            } catch {
                if (gate.isCurrent(second.id)) statusUpdates.push('stale error');
            }
        };
        const pendingFailure = applyFailure();
        gate.invalidate();
        failRequest(new Error('stale failure'));
        await pendingFailure;
        expect(gate.isCurrent(second.id)).toBe(false);
        expect(statusUpdates).toEqual([]);
    });
});
