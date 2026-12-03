function scriptElementId(id: string, src: string) {
    let hash = 2166136261;
    for (const character of src) {
        hash ^= character.charCodeAt(0);
        hash = Math.imul(hash, 16777619);
    }
    return `${id}-${(hash >>> 0).toString(36)}`;
}

export function createScriptLoader(documentRef: Document) {
    const inFlight = new Map<string, Promise<void>>();
    return function loadScript(src: string, id: string) {
        const active = inFlight.get(src);
        if (active) return active;
        const loading = new Promise<void>((resolve, reject) => {
            const elementId = scriptElementId(id, src);
            const existing = documentRef.getElementById(elementId) as HTMLScriptElement | null;
            const existingUrl = existing?.src ? new URL(existing.src, documentRef.baseURI).href : '';
            if (existing?.dataset.loaded === 'true' && existingUrl === new URL(src, documentRef.baseURI).href) return resolve();
            const script = existing ?? documentRef.createElement('script');
            script.id = elementId;
            script.src = src;
            script.async = true;
            script.onload = () => {
                script.dataset.loaded = 'true';
                resolve();
            };
            script.onerror = () => {
                script.remove();
                reject(new Error(`スクリプトを読み込めません: ${src}`));
            };
            if (!existing) documentRef.head.append(script);
        });
        inFlight.set(src, loading);
        void loading.finally(() => {
            if (inFlight.get(src) === loading) inFlight.delete(src);
        }).catch(() => undefined);
        return loading;
    };
}
