import { events } from '../core/events.js';
import { escapeHTML } from '../core/utils.js';
import { showToast } from './toast.js';

let isOpen = false;

export function setTaskDrawerOpen(open) {
    if (typeof document === 'undefined') return;
    isOpen = Boolean(open);
    const drawer = document.getElementById('taskDrawer');
    const toggleBtn = document.getElementById('engineStatusBtn');
    if (drawer) {
        drawer.classList.toggle('is-open', isOpen);
        drawer.setAttribute('aria-hidden', isOpen ? 'false' : 'true');
    }
    if (toggleBtn) {
        toggleBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    }
}

export function toggleTaskDrawer() {
    setTaskDrawerOpen(!isOpen);
}

export function appendTaskLog(message, level = 'info') {
    if (typeof document === 'undefined') return;
    const tty = document.getElementById('tty');
    if (!tty) return;

    const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    const safeMsg = escapeHTML(message);
    let toneClass = 'log-line';
    if (level === 'error' || /Error|失败|异常|终止/.test(message)) {
        toneClass = 'log-line is-error';
    } else if (level === 'system') {
        toneClass = 'log-line is-system';
    } else if (level === 'success') {
        toneClass = 'log-line is-success';
    }

    const line = `<div class="${toneClass}"><span class="log-time">[${time}]</span> ${safeMsg}</div>`;
    if (tty.dataset.empty === 'true') {
        tty.innerHTML = '';
        tty.dataset.empty = 'false';
    }
    tty.insertAdjacentHTML('beforeend', line);
    tty.scrollTop = tty.scrollHeight;
}

export function updateEngineIndicator({ status, label, progress } = {}) {
    if (typeof document === 'undefined') return;
    const pill = document.getElementById('engineStatusBtn');
    const textEl = document.getElementById('engineStatusText');
    const miniBar = document.getElementById('engineMiniProgress');
    const drawerBar = document.getElementById('ffmpegProgressBar');
    const drawerPct = document.getElementById('taskProgressPct');

    if (pill && status) {
        pill.dataset.status = status;
    }
    if (textEl && label !== undefined) {
        textEl.textContent = label;
    }
    if (Number.isFinite(progress)) {
        const clamped = Math.max(0, Math.min(100, Math.round(progress)));
        if (miniBar) miniBar.style.width = `${clamped}%`;
        if (drawerBar) drawerBar.style.width = `${clamped}%`;
        if (drawerPct) drawerPct.textContent = `${clamped}%`;
    }
}

export function initTaskDrawer() {
    if (typeof document === 'undefined') return;

    const toggleBtn = document.getElementById('engineStatusBtn');
    const closeBtn = document.getElementById('closeTaskDrawerBtn');
    const clearBtn = document.getElementById('clearTaskLogBtn');
    const copyBtn = document.getElementById('copyTaskLogBtn');

    toggleBtn?.addEventListener('click', toggleTaskDrawer);
    closeBtn?.addEventListener('click', () => setTaskDrawerOpen(false));

    clearBtn?.addEventListener('click', () => {
        const tty = document.getElementById('tty');
        if (tty) {
            tty.innerHTML = '<div class="log-line is-muted">日志已清空</div>';
            tty.dataset.empty = 'true';
        }
    });

    copyBtn?.addEventListener('click', async () => {
        const tty = document.getElementById('tty');
        const text = tty?.innerText?.trim();
        if (!text) return;
        try {
            await navigator.clipboard.writeText(text);
            showToast('日志已复制到剪贴板', 'success', 2000);
        } catch (error) {
            showToast('复制失败，请手动选中复制', 'warning');
        }
    });

    events.on('ffmpeg:log', ({ message, level }) => {
        appendTaskLog(message, level);
    });

    events.on('ffmpeg:status', (payload) => {
        updateEngineIndicator(payload);
    });
}
