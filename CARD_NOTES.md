# Zone card — design/handoff notes

File: `custom_components/aqara_fp400_matter/www/aqara-fp400-zone-card.js` — one self-contained Web Component
(`<aqara-fp400-matter-zone-card>`, alias `<aqara-fp400-zone-card>`), shadow DOM, no external deps. Registered as a Lovelace module resource by
`__init__.py::_async_register_card`.

## Deploy loop (to test in the live HA on beanbag)
1. Edit the JS. Bump `manifest.json` "version".
2. `cd custom_components && COPYFILE_DISABLE=1 tar czf /tmp/aqara_fp400.tgz aqara_fp400_matter`
3. `scp /tmp/aqara_fp400.tgz rar@10.75.0.238:/data/build/aqara_fp400.tgz` (served on :8766)
4. On HA: `curl -s http://10.75.0.238:8766/aqara_fp400.tgz | tar xzf - -C /config/custom_components`, restart HA.
   (Andrew usually does step 4 + a browser hard-refresh.)
Commit + `git push origin main` when happy.

## Design constraints (do not break)
- Must use HA theme CSS vars: `--primary-color`, `--card-background-color`, `--secondary-background-color`,
  `--primary-text-color`, `--secondary-text-color`, `--divider-color`, `--error-color`, `--text-primary-color`.
  Support light and dark themes (no hard-coded backgrounds that fight the theme).
- Works at phone width (the grid is `aspect-ratio: COLS/ROWS`, currently 16/20 — portrait).
- Shadow DOM: all styles inline in the `<style>` block; query within `this.shadowRoot`.

## Functional structure (keep behaviour, restyle freely)
- Reads three entities (derived from the required `entity` = the `_zones` sensor): `_zones`, `_regions`, `_tracked_people`.
- **Layers** via top buttons: "Zones" + one per region (Entry/Exit, Interference, Monitoring). `this._mode`.
- Grid is an SVG of COLS×ROWS `<rect>` cells (row 0 = nearest the sensor = BOTTOM; `y = ROWS-1-r`).
  `AHEAD_COL` marks straight-ahead; the sensor triangle sits at the TOP by default (`sensor_at: bottom` flips it), matching the Aqara app. Row 0 is the row nearest the sensor either way. Corner mounts (`mount:` or the side-install select) move the glyph to column 0 / COLS and hide the ahead line; the grid itself is unchanged (left corner verified from issue #8 diagnostics: zone next to the sensor = cell (0,0), monitored area cols 0-6 rows 0-10). Ceiling (`mount: ceiling` or the install-mode select = top_mount) rebuilds the grid as the app's 16×16 window = mask rows CEILING_ROW0..+15 (rows 0,1,18,19 exist but are hidden), sensor dot in the middle, cross guide lines, ±metre labels; derived from issue #20 screenshots. Target y on a ceiling: + runs down the view (towards mask row 17), x as on a wall (verified from #20's three positions); the backend maps it with cell_from_position(..., ceiling=True).
- Zones = solid filled cells (ZONE_COLORS by id); bottom toolbar shows only EXISTING zones + the one being added,
  an "+ Add zone" button, "erase", and "Delete zone N" when a zone is selected. Save → `set_zones` service.
- Regions = **single perimeter outline** around their area (`_regionOutline`), except the region being edited,
  which is a solid fill you paint. Region toolbar: label + Clear + Save (→ `set_region`).
- Monitoring is already inverted in the BACKEND (the card just paints "the monitored area").
- Status line: "N tracked · <activity> · <sync>"; sync = saving…/unsaved/verifying…/synced/⚠ error.

## Design nits addressed in 0.4.0 (kept for history)
- Zone colors 2/3/4 reuse the region colors (red/green/amber) → a green zone can look like the Entry/Exit
  outline. Consider a zone palette that avoids the three region hues, or distinguish fill vs outline more.
- Toolbar can get wide with many controls; consider grouping/wrapping.
- Region layer buttons vs zone chips: the two-level model (top layer buttons, bottom per-zone) took a beat to
  discover — could be made more obvious.
- Grid cell borders + region outlines + target dots can get busy; a design pass could calm the visual hierarchy.

Current version: 1.8.0 (design pass 2026-09-21: segmented layer bar, cool-only zone palette, distance labels,
shaded area outside monitoring, selected-zone panel with Name / Proximity on-off / Delete, sync pill, footer Save bar). Commits are on `main` (github.com/RAR/ha-aqara-fp400). Full protocol/verification notes:
`~/fp400/VERIFY_1196.md`, `~/fp400/NOTES.md`; upstream PR handoff `~/fp400/PR_NOTES.md`.

## Software layer (issue #30)
`this._mode === "software"`: rectangles in cm in the sensor's x/y frame (`software_zones` attribute of the Zones sensor, saved with
`set_software_zones`). `_cmAt(ev)` inverts the card's own mapping (`x = (AHEAD_COL - cx) * 50`, `y` from `_distY`, so it works for
wall, corner and ceiling) and snaps with `_snapCm()`: `SNAPS[metric|imperial][key]`, key from the Snap select in the tools row
(`coarse`/`normal`/`fine`/`free` = 50/10/5/1 cm or 1 ft/6 in/3 in/1 cm; default `normal`, kept in localStorage `aqara-fp400-zone-card.snap`,
part of `_gridKey` so the subgrid is rebuilt; no subgrid lines for `free`). A press moving less than 4 px before the first change is still a
click (`press` in `_softDraw`), so a wobble cannot redraw a zone at a fine snap. A press on the selected rectangle moves it (body) or
resizes it (edge or corner within 8 px, `_softHit`; `_softCursor` sets `--fp-cursor` on hover); a press anywhere else redraws the selected
zone from the pressed corner. A click alone on another rectangle selects it (`_endStroke`), otherwise does nothing. The other layers
draw the rectangles as dashed outlines (`.soft.outline`, included in the `crop` box); `_subgrid` (the snap lines, built in `_buildGrid`)
shows on this layer only; `crop` is off on it. Control rebuilds ignore rectangle sizes while the
pointer is down (buttons must not be replaced under the pointer).

## Radar card (PR #42, KingDando8430)
`www/aqara-fp400-radar-card.js` (`<aqara-fp400-radar-card>`, editor `<aqara-fp400-radar-card-editor>` on `ha-form`): read-only view of the
same grid with people as icons, occupied zones framed with a 10 s hold (`HOLD_MS`, counted from the update in which the zone emptied,
live tracking only; without it the frames follow the zone occupancy sensors), entry/exit tinted while someone is in it. Options: `entity`
(found by the Zones sensor's attributes when omitted), `name` (hass.formatEntityName), `zoom` (default on; cuts rows below the last
zone/region/software zone), `person_count`, `zone_names` / `software_zone_names`. It has its own copy of the grid geometry (AHEAD, ceiling
window, corner glyphs, `_distY`, `_outline`): **mapping fixes in the zone card must be made here too.** Both cards define
`getEntitySuggestion` in `window.customCards` (HA 2026.6+ card picker) and an attribute-based `getStubConfig`.
