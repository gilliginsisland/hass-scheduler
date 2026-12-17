"""Poll one ready calendar independently of the other calendars."""

import asyncio
from datetime import datetime, timedelta
import logging
from typing import TYPE_CHECKING, override

from homeassistant.components.calendar import CalendarEntity, CalendarEvent
from homeassistant.components.calendar.const import DATA_COMPONENT as CALENDAR_DATA
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import STATE_UNAVAILABLE, STATE_UNKNOWN
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed
from homeassistant.util import dt as dt_util

from .const import CALENDAR_TIMEOUT, DOMAIN

if TYPE_CHECKING:
    from .config_flow import SchedulerOptions

_LOGGER = logging.getLogger(__name__)


class CalendarCoordinator[T](DataUpdateCoordinator[list[CalendarEvent]]):
    config_entry: ConfigEntry[T]

    def __init__(
        self,
        hass: HomeAssistant,
        entry: ConfigEntry[T],
        entity_id: str,
        options: "SchedulerOptions",
    ) -> None:
        super().__init__(
            hass,
            _LOGGER,
            config_entry=entry,
            name=entity_id,
            update_interval=timedelta(seconds=options["interval"]),
            always_update=False,
        )
        self.entity_id: str = entity_id
        self.options: "SchedulerOptions" = options
        self.data: list[CalendarEvent] = []

    @property
    def calendar(self) -> CalendarEntity | None:
        component = self.hass.data.get(CALENDAR_DATA)
        calendar = component.get_entity(self.entity_id) if component is not None else None
        state = self.hass.states.get(self.entity_id)
        if (
            calendar is None or not calendar.available
            or (calendar.registry_entry is not None and calendar.registry_entry.platform == DOMAIN)
            or state is None or state.state in (STATE_UNAVAILABLE, STATE_UNKNOWN)
        ):
            return None
        return calendar

    @callback
    def async_refresh_if_ready(self) -> None:
        if self.calendar is not None:
            self.config_entry.async_create_background_task(
                self.hass,
                self.async_request_refresh(),
                f'{DOMAIN} refresh {self.entity_id}',
            )

    @override
    async def _async_update_data(self) -> list[CalendarEvent]:
        if (calendar := self.calendar) is None:
            return self.data
        now = dt_util.utcnow()
        preload = timedelta(seconds=self.options["preload"])
        # A successful read replaces all events, including with [].
        return await self.async_read_events(calendar, now, now + preload)

    async def async_read_events(
        self, calendar: CalendarEntity, start: datetime, end: datetime
    ) -> list[CalendarEvent]:
        """Read calendar events without changing the coordinator's data."""
        # Include a source event whose end control finishes at the range start.
        read_start = start - timedelta(seconds=self.options["end_control"] + 1)
        try:
            async with asyncio.timeout(CALENDAR_TIMEOUT):
                return await calendar.async_get_events(
                    self.hass, dt_util.as_local(read_start), dt_util.as_local(end),
                )
        except Exception as err:
            raise UpdateFailed(f'Could not read calendar: {err}') from err
