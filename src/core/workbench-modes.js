import { AppState } from './state.js';
import { events } from './events.js';
import { escapeHTML } from './utils.js';
import { icon } from '../ui/icons.js';

const modes = new Map();

export function registerMode(mode) {
    if (!mode || !mode.id) {
        throw new Error('Workbench mode requires a valid id');
    }

    const entry = {
        id: String(mode.id),
        label: String(mode.label || mode.id),
        icon: mode.icon || 'scissors',
        description: String(mode.description || ''),
        order: Number.isFinite(mode.order) ? mode.order : modes.size,
        onActivate: typeof mode.onActivate === 'function' ? mode.onActivate : null,
        onDeactivate: typeof mode.onDeactivate === 'function' ? mode.onDeactivate : null
    };

    modes.set(entry.id, entry);
    renderModeSwitcher();
    return entry;
}

export function unregisterMode(modeId) {
    if (!modes.has(modeId)) return false;
    modes.delete(modeId);
    if (AppState.activeMode === modeId) {
        const first = getModes()[0];
        AppState.activeMode = first ? first.id : 'clip';
    }
    renderModeSwitcher();
    return true;
}

export function getModes() {
    return [...modes.values()].sort((a, b) => a.order - b.order);
}

export function getActiveMode() {
    return modes.get(AppState.activeMode) || getModes()[0] || null;
}

export function activateMode(modeId) {
    const target = modes.get(modeId);
    if (!target) return false;

    const previousModeId = AppState.activeMode;
    if (previousModeId === target.id) {
        renderModeSwitcher();
        return true;
    }

    const previous = modes.get(previousModeId);
    if (previous?.onDeactivate) {
        previous.onDeactivate();
    }

    AppState.activeMode = target.id;
    if (target.onActivate) {
        target.onActivate();
    }

    if (typeof document !== 'undefined' && document.body) {
        document.body.dataset.workbenchMode = target.id;
    }

    renderModeSwitcher();
    events.emit('mode:changed', { previousMode: previousModeId, activeMode: target.id });
    return true;
}

export function renderModeSwitcher() {
    if (typeof document === 'undefined') return;
    const container = document.getElementById('modeSwitcher');
    if (!container) return;

    const allModes = getModes();
    container.innerHTML = allModes
        .map((mode) => {
            const active = mode.id === AppState.activeMode;
            return `
                <button
                    type="button"
                    class="mode-pill ${active ? 'is-active' : ''}"
                    data-mode-id="${escapeHTML(mode.id)}"
                    title="${escapeHTML(mode.description || mode.label)}"
                    aria-pressed="${active ? 'true' : 'false'}"
                >
                    ${icon(mode.icon, 'icon icon-sm')}
                    <span>${escapeHTML(mode.label)}</span>
                </button>
            `;
        })
        .join('');

    container.querySelectorAll('[data-mode-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
            activateMode(btn.dataset.modeId);
        });
    });
}

export function resetModes() {
    modes.clear();
}
