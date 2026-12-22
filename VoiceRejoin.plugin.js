/**
 * @name VoiceRejoin
 * @author Buffy
 * @description Remembers your last voice channel, rejoins it after Discord restarts or crashes, and fixes a stuck "Reconnect" banner by forcing a real reconnect.
 * @version 1.6.0
 */

const PLUGIN_NAME = "VoiceRejoin";
const DATA_KEY = "lastVoice";
const SETTINGS_KEY = "settings";

const DEFAULT_SETTINGS = {
    rejoinWindowMin: 10,     // rejoin only if you were in voice not longer than this
    startDelayMs: 300,       // wait after Discord start before first check
    retryDelayMs: 2000,      // pause between join attempts
    maxAttempts: 5,          // max join attempts at startup
    pollMs: 500,             // how often to check voice and RTC state
    stuckBadMs: 1500,        // "disconnected / no route" for this long = stuck
    stuckPendingMs: 7000,    // "connecting" for this long = stuck
    leaveWaitMs: 400,        // pause between leave and join
    forceCheckMs: 7000,      // how long one forced reconnect may take
    forceCooldownMs: 4000,   // minimum pause between forced reconnect attempts
    maxForceAttempts: 4,     // attempts per incident
    refreshMs: 15000         // keep saved time fresh while in voice
};

const LIMITS = {
    rejoinWindowMin: [1, 120],
    startDelayMs: [100, 10000],
    retryDelayMs: [500, 30000],
    maxAttempts: [1, 20],
    pollMs: [250, 5000],
    stuckBadMs: [500, 30000],
    stuckPendingMs: [1000, 120000],
    leaveWaitMs: [100, 5000],
    forceCheckMs: [2000, 120000],
    forceCooldownMs: [1000, 120000],
    maxForceAttempts: [1, 10],
    refreshMs: [3000, 300000]
};

const PENDING_STATES = ["AWAITING_ENDPOINT", "AUTHENTICATING", "CONNECTING", "RTC_CONNECTING", "ICE_CHECKING", "DTLS_CONNECTING"];
const CONFIRM_DELAY_MS = 1200;   // how soon to check the result of selectVoiceChannel
const CONFIRM_RETRY_MS = 600;

module.exports = class VoiceRejoin {
    constructor(meta) {
        this.meta = meta || {};
        this.store = null;
        this.rtc = null;
        this.actions = null;
        this.dispatcher = null;
        this.listener = null;
        this.refreshTimer = null;
        this.manualLeave = false;
        this.stopped = false;
        this.rejoining = false;
        this.saved = null;
        this.settings = Object.assign({}, DEFAULT_SETTINGS);
        // watchdog state
        this.stuckSince = null;
        this.forceActive = false;
        this.forceCount = 0;
        this.lastForce = 0;
        this.forceTimer = null;
        this._rtcLogged = false;
    }

    log(msg) {
        try {
            if (window.BdApi && BdApi.Logger && BdApi.Logger.info) BdApi.Logger.info(PLUGIN_NAME, msg);
            else console.log(`[${PLUGIN_NAME}] ${msg}`);
        } catch (e) { /* ignore */ }
    }

    err(msg, error) {
        try {
            if (window.BdApi && BdApi.Logger && BdApi.Logger.error) BdApi.Logger.error(PLUGIN_NAME, msg, error);
            else console.error(`[${PLUGIN_NAME}] ${msg}`, error);
        } catch (e) { /* ignore */ }
    }

    // ---------- settings ----------

    clamp(key, value) {
        const lim = LIMITS[key] || [0, Number.MAX_SAFE_INTEGER];
        let v = Number(value);
        if (!isFinite(v)) v = DEFAULT_SETTINGS[key];
        v = Math.round(v);
        return Math.min(lim[1], Math.max(lim[0], v));
    }

    loadSettings() {
        const out = Object.assign({}, DEFAULT_SETTINGS);
        try {
            const saved = BdApi.Data.load(PLUGIN_NAME, SETTINGS_KEY);
            if (saved && typeof saved === "object") {
                for (const key of Object.keys(DEFAULT_SETTINGS)) {
                    if (typeof saved[key] === "number" && isFinite(saved[key])) out[key] = this.clamp(key, saved[key]);
                }
            }
        } catch (e) { this.err("Settings load failed", e); }
        return out;
    }

    saveSettings() {
        try { BdApi.Data.save(PLUGIN_NAME, SETTINGS_KEY, this.settings); }
        catch (e) { this.err("Settings save failed", e); }
    }

    restartPolling() {
        try { if (this.refreshTimer) clearInterval(this.refreshTimer); } catch (e) { /* ignore */ }
        this.refreshTimer = setInterval(() => this.poll(), this.settings.pollMs);
    }

    settingsPanel() {
        const num = (id, name, note, step) => ({
            type: "number",
            id,
            name,
            note,
            value: this.settings[id],
            min: LIMITS[id][0],
            max: LIMITS[id][1],
            step: step || 1
        });

        return BdApi.UI.buildSettingsPanel({
            settings: [
                {
                    type: "category",
                    id: "reconnect",
                    name: "Возврат в канал после краша",
                    collapsible: false,
                    shown: true,
                    settings: [
                        num("rejoinWindowMin", "Окно возврата, минут", "Плагин возвращает в канал, только если вы были в нём не больше этого времени назад.", 1),
                        num("startDelayMs", "Задержка после старта, мс", "Сколько ждать после загрузки плагина перед первой проверкой канала.", 100),
                        num("retryDelayMs", "Пауза между попытками входа, мс", "Если зайти в канал не удалось.", 100),
                        num("maxAttempts", "Максимум попыток входа", "Сколько раз пробовать войти в канал при запуске.", 1)
                    ]
                },
                {
                    type: "category",
                    id: "watchdog",
                    name: "Сторож соединения (баннер «Переподключиться»)",
                    collapsible: false,
                    shown: true,
                    settings: [
                        num("stuckBadMs", "Порог зависания, мс", "Сколько миллисекунд соединение должно быть мертво, чтобы плагин перезашёл в канал. 1500 мс = 1,5 секунды.", 100),
                        num("stuckPendingMs", "Порог зависания при «соединении», мс", "Если Discord завис в состоянии «соединяется».", 500),
                        num("leaveWaitMs", "Пауза между выходом и входом, мс", "Задержка перед повторным входом после выхода из канала.", 50),
                        num("forceCooldownMs", "Пауза между попытками перезахода, мс", "Минимальное время между принудительными перезаходами.", 500),
                        num("maxForceAttempts", "Максимум попыток перезахода", "Сколько раз перезаходить за один сбой соединения.", 1),
                        num("forceCheckMs", "Ожидание после перезахода, мс", "Через сколько считать попытку перезахода завершённой, если связи всё ещё нет.", 500)
                    ]
                },
                {
                    type: "category",
                    id: "other",
                    name: "Прочее",
                    collapsible: true,
                    shown: false,
                    settings: [
                        num("pollMs", "Частота проверки, мс", "Как часто плагин проверяет голос и соединение. Изменение применяется сразу.", 250),
                        num("refreshMs", "Обновление записи канала, мс", "Как часто обновляется время, пока вы в голосе.", 1000)
                    ]
                }
            ],
            onChange: (categoryId, id, value) => {
                try {
                    if (!(id in DEFAULT_SETTINGS)) return;
                    this.settings[id] = this.clamp(id, value);
                    this.saveSettings();
                    if (id === "pollMs") this.restartPolling();
                    this.log(`Setting changed: ${id} = ${this.settings[id]}`);
                } catch (e) { this.err("Settings change failed", e); }
            }
        });
    }

    // ---------- data ----------

    loadSaved() {
        try {
            const data = BdApi.Data.load(PLUGIN_NAME, DATA_KEY);
            if (data && typeof data === "object" && data.channelId) return data;
        } catch (e) { this.err("Data.load failed", e); }
        return null;
    }

    saveSaved(obj) {
        this.saved = obj;
        try { BdApi.Data.save(PLUGIN_NAME, DATA_KEY, obj); }
        catch (e) { this.err("Data.save failed", e); }
    }

    clearSaved() {
        this.saved = null;
        try { BdApi.Data.save(PLUGIN_NAME, DATA_KEY, null); }
        catch (e) { this.err("Data.clear failed", e); }
    }

    // ---------- Discord modules ----------

    ensureModules() {
        try {
            if (!this.store) {
                this.store = BdApi.Webpack.getModule(m => m && typeof m.getVoiceStateForUser === "function" && typeof m.getVoiceStates === "function")
                    || BdApi.Webpack.getStore?.("VoiceStateStore") || null;
            }
            if (!this.rtc) {
                try { this.rtc = BdApi.Webpack.getStore?.("RTCConnectionStore") || null; } catch (e) { this.rtc = null; }
                if (!this.rtc) {
                    this.rtc = BdApi.Webpack.getModule(m => m && typeof m.isConnected === "function" && typeof m.isDisconnected === "function" && typeof m.getState === "function")
                        || null;
                }
            }
            if (!this.actions) {
                this.actions = BdApi.Webpack.getModule(m => m && typeof m.selectVoiceChannel === "function" && typeof m.disconnect === "function");
            }
            if (!this.dispatcher) {
                this.dispatcher = BdApi.Webpack.getModule(m => m && typeof m.dispatch === "function" && typeof m.subscribe === "function" && typeof m.unsubscribe === "function")
                    || BdApi.Webpack.getModule(m => m && m.default && typeof m.default.dispatch === "function" && typeof m.default.subscribe === "function")?.default || null;
            }
        } catch (e) { this.err("Module lookup failed", e); }
    }

    getMyId() {
        try {
            const userStore = BdApi.Webpack.getModule(m => m && typeof m.getCurrentUser === "function" && typeof m.getUser === "function");
            const u = userStore && userStore.getCurrentUser ? userStore.getCurrentUser() : null;
            if (u && u.id) return u.id;
        } catch (e) { /* ignore */ }
        try {
            const userStore = BdApi.Webpack.getStore?.("UserStore");
            const u = userStore && userStore.getCurrentUser ? userStore.getCurrentUser() : null;
            if (u && u.id) return u.id;
        } catch (e) { /* ignore */ }
        return null;
    }

    getMyVoiceState() {
        if (!this.store) return null;
        try {
            const id = this.getMyId();
            if (id && typeof this.store.getVoiceStateForUser === "function") {
                const st = this.store.getVoiceStateForUser(id);
                if (st) return st;
            }
            if (id && typeof this.store.getVoiceStates === "function") {
                const all = this.store.getVoiceStates();
                if (all && all[id]) return all[id];
            }
        } catch (e) { /* ignore */ }
        return null;
    }

    getRtcInfo() {
        if (!this.rtc) return null;
        try {
            const state = typeof this.rtc.getState === "function" ? this.rtc.getState() : undefined;
            let connected = false;
            try { connected = typeof this.rtc.isConnected === "function" ? !!this.rtc.isConnected() : false; } catch (e) { /* ignore */ }
            if (state === "RTC_CONNECTED") connected = true;
            let timeout = false;
            try { timeout = typeof this.rtc.didReconnectTimeOut === "function" ? !!this.rtc.didReconnectTimeOut() : false; } catch (e) { /* ignore */ }
            return { state: state === undefined ? null : state, connected, timeout };
        } catch (e) {
            this.err("RTC state read failed", e);
            return null;
        }
    }

    channelExists(channelId) {
        try {
            const channelStore = BdApi.Webpack.getModule(m => m && typeof m.getChannel === "function" && typeof m.getDMFromUserId === "function");
            if (!channelStore) return true; // cannot check, let Discord decide
            return !!channelStore.getChannel(channelId);
        } catch (e) { return true; }
    }

    patchActions() {
        if (!this.actions) return;
        try {
            BdApi.Patcher.before(PLUGIN_NAME, this.actions, "disconnect", () => {
                // user left on purpose: do not rejoin after restart
                this.manualLeave = true;
                setTimeout(() => { this.manualLeave = false; }, 5000);
            });
        } catch (e) { this.err("Patcher failed", e); }
    }

    subscribeDispatcher() {
        if (!this.dispatcher || this.listener) return;
        this.listener = (payload) => {
            try {
                if (!payload || payload.type !== "VOICE_STATE_UPDATES") return;
                this.onVoiceUpdate();
            } catch (e) { this.err("VOICE_STATE_UPDATES handler failed", e); }
        };
        try {
            this.dispatcher.subscribe("VOICE_STATE_UPDATES", this.listener);
        } catch (e) { this.err("Dispatcher.subscribe failed", e); }
    }

    onVoiceUpdate() {
        if (this.stopped || this.rejoining) return;
        const st = this.getMyVoiceState();
        if (!st) return;
        if (st.channelId) {
            this.manualLeave = false;
            this.saveSaved({ channelId: st.channelId, guildId: st.guildId ?? null, ts: Date.now() });
        } else if (this.manualLeave) {
            this.clearSaved();
            this.manualLeave = false;
        }
    }

    // ---------- reconnect logic ----------

    callSelect(channelId, guildId) {
        let called = false;
        try {
            this.actions.selectVoiceChannel(channelId, guildId ?? undefined);
            called = true;
        } catch (e1) {
            try {
                this.actions.selectVoiceChannel({ channelId, guildId: guildId ?? undefined });
                called = true;
            } catch (e2) { this.err("selectVoiceChannel failed", e2); }
        }
        return called;
    }

    forceReconnect(channelId, guildId, info) {
        this.forceCount++;
        this.lastForce = Date.now();
        this.forceActive = true;
        this.stuckSince = null;
        this.log(`Voice connection is stuck (state=${info.state || "unknown"}, timeout=${info.timeout}); forcing reconnect, attempt ${this.forceCount}/${this.settings.maxForceAttempts}...`);

        // leave the channel, then join it again
        try { this.actions.selectVoiceChannel(null, null); }
        catch (e) { try { this.actions.selectVoiceChannel(null); } catch (e2) { this.err("Leave failed", e2); } }

        setTimeout(() => {
            if (this.stopped) return;
            this.log(`Rejoining channel ${channelId}...`);
            this.callSelect(channelId, guildId);
        }, this.settings.leaveWaitMs);

        if (this.forceTimer) clearTimeout(this.forceTimer);
        this.forceTimer = setTimeout(() => {
            this.forceTimer = null;
            if (this.stopped) return;
            if (this.forceActive) {
                this.forceActive = false;
                this.log("Forced reconnect attempt is over; connection is still not healthy.");
            }
        }, this.settings.forceCheckMs);
    }

    watchdog(channelId, guildId) {
        const info = this.getRtcInfo();
        if (!info) return;

        if (!this._rtcLogged) {
            this._rtcLogged = true;
            this.log(`RTC state: ${info.state}, connected=${info.connected}, timeout=${info.timeout}`);
        }

        if (info.connected) {
            if (this.forceActive || this.forceCount || this.stuckSince) {
                this.log("Voice connection is healthy.");
            }
            this.stuckSince = null;
            this.forceActive = false;
            this.forceCount = 0;
            if (this.forceTimer) { clearTimeout(this.forceTimer); this.forceTimer = null; }
            return;
        }

        if (this.forceActive) return; // our reconnect is in progress

        const now = Date.now();
        if (!this.stuckSince) {
            this.stuckSince = now;
            this.stuckState = info.state || "unknown";
            return;
        }

        const pending = PENDING_STATES.includes(info.state);
        const limit = (pending && !info.timeout) ? this.settings.stuckPendingMs : this.settings.stuckBadMs;
        if (now - this.stuckSince < limit) return;
        if (this.forceCount >= this.settings.maxForceAttempts) return;
        if (now - this.lastForce < this.settings.forceCooldownMs) return;

        this.forceReconnect(channelId, guildId, info);
    }

    poll() {
        if (this.stopped || this.rejoining) return;
        try {
            this.ensureModules();
            if (this.dispatcher && !this.listener) this.subscribeDispatcher();
            const st = this.getMyVoiceState();
            if (st && st.channelId) {
                // in a voice channel: remember it, refresh time once every refreshMs
                this.manualLeave = false;
                const channelId = st.channelId;
                const guildId = st.guildId ?? null;
                const changed = !this.saved || this.saved.channelId !== channelId || (this.saved.guildId ?? null) !== guildId;
                const stale = !this.saved || !this.saved.ts || Date.now() - this.saved.ts >= this.settings.refreshMs;
                if (changed || stale) this.saveSaved({ channelId, guildId, ts: Date.now() });
                // check whether the real voice connection is alive
                this.watchdog(channelId, guildId);
            } else {
                // not in voice according to Discord
                this.stuckSince = null;
                if (this.manualLeave) {
                    this.clearSaved();
                    this.manualLeave = false;
                }
                if (!this.forceActive && this.forceCount) this.forceCount = 0;
            }
        } catch (e) { this.err("Poll failed", e); }
    }

    scheduleStartupRejoin() {
        let saved = this.saved || this.loadSaved();
        if (!saved || !saved.channelId) {
            this.log("No saved voice channel; nothing to rejoin.");
            return;
        }
        const windowMs = this.settings.rejoinWindowMin * 60 * 1000;
        if (!saved.ts || Date.now() - saved.ts > windowMs) {
            this.log("Saved voice channel is too old; clearing.");
            this.clearSaved();
            return;
        }

        this.log(`Checking voice channel ${saved.channelId} (guild ${saved.guildId || "DM"})...`);
        this.rejoining = true;
        let attempts = 0;

        const attempt = () => {
            if (this.stopped) { this.rejoining = false; return; }
            try {
                this.ensureModules();
                if (!this.actions || !this.store) {
                    if (++attempts < this.settings.maxAttempts * 2) { setTimeout(attempt, 2000); return; }
                    this.log("Voice modules not found; giving up.");
                    this.rejoining = false;
                    return;
                }

                const st = this.getMyVoiceState();
                if (st && st.channelId) {
                    this.rejoining = false;
                    if (st.channelId !== saved.channelId) {
                        this.saveSaved({ channelId: st.channelId, guildId: st.guildId ?? null, ts: Date.now() });
                        this.log("Already in another voice channel; saved it instead.");
                    } else {
                        const info = this.getRtcInfo();
                        if (info && !info.connected && !PENDING_STATES.includes(info.state)) {
                            // Discord shows the channel, but the real connection is already dead: reconnect right away
                            this.log(`Connection is down at startup (state=${info.state || "unknown"}, timeout=${info.timeout}); reconnecting right away...`);
                            this.rejoining = false;
                            this.forceCount = 0;
                            this.lastForce = 0;
                            this.forceReconnect(st.channelId, st.guildId ?? null, info);
                            return;
                        }
                        this.log("Voice status already shows the channel; watchdog will check the real connection.");
                    }
                    return;
                }

                if (!this.channelExists(saved.channelId)) {
                    this.log("Saved channel no longer exists; clearing.");
                    this.clearSaved();
                    this.rejoining = false;
                    return;
                }

                attempts++;
                this.log(`Rejoin attempt ${attempts} (channel ${saved.channelId})...`);
                const called = this.callSelect(saved.channelId, saved.guildId);

                setTimeout(() => {
                    if (this.stopped) { this.rejoining = false; return; }
                    const now = this.getMyVoiceState();
                    if (now && now.channelId === saved.channelId) {
                        this.log("Rejoined voice channel successfully.");
                        this.saveSaved({ channelId: saved.channelId, guildId: saved.guildId ?? null, ts: Date.now() });
                        this.rejoining = false;
                    } else if (attempts < this.settings.maxAttempts) {
                        setTimeout(attempt, this.settings.retryDelayMs);
                    } else {
                        this.log("Could not rejoin after all attempts.");
                        this.rejoining = false;
                    }
                }, called ? CONFIRM_DELAY_MS : CONFIRM_RETRY_MS);
            } catch (e) {
                this.err("Rejoin attempt failed", e);
                this.rejoining = false;
            }
        };

        setTimeout(attempt, this.settings.startDelayMs);
    }

    start() {
        this.stopped = false;
        this.settings = this.loadSettings();
        this.saved = this.loadSaved();
        this.ensureModules();
        this.patchActions();
        this.subscribeDispatcher();
        // if plugin reloaded while in voice, remember current channel
        this.poll();
        if (this.dispatcher && !this.listener) this.subscribeDispatcher();
        this.restartPolling();
        this.scheduleStartupRejoin();
        this.log(`Started. modules: store=${!!this.store} rtc=${!!this.rtc} actions=${!!this.actions} dispatcher=${!!this.dispatcher} myId=${!!this.getMyId()}`);
        this.log(`Settings: startDelay=${this.settings.startDelayMs}ms poll=${this.settings.pollMs}ms stuckBad=${this.settings.stuckBadMs}ms stuckPending=${this.settings.stuckPendingMs}ms`);
    }

    stop() {
        this.stopped = true;
        this.rejoining = false;
        try { if (this.refreshTimer) clearInterval(this.refreshTimer); } catch (e) { /* ignore */ }
        try { if (this.forceTimer) clearTimeout(this.forceTimer); } catch (e) { /* ignore */ }
        this.refreshTimer = null;
        this.forceTimer = null;
        try {
            if (this.dispatcher && this.listener) this.dispatcher.unsubscribe("VOICE_STATE_UPDATES", this.listener);
        } catch (e) { /* ignore */ }
        this.listener = null;
        try { BdApi.Patcher.unpatchAll(PLUGIN_NAME); } catch (e) { /* ignore */ }
        this.log("Stopped.");
    }

    getSettingsPanel() {
        return this.settingsPanel();
    }
};
