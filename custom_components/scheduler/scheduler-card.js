/**
 * @typedef {{title?: string, entry_id?: string}} CardConfig
 * @typedef {"upcoming" | "pending" | "confirmed" | "overridden" | "unresolved"} ActionStatus
 * @typedef {{calendar_id: string, target: string, entity_id: string | null,
 * name: string, start: string, end: string, state: "on" | "off",
 * current_state: string | null, end_control: boolean, status: ActionStatus}} ScheduledAction
 * @typedef {{calendar_id: string, entity_id: string, name: string, path: string[],
 * at: string | null, state: "on" | "off" | null, current_state: string | null,
 * carried_in: boolean, until: string | null}} TimelineChange
 * @typedef {TimelineChange & {entryId: string, entryTitle: string}} DisplayChange
 * @typedef {{entity_id: string, available: boolean, error: string | null}} CalendarStatus
 * @typedef {{entry_id: string, title: string, actions: ScheduledAction[],
 * calendars: CalendarStatus[], timeline: TimelineChange[], date_range: [string, string] | null}} SchedulerSnapshot
 * @typedef {{snapshots?: SchedulerSnapshot[], error?: string}} Preview
 * @typedef {() => Promise<void>} Unsubscribe
 * @typedef {{subscribeMessage: (callback: (data: SchedulerSnapshot[]) => void,
 * message: {type: string}) => Promise<Unsubscribe>}} Connection
 * @typedef {{connection: Connection, locale: {language: string},
 * callWS: (message: {type: string, start: string, end: string,
 * entry_id?: string}) => Promise<SchedulerSnapshot[]>,
 * config: {time_zone: string}, states: Record<string,
 * {attributes: {friendly_name?: string}}>}} HomeAssistant
 */

class SchedulerCard extends HTMLElement {
    /** @type {CardConfig} */
    _config = {};
    /** @type {HomeAssistant | undefined} */
    _hass;
    /** @type {SchedulerSnapshot[] | undefined} */
    _snapshots;
    /** @type {Promise<Unsubscribe> | undefined} */
    _subscription;
    /** @type {string | undefined} */
    _error;
    /** @type {Preview | undefined} */
    _preview;

    constructor() {
        super();
        const root = this.attachShadow({mode: "open"});
        // Only this fixed template uses HTML. Calendar and entity text uses textContent.
        root.innerHTML = `
            <style>
                :host { display: block; }
                ha-card { overflow: hidden; }
                header { padding: 20px 16px 12px; }
                h2 { margin: 0; font-size: var(--ha-card-header-font-size, 24px); font-weight: 400; }
                .summary, .meta, .status, .time { color: var(--secondary-text-color); font-size: 12px; }
                .summary { margin-top: 4px; }
                form { display: flex; flex-wrap: wrap; align-items: end; gap: 8px 12px; padding: 0 16px 12px; }
                label { display: grid; gap: 4px; color: var(--secondary-text-color); font-size: 12px; }
                input { box-sizing: border-box; max-width: 100%; min-height: 32px; font: inherit; color: var(--primary-text-color); background: var(--card-background-color); border: 1px solid var(--divider-color); border-radius: 4px; padding: 4px; }
                form button { min-height: 32px; padding: 0 4px; }
                .content { max-height: 480px; overflow: auto; padding: 0 16px 12px; }
                h3 { margin: 16px 0 12px; font-size: 14px; font-weight: 500; }
                ol { list-style: none; padding: 0; margin: 0; }
                li { display: grid; grid-template-columns: minmax(62px, 5em) minmax(0, 1fr); gap: 12px; }
                .time { padding-top: 12px; line-height: 20px; white-space: nowrap; }
                .event { position: relative; border-inline-start: 2px solid var(--divider-color); padding: 12px 0 12px 14px; min-width: 0; }
                .event::before { content: ""; position: absolute; inset-inline-start: -6px; top: 17px; width: 10px; height: 10px; box-sizing: border-box; border-radius: 50%; background: var(--primary-color); }
                .release .event::before { background: var(--card-background-color); border: 2px solid var(--secondary-text-color); }
                .pending .event::before { background: var(--warning-color, #ffa600); }
                .line { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; }
                button { font: inherit; color: var(--primary-color); background: none; border: 0; cursor: pointer; padding: 0; text-align: start; }
                .entity { color: var(--primary-text-color); font-weight: 500; overflow-wrap: anywhere; }
                button:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 3px; }
                .state { color: var(--primary-text-color); }
                .release .state { color: var(--secondary-text-color); }
                .meta, .status { margin-top: 4px; overflow-wrap: anywhere; }
                .notice { padding: 12px 0; color: var(--secondary-text-color); }
                .warning { color: var(--warning-color, #ffa600); }
                .chart-scroll { overflow-x: auto; margin-bottom: 4px; }
                .chart { direction: ltr; min-width: calc(var(--plot-width) + clamp(124px, 24vw, 200px)); }
                .chart-row { display: grid; grid-template-columns: clamp(124px, 24vw, 200px) minmax(0, 1fr); border-bottom: 1px solid var(--divider-color); }
                .chart-label { position: sticky; left: 0; z-index: 2; padding: 9px 8px 9px 0; align-self: stretch; display: grid; align-content: center; background: var(--card-background-color, var(--primary-background-color)); border-right: 1px solid var(--divider-color); }
                .chart-axis { color: var(--secondary-text-color); font-size: 12px; }
                .chart-track { position: relative; min-height: 56px; }
                .chart-row:not(.chart-axis) .chart-track { background-image: linear-gradient(to right, var(--divider-color) 1px, transparent 1px); background-size: var(--tick-width) 100%; }
                .chart-axis .chart-track { min-height: 42px; }
                .chart-tick { position: absolute; inset-block: 0; border-left: 1px solid var(--divider-color); }
                .chart-tick time { display: block; padding: 4px; white-space: nowrap; }
                .chart-tick.end time { transform: translateX(-100%); }
                .interval { position: absolute; top: 50%; transform: translateY(-50%); min-width: 1px; height: 26px; border-radius: 4px; box-sizing: border-box; text-align: center; container-type: inline-size; }
                .interval.on { background: var(--primary-color, #0277a9); color: var(--text-primary-color, #fff); }
                .interval.off { background: var(--secondary-text-color, #586370); color: var(--card-background-color, #fff); }
                .interval span { display: block; overflow: hidden; white-space: nowrap; font-size: 12px; font-weight: 600; }
                @container (max-width: 20px) { .interval span { visibility: hidden; } }
            </style>
            <ha-card>
                <header><h2></h2><div class="summary"></div></header>
                <form>
                    <label>Start date <input type="date" name="start" required></label>
                    <label>End date <input type="date" name="end" required></label>
                    <button type="submit">Show dates</button>
                    <button type="button" class="live" hidden>Back to live</button>
                </form>
                <div class="content" aria-live="polite"></div>
            </ha-card>`;
        this._heading = /** @type {HTMLElement} */ (root.querySelector("h2"));
        this._summary = /** @type {HTMLElement} */ (root.querySelector(".summary"));
        this._content = /** @type {HTMLElement} */ (root.querySelector(".content"));
        const form = /** @type {HTMLFormElement} */ (root.querySelector("form"));
        this._live = /** @type {HTMLButtonElement} */ (form.querySelector(".live"));
        form.onsubmit = (event) => {
            event.preventDefault();
            const dates = new FormData(form);
            this._showDates(String(dates.get("start")), String(dates.get("end")));
        };
        this._live.onclick = () => {
            this._preview = undefined;
            this._render();
        };
    }

    /** @param {CardConfig} config */
    setConfig(config) {
        if (config.title !== undefined && typeof config.title !== "string") {
            throw new Error("title must be a string");
        }
        if (config.entry_id !== undefined && typeof config.entry_id !== "string") {
            throw new Error("entry_id must be a string");
        }
        if (this._config.entry_id !== config.entry_id) this._preview = undefined;
        this._config = config;
        this._render();
    }

    /** @param {HomeAssistant} hass */
    set hass(hass) {
        if (this._hass?.connection !== hass.connection) {
            this._disconnect();
            this._preview = undefined;
        }
        this._hass = hass;
        this._connect();
    }

    connectedCallback() {
        this._connect();
    }

    disconnectedCallback() {
        this._disconnect();
    }

    _connect() {
        if (!this.isConnected || !this._hass || this._subscription) return;
        this._error = undefined;
        this._snapshots = undefined;
        const subscription = this._hass.connection.subscribeMessage((data) => {
            if (this._subscription !== subscription) return;
            this._snapshots = data;
            if (!this._preview) this._render();
        }, {type: "scheduler/subscribe"});
        this._subscription = subscription;
        subscription.catch((error) => {
            if (this._subscription !== subscription) return;
            this._subscription = undefined;
            this._error = error.message || "Could not load scheduler actions";
            this._render();
        });
        this._render();
    }

    _disconnect() {
        const subscription = this._subscription;
        this._subscription = undefined;
        subscription?.then((unsubscribe) => unsubscribe()).catch(() => {});
    }

    /** @param {string} start @param {string} end */
    async _showDates(start, end) {
        if (!this._hass) return;
        const preview = /** @type {Preview} */ ({});
        this._preview = preview;
        this._render();
        try {
            preview.snapshots = await this._hass.callWS({
                type: "scheduler/preview", start, end,
                ...(this._config.entry_id ? {entry_id: this._config.entry_id} : {}),
            });
        } catch (error) {
            preview.error = error.message || "Could not load the selected dates";
        }
        if (this._preview === preview) this._render();
    }

    _render() {
        this._heading.textContent = this._config.title ?? this.defaultTitle;
        const scrollLeft = this._content.querySelector(".chart-scroll")?.scrollLeft ?? 0;
        this._content.replaceChildren();
        this._summary.textContent = "";
        const preview = this._preview;
        this._live.hidden = !preview;
        if (preview?.error) {
            this._notice(preview.error, true);
            return;
        }
        if (!preview && this._error) {
            this._notice(this._error, true);
            const retry = document.createElement("button");
            retry.textContent = "Retry";
            retry.onclick = () => this._connect();
            this._content.append(retry);
            return;
        }
        const data = preview ? preview.snapshots : this._snapshots;
        if (!data || !this._hass) {
            this._notice(preview ? "Reading calendars for the selected dates…" : "Loading scheduler actions…");
            return;
        }
        const snapshots = data.filter((entry) =>
            !this._config.entry_id || entry.entry_id === this._config.entry_id);
        const changes = snapshots.flatMap((entry) => entry.timeline.map((change) => ({
            ...change, entryId: entry.entry_id, entryTitle: entry.title,
        }))).sort((a, b) => (a.at ?? "").localeCompare(b.at ?? "")
            || a.name.localeCompare(b.name) || a.entity_id.localeCompare(b.entity_id));
        const active = changes.filter((change) => change.at === null).length;
        this._summary.textContent = preview
            ? "Forecast from selected dates"
            : `${active} managed now · ${changes.length - active} upcoming changes`;
        for (const calendar of snapshots.flatMap((entry) => entry.calendars)) {
            if (!calendar.available || calendar.error) {
                const name = this._name(calendar.entity_id);
                const detail = preview ? "The forecast may be incomplete." : "Previously loaded events are retained.";
                this._notice(`${name}: ${calendar.error || "waiting for calendar to become available"}. ${detail}`, true);
            }
        }
        const unresolved = new Set(snapshots.flatMap((entry) => entry.actions)
            .filter((action) => action.status === "unresolved").map((action) => action.target));
        for (const target of unresolved) this._notice(`Entity not found for “${target}”`, true);
        if (!changes.length) {
            this._notice(snapshots.length
                ? (preview ? "No planned activity for these dates." : "No scheduled state changes or active targets in the loaded calendars.")
                : "No loaded scheduler entries found.");
            return;
        }
        this._renderTimeline(changes, snapshots, this._hass);
        const chartScroll = this._content.querySelector(".chart-scroll");
        if (chartScroll) chartScroll.scrollLeft = scrollLeft;
    }

    get defaultTitle() { return "Scheduler"; }

    /** @param {DisplayChange[]} changes @param {SchedulerSnapshot[]} snapshots @param {HomeAssistant} hass */
    _renderTimeline(changes, snapshots, hass) {
        const locale = hass.locale.language;
        const timeZone = hass.config.time_zone;
        const dayFormat = new Intl.DateTimeFormat(locale, {dateStyle: "full", timeZone});
        const timeFormat = new Intl.DateTimeFormat(locale, {hour: "numeric", minute: "2-digit", timeZone});
        let day = null;
        let list = document.createElement("ol");
        for (const change of changes) {
            const at = change.at ? new Date(change.at) : null;
            const nextDay = at ? dayFormat.format(at) : "";
            if (day !== nextDay) {
                day = nextDay;
                if (day) {
                    const heading = document.createElement("h3");
                    heading.textContent = day;
                    this._content.append(heading);
                }
                list = document.createElement("ol");
                this._content.append(list);
            }
            const pending = !at && change.current_state !== change.state;
            const row = document.createElement("li");
            row.className = change.state === null ? "release" : pending ? "pending" : "";
            const time = document.createElement(change.at ? "time" : "span");
            time.className = "time";
            if (change.at) time.setAttribute("datetime", change.at);
            time.textContent = at ? timeFormat.format(at) : "Now";
            const details = document.createElement("div");
            details.className = "event";
            const line = document.createElement("div");
            line.className = "line";
            const entity = this._entityButton(change);
            const state = document.createElement("span");
            state.className = "state";
            state.textContent = {
                on: "→ On",
                off: "→ Off",
                release: "· Stops managing",
            }[change.state ?? "release"];
            if (change.carried_in) {
                state.textContent = change.state === "on" ? "· Already managed on" : "· Already managed off";
            }
            line.append(entity, state);
            details.append(line, this._entityPath(change, snapshots.length > 1));
            if (pending) {
                const status = document.createElement("div");
                status.className = "status";
                status.textContent = `Pending · currently ${change.current_state ?? "unavailable"}`;
                details.append(status);
            }
            row.append(time, details);
            list.append(row);
        }
    }

    /** @param {DisplayChange} change */
    _entityButton(change) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "entity";
        button.textContent = change.name;
        button.onclick = () => this.dispatchEvent(new CustomEvent("hass-more-info", {
            detail: {entityId: change.entity_id}, bubbles: true, composed: true,
        }));
        return button;
    }

    /** @param {DisplayChange} change @param {boolean} showEntry */
    _entityPath(change, showEntry) {
        const meta = document.createElement("div");
        meta.className = "meta";
        const path = [...change.path, change.entity_id].join(" › ");
        meta.textContent = showEntry ? `${path} · ${change.entryTitle}` : path;
        return meta;
    }

    /** @param {string} entityId */
    _name(entityId) {
        return this._hass?.states[entityId]?.attributes.friendly_name || entityId;
    }

    /** @param {string} text @param {boolean} [warning] */
    _notice(text, warning = false) {
        const notice = document.createElement("div");
        notice.className = warning ? "notice warning" : "notice";
        notice.textContent = text;
        this._content.append(notice);
    }

    getCardSize() {
        return 6;
    }

    getGridOptions() {
        return {columns: 12, rows: "auto", min_columns: 6};
    }

    static getStubConfig() {
        return {type: "custom:scheduler-card"};
    }
}

class SchedulerBarsCard extends SchedulerCard {
    get defaultTitle() { return "Scheduler · State bars"; }

    /** @param {DisplayChange[]} changes @param {SchedulerSnapshot[]} snapshots @param {HomeAssistant} hass */
    _renderTimeline(changes, snapshots, hass) {
        const planned = changes.filter((change) => change.state !== null);
        const ranges = snapshots.find((entry) => entry.date_range)?.date_range;
        const start = ranges ? Date.parse(ranges[0]) : Date.now();
        const end = ranges ? Date.parse(ranges[1]) : planned.reduce((latest, change) =>
            change.until ? Math.max(latest, Date.parse(change.until)) : latest, start);
        const duration = end - start;
        const hidden = planned.some((change) => !change.until);
        const visible = planned.filter((change) => change.until && Date.parse(change.until) > start);
        if (hidden) this._notice("Some state intervals have no visible end time.", true);
        if (!visible.length || duration <= 0) {
            this._notice("No managed intervals to show.");
            return;
        }

        const locale = hass.locale.language;
        const timeZone = hass.config.time_zone;
        const tickFormat = new Intl.DateTimeFormat(locale, {
            month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone,
        });
        const detailFormat = new Intl.DateTimeFormat(locale, {
            dateStyle: "medium", timeStyle: "short", timeZone,
        });
        const percent = (at) => `${100 * (at - start) / duration}%`;
        const scroll = document.createElement("div");
        scroll.className = "chart-scroll";
        scroll.tabIndex = 0;
        scroll.setAttribute("role", "region");
        scroll.setAttribute("aria-label", "Scheduled state bars by entity");
        const chart = document.createElement("div");
        chart.className = "chart";
        const hour = 3_600_000;
        const plotWidth = Math.min(2200, Math.max(560, duration / hour * 24));
        chart.style.setProperty("--plot-width", `${plotWidth}px`);
        const targetHours = (duration / hour) / (plotWidth / 140);
        const step = hour * ([0.25, 0.5, 1, 2, 3, 6, 12, 24, 48, 72, 168, 336]
            .find((hours) => hours >= targetHours) ?? Math.ceil(targetHours / 24) * 24);
        chart.style.setProperty("--tick-width", `${100 * step / duration}%`);
        const axis = document.createElement("div");
        axis.className = "chart-row chart-axis";
        const heading = document.createElement("div");
        heading.className = "chart-label";
        heading.textContent = "Entity";
        const scale = document.createElement("div");
        scale.className = "chart-track";
        const ticks = [start];
        for (let at = start + step; at < end - duration * 220 / plotWidth; at += step) ticks.push(at);
        ticks.push(end);
        for (const at of ticks) {
            const tick = document.createElement("div");
            tick.className = at === end ? "chart-tick end" : "chart-tick";
            tick.style.left = percent(at);
            const label = document.createElement("time");
            label.dateTime = new Date(at).toISOString();
            label.textContent = tickFormat.format(at);
            tick.append(label);
            scale.append(tick);
        }
        axis.append(heading, scale);
        chart.append(axis);

        /** @type {Map<string, DisplayChange[]>} */
        const byEntity = new Map();
        const releaseTimes = new Set(changes.filter((change) => change.state === null)
            .map((change) => `${change.entryId}/${change.entity_id}/${change.at}`));
        for (const change of visible) {
            const key = `${change.entryId}/${change.entity_id}`;
            if (!byEntity.has(key)) byEntity.set(key, []);
            byEntity.get(key).push(change);
        }
        const rows = [...byEntity.values()].sort(([a], [b]) =>
            a.path.join("/").localeCompare(b.path.join("/")) || a.name.localeCompare(b.name)
            || a.entity_id.localeCompare(b.entity_id));
        for (const intervals of rows) {
            const entity = intervals[0];
            const row = document.createElement("div");
            row.className = "chart-row";
            const label = document.createElement("div");
            label.className = "chart-label";
            label.append(this._entityButton(entity), this._entityPath(entity, snapshots.length > 1));
            const track = document.createElement("div");
            track.className = "chart-track";
            for (const change of intervals) {
                const from = change.at ? Math.max(start, Date.parse(change.at)) : start;
                const to = change.until ? Math.min(end, Date.parse(change.until)) : from;
                if (to <= from) continue;
                const bar = this._entityButton(change);
                bar.className = `interval ${change.state}`;
                bar.style.left = percent(from);
                bar.style.right = `${100 * (end - to) / duration}%`;
                const state = change.state === "on" ? "On" : "Off";
                const pending = change.at === null && change.current_state !== change.state;
                const releases = releaseTimes.has(`${change.entryId}/${change.entity_id}/${change.until}`);
                bar.title = [change.name, state, detailFormat.formatRange(from, to),
                    pending ? "Pending" : "", releases ? "Stops managing at end" : "",
                ].filter(Boolean).join(" · ");
                bar.setAttribute("aria-label", bar.title);
                const text = document.createElement("span");
                text.textContent = state;
                bar.replaceChildren(text);
                track.append(bar);
            }
            row.append(label, track);
            chart.append(row);
        }
        scroll.append(chart);
        this._content.append(scroll);
    }

    static getStubConfig() { return {type: "custom:scheduler-bars-card"}; }
}

const cardWindow = /** @type {Window & {customCards?: {type: string, name: string, description: string}[]}} */ (window);
if (!customElements.get("scheduler-card")) {
    customElements.define("scheduler-card", SchedulerCard);
    (cardWindow.customCards ??= []).push({
        type: "scheduler-card",
        name: "Scheduler",
        description: "Effective scheduled states and when management ends.",
    });
}
if (!customElements.get("scheduler-bars-card")) {
    customElements.define("scheduler-bars-card", SchedulerBarsCard);
    (cardWindow.customCards ??= []).push({
        type: "scheduler-bars-card",
        name: "Scheduler · State bars",
        description: "A horizontal timeline of On and Off intervals for each entity.",
    });
}
