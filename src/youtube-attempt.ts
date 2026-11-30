export class YoutubeAttemptGate<T extends object> {
    private sequence = 0;

    begin(settings: T) {
        return { id: ++this.sequence, settings: { ...settings } };
    }

    invalidate() {
        this.sequence++;
    }

    isCurrent(id: number) {
        return id === this.sequence;
    }
}
