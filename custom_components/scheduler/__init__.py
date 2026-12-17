from functools import partial
from hashlib import sha256
from pathlib import Path

from aiohttp import web
from homeassistant.components import frontend, websocket_api
from homeassistant.components.http import HomeAssistantView
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant, callback
from homeassistant.config_entries import ConfigEntry
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.typing import ConfigType
from homeassistant.exceptions import ConfigEntryError

from .const import (
    DOMAIN,
    CARD_URL,
    SIGNAL_SCHEDULES_UPDATED,
    CONF_PRELOAD,
    CONF_INTERVAL,
    CONF_END_CONTROL,
    CONF_RETRY_INTERVAL,
    DEFAULT_PRELOAD,
    DEFAULT_INTERVAL,
    DEFAULT_END_CONTROL,
    DEFAULT_RETRY_INTERVAL,
)
from .scheduler import Scheduler
from .websocket import ws_get_tasks, ws_preview_tasks, ws_subscribe_tasks


class SchedulerCardView(HomeAssistantView):
    """Serve the same card bytes for the lifetime of their content-hashed URL."""

    name = "scheduler:card"
    requires_auth = False
    extra_urls = [CARD_URL]

    def __init__(self, content: bytes) -> None:
        self._content = content
        self.url = f'{CARD_URL.removesuffix(".js")}.{sha256(content).hexdigest()}.js'

    @callback
    def get(self, request: web.Request) -> web.Response:
        if request.path == CARD_URL:
            raise web.HTTPFound(self.url, headers={"Cache-Control": "no-cache"})
        return web.Response(
            body=self._content,
            content_type="text/javascript",
            charset="utf-8",
            headers={"Cache-Control": "public, max-age=31536000, immutable"},
        )

    head = get


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Register the read-only API and dashboard card once per integration."""
    websocket_api.async_register_command(hass, ws_get_tasks)
    websocket_api.async_register_command(hass, ws_preview_tasks)
    websocket_api.async_register_command(hass, ws_subscribe_tasks)
    card_path = Path(__file__).with_name("scheduler-card.js")
    card = SchedulerCardView(await hass.async_add_executor_job(card_path.read_bytes))
    hass.http.register_view(card)
    frontend.add_extra_js_url(hass, card.url)
    return True


async def async_setup_entry(
    hass: HomeAssistant,
    entry: ConfigEntry[Scheduler],
) -> None:
    """Set up Calendar Scheduler from a config entry."""
    _async_register_device(hass, entry)

    scheduler = entry.runtime_data = Scheduler(hass, entry)
    entry.async_on_unload(entry.async_on_state_change(
        partial(async_dispatcher_send, hass, SIGNAL_SCHEDULES_UPDATED)
    ))
    await hass.config_entries.async_forward_entry_setups(entry, (Platform.CALENDAR,))
    scheduler.async_start()


async def async_migrate_entry(hass: HomeAssistant, entry: ConfigEntry[Scheduler]) -> None:
    """Fill missing defaults for entries created with the calendars-only form."""
    if entry.version > 1:
        raise ConfigEntryError("Unsupported scheduler configuration version")
    if entry.minor_version < 2:
        options = {
            CONF_PRELOAD: DEFAULT_PRELOAD,
            CONF_INTERVAL: DEFAULT_INTERVAL,
            CONF_END_CONTROL: DEFAULT_END_CONTROL,
            CONF_RETRY_INTERVAL: DEFAULT_RETRY_INTERVAL,
            **entry.options,
        }
        options.pop("historic", None)
        hass.config_entries.async_update_entry(
            entry,
            options=options,
            minor_version=2,
        )


async def async_unload_entry(
    hass: HomeAssistant,
    entry: ConfigEntry[Scheduler],
) -> bool:
    """Unload Calendar Scheduler and await its workers."""
    if not await hass.config_entries.async_unload_platforms(entry, (Platform.CALENDAR,)):
        return False
    await entry.runtime_data.async_stop()
    return True


def _async_register_device(
    hass: HomeAssistant,
    entry: ConfigEntry[Scheduler],
) -> None:
    dev_reg = dr.async_get(hass)
    dev_reg.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={(DOMAIN, entry.entry_id)},
        name=entry.title,
        entry_type=dr.DeviceEntryType.SERVICE,
    )
