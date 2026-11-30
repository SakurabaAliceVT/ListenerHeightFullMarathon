export function createScriptLoader(documentRef: Document) {
    const inFlight = new Map<string, Promise<void>>();
    return function loadScript(src: string, id: string) {
        const active = inFlight.get(id);
        if (active) return active;
        const loading = new Promise<void>((resolve, reject) => {
            const existing = documentRef.getElementById(id) as HTMLScriptElement | null;
            if (existing?.dataset.loaded === 'true') return resolve();
            const script = existing ?? documentRef.createElement('script');
            script.id = id;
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
        inFlight.set(id, loading);
        void loading.finally(() => {
            if (inFlight.get(id) === loading) inFlight.delete(id);
        }).catch(() => undefined);
        return loading;
    };
}
