import {
    extension_settings,
    renderExtensionTemplateAsync,
} from '../../../extensions.js';
import {
    eventSource,
    event_types,
    saveSettingsDebounced,
} from '../../../../script.js';
import { oai_settings } from '../../../openai.js';

const extensionName = 'JaniTavern-Extra';
const TEMPERATURE_MIN = 0;
const TEMPERATURE_MAX = 2;
const MAX_TOKENS_MIN = 1;
const MAX_TOKENS_MAX = 128000;
const SYNC_TIMEOUT_MS = 12000;
const HELPER_TIMEOUT_MS = 135000;

const state = {
    busy: false,
    syncController: null,
    syncSequence: 0,
};

function getStoredSettings() {
    if (!extension_settings[extensionName] || typeof extension_settings[extensionName] !== 'object') {
        extension_settings[extensionName] = {};
    }
    return extension_settings[extensionName];
}

function clampNumber(value, min, max, fallback) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
}

function clampTemperature(value, fallback = 1) {
    return Math.round(clampNumber(value, TEMPERATURE_MIN, TEMPERATURE_MAX, fallback) * 100) / 100;
}

function clampMaxTokens(value, fallback = 2048) {
    return Math.round(clampNumber(value, MAX_TOKENS_MIN, MAX_TOKENS_MAX, fallback));
}

function formatTemperature(value) {
    return String(Math.round(Number(value) * 100) / 100);
}

function loadSettings() {
    const stored = getStoredSettings();
    const fallbackTemperature = clampTemperature(oai_settings?.temp_openai, 1);
    const fallbackMaxTokens = clampMaxTokens(oai_settings?.openai_max_tokens, 2048);
    const settings = {
        showEnhance: stored.showEnhance !== false,
        showWrite: stored.showWrite !== false,
        apiKey: typeof stored.apiKey === 'string' ? stored.apiKey.trim() : '',
        temperature: stored.temperature === undefined || stored.temperature === null
            ? fallbackTemperature
            : clampTemperature(stored.temperature, fallbackTemperature),
        maxTokens: stored.maxTokens === undefined || stored.maxTokens === null
            ? fallbackMaxTokens
            : clampMaxTokens(stored.maxTokens, fallbackMaxTokens),
    };
    extension_settings[extensionName] = settings;
    return settings;
}

function notify(level, message) {
    try {
        if (typeof toastr !== 'undefined' && typeof toastr[level] === 'function') {
            toastr[level](message, 'JaniTavern Extra', { timeOut: 6000, preventDuplicates: true });
            return;
        }
    } catch {
        // Fall through to console.
    }
    if (level === 'error' || level === 'warning') {
        console.warn(`[${extensionName}] ${message}`);
    } else {
        console.info(`[${extensionName}] ${message}`);
    }
}

function formatError(error) {
    const raw = typeof error === 'string' ? error : error?.message || 'Unknown error';
    const cleaned = String(raw).replace(/\s+/g, ' ').trim();
    return cleaned.length > 320 ? `${cleaned.slice(0, 317)}...` : cleaned;
}

function getTextarea() {
    return document.getElementById('send_textarea');
}

function setActionStatus(tone, text) {
    const status = document.getElementById('jt_extra_status');
    if (!status) return;
    status.textContent = text || '';
    status.dataset.state = tone || '';
}

function setSyncStatus(tone, text) {
    const status = document.getElementById('jt_extra_sync_status');
    if (!status) return;
    status.textContent = text;
    status.dataset.state = tone;
}

function updateButtonVisibility() {
    const settings = getStoredSettings();
    const row = document.getElementById('jt_extra_actions');
    const enhance = document.getElementById('jt_extra_enhance');
    const write = document.getElementById('jt_extra_write');
    if (!row || !enhance || !write) return;

    const showEnhance = settings.showEnhance !== false;
    const showWrite = settings.showWrite !== false;
    enhance.classList.toggle('jt-extra-hidden', !showEnhance);
    write.classList.toggle('jt-extra-hidden', !showWrite);
    row.classList.toggle('jt-extra-hidden', !showEnhance && !showWrite);
}

function setBusy(busy) {
    state.busy = busy;
    const row = document.getElementById('jt_extra_actions');
    if (row) {
        row.classList.toggle('is-busy', busy);
        row.setAttribute('aria-busy', String(busy));
    }
    document.querySelectorAll('.jt-extra-button').forEach((button) => {
        button.disabled = busy;
    });
}

function renderSettingsUI() {
    const settings = getStoredSettings();
    const enhanceToggle = document.getElementById('jt_extra_show_enhance');
    const writeToggle = document.getElementById('jt_extra_show_write');
    const temperatureInput = document.getElementById('jt_extra_temperature');
    const maxTokensInput = document.getElementById('jt_extra_max_tokens');
    const apiKeyInput = document.getElementById('jt_extra_api_key');

    if (enhanceToggle) enhanceToggle.checked = settings.showEnhance !== false;
    if (writeToggle) writeToggle.checked = settings.showWrite !== false;
    if (apiKeyInput && document.activeElement !== apiKeyInput) {
        apiKeyInput.value = settings.apiKey || '';
    }
    if (temperatureInput && document.activeElement !== temperatureInput) {
        temperatureInput.value = formatTemperature(settings.temperature);
    }
    if (maxTokensInput && document.activeElement !== maxTokensInput) {
        maxTokensInput.value = String(settings.maxTokens);
    }
}

function applyGenerationSettingsToSt() {
    const settings = getStoredSettings();
    oai_settings.temp_openai = settings.temperature;
    oai_settings.openai_max_tokens = settings.maxTokens;

    const temperatureRange = document.getElementById('temp_openai');
    const temperatureCounter = document.getElementById('temp_counter_openai');
    const maxTokensInput = document.getElementById('openai_max_tokens');
    if (temperatureRange) temperatureRange.value = String(settings.temperature);
    if (temperatureCounter) temperatureCounter.value = settings.temperature.toFixed(2);
    if (maxTokensInput) maxTokensInput.value = String(settings.maxTokens);

    saveSettingsDebounced();
}

function syncFromSt() {
    const settings = getStoredSettings();
    const nextTemperature = clampTemperature(oai_settings.temp_openai, settings.temperature);
    const nextMaxTokens = clampMaxTokens(oai_settings.openai_max_tokens, settings.maxTokens);
    if (nextTemperature === settings.temperature && nextMaxTokens === settings.maxTokens) return;

    settings.temperature = nextTemperature;
    settings.maxTokens = nextMaxTokens;
    renderSettingsUI();
    saveSettingsDebounced();
    scheduleJaniTavernSync();
}

function getJaniTavernBaseUrl() {
    const customUrl = String(oai_settings?.custom_url || '').trim();
    if (oai_settings?.chat_completion_source === 'custom' && /^https?:\/\//i.test(customUrl)) {
        try {
            const url = new URL(customUrl);
            const basePath = url.pathname.replace(/\/+$/, '').replace(/\/v1$/i, '');
            return `${url.origin}${basePath}`;
        } catch {
            // Fall back to the default local bridge address.
        }
    }
    return 'http://127.0.0.1:7777';
}

function getBridgeHeaders(extra = {}) {
    const headers = { ...extra };
    const apiKey = String(getStoredSettings().apiKey || '').trim();
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;
    return headers;
}

function describeEffectiveSettings(effective) {
    const parts = [];
    if (typeof effective?.temperature === 'number' && Number.isFinite(effective.temperature)) {
        parts.push(`temperature ${formatTemperature(effective.temperature)}`);
    }
    if (typeof effective?.maxNewTokens === 'number' && Number.isFinite(effective.maxNewTokens)) {
        parts.push(`max tokens ${effective.maxNewTokens}`);
    }
    return parts.join(', ');
}

let syncTimer = null;

function scheduleJaniTavernSync() {
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = window.setTimeout(() => {
        syncTimer = null;
        syncToJaniTavern();
    }, 250);
}

async function syncToJaniTavern() {
    const settings = getStoredSettings();
    const baseUrl = getJaniTavernBaseUrl();
    const sequence = ++state.syncSequence;

    if (state.syncController) state.syncController.abort();
    const controller = new AbortController();
    state.syncController = controller;
    const timeout = window.setTimeout(() => controller.abort(), SYNC_TIMEOUT_MS);

    setSyncStatus('checking', 'Syncing generation settings...');

    try {
        const response = await fetch(`${baseUrl}/jani/generation-settings`, {
            method: 'POST',
            headers: getBridgeHeaders({ 'content-type': 'application/json' }),
            body: JSON.stringify({
                temperature: settings.temperature,
                maxTokens: settings.maxTokens,
            }),
            signal: controller.signal,
            cache: 'no-store',
        });

        let payload = null;
        try {
            payload = await response.json();
        } catch {
            payload = null;
        }

        if (!response.ok) {
            if (response.status === 404) {
                const error = new Error('JaniTavern did not recognize the sync endpoint. Restart JaniTavern to load the new version.');
                error.code = 'OLD_APP';
                throw error;
            }
            const detail = payload?.error?.message
                || (response.status === 401
                    ? 'Enter the JaniTavern API key in JaniTavern Extra, then click Sync now.'
                    : response.status === 403
                        ? 'Turn on "Allow connections from other devices on my local network" in JaniTavern, then click Sync now.'
                        : `JaniTavern returned ${response.status}`);
            throw new Error(detail);
        }

        if (sequence !== state.syncSequence) return false;
        if (payload?.effective?.source !== 'janitorai') {
            setSyncStatus('error', 'Saved in JaniTavern, but JanitorAI did not confirm the change. Restart JaniTavern and click Sync now.');
            return false;
        }
        const summary = describeEffectiveSettings(payload.effective);
        setSyncStatus('ok', summary
            ? `Synced. JanitorAI is using ${summary}.`
            : 'Synced with JanitorAI.');
        return true;
    } catch (error) {
        if (sequence !== state.syncSequence) return false;
        const isTimeout = error?.name === 'AbortError';
        const reason = error?.code === 'OLD_APP'
            ? error.message
            : isTimeout
                ? 'JaniTavern did not answer in time.'
                : (error?.message || 'Could not reach JaniTavern.');
        setSyncStatus('error', `Not synced: ${reason} Keep JaniTavern open, then click Sync now.`);
        return false;
    } finally {
        clearTimeout(timeout);
        if (state.syncController === controller) state.syncController = null;
    }
}

function handleTemperatureChange() {
    const input = document.getElementById('jt_extra_temperature');
    if (!input) return;
    const settings = getStoredSettings();
    const raw = input.value.trim();
    const parsed = Number(raw);
    if (raw === '' || !Number.isFinite(parsed) || parsed < TEMPERATURE_MIN || parsed > TEMPERATURE_MAX) {
        input.value = formatTemperature(settings.temperature);
        notify('error', 'Temperature must be a number from 0 to 2.');
        return;
    }
    settings.temperature = Math.round(parsed * 100) / 100;
    input.value = formatTemperature(settings.temperature);
    saveSettingsDebounced();
    applyGenerationSettingsToSt();
    scheduleJaniTavernSync();
}

function handleMaxTokensChange() {
    const input = document.getElementById('jt_extra_max_tokens');
    if (!input) return;
    const settings = getStoredSettings();
    const raw = input.value.trim();
    const parsed = Number(raw);
    if (raw === '' || !Number.isInteger(parsed) || parsed < MAX_TOKENS_MIN || parsed > MAX_TOKENS_MAX) {
        input.value = String(settings.maxTokens);
        notify('error', `Max response tokens must be a whole number from ${MAX_TOKENS_MIN} to ${MAX_TOKENS_MAX}.`);
        return;
    }
    settings.maxTokens = parsed;
    input.value = String(settings.maxTokens);
    saveSettingsDebounced();
    applyGenerationSettingsToSt();
    scheduleJaniTavernSync();
}

function bindSettingsEvents() {
    const enhanceToggle = document.getElementById('jt_extra_show_enhance');
    const writeToggle = document.getElementById('jt_extra_show_write');
    const temperatureInput = document.getElementById('jt_extra_temperature');
    const maxTokensInput = document.getElementById('jt_extra_max_tokens');
    const syncNow = document.getElementById('jt_extra_sync_now');
    const apiKeyInput = document.getElementById('jt_extra_api_key');

    apiKeyInput?.addEventListener('change', () => {
        const settings = getStoredSettings();
        settings.apiKey = apiKeyInput.value.trim();
        apiKeyInput.value = settings.apiKey;
        saveSettingsDebounced();
        scheduleJaniTavernSync();
    });

    enhanceToggle?.addEventListener('change', () => {
        const settings = getStoredSettings();
        settings.showEnhance = enhanceToggle.checked;
        saveSettingsDebounced();
        updateButtonVisibility();
    });

    writeToggle?.addEventListener('change', () => {
        const settings = getStoredSettings();
        settings.showWrite = writeToggle.checked;
        saveSettingsDebounced();
        updateButtonVisibility();
    });

    temperatureInput?.addEventListener('change', handleTemperatureChange);
    maxTokensInput?.addEventListener('change', handleMaxTokensChange);

    syncNow?.addEventListener('click', async () => {
        if (syncNow.disabled) return;
        syncNow.disabled = true;
        syncNow.setAttribute('aria-busy', 'true');
        try {
            applyGenerationSettingsToSt();
            await syncToJaniTavern();
        } finally {
            syncNow.disabled = false;
            syncNow.removeAttribute('aria-busy');
        }
    });
}

async function ensureSettingsPanel() {
    const container = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (!container) {
        console.warn(`[${extensionName}] Could not find the extension settings container.`);
        return;
    }
    if (document.getElementById('jt_extra_settings')) return;
    const html = await renderExtensionTemplateAsync(`third-party/${extensionName}`, 'settings');
    container.insertAdjacentHTML('beforeend', html);
    bindSettingsEvents();
}

function ensureActionRow() {
    if (document.getElementById('jt_extra_actions')) return;
    const sendForm = document.getElementById('send_form');
    const nonQRFormItems = document.getElementById('nonQRFormItems');
    if (!sendForm || !nonQRFormItems) {
        console.warn(`[${extensionName}] Could not find the message form to place the helper buttons.`);
        return;
    }

    const row = document.createElement('div');
    row.id = 'jt_extra_actions';
    row.className = 'jt-extra-actions';
    row.innerHTML = `
        <button type="button" id="jt_extra_enhance" class="jt-extra-button" title="Polish the draft in the message box with JanitorAI">
            <i class="fa-solid fa-pen-to-square" aria-hidden="true"></i>
            <span>Enhance my draft</span>
        </button>
        <button type="button" id="jt_extra_write" class="jt-extra-button" title="Turn your note in the message box into a message with JanitorAI">
            <i class="fa-solid fa-feather-pointed" aria-hidden="true"></i>
            <span>Write something for me</span>
        </button>
        <span id="jt_extra_status" class="jt-extra-status" role="status" aria-live="polite"></span>
    `;
    nonQRFormItems.parentNode.insertBefore(row, nonQRFormItems.nextSibling);

    document.getElementById('jt_extra_enhance')?.addEventListener('click', handleEnhanceClick);
    document.getElementById('jt_extra_write')?.addEventListener('click', handleWriteClick);
}

function setTextareaValue(text) {
    const textarea = getTextarea();
    if (!textarea) return false;
    textarea.value = text;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    textarea.focus();
    try {
        textarea.setSelectionRange(text.length, text.length);
    } catch {
        // Some textarea types do not support selection ranges.
    }
    return true;
}

async function requestHelper(action, draft) {
    const baseUrl = getJaniTavernBaseUrl();
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), HELPER_TIMEOUT_MS);

    try {
        let response;
        try {
            response = await fetch(`${baseUrl}/jani/helper`, {
                method: 'POST',
                headers: getBridgeHeaders({ 'content-type': 'application/json' }),
                body: JSON.stringify({ action, draft }),
                signal: controller.signal,
                cache: 'no-store',
            });
        } catch (error) {
            if (error?.name === 'AbortError') {
                throw new Error('JaniTavern did not answer in time. Check the JanitorAI window for the helper state.');
            }
            throw new Error('Could not reach JaniTavern. Make sure the JaniTavern app is open.');
        }

        let payload = null;
        try {
            payload = await response.json();
        } catch {
            payload = null;
        }

        if (!response.ok) {
            if (response.status === 404) {
                throw new Error('JaniTavern does not have the prompt helper endpoint. Restart JaniTavern to load the new version.');
            }
            const detail = payload?.error?.message
                || (response.status === 401
                    ? 'Enter the JaniTavern API key in JaniTavern Extra.'
                    : response.status === 403
                        ? 'Turn on "Allow connections from other devices on my local network" in JaniTavern.'
                        : `JaniTavern returned ${response.status}`);
            throw new Error(detail);
        }

        const text = typeof payload?.text === 'string' ? payload.text.trim() : '';
        if (!text) {
            throw new Error('JanitorAI finished the helper but returned an empty message.');
        }
        return text;
    } finally {
        clearTimeout(timeout);
    }
}

async function runHelper(mode, draft, originalInput) {
    if (state.busy) return;
    setBusy(true);
    setActionStatus('loading', mode === 'enhance'
        ? 'Enhancing your draft in JanitorAI...'
        : 'Writing as your persona in JanitorAI...');

    try {
        applyGenerationSettingsToSt();
        await syncToJaniTavern();
        const result = await requestHelper(mode, draft);

        const textarea = getTextarea();
        if (!textarea) throw new Error('The SillyTavern message box was not found.');
        if (textarea.value !== originalInput) {
            const message = 'The message box changed while JanitorAI was working, so the result was not inserted.';
            setActionStatus('error', message);
            notify('warning', message);
            return;
        }

        setTextareaValue(result);
        setActionStatus('ok', mode === 'enhance'
            ? 'Draft enhanced. Review it before sending.'
            : 'Message written. Review it before sending.');
    } catch (error) {
        const message = formatError(error);
        setActionStatus('error', `Helper failed: ${message}`);
        notify('error', `Helper failed: ${message}`);
    } finally {
        setBusy(false);
    }
}

function handleEnhanceClick() {
    const textarea = getTextarea();
    if (!textarea) {
        notify('error', 'Message box was not found.');
        return;
    }
    const originalInput = textarea.value;
    const draft = originalInput.trim();
    if (!draft) {
        const message = 'Write a draft in the message box first, then click Enhance my draft.';
        setActionStatus('error', message);
        notify('info', message);
        textarea.focus();
        return;
    }
    runHelper('enhance', draft, originalInput);
}

function handleWriteClick() {
    const textarea = getTextarea();
    if (!textarea) {
        notify('error', 'Message box was not found.');
        return;
    }
    const originalInput = textarea.value;
    const direction = originalInput.trim();
    if (!direction) {
        const message = 'Add an instruction or idea in the message box first, then click Write something for me.';
        setActionStatus('error', message);
        notify('info', message);
        textarea.focus();
        return;
    }
    runHelper('write', direction, originalInput);
}

function bindSillyTavernSettingEvents() {
    const handleStInput = (event) => {
        const target = event.target;
        if (!(target instanceof HTMLElement)) return;
        if (target.id === 'temp_openai' || target.id === 'temp_counter_openai' || target.id === 'openai_max_tokens') {
            window.setTimeout(syncFromSt, 0);
        }
    };
    document.addEventListener('input', handleStInput, true);
    document.addEventListener('change', handleStInput, true);
    eventSource.on(event_types.OAI_PRESET_CHANGED_AFTER, () => window.setTimeout(syncFromSt, 0));
}

jQuery(async () => {
    loadSettings();
    try {
        await ensureSettingsPanel();
    } catch (error) {
        console.error(`[${extensionName}] Could not render the settings panel:`, error);
    }
    ensureActionRow();
    bindSillyTavernSettingEvents();
    applyGenerationSettingsToSt();
    renderSettingsUI();
    updateButtonVisibility();
    syncToJaniTavern();
});
