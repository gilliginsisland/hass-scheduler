"""Expose the scheduler's current and projected plans."""

import asyncio
from datetime import timedelta
from typing import TYPE_CHECKING, cast

import probatio

from homeassistant.auth.permissions.const import POLICY_READ
from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.util import dt as dt_util

from .const import DOMAIN, SIGNAL_SCHEDULES_UPDATED

if TYPE_CHECKING:
    from .scheduler import Scheduler, SchedulerSnapshot


@callback
def _visible_snapshots(
    connection: websocket_api.ActiveConnection, snapshots: list["SchedulerSnapshot"],
) -> list["SchedulerSnapshot"]:
    can_read = connection.user.permissions.check_entity
    result = []
    for snapshot in snapshots:
        snapshot["calendars"] = [
            calendar for calendar in snapshot["calendars"]
            if can_read(calendar["entity_id"], POLICY_READ)
        ]
        snapshot["actions"] = [
            action for action in snapshot["actions"]
            if can_read(action["calendar_id"], POLICY_READ)
            and (action["entity_id"] is None or can_read(action["entity_id"], POLICY_READ))
        ]
        snapshot["timeline"] = [
            change for change in snapshot["timeline"]
            if can_read(change["calendar_id"], POLICY_READ)
            and can_read(change["entity_id"], POLICY_READ)
        ]
        for change in snapshot["timeline"]:
            if (calendar_id := change.pop("until_calendar_id", None)) and not can_read(calendar_id, POLICY_READ):
                change["until"] = None
        if snapshot["calendars"]:
            result.append(snapshot)
    return result


@callback
def _tasks(hass: HomeAssistant, connection: websocket_api.ActiveConnection) -> list["SchedulerSnapshot"]:
    return _visible_snapshots(connection, [
        cast("Scheduler", entry.runtime_data).async_get_tasks()
        for entry in hass.config_entries.async_loaded_entries(DOMAIN)
    ])


@websocket_api.websocket_command({
    probatio.Required("type"): "scheduler/preview",
    probatio.Required("start"): str,
    probatio.Required("end"): str,
    probatio.Optional("entry_id"): str,
})
@websocket_api.async_response
async def ws_preview_tasks(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, object],
) -> None:
    """Read calendars for an inclusive pair of dates in Home Assistant's time zone."""
    message_id = cast(int, msg["id"])
    first = dt_util.parse_date(cast(str, msg["start"]))
    last = dt_util.parse_date(cast(str, msg["end"]))
    if first is None or last is None or first > last:
        connection.send_error(message_id, "invalid_format", "Choose a valid start and end date.")
        return
    try:
        start = dt_util.as_utc(dt_util.start_of_local_day(first))
        end = dt_util.as_utc(dt_util.start_of_local_day(last + timedelta(days=1)))
        snapshots = await asyncio.gather(*(
            cast("Scheduler", entry.runtime_data).async_get_preview(
                start, end,
                lambda entity_id: connection.user.permissions.check_entity(entity_id, POLICY_READ),
            )
            for entry in hass.config_entries.async_loaded_entries(DOMAIN)
            if msg.get("entry_id") in (None, entry.entry_id)
        ))
    except OverflowError:
        connection.send_error(message_id, "invalid_format", "Dates are outside the supported calendar range.")
        return
    connection.send_result(message_id, _visible_snapshots(connection, snapshots))


@websocket_api.websocket_command({probatio.Required("type"): "scheduler/tasks"})
@callback
def ws_get_tasks(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, object],
) -> None:
    """Return active and upcoming actions across loaded scheduler entries."""
    connection.send_result(cast(int, msg["id"]), _tasks(hass, connection))


@websocket_api.websocket_command({probatio.Required("type"): "scheduler/subscribe"})
@callback
def ws_subscribe_tasks(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, object],
) -> None:
    """Send an initial snapshot and changes; HA cleans up on unsubscribe."""
    message_id = cast(int, msg["id"])
    previous: list["SchedulerSnapshot"] | None = None

    @callback
    def async_send_tasks() -> None:
        nonlocal previous
        snapshot = _tasks(hass, connection)
        if snapshot != previous:
            previous = snapshot
            connection.send_event(message_id, snapshot)

    connection.subscriptions[message_id] = async_dispatcher_connect(
        hass, SIGNAL_SCHEDULES_UPDATED, async_send_tasks
    )
    connection.send_result(message_id)
    async_send_tasks()
