export function openModal(modalOrId) {
    if (typeof document === 'undefined') return;
    const modal = typeof modalOrId === 'string' ? document.getElementById(modalOrId) : modalOrId;
    if (!modal) return;
    modal.classList.remove('is-hidden');
    modal.setAttribute('aria-hidden', 'false');
}

export function closeModal(modalOrId) {
    if (typeof document === 'undefined') return;
    const modal = typeof modalOrId === 'string' ? document.getElementById(modalOrId) : modalOrId;
    if (!modal) return;
    modal.classList.add('is-hidden');
    modal.setAttribute('aria-hidden', 'true');
}

export function closeAllModals() {
    if (typeof document === 'undefined') return;
    document.querySelectorAll('.modal-backdrop:not(.is-hidden)').forEach((modal) => {
        closeModal(modal);
    });
}

export function initModalDismissHandlers() {
    if (typeof document === 'undefined') return;
    document.addEventListener('click', (event) => {
        const closeTrigger = event.target.closest?.('[data-modal-close]');
        if (closeTrigger) {
            const modal = closeTrigger.closest('.modal-backdrop');
            if (modal) closeModal(modal);
            return;
        }
        if (event.target.classList?.contains('modal-backdrop')) {
            closeModal(event.target);
        }
    });
}
