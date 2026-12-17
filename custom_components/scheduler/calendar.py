"""Expose recognized Scheduler events on a read-only Home Assistant calendar."""

from datetime import datetime
from typing import override

from homeassistant.components.calendar import CalendarEntity, CalendarEvent
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.util import dt as dt_util

from .const import DOMAIN
from .scheduler import Schedule, Scheduler
from .util import friendly_name


async def async_setup_entry(
    hass: HomeAssistant,
    entry: ConfigEntry[Scheduler],
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Add one calendar for each Scheduler entry."""
    async_add_entities([SchedulerCalendar(entry)])


class SchedulerCalendar(CalendarEntity):
    """The scheduled windows for targets recognized by this Scheduler."""

    _attr_has_entity_name = True
    _attr_name = "Recognized events"
    _attr_should_poll = False

    def __init__(self, entry: ConfigEntry[Scheduler]) -> None:
        self._scheduler = entry.runtime_data
        self._attr_unique_id = entry.entry_id
        self._attr_device_info = DeviceInfo(identifiers={(DOMAIN, entry.entry_id)})

    @override
    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        for coordinator in self._scheduler.calendars:
            self.async_on_remove(coordinator.async_add_listener(self.async_write_ha_state))

    @property
    @override
    def event(self) -> CalendarEvent | None:
        """Return the current or next recognized event from the loaded calendars."""
        now = dt_util.utcnow()
        return min(
            (
                self._calendar_event(entity_id, schedule, start, end)
                for entity_id, schedule, start, end in self._scheduler.effective_windows(
                    self._scheduler.schedules(), now
                )
            ),
            key=lambda event: dt_util.as_utc(event.start_datetime_local),
            default=None,
        )

    @override
    async def async_get_events(
        self, hass: HomeAssistant, start_date: datetime, end_date: datetime,
    ) -> list[CalendarEvent]:
        """Read recognized events overlapping the requested range."""
        start = dt_util.as_utc(start_date)
        end = dt_util.as_utc(end_date)
        if start >= end:
            return []

        results = await self._scheduler.async_read_calendars(start, end)
        for status, _ in results:
            calendar_id = status["entity_id"]
            if not status["available"]:
                raise HomeAssistantError(f"Source calendar {calendar_id} is unavailable")
            if status["error"]:
                raise HomeAssistantError(f'{calendar_id}: {status["error"]}')
        schedules = self._scheduler.schedules(
            (status["entity_id"], events) for status, events in results
        )
        return sorted(
            (
                self._calendar_event(entity_id, schedule, opened_at, closed_at)
                for entity_id, schedule, opened_at, closed_at in self._scheduler.effective_windows(
                    schedules, start, end
                )
            ),
            key=lambda event: dt_util.as_utc(event.start_datetime_local),
        )

    def _calendar_event(
        self, entity_id: str, schedule: Schedule, start: datetime, end: datetime,
    ) -> CalendarEvent:
        name = ""
        if (entry := er.async_get(self.hass).async_get(entity_id)) is not None:
            # The public builder uses the same rules but omits the area part.
            name = er._async_get_full_entity_name(
                self.hass,
                area_id=entry.area_id,
                device_id=entry.device_id,
                fallback="",
                has_entity_name=entry.has_entity_name,
                name=entry.name,
                next_name_part=entry.next_name_part,
                original_name=entry.original_name,
                original_name_unprefixed=entry.original_name_unprefixed,
                parts=(
                    er.EntityNamePart.AREA,
                    er.EntityNamePart.PARENT_DEVICE,
                    er.EntityNamePart.DEVICE,
                    er.EntityNamePart.ENTITY,
                ),
            )
        state = self.hass.states.get(entity_id)
        name = name or (friendly_name(state) if state is not None else entity_id)
        event = schedule.source
        uid = f"{schedule.calendar_id}:{event.uid}" if event.uid else None
        end_control = schedule.priority == 0
        if uid and end_control:
            uid = f"end-control:{uid}"
        if uid and start != schedule.start:
            uid = f"window:{start.isoformat()}:{uid}"
        whole_primary = not end_control and start == schedule.start and end == schedule.end
        return CalendarEvent(
            start=event.start if whole_primary else start,
            end=event.end if whole_primary else end,
            summary=f"{name}: {schedule.state.title()}",
            description=entity_id,
            uid=uid,
            recurrence_id=event.recurrence_id,
            rrule=None if end_control else event.rrule,
            status=event.status,
        )
