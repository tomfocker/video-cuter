import { AppState } from './state.js';
import { setZoom, resetZoom } from './waveform.js';
import { markInPoint, markOutPoint, updateInPointBadge } from '../ui/transport.js';
import { openModal, closeAllModals } from '../ui/modal.js';
import { setTaskDrawerOpen } from '../ui/task-drawer.js';

function isEditableElement(target) {
    if (!target) return false;
    const tag = String(target.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(target.isContentEditable);
}

export function initKeyboardShortcuts() {
    if (typeof document === 'undefined') return;

    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            closeAllModals();
            setTaskDrawerOpen(false);
            if (Number.isFinite(AppState.inPoint)) {
                AppState.inPoint = null;
                updateInPointBadge();
            }
            return;
        }

        if (isEditableElement(event.target) || event.metaKey || event.ctrlKey || event.altKey) {
            return;
        }

        if (event.key === '?' || (event.shiftKey && event.key === '/')) {
            event.preventDefault();
            openModal('shortcutsModal');
            return;
        }

        if (AppState.currentVideoIndex === -1) return;
        const player = document.getElementById('videoPlayer');
        if (!player) return;

        switch (event.key) {
            case ' ':
                event.preventDefault();
                if (player.paused) player.play().catch(() => {});
                else player.pause();
                break;
            case 'ArrowLeft':
                event.preventDefault();
                player.currentTime = Math.max(0, (player.currentTime || 0) - (event.shiftKey ? 5 : 0.5));
                break;
            case 'ArrowRight':
                event.preventDefault();
                player.currentTime = Math.min(
                    Number.isFinite(player.duration) ? player.duration : Infinity,
                    (player.currentTime || 0) + (event.shiftKey ? 5 : 0.5)
                );
                break;
            case 'i':
            case 'I':
                event.preventDefault();
                markInPoint();
                break;
            case 'o':
            case 'O':
                event.preventDefault();
                markOutPoint();
                break;
            case 'z':
            case 'Z':
                event.preventDefault();
                resetZoom();
                break;
            case '=':
            case '+':
                event.preventDefault();
                setZoom(AppState.currentZoom * 1.35);
                break;
            case '-':
                event.preventDefault();
                setZoom(AppState.currentZoom * 0.75);
                break;
            case ',':
                event.preventDefault();
                player.pause();
                player.currentTime = Math.max(0, (player.currentTime || 0) - 1 / 30);
                break;
            case '.':
                event.preventDefault();
                player.pause();
                player.currentTime = Math.min(
                    Number.isFinite(player.duration) ? player.duration : Infinity,
                    (player.currentTime || 0) + 1 / 30
                );
                break;
            default:
                break;
        }
    });
}
