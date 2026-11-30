import { createScriptLoader } from './script-loader.js';
import { describe, expect, test } from '@jest/globals';

type FakeScript = { id?: string; dataset: Record<string, string>; src?: string; async?: boolean; onload?: () => void; onerror?: () => void; remove: () => void };

function makeDocument() {
    const scripts: FakeScript[] = [];
    const documentRef = {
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

    test('shares one in-flight request with every caller', async () => {
        const { documentRef, scripts } = makeDocument();
        const loadScript = createScriptLoader(documentRef);
        const first = loadScript('/sdk.js', 'sdk');
        const second = loadScript('/sdk.js', 'sdk');
        expect(scripts).toHaveLength(1);
        scripts[0].onload?.();
        await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
    });
});
