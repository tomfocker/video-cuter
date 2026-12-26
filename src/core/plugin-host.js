import { AppState } from './state.js';
import { events } from './events.js';
import { escapeHTML } from './utils.js';
import { icon } from '../ui/icons.js';

const STORAGE_KEY = 'videoCuter.enabledPlugins';

export function parseEnabledPluginsFromQuery(search = '') {
    const query = String(search || '').replace(/^\?/, '');
    if (!query) return [];
    const params = new URLSearchParams(query);
    const result = new Set();

    const rawPlugins = params.get('plugins');
    if (rawPlugins) {
        rawPlugins
            .split(',')
            .map((item) => item.trim().toLowerCase())
            .filter(Boolean)
            .forEach((id) => result.add(id));
    }

    if (params.get('speech') === '1' || params.get('speech') === 'true') {
        result.add('speech');
    }

    return [...result];
}

export function resolveInitialPluginState({
    runtimeConfig = {},
    search = '',
    storage = typeof localStorage !== 'undefined' ? localStorage : null
} = {}) {
    const enabled = new Set();

    const configPlugins = runtimeConfig?.plugins || {};
    Object.entries(configPlugins).forEach(([id, isEnabled]) => {
        if (isEnabled) enabled.add(id);
    });

    if (storage && typeof storage.getItem === 'function') {
        try {
            const raw = storage.getItem(STORAGE_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) {
                    parsed.forEach((id) => {
                        if (typeof id === 'string' && id.trim()) enabled.add(id.trim());
                    });
                }
            }
        } catch (error) {
            console.warn('[plugins] failed to parse stored plugin list:', error);
        }
    }

    parseEnabledPluginsFromQuery(search).forEach((id) => enabled.add(id));
    return [...enabled];
}

export function createPluginHost(createContext) {
    const catalog = new Map();
    const mounted = new Map();
    const inspectorTabs = new Map();
    const slotElements = new Map();

    function persistEnabledPlugins() {
        if (typeof localStorage === 'undefined') return;
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify([...mounted.keys()]));
        } catch (error) {
            console.warn('[plugins] failed to persist enabled plugins:', error);
        }
    }

    function activateInspectorTab(tabId) {
        AppState.activeInspectorTab = tabId;
        if (typeof document === 'undefined') return;

        document.querySelectorAll('#inspectorTabs [data-inspector-tab]').forEach((btn) => {
            const isActive = btn.dataset.inspectorTab === tabId;
            btn.classList.toggle('is-active', isActive);
            btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
        });

        document.querySelectorAll('#inspectorPanes [data-inspector-pane]').forEach((pane) => {
            const isActive = pane.dataset.inspectorPane === tabId;
            pane.classList.toggle('is-hidden', !isActive);
        });

        events.emit('inspector:tab-changed', { tabId });
    }

    function syncInspectorTabBarVisibility() {
        if (typeof document === 'undefined') return;
        const tabBar = document.getElementById('inspectorTabs');
        if (!tabBar) return;
        const tabButtons = tabBar.querySelectorAll('[data-inspector-tab]');
        tabBar.classList.toggle('is-single-tab', tabButtons.length <= 1);
    }

    function registerInspectorTab({ id, label, iconName = 'file-text', element }) {
        if (typeof document === 'undefined') return () => {};
        const tabBar = document.getElementById('inspectorTabs');
        const panes = document.getElementById('inspectorPanes');
        if (!tabBar || !panes) return () => {};

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'inspector-tab';
        btn.dataset.inspectorTab = id;
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', 'false');
        btn.innerHTML = `${icon(iconName, 'icon icon-sm')}<span>${escapeHTML(label)}</span>`;
        btn.addEventListener('click', () => activateInspectorTab(id));

        const pane = document.createElement('div');
        pane.className = 'inspector-pane is-hidden';
        pane.dataset.inspectorPane = id;
        if (typeof element === 'string') {
            pane.innerHTML = element;
        } else if (element instanceof Node) {
            pane.appendChild(element);
        }

        tabBar.appendChild(btn);
        panes.appendChild(pane);
        inspectorTabs.set(id, { btn, pane });
        syncInspectorTabBarVisibility();

        return () => {
            btn.remove();
            pane.remove();
            inspectorTabs.delete(id);
            if (AppState.activeInspectorTab === id) {
                activateInspectorTab('segments');
            }
            syncInspectorTabBarVisibility();
        };
    }

    function mountSlotElement(slotId, key, element) {
        if (typeof document === 'undefined') return () => {};
        const host = document.getElementById(slotId);
        if (!host) return () => {};

        let node = element;
        if (typeof element === 'string') {
            const wrapper = document.createElement('div');
            wrapper.className = 'plugin-slot-wrapper';
            wrapper.innerHTML = element;
            node = wrapper;
        }

        host.appendChild(node);
        slotElements.set(key, node);

        return () => {
            node.remove();
            slotElements.delete(key);
        };
    }

    function registerPlugin(descriptor) {
        if (!descriptor || !descriptor.id || typeof descriptor.load !== 'function') {
            throw new Error('Plugin descriptor requires id and load()');
        }
        catalog.set(descriptor.id, descriptor);
    }

    async function enablePlugin(id, { persist = true } = {}) {
        const descriptor = catalog.get(id);
        if (!descriptor) {
            throw new Error(`Unknown plugin: ${id}`);
        }
        if (mounted.has(id)) {
            return true;
        }

        const cleanups = [];
        const pluginModule = await descriptor.load();
        const plugin = pluginModule.default || pluginModule;
        const baseContext = typeof createContext === 'function' ? createContext() : {};

        const ctx = {
            ...baseContext,
            slots: {
                registerInspectorTab(tabOptions) {
                    const dispose = registerInspectorTab(tabOptions);
                    cleanups.push(dispose);
                    return dispose;
                },
                activateInspectorTab,
                mountToolbar(key, element) {
                    const dispose = mountSlotElement('transportPluginSlot', `toolbar:${id}:${key}`, element);
                    cleanups.push(dispose);
                    return dispose;
                },
                mountModal(key, element) {
                    const dispose = mountSlotElement('pluginModalHost', `modal:${id}:${key}`, element);
                    cleanups.push(dispose);
                    return dispose;
                }
            }
        };

        const teardown = await plugin.mount(ctx);
        mounted.set(id, {
            plugin,
            cleanups,
            teardown: typeof teardown === 'function' ? teardown : null
        });

        if (persist) persistEnabledPlugins();
        events.emit('plugin:changed', { id, enabled: true });
        return true;
    }

    async function disablePlugin(id, { persist = true } = {}) {
        const record = mounted.get(id);
        if (!record) return false;

        try {
            if (record.teardown) {
                await record.teardown();
            }
        } finally {
            record.cleanups.forEach((fn) => {
                try { fn(); } catch (error) { console.warn('[plugins] slot cleanup error:', error); }
            });
            mounted.delete(id);
            if (persist) persistEnabledPlugins();
            events.emit('plugin:changed', { id, enabled: false });
        }
        return true;
    }

    function isEnabled(id) {
        return mounted.has(id);
    }

    function listCatalog() {
        return [...catalog.values()].map((item) => ({
            id: item.id,
            name: item.name,
            description: item.description,
            enabled: mounted.has(item.id)
        }));
    }

    function bindBuiltInTabs() {
        if (typeof document === 'undefined') return;
        document.querySelectorAll('#inspectorTabs [data-inspector-tab]').forEach((btn) => {
            btn.addEventListener('click', () => activateInspectorTab(btn.dataset.inspectorTab));
        });
        syncInspectorTabBarVisibility();
    }

    return {
        registerPlugin,
        enablePlugin,
        disablePlugin,
        isEnabled,
        listCatalog,
        activateInspectorTab,
        bindBuiltInTabs
    };
}
