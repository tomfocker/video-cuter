import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './helpers/module-loader.mjs';

test('resolveInitialPluginState keeps pure default empty when nothing is enabled', () => {
    const { resolveInitialPluginState } = loadModule(
        path.resolve('src/core/plugin-host.js'),
        {
            AppState: {},
            events: { emit() {} },
            escapeHTML: (v) => v,
            icon: () => '',
            console
        },
        ['resolveInitialPluginState']
    );

    const storage = { getItem() { return null; } };
    assert.deepEqual(
        resolveInitialPluginState({
            runtimeConfig: { plugins: { speech: false } },
            search: '',
            storage
        }),
        []
    );
});

test('resolveInitialPluginState supports query params, config, and stored preferences', () => {
    const { resolveInitialPluginState } = loadModule(
        path.resolve('src/core/plugin-host.js'),
        {
            AppState: {},
            events: { emit() {} },
            escapeHTML: (v) => v,
            icon: () => '',
            console
        },
        ['resolveInitialPluginState']
    );

    const storage = {
        getItem() { return JSON.stringify(['speech']); }
    };

    assert.deepEqual(
        resolveInitialPluginState({
            runtimeConfig: { plugins: { speech: false } },
            search: '?plugins=speech,review',
            storage
        }),
        ['speech', 'review']
    );
});

test('workbench modes registry supports extending future modes cleanly', () => {
    const emitted = [];
    const appState = { activeMode: 'clip' };
    const { registerMode, activateMode, getModes, resetModes } = loadModule(
        path.resolve('src/core/workbench-modes.js'),
        {
            AppState: appState,
            events: { emit(name, payload) { emitted.push({ name, payload }); } },
            escapeHTML: (v) => v,
            icon: () => ''
        },
        ['registerMode', 'activateMode', 'getModes', 'resetModes']
    );

    resetModes();
    let reviewActivated = 0;
    let clipDeactivated = 0;

    registerMode({
        id: 'clip',
        label: '剪辑工作台',
        onDeactivate() { clipDeactivated++; }
    });
    registerMode({
        id: 'review',
        label: '审片标注',
        onActivate() { reviewActivated++; }
    });

    assert.equal(getModes().length, 2);
    assert.equal(activateMode('review'), true);
    assert.equal(appState.activeMode, 'review');
    assert.equal(clipDeactivated, 1);
    assert.equal(reviewActivated, 1);
    assert.equal(emitted[0]?.name, 'mode:changed');
    assert.deepEqual(emitted[0]?.payload, { previousMode: 'clip', activeMode: 'review' });
});

test('event bus isolates throwing plugin listeners from core listeners', () => {
    const { events } = loadModule(
        path.resolve('src/core/events.js'),
        { console: { error() {} } },
        ['events']
    );

    events.clear();
    const calls = [];
    events.on('test:evt', () => { throw new Error('plugin crashed'); });
    events.on('test:evt', (payload) => { calls.push(payload.value); });

    events.emit('test:evt', { value: 42 });
    assert.deepEqual(calls, [42]);
});
