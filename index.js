import {
    extension_settings,
    renderExtensionTemplateAsync,
} from '../../../extensions.js';
import {
    eventSource,
    event_types,
    generateRaw,
    saveSettingsDebounced,
    substituteParams,
} from '../../../../script.js';
import { oai_settings } from '../../../openai.js';

const extensionName = 'JaniTavern-Extra';
const TEMPERATURE_MIN = 0;
const TEMPERATURE_MAX = 2;
const MAX_TOKENS_MIN = 1;
const MAX_TOKENS_MAX = 128000;
const SYNC_TIMEOUT_MS = 4000;

const state = {
    busy: false,
    syncController: null,
    syncSequence: 0,
};

const PERSONA_RULE = [
    'You are ghostwriting a single message for {{user}} (the human player) in this roleplay chat.',
    'Write as {{user}}, in their persona and voice.',
    'Do not write as the character. Do not write the character\'s dialogue, thoughts, or actions, and do not continue the scene from the character\'s side.',
    'Return only {{user}}\'s message, with no preamble, labels, notes, explanations, or surrounding code fences.',
].join('\n');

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
    return cleaned.length > 240 ? `${cleaned.slice(0, 237)}...` : cleaned;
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

    if (enhanceToggle) enhanceToggle.checked = settings.showEnhance !== false;
    if (writeToggle) writeToggle.checked = settings.showWrite !== false;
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
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                temperature: settings.temperature,
                maxTokens: settings.maxTokens,
            }),
            signal: controller.signal,
            cache: 'no-store',
        });

        if (!response.ok) {
            if (response.status === 404) {
                const error = new Error('JaniTavern did not recognize the sync endpoint. Restart JaniTavern to load the new version.');
                error.code = 'OLD_APP';
                throw error;
            }
            if (response.status === 401) {
                const error = new Error('JaniTavern did not accept the settings change. Restart JaniTavern once to load the new version.');
                error.code = 'OLD_APP';
                throw error;
            }
            if (response.status === 403) {
                throw new Error('JaniTavern only accepts generation changes from SillyTavern on this computer.');
            }
            let detail = '';
            try {
                const payload = await response.json();
                if (payload?.error?.message) detail = `: ${payload.error.message}`;
            } catch {
                // Ignore non-JSON error bodies.
            }
            throw new Error(`JaniTavern returned ${response.status}${detail}`);
        }

        await response.json().catch(() => null);
        if (sequence !== state.syncSequence) return false;
        setSyncStatus('ok', 'Synced with JaniTavern. Temperature and max tokens apply to the next request.');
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
        <button type="button" id="jt_extra_enhance" class="jt-extra-button" title="Polish the draft in the message box as your persona">
            <i class="fa-solid fa-pen-to-square" aria-hidden="true"></i>
            <span>Enhance my draft</span>
        </button>
        <button type="button" id="jt_extra_write" class="jt-extra-button" title="Turn your note in the message box into a message written as your persona">
            <i class="fa-solid fa-feather-pointed" aria-hidden="true"></i>
            <span>Write something for me</span>
        </button>
        <span id="jt_extra_status" class="jt-extra-status" role="status" aria-live="polite"></span>
    `;
    nonQRFormItems.parentNode.insertBefore(row, nonQRFormItems.nextSibling);

    document.getElementById('jt_extra_enhance')?.addEventListener('click', handleEnhanceClick);
    document.getElementById('jt_extra_write')?.addEventListener('click', handleWriteClick);
}

function buildEnhancePrompt(draft) {
    return [
        '[Writing task: polish the user\'s draft]',
        PERSONA_RULE,
        '',
        'Rewrite and polish the draft message below. Keep the same meaning, intent, persona, point of view, tense, and approximate length. Improve grammar, wording, flow, and clarity without changing what the user is trying to say or do.',
        '',
        'Draft:',
        '"""',
        draft,
        '"""',
        '',
        'Return only the polished message.',
    ].join('\n');
}

function buildWritePrompt(direction) {
    return [
        '[Writing task: write the user\'s next message]',
        PERSONA_RULE,
        '',
        'Write the user\'s next message for the current scene using the direction below. Turn it into a natural, in-character message from the user. If the direction is already written like a line the user wants to say, keep its intent and voice. If it is an instruction or brief, carry it out as the user\'s message.',
        '',
        'Direction from the user:',
        '"""',
        direction,
        '"""',
        '',
        'Return only the user\'s message.',
    ].join('\n');
}

function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cleanGeneratedText(text) {
    let output = String(text ?? '').trim();
    const fenced = output.match(/^```(?:[a-zA-Z0-9_-]+)?\s*\n?([\s\S]*?)\n?```$/);
    if (fenced) output = fenced[1].trim();

    const userName = String(substituteParams('{{user}}') ?? '').trim();
    const labelPatterns = ['User', 'user'];
    if (userName) labelPatterns.push(userName);
    const labelPrefix = labelPatterns.map(escapeRegExp).join('|');
    output = output.replace(new RegExp(`^(?:${labelPrefix}):\\s*`, 'i'), '').trim();
    return output;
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

async function runHelper(mode, prompt, originalInput) {
    if (state.busy) return;
    setBusy(true);
    setActionStatus('loading', mode === 'enhance' ? 'Enhancing your draft...' : 'Writing as your persona...');

    try {
        applyGenerationSettingsToSt();
        await syncToJaniTavern();
        const raw = await generateRaw({ prompt, api: null, trimNames: false });
        const result = cleanGeneratedText(raw);
        if (!result) throw new Error('The model returned an empty message.');

        const textarea = getTextarea();
        if (!textarea) throw new Error('Message box was not found.');
        if (textarea.value !== originalInput) {
            const message = 'The message box changed while generating, so the result was not inserted.';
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
        setActionStatus('error', `Generation failed: ${message}`);
        notify('error', `Generation failed: ${message}`);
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
    runHelper('enhance', buildEnhancePrompt(draft), originalInput);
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
    runHelper('write', buildWritePrompt(direction), originalInput);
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
