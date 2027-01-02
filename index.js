import {
    extension_settings,
    renderExtensionTemplateAsync,
} from '../../../extensions.js';
import {
    Generate,
    chat,
    chat_metadata,
    characters,
    deleteLastMessage,
    deleteMessage,
    deleteSwipe,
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
    saveChatConditional,
    saveSettingsDebounced,
    swipe,
    swipeState,
    this_chid,
} from '../../../../script.js';
import { selected_group } from '../../../group-chats.js';
import { OVERSWIPE_BEHAVIOR, SWIPE_DIRECTION, SWIPE_SOURCE, SWIPE_STATE } from '../../../constants.js';
import { oai_settings } from '../../../openai.js';
import { POPUP_RESULT, POPUP_TYPE, callGenericPopup } from '../../../popup.js';
import { branchChat } from '../../../bookmarks.js';
import { getUserAvatars, initPersona, setUserAvatar, user_avatar } from '../../../personas.js';
import { power_user } from '../../../power-user.js';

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
const CHARACTER_CACHE_TIMEOUT_MS = 8000;
const SYNC_MARKER_SYNCED_TITLE = 'Synced with JaniTavern / JanitorAI';
const SYNC_MARKER_UNSYNCED_TITLE = 'Not synced with JaniTavern / JanitorAI';
const CHAT_SYNC_MARKER_SYNCED_TITLE = 'Message synced with JanitorAI';
const CHAT_SYNC_MARKER_FAILED_TITLE = 'Message sync failed';
const CHAT_SYNC_REQUEST_TIMEOUT_MS = 45000;
const AUTO_SYNC_MIN_MINUTES = 1;
const AUTO_SYNC_MAX_MINUTES = 1440;
const AUTO_CHARACTER_SYNC_DEFAULT_MINUTES = 30;
const AUTO_CHAT_SYNC_DEFAULT_MINUTES = 15;
const AUTO_MESSAGES_SYNC_DEFAULT_MINUTES = 5;
const AUTO_REPLY_SYNC_DELAY_MS = 900;
const AUTO_CHAT_SWITCH_DELAY_MS = 180;
const DEFINITION_HIDDEN_NOTE = 'JanitorAI hides this character\'s definition, so it cannot be extracted. After import, the prompt fields are empty and there is no initial message; fill the empty fields and add an initial message yourself.';
const CHARACTER_FILTER_GROUPS = [
    {
        key: 'rating',
        label: 'Rating',
        options: [
            { value: 'sfw', label: 'SFW' },
            { value: 'nsfw', label: 'NSFW' },
        ],
    },
    {
        key: 'visibility',
        label: 'Visibility',
        options: [
            { value: 'public', label: 'Public' },
            { value: 'private', label: 'Private' },
        ],
    },
    {
        key: 'ownership',
        label: 'Owned',
        options: [
            { value: 'owned', label: 'Owned' },
            { value: 'not-owned', label: 'Not owned' },
        ],
    },
    {
        key: 'favorite',
        label: 'Favorites',
        options: [
            { value: 'favorites', label: 'Favorites' },
            { value: 'non-favorites', label: 'Non-favorites' },
        ],
    },
];
const CHARACTER_FILTER_DEFAULTS = {
    query: '',
    rating: '',
    visibility: '',
    ownership: '',
    favorite: '',
};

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
    liveEditContext: null,
    liveEditInFlight: 0,
    liveActionInFlight: 0,
    liveEditRefreshTimer: null,
    emptyReplyCleanupTimer: null,
    emptyReplyCleanupChain: Promise.resolve(),
    emptyReplyCleanupArmed: false,
    emptyReplyCleanupAttempts: 0,
    emptyReplyCleanupBaseline: null,
    generationType: null,
    generationStopped: false,
    swipeNavRetryTimer: null,
    swipeNavRetryCount: 0,
    chatManagerOpen: false,
    chatManagerTab: 'characters',
    managerReturnFocus: null,
    characterFilters: { ...CHARACTER_FILTER_DEFAULTS },
    characterScan: {
        status: 'idle',
        jobId: null,
        pollToken: 0,
        progress: null,
        result: null,
        error: '',
        mode: 'full',
        selected: new Set(),
        importResults: {},
        importing: false,
        importProgress: null,
        importSummary: null,
    },
    syncCache: {
        characters: [],
        byId: new Map(),
        byName: new Map(),
        count: 0,
        updatedAt: null,
        loading: null,
    },
    markerRefreshTimer: null,
    markerObserver: null,
    observedContainers: new Set(),
    markerObserverRetry: null,
    hiddenHelpTooltip: { pinned: null },
    chatSync: {
        records: {},
        busy: false,
        mode: null,
        statusText: '',
        statusTone: '',
        details: '',
    },
    personaSync: {
        personas: [],
        links: {},
        chatPersonas: {},
        selected: new Set(),
        importResults: {},
        lastSyncAt: null,
        busy: false,
        importing: false,
        applying: false,
        statusText: '',
        statusTone: '',
        details: '',
        lastAutoSync: null,
    },
    autoSync: {
        timers: { character: null, chat: null, messages: null, reply: null },
        lastChatIdentity: null,
        pendingChatSwitch: null,
        chatSwitchTimer: null,
        switchingChat: false,
        suppressSwitchUntil: 0,
        lastStatus: null,
    },
};
let personaSyncTimer = null;
let personaChatChangeGuard = null;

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

function clampAutoSyncMinutes(value, fallback) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.round(clampNumber(parsed, AUTO_SYNC_MIN_MINUTES, AUTO_SYNC_MAX_MINUTES, fallback));
}

function normalizeAutoSyncSettings(raw) {
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    return {
        characterSync: source.characterSync !== false,
        characterScanMode: source.characterScanMode === 'quick' ? 'quick' : 'full',
        characterMinutes: clampAutoSyncMinutes(source.characterMinutes, AUTO_CHARACTER_SYNC_DEFAULT_MINUTES),
        chatSync: source.chatSync !== false,
        chatMinutes: clampAutoSyncMinutes(source.chatMinutes, AUTO_CHAT_SYNC_DEFAULT_MINUTES),
        messagesSync: source.messagesSync !== false,
        messagesAfterReply: source.messagesAfterReply !== false,
        messagesInterval: source.messagesInterval !== false,
        messagesMinutes: clampAutoSyncMinutes(source.messagesMinutes, AUTO_MESSAGES_SYNC_DEFAULT_MINUTES),
        openLinkedChat: source.openLinkedChat !== false,
    };
}

function formatTemperature(value) {
    return String(Math.round(Number(value) * 100) / 100);
}

function loadSettings() {
    const stored = getStoredSettings();
    const fallbackTemperature = clampTemperature(oai_settings?.temp_openai, 1);
    const fallbackMaxTokens = clampMaxTokens(oai_settings?.openai_max_tokens, 2048);
    const chatSync = normalizeChatSyncRecords(stored.chatSync);
    const personaSync = normalizePersonaSync(stored.personaSync);
    const settings = {
        showOpenNewChat: stored.showOpenNewChat !== false,
        showOpenChatPage: stored.showOpenChatPage !== false,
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
        syncedCharacters: Array.isArray(stored.syncedCharacters) ? stored.syncedCharacters : [],
        syncedCacheUpdatedAt: typeof stored.syncedCacheUpdatedAt === 'string' ? stored.syncedCacheUpdatedAt : null,
        autoSync: normalizeAutoSyncSettings(stored.autoSync),
        chatSync,
        personaSync,
    };
    extension_settings[extensionName] = settings;
    state.chatSync.records = chatSync;
    state.personaSync.personas = personaSync.personas;
    state.personaSync.links = personaSync.links;
    state.personaSync.chatPersonas = personaSync.chatPersonas;
    state.personaSync.lastSyncAt = personaSync.lastSyncAt;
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
    const openChatPage = document.getElementById('jt_extra_open_chat_page');
    const importCurrentChat = document.getElementById('jt_extra_import_current_chat');
    const divider = document.getElementById('jt_extra_menu_divider');
    const enhance = document.getElementById('jt_extra_enhance');
    const write = document.getElementById('jt_extra_write');
    const swipeAction = document.getElementById('jt_extra_swipe');
    const continueAction = document.getElementById('jt_extra_continue');
    updateLiveEditButton();
    if (!row || !toggle || !openNewChat || !openChatPage || !importCurrentChat || !divider
        || !enhance || !write || !swipeAction || !continueAction) return;

    const showOpenNewChat = settings.showOpenNewChat !== false;
    const showOpenChatPage = settings.showOpenChatPage !== false;
    const showImportCurrentChat = settings.showImportCurrentChat !== false;
    const showEnhance = settings.showEnhance !== false;
    const showWrite = settings.showWrite !== false;
    const showSwipe = settings.showSwipe !== false;
    const showContinue = settings.showContinue !== false;
    openNewChat.classList.toggle('jt-extra-hidden', !showOpenNewChat);
    openChatPage.classList.toggle('jt-extra-hidden', !showOpenChatPage);
    importCurrentChat.classList.toggle('jt-extra-hidden', !showImportCurrentChat);
    enhance.classList.toggle('jt-extra-hidden', !showEnhance);
    write.classList.toggle('jt-extra-hidden', !showWrite);
    swipeAction.classList.toggle('jt-extra-hidden', !showSwipe);
    continueAction.classList.toggle('jt-extra-hidden', !showContinue);
    const showChatManagement = showOpenNewChat || showOpenChatPage || showImportCurrentChat;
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

function getAutoSyncSettings() {
    const stored = getStoredSettings();
    if (!stored.autoSync || typeof stored.autoSync !== 'object' || Array.isArray(stored.autoSync)) {
        stored.autoSync = normalizeAutoSyncSettings(stored.autoSync);
    }
    return stored.autoSync;
}

function describeAutoSyncSchedule(auto) {
    const parts = [];
    if (auto.characterSync) {
        const mode = auto.characterScanMode === 'quick' ? 'Quick scan' : 'Full scan';
        parts.push(`character ${mode.toLowerCase()} every ${auto.characterMinutes} min`);
    }
    if (auto.chatSync) parts.push(`chat sync every ${auto.chatMinutes} min`);
    if (auto.messagesSync) {
        const messageParts = [];
        if (auto.messagesAfterReply) messageParts.push('after every reply');
        if (auto.messagesInterval) messageParts.push(`every ${auto.messagesMinutes} min`);
        if (messageParts.length > 0) parts.push(`message sync ${messageParts.join(' and ')}`);
    }
    if (auto.openLinkedChat) parts.push('linked JanitorAI chat opens when switching SillyTavern chats');
    if (parts.length === 0) return 'Automatic sync is off.';
    return `Automatic sync: ${parts.join('; ')}.`;
}

function renderAutoSyncStatus() {
    const status = document.getElementById('jt_extra_auto_sync_status');
    if (!status) return;
    const auto = getAutoSyncSettings();
    const last = state.autoSync.lastStatus;
    status.textContent = last?.text
        ? `${describeAutoSyncSchedule(auto)} ${last.text}`
        : describeAutoSyncSchedule(auto);
    status.dataset.state = last?.tone || '';
}

function updateAutoSyncControls() {
    const auto = getAutoSyncSettings();
    const characterSync = document.getElementById('jt_extra_auto_character_sync');
    const characterMode = document.getElementById('jt_extra_auto_character_mode');
    const characterMinutes = document.getElementById('jt_extra_auto_character_minutes');
    const chatSync = document.getElementById('jt_extra_auto_chat_sync');
    const chatMinutes = document.getElementById('jt_extra_auto_chat_minutes');
    const messagesSync = document.getElementById('jt_extra_auto_messages_sync');
    const messagesAfterReply = document.getElementById('jt_extra_auto_messages_after_reply');
    const messagesInterval = document.getElementById('jt_extra_auto_messages_interval');
    const messagesMinutes = document.getElementById('jt_extra_auto_messages_minutes');
    const openLinkedChat = document.getElementById('jt_extra_auto_open_linked_chat');

    if (characterSync) characterSync.checked = auto.characterSync;
    if (characterMode) {
        characterMode.disabled = !auto.characterSync;
        characterMode.value = auto.characterScanMode;
    }
    if (characterMinutes) {
        characterMinutes.disabled = !auto.characterSync;
        characterMinutes.value = String(auto.characterMinutes);
    }
    if (chatSync) chatSync.checked = auto.chatSync;
    if (chatMinutes) {
        chatMinutes.disabled = !auto.chatSync;
        chatMinutes.value = String(auto.chatMinutes);
    }
    if (messagesSync) messagesSync.checked = auto.messagesSync;
    if (messagesAfterReply) {
        messagesAfterReply.disabled = !auto.messagesSync;
        messagesAfterReply.checked = auto.messagesAfterReply;
    }
    if (messagesInterval) {
        messagesInterval.disabled = !auto.messagesSync;
        messagesInterval.checked = auto.messagesInterval;
    }
    if (messagesMinutes) {
        messagesMinutes.disabled = !auto.messagesSync || !auto.messagesInterval;
        messagesMinutes.value = String(auto.messagesMinutes);
    }
    if (openLinkedChat) openLinkedChat.checked = auto.openLinkedChat;
}

function saveAutoSyncSettings() {
    saveSettingsDebounced();
    configureAutoSyncTimers();
    renderAutoSyncStatus();
}

function setAutoSyncStatus(tone, text) {
    state.autoSync.lastStatus = text || tone
        ? { tone: tone || '', text: text || '', at: new Date().toISOString() }
        : null;
    renderAutoSyncStatus();
}

function renderSettingsUI() {
    const settings = getStoredSettings();
    const openNewChatToggle = document.getElementById('jt_extra_show_open_new_chat');
    const openChatPageToggle = document.getElementById('jt_extra_show_open_chat_page');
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
    if (openChatPageToggle) openChatPageToggle.checked = settings.showOpenChatPage !== false;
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
    updateAutoSyncControls();
    renderAutoSyncStatus();
}

function bindAutoSyncSettingsEvents() {
    const bindToggle = (id, key) => {
        const input = document.getElementById(id);
        if (!input) return;
        input.addEventListener('change', () => {
            const auto = getAutoSyncSettings();
            auto[key] = Boolean(input.checked);
            saveAutoSyncSettings();
            updateAutoSyncControls();
        });
    };
    const bindMinutes = (id, key) => {
        const input = document.getElementById(id);
        if (!input) return;
        input.addEventListener('change', () => {
            const auto = getAutoSyncSettings();
            const raw = String(input.value ?? '').trim();
            const parsed = Number(raw);
            if (!raw || !Number.isInteger(parsed) || parsed < AUTO_SYNC_MIN_MINUTES || parsed > AUTO_SYNC_MAX_MINUTES) {
                input.value = String(auto[key]);
                notify('error', `Automatic sync intervals must be whole minutes from ${AUTO_SYNC_MIN_MINUTES} to ${AUTO_SYNC_MAX_MINUTES}.`);
                return;
            }
            auto[key] = parsed;
            saveAutoSyncSettings();
            updateAutoSyncControls();
        });
    };

    bindToggle('jt_extra_auto_character_sync', 'characterSync');
    const modeInput = document.getElementById('jt_extra_auto_character_mode');
    modeInput?.addEventListener('change', () => {
        const auto = getAutoSyncSettings();
        auto.characterScanMode = modeInput.value === 'quick' ? 'quick' : 'full';
        saveAutoSyncSettings();
        updateAutoSyncControls();
    });
    bindMinutes('jt_extra_auto_character_minutes', 'characterMinutes');
    bindToggle('jt_extra_auto_chat_sync', 'chatSync');
    bindMinutes('jt_extra_auto_chat_minutes', 'chatMinutes');
    bindToggle('jt_extra_auto_messages_sync', 'messagesSync');
    bindToggle('jt_extra_auto_messages_after_reply', 'messagesAfterReply');
    bindToggle('jt_extra_auto_messages_interval', 'messagesInterval');
    bindMinutes('jt_extra_auto_messages_minutes', 'messagesMinutes');
    bindToggle('jt_extra_auto_open_linked_chat', 'openLinkedChat');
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
    const openChatPageToggle = document.getElementById('jt_extra_show_open_chat_page');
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

    openChatPageToggle?.addEventListener('change', () => {
        const settings = getStoredSettings();
        settings.showOpenChatPage = openChatPageToggle.checked;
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

    bindAutoSyncSettingsEvents();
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
            <button type="button" id="jt_extra_open_chat_page" class="jt-extra-menu-item" role="menuitem" title="Open this synced character's JanitorAI chat in the JaniTavern browser window, creating a new chat if none exists">
                <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
                <span>Open Chat Page</span>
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
    document.getElementById('jt_extra_open_chat_page')?.addEventListener('click', () => {
        setMenuOpen(false);
        handleOpenChatPageClick();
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

async function requestEdit(text, context = null) {
    const baseUrl = getJaniTavernBaseUrl();
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), EDIT_TIMEOUT_MS);
    const body = { text };
    if (typeof context?.originalText === 'string' && context.originalText.length > 0) {
        body.originalText = context.originalText;
    }
    if (Number.isInteger(context?.swipeId) && context.swipeId >= 0) {
        body.swipeId = context.swipeId;
    }
    if (context?.chatId !== undefined && context?.chatId !== null && String(context.chatId).trim()) {
        body.chatId = String(context.chatId).trim();
    }
    if (context?.messageId !== undefined && context?.messageId !== null && String(context.messageId).trim()) {
        body.messageId = String(context.messageId).trim();
    }
    if (context?.role === 'user' || context?.role === 'assistant') {
        body.role = context.role;
    }

    try {
        let response;
        try {
            response = await fetch(`${baseUrl}/jani/edit`, {
                method: 'POST',
                headers: getBridgeHeaders({ 'content-type': 'application/json' }),
                body: JSON.stringify(body),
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

async function requestMessageAction(path, body, label, timeoutMs = EDIT_TIMEOUT_MS) {
    const baseUrl = getJaniTavernBaseUrl();
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
        let response;
        try {
            response = await fetch(`${baseUrl}${path}`, {
                method: 'POST',
                headers: getBridgeHeaders({ 'content-type': 'application/json' }),
                body: JSON.stringify(body ?? {}),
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
        if (!payload || typeof payload !== 'object') {
            throw new Error(`JaniTavern returned an empty answer while ${label}.`);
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

function escapeHtml(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

function isBlankReplyText(value) {
    const text = typeof value === 'string' ? value.trim() : '';
    return text === '' || text === '...';
}

function isJaniTavernEndpoint() {
    if (oai_settings?.chat_completion_source !== 'custom') return false;
    const customUrl = String(oai_settings?.custom_url || '').trim();
    return /^https?:\/\//i.test(customUrl);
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
        return payload?.error?.message || 'That character scan is no longer available. Run Full scan or Quick scan again.';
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
    const { polling = false, body = null, timeoutMs = CHAR_SCAN_REQUEST_TIMEOUT_MS } = options;
    const baseUrl = getJaniTavernBaseUrl();
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
        let response;
        try {
            response = await fetch(`${baseUrl}${path}`, {
                method,
                headers: getBridgeHeaders(method === 'POST' ? { 'content-type': 'application/json' } : {}),
                body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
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
            throw new Error(characterScanErrorMessage(response, payload, { polling }) || `JaniTavern returned ${response.status} while ${label}.`);
        }
        if (!payload || typeof payload !== 'object') {
            throw new Error(`JaniTavern returned an empty answer while ${label}.`);
        }
        return payload;
    } finally {
        clearTimeout(timeout);
    }
}

function requestCharacterScanStart(mode = 'full') {
    return requestCharacterScan('POST', '/jani/characters/scan', 'starting the character scan', {
        body: { mode: mode === 'quick' ? 'quick' : 'full' },
    });
}

function requestCharacterScanStatus(jobId) {
    return requestCharacterScan(
        'GET',
        `/jani/characters/scan/${encodeURIComponent(jobId)}`,
        'checking the character scan',
        { polling: true },
    );
}

function requestCharacterCache() {
    return requestCharacterScan('GET', '/jani/characters/cache', 'loading the character sync cache', {
        timeoutMs: CHARACTER_CACHE_TIMEOUT_MS,
    });
}

function resetCharacterScanState(status, message, mode = 'full') {
    state.characterScan = {
        status,
        jobId: null,
        pollToken: state.characterScan.pollToken + 1,
        progress: { phase: 'starting', found: 0, processed: 0, total: 0, read: 0, failed: 0, skipped: 0, current: '', message },
        result: null,
        error: '',
        mode: mode === 'quick' ? 'quick' : 'full',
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
            : { found: 0, read: 0, failed: 0, skipped: 0, mode: scan.mode, characters: [], failures: [], sources: {} };
        if (scan.result.mode === 'quick' || scan.result.mode === 'full') scan.mode = scan.result.mode;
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

async function handleSyncCharactersClick(mode = 'full', { auto = false } = {}) {
    const current = state.characterScan;
    if (current.status === 'scanning' || current.importing) return { skipped: true };
    const scanMode = mode === 'quick' ? 'quick' : 'full';
    if (!auto) {
        const autoSync = getAutoSyncSettings();
        if (autoSync.characterScanMode !== scanMode) {
            autoSync.characterScanMode = scanMode;
            saveSettingsDebounced();
            renderSettingsUI();
        }
    }
    const token = resetCharacterScanState(
        'scanning',
        `Contacting JaniTavern for a ${scanMode === 'quick' ? 'quick' : 'full'} scan...`,
        scanMode,
    );
    renderCharacterManager();
    try {
        const started = await requestCharacterScanStart(scanMode);
        if (token !== state.characterScan.pollToken) return { skipped: true };
        if (!started.jobId) {
            throw new Error('JaniTavern did not return a character scan id.');
        }
        state.characterScan.jobId = started.jobId;
        applyCharacterScanSnapshot(started);
        renderCharacterManager();
        if (state.characterScan.status === 'done') {
            await finalizeCharacterScan({ silent: auto });
            if (state.characterScan.status === 'done' && state.characterScan.result) {
                return { ok: true, result: state.characterScan.result };
            }
            return { ok: false, error: state.characterScan.error || 'Character scan failed.' };
        }
        if (state.characterScan.status === 'error') {
            if (!auto) notify('error', `Character scan failed: ${state.characterScan.error}`);
            return { ok: false, error: state.characterScan.error || 'Character scan failed.' };
        }
        await pollCharacterScan(token, started.jobId, { silent: auto });
        if (token !== state.characterScan.pollToken) return { skipped: true };
        if (state.characterScan.status === 'done') {
            return { ok: true, result: state.characterScan.result };
        }
        return { ok: false, error: state.characterScan.error || 'Character scan failed.' };
    } catch (error) {
        if (token !== state.characterScan.pollToken) return { skipped: true };
        state.characterScan.status = 'error';
        state.characterScan.error = formatError(error);
        state.characterScan.progress = null;
        renderCharacterManager();
        if (!auto) notify('error', `Character scan failed: ${state.characterScan.error}`);
        return { ok: false, error: state.characterScan.error };
    }
}

function notifyScanComplete(result, silent = false) {
    if (!result || silent) return;
    const modeLabel = result.mode === 'quick' ? 'Quick scan' : 'Full scan';
    const parts = [
        `found ${Number(result.found) || 0}`,
        `read ${Number(result.read) || 0}`,
        `could not read ${Number(result.failed) || 0}`,
    ];
    const skipped = Number(result.skipped) || 0;
    if (skipped > 0) parts.push(`skipped ${skipped} previously synced`);
    notify(Number(result.failed) > 0 ? 'warning' : 'success', `${modeLabel} complete: ${parts.join(', ')}.`);
}

async function finalizeCharacterScan({ silent = false } = {}) {
    const result = state.characterScan.result;
    if (!result) return;
    await refreshCharacterCacheFromJaniTavern({ fallbackResult: result });
    if (state.chatManagerOpen) renderCharacterManager();
    notifyScanComplete(result, silent);
}

async function pollCharacterScan(token, jobId, { silent = false } = {}) {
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
            await finalizeCharacterScan({ silent });
            return;
        }
        if (snapshot.status === 'error') {
            throw new Error(state.characterScan.error || 'Character scan failed.');
        }
    }
}

function normalizeSyncKey(value) {
    return String(value ?? '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

function normalizeSyncedCharacterEntry(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = raw.id === undefined || raw.id === null ? '' : String(raw.id).trim();
    const name = raw.name === undefined || raw.name === null ? '' : String(raw.name).trim();
    if (!id && !name) return null;
    return {
        id,
        name,
        creatorId: raw.creatorId === undefined || raw.creatorId === null ? '' : String(raw.creatorId).trim(),
        creatorName: raw.creatorName === undefined || raw.creatorName === null ? '' : String(raw.creatorName).trim(),
    };
}

function applySyncedCharacters(characters, meta = {}) {
    const byId = new Map();
    const byName = new Map();
    const all = [];
    const seen = new Set();
    for (const raw of Array.isArray(characters) ? characters : []) {
        const entry = normalizeSyncedCharacterEntry(raw);
        if (!entry) continue;
        const dedupeKey = entry.id ? `id:${entry.id}` : `name:${normalizeSyncKey(entry.name)}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        const internal = { ...entry };
        if (entry.id) byId.set(entry.id, internal);
        const nameKey = normalizeSyncKey(entry.name);
        if (nameKey) {
            if (!byName.has(nameKey)) byName.set(nameKey, []);
            byName.get(nameKey).push(internal);
        }
        all.push(internal);
    }
    state.syncCache.characters = all;
    state.syncCache.byId = byId;
    state.syncCache.byName = byName;
    const reportedCount = Number(meta.count);
    state.syncCache.count = Number.isFinite(reportedCount) && reportedCount >= 0 ? reportedCount : all.length;
    if (meta.updatedAt !== undefined) {
        state.syncCache.updatedAt = typeof meta.updatedAt === 'string' && meta.updatedAt ? meta.updatedAt : null;
    }
    if (meta.persist !== false) {
        const stored = getStoredSettings();
        stored.syncedCharacters = all.map(({ id, name, creatorId, creatorName }) => ({ id, name, creatorId, creatorName }));
        stored.syncedCacheUpdatedAt = state.syncCache.updatedAt;
        saveSettingsDebounced();
    }
    scheduleSyncMarkerRefresh();
}

function mergeScanResultIntoCache(result) {
    if (!result || typeof result !== 'object') return;
    const merged = state.syncCache.characters.map(({ id, name, creatorId, creatorName }) => ({ id, name, creatorId, creatorName }));
    const byId = new Map();
    const nameOnly = [];
    for (const entry of merged) {
        if (entry.id) byId.set(entry.id, entry);
        else nameOnly.push(entry);
    }
    const incoming = Array.isArray(result.characters) ? result.characters : [];
    for (const character of incoming) {
        const entry = normalizeSyncedCharacterEntry(character);
        if (!entry) continue;
        if (entry.id) byId.set(entry.id, entry);
        else nameOnly.push(entry);
    }
    const charactersList = [...byId.values(), ...nameOnly];
    const reportedCount = Number(result.cacheSize);
    const count = Number.isFinite(reportedCount) && reportedCount >= 0
        ? reportedCount
        : Math.max(Number(state.syncCache.count) || 0, charactersList.length);
    const updatedAt = incoming.length > 0
        ? (result.generatedAt || new Date().toISOString())
        : (state.syncCache.updatedAt || result.generatedAt || null);
    applySyncedCharacters(charactersList, { count, updatedAt, persist: true });
}

async function refreshCharacterCacheFromJaniTavern({ fallbackResult = null } = {}) {
    let loaded = false;
    try {
        const payload = await requestCharacterCache();
        if (payload && Array.isArray(payload.characters)) {
            applySyncedCharacters(payload.characters, {
                count: payload.count,
                updatedAt: payload.updatedAt,
                persist: true,
            });
            loaded = true;
        }
    } catch {
        // JaniTavern may be offline or an older version; the persisted local index remains usable.
    }
    if (!loaded && fallbackResult) mergeScanResultIntoCache(fallbackResult);
    if (state.chatManagerOpen) renderCharacterManager();
    return loaded;
}

function normalizeChatSyncRecords(raw) {
    const result = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
    for (const [characterKey, chats] of Object.entries(raw)) {
        if (!characterKey || !chats || typeof chats !== 'object' || Array.isArray(chats)) continue;
        const characterRecords = {};
        for (const [fileKey, record] of Object.entries(chats)) {
            if (!fileKey || !record || typeof record !== 'object') continue;
            const messages = {};
            const rawMessages = record.messages && typeof record.messages === 'object' ? record.messages : {};
            for (const [mesId, entry] of Object.entries(rawMessages)) {
                if (!/^\d+$/.test(mesId) || !entry || typeof entry !== 'object') continue;
                const status = entry.status === 'synced' ? 'synced' : entry.status === 'failed' ? 'failed' : null;
                if (!status) continue;
                const normalizedEntry = {
                    status,
                    hash: typeof entry.hash === 'string' ? entry.hash : '',
                };
                const hashes = Array.isArray(entry.hashes)
                    ? [...new Set(entry.hashes.filter((hash) => typeof hash === 'string' && hash))]
                    : [];
                if (hashes.length > 0) normalizedEntry.hashes = hashes;
                if (entry.janitorMessageId !== undefined && entry.janitorMessageId !== null) {
                    normalizedEntry.janitorMessageId = entry.janitorMessageId;
                }
                if (typeof entry.reason === 'string' && entry.reason) normalizedEntry.reason = entry.reason;
                messages[mesId] = normalizedEntry;
            }
            characterRecords[fileKey] = {
                updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : null,
                mode: record.mode === 'chats' ? 'chats' : 'messages',
                janitorChatId: record.janitorChatId !== undefined && record.janitorChatId !== null
                    ? String(record.janitorChatId)
                    : null,
                janitorCharacterId: record.janitorCharacterId !== undefined && record.janitorCharacterId !== null
                    ? String(record.janitorCharacterId)
                    : null,
                janitorCharacterName: typeof record.janitorCharacterName === 'string' ? record.janitorCharacterName : '',
                janitorChatSummary: typeof record.janitorChatSummary === 'string' ? record.janitorChatSummary : '',
                janitorPersonaId: normalizePersonaSelectionId(record.janitorPersonaId),
                messages,
            };
        }
        if (Object.keys(characterRecords).length > 0) result[characterKey] = characterRecords;
    }
    return result;
}

function getChatSyncRecord(characterKey, fileKey) {
    if (!characterKey || !fileKey) return null;
    const chats = state.chatSync.records[characterKey];
    if (!chats || typeof chats !== 'object') return null;
    const record = chats[fileKey];
    return record && typeof record === 'object' ? record : null;
}

function setChatSyncRecord(characterKey, fileKey, record) {
    if (!characterKey || !fileKey) return;
    if (!state.chatSync.records[characterKey] || typeof state.chatSync.records[characterKey] !== 'object') {
        state.chatSync.records[characterKey] = {};
    }
    state.chatSync.records[characterKey][fileKey] = record;
    const stored = getStoredSettings();
    stored.chatSync = state.chatSync.records;
    saveSettingsDebounced();
    scheduleLiveEditRefresh();
}

function normalizePersonaSelectionId(value) {
    if (value === null || value === undefined) return null;
    const text = String(value).trim();
    if (!text || text === 'profile' || text === 'null' || text === 'undefined') return null;
    return text;
}

function normalizeJanitorPersonaEntry(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = normalizePersonaSelectionId(raw.id);
    if (!id) return null;
    const name = String(raw.name ?? '').trim() || 'Unnamed persona';
    const description = typeof raw.description === 'string'
        ? raw.description
        : (typeof raw.appearance === 'string' ? raw.appearance : '');
    const avatar = typeof raw.avatar === 'string' ? raw.avatar.trim() : '';
    const buildAvatarUrl = (value) => {
        if (!value) return '';
        if (/^https?:\/\//i.test(value)) return value;
        if (value.startsWith('/avatars/')) return `https://ella.janitorai.com${value}`;
        return `https://ella.janitorai.com/avatars/${value.replace(/^\/+/, '')}`;
    };
    const avatarUrl = typeof raw.avatarUrl === 'string' && raw.avatarUrl
        ? raw.avatarUrl
        : buildAvatarUrl(avatar);
    return {
        id,
        name,
        description,
        avatar,
        avatarUrl,
        pronouns: raw.pronouns && typeof raw.pronouns === 'object' ? raw.pronouns : null,
    };
}

function normalizePersonaSync(raw) {
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const personas = [];
    const seen = new Set();
    for (const entry of Array.isArray(source.personas) ? source.personas : []) {
        const persona = normalizeJanitorPersonaEntry(entry);
        if (!persona || seen.has(persona.id)) continue;
        seen.add(persona.id);
        personas.push(persona);
    }
    const links = {};
    const rawLinks = source.links && typeof source.links === 'object' && !Array.isArray(source.links) ? source.links : {};
    for (const [janitorId, link] of Object.entries(rawLinks)) {
        const id = normalizePersonaSelectionId(janitorId);
        const stAvatar = link && typeof link === 'object' && typeof link.stAvatar === 'string' ? link.stAvatar.trim() : '';
        if (!id || !stAvatar) continue;
        links[id] = {
            stAvatar,
            janitorName: typeof link.janitorName === 'string' ? link.janitorName : '',
            stName: typeof link.stName === 'string' ? link.stName : '',
            linkedAt: typeof link.linkedAt === 'string' ? link.linkedAt : null,
        };
    }
    const chatPersonas = {};
    const rawChatPersonas = source.chatPersonas && typeof source.chatPersonas === 'object' && !Array.isArray(source.chatPersonas)
        ? source.chatPersonas
        : {};
    for (const [key, value] of Object.entries(rawChatPersonas)) {
        if (!key) continue;
        if (value === null) {
            chatPersonas[String(key)] = null;
            continue;
        }
        const id = normalizePersonaSelectionId(value);
        if (!id) continue;
        chatPersonas[String(key)] = id;
    }
    return {
        personas,
        links,
        chatPersonas,
        lastSyncAt: typeof source.lastSyncAt === 'string' ? source.lastSyncAt : null,
    };
}

function serializePersonaSync() {
    return {
        personas: state.personaSync.personas.map((persona) => ({ ...persona })),
        links: Object.fromEntries(Object.entries(state.personaSync.links || {}).map(([id, link]) => [id, { ...link }])),
        chatPersonas: { ...(state.personaSync.chatPersonas || {}) },
        lastSyncAt: state.personaSync.lastSyncAt || null,
    };
}

function savePersonaSyncState() {
    const stored = getStoredSettings();
    stored.personaSync = serializePersonaSync();
    saveSettingsDebounced();
}

function getStChatPersonaStorageKey(context) {
    if (!context) return '';
    return `${context.characterKey || ''}::${context.fileKey || ''}`;
}

function getStPersonaMap() {
    const map = new Map();
    const personas = power_user?.personas && typeof power_user.personas === 'object' ? power_user.personas : {};
    const descriptions = power_user?.persona_descriptions && typeof power_user.persona_descriptions === 'object'
        ? power_user.persona_descriptions
        : {};
    for (const [avatarId, rawName] of Object.entries(personas)) {
        if (!avatarId) continue;
        const descriptor = descriptions[avatarId] && typeof descriptions[avatarId] === 'object'
            ? descriptions[avatarId]
            : null;
        map.set(avatarId, {
            avatarId,
            name: String(rawName || avatarId).trim() || avatarId,
            description: typeof descriptor?.description === 'string' ? descriptor.description : '',
        });
    }
    return map;
}

function getCurrentStPersonaInfo() {
    const avatarId = typeof user_avatar === 'string' && user_avatar.trim()
        ? user_avatar.trim()
        : '';
    if (!avatarId) return null;
    const map = getStPersonaMap();
    if (map.has(avatarId)) return map.get(avatarId);
    const rawName = power_user?.personas?.[avatarId];
    if (!rawName) return null;
    const descriptor = power_user?.persona_descriptions?.[avatarId];
    return {
        avatarId,
        name: String(rawName || avatarId),
        description: typeof descriptor?.description === 'string' ? descriptor.description : '',
    };
}

function findJanitorPersonaEntry(personaId) {
    const id = normalizePersonaSelectionId(personaId);
    if (!id) return null;
    return state.personaSync.personas.find((persona) => persona.id === id) || null;
}

function getLinkedStAvatarForJanitorPersona(personaId) {
    const id = normalizePersonaSelectionId(personaId);
    if (!id) return null;
    const link = state.personaSync.links?.[id];
    return link && typeof link.stAvatar === 'string' && link.stAvatar ? link.stAvatar : null;
}

function getLinkedJanitorPersonaIdForStAvatar(avatarId) {
    const wanted = String(avatarId || '').trim();
    if (!wanted) return null;
    for (const [janitorId, link] of Object.entries(state.personaSync.links || {})) {
        if (link && link.stAvatar === wanted) return janitorId;
    }
    return null;
}

function hasPersonaSyncData() {
    return state.personaSync.personas.length > 0 || Object.keys(state.personaSync.links || {}).length > 0;
}

function findLinkedJanitorPersonaForStPersona(stPersona) {
    if (!stPersona) return null;
    const linkedId = getLinkedJanitorPersonaIdForStAvatar(stPersona.avatarId);
    if (linkedId) {
        const linked = findJanitorPersonaEntry(linkedId);
        if (linked) return linked;
    }
    const nameKey = normalizeSyncKey(stPersona.name);
    if (!nameKey) return null;
    const matches = state.personaSync.personas.filter((persona) => normalizeSyncKey(persona.name) === nameKey);
    if (matches.length === 0) return null;
    const freeMatch = matches.find((persona) => {
        const linkedAvatar = getLinkedStAvatarForJanitorPersona(persona.id);
        return !linkedAvatar || linkedAvatar === stPersona.avatarId;
    });
    return freeMatch || matches[0];
}

function setPersonaLink(janitorPersona, stPersona, stAvatarId = null) {
    if (!janitorPersona?.id) return;
    const avatar = String(stAvatarId || stPersona?.avatarId || '').trim();
    if (!avatar) return;
    for (const [otherId, otherLink] of Object.entries(state.personaSync.links || {})) {
        if (otherId !== janitorPersona.id && otherLink?.stAvatar === avatar) {
            delete state.personaSync.links[otherId];
        }
    }
    state.personaSync.links[janitorPersona.id] = {
        stAvatar: avatar,
        janitorName: janitorPersona.name || '',
        stName: stPersona?.name || '',
        linkedAt: new Date().toISOString(),
    };
}

function reconcilePersonaSyncLinks() {
    const stMap = getStPersonaMap();
    const janitorIds = new Set(state.personaSync.personas.map((persona) => persona.id));
    const links = state.personaSync.links || {};
    for (const [janitorId, link] of Object.entries(links)) {
        if (!janitorIds.has(janitorId) || !link || !stMap.has(link.stAvatar)) {
            delete links[janitorId];
            continue;
        }
        const persona = findJanitorPersonaEntry(janitorId);
        const stPersona = stMap.get(link.stAvatar);
        link.janitorName = persona?.name || link.janitorName || '';
        link.stName = stPersona?.name || link.stName || '';
    }
    const usedStAvatars = new Set(Object.values(links).map((link) => link?.stAvatar).filter(Boolean));
    for (const persona of state.personaSync.personas) {
        if (links[persona.id]) continue;
        const nameKey = normalizeSyncKey(persona.name);
        if (!nameKey) continue;
        const candidates = [...stMap.values()].filter(
            (stPersona) => normalizeSyncKey(stPersona.name) === nameKey && !usedStAvatars.has(stPersona.avatarId),
        );
        if (candidates.length === 1) {
            setPersonaLink(persona, candidates[0], candidates[0].avatarId);
            usedStAvatars.add(candidates[0].avatarId);
        }
    }
    state.personaSync.links = links;
}

function personaApiErrorMessage(response, payload) {
    if (response.status === 404) {
        return 'JaniTavern does not have the Persona Management endpoints. Restart JaniTavern to load the new version.';
    }
    return payload?.error?.message
        || (response.status === 401
            ? 'Enter the JaniTavern API key in JaniTavern Extra.'
            : response.status === 403
                ? 'Turn on "Allow connections from other devices on my local network" in JaniTavern.'
                : `JaniTavern returned ${response.status}`);
}

async function requestPersonaApi(method, path, body = null, label = 'syncing personas', timeoutMs = 30000) {
    const baseUrl = getJaniTavernBaseUrl();
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
        let response;
        try {
            response = await fetch(`${baseUrl}${path}`, {
                method,
                headers: getBridgeHeaders(method === 'POST' ? { 'content-type': 'application/json' } : {}),
                body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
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
            throw new Error(personaApiErrorMessage(response, payload) || `JaniTavern returned ${response.status} while ${label}.`);
        }
        if (!payload || typeof payload !== 'object') {
            throw new Error(`JaniTavern returned an empty answer while ${label}.`);
        }
        return payload;
    } finally {
        clearTimeout(timeout);
    }
}

function getCurrentStChatContext() {
    if (selected_group) return null;
    const chid = Number(this_chid);
    if (!Number.isInteger(chid) || chid < 0) return null;
    const character = Array.isArray(characters) ? characters[chid] : null;
    if (!character || typeof character !== 'object') return null;
    const avatar = String(character.avatar || '').trim();
    const name = String(character.name || '').trim();
    const characterKey = avatar || normalizeSyncKey(name) || `chid-${chid}`;
    const fileKey = String(character.chat || '').trim() || '__active__';
    return { chid, character, avatar, name, characterKey, fileKey };
}

function normalizeChatMessageText(value) {
    return String(value ?? '')
        .normalize('NFKC')
        .replace(/\r\n?/g, '\n')
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function computeChatMessageHash(role, text) {
    const value = `${role}\u0000${normalizeChatMessageText(text)}`;
    let hash = 0x811c9dc5;
    for (let index = 0; index < value.length; index += 1) {
        hash ^= value.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(36);
}

function getStMessageRole(message) {
    if (!message || typeof message !== 'object') return null;
    if (message.is_system === true) return null;
    return message.is_user ? 'user' : 'assistant';
}

function getStMessageText(message) {
    if (typeof message?.mes === 'string') return message.mes;
    if (typeof message?.mes === 'number') return String(message.mes);
    return '';
}

function resolveChatSyncState(mesEl) {
    if (!(mesEl instanceof Element)) return null;
    if (mesEl.classList.contains('smallSysMes')) return null;
    const rawId = mesEl.getAttribute('mesid');
    const mesId = rawId === null || rawId === '' ? NaN : Number(rawId);
    if (!Number.isInteger(mesId) || mesId < 0) return null;
    const context = getCurrentStChatContext();
    if (!context) return null;
    const message = Array.isArray(chat) ? chat[mesId] : null;
    const role = getStMessageRole(message);
    if (!role) return null;
    const record = getChatSyncRecord(context.characterKey, context.fileKey);
    const entry = record?.messages?.[String(mesId)];
    if (!entry || (entry.status !== 'synced' && entry.status !== 'failed')) return null;
    const hash = computeChatMessageHash(role, getStMessageText(message));
    const acceptedHashes = Array.isArray(entry.hashes) && entry.hashes.length > 0
        ? entry.hashes
        : (entry.hash ? [entry.hash] : []);
    if (acceptedHashes.length > 0 && !acceptedHashes.includes(hash)) return null;
    return {
        status: entry.status,
        reason: typeof entry.reason === 'string' ? entry.reason : '',
        chatId: record.janitorChatId || null,
    };
}

function getStMessageTexts(message) {
    const texts = [];
    const push = (value) => {
        const text = normalizeChatMessageText(value);
        if (text && !texts.includes(text)) texts.push(text);
    };
    push(getStMessageText(message));
    if (Array.isArray(message?.swipes)) {
        for (const swipe of message.swipes) push(swipe);
    }
    return texts;
}

function compareStMessagesWithTranscript(stMessages, transcriptMessages) {
    const janitor = (Array.isArray(transcriptMessages) ? transcriptMessages : [])
        .map((message) => {
            const role = message?.role === 'user' ? 'user' : 'assistant';
            const texts = [];
            const idByText = new Map();
            const addText = (value, id) => {
                const text = normalizeChatMessageText(value ?? '');
                if (!text) return;
                if (!texts.includes(text)) texts.push(text);
                if (id !== null && id !== undefined && !idByText.has(text)) idByText.set(text, id);
            };
            addText(message?.text, message?.id ?? null);
            if (Array.isArray(message?.swipes)) {
                const swipeIds = Array.isArray(message?.swipeIds) ? message.swipeIds : [];
                for (let index = 0; index < message.swipes.length; index += 1) {
                    addText(message.swipes[index], swipeIds[index] ?? null);
                }
            }
            return {
                role,
                texts,
                idByText,
                id: message?.id ?? null,
            };
        })
        .filter((message) => message.texts.length > 0);
    const messages = Array.isArray(stMessages) ? stMessages : [];
    const results = {};
    const stats = { total: 0, synced: 0, failed: 0, skipped: 0, failedIndices: [] };
    let pointer = 0;
    for (let mesId = 0; mesId < messages.length; mesId += 1) {
        const message = messages[mesId];
        const role = getStMessageRole(message);
        if (!role) {
            stats.skipped += 1;
            continue;
        }
        const text = normalizeChatMessageText(getStMessageText(message));
        if (!text) {
            stats.skipped += 1;
            continue;
        }
        stats.total += 1;
        const hash = computeChatMessageHash(role, text);
        const stTexts = getStMessageTexts(message);
        let found = -1;
        for (let index = pointer; index < janitor.length; index += 1) {
            const candidate = janitor[index];
            if (candidate.role === role && candidate.texts.includes(text)) {
                found = index;
                break;
            }
        }
        if (found < 0) {
            for (let index = pointer; index < janitor.length; index += 1) {
                const candidate = janitor[index];
                if (candidate.role !== role) continue;
                if (stTexts.some((candidateText) => candidate.texts.includes(candidateText))) {
                    found = index;
                    break;
                }
            }
        }
        if (found >= 0) {
            pointer = found + 1;
            const matched = janitor[found];
            const matchedTexts = stTexts.filter((candidateText) => matched.texts.includes(candidateText));
            const matchedHashes = [...new Set(matchedTexts.map((matchedText) => computeChatMessageHash(role, matchedText)))];
            const entry = { status: 'synced', hash };
            if (matchedHashes.length > 0) entry.hashes = matchedHashes;
            const primaryId = matched.idByText.get(text);
            const janitorMessageId = primaryId ?? matched.idByText.get(matchedTexts[0]) ?? matched.id;
            if (janitorMessageId !== null && janitorMessageId !== undefined) {
                entry.janitorMessageId = janitorMessageId;
            }
            results[mesId] = entry;
            stats.synced += 1;
        } else {
            results[mesId] = {
                status: 'failed',
                hash,
                reason: 'Message was not found in the JanitorAI chat.',
            };
            stats.failed += 1;
            stats.failedIndices.push(mesId);
        }
    }
    return { results, stats };
}

function scoreChatMatch(stats, transcriptLength) {
    const ratio = stats.total > 0 ? stats.synced / stats.total : 0;
    const coverage = transcriptLength > 0 ? stats.synced / transcriptLength : 0;
    let score = stats.synced * 1000 + Math.round(ratio * 100) + Math.round(coverage * 100);
    if (stats.failed === 0 && stats.synced > 0) score += 50;
    return score;
}

function matchStChatsToJanitor(stChats, transcripts) {
    const pairs = [];
    for (let stIndex = 0; stIndex < stChats.length; stIndex += 1) {
        const stMessages = stChats[stIndex].messages;
        for (let janitorIndex = 0; janitorIndex < transcripts.length; janitorIndex += 1) {
            const candidate = transcripts[janitorIndex];
            const comparison = compareStMessagesWithTranscript(stMessages, candidate.transcript.messages);
            if (comparison.stats.synced <= 0) continue;
            pairs.push({
                stIndex,
                janitorIndex,
                score: scoreChatMatch(comparison.stats, candidate.transcript.messages.length),
            });
        }
    }
    pairs.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        const timeDelta = chatMetaTimestamp(transcripts[b.janitorIndex]) - chatMetaTimestamp(transcripts[a.janitorIndex]);
        if (timeDelta !== 0) return timeDelta;
        if (a.stIndex !== b.stIndex) return a.stIndex - b.stIndex;
        return a.janitorIndex - b.janitorIndex;
    });
    const usedSt = new Set();
    const usedJanitor = new Set();
    const matches = new Map();
    for (const pair of pairs) {
        if (usedSt.has(pair.stIndex) || usedJanitor.has(pair.janitorIndex)) continue;
        usedSt.add(pair.stIndex);
        usedJanitor.add(pair.janitorIndex);
        const candidate = transcripts[pair.janitorIndex];
        const comparison = compareStMessagesWithTranscript(
            stChats[pair.stIndex].messages,
            candidate.transcript.messages,
        );
        matches.set(pair.stIndex, { candidate, comparison, score: pair.score });
    }
    return matches;
}

function chatMetaTimestamp(candidate) {
    const parsed = Date.parse(candidate?.updatedAt || candidate?.transcript?.updatedAt || '');
    return Number.isFinite(parsed) ? parsed : 0;
}

function findJanitorCharacterForContext(context) {
    if (!context) return null;
    const embedded = getEmbeddedJanitorCharacterId(context.character);
    if (embedded) return { id: embedded, name: context.name, creatorName: '' };
    const nameKey = normalizeSyncKey(context.name);
    if (!nameKey) return null;
    const entries = state.syncCache.byName.get(nameKey) || [];
    if (!Array.isArray(entries) || entries.length === 0) return null;
    const creatorKey = normalizeSyncKey(context.character?.data?.creator || context.character?.creator || '');
    if (creatorKey) {
        const creatorMatch = entries.find(
            (entry) => normalizeSyncKey(entry.creatorName) === creatorKey,
        );
        if (creatorMatch) return creatorMatch;
    }
    return entries[0];
}

function findKnownJanitorCharacterIdForContext(context) {
    if (!context) return '';
    const linked = findJanitorCharacterForContext(context);
    if (linked?.id) return String(linked.id);
    const records = state.chatSync.records?.[context.characterKey];
    if (records && typeof records === 'object') {
        for (const record of Object.values(records)) {
            const id = record?.janitorCharacterId;
            if (id !== undefined && id !== null && String(id).trim()) return String(id).trim();
        }
    }
    return '';
}

function describeChatSyncTargetMismatch(context, transcript) {
    const resolved = findJanitorCharacterForContext(context);
    const resolvedId = resolved?.id ? String(resolved.id) : '';
    const targetId = transcript?.characterId !== undefined && transcript?.characterId !== null
        ? String(transcript.characterId)
        : '';
    if (resolvedId && targetId && resolvedId !== targetId) {
        const targetLabel = transcript?.characterName ? ` (${transcript.characterName})` : '';
        return `The open JanitorAI chat is for a different character${targetLabel}. Open ${context.name}'s JanitorAI chat and try again.`;
    }
    const stName = normalizeSyncKey(context.name);
    const targetName = normalizeSyncKey(transcript?.characterName || '');
    if (stName && targetName && stName !== targetName) {
        return `The open JanitorAI chat belongs to ${transcript.characterName}, not ${context.name}. Open the right chat in the JanitorAI window and try again.`;
    }
    return '';
}

function chatSyncErrorMessage(response, payload) {
    const code = payload?.error?.code;
    if (code === 'NO_TARGET') {
        return payload?.error?.message
            || 'Open a character chat in the JanitorAI window before syncing messages.';
    }
    if (response.status === 404) {
        return 'JaniTavern does not have the Chat Management sync endpoints. Restart JaniTavern to load the new version.';
    }
    return payload?.error?.message
        || (response.status === 401
            ? 'Enter the JaniTavern API key in JaniTavern Extra.'
            : response.status === 403
                ? 'Turn on "Allow connections from other devices on my local network" in JaniTavern.'
                : `JaniTavern returned ${response.status}`);
}

async function requestChatSync(path, body, label, timeoutMs = CHAT_SYNC_REQUEST_TIMEOUT_MS) {
    const baseUrl = getJaniTavernBaseUrl();
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
        let response;
        try {
            response = await fetch(`${baseUrl}${path}`, {
                method: 'POST',
                headers: getBridgeHeaders({ 'content-type': 'application/json' }),
                body: JSON.stringify(body ?? {}),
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
            throw new Error(chatSyncErrorMessage(response, payload) || `JaniTavern returned ${response.status} while ${label}.`);
        }
        if (!payload || typeof payload !== 'object') {
            throw new Error(`JaniTavern returned an empty answer while ${label}.`);
        }
        return payload;
    } finally {
        clearTimeout(timeout);
    }
}

function requestJanitorChatTranscript(chatId = null) {
    return requestChatSync(
        '/jani/chats/messages',
        chatId ? { chatId: String(chatId) } : {},
        'loading the JanitorAI chat transcript',
    );
}

function requestJanitorCharacterChats(characterId) {
    return requestChatSync(
        '/jani/chats/list',
        { characterId: String(characterId) },
        'listing JanitorAI chats',
        60000,
    );
}

async function fetchStCharacterChatFileKeys(context) {
    if (!context?.avatar) {
        throw new Error('Could not read the current SillyTavern character.');
    }
    let response;
    try {
        response = await fetch('/api/characters/chats', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ avatar_url: context.avatar, simple: true }),
            cache: 'no-store',
        });
    } catch {
        throw new Error('Could not reach SillyTavern to list this character\'s chats.');
    }
    let payload = null;
    try {
        payload = await response.json();
    } catch {
        payload = null;
    }
    if (!response.ok) {
        throw new Error(`SillyTavern returned ${response.status} while listing this character's chats.`);
    }
    if (!Array.isArray(payload)) {
        if (payload?.error) return [];
        throw new Error('SillyTavern returned an unexpected chat list.');
    }
    const files = [];
    const seen = new Set();
    for (const item of payload) {
        const raw = typeof item === 'string' ? item : item?.file_id ?? item?.file_name;
        if (!raw) continue;
        const fileKey = String(raw).replace(/\.jsonl$/i, '').trim();
        if (!fileKey || seen.has(fileKey)) continue;
        seen.add(fileKey);
        files.push(fileKey);
    }
    return files;
}

async function readStChatMessages(context, fileKey) {
    if (fileKey === context.fileKey && context.chid === Number(this_chid) && Array.isArray(chat)) {
        return chat.slice();
    }
    let response;
    try {
        response = await fetch('/api/chats/get', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({
                ch_name: context.name,
                file_name: fileKey,
                avatar_url: context.avatar,
            }),
            cache: 'no-store',
        });
    } catch {
        throw new Error(`Could not reach SillyTavern to read ${fileKey}.`);
    }
    if (!response.ok) {
        throw new Error(`SillyTavern returned ${response.status} while reading ${fileKey}.`);
    }
    const data = await response.json();
    if (!Array.isArray(data) || data.length === 0) return [];
    return data.slice(1);
}

function describeChatSyncRecord(record) {
    if (!record || typeof record !== 'object') return '';
    const entries = Object.values(record.messages || {});
    const synced = entries.filter((entry) => entry?.status === 'synced').length;
    const failed = entries.filter((entry) => entry?.status === 'failed').length;
    const total = synced + failed;
    if (total === 0) return '';
    const parts = [`${synced} of ${total} message${total === 1 ? '' : 's'} synced`];
    if (failed > 0) parts.push(`${failed} failed`);
    if (record.janitorChatId) parts.push(`JanitorAI chat ${record.janitorChatId}`);
    else if (record.mode === 'chats') parts.push('no matching JanitorAI chat');
    return parts.join(' · ');
}

async function handleSyncMessagesClick(options = {}) {
    const auto = options?.auto === true;
    if (state.chatSync.busy) return { skipped: true };
    const context = getCurrentStChatContext();
    if (!context) {
        state.chatSync.statusTone = 'error';
        state.chatSync.statusText = 'Open a single SillyTavern character chat before syncing messages.';
        state.chatSync.details = '';
        renderChatSyncPanel();
        return { ok: false, error: state.chatSync.statusText };
    }
    if (!Array.isArray(chat) || chat.length === 0) {
        state.chatSync.statusTone = 'error';
        state.chatSync.statusText = 'The current SillyTavern chat has no messages to sync.';
        state.chatSync.details = '';
        renderChatSyncPanel();
        return { ok: false, error: state.chatSync.statusText };
    }

    const existingRecord = getChatSyncRecord(context.characterKey, context.fileKey);
    const linkedChatId = auto && existingRecord?.janitorChatId ? String(existingRecord.janitorChatId) : null;

    state.chatSync.busy = true;
    state.chatSync.mode = 'messages';
    state.chatSync.statusTone = 'loading';
    state.chatSync.statusText = linkedChatId ? 'Reading the linked JanitorAI chat...' : 'Reading the open JanitorAI chat...';
    state.chatSync.details = context.name || '';
    renderChatSyncPanel();

    try {
        const transcript = await requestJanitorChatTranscript(linkedChatId);
        if (!Array.isArray(transcript.messages)) {
            throw new Error('JanitorAI did not return the chat transcript.');
        }
        const mismatch = describeChatSyncTargetMismatch(context, transcript);
        if (mismatch) throw new Error(mismatch);

        const messages = Array.isArray(chat) ? chat.slice() : [];
        const comparison = compareStMessagesWithTranscript(messages, transcript.messages);
        const record = {
            updatedAt: new Date().toISOString(),
            mode: 'messages',
            janitorChatId: transcript.chatId ?? null,
            janitorCharacterId: transcript.characterId ?? null,
            janitorCharacterName: transcript.characterName || '',
            janitorChatSummary: transcript.summary || '',
            janitorPersonaId: normalizePersonaSelectionId(transcript.personaId),
            messages: comparison.results,
        };
        setChatSyncRecord(context.characterKey, context.fileKey, record);
        refreshSyncMarkers();

        const { stats } = comparison;
        const failedText = stats.failed > 0 ? `, ${stats.failed} failed` : '';
        state.chatSync.statusTone = stats.failed > 0 ? 'warning' : 'ok';
        state.chatSync.statusText = `Synced the current chat: ${stats.synced} of ${stats.total} message${stats.total === 1 ? '' : 's'} matched${failedText}.`;
        state.chatSync.details = `${transcript.characterName || context.name} · JanitorAI chat ${transcript.chatId || 'unknown'}${stats.failed > 0 ? ` · Failed message${stats.failed === 1 ? '' : 's'}: ${stats.failedIndices.map((id) => `#${id + 1}`).join(', ')}` : ''}`;
        return { ok: true, stats, transcript };
    } catch (error) {
        state.chatSync.statusTone = 'error';
        state.chatSync.statusText = `Sync Messages failed: ${formatError(error)}`;
        state.chatSync.details = '';
        return { ok: false, error: formatError(error) };
    } finally {
        state.chatSync.busy = false;
        state.chatSync.mode = null;
        renderChatSyncPanel();
    }
}

async function handleSyncChatsClick(options = {}) {
    if (state.chatSync.busy) return { skipped: true };
    const context = getCurrentStChatContext();
    if (!context) {
        state.chatSync.statusTone = 'error';
        state.chatSync.statusText = 'Open a single SillyTavern character chat before syncing chats.';
        state.chatSync.details = '';
        renderChatSyncPanel();
        return { ok: false, error: state.chatSync.statusText };
    }

    state.chatSync.busy = true;
    state.chatSync.mode = 'chats';
    state.chatSync.statusTone = 'loading';
    state.chatSync.statusText = 'Preparing chat sync...';
    state.chatSync.details = context.name || '';
    renderChatSyncPanel();

    try {
        let janitorCharacter = findJanitorCharacterForContext(context);
        let janitorCharacterId = janitorCharacter?.id ? String(janitorCharacter.id) : findKnownJanitorCharacterIdForContext(context);
        if (!janitorCharacterId) {
            const targetTranscript = await requestJanitorChatTranscript();
            if (!describeChatSyncTargetMismatch(context, targetTranscript) && targetTranscript.characterId) {
                janitorCharacterId = String(targetTranscript.characterId);
                janitorCharacter = { id: janitorCharacterId, name: targetTranscript.characterName || context.name };
            }
        }
        if (!janitorCharacterId) {
            throw new Error(
                `Could not find the JanitorAI character for ${context.name}. Run a Full scan in Character Management or open this character's JanitorAI chat first.`,
            );
        }
        if (!janitorCharacter) janitorCharacter = { id: janitorCharacterId, name: context.name };

        state.chatSync.statusText = `Listing JanitorAI chats for ${context.name}...`;
        renderChatSyncPanel();
        const listPayload = await requestJanitorCharacterChats(janitorCharacterId);
        const janitorChats = Array.isArray(listPayload?.chats) ? listPayload.chats : [];
        if (janitorChats.length === 0) {
            throw new Error(`JanitorAI has no chats for ${context.name}.`);
        }

        const transcripts = [];
        const failedTranscripts = [];
        for (let index = 0; index < janitorChats.length; index += 1) {
            const chatMeta = janitorChats[index];
            state.chatSync.statusText = 'Reading JanitorAI chats...';
            state.chatSync.details = `${index + 1} of ${janitorChats.length}: ${chatMeta.summary || `Chat ${chatMeta.id}`}`;
            renderChatSyncPanel();
            try {
                const transcript = await requestJanitorChatTranscript(chatMeta.id);
                if (!Array.isArray(transcript.messages)) {
                    throw new Error('JanitorAI did not return the chat transcript.');
                }
                transcripts.push({ ...chatMeta, transcript });
            } catch (error) {
                failedTranscripts.push({ id: chatMeta.id, error: formatError(error) });
            }
        }
        if (transcripts.length === 0) {
            throw new Error('Could not read any JanitorAI chats for this character.');
        }

        state.chatSync.statusText = 'Reading SillyTavern chats...';
        state.chatSync.details = '';
        renderChatSyncPanel();
        const fileKeys = await fetchStCharacterChatFileKeys(context);
        if (!fileKeys.includes(context.fileKey)) fileKeys.push(context.fileKey);
        if (fileKeys.length === 0) {
            throw new Error('No SillyTavern chats were found for this character.');
        }

        const failedFiles = [];
        const stChats = [];
        let matchedChats = 0;
        let totalSynced = 0;
        let totalFailed = 0;
        let totalMessages = 0;
        for (let index = 0; index < fileKeys.length; index += 1) {
            const fileKey = fileKeys[index];
            const fileLabel = fileKey === '__active__' ? `${context.name} (current chat)` : fileKey;
            state.chatSync.statusText = 'Reading SillyTavern chats...';
            state.chatSync.details = `${index + 1} of ${fileKeys.length}: ${fileLabel}`;
            renderChatSyncPanel();

            let stMessages;
            try {
                stMessages = await readStChatMessages(context, fileKey);
            } catch (error) {
                failedFiles.push({ fileKey, error: formatError(error) });
                continue;
            }
            if (!Array.isArray(stMessages) || stMessages.length === 0) continue;
            stChats.push({ fileKey, messages: stMessages });
        }

        state.chatSync.statusText = 'Matching SillyTavern chats...';
        state.chatSync.details = '';
        renderChatSyncPanel();
        const matches = matchStChatsToJanitor(stChats, transcripts);

        for (let index = 0; index < stChats.length; index += 1) {
            const { fileKey, messages: stMessages } = stChats[index];
            const best = matches.get(index) || null;

            let results;
            let stats;
            let janitorChatId = null;
            let janitorChatSummary = '';
            let janitorCharacterName = context.name;
            let janitorPersonaId = null;
            if (best) {
                results = best.comparison.results;
                stats = best.comparison.stats;
                janitorChatId = best.candidate.transcript.chatId || best.candidate.id || null;
                janitorChatSummary = best.candidate.summary || '';
                janitorCharacterName = best.candidate.transcript.characterName || context.name;
                janitorPersonaId = normalizePersonaSelectionId(best.candidate.transcript.personaId);
                matchedChats += 1;
            } else {
                const comparison = compareStMessagesWithTranscript(stMessages, []);
                results = comparison.results;
                stats = comparison.stats;
                for (const entry of Object.values(results)) {
                    if (entry && entry.status === 'failed') {
                        entry.reason = 'No matching JanitorAI chat was found for this SillyTavern chat.';
                    }
                }
            }
            const record = {
                updatedAt: new Date().toISOString(),
                mode: 'chats',
                janitorChatId,
                janitorCharacterId,
                janitorCharacterName,
                janitorChatSummary,
                janitorPersonaId,
                messages: results,
            };
            setChatSyncRecord(context.characterKey, fileKey, record);
            totalSynced += stats.synced;
            totalFailed += stats.failed;
            totalMessages += stats.total;
        }
        refreshSyncMarkers();

        const failedText = totalFailed > 0 ? `, ${totalFailed} failed` : '';
        state.chatSync.statusTone = totalFailed > 0 || failedFiles.length > 0 || failedTranscripts.length > 0 ? 'warning' : 'ok';
        state.chatSync.statusText = `Synced ${fileKeys.length} SillyTavern chat${fileKeys.length === 1 ? '' : 's'}: matched ${matchedChats} JanitorAI chat${matchedChats === 1 ? '' : 's'}, ${totalSynced} of ${totalMessages} message${totalMessages === 1 ? '' : 's'} synced${failedText}.`;
        const detailParts = [];
        detailParts.push(`JanitorAI chats read: ${transcripts.length} of ${janitorChats.length}`);
        if (failedTranscripts.length > 0) detailParts.push(`${failedTranscripts.length} could not be read`);
        if (failedFiles.length > 0) detailParts.push(`${failedFiles.length} SillyTavern chat${failedFiles.length === 1 ? '' : 's'} could not be read`);
        state.chatSync.details = detailParts.join(' · ');
        return { ok: true, matchedChats, totalSynced, totalFailed, totalMessages };
    } catch (error) {
        state.chatSync.statusTone = 'error';
        state.chatSync.statusText = `Sync Chats failed: ${formatError(error)}`;
        state.chatSync.details = '';
        return { ok: false, error: formatError(error) };
    } finally {
        state.chatSync.busy = false;
        state.chatSync.mode = null;
        renderChatSyncPanel();
    }
}

function renderChatSyncPanel() {
    const panel = document.getElementById('jt_extra_panel_chats');
    if (!panel) return;
    const syncMessagesButton = document.getElementById('jt_extra_sync_messages');
    const syncChatsButton = document.getElementById('jt_extra_sync_chats');
    const syncMessagesLabel = document.getElementById('jt_extra_sync_messages_label');
    const syncChatsLabel = document.getElementById('jt_extra_sync_chats_label');
    const statusEl = document.getElementById('jt_extra_chat_sync_status');
    const detailsEl = document.getElementById('jt_extra_chat_sync_details');
    const contextEl = document.getElementById('jt_extra_chat_sync_context');
    const busy = state.chatSync.busy;
    for (const button of [syncMessagesButton, syncChatsButton]) {
        if (!button) continue;
        button.disabled = busy;
        button.setAttribute('aria-busy', String(busy && state.chatSync.mode === (button === syncMessagesButton ? 'messages' : 'chats')));
        button.classList.remove('is-busy');
    }
    if (syncMessagesButton) syncMessagesButton.classList.toggle('is-busy', busy && state.chatSync.mode === 'messages');
    if (syncChatsButton) syncChatsButton.classList.toggle('is-busy', busy && state.chatSync.mode === 'chats');
    if (syncMessagesLabel) {
        syncMessagesLabel.textContent = busy && state.chatSync.mode === 'messages' ? 'Syncing...' : 'Sync Messages';
    }
    if (syncChatsLabel) {
        syncChatsLabel.textContent = busy && state.chatSync.mode === 'chats' ? 'Syncing chats...' : 'Sync Chats';
    }

    const context = getCurrentStChatContext();
    const record = context ? getChatSyncRecord(context.characterKey, context.fileKey) : null;
    const linked = context ? findJanitorCharacterForContext(context) : null;

    if (contextEl) {
        if (!context) {
            contextEl.textContent = 'Open a single SillyTavern character chat to sync messages and chats.';
        } else {
            const chatLabel = context.fileKey === '__active__' ? 'current chat' : context.fileKey;
            const linkLabel = linked?.id ? `JanitorAI character linked (${linked.id})` : 'No JanitorAI character link found in the character or sync cache';
            contextEl.textContent = `Current chat: ${context.name} · ${chatLabel} · ${linkLabel}`;
        }
    }

    if (statusEl) {
        let tone = state.chatSync.statusTone;
        let text = state.chatSync.statusText;
        if (!text) {
            if (record) {
                tone = 'ok';
                text = `Last chat sync: ${describeChatSyncRecord(record)}`;
            } else {
                tone = '';
                text = 'Sync Messages checks every message in the current SillyTavern chat against the open JanitorAI chat. Sync Chats checks all chats of this character against all of its JanitorAI chats.';
            }
        }
        statusEl.textContent = text;
        statusEl.dataset.state = tone || '';
    }
    if (detailsEl) {
        let details = state.chatSync.details;
        if (!details && record) {
            details = describeChatSyncRecord(record);
            if (record.updatedAt) {
                const when = formatCacheTimestamp(record.updatedAt);
                if (when) details = details ? `${details} · ${when}` : when;
            }
        }
        detailsEl.textContent = details || '';
    }
}

function readStoredChatPersona(storageKey) {
    const map = state.personaSync.chatPersonas || {};
    if (!storageKey || !Object.prototype.hasOwnProperty.call(map, storageKey)) {
        return { present: false, personaId: null };
    }
    return { present: true, personaId: normalizePersonaSelectionId(map[storageKey]) };
}

function writeStoredChatPersona(storageKey, personaId) {
    if (!storageKey) return;
    if (!state.personaSync.chatPersonas || typeof state.personaSync.chatPersonas !== 'object') {
        state.personaSync.chatPersonas = {};
    }
    state.personaSync.chatPersonas[storageKey] = normalizePersonaSelectionId(personaId);
}

function selectPersonaInJaniTavern({ personaId = null, chatId = null, label = 'selecting the persona' } = {}) {
    return requestPersonaApi(
        'POST',
        '/jani/personas/select',
        {
            personaId: normalizePersonaSelectionId(personaId),
            chatId: chatId ? String(chatId) : null,
        },
        label,
        8000,
    );
}

function describePersonaAutoSync() {
    const last = state.personaSync.lastAutoSync;
    if (!last) return '';
    const persona = findJanitorPersonaEntry(last.personaId);
    const personaLabel = last.personaId ? (persona?.name || `Persona ${last.personaId}`) : 'Profile persona';
    const stLabel = last.stPersonaName ? ` for ${last.stPersonaName}` : '';
    const chatLabel = last.chatId ? ` (chat ${last.chatId})` : ' (new chats)';
    return `Auto-selected ${personaLabel}${stLabel}${chatLabel}.`;
}

async function applyPersonaForCurrentStChat({ reason = 'chat-change' } = {}) {
    if (!hasPersonaSyncData()) return null;
    const context = getCurrentStChatContext();
    if (!context) return null;
    const storageKey = getStChatPersonaStorageKey(context);
    const record = getChatSyncRecord(context.characterKey, context.fileKey);
    const recordChatId = record?.janitorChatId ? String(record.janitorChatId) : null;
    const storedChatPersona = readStoredChatPersona(storageKey);
    const recordPersonaId = normalizePersonaSelectionId(record?.janitorPersonaId);
    const candidatePersonaId = storedChatPersona.present ? storedChatPersona.personaId : recordPersonaId;

    if (candidatePersonaId) {
        const linkedAvatar = getLinkedStAvatarForJanitorPersona(candidatePersonaId);
        const stMap = getStPersonaMap();
        const currentAvatar = typeof user_avatar === 'string' ? user_avatar.trim() : '';
        if (linkedAvatar && stMap.has(linkedAvatar) && currentAvatar !== linkedAvatar) {
            state.personaSync.applying = true;
            try {
                await setUserAvatar(linkedAvatar, { toastPersonaNameChange: false });
            } catch (error) {
                console.warn(`[${extensionName}] Could not auto-select the linked persona:`, error);
            } finally {
                state.personaSync.applying = false;
            }
        }
    }

    const stPersona = getCurrentStPersonaInfo();
    let linkedJanitor = findLinkedJanitorPersonaForStPersona(stPersona);
    if (linkedJanitor && !state.personaSync.links[linkedJanitor.id]) {
        setPersonaLink(linkedJanitor, stPersona, stPersona.avatarId);
    }
    const preferredCandidate = candidatePersonaId
        ? (findJanitorPersonaEntry(candidatePersonaId) || { id: candidatePersonaId })
        : null;
    const desiredPersonaId = normalizePersonaSelectionId(
        preferredCandidate?.id ?? linkedJanitor?.id ?? null,
    );
    if (desiredPersonaId) {
        writeStoredChatPersona(storageKey, desiredPersonaId);
    }
    savePersonaSyncState();
    await selectPersonaInJaniTavern({
        personaId: desiredPersonaId,
        chatId: recordChatId,
        label: 'selecting the persona for this chat',
    });
    state.personaSync.lastAutoSync = {
        at: new Date().toISOString(),
        reason,
        personaId: desiredPersonaId,
        chatId: recordChatId,
        stPersonaName: stPersona?.name || '',
    };
    return {
        stPersona,
        linkedJanitor,
        personaId: desiredPersonaId,
        chatId: recordChatId,
    };
}

async function syncCurrentStPersonaToJaniTavern({ reason = 'persona-change', chatIdOverride = null } = {}) {
    if (!hasPersonaSyncData()) return null;
    const context = getCurrentStChatContext();
    const stPersona = getCurrentStPersonaInfo();
    if (!context) {
        return selectPersonaInJaniTavern({
            personaId: normalizePersonaSelectionId(findLinkedJanitorPersonaForStPersona(stPersona)?.id),
            chatId: chatIdOverride,
            label: 'selecting the persona',
        });
    }
    const storageKey = getStChatPersonaStorageKey(context);
    const record = getChatSyncRecord(context.characterKey, context.fileKey);
    let linkedJanitor = findLinkedJanitorPersonaForStPersona(stPersona);
    if (linkedJanitor && !state.personaSync.links[linkedJanitor.id]) {
        setPersonaLink(linkedJanitor, stPersona, stPersona.avatarId);
    }
    const desiredPersonaId = normalizePersonaSelectionId(linkedJanitor?.id);
    writeStoredChatPersona(storageKey, desiredPersonaId);
    savePersonaSyncState();
    const chatId = chatIdOverride !== null
        ? chatIdOverride
        : (record?.janitorChatId ? String(record.janitorChatId) : null);
    await selectPersonaInJaniTavern({
        personaId: desiredPersonaId,
        chatId,
        label: 'selecting the persona',
    });
    state.personaSync.lastAutoSync = {
        at: new Date().toISOString(),
        reason,
        personaId: desiredPersonaId,
        chatId,
        stPersonaName: stPersona?.name || '',
    };
    return { stPersona, linkedJanitor, personaId: desiredPersonaId, chatId };
}

function clearPersonaChatChangeGuard(guard = null) {
    const current = personaChatChangeGuard;
    if (!current) return;
    if (guard && current !== guard) return;
    if (current.cleanupTimer) window.clearTimeout(current.cleanupTimer);
    personaChatChangeGuard = null;
}

function armPersonaChatChangeGuard() {
    const context = getCurrentStChatContext();
    if (!context) {
        clearPersonaChatChangeGuard();
        return;
    }
    const storageKey = getStChatPersonaStorageKey(context);
    const record = getChatSyncRecord(context.characterKey, context.fileKey);
    const stored = readStoredChatPersona(storageKey);
    const candidatePersonaId = stored.present ? stored.personaId : normalizePersonaSelectionId(record?.janitorPersonaId);
    const desiredAvatar = candidatePersonaId ? getLinkedStAvatarForJanitorPersona(candidatePersonaId) : null;
    if (!desiredAvatar || !getStPersonaMap().has(desiredAvatar)) {
        clearPersonaChatChangeGuard();
        return;
    }
    clearPersonaChatChangeGuard();
    const now = Date.now();
    personaChatChangeGuard = {
        storageKey,
        desiredAvatar,
        startedAt: now,
        guardUntil: now + 1600,
        runId: 0,
        cleanupTimer: null,
    };
}

function getActivePersonaChatChangeGuard() {
    const guard = personaChatChangeGuard;
    if (!guard) return null;
    const context = getCurrentStChatContext();
    if (!context || getStChatPersonaStorageKey(context) !== guard.storageKey) return null;
    if (Date.now() >= guard.guardUntil) {
        clearPersonaChatChangeGuard(guard);
        return null;
    }
    return guard;
}

function schedulePersonaChatChangeApply(delayMs = 220) {
    if (personaSyncTimer) {
        clearTimeout(personaSyncTimer);
        personaSyncTimer = null;
    }
    const guard = personaChatChangeGuard;
    if (guard) {
        guard.runId += 1;
        if (guard.cleanupTimer) {
            window.clearTimeout(guard.cleanupTimer);
            guard.cleanupTimer = null;
        }
    }
    const runId = guard?.runId ?? 0;
    personaSyncTimer = window.setTimeout(async () => {
        personaSyncTimer = null;
        try {
            await applyPersonaForCurrentStChat({ reason: 'chat-change' });
            renderPersonaPanel();
        } catch (error) {
            console.warn(`[${extensionName}] Could not sync the persona to JaniTavern:`, error);
            state.personaSync.statusTone = 'warning';
            state.personaSync.statusText = `Could not sync the persona to JaniTavern: ${formatError(error)}`;
            renderPersonaPanel();
        } finally {
            if (guard && personaChatChangeGuard === guard && guard.runId === runId) {
                guard.guardUntil = Math.max(guard.guardUntil, Date.now() + 250);
                if (guard.cleanupTimer) window.clearTimeout(guard.cleanupTimer);
                guard.cleanupTimer = window.setTimeout(() => {
                    if (personaChatChangeGuard === guard) personaChatChangeGuard = null;
                }, 300);
            }
        }
    }, delayMs);
}

function schedulePersonaSync(reason = 'chat-change', delayMs = 180) {
    if (reason === 'chat-change') {
        armPersonaChatChangeGuard();
        schedulePersonaChatChangeApply(delayMs);
        return;
    }
    if (personaSyncTimer) clearTimeout(personaSyncTimer);
    personaSyncTimer = window.setTimeout(async () => {
        personaSyncTimer = null;
        try {
            if (['persona-change', 'import', 'open-new-chat', 'open-chat-page'].includes(reason)) {
                await syncCurrentStPersonaToJaniTavern({ reason });
            } else {
                await applyPersonaForCurrentStChat({ reason });
            }
            renderPersonaPanel();
        } catch (error) {
            console.warn(`[${extensionName}] Could not sync the persona to JaniTavern:`, error);
            state.personaSync.statusTone = 'warning';
            state.personaSync.statusText = `Could not sync the persona to JaniTavern: ${formatError(error)}`;
            renderPersonaPanel();
        }
    }, delayMs);
}

function bindPersonaSyncEvents() {
    if (event_types.CHAT_CHANGED) {
        eventSource.on(event_types.CHAT_CHANGED, () => schedulePersonaSync('chat-change', 220));
    }
    if (event_types.PERSONA_CHANGED) {
        eventSource.on(event_types.PERSONA_CHANGED, () => {
            if (state.personaSync.applying) return;
            const guard = getActivePersonaChatChangeGuard();
            if (guard) {
                const currentAvatar = typeof user_avatar === 'string' ? user_avatar.trim() : '';
                if (currentAvatar !== guard.desiredAvatar) {
                    guard.guardUntil = Math.min(guard.startedAt + 2500, Math.max(guard.guardUntil, Date.now() + 500));
                    schedulePersonaChatChangeApply(80);
                }
                return;
            }
            schedulePersonaSync('persona-change');
        });
    }
}

async function handleSyncPersonasClick() {
    if (state.personaSync.busy || state.personaSync.importing) return;
    state.personaSync.busy = true;
    state.personaSync.statusTone = 'loading';
    state.personaSync.statusText = 'Reading JanitorAI personas...';
    state.personaSync.details = '';
    renderPersonaPanel();
    try {
        const payload = await requestPersonaApi('GET', '/jani/personas', null, 'syncing personas');
        const personas = [];
        const seen = new Set();
        for (const raw of Array.isArray(payload.personas) ? payload.personas : []) {
            const persona = normalizeJanitorPersonaEntry(raw);
            if (!persona || seen.has(persona.id)) continue;
            seen.add(persona.id);
            personas.push(persona);
        }
        state.personaSync.personas = personas;
        state.personaSync.lastSyncAt = new Date().toISOString();
        state.personaSync.importResults = {};
        state.personaSync.selected = new Set(
            [...state.personaSync.selected].filter((id) => personas.some((persona) => persona.id === id)),
        );
        reconcilePersonaSyncLinks();
        savePersonaSyncState();
        const linkedCount = personas.filter((persona) => {
            const avatar = getLinkedStAvatarForJanitorPersona(persona.id);
            return Boolean(avatar && getStPersonaMap().has(avatar));
        }).length;
        state.personaSync.statusTone = 'ok';
        state.personaSync.statusText = `Synced ${personas.length} JanitorAI persona${personas.length === 1 ? '' : 's'} with SillyTavern (${linkedCount} linked).`;
        state.personaSync.details = payload.activePersonaId
            ? `JanitorAI active persona: ${findJanitorPersonaEntry(payload.activePersonaId)?.name || payload.activePersonaId}`
            : '';
        await syncCurrentStPersonaToJaniTavern({ reason: 'persona-sync' }).catch((error) => {
            state.personaSync.details = state.personaSync.details
                ? `${state.personaSync.details} | Could not update JaniTavern selection: ${formatError(error)}`
                : `Could not update JaniTavern selection: ${formatError(error)}`;
        });
    } catch (error) {
        state.personaSync.statusTone = 'error';
        state.personaSync.statusText = `Sync Personas failed: ${formatError(error)}`;
        state.personaSync.details = '';
    } finally {
        state.personaSync.busy = false;
        renderPersonaPanel();
    }
}

async function fetchPersonaAvatarBlob(persona) {
    if (!persona?.avatarUrl) return null;
    try {
        const response = await fetch(persona.avatarUrl, {
            mode: 'cors',
            credentials: 'omit',
            cache: 'force-cache',
        });
        if (!response.ok) return null;
        const blob = await response.blob();
        if (!blob || !blob.size || !String(blob.type || '').startsWith('image/')) return null;
        return blob;
    } catch {
        return null;
    }
}

function createFallbackPersonaAvatarBlob(persona) {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const context = canvas.getContext('2d');
    if (!context) return Promise.resolve(null);
    const name = String(persona?.name || 'Persona');
    let hash = 0;
    for (const char of name) hash = ((hash * 31) + char.codePointAt(0)) >>> 0;
    const hue = hash % 360;
    const gradient = context.createLinearGradient(0, 0, 256, 256);
    gradient.addColorStop(0, `hsl(${hue} 55% 42%)`);
    gradient.addColorStop(1, `hsl(${(hue + 48) % 360} 55% 28%)`);
    context.fillStyle = gradient;
    context.fillRect(0, 0, 256, 256);
    context.fillStyle = 'rgba(255, 255, 255, 0.92)';
    context.font = '700 140px "Segoe UI", Arial, sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(getCharacterInitial(name), 128, 138);
    return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/png'));
}

async function uploadPersonaAvatarToSillyTavern(persona) {
    let blob = await fetchPersonaAvatarBlob(persona);
    if (!blob) blob = await createFallbackPersonaAvatarBlob(persona);
    if (!blob) throw new Error('Could not prepare the persona image.');
    const extension = blob.type === 'image/jpeg' ? 'jpg' : blob.type === 'image/webp' ? 'webp' : 'png';
    const form = new FormData();
    form.append('avatar', new File([blob], `janitor-persona-${persona.id}.${extension}`, { type: blob.type || 'image/png' }));
    let response;
    try {
        response = await fetch('/api/avatars/upload', {
            method: 'POST',
            headers: getRequestHeaders({ omitContentType: true }),
            body: form,
            cache: 'no-cache',
        });
    } catch (error) {
        throw new Error(`Could not reach SillyTavern's avatar upload endpoint: ${formatError(error)}`);
    }
    let rawText = '';
    let payload = null;
    try {
        rawText = await response.text();
        payload = rawText ? JSON.parse(rawText) : null;
    } catch {
        payload = rawText ? { error: rawText } : null;
    }
    if (!response.ok || !payload?.path) {
        const detail = typeof payload?.error === 'string' && payload.error
            ? payload.error
            : `HTTP ${response.status}`;
        throw new Error(`SillyTavern rejected the persona image: ${detail}`);
    }
    return String(payload.path);
}

async function handleImportPersonasClick() {
    if (state.personaSync.busy || state.personaSync.importing) return;
    const selectedIds = [...state.personaSync.selected];
    if (selectedIds.length === 0) return;
    state.personaSync.importing = true;
    state.personaSync.importResults = {};
    state.personaSync.statusTone = 'loading';
    state.personaSync.statusText = `Importing ${selectedIds.length} persona${selectedIds.length === 1 ? '' : 's'} into SillyTavern...`;
    state.personaSync.details = '';
    renderPersonaPanel();
    let importedCount = 0;
    let failedCount = 0;
    let firstImportedAvatar = null;
    try {
        for (let index = 0; index < selectedIds.length; index += 1) {
            const personaId = selectedIds[index];
            const persona = findJanitorPersonaEntry(personaId);
            if (!persona) continue;
            state.personaSync.statusText = `Importing ${persona.name} (${index + 1} of ${selectedIds.length})...`;
            renderPersonaPanel();
            try {
                const avatarId = await uploadPersonaAvatarToSillyTavern(persona);
                await initPersona(avatarId, persona.name, persona.description || '', '', { silent: false });
                const stPersona = { avatarId, name: persona.name, description: persona.description || '' };
                setPersonaLink(persona, stPersona, avatarId);
                state.personaSync.importResults[persona.id] = { status: 'imported', avatarId };
                importedCount += 1;
                if (!firstImportedAvatar) firstImportedAvatar = avatarId;
            } catch (error) {
                failedCount += 1;
                state.personaSync.importResults[persona.id] = { status: 'failed', error: formatError(error) };
            }
        }
        try {
            await getUserAvatars();
        } catch {
            // The persona is still usable even if the sidebar list refresh fails.
        }
        if (firstImportedAvatar) {
            state.personaSync.applying = true;
            try {
                await setUserAvatar(firstImportedAvatar, { toastPersonaNameChange: false });
            } catch (error) {
                console.warn(`[${extensionName}] Could not select the imported persona:`, error);
            } finally {
                state.personaSync.applying = false;
            }
        }
        savePersonaSyncState();
        state.personaSync.statusTone = failedCount > 0 ? 'warning' : 'ok';
        state.personaSync.statusText = `Imported ${importedCount} persona${importedCount === 1 ? '' : 's'} into SillyTavern${failedCount > 0 ? `, ${failedCount} failed` : ''}.`;
        await syncCurrentStPersonaToJaniTavern({ reason: 'import' }).catch((error) => {
            state.personaSync.details = `Could not update JaniTavern selection: ${formatError(error)}`;
        });
    } finally {
        state.personaSync.importing = false;
        renderPersonaPanel();
    }
}

function updatePersonaSelectionUi() {
    const selectedCount = state.personaSync.selected.size;
    const total = state.personaSync.personas.length;
    const busy = state.personaSync.busy || state.personaSync.importing;
    const selectAll = document.getElementById('jt_extra_select_all_personas');
    if (selectAll instanceof HTMLInputElement) {
        selectAll.disabled = total === 0 || busy;
        selectAll.checked = total > 0 && selectedCount === total;
        selectAll.indeterminate = selectedCount > 0 && selectedCount < total;
    }
    const summaryEl = document.getElementById('jt_extra_persona_selection_summary');
    if (summaryEl) summaryEl.textContent = `${selectedCount} selected`;
    const importButton = document.getElementById('jt_extra_import_personas');
    if (importButton instanceof HTMLButtonElement) {
        importButton.disabled = busy || selectedCount === 0;
    }
    const importLabel = document.getElementById('jt_extra_import_personas_label');
    if (importLabel) {
        importLabel.textContent = state.personaSync.importing
            ? 'Importing...'
            : `Import selected${selectedCount > 0 ? ` (${selectedCount})` : ''}`;
    }
    const syncButton = document.getElementById('jt_extra_sync_personas');
    if (syncButton instanceof HTMLButtonElement) {
        syncButton.disabled = busy;
        syncButton.classList.toggle('is-busy', state.personaSync.busy);
    }
    const syncLabel = document.getElementById('jt_extra_sync_personas_label');
    if (syncLabel) syncLabel.textContent = state.personaSync.busy ? 'Syncing...' : 'Sync Personas';
}

function renderPersonaPanel() {
    const panel = document.getElementById('jt_extra_panel_personas');
    if (!panel) return;
    const contextEl = document.getElementById('jt_extra_persona_context');
    const statusEl = document.getElementById('jt_extra_persona_status');
    const detailsEl = document.getElementById('jt_extra_persona_details');
    const listEl = document.getElementById('jt_extra_personas_list');
    const context = getCurrentStChatContext();
    const stPersona = getCurrentStPersonaInfo();
    const linkedJanitor = findLinkedJanitorPersonaForStPersona(stPersona);
    if (contextEl) {
        if (!stPersona) {
            contextEl.textContent = 'Open a SillyTavern character chat to detect its persona.';
        } else {
            const personaLabel = linkedJanitor?.name
                ? `Linked JanitorAI persona: ${linkedJanitor.name}`
                : 'No synced JanitorAI persona linked yet';
            contextEl.textContent = `Current SillyTavern persona: ${stPersona.name} - ${personaLabel}`;
        }
    }
    if (statusEl) {
        let tone = state.personaSync.statusTone;
        let text = state.personaSync.statusText;
        if (!text) {
            if (state.personaSync.lastSyncAt) {
                tone = 'ok';
                const when = formatCacheTimestamp(state.personaSync.lastSyncAt);
                text = `Last persona sync: ${when || state.personaSync.lastSyncAt}`;
            } else {
                tone = '';
                text = 'Select Sync Personas to read your JanitorAI personas, then select personas to import into SillyTavern.';
            }
        }
        statusEl.textContent = text;
        statusEl.dataset.state = tone || '';
    }
    if (detailsEl) {
        let details = state.personaSync.details;
        if (!details) details = describePersonaAutoSync();
        if (!details && state.personaSync.lastSyncAt) {
            details = `Synced ${state.personaSync.personas.length} JanitorAI persona${state.personaSync.personas.length === 1 ? '' : 's'}.`;
        }
        detailsEl.textContent = details || '';
    }
    if (listEl) {
        const personas = state.personaSync.personas;
        if (!personas.length) {
            listEl.innerHTML = `<p class="jt-extra-list-empty">No JanitorAI personas loaded yet. Select <strong>Sync Personas</strong> to read them from JanitorAI.</p>`;
        } else {
            const stMap = getStPersonaMap();
            listEl.innerHTML = personas.map((persona) => {
                const linkedAvatar = getLinkedStAvatarForJanitorPersona(persona.id);
                const linkedSt = linkedAvatar ? stMap.get(linkedAvatar) : null;
                const result = state.personaSync.importResults[persona.id];
                const checked = state.personaSync.selected.has(persona.id) ? ' checked' : '';
                const image = persona.avatarUrl
                    ? `<img class="jt-extra-character-avatar" src="${escapeHtml(persona.avatarUrl)}" alt="" loading="lazy" onerror="this.remove()">`
                    : '';
                const linkedLabel = linkedSt
                    ? `<span class="jt-extra-badge jt-extra-badge-source">In SillyTavern: ${escapeHtml(linkedSt.name)}</span>`
                    : `<span class="jt-extra-badge">Not imported</span>`;
                const resultNote = result
                    ? `<p class="jt-extra-character-import-note" data-state="${result.status}">${escapeHtml(result.status === 'imported' ? 'Imported into SillyTavern.' : `Import failed: ${result.error || 'unknown error'}`)}</p>`
                    : '';
                const description = persona.description
                    ? escapeHtml(persona.description)
                    : 'No description.';
                return `<div class="jt-extra-character-row jt-extra-persona-row" data-import="${result?.status || ''}">
                    <input type="checkbox" class="jt-extra-character-select jt-extra-persona-select" data-persona-id="${escapeHtml(persona.id)}"${checked} aria-label="Select ${escapeHtml(persona.name)}">
                    <div class="jt-extra-character-avatar-wrap">
                        <span class="jt-extra-character-initial" aria-hidden="true">${escapeHtml(getCharacterInitial(persona.name))}</span>
                        ${image}
                    </div>
                    <div class="jt-extra-character-main">
                        <div class="jt-extra-character-heading">
                            <span class="jt-extra-character-name">${escapeHtml(persona.name)}</span>
                            ${linkedLabel}
                        </div>
                        <p class="jt-extra-character-description">${description}</p>
                        ${resultNote}
                    </div>
                </div>`;
            }).join('');
        }
    }
    updatePersonaSelectionUi();
}

function getEmbeddedJanitorCharacterId(character) {
    if (!character || typeof character !== 'object') return '';
    const data = character.data && typeof character.data === 'object' ? character.data : {};
    const extensionSources = [data.extensions, character.extensions].filter(
        (value) => value && typeof value === 'object',
    );
    for (const extensions of extensionSources) {
        const block = extensions.janitavern || extensions.JaniTavern || extensions.janitavern_extra;
        if (block && typeof block === 'object') {
            const id = block.characterId ?? block.character_id ?? block.id;
            if (id !== undefined && id !== null && String(id).trim()) return String(id).trim();
        }
        const flat = extensions.janitavern_character_id ?? extensions.JaniTavernCharacterId;
        if (flat !== undefined && flat !== null && String(flat).trim()) return String(flat).trim();
    }
    const top = character.janitavern || character.JaniTavern;
    if (top && typeof top === 'object') {
        const id = top.characterId ?? top.character_id ?? top.id;
        if (id !== undefined && id !== null && String(id).trim()) return String(id).trim();
    }
    return '';
}

function isSyncedName(name, creatorName = '') {
    const nameKey = normalizeSyncKey(name);
    if (!nameKey) return false;
    const entries = state.syncCache.byName.get(nameKey);
    if (!Array.isArray(entries) || entries.length === 0) return false;
    const creatorKey = normalizeSyncKey(creatorName);
    if (!creatorKey) return true;
    return entries.some((entry) => {
        const entryCreator = normalizeSyncKey(entry.creatorName);
        return !entryCreator || entryCreator === creatorKey;
    });
}

function isCharacterSynced(character) {
    if (!character || typeof character !== 'object') return false;
    if (getEmbeddedJanitorCharacterId(character)) return true;
    const name = character.name || character.data?.name || '';
    const creator = character.data?.creator || character.creator || '';
    return isSyncedName(name, creator);
}

function resolveMessageSyncState(mesEl) {
    if (!(mesEl instanceof Element)) return null;
    if (mesEl.getAttribute('is_user') === 'true' || mesEl.getAttribute('is_system') === 'true') return null;
    if (mesEl.classList.contains('smallSysMes')) return null;
    const rawId = mesEl.getAttribute('mesid');
    const mesId = rawId === null || rawId === '' ? NaN : Number(rawId);
    const message = Number.isFinite(mesId) && Array.isArray(chat) ? chat[mesId] : null;
    if (message && (message.is_user || message.is_system)) return null;
    const current = !selected_group && this_chid !== undefined && this_chid !== null && Array.isArray(characters)
        ? characters[this_chid]
        : null;
    const speakerName = String(message?.name || mesEl.getAttribute('ch_name') || '').trim();
    if (current) {
        const currentName = normalizeSyncKey(current.name || '');
        if (!speakerName || !currentName || normalizeSyncKey(speakerName) === currentName) {
            return isCharacterSynced(current);
        }
    }
    let speakerCharacter = null;
    const avatar = String(message?.force_avatar || message?.avatar || '').trim();
    if (Array.isArray(characters)) {
        if (avatar) {
            speakerCharacter = characters.find(
                (character) => character && String(character.avatar || '') === avatar,
            ) || null;
        }
        if (!speakerCharacter && speakerName) {
            const speakerKey = normalizeSyncKey(speakerName);
            speakerCharacter = characters.find(
                (character) => character && normalizeSyncKey(character.name) === speakerKey,
            ) || null;
        }
    }
    if (speakerCharacter) return isCharacterSynced(speakerCharacter);
    if (speakerName) return isSyncedName(speakerName);
    return current ? isCharacterSynced(current) : false;
}

function createSyncMarkerElement(kind) {
    const marker = document.createElement('span');
    marker.className = `jt-extra-sync-marker jt-extra-sync-marker--${kind}`;
    marker.setAttribute('role', 'img');
    marker.dataset.jtExtraSyncMarker = '1';
    const icon = document.createElement('i');
    icon.setAttribute('aria-hidden', 'true');
    marker.append(icon);
    return marker;
}

function findSyncMarkerChild(container, kind) {
    if (!(container instanceof Element)) return null;
    for (const child of container.children) {
        if (child.classList
            && child.classList.contains('jt-extra-sync-marker')
            && child.classList.contains(`jt-extra-sync-marker--${kind}`)) {
            return child;
        }
    }
    return null;
}

function findDirectSyncMarker(container) {
    if (!(container instanceof Element)) return null;
    for (const child of container.children) {
        if (child.classList && child.classList.contains('jt-extra-sync-marker')) return child;
    }
    return null;
}

function updateMarkerContent(marker, { stateValue, title, iconClass }) {
    if (!(marker instanceof Element)) return marker;
    if (marker.dataset.state !== stateValue) marker.dataset.state = stateValue;
    if (marker.getAttribute('title') !== title) marker.setAttribute('title', title);
    if (marker.getAttribute('aria-label') !== title) marker.setAttribute('aria-label', title);
    let icon = marker.querySelector('i');
    if (!icon) {
        icon = document.createElement('i');
        icon.setAttribute('aria-hidden', 'true');
        marker.append(icon);
    }
    if (!icon.classList.contains('fa-solid')) icon.classList.add('fa-solid');
    const iconName = iconClass.split(' ').find((name) => name === 'fa-check' || name === 'fa-xmark') || 'fa-check';
    if (!icon.classList.contains(iconName)) {
        icon.classList.remove('fa-check', 'fa-xmark');
        icon.classList.add(iconName);
    }
    return marker;
}

function updateSyncMarkerElement(container, { synced, chat = false, kind = null, stateValue = null, title = null, iconClass = null } = {}) {
    if (!(container instanceof Element)) return null;
    const markerKind = kind || (chat ? 'chat' : 'sidebar');
    let marker = findSyncMarkerChild(container, markerKind);
    if (!marker) {
        marker = createSyncMarkerElement(markerKind);
        container.append(marker);
    }
    const resolvedState = stateValue || (synced ? 'synced' : 'unsynced');
    const resolvedTitle = title || (synced ? SYNC_MARKER_SYNCED_TITLE : SYNC_MARKER_UNSYNCED_TITLE);
    const resolvedIcon = iconClass || (synced ? 'fa-solid fa-check' : 'fa-solid fa-xmark');
    updateMarkerContent(marker, { stateValue: resolvedState, title: resolvedTitle, iconClass: resolvedIcon });
    return marker;
}

function refreshSyncMarkers() {
    state.markerRefreshTimer = null;
    const sidebarRows = document.querySelectorAll('#rm_print_characters_block .character_select[data-chid]');
    for (const row of sidebarRows) {
        if (!(row instanceof HTMLElement)) continue;
        if (row.classList.contains('group_select') || row.classList.contains('bogus_folder_select')) continue;
        const chid = Number(row.getAttribute('data-chid'));
        const character = Number.isInteger(chid) && chid >= 0 && Array.isArray(characters) ? characters[chid] : null;
        const block = row.querySelector('.character_name_block') || row.querySelector('.character_select_container');
        if (!block) continue;
        if (!character) {
            findDirectSyncMarker(block)?.remove();
            row.removeAttribute('data-jt-extra-sync');
            continue;
        }
        const synced = isCharacterSynced(character);
        row.dataset.jtExtraSync = synced ? 'synced' : 'unsynced';
        const nameEl = block.querySelector('.ch_name');
        const marker = updateSyncMarkerElement(block, { synced, kind: 'sidebar' });
        if (!marker) continue;
        if (nameEl && nameEl.parentElement === block) {
            if (marker.previousElementSibling !== nameEl) nameEl.after(marker);
        } else if (marker.parentElement !== block) {
            block.append(marker);
        }
    }

    const messageRows = document.querySelectorAll('#chat .mes');
    for (const mes of messageRows) {
        if (!(mes instanceof HTMLElement)) continue;
        const header = mes.querySelector('.mes_block > .ch_name');
        if (!header) continue;
        const synced = resolveMessageSyncState(mes);
        const chatState = resolveChatSyncState(mes);
        let group = header.querySelector(':scope > .jt-extra-message-markers');
        if (synced === null && chatState === null) {
            group?.remove();
            const wrapper = mes.querySelector('.mesAvatarWrapper');
            wrapper?.classList.remove('jt-extra-sync-host');
            findDirectSyncMarker(wrapper)?.remove();
            continue;
        }
        if (!group) {
            group = document.createElement('span');
            group.className = 'jt-extra-message-markers';
            group.dataset.jtExtraMessageMarkers = '1';
            header.insertBefore(group, header.querySelector(':scope > .mes_buttons'));
        }

        let chatSyncMarker = findSyncMarkerChild(group, 'chat-sync');
        if (chatState) {
            if (!chatSyncMarker) {
                chatSyncMarker = createSyncMarkerElement('chat-sync');
                group.prepend(chatSyncMarker);
            }
            const chatSynced = chatState.status === 'synced';
            const baseTitle = chatSynced ? CHAT_SYNC_MARKER_SYNCED_TITLE : CHAT_SYNC_MARKER_FAILED_TITLE;
            const title = !chatSynced && chatState.reason ? `${baseTitle}: ${chatState.reason}` : baseTitle;
            updateMarkerContent(chatSyncMarker, {
                stateValue: chatSynced ? 'synced' : 'failed',
                title,
                iconClass: chatSynced ? 'fa-solid fa-check' : 'fa-solid fa-xmark',
            });
        } else {
            chatSyncMarker?.remove();
        }

        let charSyncMarker = findSyncMarkerChild(group, 'chat');
        if (synced !== null) {
            if (!charSyncMarker) {
                charSyncMarker = createSyncMarkerElement('chat');
                group.append(charSyncMarker);
            }
            updateMarkerContent(charSyncMarker, {
                stateValue: synced ? 'synced' : 'unsynced',
                title: synced ? SYNC_MARKER_SYNCED_TITLE : SYNC_MARKER_UNSYNCED_TITLE,
                iconClass: synced ? 'fa-solid fa-check' : 'fa-solid fa-xmark',
            });
        } else {
            charSyncMarker?.remove();
        }
        if (group.children.length === 0) group.remove();
    }
}

function scheduleSyncMarkerRefresh() {
    if (state.markerRefreshTimer) return;
    state.markerRefreshTimer = window.setTimeout(() => {
        try {
            refreshSyncMarkers();
            if (state.chatManagerOpen) renderChatSyncPanel();
        } catch (error) {
            state.markerRefreshTimer = null;
            console.warn(`[${extensionName}] Could not refresh sync markers:`, error);
        }
    }, 60);
}

function startSyncMarkerObserver() {
    if (state.markerObserver || typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver((mutations) => {
        let relevant = false;
        for (const mutation of mutations) {
            if (mutation.type !== 'childList') continue;
            if (mutation.addedNodes.length === 0 && mutation.removedNodes.length === 0) continue;
            const target = mutation.target;
            if (target instanceof Element && target.closest('.mes_text')) continue;
            relevant = true;
            break;
        }
        if (relevant) scheduleSyncMarkerRefresh();
    });
    state.markerObserver = observer;
    const attach = () => {
        for (const selector of ['#rm_print_characters_block', '#chat']) {
            const container = document.querySelector(selector);
            if (!container || state.observedContainers.has(container)) continue;
            observer.observe(container, { childList: true, subtree: true });
            state.observedContainers.add(container);
        }
        return Boolean(document.querySelector('#rm_print_characters_block')) && Boolean(document.querySelector('#chat'));
    };
    if (!attach() && !state.markerObserverRetry) {
        state.markerObserverRetry = window.setInterval(() => {
            if (!attach()) return;
            window.clearInterval(state.markerObserverRetry);
            state.markerObserverRetry = null;
            scheduleSyncMarkerRefresh();
        }, 1500);
    }
    scheduleSyncMarkerRefresh();
}

function bindSyncMarkerEvents() {
    const events = [
        event_types.CHARACTER_PAGE_LOADED,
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
        event_types.GENERATION_ENDED,
        event_types.CHARACTER_EDITED,
        event_types.CHARACTER_DELETED,
        event_types.CHARACTER_DUPLICATED,
        event_types.CHARACTER_RENAMED,
        event_types.CHARACTER_FIRST_MESSAGE_SELECTED,
    ];
    for (const name of events) {
        if (!name) continue;
        eventSource.on(name, () => scheduleSyncMarkerRefresh());
    }
}

function formatCacheTimestamp(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    try {
        return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    } catch {
        return date.toLocaleString();
    }
}

function formatScanCounts(data, mode = 'full') {
    const parts = [
        `Found ${Number(data?.found) || 0}`,
        `Read ${Number(data?.read) || 0}`,
        `Could not read ${Number(data?.failed) || 0}`,
    ];
    const skipped = Number(data?.skipped) || 0;
    if (mode === 'quick' || skipped > 0) parts.push(`Skipped ${skipped}`);
    return parts.join(' · ');
}

function getDefinitionTooltip() {
    const modal = document.getElementById('jt_extra_manager');
    if (!modal) return null;
    let tooltip = document.getElementById('jt_extra_definition_tooltip');
    if (!tooltip) {
        tooltip = document.createElement('div');
        tooltip.id = 'jt_extra_definition_tooltip';
        tooltip.className = 'jt-extra-definition-tooltip jt-extra-hidden';
        tooltip.setAttribute('role', 'tooltip');
        modal.append(tooltip);
    }
    return tooltip;
}

function hideDefinitionTooltip() {
    const tooltip = document.getElementById('jt_extra_definition_tooltip');
    if (tooltip) tooltip.classList.add('jt-extra-hidden');
    for (const button of document.querySelectorAll('.jt-extra-help-tip.is-open')) {
        button.classList.remove('is-open');
    }
    if (state.hiddenHelpTooltip) state.hiddenHelpTooltip.pinned = null;
}

function showDefinitionTooltip(button) {
    if (!(button instanceof HTMLElement)) return;
    const modal = document.getElementById('jt_extra_manager');
    const tooltip = getDefinitionTooltip();
    if (!modal || !tooltip) return;
    for (const other of document.querySelectorAll('.jt-extra-help-tip.is-open')) {
        if (other !== button) other.classList.remove('is-open');
    }
    button.classList.add('is-open');
    tooltip.textContent = button.dataset.tooltip || DEFINITION_HIDDEN_NOTE;
    tooltip.classList.remove('jt-extra-hidden');
    const modalRect = modal.getBoundingClientRect();
    const rect = button.getBoundingClientRect();
    const tipRect = tooltip.getBoundingClientRect();
    const padding = 8;
    const maxLeft = Math.max(padding, modalRect.width - tipRect.width - padding);
    const left = Math.min(maxLeft, Math.max(padding, rect.left - modalRect.left + rect.width / 2 - tipRect.width / 2));
    let top = rect.bottom - modalRect.top + padding;
    if (top + tipRect.height > modalRect.height - padding) {
        top = Math.max(padding, rect.top - modalRect.top - tipRect.height - padding);
    }
    tooltip.style.left = `${Math.round(left)}px`;
    tooltip.style.top = `${Math.round(top)}px`;
}

function bindDefinitionTooltipEvents() {
    const overlay = document.getElementById('jt_extra_manager_overlay');
    if (!overlay || overlay.dataset.jtExtraTooltipBound === 'true') return;
    overlay.dataset.jtExtraTooltipBound = 'true';
    const findTip = (target) => (target instanceof Element ? target.closest('.jt-extra-help-tip') : null);
    overlay.addEventListener('mouseover', (event) => {
        const tip = findTip(event.target);
        if (tip && state.hiddenHelpTooltip.pinned !== tip) showDefinitionTooltip(tip);
    });
    overlay.addEventListener('mouseout', (event) => {
        const tip = findTip(event.target);
        if (!tip) return;
        if (event.relatedTarget instanceof Node && tip.contains(event.relatedTarget)) return;
        if (state.hiddenHelpTooltip.pinned !== tip) {
            const tooltip = document.getElementById('jt_extra_definition_tooltip');
            if (tooltip) tooltip.classList.add('jt-extra-hidden');
            tip.classList.remove('is-open');
        }
    });
    overlay.addEventListener('focusin', (event) => {
        const tip = findTip(event.target);
        if (tip && state.hiddenHelpTooltip.pinned !== tip) showDefinitionTooltip(tip);
    });
    overlay.addEventListener('focusout', (event) => {
        const tip = findTip(event.target);
        if (tip && state.hiddenHelpTooltip.pinned !== tip) {
            const tooltip = document.getElementById('jt_extra_definition_tooltip');
            if (tooltip) tooltip.classList.add('jt-extra-hidden');
            tip.classList.remove('is-open');
        }
    });
    overlay.addEventListener('click', (event) => {
        const tip = findTip(event.target);
        if (!tip) return;
        event.preventDefault();
        event.stopPropagation();
        if (state.hiddenHelpTooltip.pinned === tip) {
            hideDefinitionTooltip();
        } else {
            state.hiddenHelpTooltip.pinned = tip;
            showDefinitionTooltip(tip);
        }
    });
    document.addEventListener('pointerdown', (event) => {
        const pinned = state.hiddenHelpTooltip.pinned;
        if (!pinned) return;
        if (event.target instanceof Element && event.target.closest('.jt-extra-help-tip') === pinned) return;
        hideDefinitionTooltip();
    }, true);
    overlay.addEventListener('scroll', () => {
        const pinned = state.hiddenHelpTooltip.pinned;
        if (!pinned) return;
        if (pinned instanceof HTMLElement && document.contains(pinned)) showDefinitionTooltip(pinned);
        else hideDefinitionTooltip();
    }, true);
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
                <button type="button" id="jt_extra_tab_personas" class="jt-extra-tab" role="tab" aria-selected="false" aria-controls="jt_extra_panel_personas" data-tab="personas" tabindex="-1">Persona Management</button>
            </div>
            <div class="jt-extra-modal-separator" role="separator"></div>
            <div class="jt-extra-modal-body">
                <section id="jt_extra_panel_characters" class="jt-extra-panel" role="tabpanel" aria-labelledby="jt_extra_tab_characters">
                    <div class="jt-extra-panel-toolbar">
                        <div class="jt-extra-scan-actions" role="group" aria-label="Character scan mode">
                            <button type="button" id="jt_extra_sync_characters" class="menu_button jt-extra-primary-button" title="Full scan: re-read every JanitorAI character, including characters already synced in previous scans.">
                                <i class="fa-solid fa-arrows-rotate" aria-hidden="true"></i>
                                <span id="jt_extra_sync_label">Full scan</span>
                            </button>
                            <button type="button" id="jt_extra_quick_scan" class="menu_button jt-extra-primary-button" title="Quick scan: skip characters already synced in previous scans and read only new ones.">
                                <i class="fa-solid fa-bolt" aria-hidden="true"></i>
                                <span id="jt_extra_quick_scan_label">Quick scan</span>
                            </button>
                        </div>
                        <div class="jt-extra-scan-summary">
                            <p id="jt_extra_scan_status" class="jt-extra-panel-status" role="status" aria-live="polite"></p>
                            <p id="jt_extra_scan_counts" class="jt-extra-scan-counts"></p>
                            <p id="jt_extra_cache_summary" class="jt-extra-cache-summary"></p>
                        </div>
                    </div>
                    <div id="jt_extra_scan_details" class="jt-extra-scan-details jt-extra-hidden"></div>
                    <div id="jt_extra_results_toolbar" class="jt-extra-results-toolbar jt-extra-hidden">
                        <label class="jt-extra-check jt-extra-select-all" for="jt_extra_select_all_characters">
                            <input type="checkbox" id="jt_extra_select_all_characters">
                            <span>Select all</span>
                        </label>
                        <div class="jt-extra-search-field">
                            <i class="fa-solid fa-magnifying-glass jt-extra-search-icon" aria-hidden="true"></i>
                            <input type="search" id="jt_extra_character_search" class="jt-extra-search-input" placeholder="Search..." aria-label="Search characters" autocomplete="off" spellcheck="false">
                        </div>
                        <span id="jt_extra_selection_summary" class="jt-extra-selection-summary"></span>
                    </div>
                    <div id="jt_extra_filter_bar" class="jt-extra-filter-bar jt-extra-hidden" role="group" aria-label="Character filters">
                        <div class="jt-extra-filter-group" role="group" aria-label="Rating">
                            <span class="jt-extra-filter-label">Rating</span>
                            <button type="button" class="jt-extra-filter-chip" data-filter-group="rating" data-filter-value="sfw" aria-pressed="false">SFW</button>
                            <button type="button" class="jt-extra-filter-chip" data-filter-group="rating" data-filter-value="nsfw" aria-pressed="false">NSFW</button>
                        </div>
                        <div class="jt-extra-filter-group" role="group" aria-label="Visibility">
                            <span class="jt-extra-filter-label">Visibility</span>
                            <button type="button" class="jt-extra-filter-chip" data-filter-group="visibility" data-filter-value="public" aria-pressed="false">Public</button>
                            <button type="button" class="jt-extra-filter-chip" data-filter-group="visibility" data-filter-value="private" aria-pressed="false">Private</button>
                        </div>
                        <div class="jt-extra-filter-group" role="group" aria-label="Ownership">
                            <span class="jt-extra-filter-label">Ownership</span>
                            <button type="button" class="jt-extra-filter-chip" data-filter-group="ownership" data-filter-value="owned" aria-pressed="false">Owned</button>
                            <button type="button" class="jt-extra-filter-chip" data-filter-group="ownership" data-filter-value="not-owned" aria-pressed="false">Not owned</button>
                        </div>
                        <div class="jt-extra-filter-group" role="group" aria-label="Favorites">
                            <span class="jt-extra-filter-label">Favorites</span>
                            <button type="button" class="jt-extra-filter-chip" data-filter-group="favorite" data-filter-value="favorites" aria-pressed="false">Favorites</button>
                            <button type="button" class="jt-extra-filter-chip" data-filter-group="favorite" data-filter-value="non-favorites" aria-pressed="false">Non-favorites</button>
                        </div>
                        <button type="button" id="jt_extra_clear_filters" class="jt-extra-clear-filters jt-extra-hidden">Clear filters</button>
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
                    <div class="jt-extra-panel-toolbar">
                        <div class="jt-extra-scan-actions" role="group" aria-label="Chat sync actions">
                            <button type="button" id="jt_extra_sync_messages" class="menu_button jt-extra-primary-button" title="Sync Messages: compare every message in the current SillyTavern chat with the open JanitorAI chat and mark each message as synced or failed.">
                                <i class="fa-solid fa-list-check" aria-hidden="true"></i>
                                <span id="jt_extra_sync_messages_label">Sync Messages</span>
                            </button>
                            <button type="button" id="jt_extra_sync_chats" class="menu_button jt-extra-primary-button" title="Sync Chats: match every SillyTavern chat of this character with its JanitorAI chats and mark all messages.">
                                <i class="fa-solid fa-arrows-rotate" aria-hidden="true"></i>
                                <span id="jt_extra_sync_chats_label">Sync Chats</span>
                            </button>
                        </div>
                        <div class="jt-extra-scan-summary">
                            <p id="jt_extra_chat_sync_context" class="jt-extra-cache-summary"></p>
                            <p id="jt_extra_chat_sync_status" class="jt-extra-panel-status" role="status" aria-live="polite"></p>
                            <p id="jt_extra_chat_sync_details" class="jt-extra-cache-summary"></p>
                        </div>
                    </div>
                    <div class="jt-extra-chat-sync-legend" aria-label="Message marker legend">
                        <span class="jt-extra-chat-sync-legend-item">
                            <span class="jt-extra-sync-marker jt-extra-sync-marker--chat-sync" data-state="synced" aria-hidden="true"><i class="fa-solid fa-check"></i></span>
                            <span>Message synced with JanitorAI</span>
                        </span>
                        <span class="jt-extra-chat-sync-legend-item">
                            <span class="jt-extra-sync-marker jt-extra-sync-marker--chat-sync" data-state="failed" aria-hidden="true"><i class="fa-solid fa-xmark"></i></span>
                            <span>Message sync failed</span>
                        </span>
                        <span class="jt-extra-chat-sync-legend-item">
                            <span class="jt-extra-sync-marker jt-extra-sync-marker--chat" data-state="synced" aria-hidden="true"><i class="fa-solid fa-check"></i></span>
                            <span>Character synced with JaniTavern</span>
                        </span>
                    </div>
                    <div class="jt-extra-placeholder jt-extra-chat-sync-help">
                        <i class="fa-solid fa-comments" aria-hidden="true"></i>
                        <p><strong>Sync Messages</strong> checks every message in the current SillyTavern chat against the JanitorAI chat open in the JaniTavern window. <strong>Sync Chats</strong> checks every SillyTavern chat of this character against all of its JanitorAI chats and links each chat to its best match.</p>
                    </div>
                </section>
                <section id="jt_extra_panel_personas" class="jt-extra-panel jt-extra-hidden" role="tabpanel" aria-labelledby="jt_extra_tab_personas">
                    <div class="jt-extra-panel-toolbar">
                        <div class="jt-extra-scan-actions" role="group" aria-label="Persona sync actions">
                            <button type="button" id="jt_extra_sync_personas" class="menu_button jt-extra-primary-button" title="Sync Personas: read your JanitorAI personas and link them with matching SillyTavern personas.">
                                <i class="fa-solid fa-arrows-rotate" aria-hidden="true"></i>
                                <span id="jt_extra_sync_personas_label">Sync Personas</span>
                            </button>
                        </div>
                        <div class="jt-extra-scan-summary">
                            <p id="jt_extra_persona_context" class="jt-extra-cache-summary"></p>
                            <p id="jt_extra_persona_status" class="jt-extra-panel-status" role="status" aria-live="polite"></p>
                            <p id="jt_extra_persona_details" class="jt-extra-cache-summary"></p>
                        </div>
                    </div>
                    <div class="jt-extra-results-toolbar">
                        <label class="jt-extra-check jt-extra-select-all" for="jt_extra_select_all_personas">
                            <input type="checkbox" id="jt_extra_select_all_personas">
                            <span>Select all</span>
                        </label>
                        <span id="jt_extra_persona_selection_summary" class="jt-extra-selection-summary"></span>
                    </div>
                    <div id="jt_extra_personas_list" class="jt-extra-characters-list jt-extra-personas-list"></div>
                    <div class="jt-extra-modal-footer">
                        <p class="jt-extra-import-status">Select JanitorAI personas to import into SillyTavern. Imported personas keep their image, name, and description, and are used automatically for new JanitorAI chats and linked SillyTavern chats.</p>
                        <button type="button" id="jt_extra_import_personas" class="menu_button jt-extra-primary-button" disabled>
                            <i class="fa-solid fa-file-import" aria-hidden="true"></i>
                            <span id="jt_extra_import_personas_label">Import selected</span>
                        </button>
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
    document.getElementById('jt_extra_tab_personas')?.addEventListener('click', () => setCharacterManagerTab('personas'));
    overlay.querySelector('.jt-extra-tabs')?.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        const tabs = ['characters', 'chats', 'personas'];
        const currentIndex = Math.max(0, tabs.indexOf(state.chatManagerTab));
        const delta = event.key === 'ArrowRight' ? 1 : -1;
        const next = tabs[(currentIndex + delta + tabs.length) % tabs.length];
        setCharacterManagerTab(next);
        document.getElementById(`jt_extra_tab_${next}`)?.focus();
    });
    document.getElementById('jt_extra_sync_characters')?.addEventListener('click', () => handleSyncCharactersClick('full'));
    document.getElementById('jt_extra_quick_scan')?.addEventListener('click', () => handleSyncCharactersClick('quick'));
    document.getElementById('jt_extra_sync_messages')?.addEventListener('click', handleSyncMessagesClick);
    document.getElementById('jt_extra_sync_chats')?.addEventListener('click', handleSyncChatsClick);
    document.getElementById('jt_extra_import_characters')?.addEventListener('click', handleImportCharactersClick);
    document.getElementById('jt_extra_sync_personas')?.addEventListener('click', handleSyncPersonasClick);
    document.getElementById('jt_extra_import_personas')?.addEventListener('click', handleImportPersonasClick);
    document.getElementById('jt_extra_select_all_personas')?.addEventListener('change', (event) => {
        const checked = Boolean(event.target?.checked);
        state.personaSync.selected = checked
            ? new Set(state.personaSync.personas.map((persona) => persona.id))
            : new Set();
        for (const checkbox of document.querySelectorAll('#jt_extra_personas_list .jt-extra-persona-select')) {
            if (checkbox instanceof HTMLInputElement) checkbox.checked = checked;
        }
        updatePersonaSelectionUi();
    });
    document.getElementById('jt_extra_personas_list')?.addEventListener('change', (event) => {
        const checkbox = event.target instanceof HTMLInputElement && event.target.classList.contains('jt-extra-persona-select')
            ? event.target
            : null;
        if (!checkbox) return;
        const id = checkbox.getAttribute('data-persona-id');
        if (!id) return;
        if (checkbox.checked) state.personaSync.selected.add(id);
        else state.personaSync.selected.delete(id);
        updatePersonaSelectionUi();
    });
    bindDefinitionTooltipEvents();
    document.getElementById('jt_extra_select_all_characters')?.addEventListener('change', (event) => {
        const scan = state.characterScan;
        const characters = Array.isArray(scan.result?.characters) ? scan.result.characters : [];
        const visible = filterCharacters(characters, state.characterFilters);
        const checked = Boolean(event.target?.checked);
        for (const character of visible) {
            if (checked) scan.selected.add(character.id);
            else scan.selected.delete(character.id);
        }
        for (const checkbox of document.querySelectorAll('#jt_extra_characters_list .jt-extra-character-select')) {
            if (checkbox instanceof HTMLInputElement) checkbox.checked = checked;
        }
        updateCharacterSelectionUi(scan);
    });
    document.getElementById('jt_extra_character_search')?.addEventListener('input', (event) => {
        state.characterFilters.query = event.target instanceof HTMLInputElement ? event.target.value : '';
        renderCharacterPanel();
    });
    document.getElementById('jt_extra_filter_bar')?.addEventListener('click', (event) => {
        const target = event.target instanceof Element ? event.target.closest('button') : null;
        if (!target) return;
        if (target.id === 'jt_extra_clear_filters') {
            resetCharacterFilters();
            const search = document.getElementById('jt_extra_character_search');
            if (search instanceof HTMLInputElement) search.value = '';
            renderCharacterPanel();
            return;
        }
        const group = target.getAttribute('data-filter-group');
        const value = target.getAttribute('data-filter-value');
        if (!group || !value || !(group in CHARACTER_FILTER_DEFAULTS) || group === 'query') return;
        state.characterFilters[group] = state.characterFilters[group] === value ? '' : value;
        renderCharacterPanel();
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
    state.chatManagerTab = tab === 'chats' || tab === 'personas' ? tab : 'characters';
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
        const target = document.getElementById(`jt_extra_tab_${state.chatManagerTab}`);
        (target || document.getElementById('jt_extra_manager_close'))?.focus();
    }, 0);
}

function closeCharacterManager() {
    const overlay = document.getElementById('jt_extra_manager_overlay');
    if (!overlay || !state.chatManagerOpen) return;
    hideDefinitionTooltip();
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
    const next = tab === 'chats' || tab === 'personas' ? tab : 'characters';
    state.chatManagerTab = next;
    const tabs = ['characters', 'chats', 'personas'];
    for (const name of tabs) {
        const tabButton = document.getElementById(`jt_extra_tab_${name}`);
        const panel = document.getElementById(`jt_extra_panel_${name}`);
        const active = name === next;
        tabButton?.classList.toggle('is-active', active);
        tabButton?.setAttribute('aria-selected', String(active));
        if (tabButton instanceof HTMLElement) tabButton.tabIndex = active ? 0 : -1;
        panel?.classList.toggle('jt-extra-hidden', !active);
    }
    if (next === 'chats') renderChatSyncPanel();
    if (next === 'personas') renderPersonaPanel();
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
    renderChatSyncPanel();
    renderPersonaPanel();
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

function characterIsOwned(character) {
    if (!character || typeof character !== 'object') return false;
    if (character.owned === true) return true;
    return Array.isArray(character.sources) && character.sources.includes('owned');
}

function characterIsFavorite(character) {
    return Boolean(character && Array.isArray(character.sources) && character.sources.includes('favorites'));
}

function characterMatchesSearch(character, query) {
    const queryKey = normalizeSyncKey(query);
    if (!queryKey) return true;
    const tags = Array.isArray(character?.tags)
        ? character.tags.map((tag) => (typeof tag === 'string' ? tag : tag?.name || '')).join(' ')
        : '';
    const haystack = normalizeSyncKey([
        character?.name,
        character?.creatorName,
        character?.description,
        tags,
    ].join(' '));
    return queryKey.split(' ').every((token) => haystack.includes(token));
}

function characterMatchesFilters(character, filters) {
    if (!character || typeof character !== 'object') return false;
    const active = filters || state.characterFilters;
    if (!active) return true;
    if (!characterMatchesSearch(character, active.query)) return false;
    if (active.rating === 'sfw' && character.isNsfw !== false) return false;
    if (active.rating === 'nsfw' && character.isNsfw !== true) return false;
    if (active.visibility === 'public' && character.isPublic !== true) return false;
    if (active.visibility === 'private' && character.isPublic !== false) return false;
    const owned = characterIsOwned(character);
    if (active.ownership === 'owned' && !owned) return false;
    if (active.ownership === 'not-owned' && owned) return false;
    const favorite = characterIsFavorite(character);
    if (active.favorite === 'favorites' && !favorite) return false;
    if (active.favorite === 'non-favorites' && favorite) return false;
    return true;
}

function filterCharacters(characters, filters = state.characterFilters) {
    const list = Array.isArray(characters) ? characters : [];
    return list.filter((character) => characterMatchesFilters(character, filters));
}

function hasActiveCharacterFilters(filters = state.characterFilters) {
    if (!filters) return false;
    return Boolean(
        String(filters.query || '').trim()
        || filters.rating
        || filters.visibility
        || filters.ownership
        || filters.favorite,
    );
}

function resetCharacterFilters() {
    state.characterFilters = { ...CHARACTER_FILTER_DEFAULTS };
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

    const meta = createElement('div', 'jt-extra-character-meta');
    const appendMeta = (part) => {
        if (meta.childNodes.length > 0) meta.append(document.createTextNode(' · '));
        meta.append(part instanceof Node ? part : document.createTextNode(String(part)));
    };
    if (character.creatorName) appendMeta(`by ${character.creatorName}`);
    if (character.description) appendMeta(`${character.description.length.toLocaleString()} chars`);
    if (character.status === 'partial') {
        appendMeta('list data only');
    } else if (character.definitionHidden === true) {
        const hiddenWrap = createElement('span', 'jt-extra-definition-hidden');
        hiddenWrap.append(document.createTextNode('Definition Hidden'));
        const help = document.createElement('button');
        help.type = 'button';
        help.className = 'jt-extra-help-tip';
        help.textContent = '?';
        help.dataset.tooltip = DEFINITION_HIDDEN_NOTE;
        help.setAttribute('aria-label', `About Definition Hidden: ${DEFINITION_HIDDEN_NOTE}`);
        help.setAttribute('aria-haspopup', 'true');
        hiddenWrap.append(help);
        appendMeta(hiddenWrap);
    } else {
        appendMeta('full details');
    }
    main.append(meta);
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
        if (imported.status === 'imported' && imported.hidden) {
            const warning = createElement('span', 'jt-extra-character-import-warning', ' Hidden definition: fill the empty prompt fields and add an initial message yourself.');
            warning.dataset.hidden = 'true';
            note.append(warning);
        }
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
    const hiddenImported = imported.filter((item) => item?.hidden === true).length;
    const hiddenNote = hiddenImported > 0
        ? ` ${hiddenImported} had a hidden definition: fill the empty prompt fields and add an initial message yourself.`
        : '';
    if (failed.length === 0) {
        return `Imported ${imported.length} character${imported.length === 1 ? '' : 's'} into SillyTavern.${hiddenNote}`;
    }
    if (imported.length === 0) {
        return `Could not import ${failed.length} character${failed.length === 1 ? '' : 's'}: ${failed[0]?.name || 'character'} - ${failed[0]?.error || 'unknown error'}`;
    }
    return `Imported ${imported.length}, failed ${failed.length}: ${failed[0]?.name || 'character'} - ${failed[0]?.error || 'unknown error'}.${hiddenNote}`;
}

function updateCharacterSelectionUi(scan) {
    const characters = Array.isArray(scan.result?.characters) ? scan.result.characters : [];
    const visible = filterCharacters(characters, state.characterFilters);
    const filtered = hasActiveCharacterFilters();
    const selectAll = document.getElementById('jt_extra_select_all_characters');
    const summary = document.getElementById('jt_extra_selection_summary');
    const importButton = document.getElementById('jt_extra_import_characters');
    const importLabel = document.getElementById('jt_extra_import_label');
    const selectedCount = characters.filter((character) => scan.selected.has(character.id)).length;
    const visibleSelectedCount = visible.filter((character) => scan.selected.has(character.id)).length;
    const busy = scan.status === 'scanning' || scan.importing;
    if (selectAll) {
        selectAll.checked = visible.length > 0 && visibleSelectedCount === visible.length;
        selectAll.indeterminate = visibleSelectedCount > 0 && visibleSelectedCount < visible.length;
        selectAll.disabled = busy || visible.length === 0;
    }
    if (summary) {
        if (characters.length === 0) {
            summary.textContent = '';
        } else if (filtered) {
            summary.textContent = `${visibleSelectedCount} of ${visible.length} shown selected${selectedCount !== visibleSelectedCount ? ` (${selectedCount} total)` : ''}`;
        } else {
            summary.textContent = `${selectedCount} of ${characters.length} selected`;
        }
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
    const quickButton = document.getElementById('jt_extra_quick_scan');
    const quickLabel = document.getElementById('jt_extra_quick_scan_label');
    const statusEl = document.getElementById('jt_extra_scan_status');
    const countsEl = document.getElementById('jt_extra_scan_counts');
    const cacheSummaryEl = document.getElementById('jt_extra_cache_summary');
    const toolbar = document.getElementById('jt_extra_results_toolbar');
    const filterBar = document.getElementById('jt_extra_filter_bar');
    const clearFilters = document.getElementById('jt_extra_clear_filters');
    const searchInput = document.getElementById('jt_extra_character_search');
    const list = document.getElementById('jt_extra_characters_list');
    const importStatus = document.getElementById('jt_extra_import_status');
    if (!statusEl || !list) return;

    if (state.hiddenHelpTooltip.pinned && !document.contains(state.hiddenHelpTooltip.pinned)) {
        hideDefinitionTooltip();
    }

    const scanning = scan.status === 'scanning';
    const result = scan.result;
    const progress = scan.progress;
    const characters = Array.isArray(result?.characters) ? result.characters : [];
    const scanMode = result?.mode === 'quick' || result?.mode === 'full' ? result.mode : (scan.mode === 'quick' ? 'quick' : 'full');
    const busy = scanning || scan.importing;

    for (const button of [syncButton, quickButton]) {
        if (!button) continue;
        button.disabled = busy;
        button.setAttribute('aria-busy', String(scanning));
        button.classList.remove('is-busy');
    }
    if (syncButton) syncButton.classList.toggle('is-busy', scanning && scanMode !== 'quick');
    if (quickButton) quickButton.classList.toggle('is-busy', scanning && scanMode === 'quick');
    if (syncLabel) syncLabel.textContent = scanning && scanMode !== 'quick' ? 'Scanning...' : 'Full scan';
    if (quickLabel) quickLabel.textContent = scanning && scanMode === 'quick' ? 'Scanning...' : 'Quick scan';

    let statusTone = '';
    let statusText = '';
    let countsText = '';
    if (scanning) {
        statusTone = 'loading';
        statusText = progress?.message || `Starting ${scanMode === 'quick' ? 'quick' : 'full'} character scan...`;
        countsText = formatScanCounts(progress, scanMode);
    } else if (scan.status === 'error') {
        statusTone = 'error';
        statusText = scan.error || 'Character scan failed.';
    } else if (scan.status === 'done' && result) {
        const failedCount = Number(result.failed) || 0;
        const foundCount = Number(result.found) || 0;
        const skippedCount = Number(result.skipped) || 0;
        statusTone = failedCount > 0 ? 'warning' : 'ok';
        if (foundCount === 0 && skippedCount > 0) {
            statusText = `Scan complete. Skipped ${skippedCount} previously synced character${skippedCount === 1 ? '' : 's'}. Use Full scan to rescan them.`;
        } else if (foundCount === 0) {
            statusText = 'Scan complete. No characters were found.';
        } else {
            statusText = `Scan complete. Found ${foundCount} character${foundCount === 1 ? '' : 's'}: ${Number(result.read) || 0} read, ${failedCount} could not be read.`;
            if (skippedCount > 0) statusText += ` Skipped ${skippedCount} previously synced.`;
        }
        countsText = formatScanCounts(result, scanMode);
    } else {
        statusText = 'Full scan reads your JanitorAI characters (public and private), favorites, and characters from your chats. Quick scan skips characters already synced in previous scans.';
    }
    statusEl.textContent = statusText;
    statusEl.dataset.state = statusTone;
    if (countsEl) countsEl.textContent = countsText;
    if (cacheSummaryEl) {
        const cache = state.syncCache;
        const cacheCount = Number.isFinite(Number(cache.count)) ? Number(cache.count) : cache.characters.length;
        if (cacheCount > 0) {
            const updated = formatCacheTimestamp(cache.updatedAt);
            cacheSummaryEl.textContent = `Synced cache: ${cacheCount} character${cacheCount === 1 ? '' : 's'}${updated ? ` · Updated ${updated}` : ''}`;
        } else {
            cacheSummaryEl.textContent = 'Synced cache: empty · Quick scan reads only characters not synced before';
        }
    }

    renderCharacterScanIssues(result);

    const filters = state.characterFilters;
    const filtered = hasActiveCharacterFilters(filters);
    const visibleCharacters = filterCharacters(characters, filters);
    if (searchInput instanceof HTMLInputElement && searchInput.value !== filters.query) {
        searchInput.value = filters.query;
    }
    if (filterBar) {
        filterBar.classList.toggle('jt-extra-hidden', characters.length === 0);
        for (const chip of filterBar.querySelectorAll('.jt-extra-filter-chip')) {
            const group = chip.getAttribute('data-filter-group');
            const value = chip.getAttribute('data-filter-value');
            const active = Boolean(group && value && filters[group] === value);
            chip.classList.toggle('is-active', active);
            chip.setAttribute('aria-pressed', String(active));
            chip.disabled = busy;
        }
        if (clearFilters) clearFilters.classList.toggle('jt-extra-hidden', !filtered);
    }
    if (toolbar) toolbar.classList.toggle('jt-extra-hidden', characters.length === 0);
    const previousScrollTop = list.scrollTop;
    list.replaceChildren();
    if (visibleCharacters.length > 0) {
        for (const character of visibleCharacters) list.append(buildCharacterRow(character, scan));
    } else if (characters.length > 0) {
        list.append(createElement(
            'p',
            'jt-extra-list-empty',
            'No characters match your search or filters. Clear the filters to see all synced characters.',
        ));
    } else {
        const skippedCount = Number(result?.skipped) || 0;
        const foundCount = Number(result?.found) || 0;
        const emptyText = scanning
            ? `Scanning JanitorAI for your characters${scanMode === 'quick' ? ' (quick scan)' : ''}...`
            : scan.status === 'done'
                ? skippedCount > 0 && foundCount === 0
                    ? 'All discovered characters were already synced and skipped. Use Full scan to rescan them.'
                    : skippedCount > 0
                        ? 'No importable characters were found. Characters that could not be read are listed above.'
                        : 'No importable characters were found.'
                : 'Run Full scan or Quick scan to load your JanitorAI characters here.';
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
            const hiddenImported = Array.isArray(scan.importSummary.imported)
                && scan.importSummary.imported.some((item) => item?.hidden === true);
            importStatus.dataset.state = scan.importSummary.failed.length > 0
                ? (scan.importSummary.imported.length > 0 ? 'warning' : 'error')
                : (hiddenImported ? 'warning' : 'ok');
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
            const hidden = character.definitionHidden === true;
            summary.imported.push({ id: character.id, name, fileName, hidden });
            scan.importResults[character.id] = { status: 'imported', fileName, hidden };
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
    const hiddenImported = summary.imported.filter((item) => item.hidden === true).length;
    const hiddenImportNote = hiddenImported > 0
        ? ` ${hiddenImported} had a hidden definition: fill the empty prompt fields and add an initial message yourself.`
        : '';
    if (summary.failed.length === 0) {
        notify(
            hiddenImported > 0 ? 'warning' : 'success',
            `Imported ${summary.imported.length} character${summary.imported.length === 1 ? '' : 's'} into SillyTavern.${hiddenImportNote}`,
        );
    } else if (summary.imported.length === 0) {
        notify('error', `Could not import ${summary.failed.length} character${summary.failed.length === 1 ? '' : 's'}: ${summary.failed[0].error}`);
    } else {
        notify(
            'warning',
            `Imported ${summary.imported.length} character${summary.imported.length === 1 ? '' : 's'}; ${summary.failed.length} failed.${hiddenImportNote}`,
        );
    }
}

function buildSillyTavernCard(character) {
    const name = String(character?.name || 'Unnamed character').trim() || 'Unnamed character';
    const hiddenDefinition = character?.definitionHidden === true;
    const bio = String(character?.description || '').trim();
    const description = hiddenDefinition ? '' : String(character?.personality || '').trim();
    const personality = '';
    const scenario = hiddenDefinition ? '' : String(character?.scenario || '').trim();
    const firstMessage = hiddenDefinition ? '' : String(character?.firstMessage || '').trim();
    const exampleDialogs = hiddenDefinition ? '' : String(character?.exampleDialogs || '').trim();
    const creator = String(character?.creatorName || '').trim();
    const tags = Array.isArray(character?.tags)
        ? character.tags
            .map((tag) => (typeof tag === 'string' ? tag : tag?.name || ''))
            .map((tag) => String(tag).trim())
            .filter(Boolean)
        : [];
    const alternateGreetings = !hiddenDefinition && Array.isArray(character?.alternateGreetings)
        ? character.alternateGreetings.map((item) => String(item || '').trim()).filter(Boolean)
        : [];
    const notes = [];
    if (bio) notes.push(bio);
    notes.push('Imported from JanitorAI with JaniTavern Extra.');
    if (creator) notes.push(`Creator: ${creator}`);
    if (hiddenDefinition) {
        notes.push('JanitorAI hides this character\'s definition, so the prompt fields and initial message could not be extracted. They are empty in this card; fill the empty fields and add an initial message yourself.');
    } else if (!character?.owned) {
        notes.push('Some JanitorAI prompt fields may be hidden for characters you do not own; only the readable fields were imported.');
    }
    const creatorNotes = notes.join('\n\n');
    const janitorCharacterId = character?.id === undefined || character?.id === null
        ? ''
        : String(character.id).trim();
    const janitorCreatorId = character?.creatorId === undefined || character?.creatorId === null
        ? ''
        : String(character.creatorId).trim();
    const extensions = {
        talkativeness: 0.5,
        fav: false,
        world: '',
        depth_prompt: { prompt: '', depth: 4, role: 'system' },
    };
    if (janitorCharacterId) {
        extensions.janitavern = {
            characterId: janitorCharacterId,
            ...(janitorCreatorId ? { creatorId: janitorCreatorId } : {}),
        };
    }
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
            extensions,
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

function getOpenChatPageBlockedReason(context = getCurrentStChatContext()) {
    const customUrl = String(oai_settings?.custom_url || '').trim();
    if (oai_settings?.chat_completion_source !== 'custom' || !/^https?:\/\//i.test(customUrl)) {
        return 'Use the Custom (OpenAI-compatible) chat completion with JaniTavern\'s Base URL before using Open Chat Page.';
    }
    if (!context) {
        return 'Open a single SillyTavern character chat before using Open Chat Page.';
    }
    if (isGenerating()) {
        return 'Wait for SillyTavern to finish generating before using Open Chat Page.';
    }
    if (swipeState !== SWIPE_STATE.NONE) {
        return 'Wait for the current SillyTavern swipe to finish before using Open Chat Page.';
    }
    if (document.getElementById('curEditTextarea')) {
        return 'Finish the SillyTavern edit before using Open Chat Page.';
    }
    const linked = findJanitorCharacterForContext(context);
    if (!linked?.id) {
        return `${context.name || 'The current SillyTavern character'} is not synced with a JanitorAI character. Import or sync the character in Chat Management first.`;
    }
    return '';
}

function handleOpenChatPageClick() {
    if (state.busy) return;
    const context = getCurrentStChatContext();
    const blocked = getOpenChatPageBlockedReason(context);
    if (blocked) {
        setActionStatus('error', blocked);
        notify('warning', blocked);
        return;
    }
    const linked = findJanitorCharacterForContext(context);
    runOpenChatPage(context, linked);
}

async function runOpenChatPage(context, linked) {
    if (state.busy || !context || !linked?.id) return;
    setBusy(true);
    setActionStatus('loading', `Opening ${context.name}'s JanitorAI chat...`);
    try {
        try {
            await syncCurrentStPersonaToJaniTavern({ reason: 'open-chat-page' });
        } catch (error) {
            console.warn(`[${extensionName}] Could not sync the persona before opening the chat page:`, error);
        }
        const result = await requestMessageAction(
            '/jani/open-chat',
            {
                characterId: String(linked.id),
                characterName: context.name || linked.name || '',
            },
            'Open Chat Page',
            120000,
        );
        const chatId = result?.chatId ? String(result.chatId) : '';
        const characterName = result?.characterName || context.name;
        const message = result?.created === true
            ? `Created and opened a new JanitorAI chat for ${characterName}${chatId ? ` (${chatId})` : ''}.`
            : `Opened ${characterName}'s latest JanitorAI chat${chatId ? ` (${chatId})` : ''}.`;
        setActionStatus('ok', message);
        notify('success', message);
    } catch (error) {
        const message = `Open Chat Page failed: ${formatError(error)}`;
        setActionStatus('error', message);
        notify('error', message);
    } finally {
        setBusy(false);
    }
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
        try {
            await syncCurrentStPersonaToJaniTavern({ reason: 'open-new-chat' });
        } catch (error) {
            console.warn(`[${extensionName}] Could not sync the persona before opening a new chat:`, error);
        }
        const result = await requestBridgeAction('/jani/new-chat', 'Open New Chat', NEW_CHAT_TIMEOUT_MS);
        bridgeOpened = true;

        if (String(this_chid) !== String(chid) || selected_group || characters[chid] !== character) {
            throw new Error('The SillyTavern character changed while JaniTavern was opening the chat.');
        }

        suppressAutoChatSwitch();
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

        const userName = name1 || 'User';
        const characterName = character.name || 'Character';
        const chatLines = [JSON.stringify({
            chat_metadata: {},
            user_name: userName,
            character_name: characterName,
        })];
        for (const message of messages) {
            const isUser = Boolean(message?.userId);
            const rawMes = typeof message?.msg === 'string' ? message.msg : '';
            const rawSwipes = !isUser && Array.isArray(message?.swipes)
                ? message.swipes.filter((item) => typeof item === 'string')
                : [];
            const swipes = rawSwipes.length > 0 ? rawSwipes.slice() : (!isUser ? [rawMes] : null);
            let swipeId = 0;
            if (swipes) {
                const rawSwipeId = Number.isInteger(message?.swipe_id) ? message.swipe_id : 0;
                swipeId = Math.min(swipes.length - 1, Math.max(0, rawSwipeId));
                if (rawMes) swipes[swipeId] = rawMes;
            }
            const mes = swipes ? swipes[swipeId] : rawMes;
            const entry = {
                name: isUser ? userName : characterName,
                is_user: isUser,
                send_date: new Date().toISOString(),
                mes,
                extra: {},
            };
            if (swipes) {
                entry.swipes = swipes;
                entry.swipe_id = swipeId;
            }
            chatLines.push(JSON.stringify(entry));
        }
        const rawFileName = String(result?.fileName || 'JanitorAI chat.json');
        const fileName = rawFileName.toLowerCase().endsWith('.jsonl')
            ? rawFileName
            : `${rawFileName.replace(/\.json$/i, '')}.jsonl`;
        const chatFile = new File(
            [chatLines.join('\n')],
            fileName,
            { type: 'application/json' },
        );
        const form = new FormData();
        form.set('file_type', 'jsonl');
        form.set('avatar', chatFile);
        form.set('user_name', userName);
        form.set('avatar_url', character.avatar);
        form.set('character_name', characterName);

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
        suppressAutoChatSwitch();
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
        const activeSwipeId = Number.isInteger(lastMessage.swipe_id) && lastMessage.swipe_id >= 0
            ? lastMessage.swipe_id
            : lastMessage.swipes.length - 1;
        if (isBlankReplyText(lastMessage.swipes[activeSwipeId])) {
            throw new Error('Swipe did not return any text. Check the JaniTavern Console for errors.');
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

function getLiveMessageBlockedReason(mesId, actionLabel = 'Live Edit') {
    const customUrl = String(oai_settings?.custom_url || '').trim();
    if (oai_settings?.chat_completion_source !== 'custom' || !/^https?:\/\//i.test(customUrl)) {
        return `Use the Custom (OpenAI-compatible) chat completion with JaniTavern's Base URL before using ${actionLabel}.`;
    }
    if (!Array.isArray(chat) || chat.length === 0) {
        return `Open a SillyTavern chat with a character reply before using ${actionLabel}.`;
    }
    if (isGenerating()) {
        return `Wait for SillyTavern to finish generating before using ${actionLabel}.`;
    }
    if (swipeState !== SWIPE_STATE.NONE) {
        return `Wait for the current SillyTavern swipe to finish before using ${actionLabel}.`;
    }
    if (state.appSettingsLoaded && state.appSettings && state.appSettings.sendNewChat !== false) {
        return `Turn off "Start a new JanitorAI chat for every prompt" in JaniTavern settings before using ${actionLabel}.`;
    }
    const message = Number.isInteger(mesId) && Array.isArray(chat) ? chat[mesId] : null;
    if (!message) {
        return `Message #${Number.isInteger(mesId) ? mesId + 1 : '?'} is no longer in the SillyTavern chat.`;
    }
    if (getStMessageRole(message) === null) {
        return `${actionLabel} does not work on system messages.`;
    }
    if (!Number.isInteger(mesId) || mesId <= 0) {
        return `JanitorAI cannot safely match the initial greeting. Use ${actionLabel} on a later message.`;
    }
    if (!document.querySelector(`#chat .mes[mesid="${mesId}"]`)) {
        return `Scroll to that message in SillyTavern before using ${actionLabel}.`;
    }
    return '';
}

function getLiveMessageSyncTarget(mesId, context = getCurrentStChatContext()) {
    const message = Array.isArray(chat) ? chat[mesId] : null;
    const role = getStMessageRole(message);
    if (!message || !role) {
        return { ok: false, reason: 'This message cannot be used with live message actions.' };
    }
    if (!context) {
        return { ok: false, reason: 'Open a single SillyTavern character chat before using live message actions.' };
    }
    const record = getChatSyncRecord(context.characterKey, context.fileKey);
    if (!record || !record.messages || typeof record.messages !== 'object') {
        return { ok: false, reason: 'This message is not synced with JanitorAI. Run Sync Messages in Chat Management first.' };
    }
    const entry = record.messages[String(mesId)];
    if (!entry || entry.status !== 'synced') {
        const detail = typeof entry?.reason === 'string' && entry.reason ? ` ${entry.reason}` : '';
        return { ok: false, reason: `This message is not synced with JanitorAI.${detail} Run Sync Messages in Chat Management first.` };
    }
    const text = getStMessageText(message);
    const hash = computeChatMessageHash(role, text);
    const acceptedHashes = Array.isArray(entry.hashes) && entry.hashes.length > 0
        ? entry.hashes
        : (entry.hash ? [entry.hash] : []);
    if (acceptedHashes.length > 0 && !acceptedHashes.includes(hash)) {
        return { ok: false, reason: 'This message changed in SillyTavern after it was synced. Run Sync Messages in Chat Management again.' };
    }
    const chatId = record.janitorChatId !== undefined && record.janitorChatId !== null
        ? String(record.janitorChatId).trim()
        : '';
    if (!chatId) {
        return { ok: false, reason: 'The chat sync record has no JanitorAI chat id. Run Sync Messages in Chat Management again.' };
    }
    const primaryHash = typeof entry.hash === 'string' && entry.hash ? entry.hash : '';
    const rawJanitorMessageId = entry.janitorMessageId !== undefined && entry.janitorMessageId !== null
        ? String(entry.janitorMessageId).trim()
        : '';
    let messageId = rawJanitorMessageId || null;
    if (primaryHash && primaryHash !== hash) messageId = null;
    const swipeId = Number.isInteger(message?.swipe_id) && message.swipe_id >= 0 ? message.swipe_id : null;
    return {
        ok: true,
        context,
        record,
        entry,
        message,
        role,
        chatId,
        messageId,
        originalText: text,
        swipeId,
        hash,
    };
}

function getMesIdFromActionEvent(event) {
    const target = event?.currentTarget instanceof Element ? event.currentTarget : null;
    const bar = target?.closest('.jt-extra-live-edit-bar') || null;
    const raw = bar?.dataset.mesid ?? target?.dataset.mesid;
    const mesId = Number(raw);
    return Number.isInteger(mesId) && mesId >= 0 ? mesId : null;
}

function isMessageEditorOpenFor(mesId) {
    const textarea = document.getElementById('curEditTextarea');
    if (!textarea) return false;
    const mes = textarea.closest('.mes');
    if (!mes) return true;
    return mes.getAttribute('mesid') === String(mesId);
}

function updateChatSyncEntryAfterEdit(mesId, characterKey, fileKey, janitorMessageId = null) {
    if (!Number.isInteger(mesId) || !characterKey || !fileKey) return;
    const record = getChatSyncRecord(characterKey, fileKey);
    if (!record || !record.messages || typeof record.messages !== 'object') return;
    const message = Array.isArray(chat) ? chat[mesId] : null;
    const role = getStMessageRole(message);
    if (!message || !role) return;
    if (!normalizeChatMessageText(getStMessageText(message))) return;
    const hash = computeChatMessageHash(role, getStMessageText(message));
    const hashes = [...new Set(
        getStMessageTexts(message).map((value) => computeChatMessageHash(role, value)),
    )];
    const previous = record.messages[String(mesId)] && typeof record.messages[String(mesId)] === 'object'
        ? record.messages[String(mesId)]
        : {};
    const entry = { ...previous, status: 'synced', hash };
    delete entry.reason;
    if (hashes.length > 0) entry.hashes = hashes;
    else delete entry.hashes;
    if (janitorMessageId !== null && janitorMessageId !== undefined && String(janitorMessageId).trim()) {
        entry.janitorMessageId = String(janitorMessageId).trim();
    }
    record.messages[String(mesId)] = entry;
    record.updatedAt = new Date().toISOString();
    setChatSyncRecord(characterKey, fileKey, record);
    scheduleSyncMarkerRefresh();
}

function markMessagesUnsyncedFrom(mesId, reason) {
    if (!Number.isInteger(mesId)) return;
    const context = getCurrentStChatContext();
    if (!context) return;
    const record = getChatSyncRecord(context.characterKey, context.fileKey);
    if (!record || !record.messages || typeof record.messages !== 'object') return;
    let changed = false;
    for (const [key, entry] of Object.entries(record.messages)) {
        const id = Number(key);
        if (!Number.isInteger(id) || id < mesId || !entry || typeof entry !== 'object') continue;
        if (entry.status === 'failed' && entry.reason === reason) continue;
        record.messages[key] = { status: 'failed', hash: '', reason };
        changed = true;
    }
    if (!changed) return;
    record.updatedAt = new Date().toISOString();
    setChatSyncRecord(context.characterKey, context.fileKey, record);
    scheduleSyncMarkerRefresh();
}

function removeMessagesSyncedFrom(mesId) {
    if (!Number.isInteger(mesId) || mesId < 0) return;
    const context = getCurrentStChatContext();
    if (!context) return;
    const record = getChatSyncRecord(context.characterKey, context.fileKey);
    if (!record || !record.messages || typeof record.messages !== 'object') return;
    let changed = false;
    for (const key of Object.keys(record.messages)) {
        const id = Number(key);
        if (!Number.isInteger(id) || id < mesId) continue;
        delete record.messages[key];
        changed = true;
    }
    if (!changed) return;
    record.updatedAt = new Date().toISOString();
    setChatSyncRecord(context.characterKey, context.fileKey, record);
    scheduleSyncMarkerRefresh();
}

function createMessageActionButton({ action, className, iconClass, label, title, handler }) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `jt-extra-live-edit-button jt-extra-message-action-button ${className}`;
    button.dataset.jtExtraAction = action;
    button.title = title;
    button.setAttribute('aria-label', title);
    const icon = document.createElement('i');
    icon.className = `fa-solid ${iconClass}`;
    icon.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span');
    text.textContent = label;
    button.append(icon, text);
    button.addEventListener('click', handler);
    return button;
}

function createLiveEditBar() {
    const bar = document.createElement('div');
    bar.className = 'jt-extra-live-edit-bar jt-extra-message-actions-bar';
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'JanitorAI live message actions');
    bar.append(
        createMessageActionButton({
            action: 'regenerate',
            className: 'jt-extra-action-regenerate',
            iconClass: 'fa-rotate-right',
            label: 'Regenerate',
            title: 'Regenerate a JanitorAI reply for this last user message',
            handler: handleLiveRegenerateClick,
        }),
        createMessageActionButton({
            action: 'edit',
            className: 'jt-extra-action-edit',
            iconClass: 'fa-pen-to-square',
            label: 'Live Edit',
            title: 'Edit this message in SillyTavern and save it to the synced JanitorAI message',
            handler: handleLiveEditClick,
        }),
        createMessageActionButton({
            action: 'delete',
            className: 'jt-extra-action-delete',
            iconClass: 'fa-trash-can',
            label: 'Live Delete',
            title: 'Delete this user message and everything after it in both JanitorAI and SillyTavern',
            handler: handleLiveDeleteClick,
        }),
        createMessageActionButton({
            action: 'fork',
            className: 'jt-extra-action-fork',
            iconClass: 'fa-code-branch',
            label: 'Live Fork',
            title: 'Fork from this message into new chats in both JanitorAI and SillyTavern',
            handler: handleLiveForkClick,
        }),
    );
    return bar;
}

function updateLiveEditButton() {
    const enabled = getStoredSettings().showLiveEdit !== false;
    const context = getCurrentStChatContext();
    const activeBars = new Set();
    const rows = [...document.querySelectorAll('#chat .mes')];
    const busy = state.busy || state.liveEditInFlight > 0 || state.liveActionInFlight > 0;
    const lastChatId = Array.isArray(chat) && chat.length > 0 ? chat.length - 1 : -1;
    const generating = isGenerating() || swipeState !== SWIPE_STATE.NONE;
    for (const mesEl of rows) {
        if (!(mesEl instanceof HTMLElement)) continue;
        const rawId = mesEl.getAttribute('mesid');
        const mesId = rawId === null || rawId === '' ? NaN : Number(rawId);
        const message = Number.isInteger(mesId) && mesId >= 0 && Array.isArray(chat) ? chat[mesId] : null;
        const role = getStMessageRole(message);
        const host = mesEl.querySelector('.mes_block');
        const isTrailingUser = Number.isInteger(mesId) && mesId === lastChatId && role === 'user';
        const showLiveActions = enabled
            && Number.isInteger(mesId)
            && mesId > 0
            && role !== null;
        const eligible = host
            && role
            && !mesEl.classList.contains('smallSysMes')
            && (showLiveActions || isTrailingUser);
        if (!eligible) {
            host?.querySelector(':scope > .jt-extra-live-edit-bar')?.remove();
            continue;
        }
        let bar = null;
        for (const child of host.children) {
            if (child.classList?.contains('jt-extra-live-edit-bar')) {
                bar = child;
                break;
            }
        }
        if (!bar) {
            bar = createLiveEditBar();
            host.prepend(bar);
        }
        bar.dataset.mesid = String(mesId);
        const regenerateButton = bar.querySelector('[data-jt-extra-action="regenerate"]');
        const editButton = bar.querySelector('[data-jt-extra-action="edit"]');
        const deleteButton = bar.querySelector('[data-jt-extra-action="delete"]');
        const forkButton = bar.querySelector('[data-jt-extra-action="fork"]');
        if (regenerateButton) {
            regenerateButton.classList.toggle('jt-extra-hidden', !isTrailingUser);
            regenerateButton.disabled = busy || generating;
        }
        if (editButton) {
            editButton.classList.toggle('jt-extra-hidden', !showLiveActions);
            editButton.disabled = busy;
            const editing = state.liveEditPendingId === mesId && isMessageEditorOpenFor(mesId);
            editButton.classList.toggle('is-editing', editing);
            editButton.setAttribute('aria-pressed', String(editing));
        }
        if (deleteButton) {
            deleteButton.classList.toggle('jt-extra-hidden', !showLiveActions || role !== 'user');
            deleteButton.disabled = busy;
        }
        if (forkButton) {
            forkButton.classList.toggle('jt-extra-hidden', !showLiveActions);
            forkButton.disabled = busy;
        }
        const syncTarget = getLiveMessageSyncTarget(mesId, context);
        bar.dataset.synced = syncTarget.ok ? 'true' : 'false';
        bar.title = syncTarget.ok ? '' : syncTarget.reason;
        activeBars.add(bar);
    }
    for (const bar of document.querySelectorAll('.jt-extra-live-edit-bar')) {
        if (!activeBars.has(bar)) bar.remove();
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
    const targetId = getMesIdFromActionEvent(event);
    if (targetId === null) return;
    const openEditor = document.getElementById('curEditTextarea');
    if (openEditor) {
        if (state.liveEditPendingId === targetId) {
            openEditor.focus();
            return;
        }
        const message = 'Finish or cancel the current SillyTavern edit before using Live Edit.';
        setActionStatus('error', message);
        notify('info', message);
        return;
    }
    const blocked = getLiveMessageBlockedReason(targetId, 'Live Edit');
    if (blocked) {
        setActionStatus('error', blocked);
        notify('info', blocked);
        return;
    }
    const target = getLiveMessageSyncTarget(targetId);
    if (!target.ok) {
        setActionStatus('error', target.reason);
        notify('warning', target.reason);
        return;
    }
    const targetMessage = chat[targetId];
    state.liveEditPendingId = targetId;
    state.liveEditContext = {
        mesId: targetId,
        originalText: target.originalText,
        swipeId: target.swipeId,
        chatId: target.chatId,
        messageId: target.messageId,
        role: target.role,
        hash: target.hash,
        characterKey: target.context.characterKey,
        fileKey: target.context.fileKey,
    };
    let opened = false;
    try {
        await messageEdit(targetId);
        opened = state.liveEditPendingId === targetId
            && chat[targetId] === targetMessage
            && isMessageEditorOpenFor(targetId);
    } catch (error) {
        const message = formatError(error);
        state.liveEditPendingId = null;
        state.liveEditContext = null;
        setActionStatus('error', `Live Edit failed: ${message}`);
        notify('error', `Live Edit failed: ${message}`);
        return;
    }
    if (!opened) {
        if (state.liveEditPendingId === targetId) state.liveEditPendingId = null;
        if (state.liveEditContext?.mesId === targetId) state.liveEditContext = null;
        const message = 'SillyTavern did not open the editor for that message. Try again.';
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

async function syncLiveEditToJaniTavern(text, context = null) {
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
        const result = await requestEdit(editedText, context);
        const mesId = context?.mesId !== undefined && context?.mesId !== null ? Number(context.mesId) : NaN;
        if (Number.isInteger(mesId) && context?.characterKey && context?.fileKey) {
            updateChatSyncEntryAfterEdit(
                mesId,
                context.characterKey,
                context.fileKey,
                result?.messageId ?? context.messageId ?? null,
            );
            scheduleLiveEditRefresh();
        }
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

function getTrailingUserRegenerateBlockedReason(targetId = null) {
    const customUrl = String(oai_settings?.custom_url || '').trim();
    if (oai_settings?.chat_completion_source !== 'custom' || !/^https?:\/\//i.test(customUrl)) {
        return 'Use the Custom (OpenAI-compatible) chat completion with JaniTavern\'s Base URL before using Regenerate.';
    }
    if (!Array.isArray(chat) || chat.length === 0) {
        return 'Open a SillyTavern chat with a user message before using Regenerate.';
    }
    if (isGenerating()) {
        return 'Wait for SillyTavern to finish generating before using Regenerate.';
    }
    if (swipeState !== SWIPE_STATE.NONE) {
        return 'Wait for the current SillyTavern swipe to finish before using Regenerate.';
    }
    if (document.getElementById('curEditTextarea')) {
        return 'Finish the SillyTavern edit before using Regenerate.';
    }
    if (selected_group) {
        return 'Regenerate does not work in group chats.';
    }
    if (state.appSettingsLoaded && state.appSettings && state.appSettings.sendNewChat !== false) {
        return 'Turn off "Start a new JanitorAI chat for every prompt" in JaniTavern settings before using Regenerate.';
    }
    const lastId = chat.length - 1;
    const lastMessage = chat[lastId];
    if (!lastMessage || !lastMessage.is_user) {
        return 'Regenerate only works when the last SillyTavern message is a user message with no reply after it.';
    }
    if (Number.isInteger(targetId) && targetId !== lastId) {
        return 'The SillyTavern chat changed. Try Regenerate on the last user message again.';
    }
    if (!document.querySelector(`#chat .mes[mesid="${lastId}"]`)) {
        return 'Scroll to the last SillyTavern message before using Regenerate.';
    }
    return '';
}

function handleLiveRegenerateClick(event) {
    event?.preventDefault();
    event?.stopPropagation();
    if (state.busy) return;
    const targetId = getMesIdFromActionEvent(event);
    if (targetId === null) return;
    const blocked = getTrailingUserRegenerateBlockedReason(targetId);
    if (blocked) {
        setActionStatus('error', blocked);
        notify('info', blocked);
        return;
    }
    runLiveRegenerate(targetId);
}

async function runLiveRegenerate(targetId) {
    if (state.busy) return;
    const lastId = chat.length - 1;
    const lastMessage = chat[lastId];
    if (targetId !== lastId || !lastMessage?.is_user) return;
    const baselineLength = chat.length;
    setBusy(true);
    setActionStatus('loading', 'Asking JaniTavern to regenerate a reply for the last user message...');
    let armed = false;

    try {
        await requestRegenerate(false);
        armed = true;

        const blocked = getTrailingUserRegenerateBlockedReason(targetId);
        if (blocked || chat.length !== baselineLength || chat[lastId] !== lastMessage) {
            throw new Error(blocked || 'The SillyTavern chat changed while waiting for JaniTavern. Try Regenerate again.');
        }

        await Generate('regenerate');
        if (chat[lastId] !== lastMessage || chat.length <= baselineLength) {
            throw new Error('Regenerate did not add a new reply. Check the JaniTavern Console for errors.');
        }
        const reply = chat[chat.length - 1];
        if (!reply || reply.is_user || reply.is_system) {
            throw new Error('Regenerate did not add a character reply. Check the JaniTavern Console for errors.');
        }
        if (isBlankReplyText(getStMessageText(reply))) {
            throw new Error('Regenerate did not return any text. Check the JaniTavern Console for errors.');
        }
        setActionStatus('ok', 'Regenerate finished. Review the new reply.');
    } catch (error) {
        const message = formatError(error);
        setActionStatus('error', `Regenerate failed: ${message}`);
        notify('error', `Regenerate failed: ${message}`);
    } finally {
        if (armed) await cancelRegenerate();
        setBusy(false);
    }
}

function confirmLiveDelete() {
    return callGenericPopup(
        '<p>Are you sure you want to delete this message?</p>',
        POPUP_TYPE.CONFIRM,
        '',
        {
            okButton: 'Delete',
            cancelButton: 'Cancel',
        },
    ).then((result) => result === true || result === POPUP_RESULT.AFFIRMATIVE);
}

function getLiveMessagePreview(target) {
    return escapeHtml(truncateText(target.originalText, 160) || '(empty message)');
}

async function deleteSillyTavernMessagesFrom(mesId) {
    if (!Array.isArray(chat) || !Number.isInteger(mesId) || mesId < 0 || mesId >= chat.length) {
        throw new Error('The target message is no longer in the SillyTavern chat.');
    }
    const removedCount = chat.length - mesId;
    let guard = removedCount + 8;
    while (chat.length > mesId) {
        if (guard-- <= 0) throw new Error('SillyTavern did not finish removing the matching messages.');
        const targetIndex = chat.length - 1;
        const beforeLength = chat.length;
        await deleteMessage(targetIndex, undefined, false, true);
        if (chat.length >= beforeLength) {
            throw new Error(`SillyTavern did not remove message #${targetIndex + 1}.`);
        }
    }
    if (chat.length !== mesId) {
        throw new Error('SillyTavern did not remove every message from the target onward.');
    }
    await saveChatConditional();
    return removedCount;
}

async function handleLiveDeleteClick(event) {
    event?.preventDefault();
    event?.stopPropagation();
    if (state.busy) return;
    const targetId = getMesIdFromActionEvent(event);
    if (targetId === null) return;
    if (document.getElementById('curEditTextarea')) {
        const message = 'Finish or cancel the current SillyTavern edit before using Live Delete.';
        setActionStatus('error', message);
        notify('info', message);
        return;
    }
    const message = Array.isArray(chat) ? chat[targetId] : null;
    if (getStMessageRole(message) !== 'user') {
        const text = 'Live Delete only works on user messages.';
        setActionStatus('error', text);
        notify('warning', text);
        return;
    }
    const blocked = getLiveMessageBlockedReason(targetId, 'Live Delete');
    if (blocked) {
        setActionStatus('error', blocked);
        notify('info', blocked);
        return;
    }
    const target = getLiveMessageSyncTarget(targetId);
    if (!target.ok) {
        setActionStatus('error', target.reason);
        notify('warning', target.reason);
        return;
    }
    if (state.liveActionInFlight > 0) return;
    state.liveActionInFlight += 1;
    updateLiveEditButton();
    try {
        let confirmed = false;
        try {
            confirmed = await confirmLiveDelete();
        } catch (error) {
            throw new Error(`Could not show the confirmation popup: ${formatError(error)}`);
        }
        if (!confirmed) {
            setActionStatus('', 'Live Delete cancelled.');
            return;
        }
        const freshBlocked = getLiveMessageBlockedReason(targetId, 'Live Delete');
        if (freshBlocked) throw new Error(freshBlocked);
        const fresh = getLiveMessageSyncTarget(targetId);
        if (!fresh.ok
            || fresh.message !== target.message
            || fresh.chatId !== target.chatId
            || fresh.hash !== target.hash
            || fresh.messageId !== target.messageId) {
            throw new Error('The SillyTavern chat changed before Live Delete could run. Try again.');
        }
        setActionStatus('loading', 'Deleting the synced user message and everything after it in JanitorAI and SillyTavern...');
        const body = {
            chatId: target.chatId,
            role: 'user',
            originalText: target.originalText,
        };
        if (target.messageId) body.messageId = target.messageId;
        const result = await requestMessageAction('/jani/delete', body, 'Live Delete', 90000);
        try {
            const removedFromSt = await deleteSillyTavernMessagesFrom(targetId);
            removeMessagesSyncedFrom(targetId);
            const removedFromJanitor = Number.isInteger(result?.removedCount) ? result.removedCount : 0;
            const text = `Deleted the synced user message and everything after it in both chats (${removedFromJanitor} removed from JanitorAI, ${removedFromSt} removed from SillyTavern).`;
            setActionStatus('ok', text);
            notify('success', text);
        } catch (stError) {
            markMessagesUnsyncedFrom(targetId, 'Deleted from JanitorAI by Live Delete.');
            const text = `Deleted the synced user message from JanitorAI, but SillyTavern could not remove the matching messages: ${formatError(stError)}`;
            setActionStatus('error', text);
            notify('error', text);
        }
    } catch (error) {
        const text = `Live Delete failed: ${formatError(error)}`;
        setActionStatus('error', text);
        notify('error', text);
    } finally {
        state.liveActionInFlight = Math.max(0, state.liveActionInFlight - 1);
        updateLiveEditButton();
    }
}

async function handleLiveForkClick(event) {
    event?.preventDefault();
    event?.stopPropagation();
    if (state.busy) return;
    const targetId = getMesIdFromActionEvent(event);
    if (targetId === null) return;
    if (document.getElementById('curEditTextarea')) {
        const message = 'Finish or cancel the current SillyTavern edit before using Live Fork.';
        setActionStatus('error', message);
        notify('info', message);
        return;
    }
    if (selected_group) {
        const text = 'Live Fork does not work in group chats.';
        setActionStatus('error', text);
        notify('warning', text);
        return;
    }
    const message = Array.isArray(chat) ? chat[targetId] : null;
    if (!getStMessageRole(message)) {
        const text = 'Live Fork does not work on system messages.';
        setActionStatus('error', text);
        notify('warning', text);
        return;
    }
    const blocked = getLiveMessageBlockedReason(targetId, 'Live Fork');
    if (blocked) {
        setActionStatus('error', blocked);
        notify('info', blocked);
        return;
    }
    const target = getLiveMessageSyncTarget(targetId);
    if (!target.ok) {
        setActionStatus('error', target.reason);
        notify('warning', target.reason);
        return;
    }
    if (state.liveActionInFlight > 0) return;
    state.liveActionInFlight += 1;
    updateLiveEditButton();
    try {
        const freshBlocked = getLiveMessageBlockedReason(targetId, 'Live Fork');
        if (freshBlocked) throw new Error(freshBlocked);
        const fresh = getLiveMessageSyncTarget(targetId);
        if (!fresh.ok
            || fresh.message !== target.message
            || fresh.chatId !== target.chatId
            || fresh.hash !== target.hash
            || fresh.messageId !== target.messageId
            || fresh.swipeId !== target.swipeId) {
            throw new Error('The SillyTavern chat changed before Live Fork could run. Try Live Fork again.');
        }
        setActionStatus('loading', 'Forking the synced message into a new JanitorAI chat and a SillyTavern branch...');
        const body = {
            chatId: target.chatId,
            role: target.role,
            originalText: target.originalText,
        };
        if (target.messageId) body.messageId = target.messageId;
        const result = await requestMessageAction('/jani/fork', body, 'Live Fork', 90000);
        const newChatId = result?.newChatId ? String(result.newChatId) : '';
        let branchFile = null;
        let branchError = null;
        try {
            const branchSwipeId = Array.isArray(target.message?.swipes)
                && Number.isInteger(target.swipeId)
                ? target.swipeId
                : null;
            branchFile = await branchChat(targetId, { swipeId: branchSwipeId });
        } catch (error) {
            branchError = error;
        }
        if (!branchFile) {
            const reason = branchError ? formatError(branchError) : 'SillyTavern did not create a branch.';
            const text = `Forked the synced message into a new JanitorAI chat${newChatId ? ` (${newChatId})` : ''}, but SillyTavern could not create the branch: ${reason}`;
            setActionStatus('error', text);
            notify('error', text);
            scheduleLiveEditRefresh();
            return;
        }
        const text = `Forked the synced message into a new JanitorAI chat${newChatId ? ` (${newChatId})` : ''} and created a SillyTavern branch (${branchFile}). Run Sync Messages in the new chats before using live message actions there.`;
        setActionStatus('ok', text);
        notify('success', text);
        scheduleLiveEditRefresh();
    } catch (error) {
        const text = `Live Fork failed: ${formatError(error)}`;
        setActionStatus('error', text);
        notify('error', text);
    } finally {
        state.liveActionInFlight = Math.max(0, state.liveActionInFlight - 1);
        updateLiveEditButton();
    }
}

const EMPTY_REPLY_CLEANUP_TYPES = ['normal', 'regenerate', 'swipe', 'continue'];
const EMPTY_REPLY_CLEANUP_DELAY_MS = 140;
const EMPTY_REPLY_CLEANUP_MAX_WAIT_ATTEMPTS = 36000;

function clearEmptyReplyCleanupTimer() {
    if (state.emptyReplyCleanupTimer !== null) {
        window.clearTimeout(state.emptyReplyCleanupTimer);
        state.emptyReplyCleanupTimer = null;
    }
}

function cancelEmptyReplyCleanup() {
    clearEmptyReplyCleanupTimer();
    state.emptyReplyCleanupArmed = false;
    state.emptyReplyCleanupAttempts = 0;
    state.emptyReplyCleanupBaseline = null;
    state.generationType = null;
    state.generationStopped = false;
}

function getCleanupMessageActiveText(message) {
    if (!message || typeof message !== 'object') return '';
    const swipeId = Number(message.swipe_id);
    if (Number.isInteger(swipeId)
        && swipeId >= 0
        && Array.isArray(message.swipes)
        && typeof message.swipes[swipeId] === 'string') {
        return message.swipes[swipeId];
    }
    return getStMessageText(message);
}

function hasMeaningfulMessagePayload(message) {
    if (!message || typeof message !== 'object') return true;
    if (message.extra?.isSmallSys) return true;
    const extra = message.extra && typeof message.extra === 'object' ? message.extra : {};
    if (typeof extra.reasoning === 'string' && extra.reasoning.trim()) return true;
    if (Array.isArray(extra.tool_invocations) && extra.tool_invocations.length > 0) return true;
    if (Array.isArray(extra.swipe_tool_calls) && extra.swipe_tool_calls.length > 0) return true;
    if (Array.isArray(extra.media) && extra.media.length > 0) return true;
    if (Array.isArray(extra.files) && extra.files.length > 0) return true;
    if (extra.inline_image === true || (typeof extra.inline_image === 'string' && extra.inline_image)) return true;
    if (extra.image) return true;
    return false;
}

function isBlankFailedCharacterMessage(message) {
    if (!message || typeof message !== 'object') return false;
    if (message.is_user || message.is_system) return false;
    if (message.extra?.isSmallSys) return false;
    if (!isBlankReplyText(getCleanupMessageActiveText(message))) return false;
    return !hasMeaningfulMessagePayload(message);
}

function scheduleEmptyReplyCleanup(delayMs = EMPTY_REPLY_CLEANUP_DELAY_MS) {
    if (!state.emptyReplyCleanupArmed) return;
    clearEmptyReplyCleanupTimer();
    state.emptyReplyCleanupTimer = window.setTimeout(() => {
        state.emptyReplyCleanupTimer = null;
        state.emptyReplyCleanupChain = state.emptyReplyCleanupChain
            .then(() => runEmptyReplyCleanup())
            .catch((error) => {
                console.warn(`[${extensionName}] Empty reply cleanup failed.`, error);
            });
    }, delayMs);
}

async function runEmptyReplyCleanup() {
    if (!state.emptyReplyCleanupArmed) return;
    const baseline = state.emptyReplyCleanupBaseline;
    if (!baseline) {
        cancelEmptyReplyCleanup();
        return;
    }
    const busy = isGenerating()
        || swipeState !== SWIPE_STATE.NONE
        || document.body.dataset.generating === 'true'
        || state.busy;
    if (busy) {
        if (state.emptyReplyCleanupAttempts >= EMPTY_REPLY_CLEANUP_MAX_WAIT_ATTEMPTS) {
            cancelEmptyReplyCleanup();
            return;
        }
        state.emptyReplyCleanupAttempts += 1;
        scheduleEmptyReplyCleanup();
        return;
    }

    state.emptyReplyCleanupArmed = false;
    state.emptyReplyCleanupBaseline = null;
    state.emptyReplyCleanupAttempts = 0;
    const type = baseline.type;
    if (!Array.isArray(chat) || chat.length === 0) return;
    const victim = chat[chat.length - 1];
    if (!victim || victim.is_user || victim.is_system || victim.extra?.isSmallSys) return;
    if (baseline.context && !isSameCleanupChatContext(baseline.context)) return;

    if (type === 'swipe') {
        const mesId = chat.length - 1;
        if (!baseline.lastMessage || victim !== baseline.lastMessage) return;
        const swipeId = Number(victim.swipe_id);
        const swipes = Array.isArray(victim.swipes) ? victim.swipes : [];
        if (!Number.isInteger(swipeId) || swipeId < 0 || swipeId >= swipes.length) return;
        if (swipeId < baseline.swipeCount) return;
        if (swipes.length <= 1) return;
        if (!isBlankFailedCharacterMessage(victim)) return;
        const swipeText = victim.swipes[swipeId];
        if (!isBlankReplyText(swipeText)) return;
        await deleteSwipe(swipeId, mesId);
        return;
    }

    if (type === 'continue') {
        if (!baseline.lastWasBlank || victim !== baseline.lastMessage) return;
        if (!isBlankFailedCharacterMessage(victim)) return;
        await deleteLastMessage();
        await saveChatConditional();
        return;
    }

    const baselineMessages = Array.isArray(baseline.messages) ? baseline.messages : [];
    if (baselineMessages.includes(victim)) return;
    if (!isBlankFailedCharacterMessage(victim)) return;
    await deleteLastMessage();
    await saveChatConditional();
}

function isSameCleanupChatContext(context) {
    try {
        if (Number(this_chid) !== context.chid) return false;
        if (String(selected_group || '') !== String(context.selectedGroup || '')) return false;
        return true;
    } catch {
        return false;
    }
}

function handleEmptyReplyGenerationStarted(type, _options, dryRun) {
    if (dryRun) return;
    const normalizedType = typeof type === 'string' && type ? type : 'normal';
    if (!EMPTY_REPLY_CLEANUP_TYPES.includes(normalizedType)) return;
    clearEmptyReplyCleanupTimer();
    state.emptyReplyCleanupArmed = false;
    state.emptyReplyCleanupBaseline = null;
    state.emptyReplyCleanupAttempts = 0;
    state.generationType = normalizedType;
    state.generationStopped = false;
    if (!isJaniTavernEndpoint() || selected_group) return;
    const messages = Array.isArray(chat) ? chat.slice() : [];
    const lastMessage = messages.length > 0 ? messages[messages.length - 1] : null;
    state.emptyReplyCleanupBaseline = {
        type: normalizedType,
        chid: Number(this_chid),
        selectedGroup: selected_group || '',
        context: {
            chid: Number(this_chid),
            selectedGroup: selected_group || '',
        },
        messages,
        lastMessage,
        swipeCount: Array.isArray(lastMessage?.swipes) ? lastMessage.swipes.length : 0,
        lastWasBlank: lastMessage ? isBlankReplyText(getCleanupMessageActiveText(lastMessage)) : false,
    };
    state.emptyReplyCleanupArmed = true;
}

function handleEmptyReplyGenerationEnded() {
    if (state.generationStopped) state.generationStopped = false;
    scheduleEmptyReplyCleanup();
}

function bindEmptyReplyCleanupEvents() {
    eventSource.on(event_types.GENERATION_STARTED, handleEmptyReplyGenerationStarted);
    eventSource.on(event_types.GENERATION_ENDED, handleEmptyReplyGenerationEnded);
    eventSource.on(event_types.GENERATION_STOPPED, () => {
        state.generationStopped = true;
        scheduleEmptyReplyCleanup();
    });
    for (const name of [event_types.MESSAGE_RECEIVED, event_types.CHARACTER_MESSAGE_RENDERED]) {
        if (!name) continue;
        eventSource.on(name, () => scheduleEmptyReplyCleanup());
    }
    eventSource.on(event_types.CHAT_CHANGED, () => cancelEmptyReplyCleanup());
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
        const context = state.liveEditContext && Number(state.liveEditContext.mesId) === id
            ? state.liveEditContext
            : null;
        state.liveEditPendingId = null;
        state.liveEditContext = null;
        const editedText = typeof chat[id]?.mes === 'string' ? chat[id].mes : '';
        scheduleLiveEditRefresh();
        window.setTimeout(() => {
            syncLiveEditToJaniTavern(editedText, context);
        }, 0);
    });

    eventSource.on(event_types.MESSAGE_UPDATED, (messageId) => {
        const id = Number(messageId);
        if (state.liveEditPendingId === null || Number(state.liveEditPendingId) !== id) return;
        if (!document.getElementById('curEditTextarea')) {
            state.liveEditPendingId = null;
            state.liveEditContext = null;
            setActionStatus('', 'Live Edit cancelled.');
            scheduleLiveEditRefresh();
        }
    });

    eventSource.on(event_types.CHAT_CHANGED, () => {
        if (state.liveEditPendingId !== null) {
            state.liveEditPendingId = null;
            state.liveEditContext = null;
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

function clearAutoSyncTimer(kind) {
    const timer = state.autoSync.timers[kind];
    if (timer === null || timer === undefined) return;
    window.clearTimeout(timer);
    state.autoSync.timers[kind] = null;
}

function clearAutoReplyMessageSyncTimer() {
    clearAutoSyncTimer('reply');
}

function scheduleAutoSync(kind) {
    clearAutoSyncTimer(kind);
    const auto = getAutoSyncSettings();
    let enabled = false;
    let minutes = 1;
    let task = null;
    if (kind === 'character') {
        enabled = auto.characterSync;
        minutes = auto.characterMinutes;
        task = runAutoCharacterSync;
    } else if (kind === 'chat') {
        enabled = auto.chatSync;
        minutes = auto.chatMinutes;
        task = runAutoChatSync;
    } else if (kind === 'messages') {
        enabled = auto.messagesSync && auto.messagesInterval;
        minutes = auto.messagesMinutes;
        task = () => runAutoMessageSync('interval');
    } else {
        return;
    }
    if (!enabled || typeof task !== 'function') return;
    const delayMs = clampAutoSyncMinutes(minutes, 1) * 60000;
    state.autoSync.timers[kind] = window.setTimeout(async () => {
        state.autoSync.timers[kind] = null;
        try {
            await task();
        } catch (error) {
            console.warn(`[${extensionName}] Automatic ${kind} sync failed:`, error);
        } finally {
            scheduleAutoSync(kind);
        }
    }, delayMs);
}

function configureAutoSyncTimers() {
    scheduleAutoSync('character');
    scheduleAutoSync('chat');
    scheduleAutoSync('messages');
    const auto = getAutoSyncSettings();
    if (!auto.messagesSync || !auto.messagesAfterReply) clearAutoReplyMessageSyncTimer();
}

async function runAutoCharacterSync() {
    const auto = getAutoSyncSettings();
    if (!auto.characterSync) return;
    if (state.characterScan.status === 'scanning' || state.characterScan.importing) return;
    const mode = auto.characterScanMode === 'quick' ? 'quick' : 'full';
    setAutoSyncStatus('loading', `Auto Character Sync started (${mode === 'quick' ? 'Quick' : 'Full'} scan).`);
    const result = await handleSyncCharactersClick(mode, { auto: true });
    if (result?.skipped) {
        setAutoSyncStatus('', 'Auto Character Sync skipped because another scan is running.');
        return;
    }
    if (result?.ok) {
        const data = result.result || {};
        const failed = Number(data.failed) || 0;
        const skipped = Number(data.skipped) || 0;
        const parts = [
            `found ${Number(data.found) || 0}`,
            `read ${Number(data.read) || 0}`,
            `could not read ${failed}`,
        ];
        if (skipped > 0) parts.push(`skipped ${skipped}`);
        setAutoSyncStatus(failed > 0 ? 'warning' : 'ok', `Auto Character Sync finished: ${parts.join(', ')}.`);
        return;
    }
    if (result?.error) {
        setAutoSyncStatus('error', `Auto Character Sync failed: ${result.error}`);
    }
}

async function runAutoChatSync() {
    const auto = getAutoSyncSettings();
    if (!auto.chatSync) return;
    if (state.chatSync.busy) return;
    if (selected_group || state.busy || isGenerating() || state.liveActionInFlight > 0) return;
    const context = getCurrentStChatContext();
    if (!context) return;
    if (!findKnownJanitorCharacterIdForContext(context)) return;
    setAutoSyncStatus('loading', 'Auto Chat Sync started.');
    const result = await handleSyncChatsClick({ auto: true });
    if (result?.skipped) return;
    if (result?.ok) {
        const tone = state.chatSync.statusTone === 'error' ? 'error' : (state.chatSync.statusTone || 'ok');
        setAutoSyncStatus(tone, `Auto Chat Sync: ${state.chatSync.statusText}`);
        return;
    }
    if (result?.error) {
        setAutoSyncStatus('error', `Auto Chat Sync failed: ${result.error}`);
    }
}

async function runAutoMessageSync(reason = 'interval') {
    const auto = getAutoSyncSettings();
    if (!auto.messagesSync) return;
    if (reason === 'interval' && !auto.messagesInterval) return;
    if (reason === 'reply' && !auto.messagesAfterReply) return;
    if (state.chatSync.busy) return;
    if (selected_group || state.busy || isGenerating() || state.liveActionInFlight > 0) return;
    const context = getCurrentStChatContext();
    if (!context || !Array.isArray(chat) || chat.length === 0) return;
    if (reason === 'reply') {
        const lastMessage = chat[chat.length - 1];
        if (getStMessageRole(lastMessage) !== 'assistant') return;
        if (isBlankReplyText(getStMessageText(lastMessage))) return;
    }
    const label = reason === 'reply' ? 'after reply' : reason === 'interval' ? 'interval' : 'auto';
    const result = await handleSyncMessagesClick({ auto: true });
    if (result?.skipped) return;
    if (result?.ok) {
        const stats = result.stats || {};
        const total = Number(stats.total) || 0;
        const synced = Number(stats.synced) || 0;
        const failed = Number(stats.failed) || 0;
        const failedText = failed > 0 ? `, ${failed} failed` : '';
        setAutoSyncStatus(
            failed > 0 ? 'warning' : 'ok',
            `Auto Messages Sync (${label}): ${synced} of ${total} message${total === 1 ? '' : 's'} matched${failedText}.`,
        );
        return;
    }
    if (result?.error) {
        setAutoSyncStatus('error', `Auto Messages Sync failed: ${result.error}`);
    }
}

function scheduleAutoReplyMessageSync() {
    const auto = getAutoSyncSettings();
    if (!auto.messagesSync || !auto.messagesAfterReply) return;
    clearAutoReplyMessageSyncTimer();
    const context = getCurrentStChatContext();
    if (!context) return;
    const identity = `${context.characterKey}::${context.fileKey}`;
    state.autoSync.timers.reply = window.setTimeout(async () => {
        state.autoSync.timers.reply = null;
        const current = getAutoSyncSettings();
        if (!current.messagesSync || !current.messagesAfterReply) return;
        const latest = getCurrentStChatContext();
        if (!latest || `${latest.characterKey}::${latest.fileKey}` !== identity) return;
        try {
            await runAutoMessageSync('reply');
        } catch (error) {
            console.warn(`[${extensionName}] Automatic reply message sync failed:`, error);
        }
    }, AUTO_REPLY_SYNC_DELAY_MS);
}

function getStChatIdentity(context = getCurrentStChatContext()) {
    if (!context) return null;
    return { characterKey: context.characterKey, fileKey: context.fileKey };
}

function suppressAutoChatSwitch(durationMs = 1600) {
    state.autoSync.suppressSwitchUntil = Date.now() + durationMs;
}

function handleStChatChangedForAutoSync() {
    clearAutoReplyMessageSyncTimer();
    const identity = getStChatIdentity();
    const previous = state.autoSync.lastChatIdentity;
    state.autoSync.lastChatIdentity = identity;
    if (Date.now() < state.autoSync.suppressSwitchUntil) return;
    if (!identity || !previous) return;
    if (previous.characterKey !== identity.characterKey) return;
    if (previous.fileKey === identity.fileKey) return;
    if (!getAutoSyncSettings().openLinkedChat) return;
    state.autoSync.pendingChatSwitch = identity;
    if (state.autoSync.chatSwitchTimer !== null) {
        window.clearTimeout(state.autoSync.chatSwitchTimer);
    }
    state.autoSync.chatSwitchTimer = window.setTimeout(() => {
        state.autoSync.chatSwitchTimer = null;
        processPendingAutoChatSwitch().catch((error) => {
            console.warn(`[${extensionName}] Automatic chat switch failed:`, error);
        });
    }, AUTO_CHAT_SWITCH_DELAY_MS);
}

async function processPendingAutoChatSwitch() {
    if (state.autoSync.switchingChat) return;
    state.autoSync.switchingChat = true;
    try {
        while (state.autoSync.pendingChatSwitch) {
            const target = state.autoSync.pendingChatSwitch;
            state.autoSync.pendingChatSwitch = null;
            if (!getAutoSyncSettings().openLinkedChat) continue;
            const context = getCurrentStChatContext();
            if (!context || context.characterKey !== target.characterKey || context.fileKey !== target.fileKey) continue;
            await performAutoChatSwitch(context);
        }
    } finally {
        state.autoSync.switchingChat = false;
    }
}

async function performAutoChatSwitch(context) {
    if (!context) return;
    if (selected_group || state.busy || isGenerating() || state.liveActionInFlight > 0) return;
    const record = getChatSyncRecord(context.characterKey, context.fileKey);
    const chatId = record?.janitorChatId ? String(record.janitorChatId) : '';
    if (!chatId) return;
    const characterId = record?.janitorCharacterId
        ? String(record.janitorCharacterId)
        : findKnownJanitorCharacterIdForContext(context);
    if (!characterId) return;
    try {
        const result = await requestMessageAction('/jani/open-chat', {
            characterId,
            characterName: record?.janitorCharacterName || context.name || '',
            chatId,
        }, 'Auto switch chat', 60000);
        const opened = result?.chatId ? String(result.chatId) : chatId;
        setAutoSyncStatus('ok', `Opened linked JanitorAI chat ${opened} for ${context.name || 'the selected character'}.`);
    } catch (error) {
        setAutoSyncStatus('error', `Could not open linked JanitorAI chat ${chatId}: ${formatError(error)}`);
        console.warn(`[${extensionName}] Could not auto-switch the JanitorAI chat:`, error);
    }
}

function bindAutoSyncEvents() {
    state.autoSync.lastChatIdentity = getStChatIdentity();
    if (event_types.CHAT_CHANGED) {
        eventSource.on(event_types.CHAT_CHANGED, () => handleStChatChangedForAutoSync());
    }
    if (event_types.CHARACTER_MESSAGE_RENDERED) {
        eventSource.on(event_types.CHARACTER_MESSAGE_RENDERED, (_messageId, type) => {
            if (type === 'first_message' || type === 'impersonate') return;
            scheduleAutoReplyMessageSync();
        });
    }
}

jQuery(async () => {
    loadSettings();
    const storedSettings = getStoredSettings();
    applySyncedCharacters(storedSettings.syncedCharacters, {
        updatedAt: storedSettings.syncedCacheUpdatedAt,
        persist: false,
    });
    startSyncMarkerObserver();
    bindSyncMarkerEvents();
    try {
        await ensureSettingsPanel();
    } catch (error) {
        console.error(`[${extensionName}] Could not render the settings panel:`, error);
    }
    ensureActionRow();
    bindSillyTavernSettingEvents();
    bindLiveEditEvents();
    bindEmptyReplyCleanupEvents();
    bindPersonaSyncEvents();
    bindAutoSyncEvents();
    reconcilePersonaSyncLinks();
    applyGenerationSettingsToSt();
    renderSettingsUI();
    configureAutoSyncTimers();
    updateButtonVisibility();
    syncToJaniTavern();
    loadAppSettings();
    refreshCharacterCacheFromJaniTavern();
    schedulePersonaSync('startup', 700);
});
