# Aqara FP400 (Matter) for Home Assistant

Zones, live people positions and setup commands for the Aqara Spatial Multi-Sensor FP400 in Matter/Thread mode —
the parts the Aqara app does (when it works) that plain Matter does not expose.

It rides on Home Assistant's Matter integration: same server connection, same fabric, no extra pairing. Entities land
on a "<device> radar" device linked to the sensor's Matter device.

Running the FP400 on Zigbee instead? This integration does not apply; see
[bobtekkk/aqara-fp400-zone-card](https://github.com/bobtekkk/aqara-fp400-zone-card) (Zigbee2MQTT converter + card).

<p align="center">
  <img src="docs/zone-card.png" alt="The zone card: sensor at the top, a painted zone with a tracked person in it, the monitoring range outlined" width="360">
</p>

## Installation

1. In HACS, search for **Aqara FP400 (Matter)** and download it (it is in the default HACS catalog). If you added
   this repository as a custom repository earlier, you can remove that entry; HACS keeps the download. Without HACS,
   copy `custom_components/aqara_fp400_matter` into your `config/custom_components`.
2. Restart Home Assistant and add the **Aqara FP400 (Matter)** integration from Settings → Devices & services. It finds
   every FP400 on the Matter integration by itself.
3. Add the zone card to a dashboard (see below). The integration registers the card resource itself.

**Updating from 1.3.x:** the integration domain changed from `aqara_fp400` to `aqara_fp400_matter` in 1.4.0 (the old
name was already taken in the HACS catalog). HACS cannot update across a domain change, so remove the integration in
HACS and download it again (leave the old entry under Devices & services in place), restart, and add the
**Aqara FP400 (Matter)** integration once more: the new entry takes over the radar device, its entities (ids, names and
areas stay), the zone names and the card resource and removes the old entry. The takeover only happens while the
old `custom_components/aqara_fp400` folder still holds this integration's 1.3.x files (that is the proof the old
entry is ours; another integration uses that domain and is never touched), so keep the folder until the new entry
has loaded once. After that it is unused; delete it when convenient. Actions are now `aqara_fp400_matter.*`; update
any automations. Cards configured as `custom:aqara-fp400-zone-card` keep working.

## Requirements

- Home Assistant 2026.9 or newer with the Matter integration and the FP400 commissioned.
- A Matter server that knows the FP400's vendor clusters: the [OHF Matter Server](https://github.com/matter-js/matterjs-server)
  1.5.0 or newer (it gained them in [#1079](https://github.com/matter-js/matterjs-server/pull/1079)). The Home
  Assistant Matter Server add-on has it from version 9.3.0. Reading works without it; zone commands and the position
  stream need it, and fail on older servers with "Attribute … on cluster 291503114 unknown".
  Servers from 1.6.0 on carry Aqara's official cluster definitions ([#1269](https://github.com/matter-js/matterjs-server/pull/1269),
  [#1298](https://github.com/matter-js/matterjs-server/pull/1298)); this integration works with both (zone writes on a
  1.6.0 server need 1.3.7 or newer).
- **Firmware 1.2.0.6 or newer, or a Matter fabric with a vendor ID the FP400 trusts.** Firmware before 1.2.0.6 answers
  every explicit read, write and command on its vendor clusters with `UnsupportedAttribute` (status 134) when the fabric's
  vendor ID is 0x134B — the Nabu Casa ID the Home Assistant Matter Server add-on commissions with — even though it
  advertises the attributes. Plain occupancy and the scalar attributes still arrive, but zones, regions, settings writes
  and the position stream fail. Firmware 1.2.0.6 drops that check: explicit reads, writes and commands on the vendor
  clusters work from a 0x134B fabric (verified 2026-12-08 against the CHIP SDK), so the stock add-on fabric is fine and
  nothing below applies. 1.2.0.6 arrives through the Aqara Home app and an Aqara hub for now; Aqara plans a main-net DCL
  entry so Matter controllers can offer it.

  On older firmware it works from a fabric with the Matter test vendor ID 0xFFF1 (65521), the OHF Matter Server's
  default when run standalone. The add-on can be switched to it in its configuration (the last `--vendorid` on the
  command line wins; the env-var option does not override it):

  ```yaml
  matter_server_args:
    - "--vendorid"
    - "65521"
  ```

  A different vendor ID is a different fabric, so every Matter device on that server has to be commissioned again, not
  just the FP400. No Aqara Home setup is needed. Other vendor IDs (0x115F, Amazon, Apple) are untested.

## What you get

<p align="center">
  <img src="docs/device-page.png" alt="The device page in Home Assistant: sensors, configuration selects and numbers, diagnostic entities" width="560">
</p>

| Entity | Meaning |
|---|---|
| `sensor.<name>_radar_zones` | number of zones; attribute `zones` holds `[{id, name, type, proximity_detection, cells: [[row, col], …]}]`; `learning_until` / `learning_zones` while and after background learning |
| `sensor.<name>_radar_regions` | number of non-empty regions; attribute `regions` holds `{entry_exit, interference, monitoring: [[row, col], …]}` |
| `sensor.<name>_radar_tracked_people` | people currently tracked; attribute `targets` = `[{id, x, y, row, col, activity, type, posture, dynamic_points, micro_motion_points, tracking_state, zones}]` (x/y in cm; the last three are the device's tracking packet: dynamic and micro-motion point-cloud counts and a packed state); `type` is person / child / not_person / fan / pet / curtain / green_plants / sweeper / air_purifier when *AI Enhanced Person Detection* is on in the Aqara app (always person otherwise), and only persons and children are counted; `activity` is still while the dynamic point count is 0 (no noticeable movement, per Aqara); `posture` (walk / sit / stand / lie / fall / suspected_fall) is null unless the device reports one |
| `sensor.<name>_radar_target_N_x` / `_y` | position of target N (disabled by default; enable for radar map cards) |
| `sensor.<name>_radar_last_motion` | last motion event: enter / left / left_in / right_out / right_in / left_out / access / away (or `unrecognized` for a code this integration does not know yet; the code is logged); attributes `zone`, `zone_name`, `at`. Kept across restarts until the next event |
| `sensor.<name>_radar_zone_N_last_motion` | the same per zone — one sensor per configured zone, created and removed with the zones (a zone created later with a deleted zone's number starts empty) |
| `binary_sensor.<name>_radar_zone_N_occupancy` | someone is in zone N — one per configured zone, created and removed with the zones. Unlike the device's own zone occupancy (motion-triggered, drops while a person sits still) it follows the tracked people while live tracking is on (the device's zone id, or the position against the zone's cells), and the zone's enter and leave events otherwise (access/away only say someone approaches or moves away from the sensor, so they leave it as it is); always off while the room is empty. Attributes `zone`, `zone_name`, `source` (tracking / events) |
| `binary_sensor.<name>_radar_software_zone_N_occupancy` | someone is inside software zone N (see below) — one per software zone, created and removed with them. Needs live tracking; attributes `zone`, `zone_name`, `rectangle` |
| `sensor.<name>_radar_activity_state` / `_human_count` | activity (unknown/active/still) and the device's own people count — its estimate from the radar, reported whether or not live tracking is on; *tracked people* above is the number of targets in the position stream, so the two can differ |
| `sensor.<name>_radar_install_status` / `_install_angle` | orientation from the tilt sensor (diagnostic) |
| `select.<name>_radar_install_mode` / `_side_install_position` / `_coordinate_reverse` / `_detection_direction` / `_proximity_distance_level` | install and detection settings |
| `number.<name>_radar_install_height` | mounting height in mm (limits from the device) |
| `number.<name>_radar_zone_occupancy_off_delay` | seconds a zone occupancy sensor stays on after the last sign of someone in the zone (default 30), so a short tracker dropout or a slow leave event does not flap it |
| `number.<name>_radar_target_hold` | seconds the last tracked positions are kept after the device reports nobody (default 0: dropped at once). The device can lose a person who sits still — people count 0, then occupancy clear — and sends no positions while they do, so software zones and tracking-based zone sensors go off with someone still there. With a hold they stay on until a new position moves the target out, or the hold runs out. The device can also end the track with an empty position report; with a hold, targets that were still in their last report are kept then too, and someone who walks out (moving in their last report) goes at once. A software zone needs `targets: all` if the device re-types the person as a non-person |
| `switch.<name>_radar_live_tracking` | keeps the position stream alive (~7 updates/s while someone moves) |
| `button.<name>_radar_start_background_learning` | starts the AI space background learning |
| `button.<name>_radar_clear_zones` | removes all zones |

Zones themselves show up through the Matter integration as extra occupancy sensors (one child endpoint per zone) after
a re-interview of the node — they are motion-triggered with the zone's own hold time.

To get rid of the integration, delete its entry (Settings → Devices & services → Aqara FP400 → ⋮ → Delete). Deleting
just the radar *device* is refused while the FP400 is still on the Matter server, since it would come back on reload.

## Services

```yaml
action: aqara_fp400_matter.set_zones
data:
  device_id: <the FP400 device>
  zones:
    - id: 1
      cells: "3-4,6-10"        # rows 3-4, columns 6-10
    - id: 2
      cells: [[2, 8], [2, 9]]  # explicit [row, column] cells
      proximity_detection: true  # the zone's "proximity detection" setting (was `enabled` before 1.3.6)
```

`aqara_fp400_matter.clear_zones`, `aqara_fp400_matter.subscribe_location` (timeout in seconds, max 3600) and
`aqara_fp400_matter.start_learning` take just `device_id`. `aqara_fp400_matter.remove_target` (`device_id`, `target_id`) makes the
sensor drop one tracked target — a ghost from a fan or curtain; a real person is picked up again within seconds. The
card does the same when you click a dot on the map; to silence a spot for good, paint it into the interference region.

Regions (the entry/exit, interference and monitoring-range areas, drawn as cell masks on the same grid) are set the
same way:

```yaml
action: aqara_fp400_matter.set_region
data:
  device_id: <the FP400 device>
  region: entry_exit        # or: interference, monitoring
  cells: "6-7,4-6"          # rows,cols range, or explicit [[row, col], …]
```

Range specs are validated (rows 0–19, columns 0–15, no reversed ranges). Every zone and region write is read back
from the device; if the device keeps something else, the entities and the card show what the device has, with the
error in the `error` attribute and in the card's status chip on every layer.

`aqara_fp400_matter.set_zone_name` (`device_id`, `zone_id`, `name`) names a zone. The sensor has no name field, so names are
kept by Home Assistant (per sensor serial, so they survive re-pairing) and show up in the `zones` attribute, the per-zone
motion sensors and the card; an empty name clears it.

`aqara_fp400_matter.set_software_zones` (`device_id`, `zones`) replaces the **software zones**: rectangles that Home Assistant
matches against the tracked positions, so they are not limited to the device's 50 cm cells or its eight zones. Each item has
`id` (1–16), `x0`, `y0`, `x1`, `y1` in cm, an optional `name`, an optional `off_delay` in seconds (a desk
or sofa zone can wait longer than the rest; without it the shared zone off delay applies) and an optional `targets`
(`people`, the default, counts targets classified as a person or child; `all` counts every tracked target, see below),
in the sensor's own frame (the `x` and `y` of the target
attributes: `y` runs away from the sensor, and on a ceiling it is signed). Each one gets a
`binary_sensor.<name>_radar_software_zone_N_occupancy` that is on while a tracked person is inside the rectangle (edges
included), with the same off delay as the other zone sensors. They need live tracking on — with it off they stay empty — and
they see what the radar tracks, so a person sitting very still can drop out like they do for the device's zones. With
`targets: all` a zone also counts targets the device has not classified as a person: it can report someone as `unknown`
for the first seconds after they walk in, or as a `pet` while they sit still behind a partition, and a `people` zone
misses them then. The price is that a fan or a curtain moving inside the rectangle counts too, so keep such a zone clear
of them (the card's *Counts: …* button switches it). An empty list
removes them. They are kept by Home Assistant (per sensor serial), not on the device. The card's *Software* layer draws them.

`aqara_fp400_matter.clear_region` takes `device_id` and `region`. Clearing the `monitoring` region means the full grid (the
device would detect nobody if the range were empty). The zone card can paint zones and all three regions —
switch layers with the buttons above the grid.

## The grid

16 columns × 20 rows of roughly 50 cm cells. Row 0 is the row nearest the sensor, column 8 is straight ahead;
columns grow as `x` decreases (column ≈ 8 − round((x + 25) / 50), row ≈ y / 50). `x`/`y` in the target attributes are
centimetres (`y` = distance from the sensor); `row`/`col` are derived from them. The layout was verified by letting the
device assign a person to single-column test zones.

## Zone card

The integration serves a Lovelace card (pictured above); add it as a manual card:

```yaml
type: custom:aqara-fp400-matter-zone-card
entity: sensor.aqara_spatial_multi_sensor_fp400_radar_zones
title: Master bedroom      # optional
sensor_at: top             # optional; top (like the Aqara app) or bottom
# mount: left_corner       # optional; wall, left_corner, right_corner or ceiling — leave it out to follow the device's install mode and side-install setting
# crop: true               # optional; draw only the monitored area and the zones, not the whole grid
units: auto                # optional; auto (follow Home Assistant's unit system), metric or imperial
```

The *Software* layer draws the software zones: pick or add a zone, then drag on the grid to draw its rectangle, and press
Save. Drag the selected rectangle to move it, or an edge or corner to resize it; a click on another rectangle selects it. A
zone lights up while someone is inside it, and the other layers show the software zones as dashed brown outlines. The
*Snap* menu on that layer sets the step the edges move in: 50 cm, 10 cm (the default), 5 cm or free (to the centimetre), or
1 ft, 6 in (the default), 3 in or free on a US customary setup. The fine grid on the layer shows the snap, and the choice is
remembered in the browser. The *Zones* layer stays on the sensor's 50 cm cells, which is all the device itself can store.

With `crop: true` the card shows just the box around the monitoring range, the other regions and the zones, which helps in a
small room where most of the grid is outside the monitored area. The sensor's edge always stays in view. Painting the
Monitoring layer shows the whole grid again, so the range can still be widened. It has no effect on a ceiling unit. While painting,
the box holds still until you lift the finger or mouse button, then grows to fit. It shrinks again on Save or Revert.

Distances on the card (the ruler down the side and the tooltip on a tracked person) follow Home Assistant's unit
system: metres, or feet when the system is US customary (the ruler stays on the metre cell edges and reads 3′3″,
6′7″, …, since the cells are 50 cm). `units: metric` or `units: imperial` overrides that.

The card's texts follow the user's Home Assistant language; English, Dutch and German are included, and any other language
falls back to English. To add one, add a block to `STRINGS` at the top of `www/aqara-fp400-zone-card.js`.

Corner mounts use the same cell grid; the card draws the sensor in that corner (the cell next to the sensor is row 0,
column 0 on a left-corner unit and row 0, column 15 on a right-corner one, from the units in #8 and #21). A ceiling
unit (install mode *Top mount*) gets the Aqara app's ceiling view: a 16 × 16 window with the sensor in the middle,
which is rows 2 to 17 of the same cell mask; `y` is signed there and runs down the card, `x` runs the same way as on a
wall (from the zones and tracked positions of the unit in #20; the app shades the outermost columns as "edge", so does
the card). Set the mounting in the Aqara app or with `select.<name>_radar_install_mode` and
`select.<name>_radar_side_install_position`; a `mount:` line in the card config overrides both.

Pick a layer at the top (Zones, or one of the three regions), select a zone chip or **Add zone**, then click or drag on
the grid to paint (painting over another zone's cell moves the cell; **Erase** removes cells from any zone). The panel
under the chips names, deletes or toggles proximity detection for the selected zone (that flag is what the zone
struct carries; a zone cannot be switched off — delete it instead). **Learn** runs the sensor's AI background learning
(it proposes zones itself after watching the room for about half a minute); the card counts down and reloads the zones. Regions are drawn as outlines and painted as a fill while
you edit them. **Save** writes the change to the device. Tracked people are drawn as dots (hollow when still); cells
outside the monitoring range are shaded; targets the sensor has classified as a fan, pet or other non-person are grey and
dashed. Turn on the live tracking switch to see people move.

## Radar card

A second, read-only card shows the same picture as the zone card (zones, regions, the sensor, wall, corner or ceiling) with the people in it, like the Aqara app: a blue person symbol at the position the radar reports, and a frame around every zone that is occupied or was occupied within the last 10 seconds. The entry/exit region is framed the same way (and tinted) while someone is in it. Software zones are drawn too and framed like zones. It works without any configuration, and has a visual editor for the few options it has:

```yaml
type: custom:aqara-fp400-radar-card
entity: sensor.<name>_radar_zones   # optional; only needed with more than one FP400
name: Office                        # optional: the title, see below
zoom: false                         # optional, default on: false shows the whole grid instead of cutting away the empty part at the bottom
person_count: false                 # optional, default on: the number of people (only while someone is in the room)
turn_off_button: true               # optional, default off: a button to turn live tracking off, not only on
zone_names:                         # optional: other names than the integration's, by zone number
  1: Armchair
  2: Table
software_zone_names:                # optional: the same for software zones
  1: Shelf
```

- `name` works like the name of Home Assistant's own cards: a text, or the names of device, area, floor and entity, e.g. `name: [{type: area}, {type: device}]`. Without it the title is the device name. The editor has the usual name picker (needs a Home Assistant with `formatEntityName`; older versions only take a text).
- `zoom` keeps the full width and the distance labels, and cuts the grid below the last row that holds a zone, region or software zone (plus one row). No cell is drawn larger than 28 px (`MAX_CELL_PX` in the card).
- The number of people (`person_count`) is never shown while nobody is in the room.
- Positions need the *live tracking* switch to be on; the card has a button to turn it on, and with `turn_off_button: true` one to turn it off. That one is opt-in because anyone at a shared display could tap it: without live tracking the software zones stop and the zone occupancy sensors fall back to the enter and leave events. Without live tracking the zone frames follow the per-zone occupancy sensors (with their own off delay), the entry/exit region is not framed and no person symbol is drawn. A person the radar loses because they sit still keeps their zone framed for 10 seconds; raise the *target hold* number if that is too short.
- The integration registers the card resource itself, like the zone card.

Both cards are suggested in the card picker (Home Assistant 2026.6 and newer) when you pick an entity of this integration, and fill in the FP400's Zones sensor when you add them by hand. The editor's entity list shows only the Zones sensors, found by their attributes, so entity ids in other languages work.

## Development

Tests run inside a Home Assistant core checkout so they can reuse the Matter test fixtures:

```
ln -s $PWD/custom_components/aqara_fp400_matter <core>/tests/testing_config/custom_components/aqara_fp400_matter
cp tests/test_integration.py <core>/tests/components/matter/test_zz_aqara_fp400.py
cd <core> && pytest tests/components/matter/test_zz_aqara_fp400.py
```

The `aqara_presence_fp400` node fixture referenced by the tests is part of the Home Assistant change that adds the
FP400 entities to the Matter integration.

## License

MIT, see [LICENSE](LICENSE).
