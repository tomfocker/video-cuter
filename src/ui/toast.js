import { escapeHTML } from '../core/utils.js';
import { icon } from './icons.js';

const TONE_ICONS = {
    info: 'info',
    success: 'check',
    warning: 'alert-circle',
    error: 'alert-circle'
};

export function showToast(message, tone = 'info', duration = 3000) {
    if (typeof document === 'undefined') return;
    const host = document.getElementById('toastContainer');
    if (!host) return;

    const toast = document.createElement('div');
    toast.className = `toast toast-${tone}`;
    toast.setAttribute('role', 'status');
    toast.innerHTML = `
        <span class="toast-icon">${icon(TONE_ICONS[tone] || 'info', 'icon icon-sm')}</span>
        <span class="toast-message">${escapeHTML(message)}</span>
    `;

    host.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('is-visible'));

    const remove = () => {
        toast.classList.remove('is-visible');
        setTimeout(() => toast.remove(), 220);
    };

    const timer = setTimeout(remove, duration);
    toast.addEventListener('click', () => {
        clearTimeout(timer);
        remove();
    });
}
