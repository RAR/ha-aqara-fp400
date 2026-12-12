"""Per-zone occupancy, derived from the tracked targets or the zone's own events."""

from __future__ import annotations

from typing import Any

from homeassistant.components.binary_sensor import BinarySensorDeviceClass, BinarySensorEntity
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from . import SIGNAL_NEW_NODE, FP400ConfigEntry
from .entity import FP400ZoneEntity, follow_zones
from .node import FP400Node


async def async_setup_entry(
    hass: HomeAssistant, entry: FP400ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    """Create one occupancy sensor per zone for every node, now and when nodes appear later."""

    @callback
    def _add(fp: FP400Node) -> None:
        follow_zones(hass, entry, fp, async_add_entities, "binary_sensor", ZoneOccupancySensor)
        follow_zones(
            hass,
            entry,
            fp,
            async_add_entities,
            "binary_sensor",
            SoftwareZoneOccupancySensor,
            lambda fp: {zone.zone_id for zone in fp.software_zones},
        )

    for fp in entry.runtime_data.nodes.values():
        _add(fp)
    entry.async_on_unload(async_dispatcher_connect(hass, SIGNAL_NEW_NODE, _add))


class ZoneOccupancySensor(FP400ZoneEntity, BinarySensorEntity):
    """Someone is in the zone.

    Unlike the device's own zone occupancy (a Matter child endpoint, motion-triggered with a short
    hold time), this stays on for a person sitting still: while live tracking is on it follows the
    tracked targets, otherwise the zone's enter/access and leave events. Off while the room is empty,
    after the configurable off delay.
    """

    _attr_device_class = BinarySensorDeviceClass.OCCUPANCY

    def __init__(self, fp: FP400Node, zone_id: int) -> None:
        super().__init__(fp, zone_id, "occupancy")

    @property
    def is_on(self) -> bool:
        return self.fp.zone_occupied.get(self.zone_id, False)

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        return {
            "zone": self.zone_id,
            "zone_name": self.fp.zone_name(self.zone_id),
            "source": self.fp.zone_occupancy_source,
        }


class SoftwareZoneOccupancySensor(FP400ZoneEntity, BinarySensorEntity):
    """Someone is inside a software zone (a rectangle in cm drawn in the zone card).

    Matched against the tracked positions, so it needs live tracking; it stays off while that is off.
    Goes off after the same configurable delay as the device zones.
    """

    _attr_device_class = BinarySensorDeviceClass.OCCUPANCY
    _kind = "software_zone"

    def __init__(self, fp: FP400Node, zone_id: int) -> None:
        super().__init__(fp, zone_id, "occupancy")

    @property
    def is_on(self) -> bool:
        return self.fp.zone_occupied.get(-self.zone_id, False)

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        zone = next((z for z in self.fp.software_zones if z.zone_id == self.zone_id), None)
        return {
            "zone": self.zone_id,
            "zone_name": (zone.name or None) if zone else None,
            "rectangle": zone.as_dict() if zone else None,
        }
