import { AppState } from './state.js';
import { events } from './events.js';
import { initWaveSurfer, renderAllSegments } from './waveform.js';
import { escapeHTML, formatFileSize, formatTime } from './utils.js';
import { icon } from '../ui/icons.js';
import { showToast } from '../ui/toast.js';

let videoListDelegationBound = false;

export function saveCurrentWorkspace() {
    if (AppState.currentVideoIndex === -1 || AppState.videoFiles.length === 0) return;
    const currentVideo = AppState.videoFiles[AppState.currentVideoIndex];
    if (!currentVideo) return;

    const workspaceData = {
        videoFiles: AppState.videoFiles.map((v) => ({
            name: v.name,
            segments: v.segments || []
        })),
        currentVideoIndex: AppState.currentVideoIndex,
        savedAt: Date.now()
    };

    try {
        localStorage.setItem('videoCutterWorkspace', JSON.stringify(workspaceData));
    } catch (error) {
        console.warn('[workspace] save failed:', error);
    }
    AppState.savedWorkspaceData = workspaceData;
}

export function restoreWorkspace() {
    try {
        const saved = localStorage.getItem('videoCutterWorkspace');
        return saved ? JSON.parse(saved) : null;
    } catch (error) {
        return null;
    }
}

function updateStageHeader(video) {
    const indicator = document.getElementById('currentVideoIndicator');
    const nameEl = document.getElementById('currentVideoName');
    const metaEl = document.getElementById('currentVideoMeta');

    if (!video) {
        indicator?.classList.add('is-hidden');
        if (nameEl) nameEl.textContent = '-';
        if (metaEl) metaEl.textContent = '';
        return;
    }

    indicator?.classList.remove('is-hidden');
    if (nameEl) {
        nameEl.textContent = video.name;
        nameEl.title = video.name;
    }

    if (metaEl) {
        const parts = [];
        if (video.width && video.height) parts.push(`${video.width}×${video.height}`);
        if (Number.isFinite(video.duration) && video.duration > 0) parts.push(formatTime(video.duration));
        if (video.file?.size) parts.push(formatFileSize(video.file.size));
        metaEl.textContent = parts.join(' · ');
    }
}

export function switchToVideo(idx) {
    if (idx < 0 || idx >= AppState.videoFiles.length) return;
    AppState.currentVideoIndex = idx;
    const v = AppState.videoFiles[idx];
    const videoPlayer = document.getElementById('videoPlayer');

    if (videoPlayer) {
        videoPlayer.src = v.objectURL;
        videoPlayer.onloadedmetadata = () => {
            v.duration = videoPlayer.duration;
            v.width = videoPlayer.videoWidth;
            v.height = videoPlayer.videoHeight;
            if (AppState.currentVideoIndex === idx) {
                updateStageHeader(v);
            }
        };
    }

    updateStageHeader(v);
    initWaveSurfer(v.objectURL, v.segments);
    renderVideoList();
    events.emit('video:switched', { index: idx, video: v });
}

function bindVideoListDelegation() {
    if (videoListDelegationBound || typeof document === 'undefined') return;
    const container = document.getElementById('videoListContainer');
    if (!container || typeof container.addEventListener !== 'function') return;

    videoListDelegationBound = true;
    container.addEventListener('click', (event) => {
        const removeBtn = event.target.closest?.('[data-remove-video]');
        if (removeBtn) {
            event.stopPropagation();
            removeVideo(Number(removeBtn.dataset.removeVideo));
            return;
        }
        const item = event.target.closest?.('[data-video-idx]');
        if (item) {
            switchToVideo(Number(item.dataset.videoIdx));
        }
    });
}

export function renderVideoList() {
    const videoList = document.getElementById('videoListContainer');
    const videoCount = document.getElementById('videoCount');
    if (videoCount) {
        videoCount.textContent = String(AppState.videoFiles.length);
    }
    if (!videoList) return;

    bindVideoListDelegation();

    if (AppState.videoFiles.length === 0) {
        videoList.innerHTML = '<div class="media-empty">暂未导入视频</div>';
        return;
    }

    videoList.innerHTML = AppState.videoFiles
        .map((v, idx) => {
            const isActive = idx === AppState.currentVideoIndex;
            const segmentCount = v.segments ? v.segments.length : 0;
            const safeName = escapeHTML(v.name);
            const sizeLabel = v.file?.size ? formatFileSize(v.file.size) : '';
            return `
                <div class="media-item ${isActive ? 'is-active' : ''}" data-video-idx="${idx}" role="button" tabindex="0">
                    <div class="media-item-main">
                        <span class="media-item-icon">${icon('film', 'icon icon-sm')}</span>
                        <span class="media-item-name" title="${safeName}">${safeName}</span>
                    </div>
                    <div class="media-item-tail">
                        ${sizeLabel ? `<span class="media-item-size mono">${sizeLabel}</span>` : ''}
                        ${segmentCount > 0 ? `<span class="badge badge-count">${segmentCount}</span>` : ''}
                        <button type="button" class="btn-icon btn-icon-danger media-remove-btn" data-remove-video="${idx}" title="移除视频" aria-label="移除 ${safeName}">
                            ${icon('x', 'icon icon-xs')}
                        </button>
                    </div>
                </div>
            `;
        })
        .join('');
}

export function removeVideo(idx) {
    const removedVideo = AppState.videoFiles[idx];
    if (!removedVideo) return;

    if (removedVideo.objectURL) {
        URL.revokeObjectURL(removedVideo.objectURL);
    }

    AppState.videoFiles.splice(idx, 1);
    events.emit('video:removed', { index: idx, video: removedVideo });

    if (AppState.videoFiles.length > 0) {
        switchToVideo(Math.min(idx, AppState.videoFiles.length - 1));
        saveCurrentWorkspace();
    } else {
        if (AppState.wavesurfer) {
            AppState.wavesurfer.destroy();
            AppState.wavesurfer = null;
            AppState.wsRegions = null;
        }
        AppState.currentVideoIndex = -1;
        AppState.savedWorkspaceData = null;
        localStorage.removeItem('videoCutterWorkspace');
        updateStageHeader(null);
        document.getElementById('workspace')?.classList.add('is-hidden');
        document.getElementById('uploadSection')?.classList.remove('is-hidden');
        events.emit('workspace:reset', {});
    }

    renderVideoList();
    renderAllSegments();
    events.emit('video:list-changed', { videoFiles: AppState.videoFiles });
}

export function handleFileSelect(files) {
    if (!files || files.length === 0) return;

    let addedCount = 0;
    let restoredClips = 0;

    for (const file of files) {
        if (!file.type.startsWith('video/')) continue;
        const objectURL = URL.createObjectURL(file);

        let segments = [];
        if (AppState.savedWorkspaceData?.videoFiles) {
            const savedVideo = AppState.savedWorkspaceData.videoFiles.find((v) => v.name === file.name);
            if (savedVideo?.segments?.length) {
                segments = savedVideo.segments;
                restoredClips += segments.length;
            }
        }

        AppState.videoFiles.push({
            name: file.name,
            file,
            objectURL,
            duration: 0,
            width: 0,
            height: 0,
            segments
        });
        addedCount++;
    }

    if (addedCount === 0) {
        showToast('请选择有效的视频文件（MP4 / WebM / MOV 等）', 'warning');
        return;
    }

    if (AppState.videoFiles.length > 0) {
        document.getElementById('uploadSection')?.classList.add('is-hidden');
        document.getElementById('workspace')?.classList.remove('is-hidden');

        if (AppState.currentVideoIndex === -1) {
            switchToVideo(0);
        } else {
            renderVideoList();
            renderAllSegments();
        }
        events.emit('video:list-changed', { videoFiles: AppState.videoFiles });

        if (restoredClips > 0) {
            showToast(`已导入 ${addedCount} 个视频，并恢复 ${restoredClips} 个历史选区`, 'success');
        } else {
            showToast(`已导入 ${addedCount} 个视频`, 'success', 2000);
        }
    }
}

export function clearAllSegments() {
    if (AppState.currentVideoIndex === -1 || !AppState.wsRegions) return;
    AppState.wsRegions.getRegions().forEach((r) => {
        if (!r.isHighlight) r.remove();
    });
    if (AppState.videoFiles[AppState.currentVideoIndex]) {
        AppState.videoFiles[AppState.currentVideoIndex].segments = [];
    }
    renderAllSegments();
    saveCurrentWorkspace();
    events.emit('segments:cleared', { videoIndex: AppState.currentVideoIndex });
    showToast('已清空当前视频的所有片段', 'info', 2000);
}

export function resetWorkspace() {
    if (AppState.wavesurfer) {
        AppState.wavesurfer.destroy();
        AppState.wavesurfer = null;
        AppState.wsRegions = null;
    }

    const videoPlayer = document.getElementById('videoPlayer');
    if (videoPlayer) {
        videoPlayer.pause();
        videoPlayer.removeAttribute('src');
        videoPlayer.load();
    }

    AppState.videoFiles.forEach((v) => {
        if (v.objectURL) URL.revokeObjectURL(v.objectURL);
    });
    AppState.videoFiles = [];
    AppState.allSegments = [];
    AppState.currentVideoIndex = -1;
    AppState.savedWorkspaceData = null;
    AppState.inPoint = null;
    localStorage.removeItem('videoCutterWorkspace');

    updateStageHeader(null);
    renderVideoList();
    renderAllSegments();

    document.getElementById('workspace')?.classList.add('is-hidden');
    document.getElementById('uploadSection')?.classList.remove('is-hidden');
    events.emit('workspace:reset', {});
    showToast('工作区已清空', 'info', 2000);
}
