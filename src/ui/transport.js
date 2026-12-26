import { AppState, MIN_ZOOM, MAX_ZOOM } from '../core/state.js';
import { events } from '../core/events.js';
import { formatTime } from '../core/utils.js';
import { setZoom, resetZoom, addRegionAtTime } from '../core/waveform.js';
import { icon } from './icons.js';
import { showToast } from './toast.js';

export function updatePlayButtonState(isPlaying) {
    const playBtn = document.getElementById('transportPlayBtn');
    if (!playBtn) return;
    playBtn.innerHTML = icon(isPlaying ? 'pause' : 'play', 'icon');
    playBtn.setAttribute('aria-label', isPlaying ? '暂停 (Space)' : '播放 (Space)');
    playBtn.title = isPlaying ? '暂停 (Space)' : '播放 (Space)';
    playBtn.classList.toggle('is-playing', isPlaying);
}

export function updateTimecodeDisplay(current, duration) {
    const curEl = document.getElementById('timecodeCurrent');
    const durEl = document.getElementById('timecodeDuration');
    if (curEl) curEl.textContent = formatTime(current);
    if (durEl) durEl.textContent = formatTime(duration);
}

export function updateInPointBadge() {
    const badge = document.getElementById('inPointBadge');
    const markOutBtn = document.getElementById('markOutBtn');
    if (!badge) return;

    if (Number.isFinite(AppState.inPoint)) {
        badge.textContent = `入点 ${formatTime(AppState.inPoint)}`;
        badge.classList.remove('is-hidden');
        if (markOutBtn) markOutBtn.classList.add('is-armed');
    } else {
        badge.classList.add('is-hidden');
        if (markOutBtn) markOutBtn.classList.remove('is-armed');
    }
}

export function markInPoint() {
    const player = document.getElementById('videoPlayer');
    if (!player || AppState.currentVideoIndex === -1) return;
    AppState.inPoint = player.currentTime || 0;
    updateInPointBadge();
    showToast(`已标记入点 ${formatTime(AppState.inPoint)}，按 O 键标记出点`, 'info', 2200);
}

export function markOutPoint() {
    const player = document.getElementById('videoPlayer');
    if (!player || AppState.currentVideoIndex === -1) return;

    const current = player.currentTime || 0;
    const start = Number.isFinite(AppState.inPoint) ? Math.min(AppState.inPoint, current) : Math.max(0, current - 2);
    const end = Number.isFinite(AppState.inPoint) ? Math.max(AppState.inPoint, current) : current;

    if (end - start < 0.1) {
        showToast('入点与出点间隔需大于 0.1 秒', 'warning');
        return;
    }

    const region = addRegionAtTime(start, end);
    AppState.inPoint = null;
    updateInPointBadge();

    if (region) {
        showToast(`已添加片段 ${formatTime(start)} → ${formatTime(end)}`, 'success', 2200);
    } else {
        showToast('该时间范围与已有片段重叠，请调整位置', 'warning');
    }
}

export function syncZoomControls(zoomValue) {
    const slider = document.getElementById('zoomSlider');
    const label = document.getElementById('zoomValueLabel');
    if (slider) slider.value = String(zoomValue);
    if (label) label.textContent = `${Number(zoomValue).toFixed(1)}×`;
}

export function initTransportControls() {
    if (typeof document === 'undefined') return;

    const player = document.getElementById('videoPlayer');
    const playBtn = document.getElementById('transportPlayBtn');
    const stepBackBtn = document.getElementById('transportStepBackBtn');
    const stepFwdBtn = document.getElementById('transportStepFwdBtn');
    const speedSelect = document.getElementById('playbackRateSelect');
    const muteBtn = document.getElementById('transportMuteBtn');
    const volumeSlider = document.getElementById('volumeSlider');
    const markInBtn = document.getElementById('markInBtn');
    const markOutBtn = document.getElementById('markOutBtn');
    const zoomOutBtn = document.getElementById('zoomOutBtn');
    const zoomInBtn = document.getElementById('zoomInBtn');
    const zoomSlider = document.getElementById('zoomSlider');
    const resetZoomBtn = document.getElementById('resetZoomBtn');

    if (zoomSlider) {
        zoomSlider.min = String(MIN_ZOOM);
        zoomSlider.max = String(MAX_ZOOM);
        zoomSlider.step = '0.5';
        zoomSlider.value = String(AppState.currentZoom);
    }

    const togglePlay = () => {
        if (!player || !player.src) return;
        if (player.paused) {
            player.play().catch(() => {});
        } else {
            player.pause();
        }
    };

    const seekBy = (delta) => {
        if (!player || !player.src) return;
        const duration = Number.isFinite(player.duration) ? player.duration : 0;
        player.currentTime = Math.max(0, Math.min(duration, (player.currentTime || 0) + delta));
        updateTimecodeDisplay(player.currentTime, duration);
    };

    playBtn?.addEventListener('click', togglePlay);
    stepBackBtn?.addEventListener('click', (e) => seekBy(e.shiftKey ? -5 : -0.5));
    stepFwdBtn?.addEventListener('click', (e) => seekBy(e.shiftKey ? 5 : 0.5));

    speedSelect?.addEventListener('change', () => {
        if (!player) return;
        const rate = parseFloat(speedSelect.value);
        if (Number.isFinite(rate)) {
            player.playbackRate = rate;
        }
    });

    const syncMuteUI = () => {
        if (!player || !muteBtn) return;
        const muted = player.muted || player.volume === 0;
        muteBtn.innerHTML = icon(muted ? 'volume-x' : 'volume-2', 'icon icon-sm');
        if (volumeSlider) {
            volumeSlider.value = muted ? '0' : String(player.volume);
        }
    };

    muteBtn?.addEventListener('click', () => {
        if (!player) return;
        player.muted = !player.muted;
        if (!player.muted && player.volume === 0) {
            player.volume = 0.8;
        }
        syncMuteUI();
    });

    volumeSlider?.addEventListener('input', () => {
        if (!player) return;
        const val = parseFloat(volumeSlider.value);
        player.volume = val;
        player.muted = val === 0;
        syncMuteUI();
    });

    markInBtn?.addEventListener('click', markInPoint);
    markOutBtn?.addEventListener('click', markOutPoint);

    zoomOutBtn?.addEventListener('click', () => {
        const next = setZoom(AppState.currentZoom * 0.75);
        syncZoomControls(next);
    });

    zoomInBtn?.addEventListener('click', () => {
        const next = setZoom(AppState.currentZoom * 1.35);
        syncZoomControls(next);
    });

    zoomSlider?.addEventListener('input', () => {
        const next = setZoom(parseFloat(zoomSlider.value));
        syncZoomControls(next);
    });

    resetZoomBtn?.addEventListener('click', () => {
        resetZoom();
        syncZoomControls(AppState.currentZoom);
    });

    if (player) {
        player.addEventListener('play', () => updatePlayButtonState(true));
        player.addEventListener('pause', () => updatePlayButtonState(false));
        player.addEventListener('ended', () => updatePlayButtonState(false));
        player.addEventListener('timeupdate', () => {
            updateTimecodeDisplay(player.currentTime, player.duration);
        });
        player.addEventListener('loadedmetadata', () => {
            updateTimecodeDisplay(player.currentTime, player.duration);
            syncMuteUI();
        });
    }

    events.on('video:switched', () => {
        AppState.inPoint = null;
        updateInPointBadge();
        updatePlayButtonState(false);
        syncZoomControls(AppState.currentZoom);
    });

    events.on('workspace:reset', () => {
        AppState.inPoint = null;
        updateInPointBadge();
        updatePlayButtonState(false);
        updateTimecodeDisplay(0, 0);
    });

    events.on('waveform:zoom', ({ zoom }) => {
        syncZoomControls(zoom);
    });
}
