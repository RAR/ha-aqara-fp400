"""Constants and grid helpers for the Aqara FP400 integration."""

from __future__ import annotations

import base64
from collections.abc import Iterable
import logging

DOMAIN = "aqara_fp400_matter"
LEGACY_DOMAIN = "aqara_fp400"  # domain before 1.4.0; a setup under it is migrated on first load
REPO_URL = "https://github.com/RAR/ha-aqara-fp400"
LOGGER = logging.getLogger(__package__)

VENDOR_ID = 0x115F
PRODUCT_ID_FP400 = 0x2009

CLUSTER_CONFIG = 0x115FFC0A  # AmbientSensingConfiguration
CLUSTER_RADAR = 0x115FFC0B  # RadarSensingUnion
CLUSTER_LOCATION = 0x115FFC0C  # OccupantLocation
CLUSTER_OCCUPANCY_SENSING = 0x0406  # attr 0 = Occupancy bitmap
CLUSTER_BASIC_INFORMATION = 0x28  # startUp event 0 signals a reboot
CLUSTER_GENERAL_DIAGNOSTICS = 0x33  # bootReason event 0

ATTR_INSTALL_MODE = 0
ATTR_SIDE_INSTALL = 2
ATTR_INSTALL_HEIGHT = 4
ATTR_INSTALL_HEIGHT_MIN = 5
ATTR_INSTALL_HEIGHT_MAX = 6
ATTR_INSTALL_STATUS = 7
ATTR_INSTALL_ANGLE = 8
ATTR_ZONES = 16
ATTR_MAX_ZONES = 17
ATTR_ENTRY_EXIT_REGION = 18
ATTR_INTERFERENCE_REGION = 19
ATTR_MONITORING_REGION = 20  # "edge" region; shown as "Monitoring Range" in the app
ATTR_LEARNING_DURATION = 21  # seconds the AI space background learning runs (device reports 30)
ATTR_LEARNING_REPORT_TIMEOUT = 22  # seconds after which the device reports the result (device reports 10)

# Region key -> AmbientSensingConfiguration attribute id. Each is a 40 byte cell bitmask on
# the same grid as zones, set by writing the attribute (unlike zones, which use commands).
REGIONS = {
    "entry_exit": ATTR_ENTRY_EXIT_REGION,
    "interference": ATTR_INTERFERENCE_REGION,
    "monitoring": ATTR_MONITORING_REGION,
}

# For these regions the device stores the EXCLUDED cells; it monitors the cleared cells. We
# invert on read/write so the sensor, services and card all speak the *monitored* area.
INVERTED_REGIONS = {"monitoring"}
ATTR_ACTIVITY_STATE = 7
ATTR_HUMAN_COUNT = 2
ATTR_ZONE_ID = 1
ATTR_COORDINATE_REVERSE = 45
ATTR_DETECTION_DIRECTION = 46
ATTR_PROXIMITY_LEVEL = 47

INSTALL_MODES = {0: "unknown", 1: "side_mount", 2: "top_mount"}
INSTALL_MODE_TOP = 2
SIDE_INSTALLS = {0: "unknown", 1: "wall", 2: "left_corner", 3: "right_corner"}
COORDINATE_REVERSE = {0: "disabled", 1: "enabled", 2: "auto"}
DETECTION_DIRECTIONS = {0: "omnidirectional", 1: "left_right"}
PROXIMITY_LEVELS = {0: "far", 1: "medium", 2: "near"}
INSTALL_STATUSES = {
    0: "level_facing_up",
    1: "level_tilted_facing_up",
    2: "level_reverse_tilted_facing_up",
    3: "side_facing_forward",
    4: "side_reverse_facing_forward",
    5: "top_facing_down",
    6: "tilted_facing_down",
    7: "reverse_tilted_facing_down",
    8: "invalid",
}

EVENT_LOCATION_INFO = 0
EVENT_MOTION_DETECTED = 0

SENSOR_ENDPOINT = 1

# Attributes on the sensor endpoint whose pushed updates the node reacts to. The Matter client
# hands subscribers only the new value, so each path gets its own subscription.
WATCHED_ATTRIBUTES: tuple[tuple[int, int], ...] = (
    *(
        (CLUSTER_CONFIG, attr)
        for attr in (
            ATTR_INSTALL_MODE,
            ATTR_SIDE_INSTALL,
            ATTR_INSTALL_HEIGHT,
            ATTR_INSTALL_HEIGHT_MIN,
            ATTR_INSTALL_HEIGHT_MAX,
            ATTR_INSTALL_STATUS,
            ATTR_INSTALL_ANGLE,
            ATTR_ZONES,
            ATTR_MAX_ZONES,
            ATTR_ENTRY_EXIT_REGION,
            ATTR_INTERFERENCE_REGION,
            ATTR_MONITORING_REGION,
            ATTR_COORDINATE_REVERSE,
            ATTR_DETECTION_DIRECTION,
            ATTR_PROXIMITY_LEVEL,
        )
    ),
    (CLUSTER_RADAR, ATTR_HUMAN_COUNT),
    (CLUSTER_LOCATION, ATTR_ACTIVITY_STATE),
    (CLUSTER_OCCUPANCY_SENSING, 0),
)

# Detection grid: 16 columns x 20 rows of ~50 cm cells, row 0 nearest the sensor,
# column 8 straight ahead (columns grow as x decreases). bit = row * COLS + col, MSB first.
# Verified 2026-09-19 with single-column zones against the device's own zone assignment.
GRID_COLS = 16
GRID_ROWS = 20
MASK_BYTES = GRID_COLS * GRID_ROWS // 8
MAX_ZONES = 8
MAX_TARGETS = 3  # number of per-target x/y sensors created

LOCATION_SUBSCRIPTION_S = 3600  # device maximum
LOCATION_RENEW_S = 3300
# A new subscription replaces the running one instead of adding to it, so a 1 s one ends the
# stream right away; otherwise the device keeps streaming until the last 3600 s timeout runs out.
LOCATION_STOP_S = 1
# Once the room reports empty, drop positions the stream has not refreshed for this long.
# A LocationInfo frame can land just after the occupancy clear, and nothing else removes it.
TARGETS_EXPIRE_S = 30
# Optional: keep the last positions this long after the device reports nobody (0 = drop them at once).
# The device can lose a person who sits still and sends no positions while they do.
TARGET_HOLD_DEFAULT_S = 0
TARGET_HOLD_MAX_S = 3600
ZONE_POLL_S = 120  # re-read zones; the device does not push attr 16 changes (e.g. zones set in the Aqara app)

ACTIVITY_STATES = {0: "unknown", 1: "active", 2: "still"}
# Target struct of the Location event, per Aqara's manufacturer extension (matterjs-server PRs #1269 and #1298):
# 0 id, 1 x, 2 y, 3 dynamic point-cloud points, 4 micro-motion point-cloud points, 5 packed tracking state,
# 6 target type, 7 posture, 8 zone id (0 = in no configured zone). Firmware 1.1.8.2 sent a grid index, an
# activity and a fall flag in fields 3 to 5 instead. Enums use 254 for unknown and 255 for invalid.
# Types other than person are reported only while "AI Enhanced Person Detection" (attr 41) is on.
TARGET_TYPES = {
    0: "person",
    1: "not_person",
    2: "fan",
    3: "pet",
    4: "curtain",
    5: "green_plants",
    6: "sweeper",
    7: "air_purifier",
    8: "child",
    254: "unknown",
    255: "unknown",
}
# 254 (unknown) and 255 (invalid) are reported as no posture.
TARGET_POSTURES = {0: "walk", 1: "sit", 2: "stand", 3: "lie", 4: "fall", 5: "suspected_fall"}
MOTION_EVENTS = {
    0: "enter",
    1: "left",
    2: "left_in",
    3: "right_out",
    4: "right_in",
    5: "left_out",
    6: "access",
    7: "away",
}
# State for a MotionDetected code this integration does not know (e.g. added by a firmware
# update). Not "unknown": that would read like Home Assistant's own unknown state.
MOTION_UNRECOGNIZED = "unrecognized"
MOTION_OPTIONS = [*MOTION_EVENTS.values(), MOTION_UNRECOGNIZED]
# What a zone's MotionDetected event says about presence inside it (the fallback for the per-zone
# occupancy sensors while live tracking is off): the "in"/enter codes put someone in the zone, the
# "out"/left codes take them out. access/away only say someone moves towards or away from the sensor,
# wherever they are: they leave the zone's presence as it was.
MOTION_PRESENCE = {
    "enter": True,
    "left_in": True,
    "right_in": True,
    "left": False,
    "right_out": False,
    "left_out": False,
}
# Per-zone occupancy: how long a zone stays occupied after the last sign of someone in it, so a
# tracker dropout or a slow leave event does not flap the sensor. Adjustable with the number entity.
ZONE_OFF_DELAY_DEFAULT_S = 30
ZONE_OFF_DELAY_MAX_S = 600

CONF_NODE_ID = "node_id"

SERVICE_SET_ZONES = "set_zones"
SERVICE_CLEAR_ZONES = "clear_zones"
SERVICE_SET_REGION = "set_region"
SERVICE_CLEAR_REGION = "clear_region"
SERVICE_SUBSCRIBE_LOCATION = "subscribe_location"
SERVICE_START_LEARNING = "start_learning"
SERVICE_REMOVE_TARGET = "remove_target"
SERVICE_SET_ZONE_NAME = "set_zone_name"
SERVICE_SET_SOFTWARE_ZONES = "set_software_zones"

CONF_ZONE_NAMES = "zone_names"  # entry data: {serial: {zone id: name}}
CONF_SOFTWARE_ZONES = "software_zones"  # entry data: {serial: [{"id", "name", "x0", "y0", "x1", "y1", ...}]}
# Software zones: rectangles in cm that the integration matches tracked positions against. They are not
# stored on the device, so they are not limited to its 50 cm cells or its zone count.
MAX_SOFTWARE_ZONES = 16
SOFTWARE_ZONE_LIMIT_CM = 2000  # coordinates outside +/- this are certainly a typo
# Which tracked targets a software zone counts: "people" (classified person or child, the default) or "all"
# (any target, whatever the device classified it as). The device can report a person as unknown for the first
# seconds of a walk-in, or as a pet while they sit still behind a partition; "all" keeps those, at the cost of
# counting a fan or a curtain that moves inside the rectangle.
SOFTWARE_ZONE_TARGETS_PEOPLE = "people"
SOFTWARE_ZONE_TARGETS_ALL = "all"
SOFTWARE_ZONE_TARGETS = [SOFTWARE_ZONE_TARGETS_PEOPLE, SOFTWARE_ZONE_TARGETS_ALL]
LEARNING_DEFAULT_S = 30
LEARNING_MARGIN_S = 5  # read the zones back this long after the device should be done
ZONE_NAME_MAX = 32


def cells_to_mask(cells: Iterable[tuple[int, int]]) -> bytes:
    """Encode (row, col) cells into the device's 40 byte bitmask."""
    mask = bytearray(MASK_BYTES)
    for row, col in cells:
        if not (0 <= row < GRID_ROWS and 0 <= col < GRID_COLS):
            raise ValueError(f"cell ({row}, {col}) outside the {GRID_ROWS}x{GRID_COLS} grid")
        bit = row * GRID_COLS + col
        mask[bit // 8] |= 0x80 >> (bit % 8)
    return bytes(mask)


def mask_to_cells(mask: bytes) -> list[list[int]]:
    """Decode the device bitmask into a sorted list of [row, col]."""
    cells = []
    for bit in range(GRID_ROWS * GRID_COLS):
        if mask[bit // 8] & (0x80 >> (bit % 8)):
            cells.append([bit // GRID_COLS, bit % GRID_COLS])
    return cells


def to_bytes(value: object) -> bytes:
    """Coerce a bitmask as delivered by the Matter server (bytes, base64 or hex) to bytes."""
    if isinstance(value, (bytes, bytearray)):
        return bytes(value)
    if isinstance(value, str):
        if len(value) == MASK_BYTES * 2 and all(c in "0123456789abcdefABCDEF" for c in value):
            return bytes.fromhex(value)
        return base64.b64decode(value)
    if isinstance(value, list):
        return bytes(value)
    raise ValueError(f"unsupported bitmask value {value!r}")


CELL_CM = 50
AHEAD_COL = 8
# Ceiling (top) mount: the device looks down from the middle of a 16 x 16 window that is rows 2..17 of the
# mask, with the sensor on the line between rows 9 and 10 (and columns 7 and 8). y is signed there; +y runs
# towards row 17 and -x towards column 15, the same way as on a wall (issue #20, three measured positions).
CEILING_ROW0 = 2
CEILING_ROWS = 16
CEILING_CENTRE_ROW = CEILING_ROW0 + CEILING_ROWS // 2


def cell_from_position(x: int, y: int, *, ceiling: bool = False) -> tuple[int, int]:
    """Grid cell of a position in cm: row 0 nearest the sensor, column 8 straight ahead, columns grow as x decreases.

    On a ceiling the rows count from the middle of the 16-row window instead.
    """
    if ceiling:
        row = min(max(CEILING_CENTRE_ROW + y // CELL_CM, CEILING_ROW0), CEILING_ROW0 + CEILING_ROWS - 1)
    else:
        row = min(max(y // CELL_CM, 0), GRID_ROWS - 1)
    col = min(max(AHEAD_COL - round((x + CELL_CM / 2) / CELL_CM), 0), GRID_COLS - 1)
    return row, col
