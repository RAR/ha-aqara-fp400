"""Per-node state for an Aqara FP400: zones, live targets and vendor commands."""

from __future__ import annotations

import asyncio
import base64
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from functools import partial
from typing import Any

from homeassistant.components.matter.helpers import get_node_device_identifier
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.event import async_call_later
from homeassistant.util import dt as dt_util
from matter_server.client.models.node import MatterNode
from matter_server.common.models import APICommand, EventType, MatterNodeEvent

from .const import (
    ACTIVITY_STATES,
    ATTR_ACTIVITY_STATE,
    ATTR_HUMAN_COUNT,
    ATTR_INSTALL_MODE,
    ATTR_LEARNING_DURATION,
    ATTR_LEARNING_REPORT_TIMEOUT,
    ATTR_MAX_ZONES,
    ATTR_ZONE_ID,
    ATTR_ZONES,
    CLUSTER_BASIC_INFORMATION,
    CLUSTER_CONFIG,
    CLUSTER_GENERAL_DIAGNOSTICS,
    CLUSTER_LOCATION,
    CLUSTER_OCCUPANCY_SENSING,
    CLUSTER_RADAR,
    DOMAIN,
    EVENT_LOCATION_INFO,
    EVENT_MOTION_DETECTED,
    GRID_COLS,
    GRID_ROWS,
    INSTALL_MODE_TOP,
    INVERTED_REGIONS,
    LEARNING_DEFAULT_S,
    LEARNING_MARGIN_S,
    LOCATION_RENEW_S,
    LOCATION_STOP_S,
    LOCATION_SUBSCRIPTION_S,
    LOGGER,
    MAX_SOFTWARE_ZONES,
    MAX_ZONES,
    MOTION_EVENTS,
    MOTION_PRESENCE,
    MOTION_UNRECOGNIZED,
    REGIONS,
    SENSOR_ENDPOINT,
    SOFTWARE_ZONE_TARGETS_ALL,
    SOFTWARE_ZONE_TARGETS_PEOPLE,
    TARGET_HOLD_DEFAULT_S,
    TARGET_POSTURES,
    TARGET_TYPES,
    TARGETS_EXPIRE_S,
    WATCHED_ATTRIBUTES,
    ZONE_OFF_DELAY_DEFAULT_S,
    ZONE_POLL_S,
    cell_from_position,
    cells_to_mask,
    mask_to_cells,
    to_bytes,
)


@dataclass
class Zone:
    """A detection zone."""

    zone_id: int
    cells: list[list[int]]
    # field 3 of the zone struct: per Aqara's extension this enables proximity detection for the zone, it does not
    # switch the zone off (it was exposed as `enabled` before 1.3.6)
    proximity_detection: bool = True
    zone_type: int = 0

    def as_dict(self) -> dict[str, Any]:
        """Dict for entity attributes / service responses."""
        return {
            "id": self.zone_id,
            "type": self.zone_type,
            "proximity_detection": self.proximity_detection,
            "cells": self.cells,
        }

    def as_payload(self) -> dict[str, Any]:
        """Struct as the Matter server expects it (field labels of the vendor cluster).

        The server renamed the struct fields in matterjs-server#1269 (1.5.6); both spellings are
        sent because the server maps the labels it knows and ignores the rest, so one payload
        works on either side of the rename.
        """
        mask = cells_to_mask(tuple(c) for c in self.cells)
        return {
            "zoneId": self.zone_id,
            "zoneType": self.zone_type,
            "zoneBitmask": mask,
            "zoneProximityDetectionEnable": self.proximity_detection,
            "cells": mask,  # label before matterjs-server 1.5.6
            "enabled": self.proximity_detection,  # label before matterjs-server 1.5.6
        }


@dataclass
class SoftwareZone:
    """A rectangle in cm, in the sensor's own x/y frame, kept by Home Assistant rather than the device."""

    zone_id: int
    x0: int
    y0: int
    x1: int
    y1: int
    name: str = ""
    off_delay: float | None = None  # seconds; None follows the shared zone off delay
    targets: str = SOFTWARE_ZONE_TARGETS_PEOPLE  # which targets count, see SOFTWARE_ZONE_TARGETS

    def contains(self, x: int, y: int) -> bool:
        """True when the position is inside the rectangle (edges included)."""
        return self.x0 <= x <= self.x1 and self.y0 <= y <= self.y1

    def counts(self, target: Target) -> bool:
        """True when the target is one this zone counts and it is inside the rectangle."""
        return (target.is_person or self.targets == SOFTWARE_ZONE_TARGETS_ALL) and self.contains(target.x, target.y)

    def as_dict(self) -> dict[str, Any]:
        """Dict for the zones sensor attributes and for storage."""
        return {
            "id": self.zone_id,
            "name": self.name,
            "x0": self.x0,
            "y0": self.y0,
            "x1": self.x1,
            "y1": self.y1,
            "off_delay": self.off_delay,
            "targets": self.targets,
        }


@dataclass
class Target:
    """One tracked person from a LocationInfo event."""

    target_id: int
    x: int
    y: int
    row: int
    col: int
    activity: str
    zone_id: int | None
    kind: str = "person"
    dynamic_points: int | None = None
    micro_motion_points: int | None = None
    tracking_state: int | None = None
    posture: str | None = None

    @property
    def is_person(self) -> bool:
        """False for targets the device classified as not a person (fan, pet, other)."""
        return self.kind in ("person", "child")

    @property
    def zones(self) -> list[int]:
        """Zone ids the target is inside (the device reports one)."""
        return [] if self.zone_id is None else [self.zone_id]

    def as_dict(self) -> dict[str, Any]:
        """Dict for entity attributes."""
        return {
            "id": self.target_id,
            "x": self.x,
            "y": self.y,
            "row": self.row,
            "col": self.col,
            "activity": self.activity,
            "type": self.kind,
            "posture": self.posture,
            "dynamic_points": self.dynamic_points,
            "micro_motion_points": self.micro_motion_points,
            "tracking_state": self.tracking_state,
            "zones": self.zones,
        }


def _get(data: dict, *keys: str | int, default: Any = None) -> Any:
    """Read a struct field that may be keyed by label, by tag or by tag string."""
    for key in keys:
        if key in data:
            return data[key]
        if str(key) in data:
            return data[str(key)]
    return default


def _event_payload(data: Any) -> Any:
    """Unwrap the event data variants delivered by the different servers."""
    if isinstance(data, dict) and "TLVValue" in data:
        return data["TLVValue"]
    return data


def _zone_signature(zones: list[Zone]) -> list[tuple[int, int, bool, tuple[tuple[int, int], ...]]]:
    return sorted(
        (z.zone_id, z.zone_type, z.proximity_detection, tuple(tuple(c) for c in sorted(z.cells))) for z in zones
    )


def parse_zone(raw: Any) -> Zone | None:
    """Parse one entry of the Zones attribute."""
    if not isinstance(raw, dict):
        return None
    zone_id = _get(raw, "zoneId", "zoneID", 0)
    mask = _get(raw, "zoneBitmask", "cells", 2)
    if zone_id is None or mask is None:
        return None
    return Zone(
        zone_id=int(zone_id),
        cells=mask_to_cells(to_bytes(mask)),
        proximity_detection=bool(_get(raw, "zoneProximityDetectionEnable", "enabled", 3, default=True)),
        zone_type=int(_get(raw, "zoneType", 1, default=0) or 0),
    )


def parse_target(raw: Any, *, ceiling: bool = False) -> Target | None:
    """Parse one entry of the Location event (``ceiling``: the unit is top-mounted, see cell_from_position).

    Fields are read by Aqara's names (matterjs-server PR #1298), by the names earlier servers used and by tag.
    Fields 3 to 5 are the tracking packet: dynamic point-cloud points, micro-motion point-cloud points and a
    packed tracking state (firmware 1.1.8.2 sent a grid cell, an activity and a fall flag there instead). The
    cell comes from x/y. A target counts as still while its dynamic point count is 0: per Aqara (PR #1298) that
    count is above 0 for any noticeable movement, including moving in place, and 0 for micro-motion only such as
    sitting quietly. (On 1.1.8.2 field 3 is a grid index, so such a unit always reads as active.)
    """
    if not isinstance(raw, dict):
        return None
    x = int(_get(raw, "targetXCoordinate", "x", 1, default=0) or 0)
    y = int(_get(raw, "targetYCoordinate", "y", 2, default=0) or 0)
    row, col = cell_from_position(x, y, ceiling=ceiling)
    dynamic = _int_or_none(_get(raw, "dynPnts", "targetZCoordinate", "cell", 3, default=None))
    posture = _int_or_none(_get(raw, "targetPosture", "zoneId", 7, default=None))
    return Target(
        target_id=int(_get(raw, "targetId", "targetID", 0, default=0) or 0),
        x=x,
        y=y,
        row=row,
        col=col,
        activity="unknown" if dynamic is None else ("still" if dynamic == 0 else "active"),
        zone_id=_zone_id(_get(raw, "targetZoneId", "inZoneID", "inZoneId", "zoneMask", 8, default=None)),
        kind=TARGET_TYPES.get(int(_get(raw, "targetType", "postureState", 6, default=0) or 0), "unknown"),
        dynamic_points=dynamic,
        micro_motion_points=_int_or_none(_get(raw, "mmsPnts", "targetVelocity", "activityState", 4, default=None)),
        tracking_state=_int_or_none(
            _get(raw, "trackingState", "targetSignalToNoiseRatio", "signalToNoiseRatio", "fallState", 5, default=None)
        ),
        posture=None if posture is None else TARGET_POSTURES.get(posture),
    )


def _int_or_none(value: Any) -> int | None:
    return int(value) if isinstance(value, int | float) else None


def _zone_id(value: Any) -> int | None:
    """Field 8 of a target is the id of the zone it is in; absent or 0/255 means none."""
    if value is None:
        return None
    value = int(value)
    return value if 1 <= value <= MAX_ZONES else None


@dataclass
class FP400Node:
    """State and commands for one FP400 node."""

    hass: HomeAssistant
    node: MatterNode
    matter_client: Any
    zones: list[Zone] = field(default_factory=list)
    targets: list[Target] = field(default_factory=list)
    targets_updated: datetime | None = None
    last_motion: str | None = None
    last_motion_zone: int | None = None
    last_motion_at: datetime | None = None
    zone_motion: dict[int, tuple[str, datetime]] = field(default_factory=dict)  # zone id -> (event, when)
    zone_names: dict[int, str] = field(default_factory=dict)
    save_zone_names: Callable[[dict[int, str]], None] | None = None
    software_zones: list[SoftwareZone] = field(default_factory=list)
    save_software_zones: Callable[[list[SoftwareZone]], None] | None = None
    learning_until: datetime | None = None
    learning_finished_at: datetime | None = None
    learning_zones: int | None = None  # zones on the device after the last learning run
    live_tracking: bool = False
    # Per-zone occupancy (binary sensors): the reported state, what the zone's own events last said, and
    # the delay before a zone is reported empty.
    zone_occupied: dict[int, bool] = field(default_factory=dict)
    zone_event_presence: dict[int, bool] = field(default_factory=dict)
    zone_off_delay_s: float = ZONE_OFF_DELAY_DEFAULT_S
    target_hold_s: float = TARGET_HOLD_DEFAULT_S
    _zone_off_unsubs: dict[int, Callable[[], None]] = field(default_factory=dict)
    zones_pending: bool = False
    zones_error: str | None = None
    regions: dict[str, list[list[int]]] = field(default_factory=dict)
    regions_pending: dict[str, bool] = field(default_factory=dict)
    regions_error: dict[str, str | None] = field(default_factory=dict)
    _listeners: list[Callable[[], None]] = field(default_factory=list)
    _target_listeners: list[Callable[[], None]] = field(default_factory=list)
    _unsubscribe: list[Callable[[], None]] = field(default_factory=list)
    _renew_task: asyncio.Task | None = None
    _expire_targets_unsub: Callable[[], None] | None = None
    _learning_unsub: Callable[[], None] | None = None
    _zone_task: asyncio.Task | None = None
    _renew_now: asyncio.Event = field(default_factory=asyncio.Event)
    _was_available: bool = True
    _renew_failing: bool = False
    _unrecognized_motion_codes: set[int] = field(default_factory=set)

    @property
    def node_id(self) -> int:
        """Matter node id."""
        return self.node.node_id

    @property
    def name(self) -> str:
        """Device name from Basic Information."""
        attrs = self.node.node_data.attributes
        return attrs.get("0/40/5") or attrs.get("0/40/3") or f"FP400 {self.node_id}"

    @property
    def device_identifier(self) -> tuple[str, str]:
        """Identifier of the HA device the Matter integration created for this node."""
        return get_node_device_identifier(self.matter_client.server_info, self.node_id)

    @property
    def own_identifier(self) -> tuple[str, str]:
        """Identifier of this integration's device for the node."""
        return (DOMAIN, str(self.node_id))

    @property
    def device_info(self) -> DeviceInfo:
        """Own device, linked to the Matter device (a device belongs to one config entry)."""
        attrs = self.node.node_data.attributes
        matter_devices = dr.async_get(self.hass).async_get_devices(identifiers={self.device_identifier})
        matter_device = next(iter(matter_devices), None)
        return DeviceInfo(
            identifiers={self.own_identifier},
            name=f"{self.name} radar",
            manufacturer=attrs.get("0/40/1"),
            model=attrs.get("0/40/3"),
            via_device_id=matter_device.id if matter_device else None,
        )

    @property
    def max_zones(self) -> int:
        """Zone limit reported by the device."""
        return int(self._attr(SENSOR_ENDPOINT, CLUSTER_CONFIG, ATTR_MAX_ZONES) or MAX_ZONES)

    def zone_name(self, zone_id: int) -> str | None:
        """User-given name of a zone (names live in Home Assistant; the device has no name field)."""
        return self.zone_names.get(zone_id) or None

    @callback
    def set_zone_name(self, zone_id: int, name: str) -> None:
        """Name a zone; an empty name clears it."""
        if name:
            self.zone_names[zone_id] = name
        else:
            self.zone_names.pop(zone_id, None)
        if self.save_zone_names is not None:
            self.save_zone_names(dict(self.zone_names))
        self._notify()

    @callback
    def set_software_zones(self, zones: list[SoftwareZone]) -> None:
        """Replace the software zones (rectangles are put in min/max order)."""
        ids = [zone.zone_id for zone in zones]
        if len(set(ids)) != len(ids):
            raise ValueError("software zone ids must be unique")
        if len(zones) > MAX_SOFTWARE_ZONES:
            raise ValueError(f"at most {MAX_SOFTWARE_ZONES} software zones are supported")
        old = {z.zone_id: z for z in self.software_zones}
        new = sorted(
            (
                SoftwareZone(
                    z.zone_id,
                    min(z.x0, z.x1),
                    min(z.y0, z.y1),
                    max(z.x0, z.x1),
                    max(z.y0, z.y1),
                    z.name,
                    z.off_delay,
                    z.targets,
                )
                for z in zones
            ),
            key=lambda z: z.zone_id,
        )
        for zone in new:
            if zone.x1 <= zone.x0 or zone.y1 <= zone.y0:
                raise ValueError(f"software zone {zone.zone_id} has no area")
        self.software_zones = new
        for zone in new:  # a wait armed with the old delay, rectangle or targets must not outlive the change
            before = old.get(zone.zone_id)
            if before is not None and (
                before.off_delay,
                before.x0,
                before.y0,
                before.x1,
                before.y1,
                before.targets,
            ) != (zone.off_delay, zone.x0, zone.y0, zone.x1, zone.y1, zone.targets):
                self._cancel_zone_off(-zone.zone_id)
        if self.save_software_zones is not None:
            self.save_software_zones(list(self.software_zones))
        self._update_zone_occupancy()
        self._notify()

    @property
    def activity_state(self) -> str:
        """Overall activity state."""
        value = self._attr(SENSOR_ENDPOINT, CLUSTER_LOCATION, ATTR_ACTIVITY_STATE)
        return ACTIVITY_STATES.get(int(value or 0), "unknown")

    @property
    def human_count(self) -> int | None:
        """CurrentHumanCount; 255 means unknown."""
        value = self._attr(SENSOR_ENDPOINT, CLUSTER_RADAR, ATTR_HUMAN_COUNT)
        if value is None or int(value) == 255:
            return None
        return int(value)

    def zone_endpoints(self) -> dict[int, int]:
        """Map zone id -> child endpoint id."""
        result = {}
        for path, value in self.node.node_data.attributes.items():
            endpoint, cluster, attribute = (int(x) for x in path.split("/"))
            if cluster == CLUSTER_RADAR and attribute == ATTR_ZONE_ID and endpoint != SENSOR_ENDPOINT:
                result[int(value)] = endpoint
        return result

    def _attr(self, endpoint: int, cluster: int, attribute: int) -> Any:
        return self.node.node_data.attributes.get(f"{endpoint}/{cluster}/{attribute}")

    def config_attr(self, attribute: int) -> Any:
        """Read a cached AmbientSensingConfiguration attribute."""
        return self._attr(SENSOR_ENDPOINT, CLUSTER_CONFIG, attribute)

    async def async_write_config(self, attribute: int, value: Any) -> None:
        """Write an AmbientSensingConfiguration attribute and mirror it into the cache."""
        result = await self._send(
            APICommand.WRITE_ATTRIBUTE,
            node_id=self.node_id,
            attribute_path=f"{SENSOR_ENDPOINT}/{CLUSTER_CONFIG}/{attribute}",
            value=value,
        )
        for entry in result or []:
            status = entry.get("Status") if isinstance(entry, dict) else None
            if status not in (None, 0):
                raise HomeAssistantError(f"{self.name}: device rejected the write (status {status})")
        self.node.node_data.attributes[f"{SENSOR_ENDPOINT}/{CLUSTER_CONFIG}/{attribute}"] = value
        self._notify()

    # ---- lifecycle -------------------------------------------------------

    async def async_start(self) -> None:
        """Subscribe to node events and attribute updates."""
        self._refresh_zones()
        self._refresh_regions()
        self.hass.async_create_background_task(self._async_initial_zones(), f"{self.name} read zones")
        self._zone_task = self.hass.async_create_background_task(
            self._zone_poll_loop(), f"{self.name} poll zones and regions"
        )
        self._unsubscribe.append(
            self.matter_client.subscribe_events(
                callback=self._on_node_event,
                event_filter=EventType.NODE_EVENT,
                node_filter=self.node_id,
            )
        )
        for cluster, attribute in WATCHED_ATTRIBUTES:
            self._unsubscribe.append(
                self.matter_client.subscribe_events(
                    callback=partial(self._on_attribute_updated, cluster, attribute),
                    event_filter=EventType.ATTRIBUTE_UPDATED,
                    node_filter=self.node_id,
                    attr_path_filter=f"{SENSOR_ENDPOINT}/{cluster}/{attribute}",
                )
            )
        self._was_available = self.node.available
        self._unsubscribe.append(
            self.matter_client.subscribe_events(
                callback=self._on_node_updated,
                event_filter=EventType.NODE_UPDATED,
                node_filter=self.node_id,
            )
        )

    async def async_stop(self) -> None:
        """Tear down subscriptions and the renew task."""
        for unsub in self._unsubscribe:
            unsub()
        self._unsubscribe.clear()
        if self._zone_task:
            self._zone_task.cancel()
            self._zone_task = None
        # Stop the stream without touching live_tracking: notifying here would write the
        # switch "off" right before it is removed, and that is the state a reload restores.
        if self._renew_task:
            self._renew_task.cancel()
            self._renew_task = None
        self._cancel_target_expiry()
        if self._learning_unsub is not None:
            self._learning_unsub()
            self._learning_unsub = None
        for unsub in self._zone_off_unsubs.values():
            unsub()
        self._zone_off_unsubs.clear()

    @callback
    def add_listener(self, listener: Callable[[], None], targets: bool = False) -> Callable[[], None]:
        """Register an entity update callback; `targets` ones also follow the position stream."""
        listeners = self._target_listeners if targets else self._listeners
        listeners.append(listener)

        def _remove() -> None:
            listeners.remove(listener)

        return _remove

    @callback
    def _notify(self) -> None:
        self._update_zone_occupancy()
        for listener in (*self._listeners, *self._target_listeners):
            listener()

    @callback
    def _notify_targets(self) -> None:
        """Position updates arrive ~7/s; only wake the entities that show them, unless a zone's occupancy changed."""
        if self._update_zone_occupancy():
            self._notify()
            return
        for listener in self._target_listeners:
            listener()

    # ---- per-zone occupancy ----------------------------------------------

    @property
    def zone_occupancy_source(self) -> str:
        """Where the per-zone occupancy comes from: tracked targets while live tracking is on, else zone events."""
        return "tracking" if self.live_tracking else "events"

    def _zone_has_person(self, zone: Zone) -> bool:
        """True while a tracked person is inside the zone (the device's zone id, or the position's cell)."""
        cells = {(row, col) for row, col in zone.cells}
        return any(t.is_person and (t.zone_id == zone.zone_id or (t.row, t.col) in cells) for t in self.targets)

    @callback
    def _update_zone_occupancy(self) -> bool:
        """Recompute every zone's occupancy; True when a reported state changed.

        Occupied while a tracked person is in the zone (live tracking on; the targets are dropped when
        the device reports the room empty) or, with live tracking off, after the zone's own enter event
        while the device reports the room occupied. Going empty is delayed by zone_off_delay_s;
        presence in the meantime cancels it.
        """
        changed = False
        # Software zones share these tables under their negated id (device zone ids are 1..8).
        zone_ids = {zone.zone_id for zone in self.zones} | {-zone.zone_id for zone in self.software_zones}
        for zone_id in [z for z in self.zone_occupied if z not in zone_ids]:  # zone deleted
            self._cancel_zone_off(zone_id)
            self.zone_occupied.pop(zone_id)
            self.zone_event_presence.pop(zone_id, None)
            changed = True
        for zone_id in [z for z in self.zone_motion if z not in zone_ids]:
            # A zone created later with the same id is a different zone: it starts without a last motion.
            del self.zone_motion[zone_id]
        room_occupied = self._room_occupied
        presence = []
        for zone in self.zones:
            if self.live_tracking:
                present = self._zone_has_person(zone)
            else:
                present = room_occupied and self.zone_event_presence.get(zone.zone_id, False)
            presence.append((zone.zone_id, present))
        for soft in self.software_zones:  # positions only: nothing to match without the stream
            present = self.live_tracking and any(soft.counts(t) for t in self.targets)
            presence.append((-soft.zone_id, present))
        for zone_id, present in presence:
            reported = self.zone_occupied.get(zone_id, False)
            if present:
                self._cancel_zone_off(zone_id)
                if not reported:
                    self.zone_occupied[zone_id] = True
                    changed = True
            elif reported and zone_id not in self._zone_off_unsubs:
                delay = self._off_delay(zone_id)
                if delay <= 0:
                    self.zone_occupied[zone_id] = False
                    changed = True
                else:
                    self._zone_off_unsubs[zone_id] = async_call_later(
                        self.hass, delay, partial(self._zone_off, zone_id)
                    )
            elif not reported and zone_id not in self.zone_occupied:
                self.zone_occupied[zone_id] = False
                changed = True
        return changed

    def _off_delay(self, zone_id: int) -> float:
        """Seconds a zone stays on after the last sign of someone: its own for a software zone, else the shared one."""
        if zone_id < 0:
            soft = next((z for z in self.software_zones if z.zone_id == -zone_id), None)
            if soft is not None and soft.off_delay is not None:
                return soft.off_delay
        return self.zone_off_delay_s

    @callback
    def _cancel_zone_off(self, zone_id: int) -> None:
        if unsub := self._zone_off_unsubs.pop(zone_id, None):
            unsub()

    @callback
    def _zone_off(self, zone_id: int, _now: datetime) -> None:
        """The off delay ran out without presence returning (presence cancels the timer)."""
        self._zone_off_unsubs.pop(zone_id, None)
        if self.zone_occupied.get(zone_id):
            self.zone_occupied[zone_id] = False
            self._notify()

    @callback
    def set_zone_off_delay(self, seconds: float) -> None:
        """Change the off delay; a shorter one is applied to zones already waiting to go empty."""
        self.zone_off_delay_s = max(0.0, seconds)
        for zone_id in list(self._zone_off_unsubs):
            if zone_id < 0 and any(z.zone_id == -zone_id and z.off_delay is not None for z in self.software_zones):
                continue  # a software zone with its own delay does not follow the shared one
            self._cancel_zone_off(zone_id)
        self._notify()

    @callback
    def _clear_targets(self) -> None:
        """Drop positions that no longer describe the room (no stream, or nobody there)."""
        self._cancel_target_expiry()
        if self.targets:
            self.targets = []
            self.targets_updated = dt_util.utcnow()

    @property
    def _room_occupied(self) -> bool:
        # Unknown (not reported yet) counts as occupied: never expire positions on a guess.
        occupied = self._attr(SENSOR_ENDPOINT, CLUSTER_OCCUPANCY_SENSING, 0)
        return occupied is None or bool(occupied)

    @property
    def _targets_stale(self) -> bool:
        """True while the device says nobody is there, so nothing vouches for the positions."""
        if not self._room_occupied:
            return True
        # With a hold, a people count of 0 no longer drops the positions at once; it starts the hold.
        return self.target_hold_s > 0 and self.human_count == 0

    @property
    def _targets_expire_s(self) -> float:
        return self.target_hold_s if self.target_hold_s > 0 else TARGETS_EXPIRE_S

    @callback
    def _schedule_target_expiry(self) -> None:
        """While the device reports nobody, expire positions the stream stops refreshing.

        The occupancy clear runs when the room empties, but a LocationInfo frame can still
        arrive right after it (seen ~0.1 s later); without this, that target stays forever.
        With a target hold set, this is also what ends the hold: it runs from the moment the
        device reports nobody, and every frame after that restarts it.
        """
        self._cancel_target_expiry()
        if self.targets and self._targets_stale:
            self._expire_targets_unsub = async_call_later(self.hass, self._targets_expire_s, self._expire_targets)

    @callback
    def _cancel_target_expiry(self) -> None:
        if self._expire_targets_unsub:
            self._expire_targets_unsub()
            self._expire_targets_unsub = None

    @callback
    def _expire_targets(self, _now: datetime) -> None:
        self._expire_targets_unsub = None
        if self._targets_stale:
            LOGGER.debug(
                "%s: no position update for %ss while the device reports nobody; dropping targets",
                self.name,
                self._targets_expire_s,
            )
            self._clear_targets()
            self._notify()

    @callback
    def set_target_hold(self, seconds: float) -> None:
        """Change how long the last positions are kept after the device reports nobody (0 = not at all)."""
        self.target_hold_s = max(0.0, seconds)
        if self.target_hold_s <= 0 and self.human_count == 0:
            self._clear_targets()  # what the people count of 0 would have done without a hold
        else:
            self._schedule_target_expiry()
        self._notify()

    # ---- incoming data ---------------------------------------------------

    async def async_read_zones(self) -> list[Zone] | None:
        """Read the zone list from the device; the server's subscription cache misses its changes."""
        path = f"{SENSOR_ENDPOINT}/{CLUSTER_CONFIG}/{ATTR_ZONES}"
        try:
            result = await self.matter_client.read_attribute(self.node_id, path)
        except Exception as err:
            LOGGER.debug("%s: reading zones failed: %s", self.name, err)
            return None
        if not isinstance(result, dict) or path not in result:
            return None
        self.node.node_data.attributes[path] = result[path]
        return sorted(
            (z for z in (parse_zone(item) for item in result[path] or []) if z is not None), key=lambda z: z.zone_id
        )

    async def _async_initial_zones(self) -> None:
        if (zones := await self.async_read_zones()) is not None:
            self.zones = zones
            self._notify()
        await self.async_read_regions()
        self._notify()

    async def _zone_poll_loop(self) -> None:
        """Re-read zones periodically so changes made in the Aqara app show up.

        The device does not report zone (attribute 16) changes to the server's
        subscription, so nothing else notices when zones are edited elsewhere.
        """
        while True:
            await asyncio.sleep(ZONE_POLL_S)
            try:
                if self.zones_pending:
                    continue  # a local write is being verified; don't fight it
                zones = await self.async_read_zones()
                # re-check after the await: a local write may have started meanwhile
                if self.zones_pending or zones is None:
                    continue
                if _zone_signature(zones) != _zone_signature(self.zones):
                    self.zones = zones
                    self._notify()
                before = {k: list(v) for k, v in self.regions.items()}
                await self.async_read_regions()
                if self.regions != before:
                    self._notify()
            except asyncio.CancelledError:
                raise
            except Exception:
                LOGGER.exception("%s: zone/region poll failed", self.name)

    async def _async_verify_zones(self, expected: list[Zone]) -> None:
        """Poll the device until its zone list matches what was written (it applies changes lazily)."""
        want = _zone_signature(expected)
        got: list[Zone] | None = None
        for delay in (0.5, 1, 1.5, 2, 2, 3, 3, 4):
            await asyncio.sleep(delay)
            got = await self.async_read_zones()
            if got is not None and _zone_signature(got) == want:
                self.zones, self.zones_pending, self.zones_error = got, False, None
                self._notify()
                return
        self.zones_pending = False
        if got is None:
            self.zones_error = "could not read the zones back from the device"
        else:
            self.zones = got
            self.zones_error = "device kept a different zone list"
        LOGGER.warning("%s: %s", self.name, self.zones_error)
        self._notify()

    async def _async_apply_zones(self, zones: list[Zone]) -> None:
        """Show the written zones immediately and confirm them in the background."""
        self.zones = sorted(zones, key=lambda zone: zone.zone_id)
        self.zones_pending, self.zones_error = True, None
        self._notify()
        self.hass.async_create_background_task(self._async_verify_zones(self.zones), f"{self.name} verify zones")

    @callback
    def _refresh_zones(self) -> None:
        raw = self._attr(SENSOR_ENDPOINT, CLUSTER_CONFIG, ATTR_ZONES) or []
        zones = [zone for zone in (parse_zone(item) for item in raw) if zone is not None]
        self.zones = sorted(zones, key=lambda zone: zone.zone_id)

    # ---- regions (entry/exit, interference, monitoring) -------------------

    @staticmethod
    def _region_cells(key: str, mask: bytes) -> list[list[int]]:
        """The cells this region means, inverting the ones the device stores as exclusions."""
        cells = mask_to_cells(mask)
        if key not in INVERTED_REGIONS:
            return cells
        excluded = {(r, c) for r, c in cells}
        return [[r, c] for r in range(GRID_ROWS) for c in range(GRID_COLS) if (r, c) not in excluded]

    @staticmethod
    def _region_mask(key: str, cells: list[list[int]]) -> bytes:
        """The bitmask to write for a region's cells (complemented for inverted regions)."""
        points = {(int(r), int(c)) for r, c in cells}
        if key in INVERTED_REGIONS:
            points = {(r, c) for r in range(GRID_ROWS) for c in range(GRID_COLS)} - points
        return cells_to_mask(points)

    @callback
    def _refresh_regions(self) -> None:
        """Decode the cached region bitmasks into cell lists."""
        for key in REGIONS:
            self._refresh_region(key)

    @callback
    def _refresh_region(self, key: str) -> None:
        raw = self._attr(SENSOR_ENDPOINT, CLUSTER_CONFIG, REGIONS[key])
        self.regions[key] = self._region_cells(key, to_bytes(raw)) if raw else []

    async def async_read_regions(self) -> None:
        """Read the region bitmasks from the device (subscription misses their changes)."""
        for key, attribute in REGIONS.items():
            path = f"{SENSOR_ENDPOINT}/{CLUSTER_CONFIG}/{attribute}"
            try:
                result = await self.matter_client.read_attribute(self.node_id, path)
            except Exception as err:
                LOGGER.debug("%s: reading region %s failed: %s", self.name, key, err)
                continue
            if isinstance(result, dict) and path in result:
                self.node.node_data.attributes[path] = result[path]
                if not self.regions_pending.get(key):
                    self.regions[key] = self._region_cells(key, to_bytes(result[path])) if result[path] else []

    async def async_set_region(self, key: str, cells: list[list[int]]) -> None:
        """Write a region; show it immediately and confirm in the background."""
        if key not in REGIONS:
            raise ValueError(f"unknown region {key!r}; expected one of {', '.join(REGIONS)}")
        if key in INVERTED_REGIONS and not cells:
            # "Clear" on the monitoring range means the full grid, never "monitor nothing"
            # (the device would then see nobody at all).
            cells = [[r, c] for r in range(GRID_ROWS) for c in range(GRID_COLS)]
        mask = self._region_mask(key, cells)
        path = f"{SENSOR_ENDPOINT}/{CLUSTER_CONFIG}/{REGIONS[key]}"
        previous = self.node.node_data.attributes.get(path)
        self.regions[key] = self._region_cells(key, mask)
        self.regions_pending[key] = True
        self.regions_error[key] = None
        self._notify()
        try:
            await self.async_write_config(REGIONS[key], base64.b64encode(mask).decode())
        except Exception as err:
            # Show what the device really has, not the rejected drawing.
            self._refresh_region(key)
            self.regions_pending[key] = False
            self.regions_error[key] = str(err)
            self._notify()
            raise
        self.hass.async_create_background_task(
            self._async_verify_region(key, mask, previous), f"{self.name} verify region {key}"
        )

    async def _async_verify_region(self, key: str, expected: bytes, previous: Any) -> None:
        want = self._region_cells(key, expected)
        path = f"{SENSOR_ENDPOINT}/{CLUSTER_CONFIG}/{REGIONS[key]}"
        got = None
        for delay in (0.5, 1, 1.5, 2, 3):
            await asyncio.sleep(delay)
            try:
                result = await self.matter_client.read_attribute(self.node_id, path)
            except Exception:
                continue
            got = result.get(path) if isinstance(result, dict) else None
            if got is not None and self._region_cells(key, to_bytes(got)) == want:
                self.node.node_data.attributes[path] = got
                self.regions[key], self.regions_pending[key], self.regions_error[key] = want, False, None
                self._notify()
                return
        self.regions_pending[key] = False
        if got is None:
            # Nothing read back: fall back to the last value we knew the device had
            # (the successful write mirrored the new one into the cache).
            self.node.node_data.attributes[path] = previous
            self.regions_error[key] = "could not read the region back from the device"
            self._refresh_region(key)
        else:
            # The device kept something else; show that rather than the drawing.
            self.node.node_data.attributes[path] = got
            self._refresh_region(key)
            self.regions_error[key] = "device kept a different region"
        LOGGER.warning("%s: region %s did not read back as written: %s", self.name, key, self.regions_error[key])
        self._notify()

    @callback
    def _on_attribute_updated(self, cluster: int, attribute: int, event: EventType, value: Any) -> None:
        # The client runs subscribers inside its listen loop: an exception here drops the
        # whole server connection, so never let one escape.
        try:
            # The client only stores pushed values for clusters it knows, so vendor attributes
            # would stay at the last snapshot forever; keep the raw cache current ourselves.
            self.node.node_data.attributes[f"{SENSOR_ENDPOINT}/{cluster}/{attribute}"] = value
            self._handle_attribute_updated(cluster, attribute)
        except Exception:
            LOGGER.exception("%s: failed to handle update of %s/%s = %s", self.name, cluster, attribute, value)

    @callback
    def _on_node_updated(self, event: EventType, node: MatterNode) -> None:
        """The device came back (reboot, Thread hiccup): its location subscription is gone."""
        available = bool(getattr(node, "available", True))
        if available and not self._was_available:
            LOGGER.debug("%s: device reconnected", self.name)
            self._kick_location_renew()
        changed = available != self._was_available
        self._was_available = available
        if changed:
            self._notify()  # entities follow the device's availability

    @callback
    def _kick_location_renew(self) -> None:
        if self.live_tracking:
            self._renew_now.set()

    @callback
    def _on_node_event(self, event: EventType, data: MatterNodeEvent) -> None:
        try:
            self._handle_node_event(data)
        except Exception:
            LOGGER.exception("%s: failed to handle node event %s", self.name, data)

    def _handle_attribute_updated(self, cluster: int, attribute: int) -> None:
        # _on_attribute_updated has stored the new value in node_data; read it from there.
        if cluster == CLUSTER_OCCUPANCY_SENSING and not self._attr(SENSOR_ENDPOINT, cluster, 0):
            # Nobody is in any zone any more, whatever the last enter/access event said.
            self.zone_event_presence.clear()
        if (cluster == CLUSTER_RADAR and attribute == ATTR_HUMAN_COUNT and self.human_count == 0) or (
            cluster == CLUSTER_OCCUPANCY_SENSING and not self._attr(SENSOR_ENDPOINT, cluster, 0)
        ):
            # The stream has no "room is empty" message: the last positions would stay forever.
            if self.target_hold_s > 0:
                # The device also reports nobody for someone sitting still, and sends no positions
                # while they do: keep the last ones for the hold time instead.
                self._schedule_target_expiry()
            else:
                self._clear_targets()
            self._notify()
            return
        if cluster == CLUSTER_OCCUPANCY_SENSING or (cluster == CLUSTER_RADAR and attribute == ATTR_HUMAN_COUNT):
            self._schedule_target_expiry()  # somebody again: the stream's positions are current
        if cluster == CLUSTER_CONFIG and attribute == ATTR_ZONES:
            if not self.zones_pending:  # a local write is being verified; don't show the old list
                self._refresh_zones()
        elif cluster == CLUSTER_CONFIG and attribute in REGIONS.values():
            key = next(k for k, a in REGIONS.items() if a == attribute)
            if not self.regions_pending.get(key):
                raw = self._attr(SENSOR_ENDPOINT, CLUSTER_CONFIG, attribute)
                self.regions[key] = self._region_cells(key, to_bytes(raw)) if raw else []
        self._notify()

    def _handle_node_event(self, data: MatterNodeEvent) -> None:
        payload = _event_payload(data.data)
        if data.cluster_id in (CLUSTER_BASIC_INFORMATION, CLUSTER_GENERAL_DIAGNOSTICS) and data.event_id == 0:
            # basicInformation.startUp / generalDiagnostics.bootReason: the device rebooted
            LOGGER.info("%s: device rebooted; renewing the location stream", self.name)
            self._kick_location_renew()
            return
        if data.cluster_id == CLUSTER_LOCATION and data.event_id == EVENT_LOCATION_INFO:
            if data.endpoint_id != SENSOR_ENDPOINT:
                return
            raw_targets = _get(payload, "location", "targets", 0, default=[]) if isinstance(payload, dict) else []
            ceiling = self.config_attr(ATTR_INSTALL_MODE) == INSTALL_MODE_TOP
            parsed = (parse_target(item, ceiling=ceiling) for item in raw_targets or [])
            fresh = [t for t in parsed if t is not None]
            if fresh or self.target_hold_s <= 0:
                self.targets = fresh
                self.targets_updated = dt_util.utcnow()
                self._schedule_target_expiry()
            else:
                # With a hold, an empty frame keeps the targets that were still in their last frame: the
                # device can end the track of someone who stays put (in #33 a seated person lying down),
                # while someone walking out is active in their last frame and goes at once. The hold
                # then decides; an empty frame does not restart it, so repeated ones cannot keep a target.
                held = [t for t in self.targets if t.activity == "still"]
                if held != self.targets:
                    self.targets = held
                    self.targets_updated = dt_util.utcnow()
                if self._expire_targets_unsub is None:
                    self._schedule_target_expiry()
            self._notify_targets()
        elif data.cluster_id == CLUSTER_RADAR and data.event_id == EVENT_MOTION_DETECTED:
            code = _get(payload, "state", "motion", 0, default=None) if isinstance(payload, dict) else payload
            if not isinstance(code, int | str) or (isinstance(code, str) and not code.isdigit()):
                LOGGER.debug("%s: unexpected MotionDetected payload %r", self.name, data.data)
                return
            motion_code = int(code)
            if motion_code in MOTION_EVENTS:
                self.last_motion = MOTION_EVENTS[motion_code]
            else:
                # The motion sensors are enums: a value outside their options cannot be written.
                if motion_code not in self._unrecognized_motion_codes:
                    self._unrecognized_motion_codes.add(motion_code)
                    LOGGER.warning("%s: unrecognized MotionDetected code %s", self.name, motion_code)
                self.last_motion = MOTION_UNRECOGNIZED
            zone_ids = {ep: zid for zid, ep in self.zone_endpoints().items()}
            self.last_motion_zone = zone_ids.get(data.endpoint_id)
            self.last_motion_at = dt_util.utcnow()
            if self.last_motion_zone is not None:
                self.zone_motion[self.last_motion_zone] = (self.last_motion, self.last_motion_at)
                if (presence := MOTION_PRESENCE.get(self.last_motion)) is not None:
                    self.zone_event_presence[self.last_motion_zone] = presence
            self._notify()

    # ---- commands --------------------------------------------------------

    async def _send(self, command: APICommand, **kwargs: Any) -> Any:
        """Send through the Matter client; failures surface as readable Home Assistant errors."""
        try:
            return await self.matter_client.send_command(command, **kwargs)
        except HomeAssistantError:
            raise
        except Exception as err:
            raise HomeAssistantError(f"{self.name}: {err or type(err).__name__}") from err

    async def _command(self, cluster_id: int, command_name: str, payload: dict[str, Any] | None = None) -> Any:
        return await self._send(
            APICommand.DEVICE_COMMAND,
            node_id=self.node_id,
            endpoint_id=SENSOR_ENDPOINT,
            cluster_id=cluster_id,
            command_name=command_name,
            payload=payload or {},
        )

    async def async_set_zones(self, zones: list[Zone]) -> None:
        """Replace all zones on the device."""
        if len(zones) > self.max_zones:
            raise ValueError(f"the device supports at most {self.max_zones} zones")
        ids = [zone.zone_id for zone in zones]
        if len(set(ids)) != len(ids) or any(not 1 <= i <= self.max_zones for i in ids):
            raise ValueError(f"zone ids must be unique and between 1 and {self.max_zones}")
        result = await self._command(CLUSTER_CONFIG, "SetZones", {"zones": [zone.as_payload() for zone in zones]})
        self._check_status(result)
        await self._async_apply_zones(zones)

    async def async_append_zone(self, zone: Zone) -> None:
        """Add or replace one zone."""
        result = await self._command(CLUSTER_CONFIG, "AppendZone", {"zone": zone.as_payload()})
        self._check_status(result)
        await self._async_apply_zones([z for z in self.zones if z.zone_id != zone.zone_id] + [zone])

    async def async_remove_zone(self, zone_id: int) -> None:
        """Remove one zone."""
        result = await self._command(CLUSTER_CONFIG, "RemoveZone", {"zoneId": zone_id})
        self._check_status(result)
        await self._async_apply_zones([z for z in self.zones if z.zone_id != zone_id])

    async def async_start_learning(self) -> None:
        """Kick off the AI space background learning and read the zones back when it should be done."""
        self._check_status(await self._command(CLUSTER_CONFIG, "EnableAiSpaceBackgroundLearning"))
        duration = int(self.config_attr(ATTR_LEARNING_DURATION) or LEARNING_DEFAULT_S)
        report = int(self.config_attr(ATTR_LEARNING_REPORT_TIMEOUT) or 0)
        self.learning_until = dt_util.utcnow() + timedelta(seconds=duration + report)
        self.learning_finished_at, self.learning_zones = None, None
        if self._learning_unsub is not None:
            self._learning_unsub()
        self._learning_unsub = async_call_later(self.hass, duration + report + LEARNING_MARGIN_S, self._learning_done)
        self._notify()

    async def _learning_done(self, _now: datetime) -> None:
        self._learning_unsub = None
        zones = await self.async_read_zones()
        if zones is not None and not self.zones_pending:
            self.zones = zones
        self.learning_until = None
        self.learning_finished_at = dt_util.utcnow()
        self.learning_zones = len(self.zones)
        LOGGER.info("%s: background learning finished; %s zones on the device", self.name, self.learning_zones)
        self._notify()

    async def async_remove_target(self, target_id: int) -> None:
        """Make the device drop one tracked target (a ghost); a real person is picked up again."""
        self._check_status(await self._command(CLUSTER_LOCATION, "RemoveDetectionTarget", {"targetId": target_id}))
        if any(t.target_id == target_id for t in self.targets):
            self.targets = [t for t in self.targets if t.target_id != target_id]
            self.targets_updated = dt_util.utcnow()
            self._notify_targets()

    async def async_subscribe_location(self, timeout: int = LOCATION_SUBSCRIPTION_S) -> None:
        """Ask the device to stream LocationInfo events for `timeout` seconds."""
        await self._command(CLUSTER_LOCATION, "SubscribeLocationData", {"timeout": timeout})

    async def async_set_live_tracking(self, enabled: bool) -> None:
        """Keep the location stream alive while enabled; end it when disabled."""
        self.live_tracking = enabled
        if self._renew_task:
            self._renew_task.cancel()
            self._renew_task = None
        if not enabled:
            self._clear_targets()  # nothing updates them any more
            try:
                await self._command(CLUSTER_LOCATION, "SubscribeLocationData", {"timeout": LOCATION_STOP_S})
            except HomeAssistantError as err:
                LOGGER.debug("%s: ending the location stream failed: %s", self.name, err)
        if enabled:
            self._renew_task = self.hass.async_create_background_task(
                self._renew_loop(), f"{self.name} location stream"
            )
        self._notify()

    async def _renew_loop(self) -> None:
        while True:
            self._renew_now.clear()
            try:
                await self.async_subscribe_location()
            except Exception as err:
                # warn once; an old Matter server fails this every minute for as long as it runs
                log = LOGGER.debug if self._renew_failing else LOGGER.warning
                log("%s: location subscription failed (retrying every minute): %s", self.name, err)
                self._renew_failing = True
                delay = 60
            else:
                if self._renew_failing:
                    LOGGER.info("%s: location subscription restored", self.name)
                    self._renew_failing = False
                delay = LOCATION_RENEW_S
            # sleep until the renew is due, or earlier when the device reconnected/rebooted
            try:
                await asyncio.wait_for(self._renew_now.wait(), delay)
                await asyncio.sleep(2)  # let the device finish booting
            except TimeoutError:
                pass

    @staticmethod
    def _check_status(result: Any) -> None:
        """Raise on a non-zero zone command status."""
        # The response struct's single field is labelled "status" before matterjs-server 1.6.0
        # and "errorCode" from then on; tag 0 covers servers that key by tag.
        status = None
        if isinstance(result, dict):
            status = _get(result, "status", "errorCode", 0, default=None)
            if status is None and "Any" in result and isinstance(result["Any"], dict):
                status = _get(result["Any"], "status", "errorCode", 0, default=None)
        if status not in (None, 0):
            names = {
                1: "invalid argument",
                2: "invalid state",
                3: "resource exhausted",
                4: "busy",
                5: "duplicate zone id",
            }
            raise HomeAssistantError(f"device rejected the command: {names.get(int(status), status)}")
