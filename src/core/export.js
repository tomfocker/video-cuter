import { AppState } from './state.js';
import { events } from './events.js';
import { downloadBlob, audioBufferToWav } from './utils.js';
import { saveCurrentSegments, addRegionAtTime } from './waveform.js';
import { switchToVideo } from './video.js';
import { showToast } from '../ui/toast.js';

function log(message, isSystem = false) {
    const isError = /Error|失败|异常|终止/.test(message);
    const level = isError ? 'error' : (isSystem ? 'system' : 'info');

    if (typeof events !== 'undefined' && typeof events.emit === 'function') {
        events.emit('ffmpeg:log', { message, level });
    }

    const tty = typeof document !== 'undefined' ? document.getElementById('tty') : null;
    if (tty && typeof events === 'undefined') {
        const time = new Date().toLocaleTimeString();
        tty.innerHTML += `[${time}] ${message}\n`;
        tty.scrollTop = tty.scrollHeight;
    }
}

function setExportBusy(isBusy, label = '内核就绪') {
    AppState.ffmpegStatus = isBusy ? 'busy' : (AppState.ffmpeg ? 'ready' : 'idle');
    if (typeof events !== 'undefined' && typeof events.emit === 'function') {
        events.emit('ffmpeg:status', {
            status: AppState.ffmpegStatus,
            label,
            progress: isBusy ? 5 : 0
        });
    }

    const overlay = typeof document !== 'undefined' ? document.getElementById('processingOverlay') : null;
    const textEl = typeof document !== 'undefined' ? document.getElementById('audioProcessingText') : null;
    if (textEl && isBusy) textEl.textContent = label;
    if (overlay) {
        overlay.classList.toggle('is-hidden', !isBusy);
    }
}

async function safeDeleteFile(path) {
    if (!path) return;
    try {
        await AppState.ffmpeg.deleteFile(path);
    } catch (e) {}
}

async function safeUnmountDir(path) {
    if (!path) return;
    try {
        await AppState.ffmpeg.unmount(path);
    } catch (e) {}
    try {
        await AppState.ffmpeg.deleteDir(path);
    } catch (e) {}
}

export function buildCopySegmentArgs(inputPath, seg, outputName) {
    return [
        '-ss', seg.start.toString(),
        '-t', Math.max(0.001, seg.end - seg.start).toString(),
        '-i', inputPath,
        '-c:v', 'copy',
        '-c:a', 'copy',
        '-avoid_negative_ts', 'make_zero',
        '-map_metadata', '0',
        outputName
    ];
}

async function extractCopySegments(segmentsWithFiles, mountFile, outputExt, tempOutputFiles) {
    const tempNames = [];

    for (let index = 0; index < segmentsWithFiles.length; index++) {
        const seg = segmentsWithFiles[index];
        const inputPath = await mountFile(seg.videoFile);
        if (!inputPath) {
            return null;
        }

        const tempName = `temp_merge_${index}.${outputExt}`;
        tempOutputFiles.add(tempName);

        const args = buildCopySegmentArgs(inputPath, seg, tempName);
        log(`[提取分段 ${index + 1} | 流复制]: ffmpeg ${args.join(' ')}`, true);

        const err = await AppState.ffmpeg.exec(args);
        if (err !== 0) {
            return null;
        }

        tempNames.push(tempName);
    }

    return tempNames;
}

export function buildConcatManifest(tempNames, segments) {
    const lines = ['ffconcat version 1.0', ''];

    tempNames.forEach((tempName, index) => {
        const seg = segments[index];
        lines.push(`file '${tempName}'`);
        lines.push(`duration ${Math.max(0.001, seg.end - seg.start)}`);
    });

    return `${lines.join('\n')}\n`;
}

async function mergeCopiedSegments(tempNames, segmentsWithFiles, outputName, tempOutputFiles) {
    const concatText = buildConcatManifest(tempNames, segmentsWithFiles);
    const concatListName = 'concat.ffconcat';

    tempOutputFiles.add(concatListName);
    await AppState.ffmpeg.writeFile(concatListName, concatText);

    const args = [
        '-f', 'concat',
        '-safe', '0',
        '-i', concatListName,
        '-c', 'copy',
        '-movflags', '+faststart',
        outputName
    ];
    log(`[合并视频 | 流复制]: ffmpeg ${args.join(' ')}`, true);

    return AppState.ffmpeg.exec(args);
}

export async function processAudioExport(file, segments, indices) {
    if (!file || segments.length === 0) return;
    log('正在导出音频...', true);
    setExportBusy(true, '导出 WAV 音频中...');

    let audioContext = null;
    try {
        const arrayBuffer = await file.arrayBuffer();
        audioContext = new (window.AudioContext || window.webkitAudioContext)();
        const audioBuffer = await audioContext.decodeAudioData(arrayBuffer);

        for (let k = 0; k < segments.length; k++) {
            const seg = segments[k];
            const startSample = Math.floor(seg.start * audioBuffer.sampleRate);
            const endSample = Math.floor(seg.end * audioBuffer.sampleRate);
            const slicedBuffer = audioContext.createBuffer(
                audioBuffer.numberOfChannels,
                Math.max(1, endSample - startSample),
                audioBuffer.sampleRate
            );
            for (let i = 0; i < audioBuffer.numberOfChannels; i++) {
                slicedBuffer.copyToChannel(audioBuffer.getChannelData(i).subarray(startSample, endSample), i);
            }
            downloadBlob(
                audioBufferToWav(slicedBuffer),
                `segment_${indices[k]}_${Math.floor(Date.now() / 1000)}.wav`
            );
        }
        log('音频导出成功！', true);
        if (typeof showToast === 'function') showToast('WAV 音频导出完成', 'success');
    } catch (err) {
        log(`[音频异常] ${err.message || err}`);
        if (typeof showToast === 'function') showToast(`音频导出失败: ${err.message || err}`, 'error');
    } finally {
        if (audioContext) await audioContext.close();
        setExportBusy(false, AppState.ffmpeg ? '内核就绪' : '内核待命');
    }
}

export async function processMergeAudioExport(segments) {
    if (segments.length < 2) return;
    log('正在合并音频...', true);
    setExportBusy(true, '合并 WAV 音频中...');

    let audioContext = null;
    try {
        audioContext = new (window.AudioContext || window.webkitAudioContext)();
        const audioBuffers = [];
        let totalSamples = 0;

        for (const seg of segments) {
            const file = AppState.videoFiles[seg.videoIndex].file;
            const arrayBuffer = await file.arrayBuffer();
            const audioBuffer = await audioContext.decodeAudioData(arrayBuffer);
            const startSample = Math.floor(seg.start * audioBuffer.sampleRate);
            const endSample = Math.floor(seg.end * audioBuffer.sampleRate);
            const len = Math.max(1, endSample - startSample);
            totalSamples += len;
            audioBuffers.push({ buffer: audioBuffer, startSample, endSample, len });
        }

        const mergedBuffer = audioContext.createBuffer(
            audioBuffers[0].buffer.numberOfChannels,
            totalSamples,
            audioBuffers[0].buffer.sampleRate
        );
        let offset = 0;
        for (const { buffer, startSample, endSample, len } of audioBuffers) {
            for (let i = 0; i < buffer.numberOfChannels; i++) {
                mergedBuffer.copyToChannel(buffer.getChannelData(i).subarray(startSample, endSample), i, offset);
            }
            offset += len;
        }
        downloadBlob(audioBufferToWav(mergedBuffer), `merged_audio_${Math.floor(Date.now() / 1000)}.wav`);
        log('音频合并成功！', true);
        if (typeof showToast === 'function') showToast('合并音频已开始下载', 'success');
    } catch (err) {
        log(`[音频合并异常] ${err.message || err}`);
        if (typeof showToast === 'function') showToast(`音频合并失败: ${err.message || err}`, 'error');
    } finally {
        if (audioContext) await audioContext.close();
        setExportBusy(false, AppState.ffmpeg ? '内核就绪' : '内核待命');
    }
}

export async function executeSmartVideoExport(segmentsWithFiles, indicesArray, isMerge) {
    if (segmentsWithFiles.length === 0) return;
    if (!AppState.ffmpeg) {
        log('FFmpeg 尚未加载完成，请稍后再试');
        if (typeof showToast === 'function') showToast('FFmpeg 内核正在加载，请稍候', 'warning');
        return;
    }

    const mountedInputs = new Map();
    const tempOutputFiles = new Set();
    setExportBusy(true, isMerge ? '正在流复制合并视频...' : '正在流复制分段导出...');

    try {
        const sourceExt = segmentsWithFiles[0].videoFile.name.split('.').pop() || 'mp4';
        const outputExt = sourceExt;
        let mountCounter = 0;

        const mountFile = async (file) => {
            if (mountedInputs.has(file)) {
                return mountedInputs.get(file).inputPath;
            }

            const index = mountCounter++;
            const inputDir = `/input_${index}`;
            try { await AppState.ffmpeg.createDir(inputDir); } catch (e) {}
            try {
                await AppState.ffmpeg.mount('WORKERFS', { files: [file] }, inputDir);
                const inputPath = `${inputDir}/${file.name}`;
                mountedInputs.set(file, { inputDir, inputPath });
                log(`挂载文件: ${file.name} -> ${inputDir}`, true);
                return inputPath;
            } catch (e) {
                log(`挂载失败: ${e.message}`, true);
                return null;
            }
        };

        if (!isMerge) {
            let exportedCount = 0;
            for (let k = 0; k < segmentsWithFiles.length; k++) {
                const seg = segmentsWithFiles[k];
                const fileIndex = indicesArray[k];
                const outputName = `out_${k}.${outputExt}`;
                tempOutputFiles.add(outputName);

                const inputPath = await mountFile(seg.videoFile);
                if (!inputPath) continue;

                const args = buildCopySegmentArgs(inputPath, seg, outputName);
                log(`[执行指令]: ffmpeg ${args.join(' ')}`, true);

                const err = await AppState.ffmpeg.exec(args);
                if (err !== 0) {
                    log(`分段 ${fileIndex} 处理失败`, true);
                    continue;
                }

                log(`分段 ${fileIndex} 截取成功`, true);
                const data = await AppState.ffmpeg.readFile(outputName);
                downloadBlob(
                    new Blob([data.buffer], { type: 'application/octet-stream' }),
                    `segment_${fileIndex}_${Math.floor(Date.now() / 1000)}.${outputExt}`
                );
                await safeDeleteFile(outputName);
                tempOutputFiles.delete(outputName);
                exportedCount++;
            }
            log('视频批量导出完成！', true);
            if (typeof showToast === 'function' && exportedCount > 0) {
                showToast(`已完成 ${exportedCount} 个片段无损导出`, 'success');
            }
        } else {
            const outputName = `merged_${Date.now()}.${outputExt}`;
            tempOutputFiles.add(outputName);
            log('合并导出仅使用流复制分段与拼接，不进行重编码。', true);

            const copiedSegments = await extractCopySegments(segmentsWithFiles, mountFile, outputExt, tempOutputFiles);
            if (!copiedSegments || copiedSegments.length !== segmentsWithFiles.length) {
                throw new Error('视频分段提取失败');
            }

            const copyMergeErr = await mergeCopiedSegments(copiedSegments, segmentsWithFiles, outputName, tempOutputFiles);
            if (copyMergeErr !== 0) {
                throw new Error('视频合并失败');
            }

            const data = await AppState.ffmpeg.readFile(outputName);
            const mergedBlob = new Blob([data.buffer], { type: 'application/octet-stream' });
            downloadBlob(mergedBlob, `merged_${Math.floor(Date.now() / 1000)}.${outputExt}`);
            log('视频合并成功！', true);
            if (typeof showToast === 'function') showToast('合并视频导出成功', 'success');
        }
    } catch (err) {
        log(`[异常] ${err.message || err}`);
        console.error(err);
        if (typeof showToast === 'function') showToast(`导出失败: ${err.message || err}`, 'error');
    } finally {
        for (const filePath of tempOutputFiles) {
            await safeDeleteFile(filePath);
        }
        for (const { inputDir } of mountedInputs.values()) {
            await safeUnmountDir(inputDir);
        }
        log('任务完成，清理资源。', true);
        setExportBusy(false, '内核就绪');
    }
}

export async function exportSingleAudioSegment(vIdx, segId, index) {
    const seg = AppState.videoFiles[vIdx]?.segments.find((s) => s.id === segId);
    if (seg) {
        await processAudioExport(AppState.videoFiles[vIdx].file, [seg], [index]);
    }
}

export async function exportSingleVideoSegment(vIdx, segId, index) {
    const seg = AppState.videoFiles[vIdx]?.segments.find((s) => s.id === segId);
    if (seg) {
        await executeSmartVideoExport([{ ...seg, videoFile: AppState.videoFiles[vIdx].file }], [index], false);
    }
}

export function createRegionForVideo(videoIndex, start, end) {
    if (videoIndex !== AppState.currentVideoIndex) {
        saveCurrentSegments();
        switchToVideo(videoIndex);
        setTimeout(() => addRegionAtTime(start, end), 500);
    } else {
        addRegionAtTime(start, end);
    }
}
