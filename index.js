import {
    extension_settings,
    renderExtensionTemplateAsync,
} from '../../../extensions.js';
import {
    Generate,
    chat,
    chat_metadata,
    characters,
    doNewChat,
    eventSource,
    event_types,
    getCharacters,
    getOverswipeBehavior,
    getRequestHeaders,
    isGenerating,
    isMessageSwipeable,
    messageEdit,
    name1,
    openCharacterChat,
    saveSettingsDebounced,
    swipe,
    swipeState,
    this_chid,
} from '../../../../script.js';
import { selected_group } from '../../../group-chats.js';
import { OVERSWIPE_BEHAVIOR, SWIPE_DIRECTION, SWIPE_SOURCE, SWIPE_STATE } from '../../../constants.js';
import { oai_settings } from '../../../openai.js';

const extensionName = 'JaniTavern-Extra';
const TEMPERATURE_MIN = 0;
const TEMPERATURE_MAX = 2;
const MAX_TOKENS_MIN = 1;
const MAX_TOKENS_MAX = 128000;
const SYNC_TIMEOUT_MS = 12000;
const HELPER_TIMEOUT_MS = 135000;
const EDIT_TIMEOUT_MS = 45000;
const NEW_CHAT_TIMEOUT_MS = 30000;
const IMPORT_CHAT_TIMEOUT_MS = 60000;
const SWIPE_NAV_TIMEOUT_MS = 15000;
const CHAR_SCAN_REQUEST_TIMEOUT_MS = 20000;
const CHAR_SCAN_POLL_INTERVAL_MS = 400;
const CHAR_SCAN_TIMEOUT_MS = 10 * 60 * 1000;
const CHARACTER_PORTRAIT_WIDTH = 512;
const CHARACTER_PORTRAIT_HEIGHT = 768;

const state = {
    busy: false,
    menuOpen: false,
    syncController: null,
    syncSequence: 0,
    appSettings: null,
    appSettingsLoaded: false,
    appSettingsBusy: false,
    appSettingsController: null,
    appSettingsSequence: 0,
    liveEditPendingId: null,
    liveEditInFlight: 0,
    liveEditRefreshTimer: null,
    swipeNavRetryTimer: null,
    swipeNavRetryCount: 0,
    chatManagerOpen: false,
    chatManagerTab: 'characters',
    managerReturnFocus: null,
    characterScan: {
        status: 'idle',
        jobId: null,
        pollToken: 0,
        progress: null,
        result: null,
        error: '',
        selected: new Set(),
        importResults: {},
        importing: false,
        importProgress: null,
        importSummary: null,
    },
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
        showOpenNewChat: stored.showOpenNewChat !== false,
        showImportCurrentChat: stored.showImportCurrentChat !== false,
        showEnhance: stored.showEnhance !== false,
        showWrite: stored.showWrite !== false,
        showSwipe: stored.showSwipe !== false,
        showContinue: stored.showContinue !== false,
        showLiveEdit: stored.showLiveEdit !== false,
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

function setMenuOpen(open) {
    const toggle = document.getElementById('jt_extra_toggle');
    const menu = document.getElementById('jt_extra_menu');
    if (!toggle || !menu) return;
    state.menuOpen = Boolean(open) && !state.busy;
    menu.classList.toggle('jt-extra-hidden', !state.menuOpen);
    toggle.classList.toggle('is-open', state.menuOpen);
    toggle.setAttribute('aria-expanded', String(state.menuOpen));
}

function updateButtonVisibility() {
    const settings = getStoredSettings();
    const row = document.getElementById('jt_extra_actions');
    const toggle = document.getElementById('jt_extra_toggle');
    const openNewChat = document.getElementById('jt_extra_open_new_chat');
    const importCurrentChat = document.getElementById('jt_extra_import_current_chat');
    const divider = document.getElementById('jt_extra_menu_divider');
    const enhance = document.getElementById('jt_extra_enhance');
    const write = document.getElementById('jt_extra_write');
    const swipeAction = document.getElementById('jt_extra_swipe');
    const continueAction = document.getElementById('jt_extra_continue');
    updateLiveEditButton();
    if (!row || !toggle || !openNewChat || !importCurrentChat || !divider
        || !enhance || !write || !swipeAction || !continueAction) return;

    const showOpenNewChat = settings.showOpenNewChat !== false;
    const showImportCurrentChat = settings.showImportCurrentChat !== false;
    const showEnhance = settings.showEnhance !== false;
    const showWrite = settings.showWrite !== false;
    const showSwipe = settings.showSwipe !== false;
    const showContinue = settings.showContinue !== false;
    openNewChat.classList.toggle('jt-extra-hidden', !showOpenNewChat);
    importCurrentChat.classList.toggle('jt-extra-hidden', !showImportCurrentChat);
    enhance.classList.toggle('jt-extra-hidden', !showEnhance);
    write.classList.toggle('jt-extra-hidden', !showWrite);
    swipeAction.classList.toggle('jt-extra-hidden', !showSwipe);
    continueAction.classList.toggle('jt-extra-hidden', !showContinue);
    const showChatManagement = showOpenNewChat || showImportCurrentChat;
    const showActions = showEnhance || showWrite || showSwipe || showContinue;
    const showMenu = showChatManagement || showActions;
    divider.classList.toggle('jt-extra-hidden', !(showChatManagement && showActions));
    toggle.classList.toggle('jt-extra-hidden', !showMenu);
    if (!showMenu) setMenuOpen(false);
}

function setBusy(busy) {
    state.busy = busy;
    const row = document.getElementById('jt_extra_actions');
    if (row) {
        row.classList.toggle('is-busy', busy);
        row.setAttribute('aria-busy', String(busy));
    }
    document.querySelectorAll('.jt-extra-toggle, .jt-extra-menu-item').forEach((button) => {
        button.disabled = busy;
    });
    updateLiveEditButton();
    if (busy) setMenuOpen(false);
}

function renderSettingsUI() {
    const settings = getStoredSettings();
    const openNewChatToggle = document.getElementById('jt_extra_show_open_new_chat');
    const importCurrentChatToggle = document.getElementById('jt_extra_show_import_current_chat');
    const enhanceToggle = document.getElementById('jt_extra_show_enhance');
    const writeToggle = document.getElementById('jt_extra_show_write');
    const swipeToggle = document.getElementById('jt_extra_show_swipe');
    const continueToggle = document.getElementById('jt_extra_show_continue');
    const liveEditToggle = document.getElementById('jt_extra_show_live_edit');
    const temperatureInput = document.getElementById('jt_extra_temperature');
    const maxTokensInput = document.getElementById('jt_extra_max_tokens');
    const apiKeyInput = document.getElementById('jt_extra_api_key');

    if (openNewChatToggle) openNewChatToggle.checked = settings.showOpenNewChat !== false;
    if (importCurrentChatToggle) importCurrentChatToggle.checked = settings.showImportCurrentChat !== false;
    if (enhanceToggle) enhanceToggle.checked = settings.showEnhance !== false;
    if (writeToggle) writeToggle.checked = settings.showWrite !== false;
    if (swipeToggle) swipeToggle.checked = settings.showSwipe !== false;
    if (continueToggle) continueToggle.checked = settings.showContinue !== false;
    if (liveEditToggle) liveEditToggle.checked = settings.showLiveEdit !== false;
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

function formatResponseLength(value) {
    if (typeof value !== 'boolean') return 'unset';
    return value ? 'Shorter' : 'Standard';
}

function describeEffectiveSettings(effective) {
    const parts = [];
    if (typeof effective?.temperature === 'number' && Number.isFinite(effective.temperature)) {
        parts.push(`temperature ${formatTemperature(effective.temperature)}`);
    }
    if (typeof effective?.maxNewTokens === 'number' && Number.isFinite(effective.maxNewTokens)) {
        parts.push(`max tokens ${effective.maxNewTokens}`);
    }
    if (typeof effective?.shortResponses === 'boolean') {
        parts.push(`response length ${formatResponseLength(effective.shortResponses)}`);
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

function getAppSettingsInputs() {
    return {
        sendNewChat: document.getElementById('jt_extra_send_new_chat'),
        sendWholePrompt: document.getElementById('jt_extra_send_whole_prompt'),
        redirectToNewChat: document.getElementById('jt_extra_redirect_new_chat'),
        shortResponses: document.getElementById('jt_extra_short_responses'),
    };
}

function setAppSettingsStatus(tone, text) {
    const status = document.getElementById('jt_extra_app_status');
    if (!status) return;
    status.textContent = text;
    status.dataset.state = tone || '';
}

function updateAppSettingsAvailability() {
    const inputs = getAppSettingsInputs();
    const known = state.appSettings;
    const loaded = state.appSettingsLoaded && Boolean(known);
    const busy = state.appSettingsBusy;
    const redirectBlocked = !known || known.sendNewChat === false;
    for (const [key, input] of Object.entries(inputs)) {
        if (!input) continue;
        input.disabled = !loaded || busy || (key === 'redirectToNewChat' && redirectBlocked);
    }
    const redirectLabel = document.getElementById('jt_extra_redirect_check');
    if (redirectLabel) redirectLabel.classList.toggle('is-disabled', redirectBlocked);
    const reload = document.getElementById('jt_extra_app_reload');
    if (reload) reload.disabled = busy;
}

function applyAppSettingsPayload(payload) {
    const settings = payload?.settings;
    if (!settings
        || typeof settings.sendNewChat !== 'boolean'
        || typeof settings.sendWholePrompt !== 'boolean'
        || typeof settings.redirectToNewChat !== 'boolean'
        || typeof settings.shortResponses !== 'boolean') {
        throw new Error('JaniTavern returned an unexpected settings response.');
    }
    state.appSettings = {
        sendNewChat: settings.sendNewChat,
        sendWholePrompt: settings.sendWholePrompt,
        redirectToNewChat: settings.redirectToNewChat,
        shortResponses: settings.shortResponses,
    };
    state.appSettingsLoaded = true;
}

function renderAppSettingsUI() {
    const inputs = getAppSettingsInputs();
    const settings = state.appSettings;
    if (settings) {
        if (inputs.sendNewChat) inputs.sendNewChat.checked = settings.sendNewChat;
        if (inputs.sendWholePrompt) inputs.sendWholePrompt.checked = settings.sendWholePrompt;
        if (inputs.redirectToNewChat) inputs.redirectToNewChat.checked = settings.redirectToNewChat;
        if (inputs.shortResponses) inputs.shortResponses.value = settings.shortResponses ? 'true' : 'false';
    }
    updateAppSettingsAvailability();
}

function appSettingsErrorMessage(response, payload) {
    if (response.status === 404) {
        return 'JaniTavern does not have the app settings endpoint. Restart JaniTavern to load the new version.';
    }
    if (response.status === 401) {
        return 'Enter the JaniTavern API key in JaniTavern Extra, then try again.';
    }
    if (response.status === 403) {
        return 'Turn on "Allow connections from other devices on my local network" in JaniTavern, then try again.';
    }
    return payload?.error?.message || `JaniTavern returned ${response.status}.`;
}

function describeAppSettingsFailure(error) {
    if (error?.name === 'AbortError') return 'JaniTavern did not answer in time.';
    if (error?.name === 'TypeError') {
        return 'Could not reach JaniTavern. Keep JaniTavern open and check its Base URL.';
    }
    return error?.message || 'Could not reach JaniTavern.';
}

async function loadAppSettings() {
    const baseUrl = getJaniTavernBaseUrl();
    const sequence = ++state.appSettingsSequence;
    if (state.appSettingsController) state.appSettingsController.abort();
    const controller = new AbortController();
    state.appSettingsController = controller;
    const timeout = window.setTimeout(() => controller.abort(), SYNC_TIMEOUT_MS);

    state.appSettingsBusy = true;
    setAppSettingsStatus('checking', 'Checking JaniTavern...');
    updateAppSettingsAvailability();

    try {
        const response = await fetch(`${baseUrl}/jani/app-settings`, {
            method: 'GET',
            headers: getBridgeHeaders(),
            signal: controller.signal,
            cache: 'no-store',
        });
        let payload = null;
        try {
            payload = await response.json();
        } catch {
            payload = null;
        }
        if (sequence !== state.appSettingsSequence) return false;
        if (!response.ok) throw new Error(appSettingsErrorMessage(response, payload));
        applyAppSettingsPayload(payload);
        setAppSettingsStatus('ok', 'Loaded from JaniTavern.');
        return true;
    } catch (error) {
        if (sequence !== state.appSettingsSequence) return false;
        state.appSettingsLoaded = false;
        setAppSettingsStatus('error', `Not loaded: ${describeAppSettingsFailure(error)}`);
        return false;
    } finally {
        clearTimeout(timeout);
        if (sequence === state.appSettingsSequence) {
            state.appSettingsBusy = false;
            if (state.appSettingsController === controller) state.appSettingsController = null;
            renderAppSettingsUI();
        }
    }
}

async function saveAppSetting(key, value) {
    if (state.appSettingsBusy || !state.appSettingsLoaded || typeof value !== 'boolean') return false;
    const baseUrl = getJaniTavernBaseUrl();
    const sequence = ++state.appSettingsSequence;
    if (state.appSettingsController) state.appSettingsController.abort();
    const controller = new AbortController();
    state.appSettingsController = controller;
    const timeout = window.setTimeout(() => controller.abort(), SYNC_TIMEOUT_MS);

    state.appSettingsBusy = true;
    setAppSettingsStatus('checking', 'Saving...');
    updateAppSettingsAvailability();

    try {
        const response = await fetch(`${baseUrl}/jani/app-settings`, {
            method: 'POST',
            headers: getBridgeHeaders({ 'content-type': 'application/json' }),
            body: JSON.stringify({ [key]: value }),
            signal: controller.signal,
            cache: 'no-store',
        });
        let payload = null;
        try {
            payload = await response.json();
        } catch {
            payload = null;
        }
        if (sequence !== state.appSettingsSequence) return false;
        if (!response.ok) throw new Error(appSettingsErrorMessage(response, payload));
        applyAppSettingsPayload(payload);
        setAppSettingsStatus('ok', 'Saved in JaniTavern.');
        return true;
    } catch (error) {
        if (sequence !== state.appSettingsSequence) return false;
        const reason = describeAppSettingsFailure(error);
        setAppSettingsStatus('error', `Not saved: ${reason}`);
        notify('error', `Could not save JaniTavern setting: ${reason}`);
        return false;
    } finally {
        clearTimeout(timeout);
        if (sequence === state.appSettingsSequence) {
            state.appSettingsBusy = false;
            if (state.appSettingsController === controller) state.appSettingsController = null;
            renderAppSettingsUI();
        }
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
    const openNewChatToggle = document.getElementById('jt_extra_show_open_new_chat');
    const importCurrentChatToggle = document.getElementById('jt_extra_show_import_current_chat');
    const enhanceToggle = document.getElementById('jt_extra_show_enhance');
    const writeToggle = document.getElementById('jt_extra_show_write');
    const swipeToggle = document.getElementById('jt_extra_show_swipe');
    const continueToggle = document.getElementById('jt_extra_show_continue');
    const liveEditToggle = document.getElementById('jt_extra_show_live_edit');
    const temperatureInput = document.getElementById('jt_extra_temperature');
    const maxTokensInput = document.getElementById('jt_extra_max_tokens');
    const syncNow = document.getElementById('jt_extra_sync_now');
    const apiKeyInput = document.getElementById('jt_extra_api_key');
    const sendNewChatInput = document.getElementById('jt_extra_send_new_chat');
    const sendWholePromptInput = document.getElementById('jt_extra_send_whole_prompt');
    const redirectNewChatInput = document.getElementById('jt_extra_redirect_new_chat');
    const shortResponsesInput = document.getElementById('jt_extra_short_responses');
    const appReload = document.getElementById('jt_extra_app_reload');

    apiKeyInput?.addEventListener('change', () => {
        const settings = getStoredSettings();
        settings.apiKey = apiKeyInput.value.trim();
        apiKeyInput.value = settings.apiKey;
        saveSettingsDebounced();
        scheduleJaniTavernSync();
        if (!state.appSettingsBusy) loadAppSettings();
    });

    sendNewChatInput?.addEventListener('change', () => {
        saveAppSetting('sendNewChat', sendNewChatInput.checked);
    });

    sendWholePromptInput?.addEventListener('change', () => {
        saveAppSetting('sendWholePrompt', sendWholePromptInput.checked);
    });

    redirectNewChatInput?.addEventListener('change', () => {
        saveAppSetting('redirectToNewChat', redirectNewChatInput.checked);
    });

    shortResponsesInput?.addEventListener('change', () => {
        saveAppSetting('shortResponses', shortResponsesInput.value === 'true');
    });

    appReload?.addEventListener('click', () => {
        loadAppSettings();
    });

    openNewChatToggle?.addEventListener('change', () => {
        const settings = getStoredSettings();
        settings.showOpenNewChat = openNewChatToggle.checked;
        saveSettingsDebounced();
        updateButtonVisibility();
    });

    importCurrentChatToggle?.addEventListener('change', () => {
        const settings = getStoredSettings();
        settings.showImportCurrentChat = importCurrentChatToggle.checked;
        saveSettingsDebounced();
        updateButtonVisibility();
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

    swipeToggle?.addEventListener('change', () => {
        const settings = getStoredSettings();
        settings.showSwipe = swipeToggle.checked;
        saveSettingsDebounced();
        updateButtonVisibility();
    });

    continueToggle?.addEventListener('change', () => {
        const settings = getStoredSettings();
        settings.showContinue = continueToggle.checked;
        saveSettingsDebounced();
        updateButtonVisibility();
    });

    liveEditToggle?.addEventListener('change', () => {
        const settings = getStoredSettings();
        settings.showLiveEdit = liveEditToggle.checked;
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
        console.warn(`[${extensionName}] Could not find the message form to place the JTavern menu.`);
        return;
    }

    const row = document.createElement('div');
    row.id = 'jt_extra_actions';
    row.className = 'jt-extra-actions';
    row.innerHTML = `
        <button type="button" id="jt_extra_toggle" class="jt-extra-toggle" aria-haspopup="menu" aria-expanded="false" aria-controls="jt_extra_menu" title="Open JaniTavern Extra actions">
            <span>JTavern</span>
            <i class="fa-solid fa-chevron-up jt-extra-caret" aria-hidden="true"></i>
        </button>
        <button type="button" id="jt_extra_chat_management" class="jt-extra-toggle jt-extra-manager-button" title="Open Chat Management to sync and import JanitorAI characters">
            <i class="fa-solid fa-comments" aria-hidden="true"></i>
            <span>Chat Management</span>
        </button>
        <div id="jt_extra_menu" class="jt-extra-menu jt-extra-hidden" role="menu" aria-label="JaniTavern actions">
            <button type="button" id="jt_extra_open_new_chat" class="jt-extra-menu-item" role="menuitem" title="Open a new chat in SillyTavern and start a new chat in JanitorAI">
                <i class="fa-solid fa-plus" aria-hidden="true"></i>
                <span>Open New Chat</span>
            </button>
            <button type="button" id="jt_extra_import_current_chat" class="jt-extra-menu-item" role="menuitem" title="Export the current JanitorAI chat and import it into SillyTavern">
                <i class="fa-solid fa-file-import" aria-hidden="true"></i>
                <span>Import Current Chat</span>
            </button>
            <div id="jt_extra_menu_divider" class="jt-extra-menu-divider" role="separator" aria-hidden="true"></div>
            <button type="button" id="jt_extra_enhance" class="jt-extra-menu-item" role="menuitem" title="Polish the draft in the message box with JanitorAI">
                <i class="fa-solid fa-pen-to-square" aria-hidden="true"></i>
                <span>Enhance</span>
            </button>
            <button type="button" id="jt_extra_write" class="jt-extra-menu-item" role="menuitem" title="Turn your note in the message box into a message with JanitorAI">
                <i class="fa-solid fa-feather-pointed" aria-hidden="true"></i>
                <span>Write</span>
            </button>
            <button type="button" id="jt_extra_swipe" class="jt-extra-menu-item" role="menuitem" title="Regenerate the last reply in the open JanitorAI chat and capture it as a new SillyTavern swipe">
                <i class="fa-solid fa-rotate-right" aria-hidden="true"></i>
                <span>Swipe</span>
            </button>
            <button type="button" id="jt_extra_continue" class="jt-extra-menu-item" role="menuitem" title="Continue the last reply in the open JanitorAI chat and stream the added text into the same SillyTavern message">
                <i class="fa-solid fa-angles-right" aria-hidden="true"></i>
                <span>Continue</span>
            </button>
        </div>
        <span id="jt_extra_status" class="jt-extra-status" role="status" aria-live="polite"></span>
    `;
    nonQRFormItems.parentNode.insertBefore(row, nonQRFormItems.nextSibling);

    document.getElementById('jt_extra_toggle')?.addEventListener('click', (event) => {
        event.stopPropagation();
        setMenuOpen(!state.menuOpen);
    });
    document.getElementById('jt_extra_chat_management')?.addEventListener('click', () => {
        setMenuOpen(false);
        openCharacterManager();
    });
    document.getElementById('jt_extra_open_new_chat')?.addEventListener('click', () => {
        setMenuOpen(false);
        handleOpenNewChatClick();
    });
    document.getElementById('jt_extra_import_current_chat')?.addEventListener('click', () => {
        setMenuOpen(false);
        handleImportCurrentChatClick();
    });
    document.getElementById('jt_extra_enhance')?.addEventListener('click', () => {
        setMenuOpen(false);
        handleEnhanceClick();
    });
    document.getElementById('jt_extra_write')?.addEventListener('click', () => {
        setMenuOpen(false);
        handleWriteClick();
    });
    document.getElementById('jt_extra_swipe')?.addEventListener('click', () => {
        setMenuOpen(false);
        handleSwipeClick();
    });
    document.getElementById('jt_extra_continue')?.addEventListener('click', () => {
        setMenuOpen(false);
        handleContinueClick();
    });
    document.addEventListener('pointerdown', (event) => {
        if (!state.menuOpen) return;
        const actions = document.getElementById('jt_extra_actions');
        if (actions && !actions.contains(event.target)) setMenuOpen(false);
    });
    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || !state.menuOpen) return;
        setMenuOpen(false);
        document.getElementById('jt_extra_toggle')?.focus();
    });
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

async function requestRegenerate(cancel = false) {
    const baseUrl = getJaniTavernBaseUrl();
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), SYNC_TIMEOUT_MS);

    try {
        let response;
        try {
            response = await fetch(`${baseUrl}/jani/regenerate`, {
                method: 'POST',
                headers: getBridgeHeaders({ 'content-type': 'application/json' }),
                body: JSON.stringify(cancel ? { cancel: true } : {}),
                signal: controller.signal,
                cache: 'no-store',
            });
        } catch (error) {
            if (error?.name === 'AbortError') {
                throw new Error('JaniTavern did not answer in time.');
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
                throw new Error('JaniTavern does not have the Swipe endpoint. Restart JaniTavern to load the new version.');
            }
            const detail = payload?.error?.message
                || (response.status === 401
                    ? 'Enter the JaniTavern API key in JaniTavern Extra.'
                    : response.status === 403
                        ? 'Turn on "Allow connections from other devices on my local network" in JaniTavern.'
                        : `JaniTavern returned ${response.status}`);
            throw new Error(detail);
        }
        return payload;
    } finally {
        clearTimeout(timeout);
    }
}

async function cancelRegenerate() {
    try {
        await requestRegenerate(true);
    } catch {
        // The one-shot arm expires on its own if JaniTavern is no longer reachable.
    }
}

async function requestContinue(cancel = false) {
    const baseUrl = getJaniTavernBaseUrl();
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), SYNC_TIMEOUT_MS);

    try {
        let response;
        try {
            response = await fetch(`${baseUrl}/jani/continue`, {
                method: 'POST',
                headers: getBridgeHeaders({ 'content-type': 'application/json' }),
                body: JSON.stringify(cancel ? { cancel: true } : {}),
                signal: controller.signal,
                cache: 'no-store',
            });
        } catch (error) {
            if (error?.name === 'AbortError') {
                throw new Error('JaniTavern did not answer in time.');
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
                throw new Error('JaniTavern does not have the Continue endpoint. Restart JaniTavern to load the new version.');
            }
            const detail = payload?.error?.message
                || (response.status === 401
                    ? 'Enter the JaniTavern API key in JaniTavern Extra.'
                    : response.status === 403
                        ? 'Turn on "Allow connections from other devices on my local network" in JaniTavern.'
                        : `JaniTavern returned ${response.status}`);
            throw new Error(detail);
        }
        return payload;
    } finally {
        clearTimeout(timeout);
    }
}

async function cancelContinue() {
    try {
        await requestContinue(true);
    } catch {
        // The one-shot arm expires on its own if JaniTavern is no longer reachable.
    }
}

async function requestEdit(text) {
    const baseUrl = getJaniTavernBaseUrl();
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), EDIT_TIMEOUT_MS);

    try {
        let response;
        try {
            response = await fetch(`${baseUrl}/jani/edit`, {
                method: 'POST',
                headers: getBridgeHeaders({ 'content-type': 'application/json' }),
                body: JSON.stringify({ text }),
                signal: controller.signal,
                cache: 'no-store',
            });
        } catch (error) {
            if (error?.name === 'AbortError') {
                throw new Error('JaniTavern did not answer in time.');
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
                throw new Error('JaniTavern does not have the Live Edit endpoint. Restart JaniTavern to load the new version.');
            }
            const detail = payload?.error?.message
                || (response.status === 401
                    ? 'Enter the JaniTavern API key in JaniTavern Extra.'
                    : response.status === 403
                        ? 'Turn on "Allow connections from other devices on my local network" in JaniTavern.'
                        : `JaniTavern returned ${response.status}`);
            throw new Error(detail);
        }
        return payload;
    } finally {
        clearTimeout(timeout);
    }
}

async function requestBridgeAction(path, label, timeoutMs) {
    const baseUrl = getJaniTavernBaseUrl();
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), timeoutMs);

    try {
        let response;
        try {
            response = await fetch(`${baseUrl}${path}`, {
                method: 'POST',
                headers: getBridgeHeaders({ 'content-type': 'application/json' }),
                body: '{}',
                signal: controller.signal,
                cache: 'no-store',
            });
        } catch (error) {
            if (error?.name === 'AbortError') {
                throw new Error('JaniTavern did not answer in time.');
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
                throw new Error(`JaniTavern does not have the ${label} endpoint. Restart JaniTavern to load the new version.`);
            }
            const detail = payload?.error?.message
                || (response.status === 401
                    ? 'Enter the JaniTavern API key in JaniTavern Extra.'
                    : response.status === 403
                        ? 'Turn on "Allow connections from other devices on my local network" in JaniTavern.'
                        : `JaniTavern returned ${response.status}`);
            throw new Error(detail);
        }
        return payload;
    } finally {
        clearTimeout(timeout);
    }
}

function delay(ms) {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function createElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined && text !== null) element.textContent = String(text);
    return element;
}

function truncateText(value, maxLength) {
    const text = String(value || '').replace(/\s+/g, ' ').trim();
    return text.length > maxLength ? `${text.slice(0, maxLength - 1).trimEnd()}…` : text;
}

function getCharacterInitial(name) {
    const first = Array.from(String(name || '').trim())[0];
    return first ? first.toUpperCase() : '?';
}

function formatImportedFileName(name) {
    const text = String(name || '').trim();
    if (!text) return 'character.png';
    return text.toLowerCase().endsWith('.png') ? text : `${text}.png`;
}

function characterScanErrorMessage(response, payload, { polling = false } = {}) {
    const code = payload?.error?.code;
    if (polling && code === 'CHARACTER_SCAN_NOT_FOUND') {
        return payload?.error?.message || 'That character scan is no longer available. Run Sync characters again.';
    }
    if (response.status === 404) {
        return 'JaniTavern does not have the character scan endpoint. Restart JaniTavern to load the new version.';
    }
    return payload?.error?.message
        || (response.status === 401
            ? 'Enter the JaniTavern API key in JaniTavern Extra.'
            : response.status === 403
                ? 'Turn on "Allow connections from other devices on my local network" in JaniTavern.'
                : `JaniTavern returned ${response.status}`);
}

async function requestCharacterScan(method, path, label, options = {}) {
    const baseUrl = getJaniTavernBaseUrl();
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), CHAR_SCAN_REQUEST_TIMEOUT_MS);
    try {
        let response;
        try {
            response = await fetch(`${baseUrl}${path}`, {
                method,
                headers: getBridgeHeaders(method === 'POST' ? { 'content-type': 'application/json' } : {}),
                body: method === 'POST' ? '{}' : undefined,
                signal: controller.signal,
                cache: 'no-store',
            });
        } catch (error) {
            if (error?.name === 'AbortError') {
                throw new Error('JaniTavern did not answer in time.');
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
            throw new Error(characterScanErrorMessage(response, payload, options) || `JaniTavern returned ${response.status} while ${label}.`);
        }
        if (!payload || typeof payload !== 'object') {
            throw new Error(`JaniTavern returned an empty answer while ${label}.`);
        }
        return payload;
    } finally {
        clearTimeout(timeout);
    }
}

function requestCharacterScanStart() {
    return requestCharacterScan('POST', '/jani/characters/scan', 'starting the character scan');
}

function requestCharacterScanStatus(jobId) {
    return requestCharacterScan(
        'GET',
        `/jani/characters/scan/${encodeURIComponent(jobId)}`,
        'checking the character scan',
        { polling: true },
    );
}

function resetCharacterScanState(status, message) {
    state.characterScan = {
        status,
        jobId: null,
        pollToken: state.characterScan.pollToken + 1,
        progress: { phase: 'starting', found: 0, processed: 0, total: 0, read: 0, failed: 0, current: '', message },
        result: null,
        error: '',
        selected: new Set(),
        importResults: {},
        importing: false,
        importProgress: null,
        importSummary: null,
    };
    return state.characterScan.pollToken;
}

function applyCharacterScanSnapshot(snapshot) {
    const scan = state.characterScan;
    if (!snapshot || typeof snapshot !== 'object') return;
    if (snapshot.progress && typeof snapshot.progress === 'object') {
        scan.progress = snapshot.progress;
    }
    if (snapshot.status === 'done') {
        scan.status = 'done';
        scan.result = snapshot.result && typeof snapshot.result === 'object'
            ? snapshot.result
            : { found: 0, read: 0, failed: 0, characters: [], failures: [], sources: {} };
        scan.selected = new Set(
            (Array.isArray(scan.result.characters) ? scan.result.characters : [])
                .map((character) => character?.id)
                .filter((id) => typeof id === 'string' && id !== ''),
        );
        scan.error = '';
    } else if (snapshot.status === 'error') {
        scan.status = 'error';
        scan.error = snapshot.error || 'Character scan failed.';
    } else {
        scan.status = 'scanning';
    }
}

async function handleSyncCharactersClick() {
    const current = state.characterScan;
    if (current.status === 'scanning' || current.importing) return;
    const token = resetCharacterScanState('scanning', 'Contacting JaniTavern...');
    renderCharacterManager();
    try {
        const started = await requestCharacterScanStart();
        if (token !== state.characterScan.pollToken) return;
        if (!started.jobId) {
            throw new Error('JaniTavern did not return a character scan id.');
        }
        state.characterScan.jobId = started.jobId;
        applyCharacterScanSnapshot(started);
        renderCharacterManager();
        if (state.characterScan.status === 'done') {
            const result = state.characterScan.result;
            notify(result.failed > 0 ? 'warning' : 'success', `Scanned JanitorAI characters: found ${result.found}, read ${result.read}, could not read ${result.failed}.`);
            return;
        }
        if (state.characterScan.status === 'error') {
            notify('error', `Character scan failed: ${state.characterScan.error}`);
            return;
        }
        await pollCharacterScan(token, started.jobId);
    } catch (error) {
        if (token !== state.characterScan.pollToken) return;
        state.characterScan.status = 'error';
        state.characterScan.error = formatError(error);
        state.characterScan.progress = null;
        renderCharacterManager();
        notify('error', `Character scan failed: ${state.characterScan.error}`);
    }
}

async function pollCharacterScan(token, jobId) {
    const startedAt = Date.now();
    while (true) {
        if (token !== state.characterScan.pollToken) return;
        if (Date.now() - startedAt > CHAR_SCAN_TIMEOUT_MS) {
            throw new Error('The character scan is taking too long. Check JaniTavern and try again.');
        }
        await delay(CHAR_SCAN_POLL_INTERVAL_MS);
        if (token !== state.characterScan.pollToken) return;
        const snapshot = await requestCharacterScanStatus(jobId);
        if (token !== state.characterScan.pollToken) return;
        applyCharacterScanSnapshot(snapshot);
        renderCharacterManager();
        if (snapshot.status === 'done') {
            const result = state.characterScan.result;
            notify(
                result.failed > 0 ? 'warning' : 'success',
                `Scanned JanitorAI characters: found ${result.found}, read ${result.read}, could not read ${result.failed}.`,
            );
            return;
        }
        if (snapshot.status === 'error') {
            throw new Error(state.characterScan.error || 'Character scan failed.');
        }
    }
}

function ensureCharacterManagerModal() {
    if (document.getElementById('jt_extra_manager_overlay')) return;
    const overlay = document.createElement('dialog');
    overlay.id = 'jt_extra_manager_overlay';
    overlay.className = 'jt-extra-modal-overlay jt-extra-hidden';
    overlay.setAttribute('aria-hidden', 'true');
    overlay.innerHTML = `
        <div id="jt_extra_manager" class="jt-extra-modal" role="dialog" aria-modal="true" aria-labelledby="jt_extra_manager_title">
            <div class="jt-extra-modal-header">
                <div class="jt-extra-modal-title-wrap">
                    <i class="fa-solid fa-comments jt-extra-modal-title-icon" aria-hidden="true"></i>
                    <h2 id="jt_extra_manager_title" class="jt-extra-modal-title">Chat Management</h2>
                </div>
                <button type="button" id="jt_extra_manager_close" class="jt-extra-icon-button" aria-label="Close Chat Management" title="Close">
                    <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                </button>
            </div>
            <div class="jt-extra-tabs" role="tablist" aria-label="Chat Management sections">
                <button type="button" id="jt_extra_tab_characters" class="jt-extra-tab is-active" role="tab" aria-selected="true" aria-controls="jt_extra_panel_characters" data-tab="characters">Character Management</button>
                <button type="button" id="jt_extra_tab_chats" class="jt-extra-tab" role="tab" aria-selected="false" aria-controls="jt_extra_panel_chats" data-tab="chats" tabindex="-1">Chat Management</button>
            </div>
            <div class="jt-extra-modal-separator" role="separator"></div>
            <div class="jt-extra-modal-body">
                <section id="jt_extra_panel_characters" class="jt-extra-panel" role="tabpanel" aria-labelledby="jt_extra_tab_characters">
                    <div class="jt-extra-panel-toolbar">
                        <button type="button" id="jt_extra_sync_characters" class="menu_button jt-extra-primary-button">
                            <i class="fa-solid fa-arrows-rotate" aria-hidden="true"></i>
                            <span id="jt_extra_sync_label">Sync characters</span>
                        </button>
                        <div class="jt-extra-scan-summary">
                            <p id="jt_extra_scan_status" class="jt-extra-panel-status" role="status" aria-live="polite"></p>
                            <p id="jt_extra_scan_counts" class="jt-extra-scan-counts"></p>
                        </div>
                    </div>
                    <div id="jt_extra_scan_details" class="jt-extra-scan-details jt-extra-hidden"></div>
                    <div id="jt_extra_results_toolbar" class="jt-extra-results-toolbar jt-extra-hidden">
                        <label class="jt-extra-check jt-extra-select-all" for="jt_extra_select_all_characters">
                            <input type="checkbox" id="jt_extra_select_all_characters">
                            <span>Select all</span>
                        </label>
                        <span id="jt_extra_selection_summary" class="jt-extra-selection-summary"></span>
                    </div>
                    <div id="jt_extra_characters_list" class="jt-extra-characters-list"></div>
                    <div class="jt-extra-modal-footer">
                        <p id="jt_extra_import_status" class="jt-extra-import-status" role="status" aria-live="polite"></p>
                        <button type="button" id="jt_extra_import_characters" class="menu_button jt-extra-primary-button" disabled>
                            <i class="fa-solid fa-file-import" aria-hidden="true"></i>
                            <span id="jt_extra_import_label">Import selected</span>
                        </button>
                    </div>
                </section>
                <section id="jt_extra_panel_chats" class="jt-extra-panel jt-extra-hidden" role="tabpanel" aria-labelledby="jt_extra_tab_chats">
                    <div class="jt-extra-placeholder">
                        <i class="fa-solid fa-comments" aria-hidden="true"></i>
                        <p>Chat Management tools will be added here in a future update.</p>
                    </div>
                </section>
            </div>
        </div>
    `;
    document.body.append(overlay);
    bindCharacterManagerEvents();
}

function bindCharacterManagerEvents() {
    const overlay = document.getElementById('jt_extra_manager_overlay');
    if (!overlay) return;
    document.getElementById('jt_extra_manager_close')?.addEventListener('click', closeCharacterManager);
    overlay.addEventListener('cancel', (event) => {
        event.preventDefault();
        closeCharacterManager();
    });
    overlay.addEventListener('mousedown', (event) => {
        if (event.target === overlay) closeCharacterManager();
    });
    document.getElementById('jt_extra_tab_characters')?.addEventListener('click', () => setCharacterManagerTab('characters'));
    document.getElementById('jt_extra_tab_chats')?.addEventListener('click', () => setCharacterManagerTab('chats'));
    overlay.querySelector('.jt-extra-tabs')?.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        const next = state.chatManagerTab === 'characters' ? 'chats' : 'characters';
        setCharacterManagerTab(next);
        document.getElementById(next === 'characters' ? 'jt_extra_tab_characters' : 'jt_extra_tab_chats')?.focus();
    });
    document.getElementById('jt_extra_sync_characters')?.addEventListener('click', handleSyncCharactersClick);
    document.getElementById('jt_extra_import_characters')?.addEventListener('click', handleImportCharactersClick);
    document.getElementById('jt_extra_select_all_characters')?.addEventListener('change', (event) => {
        const scan = state.characterScan;
        const characters = Array.isArray(scan.result?.characters) ? scan.result.characters : [];
        const checked = Boolean(event.target?.checked);
        scan.selected = new Set(checked ? characters.map((character) => character.id) : []);
        for (const checkbox of document.querySelectorAll('#jt_extra_characters_list .jt-extra-character-select')) {
            if (checkbox instanceof HTMLInputElement) checkbox.checked = checked;
        }
        updateCharacterSelectionUi(scan);
    });
    document.addEventListener('keydown', (event) => {
        if (!state.chatManagerOpen) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            closeCharacterManager();
            return;
        }
        if (event.key !== 'Tab') return;
        const modal = document.getElementById('jt_extra_manager');
        if (!modal) return;
        const focusable = Array.from(
            modal.querySelectorAll('button:not(:disabled), input:not(:disabled), [href], select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'),
        ).filter((element) => element instanceof HTMLElement && element.offsetParent !== null && !element.classList.contains('jt-extra-hidden'));
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        } else if (!modal.contains(document.activeElement)) {
            event.preventDefault();
            first.focus();
        }
    });
}

function openCharacterManager(tab = 'characters') {
    ensureCharacterManagerModal();
    const overlay = document.getElementById('jt_extra_manager_overlay');
    if (!overlay) return;
    state.managerReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    state.chatManagerOpen = true;
    state.chatManagerTab = tab === 'chats' ? 'chats' : 'characters';
    overlay.classList.remove('jt-extra-hidden');
    overlay.setAttribute('aria-hidden', 'false');
    if (typeof overlay.showModal === 'function') {
        if (!overlay.open) overlay.showModal();
    } else {
        overlay.setAttribute('open', '');
    }
    document.body.classList.add('jt-extra-modal-open');
    renderCharacterManager();
    window.setTimeout(() => {
        const target = document.getElementById(
            state.chatManagerTab === 'chats' ? 'jt_extra_tab_chats' : 'jt_extra_tab_characters',
        );
        (target || document.getElementById('jt_extra_manager_close'))?.focus();
    }, 0);
}

function closeCharacterManager() {
    const overlay = document.getElementById('jt_extra_manager_overlay');
    if (!overlay || !state.chatManagerOpen) return;
    state.chatManagerOpen = false;
    if (typeof overlay.close === 'function' && overlay.open) {
        overlay.close();
    } else {
        overlay.removeAttribute('open');
    }
    overlay.classList.add('jt-extra-hidden');
    overlay.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('jt-extra-modal-open');
    const returnFocus = state.managerReturnFocus;
    state.managerReturnFocus = null;
    if (returnFocus instanceof HTMLElement && document.contains(returnFocus) && !returnFocus.hasAttribute('disabled')) {
        returnFocus.focus();
    }
}

function setCharacterManagerTab(tab) {
    const next = tab === 'chats' ? 'chats' : 'characters';
    state.chatManagerTab = next;
    const charactersTab = document.getElementById('jt_extra_tab_characters');
    const chatsTab = document.getElementById('jt_extra_tab_chats');
    const charactersPanel = document.getElementById('jt_extra_panel_characters');
    const chatsPanel = document.getElementById('jt_extra_panel_chats');
    if (!charactersTab || !chatsTab || !charactersPanel || !chatsPanel) return;
    const showCharacters = next === 'characters';
    charactersTab.classList.toggle('is-active', showCharacters);
    chatsTab.classList.toggle('is-active', !showCharacters);
    charactersTab.setAttribute('aria-selected', String(showCharacters));
    chatsTab.setAttribute('aria-selected', String(!showCharacters));
    charactersTab.tabIndex = showCharacters ? 0 : -1;
    chatsTab.tabIndex = showCharacters ? -1 : 0;
    charactersPanel.classList.toggle('jt-extra-hidden', !showCharacters);
    chatsPanel.classList.toggle('jt-extra-hidden', showCharacters);
}

function renderCharacterManager() {
    const overlay = document.getElementById('jt_extra_manager_overlay');
    if (!overlay) return;
    if (!state.chatManagerOpen) {
        overlay.classList.add('jt-extra-hidden');
        overlay.setAttribute('aria-hidden', 'true');
        return;
    }
    overlay.classList.remove('jt-extra-hidden');
    overlay.setAttribute('aria-hidden', 'false');
    setCharacterManagerTab(state.chatManagerTab);
    renderCharacterPanel();
}

function characterBadges(character) {
    const badges = [];
    const sources = Array.isArray(character.sources) ? character.sources : [];
    if (sources.includes('owned')) badges.push({ text: 'Owned', className: 'jt-extra-badge-source' });
    if (sources.includes('favorites')) badges.push({ text: 'Favorite', className: 'jt-extra-badge-source' });
    if (sources.includes('chats')) badges.push({ text: 'Chats', className: 'jt-extra-badge-source' });
    if (character.isPublic === false) badges.push({ text: 'Private', className: '' });
    else if (character.isPublic === true) badges.push({ text: 'Public', className: '' });
    if (character.isNsfw === true) badges.push({ text: 'NSFW', className: 'jt-extra-badge-warn' });
    if (character.status === 'partial') badges.push({ text: 'List data only', className: 'jt-extra-badge-warn' });
    return badges;
}

function buildCharacterRow(character, scan) {
    const row = createElement('div', 'jt-extra-character-row');
    const imported = scan.importResults[character.id];
    if (imported?.status === 'imported') row.dataset.import = 'imported';
    if (imported?.status === 'failed') row.dataset.import = 'failed';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'jt-extra-character-select';
    checkbox.checked = scan.selected.has(character.id);
    checkbox.disabled = scan.importing || scan.status === 'scanning';
    checkbox.setAttribute('aria-label', `Select ${character.name || 'character'} for import`);
    checkbox.addEventListener('change', () => {
        if (checkbox.checked) scan.selected.add(character.id);
        else scan.selected.delete(character.id);
        updateCharacterSelectionUi(scan);
    });

    const avatarWrap = createElement('div', 'jt-extra-character-avatar-wrap');
    const initial = createElement('span', 'jt-extra-character-initial', getCharacterInitial(character.name));
    const avatar = document.createElement('img');
    avatar.className = 'jt-extra-character-avatar';
    avatar.loading = 'lazy';
    avatar.alt = '';
    avatar.referrerPolicy = 'no-referrer';
    if (character.imageUrl) {
        avatar.src = character.imageUrl;
        avatar.addEventListener('error', () => {
            avatar.style.display = 'none';
        });
    } else {
        avatar.style.display = 'none';
    }
    avatarWrap.append(initial, avatar);

    const main = createElement('div', 'jt-extra-character-main');
    const heading = createElement('div', 'jt-extra-character-heading');
    heading.append(createElement('span', 'jt-extra-character-name', character.name || 'Unnamed character'));
    for (const badge of characterBadges(character)) {
        heading.append(createElement('span', `jt-extra-badge ${badge.className}`.trim(), badge.text));
    }
    main.append(heading);

    const metaParts = [];
    if (character.creatorName) metaParts.push(`by ${character.creatorName}`);
    if (character.description) metaParts.push(`${character.description.length.toLocaleString()} chars`);
    metaParts.push(character.status === 'partial' ? 'list data only' : 'full details');
    main.append(createElement('div', 'jt-extra-character-meta', metaParts.join(' · ')));
    main.append(createElement(
        'p',
        'jt-extra-character-description',
        character.description ? truncateText(character.description, 220) : 'No description.',
    ));
    if (imported) {
        const note = createElement(
            'div',
            'jt-extra-character-import-note',
            imported.status === 'imported'
                ? `Imported as ${formatImportedFileName(imported.fileName)}`
                : `Import failed: ${imported.error || 'unknown error'}`,
        );
        note.dataset.state = imported.status;
        main.append(note);
    }

    row.append(checkbox, avatarWrap, main);
    return row;
}

function renderCharacterScanIssues(result) {
    const container = document.getElementById('jt_extra_scan_details');
    if (!container) return;
    container.replaceChildren();
    const issues = [];
    if (result && typeof result === 'object') {
        for (const [key, source] of Object.entries(result.sources || {})) {
            if (source?.error) {
                issues.push({
                    title: `${source.label || key} could not be read`,
                    reason: source.error,
                    tone: 'error',
                });
            }
        }
        for (const failure of Array.isArray(result.failures) ? result.failures : []) {
            issues.push({
                title: `${failure?.name || failure?.id || 'Unnamed character'} could not be read`,
                reason: failure?.reason || 'Unknown error',
                tone: 'error',
            });
        }
        for (const character of Array.isArray(result.characters) ? result.characters : []) {
            if (character?.warning) {
                issues.push({
                    title: `${character.name || character.id || 'Character'} was read from list data`,
                    reason: character.warning,
                    tone: 'warning',
                });
            }
        }
    }
    if (issues.length === 0) {
        container.classList.add('jt-extra-hidden');
        return;
    }
    for (const issue of issues) {
        const row = createElement('div', 'jt-extra-scan-issue');
        row.dataset.tone = issue.tone;
        row.append(
            createElement('div', 'jt-extra-scan-issue-title', issue.title),
            createElement('div', 'jt-extra-scan-issue-reason', issue.reason),
        );
        container.append(row);
    }
    container.classList.remove('jt-extra-hidden');
}

function describeImportSummary(summary) {
    const imported = Array.isArray(summary?.imported) ? summary.imported : [];
    const failed = Array.isArray(summary?.failed) ? summary.failed : [];
    if (failed.length === 0) {
        return `Imported ${imported.length} character${imported.length === 1 ? '' : 's'} into SillyTavern.`;
    }
    if (imported.length === 0) {
        return `Could not import ${failed.length} character${failed.length === 1 ? '' : 's'}: ${failed[0]?.name || 'character'} - ${failed[0]?.error || 'unknown error'}`;
    }
    return `Imported ${imported.length}, failed ${failed.length}: ${failed[0]?.name || 'character'} - ${failed[0]?.error || 'unknown error'}`;
}

function updateCharacterSelectionUi(scan) {
    const characters = Array.isArray(scan.result?.characters) ? scan.result.characters : [];
    const selectAll = document.getElementById('jt_extra_select_all_characters');
    const summary = document.getElementById('jt_extra_selection_summary');
    const importButton = document.getElementById('jt_extra_import_characters');
    const importLabel = document.getElementById('jt_extra_import_label');
    const selectedCount = characters.filter((character) => scan.selected.has(character.id)).length;
    const busy = scan.status === 'scanning' || scan.importing;
    if (selectAll) {
        selectAll.checked = characters.length > 0 && selectedCount === characters.length;
        selectAll.indeterminate = selectedCount > 0 && selectedCount < characters.length;
        selectAll.disabled = busy || characters.length === 0;
    }
    if (summary) {
        summary.textContent = characters.length > 0 ? `${selectedCount} of ${characters.length} selected` : '';
    }
    if (importButton) importButton.disabled = busy || selectedCount === 0;
    if (importLabel) {
        if (scan.importing && scan.importProgress) {
            const position = Math.min(scan.importProgress.total, scan.importProgress.done + 1);
            importLabel.textContent = `Importing ${position} of ${scan.importProgress.total}...`;
        } else {
            importLabel.textContent = selectedCount > 0 ? `Import selected (${selectedCount})` : 'Import selected';
        }
    }
}

function renderCharacterPanel() {
    const scan = state.characterScan;
    const syncButton = document.getElementById('jt_extra_sync_characters');
    const syncLabel = document.getElementById('jt_extra_sync_label');
    const statusEl = document.getElementById('jt_extra_scan_status');
    const countsEl = document.getElementById('jt_extra_scan_counts');
    const toolbar = document.getElementById('jt_extra_results_toolbar');
    const list = document.getElementById('jt_extra_characters_list');
    const importStatus = document.getElementById('jt_extra_import_status');
    if (!statusEl || !list) return;

    const scanning = scan.status === 'scanning';
    const result = scan.result;
    const progress = scan.progress;
    const characters = Array.isArray(result?.characters) ? result.characters : [];

    if (syncButton) {
        syncButton.disabled = scanning || scan.importing;
        syncButton.classList.toggle('is-busy', scanning);
        syncButton.setAttribute('aria-busy', String(scanning));
    }
    if (syncLabel) syncLabel.textContent = scanning ? 'Syncing...' : 'Sync characters';

    let statusTone = '';
    let statusText = '';
    let countsText = '';
    if (scanning) {
        statusTone = 'loading';
        statusText = progress?.message || 'Starting character scan...';
        countsText = `Found ${Number(progress?.found) || 0} · Read ${Number(progress?.read) || 0} · Could not read ${Number(progress?.failed) || 0}`;
    } else if (scan.status === 'error') {
        statusTone = 'error';
        statusText = scan.error || 'Character scan failed.';
    } else if (scan.status === 'done' && result) {
        statusTone = result.failed > 0 ? 'warning' : 'ok';
        statusText = result.found === 0
            ? 'Scan complete. No characters were found.'
            : `Scan complete. Found ${result.found} character${result.found === 1 ? '' : 's'}: ${result.read} read, ${result.failed} could not be read.`;
        countsText = `Found ${result.found} · Read ${result.read} · Could not read ${result.failed}`;
    } else {
        statusText = 'Sync characters scans your JanitorAI characters (public and private), favorites, and characters from your chats.';
    }
    statusEl.textContent = statusText;
    statusEl.dataset.state = statusTone;
    if (countsEl) countsEl.textContent = countsText;

    renderCharacterScanIssues(result);

    if (toolbar) toolbar.classList.toggle('jt-extra-hidden', characters.length === 0);
    const previousScrollTop = list.scrollTop;
    list.replaceChildren();
    if (characters.length > 0) {
        for (const character of characters) list.append(buildCharacterRow(character, scan));
    } else {
        const emptyText = scanning
            ? 'Scanning JanitorAI for your characters...'
            : scan.status === 'done'
                ? 'No importable characters were found.'
                : 'Run Sync characters to load your JanitorAI characters here.';
        list.append(createElement('p', 'jt-extra-list-empty', emptyText));
    }
    list.scrollTop = previousScrollTop;
    updateCharacterSelectionUi(scan);

    if (importStatus) {
        if (scan.importing && scan.importProgress) {
            const position = Math.min(scan.importProgress.total, scan.importProgress.done + 1);
            importStatus.textContent = `Importing ${position} of ${scan.importProgress.total}: ${scan.importProgress.current || 'character'}...`;
            importStatus.dataset.state = 'loading';
        } else if (scan.importSummary) {
            importStatus.textContent = describeImportSummary(scan.importSummary);
            importStatus.dataset.state = scan.importSummary.failed.length > 0
                ? (scan.importSummary.imported.length > 0 ? 'warning' : 'error')
                : 'ok';
        } else {
            importStatus.textContent = '';
            importStatus.dataset.state = '';
        }
    }
}

async function handleImportCharactersClick() {
    const scan = state.characterScan;
    if (scan.importing || scan.status === 'scanning') return;
    if (isGenerating()) {
        notify('info', 'Wait for SillyTavern to finish generating before importing characters.');
        return;
    }
    const characters = Array.isArray(scan.result?.characters) ? scan.result.characters : [];
    const selected = characters.filter((character) => scan.selected.has(character.id));
    if (selected.length === 0) {
        notify('info', 'Select at least one character to import.');
        return;
    }

    scan.importing = true;
    scan.importProgress = { done: 0, total: selected.length, current: selected[0]?.name || 'character' };
    scan.importSummary = null;
    scan.importResults = {};
    renderCharacterManager();

    const summary = { imported: [], failed: [] };
    for (let index = 0; index < selected.length; index += 1) {
        const character = selected[index];
        const name = character.name || 'Unnamed character';
        scan.importProgress = { done: index, total: selected.length, current: name };
        renderCharacterManager();
        try {
            const fileName = await importCharacterIntoSillyTavern(character);
            summary.imported.push({ id: character.id, name, fileName });
            scan.importResults[character.id] = { status: 'imported', fileName };
            scan.selected.delete(character.id);
        } catch (error) {
            const message = formatError(error);
            summary.failed.push({ id: character.id, name, error: message });
            scan.importResults[character.id] = { status: 'failed', error: message };
        }
    }

    scan.importing = false;
    scan.importProgress = null;
    scan.importSummary = summary;
    if (summary.imported.length > 0) {
        try {
            await getCharacters();
        } catch (error) {
            console.warn(`[${extensionName}] Imported characters, but could not refresh the SillyTavern character list:`, error);
        }
    }
    renderCharacterManager();
    if (summary.failed.length === 0) {
        notify('success', `Imported ${summary.imported.length} character${summary.imported.length === 1 ? '' : 's'} into SillyTavern.`);
    } else if (summary.imported.length === 0) {
        notify('error', `Could not import ${summary.failed.length} character${summary.failed.length === 1 ? '' : 's'}: ${summary.failed[0].error}`);
    } else {
        notify('warning', `Imported ${summary.imported.length} character${summary.imported.length === 1 ? '' : 's'}; ${summary.failed.length} failed.`);
    }
}

function buildSillyTavernCard(character) {
    const name = String(character?.name || 'Unnamed character').trim() || 'Unnamed character';
    const bio = String(character?.description || '').trim();
    const description = String(character?.personality || '').trim();
    const personality = '';
    const scenario = String(character?.scenario || '').trim();
    const firstMessage = String(character?.firstMessage || '').trim();
    const exampleDialogs = String(character?.exampleDialogs || '').trim();
    const creator = String(character?.creatorName || '').trim();
    const tags = Array.isArray(character?.tags)
        ? character.tags
            .map((tag) => (typeof tag === 'string' ? tag : tag?.name || ''))
            .map((tag) => String(tag).trim())
            .filter(Boolean)
        : [];
    const alternateGreetings = Array.isArray(character?.alternateGreetings)
        ? character.alternateGreetings.map((item) => String(item || '').trim()).filter(Boolean)
        : [];
    const notes = [];
    if (bio) notes.push(bio);
    notes.push('Imported from JanitorAI with JaniTavern Extra.');
    if (creator) notes.push(`Creator: ${creator}`);
    if (!character?.owned) {
        notes.push('Some JanitorAI prompt fields may be hidden for characters you do not own; only the readable fields were imported.');
    }
    const creatorNotes = notes.join('\n\n');
    return {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        name,
        description,
        personality,
        scenario,
        first_mes: firstMessage,
        mes_example: exampleDialogs,
        creatorcomment: creatorNotes,
        creator_notes: creatorNotes,
        creator,
        tags,
        talkativeness: 0.5,
        fav: false,
        alternate_greetings: alternateGreetings,
        data: {
            name,
            description,
            personality,
            scenario,
            first_mes: firstMessage,
            mes_example: exampleDialogs,
            creator_notes: creatorNotes,
            system_prompt: '',
            post_history_instructions: '',
            alternate_greetings: alternateGreetings,
            tags,
            creator,
            character_version: '',
            extensions: {
                talkativeness: 0.5,
                fav: false,
                world: '',
                depth_prompt: { prompt: '', depth: 4, role: 'system' },
            },
        },
    };
}

let characterCrcTable = null;

function getCharacterCrcTable() {
    if (characterCrcTable) return characterCrcTable;
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
        let c = n;
        for (let k = 0; k < 8; k += 1) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        }
        table[n] = c >>> 0;
    }
    characterCrcTable = table;
    return table;
}

function crc32(bytes) {
    const table = getCharacterCrcTable();
    let crc = 0xffffffff;
    for (let index = 0; index < bytes.length; index += 1) {
        crc = table[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function readUint32BE(bytes, offset) {
    return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function writeUint32BE(bytes, offset, value) {
    bytes[offset] = (value >>> 24) & 0xff;
    bytes[offset + 1] = (value >>> 16) & 0xff;
    bytes[offset + 2] = (value >>> 8) & 0xff;
    bytes[offset + 3] = value & 0xff;
}

function encodeUtf8Base64(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return btoa(binary);
}

function buildPngTextChunk(keyword, text) {
    const keywordBytes = new TextEncoder().encode(`${keyword}\0`);
    const textBytes = new TextEncoder().encode(text);
    const typeBytes = new TextEncoder().encode('tEXt');
    const data = new Uint8Array(keywordBytes.length + textBytes.length);
    data.set(keywordBytes, 0);
    data.set(textBytes, keywordBytes.length);
    const chunk = new Uint8Array(12 + data.length);
    writeUint32BE(chunk, 0, data.length);
    chunk.set(typeBytes, 4);
    chunk.set(data, 8);
    const crcInput = new Uint8Array(4 + data.length);
    crcInput.set(typeBytes, 0);
    crcInput.set(data, 4);
    writeUint32BE(chunk, 8 + data.length, crc32(crcInput));
    return chunk;
}

function embedCharacterCardInPng(pngBytes, cardJson) {
    const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if (!(pngBytes instanceof Uint8Array) || pngBytes.length < 8 || !signature.every((value, index) => pngBytes[index] === value)) {
        throw new Error('Portrait image is not a valid PNG.');
    }
    const textChunk = buildPngTextChunk('chara', encodeUtf8Base64(cardJson));
    const parts = [pngBytes.subarray(0, 8)];
    let offset = 8;
    let inserted = false;
    while (offset + 8 <= pngBytes.length) {
        const length = readUint32BE(pngBytes, offset);
        const type = String.fromCharCode(pngBytes[offset + 4], pngBytes[offset + 5], pngBytes[offset + 6], pngBytes[offset + 7]);
        const chunkEnd = offset + 12 + length;
        if (chunkEnd > pngBytes.length) throw new Error('Portrait PNG is truncated.');
        let skip = false;
        if (type === 'tEXt') {
            const data = pngBytes.subarray(offset + 8, offset + 8 + length);
            const zeroIndex = data.indexOf(0);
            const keyword = zeroIndex >= 0
                ? String.fromCharCode(...data.subarray(0, zeroIndex))
                : '';
            const lower = keyword.toLowerCase();
            if (lower === 'chara' || lower === 'ccv3') skip = true;
        }
        if (!skip) parts.push(pngBytes.subarray(offset, chunkEnd));
        if (!inserted && type === 'IHDR') {
            parts.push(textChunk);
            inserted = true;
        }
        offset = chunkEnd;
    }
    if (offset !== pngBytes.length) throw new Error('Portrait PNG has unexpected trailing data.');
    if (!inserted) parts.splice(1, 0, textChunk);
    const totalLength = parts.reduce((sum, part) => sum + part.length, 0);
    const output = new Uint8Array(totalLength);
    let cursor = 0;
    for (const part of parts) {
        output.set(part, cursor);
        cursor += part.length;
    }
    return output;
}

function drawImageCover(ctx, image, sourceWidth, sourceHeight, width, height) {
    if (!sourceWidth || !sourceHeight) throw new Error('Portrait has no size.');
    const scale = Math.max(width / sourceWidth, height / sourceHeight);
    const drawWidth = sourceWidth * scale;
    const drawHeight = sourceHeight * scale;
    ctx.fillStyle = '#1f2430';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(image, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
}

async function drawPortraitFromBlob(ctx, blob, width, height) {
    if (typeof createImageBitmap === 'function') {
        let bitmap = null;
        try {
            bitmap = await createImageBitmap(blob);
            drawImageCover(ctx, bitmap, bitmap.width, bitmap.height, width, height);
            return true;
        } catch {
            return false;
        } finally {
            bitmap?.close?.();
        }
    }
    const objectUrl = URL.createObjectURL(blob);
    try {
        const image = new Image();
        image.decoding = 'async';
        await new Promise((resolve, reject) => {
            image.onload = () => resolve();
            image.onerror = () => reject(new Error('Could not decode the portrait image.'));
            image.src = objectUrl;
        });
        drawImageCover(ctx, image, image.naturalWidth || image.width, image.naturalHeight || image.height, width, height);
        return true;
    } catch {
        return false;
    } finally {
        URL.revokeObjectURL(objectUrl);
    }
}

function drawFallbackPortrait(ctx, character, width, height) {
    const name = String(character?.name || 'Character');
    let hash = 0;
    for (let index = 0; index < name.length; index += 1) {
        hash = ((hash << 5) - hash + name.charCodeAt(index)) | 0;
    }
    const hue = Math.abs(hash) % 360;
    const gradient = ctx.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, `hsl(${hue}, 48%, 42%)`);
    gradient.addColorStop(1, `hsl(${(hue + 48) % 360}, 52%, 22%)`);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(width * 0.46)}px sans-serif`;
    ctx.fillText(getCharacterInitial(name), width / 2, height / 2);
}

async function renderCharacterPortraitPng(character) {
    const canvas = document.createElement('canvas');
    canvas.width = CHARACTER_PORTRAIT_WIDTH;
    canvas.height = CHARACTER_PORTRAIT_HEIGHT;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not prepare the portrait image.');
    let drewPortrait = false;
    if (character?.imageUrl) {
        try {
            const response = await fetch(character.imageUrl, { mode: 'cors', credentials: 'omit' });
            if (response.ok) {
                const blob = await response.blob();
                drewPortrait = await drawPortraitFromBlob(
                    ctx,
                    blob,
                    CHARACTER_PORTRAIT_WIDTH,
                    CHARACTER_PORTRAIT_HEIGHT,
                );
            }
        } catch {
            drewPortrait = false;
        }
    }
    if (!drewPortrait) {
        drawFallbackPortrait(ctx, character, CHARACTER_PORTRAIT_WIDTH, CHARACTER_PORTRAIT_HEIGHT);
    }
    const pngBlob = await new Promise((resolve, reject) => {
        try {
            canvas.toBlob(
                (blob) => (blob ? resolve(blob) : reject(new Error('Could not render the portrait image.'))),
                'image/png',
            );
        } catch (error) {
            reject(error);
        }
    });
    const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
    return embedCharacterCardInPng(pngBytes, JSON.stringify(buildSillyTavernCard(character)));
}

function characterImportFileName(name) {
    const cleaned = String(name || 'character')
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/[. ]+$/g, '')
        .slice(0, 80);
    return `${cleaned || 'character'}.png`;
}

async function importCharacterIntoSillyTavern(character) {
    const name = String(character?.name || 'Unnamed character').trim() || 'Unnamed character';
    const pngBytes = await renderCharacterPortraitPng(character);
    const formData = new FormData();
    formData.append(
        'avatar',
        new File([pngBytes], characterImportFileName(name), { type: 'image/png' }),
    );
    formData.append('file_type', 'png');
    formData.append('user_name', name1 || '');

    let response;
    try {
        response = await fetch('/api/characters/import', {
            method: 'POST',
            headers: getRequestHeaders({ omitContentType: true }),
            body: formData,
            cache: 'no-cache',
        });
    } catch (error) {
        throw new Error(`Could not reach SillyTavern's import endpoint: ${formatError(error)}`);
    }
    let payload = null;
    try {
        payload = await response.json();
    } catch {
        payload = null;
    }
    if (!response.ok) {
        const detail = typeof payload?.error === 'string' ? payload.error : `HTTP ${response.status}`;
        throw new Error(`SillyTavern could not import ${name}: ${detail}`);
    }
    if (payload?.error) {
        const detail = typeof payload.error === 'string' ? payload.error : 'the character card was rejected';
        throw new Error(`SillyTavern could not read ${name}'s character card: ${detail}`);
    }
    if (!payload?.file_name) {
        throw new Error(`SillyTavern did not confirm the import of ${name}.`);
    }
    return payload.file_name;
}

function getSelectedCharacter() {
    if (selected_group || this_chid === undefined) return null;
    return characters[this_chid] || null;
}

function getOpenNewChatBlockedReason() {
    const customUrl = String(oai_settings?.custom_url || '').trim();
    if (oai_settings?.chat_completion_source !== 'custom' || !/^https?:\/\//i.test(customUrl)) {
        return 'Use the Custom (OpenAI-compatible) chat completion with JaniTavern\'s Base URL before using Open New Chat.';
    }
    if (!getSelectedCharacter()) {
        return 'Select a SillyTavern character (not a group) before using Open New Chat.';
    }
    if (isGenerating()) {
        return 'Wait for SillyTavern to finish generating before using Open New Chat.';
    }
    if (swipeState !== SWIPE_STATE.NONE) {
        return 'Wait for the current SillyTavern swipe to finish before using Open New Chat.';
    }
    return '';
}

function getImportCurrentChatBlockedReason() {
    const customUrl = String(oai_settings?.custom_url || '').trim();
    if (oai_settings?.chat_completion_source !== 'custom' || !/^https?:\/\//i.test(customUrl)) {
        return 'Use the Custom (OpenAI-compatible) chat completion with JaniTavern\'s Base URL before using Import Current Chat.';
    }
    const character = getSelectedCharacter();
    if (!character) {
        return 'Select a SillyTavern character (not a group) before using Import Current Chat.';
    }
    if (!character.avatar) {
        return 'The selected SillyTavern character has no avatar file to import the chat into.';
    }
    if (isGenerating()) {
        return 'Wait for SillyTavern to finish generating before using Import Current Chat.';
    }
    if (swipeState !== SWIPE_STATE.NONE) {
        return 'Wait for the current SillyTavern swipe to finish before using Import Current Chat.';
    }
    if (document.getElementById('curEditTextarea')) {
        return 'Finish the SillyTavern edit before using Import Current Chat.';
    }
    return '';
}

function handleOpenNewChatClick() {
    if (state.busy) return;
    const blocked = getOpenNewChatBlockedReason();
    if (blocked) {
        setActionStatus('error', blocked);
        notify('info', blocked);
        return;
    }
    runOpenNewChat();
}

async function runOpenNewChat() {
    if (state.busy) return;
    const chid = this_chid;
    const character = characters[chid];
    const beforeChat = character?.chat;
    setBusy(true);
    setActionStatus('loading', 'Opening a new chat in JanitorAI and SillyTavern...');
    let bridgeOpened = false;

    try {
        const result = await requestBridgeAction('/jani/new-chat', 'Open New Chat', NEW_CHAT_TIMEOUT_MS);
        bridgeOpened = true;

        if (String(this_chid) !== String(chid) || selected_group || characters[chid] !== character) {
            throw new Error('The SillyTavern character changed while JaniTavern was opening the chat.');
        }

        await doNewChat();
        if (String(this_chid) !== String(chid) || characters[chid] !== character) {
            throw new Error('The SillyTavern character changed while opening the new chat.');
        }
        if (!characters[chid]?.chat || characters[chid].chat === beforeChat) {
            throw new Error('SillyTavern did not open a new chat. Close any open character creation menu and try again.');
        }

        const name = result?.characterName ? ` with ${result.characterName}` : '';
        const message = `New chat opened in SillyTavern and JanitorAI${name}.`;
        setActionStatus('ok', message);
        notify('success', message);
    } catch (error) {
        const detail = formatError(error);
        const message = bridgeOpened
            ? `New JanitorAI chat opened, but SillyTavern did not open a new chat: ${detail}`
            : `Open New Chat failed: ${detail}`;
        setActionStatus('error', message);
        notify('error', message);
    } finally {
        setBusy(false);
    }
}

function handleImportCurrentChatClick() {
    if (state.busy) return;
    const blocked = getImportCurrentChatBlockedReason();
    if (blocked) {
        setActionStatus('error', blocked);
        notify('info', blocked);
        return;
    }
    runImportCurrentChat();
}

async function runImportCurrentChat() {
    if (state.busy) return;
    const chid = this_chid;
    const character = characters[chid];
    setBusy(true);
    setActionStatus('loading', 'Exporting the current JanitorAI chat and importing it into SillyTavern...');

    try {
        const result = await requestBridgeAction('/jani/import-current-chat', 'Import Current Chat', IMPORT_CHAT_TIMEOUT_MS);
        const messages = Array.isArray(result?.json?.messages) ? result.json.messages : null;
        if (!messages || messages.length === 0) {
            throw new Error('The open JanitorAI chat has no messages to import.');
        }
        if (String(this_chid) !== String(chid) || selected_group || characters[chid] !== character) {
            throw new Error('The SillyTavern character changed while the chat was being exported. Try again.');
        }

        const fileName = String(result?.fileName || 'JanitorAI chat.json');
        const chatFile = new File(
            [JSON.stringify(result.json)],
            fileName.toLowerCase().endsWith('.json') ? fileName : `${fileName}.json`,
            { type: 'application/json' },
        );
        const form = new FormData();
        form.set('file_type', 'json');
        form.set('avatar', chatFile);
        form.set('user_name', name1 || 'User');
        form.set('avatar_url', character.avatar);
        form.set('character_name', character.name || 'Character');

        let response;
        try {
            response = await fetch('/api/chats/import', {
                method: 'POST',
                headers: getRequestHeaders({ omitContentType: true }),
                body: form,
                cache: 'no-cache',
            });
        } catch {
            throw new Error('Could not reach SillyTavern to import the chat file.');
        }

        let payload = null;
        try {
            payload = await response.json();
        } catch {
            payload = null;
        }
        if (!response.ok) {
            throw new Error(response.status === 400
                ? 'SillyTavern rejected the import. Check the selected character and try again.'
                : `SillyTavern returned ${response.status} while importing the chat.`);
        }
        if (!payload?.res || !Array.isArray(payload.fileNames) || payload.fileNames.length === 0) {
            throw new Error('SillyTavern could not import the chat file.');
        }

        const importedFile = String(payload.fileNames[0]).replace(/\.jsonl$/i, '');
        await openCharacterChat(importedFile);
        if (characters[chid]?.chat !== importedFile) {
            throw new Error('SillyTavern did not open the imported chat.');
        }

        const message = `Imported ${messages.length} message(s) from the current JanitorAI chat into SillyTavern.`;
        setActionStatus('ok', message);
        notify('success', message);
    } catch (error) {
        const message = `Import Current Chat failed: ${formatError(error)}`;
        setActionStatus('error', message);
        notify('error', message);
    } finally {
        setBusy(false);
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
        const message = 'Write a draft in the message box first, then choose Enhance.';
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
        const message = 'Add an instruction or idea in the message box first, then click Write.';
        setActionStatus('error', message);
        notify('info', message);
        textarea.focus();
        return;
    }
    runHelper('write', direction, originalInput);
}

function getSwipeBlockedReason() {
    const customUrl = String(oai_settings?.custom_url || '').trim();
    if (oai_settings?.chat_completion_source !== 'custom' || !/^https?:\/\//i.test(customUrl)) {
        return 'Use the Custom (OpenAI-compatible) chat completion with JaniTavern\'s Base URL before using Swipe.';
    }
    if (!Array.isArray(chat) || chat.length === 0) {
        return 'Open a SillyTavern chat with a character reply before using Swipe.';
    }
    if (isGenerating()) {
        return 'Wait for SillyTavern to finish generating before using Swipe.';
    }
    if (swipeState !== SWIPE_STATE.NONE) {
        return 'Wait for the current SillyTavern swipe to finish before using Swipe again.';
    }
    const lastId = chat.length - 1;
    const lastMessage = chat[lastId];
    if (!lastMessage || lastMessage.is_user) {
        return 'Get a reply from the character before using Swipe.';
    }
    if (!isMessageSwipeable(lastId, lastMessage)) {
        return 'The last SillyTavern message cannot be swiped.';
    }
    if (!document.querySelector(`#chat .mes[mesid="${lastId}"]`)) {
        return 'Scroll to the last SillyTavern reply before using Swipe.';
    }
    const explicitOverswipe = typeof lastMessage?.extra?.overswipe_behavior === 'string'
        ? lastMessage.extra.overswipe_behavior
        : null;
    const overswipe = explicitOverswipe
        ?? (lastId === 0 && !chat_metadata.tainted
            ? OVERSWIPE_BEHAVIOR.REGENERATE
            : getOverswipeBehavior(lastId, lastMessage));
    if (overswipe !== OVERSWIPE_BEHAVIOR.REGENERATE) {
        return 'This SillyTavern message has a custom overswipe setting that does not regenerate replies.';
    }
    return '';
}

function handleSwipeClick() {
    if (state.busy) return;
    const blocked = getSwipeBlockedReason();
    if (blocked) {
        setActionStatus('error', blocked);
        notify('info', blocked);
        return;
    }
    runSwipe();
}

async function runSwipe() {
    if (state.busy) return;
    const lastId = chat.length - 1;
    const lastMessage = chat[lastId];
    const swipesBefore = Array.isArray(lastMessage.swipes) ? lastMessage.swipes.length : 1;
    setBusy(true);
    setActionStatus('loading', 'Asking JaniTavern to swipe the last reply...');
    let armed = false;

    try {
        await requestRegenerate(false);
        armed = true;

        const blocked = getSwipeBlockedReason();
        if (blocked || chat.length - 1 !== lastId || chat[lastId] !== lastMessage) {
            throw new Error(blocked || 'The SillyTavern chat changed while waiting for JaniTavern. Try Swipe again.');
        }

        if (!chat_metadata.tainted && lastId === 0) {
            chat_metadata.tainted = true;
        }
        const forceSwipeId = Array.isArray(lastMessage.swipes) ? lastMessage.swipes.length : swipesBefore;
        await swipe(null, SWIPE_DIRECTION.RIGHT, {
            source: SWIPE_SOURCE.SLASH_COMMAND,
            repeated: false,
            forceMesId: lastId,
            forceSwipeId,
        });
        if (chat[chat.length - 1] !== lastMessage
            || !Array.isArray(lastMessage.swipes)
            || lastMessage.swipes.length <= swipesBefore) {
            throw new Error('Swipe did not finish. Check the JaniTavern Console for errors.');
        }
        setActionStatus('ok', 'Swipe finished. Review the new reply.');
    } catch (error) {
        const message = formatError(error);
        setActionStatus('error', `Swipe failed: ${message}`);
        notify('error', `Swipe failed: ${message}`);
    } finally {
        if (armed) await cancelRegenerate();
        setBusy(false);
    }
}

async function requestSwipeNavigation(direction) {
    const baseUrl = getJaniTavernBaseUrl();
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), SWIPE_NAV_TIMEOUT_MS);

    try {
        let response;
        try {
            response = await fetch(`${baseUrl}/jani/swipe`, {
                method: 'POST',
                headers: getBridgeHeaders({ 'content-type': 'application/json' }),
                body: JSON.stringify({ direction }),
                signal: controller.signal,
                cache: 'no-store',
            });
        } catch (error) {
            if (error?.name === 'AbortError') {
                throw new Error('JaniTavern did not answer in time.');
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
                throw new Error('JaniTavern does not have the swipe navigation endpoint. Restart JaniTavern to load the new version.');
            }
            const detail = payload?.error?.message
                || (response.status === 401
                    ? 'Enter the JaniTavern API key in JaniTavern Extra.'
                    : response.status === 403
                        ? 'Turn on "Allow connections from other devices on my local network" in JaniTavern.'
                        : `JaniTavern returned ${response.status}`);
            throw new Error(detail);
        }
        return payload;
    } finally {
        clearTimeout(timeout);
    }
}

function getLatestSwipeInfo() {
    const latest = getLatestCharacterMessage();
    if (!latest) return null;
    const swipesLength = Array.isArray(latest.message.swipes) ? latest.message.swipes.length : 0;
    const swipeCount = Math.max(1, swipesLength || 1);
    const rawId = Number.isInteger(latest.message.swipe_id) ? latest.message.swipe_id : 0;
    const swipeId = Math.min(swipeCount - 1, Math.max(0, rawId));
    return { ...latest, swipeCount, swipeId };
}

function getSwipeNavBlockedReason(direction, info = getLatestSwipeInfo()) {
    const customUrl = String(oai_settings?.custom_url || '').trim();
    if (oai_settings?.chat_completion_source !== 'custom' || !/^https?:\/\//i.test(customUrl)) {
        return 'Use the Custom (OpenAI-compatible) chat completion with JaniTavern\'s Base URL before using the swipe controls.';
    }
    if (!Array.isArray(chat) || chat.length === 0) {
        return 'Open a SillyTavern chat with a character reply before using the swipe controls.';
    }
    if (isGenerating()) {
        return 'Wait for SillyTavern to finish generating before using the swipe controls.';
    }
    if (swipeState !== SWIPE_STATE.NONE) {
        return 'Wait for the current SillyTavern swipe to finish before using the swipe controls again.';
    }
    if (document.getElementById('curEditTextarea')) {
        return 'Finish the SillyTavern edit before using the swipe controls.';
    }
    if (state.appSettingsLoaded && state.appSettings && state.appSettings.sendNewChat !== false) {
        return 'Turn off "Start a new JanitorAI chat for every prompt" in JaniTavern settings before using the swipe controls.';
    }
    if (!info) {
        return 'Get a reply from the character before using the swipe controls.';
    }
    const { mesId, message, swipeId, swipeCount } = info;
    if (!isMessageSwipeable(mesId, message)) {
        return 'The latest SillyTavern message cannot be swiped.';
    }
    if (!document.querySelector(`#chat .mes[mesid="${mesId}"]`)) {
        return 'Scroll to the latest SillyTavern reply before using the swipe controls.';
    }
    if (direction === 'previous' && swipeId <= 0) {
        return 'This is already the first SillyTavern swipe.';
    }
    if (direction === 'next' && swipeId >= swipeCount - 1) {
        return 'This is already the last SillyTavern swipe.';
    }
    return '';
}

function handleSwipeNavClick(direction) {
    if (state.busy) return;
    const info = getLatestSwipeInfo();
    if (direction === 'next' && info && info.mesId > 0 && info.swipeId >= info.swipeCount - 1) {
        handleSwipeClick();
        return;
    }
    const blocked = getSwipeNavBlockedReason(direction, info);
    if (blocked) {
        setActionStatus('error', blocked);
        notify('info', blocked);
        return;
    }
    runSwipeNavigation(direction, info);
}

async function runSwipeNavigation(direction, info = getLatestSwipeInfo()) {
    if (state.busy || !info) return;
    if (direction !== 'previous' && direction !== 'next') return;
    const lastId = info.mesId;
    const lastMessage = info.message;
    const targetSwipeId = info.swipeId + (direction === 'next' ? 1 : -1);
    if (targetSwipeId < 0 || targetSwipeId >= info.swipeCount) return;
    const label = direction === 'next' ? 'next' : 'previous';
    setBusy(true);
    setActionStatus('loading', `Moving to the ${label} swipe in SillyTavern and JanitorAI...`);

    try {
        const [janitorSettled, stSettled] = await Promise.allSettled([
            requestSwipeNavigation(direction),
            swipe(null, direction === 'next' ? SWIPE_DIRECTION.RIGHT : SWIPE_DIRECTION.LEFT, {
                source: SWIPE_SOURCE.SLASH_COMMAND,
                repeated: false,
                forceMesId: lastId,
                forceSwipeId: targetSwipeId,
            }),
        ]);
        const stMoved = stSettled.status === 'fulfilled'
            && chat[chat.length - 1] === lastMessage
            && chat[lastId]?.swipe_id === targetSwipeId;
        if (!stMoved) {
            const reason = stSettled.status === 'rejected'
                ? formatError(stSettled.reason)
                : 'SillyTavern did not switch to the requested swipe.';
            const message = janitorSettled.status === 'fulfilled'
                ? `JanitorAI moved, but SillyTavern did not switch swipes: ${reason}`
                : `Swipe navigation failed: ${reason}`;
            setActionStatus('error', message);
            notify('error', message);
            return;
        }
        if (janitorSettled.status === 'rejected') {
            const message = `SillyTavern moved to swipe ${targetSwipeId + 1}/${info.swipeCount}, but JanitorAI did not move: ${formatError(janitorSettled.reason)}`;
            setActionStatus('error', message);
            notify('error', message);
            return;
        }
        setActionStatus('ok', `Swipe ${targetSwipeId + 1}/${info.swipeCount} is active in SillyTavern and JanitorAI.`);
    } catch (error) {
        const message = formatError(error);
        setActionStatus('error', `Swipe navigation failed: ${message}`);
        notify('error', `Swipe navigation failed: ${message}`);
    } finally {
        setBusy(false);
        updateSwipeNavigation();
    }
}

function createSwipeNavigation() {
    const nav = document.createElement('div');
    nav.className = 'jt-extra-swipe-nav';
    nav.setAttribute('role', 'group');
    nav.setAttribute('aria-label', 'Synced swipe controls');

    const previous = document.createElement('button');
    previous.type = 'button';
    previous.className = 'jt-extra-swipe-button jt-extra-swipe-previous';
    previous.title = 'Previous swipe in SillyTavern and JanitorAI';
    previous.setAttribute('aria-label', 'Previous swipe');
    previous.innerHTML = '<i class="fa-solid fa-chevron-left" aria-hidden="true"></i>';
    previous.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        handleSwipeNavClick('previous');
    });

    const counter = document.createElement('span');
    counter.className = 'jt-extra-swipe-counter';
    counter.setAttribute('aria-live', 'polite');

    const next = document.createElement('button');
    next.type = 'button';
    next.className = 'jt-extra-swipe-button jt-extra-swipe-next';
    next.title = 'Next swipe in SillyTavern and JanitorAI, or generate a new swipe at the end';
    next.setAttribute('aria-label', 'Next swipe');
    next.innerHTML = '<i class="fa-solid fa-chevron-right" aria-hidden="true"></i>';
    next.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        handleSwipeNavClick('next');
    });

    nav.append(previous, counter, next);
    return nav;
}

function isSwipeNavMessage(info) {
    const message = info?.message;
    return Boolean(message)
        && !message.is_user
        && !message.is_system
        && message.extra?.swipeable !== false
        && !message.extra?.isSmallSys;
}

function clearSwipeNavRetry() {
    if (state.swipeNavRetryTimer) {
        clearTimeout(state.swipeNavRetryTimer);
        state.swipeNavRetryTimer = null;
    }
    state.swipeNavRetryCount = 0;
}

function scheduleSwipeNavRetry() {
    if (state.swipeNavRetryTimer || state.swipeNavRetryCount >= 40) return;
    state.swipeNavRetryCount += 1;
    state.swipeNavRetryTimer = window.setTimeout(() => {
        state.swipeNavRetryTimer = null;
        updateSwipeNavigation();
    }, 150);
}

function updateSwipeNavigation() {
    const info = getLatestSwipeInfo();
    const host = info && isSwipeNavMessage(info)
        ? document.querySelector(`#chat .mes[mesid="${info.mesId}"] .mes_block`)
        : null;
    const navs = [...document.querySelectorAll('.jt-extra-swipe-nav')];
    let nav = host ? navs.find((el) => el.parentElement === host) || null : null;
    for (const el of navs) {
        if (el !== nav) el.remove();
    }
    if (!host) {
        clearSwipeNavRetry();
        return;
    }
    if (!nav) {
        nav = createSwipeNavigation();
        host.appendChild(nav);
    }
    const previous = nav.querySelector('.jt-extra-swipe-previous');
    const next = nav.querySelector('.jt-extra-swipe-next');
    const counter = nav.querySelector('.jt-extra-swipe-counter');
    const swiping = swipeState !== SWIPE_STATE.NONE;
    const locked = state.busy
        || isGenerating()
        || swiping
        || Boolean(document.getElementById('curEditTextarea'));
    if (counter) counter.textContent = `${info.swipeId + 1}/${info.swipeCount}`;
    nav.dataset.swipeId = String(info.swipeId);
    nav.dataset.swipeCount = String(info.swipeCount);
    if (previous) {
        previous.disabled = locked || info.swipeId <= 0;
        previous.setAttribute('aria-disabled', String(previous.disabled));
    }
    if (next) {
        next.disabled = locked;
        next.setAttribute('aria-disabled', String(next.disabled));
    }
    if (swiping && !state.busy && !isGenerating()) {
        scheduleSwipeNavRetry();
    } else {
        clearSwipeNavRetry();
    }
}

function getContinueBlockedReason() {
    const customUrl = String(oai_settings?.custom_url || '').trim();
    if (oai_settings?.chat_completion_source !== 'custom' || !/^https?:\/\//i.test(customUrl)) {
        return 'Use the Custom (OpenAI-compatible) chat completion with JaniTavern\'s Base URL before using Continue.';
    }
    if (!Array.isArray(chat) || chat.length === 0) {
        return 'Open a SillyTavern chat with a character reply before using Continue.';
    }
    if (isGenerating()) {
        return 'Wait for SillyTavern to finish generating before using Continue.';
    }
    if (swipeState !== SWIPE_STATE.NONE) {
        return 'Wait for the current SillyTavern swipe to finish before using Continue.';
    }
    if (document.getElementById('curEditTextarea')) {
        return 'Finish the SillyTavern edit before using Continue.';
    }
    const lastId = chat.length - 1;
    const lastMessage = chat[lastId];
    if (!lastMessage || lastMessage.is_user) {
        return 'Get a reply from the character before using Continue.';
    }
    if (lastMessage.is_system) {
        return 'The last SillyTavern message is hidden and cannot be continued.';
    }
    if (!document.querySelector(`#chat .mes[mesid="${lastId}"]`)) {
        return 'Scroll to the last SillyTavern reply before using Continue.';
    }
    return '';
}

function handleContinueClick() {
    if (state.busy) return;
    const blocked = getContinueBlockedReason();
    if (blocked) {
        setActionStatus('error', blocked);
        notify('info', blocked);
        return;
    }
    runContinue();
}

async function runContinue() {
    if (state.busy) return;
    const lastId = chat.length - 1;
    const lastMessage = chat[lastId];
    const textBefore = typeof lastMessage?.mes === 'string' ? lastMessage.mes : '';
    const textarea = getTextarea();
    setBusy(true);
    setActionStatus('loading', 'Asking JaniTavern to continue the last reply...');
    let armed = false;
    let clearedDraft = null;

    try {
        await requestContinue(false);
        armed = true;

        const blocked = getContinueBlockedReason();
        if (blocked || chat.length - 1 !== lastId || chat[lastId] !== lastMessage) {
            throw new Error(blocked || 'The SillyTavern chat changed while waiting for JaniTavern. Try Continue again.');
        }

        if (textarea && textarea.value) {
            clearedDraft = textarea.value;
            textarea.value = '';
            textarea.dispatchEvent(new Event('input', { bubbles: true }));
        }

        await Generate('continue');

        if (chat.length - 1 !== lastId || chat[lastId] !== lastMessage) {
            throw new Error('The SillyTavern chat changed while continuing the last reply.');
        }
        const textAfter = typeof lastMessage.mes === 'string' ? lastMessage.mes : '';
        if (!textAfter || textAfter.length <= textBefore.length) {
            throw new Error('Continue did not add any text to the last reply. Check the JaniTavern Console for errors.');
        }
        setActionStatus('ok', 'Continue finished. Review the updated reply.');
    } catch (error) {
        const message = formatError(error);
        setActionStatus('error', `Continue failed: ${message}`);
        notify('error', `Continue failed: ${message}`);
    } finally {
        if (clearedDraft !== null && textarea && textarea.value === '') {
            textarea.value = clearedDraft;
            textarea.dispatchEvent(new Event('input', { bubbles: true }));
        }
        if (armed) await cancelContinue();
        setBusy(false);
    }
}

function getLatestCharacterMessage() {
    if (!Array.isArray(chat) || chat.length === 0) return null;
    const mesId = chat.length - 1;
    const message = chat[mesId];
    if (!message || message.is_user || message.is_system) return null;
    return { mesId, message };
}

function getLiveEditBlockedReason() {
    const customUrl = String(oai_settings?.custom_url || '').trim();
    if (oai_settings?.chat_completion_source !== 'custom' || !/^https?:\/\//i.test(customUrl)) {
        return 'Use the Custom (OpenAI-compatible) chat completion with JaniTavern\'s Base URL before using Live Edit.';
    }
    if (!Array.isArray(chat) || chat.length === 0) {
        return 'Open a SillyTavern chat with a character reply before using Live Edit.';
    }
    if (isGenerating()) {
        return 'Wait for SillyTavern to finish generating before using Live Edit.';
    }
    if (swipeState !== SWIPE_STATE.NONE) {
        return 'Wait for the current SillyTavern swipe to finish before using Live Edit.';
    }
    if (state.appSettingsLoaded && state.appSettings && state.appSettings.sendNewChat !== false) {
        return 'Turn off "Start a new JanitorAI chat for every prompt" in JaniTavern settings before using Live Edit.';
    }
    const lastId = chat.length - 1;
    const lastMessage = chat[lastId];
    if (!lastMessage || lastMessage.is_user) {
        return 'Get a reply from the character before using Live Edit.';
    }
    if (lastMessage.is_system) {
        return 'The last SillyTavern message is not a character reply.';
    }
    if (lastId === 0) {
        return 'JanitorAI cannot edit the first message. Send a message and use Live Edit on a later character reply.';
    }
    if (!document.querySelector(`#chat .mes[mesid="${lastId}"]`)) {
        return 'Scroll to the latest SillyTavern reply before using Live Edit.';
    }
    return '';
}

function createLiveEditBar() {
    const bar = document.createElement('div');
    bar.className = 'jt-extra-live-edit-bar';
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'jt_extra_live_edit';
    button.className = 'jt-extra-live-edit-button';
    button.title = 'Edit the latest SillyTavern reply and save it to JanitorAI when you confirm';
    button.setAttribute('aria-label', 'Live Edit the latest SillyTavern reply');
    button.innerHTML = '<i class="fa-solid fa-pen-to-square" aria-hidden="true"></i><span>Live Edit</span>';
    button.addEventListener('click', handleLiveEditClick);
    bar.appendChild(button);
    return bar;
}

function updateLiveEditButton() {
    const enabled = getStoredSettings().showLiveEdit !== false;
    const latest = getLatestCharacterMessage();
    const host = enabled && latest && latest.mesId > 0
        ? document.querySelector(`#chat .mes[mesid="${latest.mesId}"] .mes_block`)
        : null;
    const bars = [...document.querySelectorAll('.jt-extra-live-edit-bar')];
    let bar = host ? bars.find((el) => el.parentElement === host) || null : null;
    for (const el of bars) {
        if (el !== bar) el.remove();
    }
    if (!host) {
        updateSwipeNavigation();
        return;
    }
    if (!bar) {
        bar = createLiveEditBar();
        host.prepend(bar);
    }
    const button = bar.querySelector('.jt-extra-live-edit-button');
    if (button) {
        button.disabled = state.busy || state.liveEditInFlight > 0;
        const editing = latest.mesId === state.liveEditPendingId && Boolean(document.getElementById('curEditTextarea'));
        button.classList.toggle('is-editing', editing);
        button.setAttribute('aria-pressed', String(editing));
    }
    updateSwipeNavigation();
}

function scheduleLiveEditRefresh() {
    if (state.liveEditRefreshTimer) return;
    state.liveEditRefreshTimer = window.setTimeout(() => {
        state.liveEditRefreshTimer = null;
        updateLiveEditButton();
    }, 50);
}

async function handleLiveEditClick(event) {
    event?.preventDefault();
    event?.stopPropagation();
    if (state.busy) return;
    const latest = getLatestCharacterMessage();
    const openEditor = document.getElementById('curEditTextarea');
    if (openEditor) {
        if (latest && state.liveEditPendingId === latest.mesId) {
            openEditor.focus();
            return;
        }
        const message = 'Finish or cancel the current SillyTavern edit before using Live Edit.';
        setActionStatus('error', message);
        notify('info', message);
        return;
    }
    const blocked = getLiveEditBlockedReason();
    if (blocked) {
        setActionStatus('error', blocked);
        notify('info', blocked);
        return;
    }
    if (!latest) return;
    const targetId = latest.mesId;
    const targetMessage = latest.message;
    state.liveEditPendingId = targetId;
    let opened = false;
    try {
        await messageEdit(targetId);
        opened = state.liveEditPendingId === targetId
            && chat.length - 1 === targetId
            && chat[targetId] === targetMessage
            && Boolean(document.getElementById('curEditTextarea'));
    } catch (error) {
        const message = formatError(error);
        state.liveEditPendingId = null;
        setActionStatus('error', `Live Edit failed: ${message}`);
        notify('error', `Live Edit failed: ${message}`);
        return;
    }
    if (!opened) {
        if (state.liveEditPendingId === targetId) state.liveEditPendingId = null;
        const message = 'SillyTavern did not open the editor for the latest reply. Try again.';
        setActionStatus('error', message);
        notify('error', message);
        return;
    }
    const textarea = document.getElementById('curEditTextarea');
    textarea?.focus();
    try {
        if (textarea) textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    } catch {
        // Some textarea types do not support selection ranges.
    }
    setActionStatus('', 'Live Edit is open. Confirm with SillyTavern\'s check mark to save it to JanitorAI.');
    updateLiveEditButton();
}

async function syncLiveEditToJaniTavern(text) {
    const editedText = typeof text === 'string' ? text : '';
    if (!editedText.trim()) {
        const message = 'The edited SillyTavern message is empty, so JanitorAI was not updated.';
        setActionStatus('error', message);
        notify('warning', message);
        return;
    }
    state.liveEditInFlight += 1;
    updateLiveEditButton();
    setActionStatus('loading', 'Saving the edited message to JanitorAI...');
    try {
        const result = await requestEdit(editedText);
        const changed = result?.changed !== false;
        const message = changed
            ? 'Edited message saved in SillyTavern and JanitorAI.'
            : 'Edited message saved in SillyTavern. JanitorAI already had the same text.';
        setActionStatus('ok', message);
        notify('success', message);
    } catch (error) {
        const message = `Saved in SillyTavern, but JanitorAI was not updated: ${formatError(error)}`;
        setActionStatus('error', message);
        notify('error', message);
    } finally {
        state.liveEditInFlight = Math.max(0, state.liveEditInFlight - 1);
        updateLiveEditButton();
    }
}

function bindLiveEditEvents() {
    const refreshEvents = [
        event_types.CHARACTER_MESSAGE_RENDERED,
        event_types.USER_MESSAGE_RENDERED,
        event_types.MESSAGE_EDITED,
        event_types.MESSAGE_UPDATED,
        event_types.MESSAGE_SWIPED,
        event_types.MESSAGE_SENT,
        event_types.MESSAGE_RECEIVED,
        event_types.MESSAGE_DELETED,
        event_types.MESSAGE_SWIPE_DELETED,
        event_types.CHAT_CHANGED,
        event_types.CHAT_LOADED,
        event_types.GENERATION_STARTED,
        event_types.GENERATION_ENDED,
        event_types.GENERATION_STOPPED,
        event_types.MORE_MESSAGES_LOADED,
    ];
    for (const name of refreshEvents) {
        if (!name) continue;
        eventSource.on(name, () => scheduleLiveEditRefresh());
    }

    eventSource.on(event_types.MESSAGE_EDITED, (messageId) => {
        const id = Number(messageId);
        if (state.liveEditPendingId === null || Number(state.liveEditPendingId) !== id) return;
        state.liveEditPendingId = null;
        const editedText = typeof chat[id]?.mes === 'string' ? chat[id].mes : '';
        scheduleLiveEditRefresh();
        window.setTimeout(() => {
            syncLiveEditToJaniTavern(editedText);
        }, 0);
    });

    eventSource.on(event_types.MESSAGE_UPDATED, (messageId) => {
        const id = Number(messageId);
        if (state.liveEditPendingId === null || Number(state.liveEditPendingId) !== id) return;
        if (!document.getElementById('curEditTextarea')) {
            state.liveEditPendingId = null;
            setActionStatus('', 'Live Edit cancelled.');
            scheduleLiveEditRefresh();
        }
    });

    eventSource.on(event_types.CHAT_CHANGED, () => {
        if (state.liveEditPendingId !== null) {
            state.liveEditPendingId = null;
            setActionStatus('', 'Live Edit cancelled.');
        }
        scheduleLiveEditRefresh();
    });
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
    bindLiveEditEvents();
    applyGenerationSettingsToSt();
    renderSettingsUI();
    updateButtonVisibility();
    syncToJaniTavern();
    loadAppSettings();
});
