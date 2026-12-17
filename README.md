# Calendar Scheduler

Calendar Scheduler uses calendar event titles to control entities. An event can
name an entity ID, a friendly name, or an area-prefixed friendly name.
If the usual lookup finds no match, Scheduler also checks typographic variants
such as curly quotes, dashes, extra spaces, and full-width characters. That
lookup requires a unique entity. Use an entity ID to disambiguate similar names.

- A normal event enforces **on** for its duration, then **off** for the configured
  end-control period (five minutes by default).
- A title prefixed with `!` reverses those states.
- A title ending in `+` has no end-control period.
- Active events take priority over end control. When active events conflict, the
  later-starting event wins.

Commands are checked against the entity's reported state and retried while their
schedule is active. A successful calendar refresh replaces that calendar's plan;
if an event was removed, its active and end-control periods are dropped without
restoring the entity's previous state.

## Recognized events calendar

Each Scheduler entry adds a read-only **Recognized events** entity in Home
Assistant's Calendar panel. It uses the same calendar reads, title parsing,
entity lookup, and overlap rules as enforcement. The title includes the area,
device, entity name, and winning state, such as `Dining Room Light: On`.
The calendar splits windows at winning schedule changes, including end control.
Whole primary events keep their original dates, including all-day dates. Open
an event to see its resolved entity ID and, for a recurring primary event, its
source repeat rule.

Date-range views query the source calendars on demand. Enforcement uses the
events from its last successful poll, so a recent edit can appear in the view
before that poll runs. Read access to this calendar exposes its event names
and times.

## Dashboard card

The integration includes a small timeline card. After installing this version,
restart Home Assistant and reload the browser so it loads the card module. Add a
manual card to a dashboard:

```yaml
type: custom:scheduler-card
title: Scheduler
```

For a horizontal view, add **Scheduler · State bars** from the card picker or use:

```yaml
type: custom:scheduler-bars-card
title: Scheduler · State bars
```

The horizontal card shows a row for each scheduled entity. On and Off bars
span the time Scheduler manages that state. Blank time marks gaps in
management. Scroll sideways for longer ranges. Hover or focus a bar for its
exact state and times, including when a short bar is too narrow for its label.
Both cards support the same date range and optional `entry_id`.

By default, the card shows every loaded scheduler entry you can read. To show one
entry, add its config-entry ID (also returned by the WebSocket API):

```yaml
type: custom:scheduler-card
title: Shabbat schedule
entry_id: YOUR_CONFIG_ENTRY_ID
```

Home Assistant registers the card module automatically with a content-hashed
URL. Browsers can cache that URL as immutable for a year. When the JavaScript
changes, the frontend gets a new URL. No separate JavaScript build or dashboard
resource is required. The card is also listed in the custom-card picker.

The card shows which state each entity is managed to now and when that state is
scheduled to change. The timeline applies the scheduler's overlap rules,
including end control, to the loaded events. Each row identifies the entity
with its area, device, and entity ID where available. **Stops managing** marks
the end of the last effective window, when the scheduler leaves the entity in
its current state. **Pending** means the entity has yet to report the state
currently requested. Unresolved titles appear above the timeline.

Each scheduler entry enforces its own plan. When the card shows several entries,
each row identifies the corresponding entry.

Click an entity name to open Home Assistant's more-info dialog. Calendar
unavailability and read failures appear above the timeline. Failed reads retain
previously loaded events; successful empty reads clear them.

This is a view of the events already loaded by the integration, within its
configured preload period (24 hours by default), rather than a new calendar
fetch. Deletions and edits appear after the next successful calendar poll.
The displayed times use Home Assistant's configured time zone.

Use **Start date**, **End date**, and **Show dates** to forecast activity for
other dates, including dates beyond the preload period. The card reads fresh
events for the selected dates from the configured calendars you can read.
Both dates are included. The forecast leaves live enforcement and its loaded
events alone. Choose **Back to live** to return to the subscribed view.

## Card development

To test a pushed commit in Home Assistant without making a release, use
[HACS's install action](https://www.hacs.dev/docs/use/entities/update/) in
**Developer Tools → Actions**. Select the Calendar Scheduler update entity and
set **Version** to the full commit SHA. Restart Home Assistant and reload the
dashboard after installing. When iterating on a dedicated development branch,
amend the commit and push with `git push --force-with-lease`. Use the new SHA
for the next install.

## Read-only WebSocket API

The original command name now returns the current plan instead of an empty list:

```json
{"id": 1, "type": "scheduler/tasks"}
```

For an initial snapshot followed by updates:

```json
{"id": 2, "type": "scheduler/subscribe"}
```

The result, or each subscription event, is a list of scheduler snapshots. Each
snapshot contains `entry_id`, `title`, `actions`, `calendars`, and `timeline`. Each action
includes the source calendar, target and resolved entity ID, name, start and end
as ISO timestamps, desired and current states, whether it is end control, and its
status. Calendar records include availability and the latest read error, if any.
Completed windows are omitted. Calendar and target entity read permissions are
respected.

Timeline rows include the resolved entity ID, display name, area/device path,
and source calendar. A null `at` marks a currently managed state, and a null
`state` marks when management ends. Future rows include an ISO timestamp.
The `until` timestamp ends the current effective interval or clips it at the
forecast boundary. It is null for release rows and when the viewer cannot read
the calendar responsible for the next change.

To request a forecast, send inclusive local dates and optionally an `entry_id`:

```json
{"id": 4, "type": "scheduler/preview", "start": "2026-12-21", "end": "2026-12-27"}
```

Forecasts include a `date_range` containing the inclusive start and exclusive
end as ISO timestamps. A timeline row with `carried_in` marks
an entity already managed in that state at the start of the selected dates.

Subscriptions update when calendar data, active entity state, schedule boundaries,
or entry availability change. Identical snapshots are not sent again. They do
not add polling or change how commands are enforced. Stop a subscription using
Home Assistant's standard `unsubscribe_events` command:

```json
{"id": 3, "type": "unsubscribe_events", "subscription": 2}
```
