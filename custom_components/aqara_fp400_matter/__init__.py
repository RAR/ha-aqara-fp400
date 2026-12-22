"""Aqara FP400 (Matter) — zones, live target positions and setup commands.

Rides on Home Assistant's Matter integration: same server connection, same fabric,
entities attached to the existing Matter device.
"""

from __future__ import annotations

import contextlib
from dataclasses import dataclass, field
import json
from pathlib import Path
from typing import Any

from homeassistant.components.matter.helpers import get_matter
from homeassistant.config_entries import ConfigEntry, ConfigEntryState
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant, ServiceCall, SupportsResponse, callback
from homeassistant.exceptions import ConfigEntryNotReady, HomeAssistantError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.loader import async_get_integration
from matter_server.client.models.node import MatterNode
from matter_server.common.models import EventType
import voluptuous as vol

from .const import (
    CONF_SOFTWARE_ZONES,
    CONF_ZONE_NAMES,
    DOMAIN,
    GRID_COLS,
    GRID_ROWS,
    LEGACY_DOMAIN,
    LOGGER,
    MAX_SOFTWARE_ZONES,
    PRODUCT_ID_FP400,
    REGIONS,
    REPO_URL,
    SERVICE_CLEAR_REGION,
    SERVICE_CLEAR_ZONES,
    SERVICE_REMOVE_TARGET,
    SERVICE_SET_REGION,
    SERVICE_SET_SOFTWARE_ZONES,
    SERVICE_SET_ZONE_NAME,
    SERVICE_SET_ZONES,
    SERVICE_START_LEARNING,
    SERVICE_SUBSCRIBE_LOCATION,
    SOFTWARE_ZONE_LIMIT_CM,
    SOFTWARE_ZONE_TARGETS,
    SOFTWARE_ZONE_TARGETS_PEOPLE,
    VENDOR_ID,
    ZONE_NAME_MAX,
)
from .node import FP400Node, SoftwareZone, Zone

PLATFORMS = [
    Platform.BINARY_SENSOR,
    Platform.SENSOR,
    Platform.SWITCH,
    Platform.BUTTON,
    Platform.SELECT,
    Platform.NUMBER,
]
SIGNAL_NEW_NODE = f"{DOMAIN}_new_node"
CARD_URL = f"/{DOMAIN}/aqara-fp400-zone-card.js"
RADAR_CARD_URL = f"/{DOMAIN}/aqara-fp400-radar-card.js"
LEGACY_CARD_URL = f"/{LEGACY_DOMAIN}/aqara-fp400-zone-card.js"


@dataclass
class FP400Data:
    """Runtime data of the config entry."""

    nodes: dict[int, FP400Node] = field(default_factory=dict)
    unsubscribe: list = field(default_factory=list)


type FP400ConfigEntry = ConfigEntry[FP400Data]


def is_fp400(node: MatterNode) -> bool:
    """True for an Aqara FP400 node."""
    attrs = node.node_data.attributes
    return attrs.get("0/40/2") == VENDOR_ID and attrs.get("0/40/4") == PRODUCT_ID_FP400


async def async_setup_entry(hass: HomeAssistant, entry: FP400ConfigEntry) -> bool:
    """Set up from a config entry."""
    matter_entries = hass.config_entries.async_loaded_entries("matter")
    if not matter_entries:
        raise ConfigEntryNotReady("The Matter integration is not loaded")
    matter_entry = matter_entries[0]
    legacy_owner = await _async_legacy_owner(hass)
    await _async_migrate_legacy(hass, entry, legacy_owner)
    # Matter may have unloaded during those awaits (it reloads itself whenever the server
    # connection drops); get_matter() would then raise IndexError, which Home Assistant treats
    # as a permanent setup error (#23). Ask for a retry instead.
    if matter_entry.state is not ConfigEntryState.LOADED:
        raise ConfigEntryNotReady("The Matter integration is reloading")
    client = get_matter(hass).matter_client
    data = FP400Data()
    entry.runtime_data = data

    # The Matter integration reloads itself (new client object) whenever the server connection
    # drops; follow it so we never keep talking to a dead client.
    @callback
    def _on_matter_state_change() -> None:
        if matter_entry.state is ConfigEntryState.LOADED and entry.state is ConfigEntryState.LOADED:
            LOGGER.debug("Matter integration reloaded; reloading %s", DOMAIN)
            hass.config_entries.async_schedule_reload(entry.entry_id)

    entry.async_on_unload(matter_entry.async_on_state_change(_on_matter_state_change))

    await _async_register_card(hass, legacy_owner)

    async def _add_node(node: MatterNode) -> None:
        if node.node_id in data.nodes or not is_fp400(node):
            return
        fp = FP400Node(hass=hass, node=node, matter_client=client)
        _attach_zone_names(hass, entry, fp)
        _attach_software_zones(hass, entry, fp)
        await fp.async_start()
        data.nodes[node.node_id] = fp
        LOGGER.info("Found %s (node %s)", fp.name, node.node_id)
        async_dispatcher_send(hass, SIGNAL_NEW_NODE, fp)

    for node in client.get_nodes():
        await _add_node(node)

    @callback
    def _on_node_added(event: EventType, node: MatterNode) -> None:
        hass.async_create_task(_add_node(node))

    data.unsubscribe.append(client.subscribe_events(callback=_on_node_added, event_filter=EventType.NODE_ADDED))

    async def _remove_node(node_id: int) -> None:
        if (fp := data.nodes.pop(node_id, None)) is None:
            return
        await fp.async_stop()
        device_registry = dr.async_get(hass)
        if device := device_registry.async_get_device(identifiers={fp.own_identifier}):
            device_registry.async_remove_device(device.id)  # takes its entities along
        LOGGER.info("Removed %s (node %s)", fp.name, node_id)

    @callback
    def _on_node_removed(event: EventType, node_id: int) -> None:
        hass.async_create_task(_remove_node(node_id))

    data.unsubscribe.append(client.subscribe_events(callback=_on_node_removed, event_filter=EventType.NODE_REMOVED))

    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    _async_register_services(hass, entry)
    return True


def _serial(node: MatterNode) -> str:
    """Key for per-device settings that survives re-commissioning (the node id does not)."""
    return str(node.node_data.attributes.get("0/40/15") or node.node_id)


@callback
def _attach_zone_names(hass: HomeAssistant, entry: FP400ConfigEntry, fp: FP400Node) -> None:
    """Load the zone names stored for this sensor and let the node save changes."""
    key = _serial(fp.node)
    stored = entry.data.get(CONF_ZONE_NAMES, {}).get(key, {})
    fp.zone_names = {int(zone_id): name for zone_id, name in stored.items() if name}

    @callback
    def save(names: dict[int, str]) -> None:
        all_names = {k: dict(v) for k, v in entry.data.get(CONF_ZONE_NAMES, {}).items()}
        all_names[key] = {str(zone_id): name for zone_id, name in names.items()}
        hass.config_entries.async_update_entry(entry, data={**entry.data, CONF_ZONE_NAMES: all_names})

    fp.save_zone_names = save


@callback
def _attach_software_zones(hass: HomeAssistant, entry: FP400ConfigEntry, fp: FP400Node) -> None:
    """Load the software zones stored for this sensor and let the node save changes."""
    key = _serial(fp.node)
    stored = entry.data.get(CONF_SOFTWARE_ZONES, {}).get(key, [])
    fp.software_zones = [
        SoftwareZone(
            int(z["id"]),
            int(z["x0"]),
            int(z["y0"]),
            int(z["x1"]),
            int(z["y1"]),
            z.get("name", ""),
            z.get("off_delay"),
            z.get("targets", SOFTWARE_ZONE_TARGETS_PEOPLE),
        )
        for z in stored
    ]

    @callback
    def save(zones: list[SoftwareZone]) -> None:
        all_zones = {k: list(v) for k, v in entry.data.get(CONF_SOFTWARE_ZONES, {}).items()}
        all_zones[key] = [zone.as_dict() for zone in zones]
        hass.config_entries.async_update_entry(entry, data={**entry.data, CONF_SOFTWARE_ZONES: all_zones})

    fp.save_software_zones = save


async def _async_migrate_legacy(hass: HomeAssistant, entry: FP400ConfigEntry, owner: str) -> None:
    """Take over a setup made under the pre-1.4.0 domain.

    The integration was renamed from aqara_fp400 to aqara_fp400_matter for the HACS catalog (the old
    domain was taken). HACS installs the new version next to the old folder, so the old entry keeps
    loading until it is migrated here: its radar device and entities are re-pointed at this entry
    (entity ids, names, areas and customizations survive), zone names are copied and the old entry is
    removed. The old folder is left in place; nothing loads it once its entry is gone.

    Only a setup proven to be ours is touched: the old folder must still hold this integration's
    manifest. Another integration uses the old domain too, so without that proof an aqara_fp400 entry
    (and its devices and entities) may be theirs and is left alone.
    """
    old_entries = hass.config_entries.async_entries(LEGACY_DOMAIN)
    if not old_entries:
        return
    folder = hass.config.path("custom_components", LEGACY_DOMAIN)
    if owner == "other":
        LOGGER.warning("%s is another integration with the old domain; leaving it and its setup alone", folder)
        return
    if owner != "ours":
        LOGGER.warning(
            "Found a %s setup but %s is missing, so it cannot be confirmed as a pre-1.4.0 copy of this "
            "integration; leaving it alone. To migrate it, restore that folder from release v1.3.9 and "
            "restart; otherwise remove the old integration entry by hand",
            LEGACY_DOMAIN,
            folder,
        )
        return
    device_registry = dr.async_get(hass)
    entity_registry = er.async_get(hass)
    for old in old_entries:
        if old.state is ConfigEntryState.LOADED:
            await hass.config_entries.async_unload(old.entry_id)
        # Entities first: moving the device drops entities that still belong to the old entry.
        for entity in er.async_entries_for_config_entry(entity_registry, old.entry_id):
            unique_id = entity.unique_id
            if unique_id.startswith(f"{LEGACY_DOMAIN}_"):
                unique_id = f"{DOMAIN}_{unique_id[len(LEGACY_DOMAIN) + 1 :]}"
            try:
                entity_registry.async_update_entity_platform(
                    entity.entity_id, DOMAIN, new_config_entry_id=entry.entry_id, new_unique_id=unique_id
                )
            except ValueError as err:
                LOGGER.warning("Could not move %s to %s: %s", entity.entity_id, DOMAIN, err)
        for device in dr.async_entries_for_config_entry(device_registry, old.entry_id):
            identifiers = {(DOMAIN if d == LEGACY_DOMAIN else d, i) for d, i in device.identifiers}
            device_registry.async_update_device(
                device.id, new_identifiers=identifiers, new_config_entry_id=entry.entry_id
            )
        if CONF_ZONE_NAMES not in entry.data and old.data.get(CONF_ZONE_NAMES):
            hass.config_entries.async_update_entry(
                entry, data={**entry.data, CONF_ZONE_NAMES: old.data[CONF_ZONE_NAMES]}
            )
        await hass.config_entries.async_remove(old.entry_id)
        LOGGER.info("Moved the %s setup to %s", LEGACY_DOMAIN, DOMAIN)
    LOGGER.info("The old folder %s is no longer used; it can be deleted", folder)


async def _async_legacy_owner(hass: HomeAssistant) -> str:
    """Who owns custom_components/aqara_fp400 on this instance (see _legacy_folder_owner)."""
    folder = Path(hass.config.path("custom_components", LEGACY_DOMAIN))
    return await hass.async_add_executor_job(_legacy_folder_owner, folder)


def _legacy_folder_owner(folder: Path) -> str:
    """ "ours" for the pre-1.4.0 copy of this integration, "other" for a different integration, "none" if absent."""
    manifest = folder / "manifest.json"
    if not manifest.is_file():
        return "none"
    try:
        return "ours" if json.loads(manifest.read_text()).get("documentation") == REPO_URL else "other"
    except OSError, ValueError:
        return "other"


async def async_unload_entry(hass: HomeAssistant, entry: FP400ConfigEntry) -> bool:
    """Unload a config entry."""
    for unsub in entry.runtime_data.unsubscribe:
        unsub()
    for fp in entry.runtime_data.nodes.values():
        await fp.async_stop()
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)


async def async_remove_config_entry_device(
    hass: HomeAssistant, entry: FP400ConfigEntry, device_entry: dr.DeviceEntry
) -> bool:
    """Allow deleting a radar device whose FP400 is no longer on the Matter server."""
    return not any(fp.own_identifier in device_entry.identifiers for fp in entry.runtime_data.nodes.values())


async def _async_register_card(hass: HomeAssistant, legacy_owner: str) -> None:
    """Serve the bundled card and register it as a Lovelace resource (like HACS does).

    Skipped when http/frontend are not loaded (tests). Injecting the script through
    add_extra_js_url no longer works: the frontend's scoped custom-element registry
    doesn't see elements defined by scripts that ran before it.
    """
    if hass.data.get(f"{DOMAIN}_card_registered") or "frontend" not in hass.config.components:
        return
    import mimetypes

    from aiohttp.web_fileresponse import CONTENT_TYPES
    from homeassistant.components.http import StaticPathConfig

    hass.data[f"{DOMAIN}_card_registered"] = True
    # Some images map .js to text/plain; with nosniff the browser then refuses the module.
    mimetypes.add_type("text/javascript", ".js")
    with contextlib.suppress(AttributeError):
        CONTENT_TYPES.add_type("text/javascript", ".js")
    www = Path(__file__).parent / "www"
    card_urls = (CARD_URL, RADAR_CARD_URL)
    await hass.http.async_register_static_paths(
        [StaticPathConfig(base, str(www / base.rsplit("/", 1)[1]), cache_headers=False) for base in card_urls]
    )
    version = (await async_get_integration(hass, DOMAIN)).version

    lovelace = hass.data.get("lovelace")
    resources = getattr(lovelace, "resources", None)
    if resources is None or not hasattr(resources, "async_create_item"):
        LOGGER.warning(
            "Lovelace resources are in YAML mode; add %s as a module resource yourself",
            " and ".join(f"{base}?v={version}" for base in card_urls),
        )
        return
    if not getattr(resources, "loaded", True):
        await resources.async_load()
    existing: dict[str, dict] = {}
    for item in list(resources.async_items()):
        if str(item.get("url", "")).startswith(LEGACY_CARD_URL):
            # The other integration on the old domain serves its card at this URL too; only drop the
            # resource when the old folder is our pre-1.4.0 copy. The new one is registered below.
            if legacy_owner == "ours":
                await resources.async_delete_item(item["id"])
            continue
        for base in card_urls:
            if str(item.get("url", "")).startswith(base):
                existing[base] = item
    for base in card_urls:
        url = f"{base}?v={version}"
        item = existing.get(base)
        if item is None:
            await resources.async_create_item({"res_type": "module", "url": url})
        elif item["url"] != url:
            await resources.async_update_item(item["id"], {"url": url})


# ---------------------------------------------------------------------------
# services


def _cell_range(spec: str, size: int, axis: str) -> range:
    """Parse "a-b" or "a" into an inclusive range inside the grid.

    A reversed or out-of-grid range is rejected rather than silently giving no cells:
    for the monitoring region, no cells would mean "monitor the whole grid".
    """
    start_text, dash, end_text = spec.strip().partition("-")
    try:
        start = int(start_text)
        end = int(end_text) if dash else start
    except ValueError as err:
        raise vol.Invalid(f"{axis} range {spec.strip()!r} is not 'a-b' or 'a'") from err
    if start > end:
        raise vol.Invalid(f"{axis} range {spec.strip()!r} is reversed")
    if start < 0 or end >= size:
        raise vol.Invalid(f"{axis} range {spec.strip()!r} is outside 0-{size - 1}")
    return range(start, end + 1)


def _cell_list(value: Any) -> list[list[int]]:
    """Accept [[row, col], ...] or a "rows,cols" range spec such as "3-4,6-10"."""
    if isinstance(value, str):
        rows_spec, separator, cols_spec = value.partition(",")
        if not separator:
            raise vol.Invalid(f"cell spec {value!r} is not 'rows,cols' such as '3-4,6-10'")
        rows = _cell_range(rows_spec, GRID_ROWS, "row")
        cols = _cell_range(cols_spec, GRID_COLS, "column")
        return [[r, c] for r in rows for c in cols]
    cells = []
    for item in value:
        row, col = int(item[0]), int(item[1])
        if not (0 <= row < GRID_ROWS and 0 <= col < GRID_COLS):
            raise vol.Invalid(f"cell [{row}, {col}] outside the {GRID_ROWS}x{GRID_COLS} grid")
        cells.append([row, col])
    return cells


ZONE_SCHEMA = vol.Schema(
    {
        vol.Required("id"): vol.All(vol.Coerce(int), vol.Range(min=1, max=8)),
        vol.Required("cells"): _cell_list,
        vol.Optional("proximity_detection"): cv.boolean,
        vol.Optional("enabled"): cv.boolean,  # name used before 1.3.6
        vol.Optional("type", default=0): vol.Coerce(int),
    }
)

SET_ZONES_SCHEMA = vol.Schema(
    {
        vol.Required("device_id"): cv.string,
        vol.Required("zones"): [ZONE_SCHEMA],
    }
)
DEVICE_SCHEMA = vol.Schema({vol.Required("device_id"): cv.string})
SET_REGION_SCHEMA = vol.Schema(
    {
        vol.Required("device_id"): cv.string,
        vol.Required("region"): vol.In(list(REGIONS)),
        vol.Required("cells"): _cell_list,
    }
)
CLEAR_REGION_SCHEMA = vol.Schema(
    {
        vol.Required("device_id"): cv.string,
        vol.Required("region"): vol.In(list(REGIONS)),
    }
)
REMOVE_TARGET_SCHEMA = vol.Schema(
    {
        vol.Required("device_id"): cv.string,
        vol.Required("target_id"): vol.All(vol.Coerce(int), vol.Range(min=0, max=255)),
    }
)
SET_ZONE_NAME_SCHEMA = vol.Schema(
    {
        vol.Required("device_id"): cv.string,
        vol.Required("zone_id"): vol.All(vol.Coerce(int), vol.Range(min=1, max=8)),
        vol.Optional("name", default=""): vol.All(cv.string, vol.Length(max=ZONE_NAME_MAX)),
    }
)
_CM = vol.All(vol.Coerce(int), vol.Range(min=-SOFTWARE_ZONE_LIMIT_CM, max=SOFTWARE_ZONE_LIMIT_CM))

SOFTWARE_ZONE_SCHEMA = vol.Schema(
    {
        vol.Required("id"): vol.All(vol.Coerce(int), vol.Range(min=1, max=MAX_SOFTWARE_ZONES)),
        vol.Optional("name", default=""): vol.All(cv.string, vol.Length(max=ZONE_NAME_MAX)),
        vol.Required("x0"): _CM,
        vol.Required("y0"): _CM,
        vol.Required("x1"): _CM,
        vol.Required("y1"): _CM,
        vol.Optional("off_delay", default=None): vol.Any(None, vol.All(vol.Coerce(float), vol.Range(min=0, max=3600))),
        vol.Optional("targets", default=SOFTWARE_ZONE_TARGETS_PEOPLE): vol.In(SOFTWARE_ZONE_TARGETS),
    }
)
SET_SOFTWARE_ZONES_SCHEMA = vol.Schema(
    {
        vol.Required("device_id"): cv.string,
        vol.Required("zones"): vol.All([SOFTWARE_ZONE_SCHEMA], vol.Length(max=MAX_SOFTWARE_ZONES)),
    }
)
SUBSCRIBE_SCHEMA = vol.Schema(
    {
        vol.Required("device_id"): cv.string,
        vol.Optional("timeout", default=3600): vol.All(vol.Coerce(int), vol.Range(min=1, max=3600)),
    }
)


def _node_for_device(hass: HomeAssistant, device_id: str) -> FP400Node:
    """Resolve a HA device id to our node object."""
    device = dr.async_get(hass).async_get(device_id)
    if device is None:
        raise HomeAssistantError(f"device {device_id} not found")
    for entry in hass.config_entries.async_loaded_entries(DOMAIN):
        for fp in entry.runtime_data.nodes.values():
            if device.identifiers & {fp.device_identifier, fp.own_identifier}:
                return fp
    raise HomeAssistantError(f"device {device.name_by_user or device.name} is not an Aqara FP400")


@callback
def _async_register_services(hass: HomeAssistant, entry: FP400ConfigEntry) -> None:
    if hass.services.has_service(DOMAIN, SERVICE_SET_ZONES):
        return

    async def set_zones(call: ServiceCall) -> dict[str, Any]:
        fp = _node_for_device(hass, call.data["device_id"])
        zones = [
            Zone(
                zone_id=z["id"],
                cells=z["cells"],
                proximity_detection=z.get("proximity_detection", z.get("enabled", True)),
                zone_type=z["type"],
            )
            for z in call.data["zones"]
        ]
        try:
            await fp.async_set_zones(zones)
        except ValueError as err:
            raise HomeAssistantError(str(err)) from err
        return {"zones": [z.as_dict() for z in fp.zones]}

    async def clear_zones(call: ServiceCall) -> None:
        fp = _node_for_device(hass, call.data["device_id"])
        await fp.async_set_zones([])

    async def set_region(call: ServiceCall) -> None:
        fp = _node_for_device(hass, call.data["device_id"])
        try:
            await fp.async_set_region(call.data["region"], call.data["cells"])
        except ValueError as err:
            raise HomeAssistantError(str(err)) from err

    async def clear_region(call: ServiceCall) -> None:
        fp = _node_for_device(hass, call.data["device_id"])
        await fp.async_set_region(call.data["region"], [])

    async def subscribe_location(call: ServiceCall) -> None:
        fp = _node_for_device(hass, call.data["device_id"])
        await fp.async_subscribe_location(call.data["timeout"])

    async def start_learning(call: ServiceCall) -> None:
        fp = _node_for_device(hass, call.data["device_id"])
        await fp.async_start_learning()

    async def remove_target(call: ServiceCall) -> None:
        fp = _node_for_device(hass, call.data["device_id"])
        await fp.async_remove_target(call.data["target_id"])

    async def set_software_zones(call: ServiceCall) -> None:
        fp = _node_for_device(hass, call.data["device_id"])
        zones = [
            SoftwareZone(z["id"], z["x0"], z["y0"], z["x1"], z["y1"], z["name"].strip(), z["off_delay"], z["targets"])
            for z in call.data["zones"]
        ]
        try:
            fp.set_software_zones(zones)
        except ValueError as err:
            raise HomeAssistantError(str(err)) from err

    async def set_zone_name(call: ServiceCall) -> None:
        fp = _node_for_device(hass, call.data["device_id"])
        fp.set_zone_name(call.data["zone_id"], call.data["name"].strip())

    hass.services.async_register(
        DOMAIN, SERVICE_SET_ZONES, set_zones, schema=SET_ZONES_SCHEMA, supports_response=SupportsResponse.OPTIONAL
    )
    hass.services.async_register(DOMAIN, SERVICE_CLEAR_ZONES, clear_zones, schema=DEVICE_SCHEMA)
    hass.services.async_register(DOMAIN, SERVICE_SET_REGION, set_region, schema=SET_REGION_SCHEMA)
    hass.services.async_register(DOMAIN, SERVICE_CLEAR_REGION, clear_region, schema=CLEAR_REGION_SCHEMA)
    hass.services.async_register(DOMAIN, SERVICE_SUBSCRIBE_LOCATION, subscribe_location, schema=SUBSCRIBE_SCHEMA)
    hass.services.async_register(DOMAIN, SERVICE_START_LEARNING, start_learning, schema=DEVICE_SCHEMA)
    hass.services.async_register(DOMAIN, SERVICE_REMOVE_TARGET, remove_target, schema=REMOVE_TARGET_SCHEMA)
    hass.services.async_register(DOMAIN, SERVICE_SET_ZONE_NAME, set_zone_name, schema=SET_ZONE_NAME_SCHEMA)
    hass.services.async_register(
        DOMAIN, SERVICE_SET_SOFTWARE_ZONES, set_software_zones, schema=SET_SOFTWARE_ZONES_SCHEMA
    )
