import { downloadBlob } from '../../core/utils.js';

export function formatSrtTime(seconds) {
    const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
    const hours = Math.floor(safe / 3600);
    const minutes = Math.floor((safe % 3600) / 60);
    const secs = Math.floor(safe % 60);
    const ms = Math.floor((safe % 1) * 1000);
    return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')},${ms.toString().padStart(3, '0')}`;
}

export function getRenderableChunks(transcriptionResult) {
    if (!transcriptionResult) return [];
    if (Array.isArray(transcriptionResult.displayChunks) && transcriptionResult.displayChunks.length > 0) {
        return transcriptionResult.displayChunks;
    }
    if (Array.isArray(transcriptionResult.chunks) && transcriptionResult.chunks.length > 0) {
        return transcriptionResult.chunks;
    }
    return [];
}

export function generateSrtContent(transcriptionResult) {
    const chunks = getRenderableChunks(transcriptionResult);
    if (chunks.length === 0) return null;

    const hasSubtitleStyleChunks =
        Array.isArray(transcriptionResult?.displayChunks) && transcriptionResult.displayChunks.length > 0;
    if (hasSubtitleStyleChunks) {
        return chunks
            .filter((chunk) => chunk?.text && Array.isArray(chunk.timestamp))
            .map((chunk, index) => {
                const [start, end] = chunk.timestamp;
                return `${index + 1}\n${formatSrtTime(start)} --> ${formatSrtTime(end)}\n${chunk.text.trim()}\n`;
            })
            .join('\n');
    }

    let srtContent = '';
    let subtitleIndex = 1;
    let currentText = '';
    let currentStart = null;
    let currentEnd = null;
    const maxChars = 15;
    const punctChars = ['。', '？', '！', '，', '.', '?', '!', ','];

    const flushSubtitle = () => {
        if (currentText.trim()) {
            let text = currentText.trim();
            while (punctChars.includes(text.charAt(text.length - 1))) {
                text = text.slice(0, -1);
            }
            if (text) {
                srtContent += `${subtitleIndex}\n`;
                srtContent += `${formatSrtTime(currentStart)} --> ${formatSrtTime(currentEnd)}\n`;
                srtContent += `${text}\n\n`;
                subtitleIndex++;
            }
        }
        currentText = '';
        currentStart = null;
    };

    chunks.forEach((chunk, idx) => {
        const text = chunk.text || '';
        const start = chunk.timestamp[0];
        const end = chunk.timestamp[1];

        if (currentStart === null) currentStart = start;
        currentEnd = end;
        currentText += text;

        const shouldFlush =
            punctChars.includes(text) || currentText.length >= maxChars || idx === chunks.length - 1;
        if (shouldFlush) {
            flushSubtitle();
        }
    });

    return srtContent;
}

export function resolveSrtContent(transcriptionResult) {
    if (transcriptionResult?.srt) {
        return transcriptionResult.srt;
    }
    return generateSrtContent(transcriptionResult);
}

export function downloadSrt(transcriptionResult) {
    const srtContent = resolveSrtContent(transcriptionResult);
    if (!srtContent) return false;
    downloadBlob(new Blob([srtContent], { type: 'text/plain;charset=utf-8' }), `subtitle_${Date.now()}.srt`);
    return true;
}

export function downloadBilingualSrt(bilingualSrtContent) {
    if (!bilingualSrtContent) return false;
    downloadBlob(
        new Blob([bilingualSrtContent], { type: 'text/plain;charset=utf-8' }),
        `bilingual_subtitle_${Date.now()}.srt`
    );
    return true;
}
