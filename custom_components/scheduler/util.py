from collections.abc import Callable, Iterable, Iterator
from typing import (
	NamedTuple,
)
from unicodedata import normalize

import probatio

from homeassistant.helpers import (
	area_registry as ar,
	device_registry as dr,
	entity_registry as er,
)
from homeassistant.core import (
	HomeAssistant,
	State,
)

_NAME_SCHEMA = probatio.All(str, str.strip)
_NAME_TRANSLATION = str.maketrans({
	**dict.fromkeys("‘’‚‛ʼ", "'"),
	**dict.fromkeys("“”„‟", '"'),
	**dict.fromkeys("‐‑‒–—―−", "-"),
	# The full-width equivalents of ASCII letters, digits, and punctuation.
	**{codepoint: codepoint - 0xFEE0 for codepoint in range(0xFF01, 0xFF5F)},
})


class ParsedEventSummary(NamedTuple):
	entity_id_or_name: str
	invert: bool
	oneshot: bool


def friendly_name(state: State) -> str:
	try:
		return _NAME_SCHEMA(state.attributes.get('friendly_name', state.name))
	except probatio.Invalid:
		return state.entity_id


def entity_state(hass: HomeAssistant, entity_id_or_name: str) -> State | None:
	"""Find an entity by ID or name, allowing unambiguous typographic variants."""
	entity_id_or_name = entity_id_or_name.strip().lower()

	if (state := hass.states.get(entity_id_or_name)) is not None:
		return state

	if (state := next(_matching_names(hass, entity_id_or_name, str.lower), None)) is not None:
		return state

	matches = {
		state.entity_id: state
		for state in _matching_names(hass, entity_id_or_name, _normalize_name, area_separator=" ")
	}
	return next(iter(matches.values())) if len(matches) == 1 else None


def _normalize_name(name: str) -> str:
	"""Fold typography without removing accents or mapping across writing systems."""
	return " ".join(normalize("NFC", name).translate(_NAME_TRANSLATION).casefold().split())


def _matching_names(
	hass: HomeAssistant, title: str, name_key: Callable[[str], str], *, area_separator: str = ""
) -> Iterator[State]:
	title = name_key(title)
	for state in hass.states.async_all():
		if name_key(friendly_name(state)) == title:
			yield state

	area_reg = ar.async_get(hass)
	for area in area_reg.areas.values():
		prefix = name_key(area.name.strip()) + area_separator
		if not title.startswith(prefix):
			continue

		suffix = title[len(prefix):].strip()
		for entity_id in area_entities(hass, area.id):
			if (state := hass.states.get(entity_id)) and name_key(friendly_name(state)) == suffix:
				yield state


def parse_event_summary(entity_id_or_name: str) -> ParsedEventSummary | None:
	"""Parse the event name"""

	entity_id_or_name = entity_id_or_name.strip()
	if entity_id_or_name.startswith('!'):
		entity_id_or_name = entity_id_or_name[1:]
		invert = True
	else:
		invert = False

	if entity_id_or_name.endswith('+'):
		entity_id_or_name = entity_id_or_name[:-1]
		oneshot = True
	else:
		oneshot = False

	entity_id_or_name = entity_id_or_name.strip()
	if not entity_id_or_name:
		return None

	return ParsedEventSummary(
		entity_id_or_name, invert=invert, oneshot=oneshot
	)


def area_entities(hass: HomeAssistant, area_id: str) -> Iterable[str]:
	"""Return entities for a given area ID or name."""

	ent_reg = er.async_get(hass)
	yield from (
		entry.entity_id for entry in er.async_entries_for_area(ent_reg, area_id)
	)

	dev_reg = dr.async_get(hass)
	# We also need to add entities tied to a device in the area that don't themselves
	# have an area specified since they inherit the area from the device.
	yield from (
		entity.entity_id
		for device in dr.async_entries_for_area(dev_reg, area_id)
		for entity in er.async_entries_for_device(ent_reg, device.id)
		if entity.area_id is None
	)
