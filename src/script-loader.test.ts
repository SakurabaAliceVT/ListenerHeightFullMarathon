import { createScriptLoader } from './script-loader.js';
import { describe, expect, test } from '@jest/globals';

type FakeScript = { id?: string; dataset: Record<string, string>; src?: string; async?: boolean; onload?: () => void; onerror?: () => void; remove: () => void };

function makeDocument() {
    const scripts: FakeScript[] = [];
    const documentRef = {
        baseURI: 'http://localhost/',
        getElementById: (id: string) => scripts.find(script => script.id === id) as unknown as HTMLElement ?? null,
        createElement: () => {
            const script: FakeScript = {
                dataset: {},
                remove: () => { scripts.splice(scripts.indexOf(script), 1); },
            };
            return script;
        },
        head: { append: (script: FakeScript) => scripts.push(script) },
    };
    return { documentRef: documentRef as unknown as Document, scripts };
}

describe('SDK script loading', () => {
    test('removes a failed script and retries successfully', async () => {
        const { documentRef, scripts } = makeDocument();
        const loadScript = createScriptLoader(documentRef);
        const failed = loadScript('/sdk.js', 'sdk');
        scripts[0].onerror?.();
        await expect(failed).rejects.toThrow('スクリプトを読み込めません');
        expect(scripts).toHaveLength(0);

        const retry = loadScript('/sdk.js', 'sdk');
        expect(scripts).toHaveLength(1);
        scripts[0].onload?.();
        await expect(retry).resolves.toBeUndefined();
        expect(scripts[0].dataset.loaded).toBe('true');
    });

    test('shares only the same URL and loads a changed host independently', async () => {
        const { documentRef, scripts } = makeDocument();
        const loadScript = createScriptLoader(documentRef);
        const first = loadScript('http://host-a/sdk.js', 'sdk');
        const same = loadScript('http://host-a/sdk.js', 'sdk');
        const second = loadScript('http://host-b/sdk.js', 'sdk');
        expect(scripts).toHaveLength(2);
        expect(first).toBe(same);
        expect(first).not.toBe(second);
        expect(scripts.map(script => script.src)).toEqual(['http://host-a/sdk.js', 'http://host-b/sdk.js']);
        scripts[0].onload?.();
        await expect(first).resolves.toBeUndefined();
        scripts[1].onload?.();
        await expect(second).resolves.toBeUndefined();
    });

    test('a late old-host failure cannot remove the new-host script', async () => {
        const { documentRef, scripts } = makeDocument();
        const loadScript = createScriptLoader(documentRef);
        const oldHost = loadScript('http://host-a/sdk.js', 'sdk');
        const newHost = loadScript('http://host-b/sdk.js', 'sdk');
        scripts[0].onerror?.();
        await expect(oldHost).rejects.toThrow('host-a');
        expect(scripts.map(script => script.src)).toEqual(['http://host-b/sdk.js']);
        scripts[0].onload?.();
        await expect(newHost).resolves.toBeUndefined();
        await expect(loadScript('http://host-b/sdk.js', 'sdk')).resolves.toBeUndefined();
    });
});
