const listeners = new Map();

export const events = {
    on(eventName, handler) {
        if (!eventName || typeof handler !== 'function') {
            return () => {};
        }
        if (!listeners.has(eventName)) {
            listeners.set(eventName, new Set());
        }
        listeners.get(eventName).add(handler);
        return () => events.off(eventName, handler);
    },

    off(eventName, handler) {
        const set = listeners.get(eventName);
        if (!set) return;
        set.delete(handler);
        if (set.size === 0) {
            listeners.delete(eventName);
        }
    },

    emit(eventName, payload) {
        const set = listeners.get(eventName);
        if (!set || set.size === 0) return;
        for (const handler of [...set]) {
            try {
                handler(payload);
            } catch (error) {
                console.error(`[events] listener error for "${eventName}":`, error);
            }
        }
    },

    clear() {
        listeners.clear();
    }
};
