/*
 * Aqara FP400 zone card — paints detection zones and the entry/exit, interference and
 * monitoring regions on the sensor's 20 x 16 grid, and shows tracked people live.
 * Zones can be named (stored by the integration) and the Learn button runs the device's
 * background learning with a countdown.
 *
 * Config:
 *   type: custom:aqara-fp400-matter-zone-card
 *   entity: sensor.<device>_zones          (required; the "Zones" sensor of this integration)
 *   regions_entity: sensor.<device>_regions (optional; derived from `entity` when omitted)
 *   targets_entity: sensor.<device>_tracked_people   (optional; derived from `entity` when omitted)
 *   title: Living room                      (optional)
 *   sensor_at: top | bottom                 (optional; default top, like the Aqara app)
 *   mount: wall | left_corner | right_corner | ceiling
 *                                           (optional; default follows select.<device>_install_mode and
 *                                            select.<device>_side_install_position)
 *   crop: true                              (optional; show only the monitored area, the other regions and the zones
 *                                            instead of the whole grid. The sensor stays in view. Not used on a
 *                                            ceiling. Painting the Monitoring layer shows the whole grid again)
 */

// Defaults; the Zones sensor reports grid_cols/grid_rows and the card follows those.
let COLS = 16;
let ROWS = 20;
// column 8 is straight ahead of the sensor (x ≈ -25 cm); columns grow as x decreases
const AHEAD_COL = 8.5 - 25 / 50;
const CELL_CM = 50;
// Ceiling mount: the Aqara app shows a 16 x 16 view with the sensor in the middle; it is rows 2..17
// of the same cell mask (issue #20: every zone sits two rows lower in the mask than in the app's view).
const CEILING_ROW0 = 2;
const CEILING_ROWS = 16;
const FOOT_CM = 30.48;
const GUTTER = 1.6; // left gutter (grid units) for the distance labels
// Cool hues only, so a zone is never mistaken for the green/red/amber region outlines.
const ZONE_COLORS = ["#4f8ef7", "#a35bf7", "#19b5c9", "#e0409a", "#6e6cf0", "#7fb3ff", "#c084fc", "#ff8ad8"];
const REGION_KEYS = ["entry_exit", "interference", "monitoring"];
const TARGET_LABELS = { person: "Person", not_person: "Not a person", fan: "Fan", pet: "Pet", curtain: "Curtain", green_plants: "Plant", sweeper: "Robot vacuum", air_purifier: "Air purifier", child: "Child", unknown: "Unknown target" };
const REGION_META = {
  entry_exit: { label: "Entry/Exit", color: "#3bbf6a", dash: "", help: "Where people walk in and out. Paint the doorway cells." },
  interference: { label: "Interference", color: "#f75f4f", dash: "", help: "Things that fool the radar (fans, curtains). Paint them to ignore them." },
  monitoring: { label: "Monitoring", color: "#f2b600", dash: "0.35 0.25", help: "The area the sensor watches. Cells outside it are ignored." },
};
const SVG_NS = "http://www.w3.org/2000/svg";

class AqaraFp400ZoneCard extends HTMLElement {
  static getStubConfig(hass) {
    const entity = Object.keys(hass.states).find((id) => id.startsWith("sensor.") && id.endsWith("_zones"));
    return { entity: entity || "sensor.aqara_spatial_multi_sensor_fp400_zones" };
  }

  setConfig(config) {
    if (!config.entity) throw new Error("entity (the Zones sensor) is required");
    this._config = config;
    this._top = config.sensor_at !== "bottom"; // sensor drawn at the top, room extends downward (as in the Aqara app)
    if (config.mount && !["wall", "left_corner", "right_corner", "ceiling"].includes(config.mount)) throw new Error("mount must be wall, left_corner, right_corner or ceiling");
    if (config.units && !["auto", "metric", "imperial"].includes(config.units)) throw new Error("units must be auto, metric or imperial");
    this._mode = "zones"; // "zones" or a REGION_KEYS entry
    this._edit = null; // zones edit: Map<id, {cells:Set, proximity, type, name}>
    this._regionEdit = null; // region edit: {key, cells:Set}
    this._active = 1;
    this._pointerDown = false;
    this._paintValue = null;
    this._box = null; // visible part of the grid, see _applyCrop
    if (!this.shadowRoot) this._build();
  }

  set hass(hass) {
    this._hass = hass;
    this._render();
  }

  getCardSize() {
    return 8;
  }

  // ---------------------------------------------------------------- build

  _build() {
    const root = this.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>
        :host { display: block; }
        ha-card { display: block; padding: 16px; container-type: inline-size; }
        * { box-sizing: border-box; }

        .header { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
        .title { font-size: 1.15em; font-weight: 500; line-height: 1.3; }
        .sub { color: var(--secondary-text-color); font-size: 0.85em; margin-top: 2px; display: flex; align-items: center; gap: 6px; }
        .live-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--secondary-text-color); opacity: 0.5; }
        .live-dot.on { background: #3bbf6a; opacity: 1; box-shadow: 0 0 0 3px rgba(59, 191, 106, 0.25); }
        .sync { flex: none; font-size: 0.8em; padding: 4px 10px; border-radius: 12px; background: var(--secondary-background-color); color: var(--secondary-text-color); white-space: nowrap; }
        .sync.dirty { color: #b98300; background: rgba(242, 182, 0, 0.16); }
        .sync.busy { color: var(--primary-color); }
        .sync.bad { color: var(--error-color, #db4437); background: rgba(219, 68, 55, 0.14); }

        .layers { display: flex; flex-wrap: wrap; gap: 4px; padding: 4px; border-radius: 12px; background: var(--secondary-background-color); margin-bottom: 12px; }
        .layer { flex: 1 1 0; min-width: 0; min-height: 40px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 6px 8px; border-radius: 9px; cursor: pointer; font-size: 0.88em; color: var(--secondary-text-color); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; transition: background 0.15s, color 0.15s; }
        .layer:hover { color: var(--primary-text-color); }
        .layer.active { background: var(--card-background-color); color: var(--primary-text-color); font-weight: 600; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.18); }
        .layer .dot { flex: none; width: 10px; height: 10px; border-radius: 50%; }
        .layer .dot.zones { background: linear-gradient(135deg, #4f8ef7 50%, #a35bf7 50%); }
        .layer .dot.ring { background: none; border: 2.5px solid currentColor; }
        @container (max-width: 380px) { .layer { flex-basis: calc(50% - 2px); } }

        .grid { position: relative; width: 100%; aspect-ratio: ${COLS + GUTTER} / ${ROWS}; touch-action: none; user-select: none; border-radius: 10px; background: var(--secondary-background-color); overflow: hidden; }
        svg { width: 100%; height: 100%; display: block; }
        .cell { stroke: var(--divider-color, rgba(127,127,127,0.3)); stroke-width: 0.025; fill: var(--primary-text-color); fill-opacity: 0; cursor: crosshair; transition: fill-opacity 0.1s; }
        .cell.outside { fill-opacity: 0.07; }
        .cell.edge { fill-opacity: 0.04; }
        .cell.painted { fill-opacity: 0.6; }
        .cell.region-tint { fill-opacity: 0.16; }
        .cell.region-fill { fill-opacity: 0.45; }
        .cell.hover-zone:hover { fill-opacity: 0.35; }
        .gridline { stroke: var(--primary-text-color); stroke-opacity: 0.12; stroke-width: 0.04; }
        .ahead { stroke: var(--primary-text-color); stroke-opacity: 0.12; stroke-width: 0.04; stroke-dasharray: 0.3 0.3; }
        .label { fill: var(--secondary-text-color); font-size: 0.55px; font-family: inherit; }
        .sensor { fill: var(--primary-text-color); pointer-events: none; }
        .sensor-halo { fill: var(--primary-text-color); fill-opacity: 0.08; pointer-events: none; }
        .sensor-eye { pointer-events: none; }
        .region-outline { fill: none; stroke-width: 0.16; stroke-linecap: square; stroke-linejoin: round; }
        .region-outline.dim { stroke-opacity: 0.55; }
        .target { fill: var(--primary-color); stroke: var(--card-background-color, #fff); stroke-width: 0.1; cursor: pointer; }
        .target.still { fill: var(--card-background-color, #fff); stroke: var(--primary-color); stroke-width: 0.12; }
        .target-halo { fill: var(--primary-color); fill-opacity: 0.18; }
        .target.other { fill: var(--secondary-text-color); stroke: var(--card-background-color, #fff); stroke-dasharray: 0.12 0.08; }
        .target.other.still { fill: var(--card-background-color, #fff); stroke: var(--secondary-text-color); }

        .tools { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 12px; }
        .chip { display: inline-flex; align-items: center; gap: 8px; min-height: 40px; padding: 6px 14px 6px 10px; border-radius: 20px; cursor: pointer; font-size: 0.92em; border: 2px solid transparent; background: var(--secondary-background-color); color: var(--primary-text-color); transition: border-color 0.15s, background 0.15s; }
        .chip:hover { border-color: var(--divider-color); }
        .chip .dot { width: 14px; height: 14px; border-radius: 50%; }
        .chip .n { color: var(--secondary-text-color); font-size: 0.85em; }
        .chip.active { border-color: var(--primary-text-color); }
        .chip.active .n { color: inherit; }
        .chip.new { border-style: dashed; border-color: var(--divider-color); }
        .chip.new.active { border-color: var(--primary-text-color); }
        .chip.new .dot { opacity: 0.5; }
        .chip.erase .dot { background: none; border: 2px solid currentColor; opacity: 0.5; }

        .panel { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 10px; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--divider-color); font-size: 0.9em; }
        .panel:empty { display: none; }
        .panel .name { font-weight: 600; display: inline-flex; align-items: center; gap: 8px; }
        .panel .name .dot { width: 12px; height: 12px; border-radius: 50%; }
        .panel .meta { color: var(--secondary-text-color); }
        .panel .spacer { flex: 1; min-width: 8px; }
        .panel .btns { display: flex; gap: 8px; flex: none; }
        .panel .name-input { flex: 1 1 140px; min-width: 0; min-height: 36px; font: inherit; padding: 6px 10px; border-radius: 8px; border: 1px solid var(--divider-color); background: var(--card-background-color); color: var(--primary-text-color); }

        button { font: inherit; background: var(--primary-color); color: var(--text-primary-color, #fff); border: 0; border-radius: 8px; padding: 8px 16px; min-height: 40px; cursor: pointer; font-size: 0.92em; }
        button.secondary { background: var(--secondary-background-color); color: var(--primary-text-color); }
        button.ghost { background: transparent; color: var(--primary-text-color); border: 1px solid var(--divider-color); }
        button.danger { color: var(--error-color, #db4437); }
        button:disabled { opacity: 0.4; cursor: default; }
        button.small { min-height: 34px; padding: 6px 12px; font-size: 0.86em; }

        .footer { display: flex; align-items: center; gap: 8px; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--divider-color); }
        .footer .hint { flex: 1; color: var(--secondary-text-color); font-size: 0.82em; line-height: 1.35; }
        .footer.dirty .hint { color: var(--primary-text-color); }
        .footer.warn .hint { color: var(--error-color, #db4437); font-weight: 500; }
        .footer .actions { display: flex; gap: 8px; flex: none; }
        .error { color: var(--error-color); font-size: 0.85em; margin-top: 8px; }
        .error:empty { display: none; }
      </style>
      <ha-card>
        <div class="header">
          <div>
            <div class="title"></div>
            <div class="sub"><span class="live-dot"></span><span class="sub-text"></span></div>
          </div>
          <span class="sync"></span>
        </div>
        <div class="layers"></div>
        <div class="grid"><svg></svg></div>
        <div class="tools"></div>
        <div class="panel"></div>
        <div class="footer"><span class="hint"></span><span class="actions"></span></div>
        <div class="error"></div>
      </ha-card>`;
    this._svg = root.querySelector("svg");
    this._buildGrid();

    const grid = root.querySelector(".grid");
    grid.addEventListener("pointerdown", (ev) => this._onPointer(ev, true));
    grid.addEventListener("pointermove", (ev) => this._onPointer(ev, false));
    grid.addEventListener("pointerup", () => this._endStroke());
    grid.addEventListener("pointercancel", () => this._endStroke());
    grid.addEventListener("pointerleave", () => this._endStroke());
  }

  _el(tag, attrs = {}, cls = "") {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    if (cls) el.setAttribute("class", cls);
    return el;
  }

  // rows drawn: the whole mask on a wall, the app's 16-row window around the sensor on a ceiling
  _viewRows() {
    return this._ceiling ? CEILING_ROWS : ROWS;
  }

  // y of a row's top edge in the SVG: row 0 is nearest the sensor, at the top (default) or the bottom;
  // on a ceiling the window starts at CEILING_ROW0 and the sensor is in the middle
  _rowY(r) {
    if (this._ceiling) r -= CEILING_ROW0;
    return this._top ? r : this._viewRows() - 1 - r;
  }

  // y of a distance from the sensor in cm (signed on a ceiling: + is drawn downwards from the
  // middle when sensor_at is top, matching the Aqara app; verified with three positions in #20)
  _distY(cm) {
    const origin = this._ceiling ? CEILING_ROWS / 2 : 0;
    return this._top ? origin + cm / CELL_CM : this._viewRows() - origin - cm / CELL_CM;
  }

  // feet when asked for, or when Home Assistant's unit system is US customary (units: auto)
  _imperial() {
    const units = this._config.units || "auto";
    if (units !== "auto") return units === "imperial";
    return this._hass?.config?.unit_system?.length === "mi";
  }

  // a distance in cm as "1.2 m" or "3.9 ft"
  _fmtDist(cm) {
    return this._imperial() ? `${(cm / FOOT_CM).toFixed(1)} ft` : `${(cm / 100).toFixed(1)} m`;
  }

  // a distance in cm as feet and inches, e.g. 3′3″
  _feetInches(cm) {
    const inches = Math.round(cm / 2.54);
    return `${Math.floor(inches / 12)}′${inches % 12}″`;
  }

  // crop: true draws only the bounding box of the monitoring range, the other regions and the zones (plus
  // half a cell), so a small room does not leave most of the card empty. The sensor's edge always stays in
  // the box, so the picture keeps its orientation. The distance labels move to the cropped edge.
  // The box holds still during a stroke and only grows while there are unsaved changes; Save, Revert and
  // switching layers reset it.
  _applyCrop(zones, regions, editingRegion) {
    const grid = this.shadowRoot.querySelector(".grid");
    if (this._config.crop && this._pointerDown && this._viewKey) return; // no shifting under the pointer
    let box = null;
    if (this._config.crop && !this._ceiling && editingRegion !== "monitoring" && regions.monitoring.size) {
      const used = new Set();
      for (const key of REGION_KEYS) for (const idx of regions[key]) used.add(idx);
      for (const zone of zones.values()) for (const idx of zone.cells) used.add(idx);
      let r0 = ROWS, r1 = -1, c0 = COLS, c1 = -1;
      for (const idx of used) {
        const r = Math.floor(idx / COLS), c = idx % COLS;
        r0 = Math.min(r0, r);
        r1 = Math.max(r1, r);
        c0 = Math.min(c0, c);
        c1 = Math.max(c1, c);
      }
      const top = this._top ? r0 : ROWS - 1 - r1;
      const bottom = this._top ? r1 + 1 : ROWS - r0;
      box = { x0: Math.max(0, c0 - 0.5), x1: Math.min(COLS, c1 + 1.5), y0: Math.max(0, top - 0.5), y1: Math.min(ROWS, bottom + 0.5) };
      // keep the sensor glyph (on the near edge) in view, see _placeSensor
      const mode = this._mount();
      const sx = mode === "left_corner" ? 0 : mode === "right_corner" ? COLS : AHEAD_COL;
      const sy = this._top ? 0 : ROWS;
      box.x0 = Math.max(0, Math.min(box.x0, sx - 0.6));
      box.x1 = Math.min(COLS, Math.max(box.x1, sx + 0.6));
      box.y0 = Math.min(box.y0, sy);
      box.y1 = Math.max(box.y1, sy);
      const old = (this._edit || this._regionEdit) && this._box;
      if (old) {
        box = { x0: Math.min(box.x0, old.x0), x1: Math.max(box.x1, old.x1), y0: Math.min(box.y0, old.y0), y1: Math.max(box.y1, old.y1) };
      }
    }
    const b = box || { x0: 0, x1: COLS, y0: 0, y1: this._viewRows() };
    this._box = b; // also what tracked people are clamped to
    const view = `${b.x0 - GUTTER} ${b.y0} ${b.x1 - b.x0 + GUTTER} ${b.y1 - b.y0}`;
    if (view === this._viewKey) return; // render runs several times a second with live tracking
    this._viewKey = view;
    this._svg.setAttribute("viewBox", view);
    grid.style.aspectRatio = `${b.x1 - b.x0 + GUTTER} / ${b.y1 - b.y0}`;
    this._svg.querySelectorAll("text.label").forEach((t) => t.setAttribute("x", b.x0 - 0.25));
  }

  _gridKey() {
    return `${COLS}x${ROWS}:${this._ceiling ? "ceiling" : "side"}:${this._imperial() ? "ft" : "m"}`;
  }

  _buildGrid() {
    this._gridDims = this._gridKey();
    this._viewKey = null; // the view box is set again by _applyCrop
    this._box = null;
    this._svg.innerHTML = "";
    const viewRows = this._viewRows();
    this._svg.setAttribute("viewBox", `${-GUTTER} 0 ${COLS + GUTTER} ${viewRows}`);
    this.shadowRoot.querySelector(".grid").style.aspectRatio = `${COLS + GUTTER} / ${viewRows}`;

    // distance labels + guide lines every metre (2 rows, so they sit on cell edges; in feet the
    // same lines read 3′3″, 6′7″, ...), and the straight-ahead line (a cross on a ceiling, where
    // the distances run both ways from the sensor in the middle)
    const guides = this._el("g");
    const imperial = this._imperial();
    const label = (cm) => (imperial ? this._feetInches(cm) : `${cm / 100} m`);
    if (this._ceiling) {
      for (let d = 2; d < CEILING_ROWS / 2; d += 2) {
        for (const sign of [1, -1]) {
          const y = this._distY(sign * d * CELL_CM);
          guides.appendChild(this._el("line", { x1: 0, y1: y, x2: COLS, y2: y }, "gridline"));
          const t = this._el("text", { x: -0.25, y: y + 0.2, "text-anchor": "end" }, "label");
          t.textContent = label(d * CELL_CM);
          guides.appendChild(t);
        }
      }
      this._aheadLine = this._el("g", {}, "ahead");
      this._aheadLine.appendChild(this._el("line", { x1: COLS / 2, y1: 0, x2: COLS / 2, y2: viewRows }, "ahead"));
      this._aheadLine.appendChild(this._el("line", { x1: 0, y1: viewRows / 2, x2: COLS, y2: viewRows / 2 }, "ahead"));
    } else {
      for (let r = 2; r < ROWS; r += 2) {
        const y = this._distY(r * CELL_CM);
        guides.appendChild(this._el("line", { x1: 0, y1: y, x2: COLS, y2: y }, "gridline"));
        const t = this._el("text", { x: -0.25, y: y + 0.2, "text-anchor": "end" }, "label");
        t.textContent = label(r * CELL_CM);
        guides.appendChild(t);
      }
      this._aheadLine = this._el("line", { x1: AHEAD_COL, y1: 0, x2: AHEAD_COL, y2: ROWS }, "ahead");
    }
    guides.appendChild(this._aheadLine);
    this._svg.appendChild(guides);

    this._cells = [];
    const cellLayer = this._el("g");
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const rect = this._el("rect", { x: c, y: this._rowY(r), width: 1, height: 1 }, "cell");
        rect.dataset.index = r * COLS + c;
        // rows outside the ceiling window exist in the mask but the app never shows them
        if (this._ceiling && (r < CEILING_ROW0 || r >= CEILING_ROW0 + CEILING_ROWS)) rect.style.display = "none";
        cellLayer.appendChild(rect);
        this._cells.push(rect);
      }
    }
    this._svg.appendChild(cellLayer);

    this._regionLayer = this._el("g");
    this._svg.appendChild(this._regionLayer);

    this._sensorGlyph = this._el("g");
    this._svg.appendChild(this._sensorGlyph);
    this._sensorMode = null;
    this._placeSensor(this._mount());

    this._targetLayer = this._el("g");
    this._svg.appendChild(this._targetLayer);
  }

  // wall | left_corner | right_corner | ceiling: the card's config, else the device's install
  // mode (top mount = ceiling) and side-install setting
  _mount() {
    if (this._config.mount) return this._config.mount;
    // The selects' entity IDs follow their translated names ("Install mode", "Side install
    // position"); the shorter "_side_install" is kept for setups that renamed it.
    const base = this._config.entity.replace(/^sensor\./, "select.").replace(/_zones$/, "");
    const states = this._hass?.states || {};
    if (states[base + "_install_mode"]?.state === "top_mount") return "ceiling";
    const state = (states[base + "_side_install_position"] || states[base + "_side_install"])?.state;
    return state === "left_corner" || state === "right_corner" ? state : "wall";
  }

  // Draw the sensor where it is mounted. Corner mounts keep the same cell grid (verified on a
  // left-corner unit: the cell next to the sensor is row 0, column 0), so only the glyph moves
  // and the straight-ahead line goes away. A ceiling unit looks down from the middle of its
  // 16 x 16 window (the grid itself is rebuilt for that, see _buildGrid).
  _placeSensor(mode) {
    if (mode === this._sensorMode) return;
    this._sensorMode = mode;
    const g = this._sensorGlyph;
    g.innerHTML = "";
    if (mode === "ceiling") {
      const [cx, cy] = [COLS / 2, CEILING_ROWS / 2];
      g.appendChild(this._el("circle", { cx, cy, r: 1.4 }, "sensor-halo"));
      g.appendChild(this._el("circle", { cx, cy, r: 0.42 }, "sensor"));
      g.appendChild(this._el("circle", { cx, cy, r: 0.18, fill: "var(--card-background-color, #fff)" }, "sensor-eye"));
      if (this._aheadLine) this._aheadLine.style.display = "";
      return;
    }
    const sy = this._top ? 0 : ROWS; // sensor edge
    const dir = this._top ? 1 : -1; // triangle points into the room
    const sx = mode === "left_corner" ? 0 : mode === "right_corner" ? COLS : AHEAD_COL;
    g.appendChild(this._el("circle", { cx: sx, cy: sy, r: 1.4 }, "sensor-halo"));
    const tri = this._el("path", { d: `M ${sx - 0.55} ${sy} L ${sx} ${sy + dir * 0.65} L ${sx + 0.55} ${sy} Z` }, "sensor");
    if (mode !== "wall") tri.setAttribute("transform", `rotate(${(mode === "left_corner" ? -45 : 45) * dir} ${sx} ${sy})`);
    g.appendChild(tri);
    if (this._aheadLine) this._aheadLine.style.display = mode === "wall" ? "" : "none";
  }

  // ---------------------------------------------------------------- state (zones)

  _entityZones() {
    const state = this._hass?.states[this._config.entity];
    const zones = new Map();
    for (const zone of state?.attributes?.zones || []) {
      zones.set(zone.id, { cells: new Set(zone.cells.map(([r, c]) => r * COLS + c)), proximity: (zone.proximity_detection ?? zone.enabled) !== false, type: zone.type || 0, name: zone.name || "" });
    }
    return zones;
  }

  _zones() {
    return this._edit ? this._edit.zones : this._entityZones();
  }

  _startEdit() {
    if (!this._edit) {
      const zones = new Map();
      for (const [id, zone] of this._entityZones()) zones.set(id, { ...zone, cells: new Set(zone.cells) });
      this._edit = { zones };
    }
    return this._edit.zones;
  }

  // ---------------------------------------------------------------- state (regions)

  _regionsEntity() {
    return this._config.regions_entity || this._config.entity.replace(/_zones$/, "_regions");
  }

  _entityRegions() {
    const attrs = this._hass?.states[this._regionsEntity()]?.attributes?.regions || {};
    const out = {};
    for (const key of REGION_KEYS) {
      out[key] = new Set((attrs[key] || []).map(([r, c]) => r * COLS + c));
    }
    return out;
  }

  // cells of every region, with the one being edited overridden
  _regions() {
    const out = this._entityRegions();
    if (this._regionEdit) out[this._regionEdit.key] = this._regionEdit.cells;
    return out;
  }

  _startRegionEdit(key) {
    if (!this._regionEdit || this._regionEdit.key !== key) {
      this._regionEdit = { key, cells: new Set(this._entityRegions()[key]) };
    }
    return this._regionEdit.cells;
  }

  _targetsEntity() {
    return this._config.targets_entity || this._config.entity.replace(/_zones$/, "_tracked_people");
  }

  _deviceId() {
    return this._hass?.entities?.[this._config.entity]?.device_id;
  }

  _maxZones() {
    return this._hass?.states[this._config.entity]?.attributes?.max_zones || 8;
  }

  _zoneColor(id) {
    return ZONE_COLORS[(id - 1) % ZONE_COLORS.length];
  }

  // "Bed" if the zone is named, else "Zone 3"
  _zoneLabel(id, zones) {
    const name = (zones || this._entityZones()).get(id)?.name;
    return name ? name : `Zone ${id}`;
  }

  // background learning: the Zones sensor says until when the device is busy and what came out
  _learning(state) {
    const attrs = state?.attributes || {};
    const until = attrs.learning_until ? Date.parse(attrs.learning_until) : 0;
    const left = until ? Math.max(0, Math.ceil((until - Date.now()) / 1000)) : 0;
    const finished = attrs.learning_finished_at ? Date.parse(attrs.learning_finished_at) : 0;
    const fresh = finished && Date.now() - finished < 60000;
    return { active: !!until && until > Date.now() - 15000, left, fresh, zones: attrs.learning_zones };
  }

  // ---------------------------------------------------------------- render

  _render() {
    if (!this._hass || !this.shadowRoot) return;
    const root = this.shadowRoot;
    const state = this._hass.states[this._config.entity];
    const cols = Number(state?.attributes?.grid_cols) || COLS;
    const rows = Number(state?.attributes?.grid_rows) || ROWS;
    COLS = cols;
    ROWS = rows;
    this._ceiling = this._mount() === "ceiling";
    if (this._gridKey() !== this._gridDims) this._buildGrid();
    this._placeSensor(this._mount());
    root.querySelector(".title").textContent = this._config.title || state?.attributes?.friendly_name?.replace(/ Zones$/, "") || "FP400";
    const targetsState = this._hass.states[this._targetsEntity()];
    const targets = targetsState?.attributes?.targets || [];
    const live = !!targetsState?.attributes?.live_tracking;
    root.querySelector(".live-dot").classList.toggle("on", live);
    const activity = targetsState?.attributes?.activity_state;
    const people = targets.filter((t) => !t.type || t.type === "person" || t.type === "child").length;
    const others = targets.length - people;
    root.querySelector(".sub-text").textContent = state
      ? `${people === 1 ? "1 person" : `${people} people`}${others ? ` + ${others} other` : ""}${activity && activity !== "unknown" ? ` · ${activity}` : ""}${live ? " · live" : " · live tracking off"}`
      : "entity not found";
    this._renderSync(state);

    const zones = this._zones();
    const regions = this._regions();
    const editingRegion = this._mode !== "zones" ? this._mode : null;
    const monitored = regions.monitoring;
    const shadeOutside = monitored.size > 0 && editingRegion !== "monitoring";
    this._applyCrop(zones, regions, editingRegion);

    const owner = new Array(ROWS * COLS).fill(null);
    for (const [id, zone] of zones) for (const idx of zone.cells) owner[idx] = id;

    this._cells.forEach((rect, idx) => {
      rect.setAttribute("class", "cell");
      rect.style.fill = "";
      const zoneId = owner[idx];
      if (editingRegion && regions[editingRegion].has(idx)) {
        rect.classList.add("region-fill");
        rect.style.fill = REGION_META[editingRegion].color;
      } else if (zoneId !== null) {
        rect.classList.add(editingRegion ? "region-tint" : "painted");
        rect.style.fill = this._zoneColor(zoneId);
      } else if (shadeOutside && !monitored.has(idx)) {
        rect.classList.add("outside");
      } else if (this._ceiling && (idx % COLS === 0 || idx % COLS === COLS - 1)) {
        rect.classList.add("edge"); // the app marks the outermost columns as "edge"
      }
      if (!editingRegion && this._active > 0 && zoneId === null && !rect.classList.contains("outside")) {
        rect.classList.add("hover-zone");
        rect.style.fill = this._zoneColor(this._active);
      }
    });

    // regions are drawn as a single outline around their area (the edited one is solid, above)
    this._regionLayer.innerHTML = "";
    for (const key of REGION_KEYS) {
      if (key === editingRegion || regions[key].size === 0) continue;
      const path = this._regionOutline(regions[key], REGION_META[key]);
      if (editingRegion) path.classList.add("dim");
      this._regionLayer.appendChild(path);
    }

    this._targetLayer.innerHTML = "";
    for (const t of targets) {
      const bx = this._box || { x0: 0, x1: COLS, y0: 0, y1: this._viewRows() };
      const cx = Math.min(bx.x1 - 0.3, Math.max(bx.x0 + 0.3, AHEAD_COL - t.x / CELL_CM));
      const cy = Math.min(bx.y1 - 0.3, Math.max(bx.y0 + 0.3, this._distY(t.y)));
      const still = t.activity === "still";
      const person = !t.type || t.type === "person" || t.type === "child";
      if (!still && person) this._targetLayer.appendChild(this._el("circle", { cx, cy, r: 0.7 }, "target-halo"));
      const dot = this._el("circle", { cx, cy, r: 0.36 }, "target" + (still ? " still" : "") + (person ? "" : " other"));
      const title = this._el("title");
      const along = this._ceiling ? `${this._fmtDist(Math.abs(t.y))} ${t.y < 0 ? "back" : "forward"}` : `${this._fmtDist(t.y)} ahead`;
      title.textContent = `${TARGET_LABELS[t.type] || "Person"} ${t.id}: ${along}, ${this._fmtDist(Math.abs(t.x))} ${t.x < 0 ? "right" : "left"}, ${t.activity}${t.zones?.length ? ", in " + t.zones.map((z) => this._zoneLabel(z, zones)).join(", ") : ""}`;
      dot.appendChild(title);
      // a click on a dot offers to forget it (ghosts); stop it reaching the painting handler
      dot.addEventListener("pointerdown", (ev) => { ev.stopPropagation(); this._forget = t.id; this._controlsKey = null; this._render(); });
      this._targetLayer.appendChild(dot);
    }

    // Rebuild the controls only when their inputs change: hass updates arrive several times a
    // second while live tracking is on, and replacing a button between mousedown and mouseup
    // swallows the click.
    const key = JSON.stringify([
      this._mode, this._active, !!this._saving, !!this._edit, this._regionEdit?.key, !!this._confirmedEmpty, this._forget,
      [...zones].map(([id, z]) => [id, z.cells.size, z.proximity, z.name]),
      REGION_KEYS.map((k) => regions[k].size),
      state?.attributes?.max_zones,
      this._learning(state).active,
    ]);
    if (key !== this._controlsKey) {
      this._controlsKey = key;
      this._renderLayers(zones, regions);
      this._renderTools(zones, regions, state);
    }
  }

  // an SVG path tracing the perimeter of a set of cells (boundary edges only)
  _regionOutline(cells, meta) {
    const has = (r, c) => r >= 0 && r < ROWS && c >= 0 && c < COLS && cells.has(r * COLS + c);
    const seg = [];
    for (const idx of cells) {
      const r = Math.floor(idx / COLS);
      const c = idx % COLS;
      const yTop = this._rowY(r);
      const yBot = yTop + 1;
      const [yNear, yFar] = this._top ? [yTop, yBot] : [yBot, yTop]; // edges toward / away from the sensor
      if (!has(r + 1, c)) seg.push(`M ${c} ${yFar} L ${c + 1} ${yFar}`);
      if (!has(r - 1, c)) seg.push(`M ${c} ${yNear} L ${c + 1} ${yNear}`);
      if (!has(r, c - 1)) seg.push(`M ${c} ${yTop} L ${c} ${yBot}`);
      if (!has(r, c + 1)) seg.push(`M ${c + 1} ${yTop} L ${c + 1} ${yBot}`);
    }
    const attrs = { d: seg.join(" "), stroke: meta.color };
    if (meta.dash) attrs["stroke-dasharray"] = meta.dash;
    return this._el("path", attrs, "region-outline");
  }

  _renderSync(state) {
    const el = this.shadowRoot.querySelector(".sync");
    let text = "Synced";
    let cls = "";
    const dirty = this._mode === "zones" ? !!this._edit : !!(this._regionEdit && this._regionEdit.key === this._mode);
    if (this._saving) {
      text = "Saving…";
      cls = "busy";
    } else if (dirty) {
      text = "Unsaved changes";
      cls = "dirty";
    } else {
      const rstate = this._hass.states[this._regionsEntity()]?.attributes;
      // a region error is shown on every layer: a rejected monitoring range matters even while editing zones
      const badRegion = REGION_KEYS.find((k) => rstate?.error?.[k]);
      const regionError = badRegion && `Error: ${REGION_META[badRegion].label}: ${rstate.error[badRegion]}`;
      if (this._mode === "zones") {
        const learning = this._learning(state);
        if (learning.active) [text, cls] = [learning.left ? `Learning… ${learning.left} s` : "Learning… reading zones", "busy"];
        else if (state?.attributes?.pending) [text, cls] = ["Verifying…", "busy"];
        else if (state?.attributes?.error) [text, cls] = ["Error: " + state.attributes.error, "bad"];
        else if (regionError) [text, cls] = [regionError, "bad"];
        else if (learning.fresh) text = `Learning done · ${learning.zones === 1 ? "1 zone" : `${learning.zones} zones`}`;
        // tick the countdown (and clear the "done" note) without waiting for a state change
        clearTimeout(this._learnTick);
        if (learning.active || learning.fresh) this._learnTick = setTimeout(() => { this._controlsKey = null; this._render(); }, 1000);
      } else if (rstate?.pending?.[this._mode]) [text, cls] = ["Verifying…", "busy"];
      else if (rstate?.error?.[this._mode]) [text, cls] = ["Error: " + rstate.error[this._mode], "bad"];
      else if (regionError) [text, cls] = [regionError, "bad"];
    }
    el.textContent = text;
    el.className = "sync " + cls;
  }

  _renderLayers(zones, regions) {
    const bar = this.shadowRoot.querySelector(".layers");
    bar.innerHTML = "";
    const mk = (key, label, dotHtml, tip) => {
      const b = document.createElement("span");
      b.className = "layer" + (this._mode === key ? " active" : "");
      b.innerHTML = dotHtml + `<span>${label}</span>`;
      b.title = tip;
      b.addEventListener("click", () => {
        if (this._mode === key) return;
        this._mode = key;
        this._box = null;
        if (key === "zones" && !zones.has(this._active)) this._active = [...zones.keys()].sort((a, b) => a - b)[0] || 1;
        this._render();
      });
      bar.appendChild(b);
    };
    mk("zones", `Zones${zones.size ? ` (${zones.size})` : ""}`, `<span class="dot zones"></span>`, "Detection zones — each one becomes an occupancy sensor");
    for (const key of REGION_KEYS) {
      const m = REGION_META[key];
      mk(key, m.label, `<span class="dot ring" style="color:${m.color}${regions[key].size ? "" : ";opacity:0.4"}"></span>`, m.help);
    }
  }

  _renderTools(zones, regions, state) {
    const tools = this.shadowRoot.querySelector(".tools");
    const panel = this.shadowRoot.querySelector(".panel");
    tools.innerHTML = "";
    panel.innerHTML = "";
    panel.className = "panel";
    if (this._mode === "zones") this._zoneTools(tools, panel, zones, state);
    else this._regionTools(tools, panel, regions);
    if (this._forget != null) this._forgetPanel(panel);
  }

  // offered after a click on a target dot: the sensor drops that track (a real person comes back)
  _forgetPanel(panel) {
    const id = this._forget;
    panel.innerHTML = `<span class="name">Person ${id}</span>
      <span class="meta">Forget this target? The sensor drops it; a real person is picked up again within seconds. For a spot that keeps producing ghosts, paint it into the interference region.</span><span class="spacer"></span>`;
    const group = document.createElement("span");
    group.className = "btns";
    const cancel = document.createElement("button");
    cancel.className = "secondary small";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => { this._forget = null; this._render(); });
    group.appendChild(cancel);
    const forget = document.createElement("button");
    forget.className = "secondary small danger";
    forget.textContent = "Forget";
    forget.disabled = this._saving;
    forget.addEventListener("click", async () => {
      await this._runService("remove_target", { target_id: id });
      this._forget = null;
      this._render();
    });
    group.appendChild(forget);
    panel.appendChild(group);
  }

  _zoneTools(tools, panel, zones, state) {
    const max = state?.attributes?.max_zones || 8;
    // show a chip only for zones that exist, plus the empty one currently being added
    const ids = [...zones.keys()].sort((a, b) => a - b);
    const adding = this._active > 0 && !zones.has(this._active);
    if (adding) ids.push(this._active);
    for (const id of ids) {
      const exists = zones.has(id);
      const chip = document.createElement("span");
      chip.className = "chip" + (this._active === id ? " active" : "") + (exists ? "" : " new");
      chip.innerHTML = `<span class="dot" style="background:${this._zoneColor(id)}"></span><span>${exists ? this._esc(this._zoneLabel(id, zones)) : `Zone ${id}`}</span>` + (exists ? `<span class="n">${zones.get(id).cells.size}</span>` : "");
      chip.title = exists ? `Select zone ${id} to paint it` : "New zone — paint cells on the grid";
      chip.addEventListener("click", () => { this._active = id; this._render(); });
      tools.appendChild(chip);
    }
    if (zones.size) {
      const erase = document.createElement("span");
      erase.className = "chip erase" + (this._active === 0 ? " active" : "");
      erase.innerHTML = `<span class="dot"></span><span>Erase</span>`;
      erase.title = "Drag over cells to remove them from any zone";
      erase.addEventListener("click", () => { this._active = 0; this._render(); });
      tools.appendChild(erase);
    }
    const nextId = this._freeZoneId(zones, max);
    if (!adding) {
      const add = document.createElement("button");
      add.className = "ghost";
      add.textContent = "+ Add zone";
      add.disabled = !nextId || this._saving;
      add.title = nextId ? "" : `All ${max} zones are in use`;
      add.addEventListener("click", () => { this._active = nextId; this._render(); });
      tools.appendChild(add);
    }
    const learning = this._learning(state);
    const learn = document.createElement("button");
    learn.className = "ghost";
    learn.textContent = learning.active ? "Learning…" : "Learn";
    learn.title = "AI space background learning: the sensor watches the room for about half a minute and proposes zones itself";
    learn.disabled = this._saving || learning.active || !!this._edit;
    learn.addEventListener("click", async () => { await this._runService("start_learning", {}); this._controlsKey = null; this._render(); });
    tools.appendChild(learn);

    // detail panel for the selected zone
    if (zones.has(this._active)) {
      const zone = zones.get(this._active);
      panel.innerHTML = `<span class="name"><span class="dot" style="background:${this._zoneColor(this._active)}"></span>${this._esc(this._zoneLabel(this._active, zones))}</span>
        <span class="meta">${zone.name ? `zone ${this._active} · ` : ""}${zone.cells.size} cells · proximity ${zone.proximity ? "on" : "off"}</span><span class="spacer"></span>`;
      const group = document.createElement("span");
      group.className = "btns";
      const rename = document.createElement("button");
      rename.className = "secondary small";
      rename.textContent = zone.name ? "Rename" : "Name";
      rename.disabled = this._saving;
      rename.addEventListener("click", () => this._renameZone(panel, this._active, zone.name));
      group.appendChild(rename);
      const toggle = document.createElement("button");
      toggle.className = "secondary small";
      toggle.textContent = zone.proximity ? "Proximity off" : "Proximity on";
      toggle.title = "The zone's proximity detection setting (field 3 of the zone struct)";
      toggle.disabled = this._saving;
      toggle.addEventListener("click", () => this._toggleProximity(this._active));
      group.appendChild(toggle);
      const del = document.createElement("button");
      del.className = "secondary small danger";
      del.textContent = "Delete";
      del.disabled = this._saving;
      del.addEventListener("click", () => this._deleteZone(this._active));
      group.appendChild(del);
      panel.appendChild(group);
    } else if (adding) {
      panel.innerHTML = `<span class="name"><span class="dot" style="background:${this._zoneColor(this._active)}"></span>New zone ${this._active}</span>
        <span class="meta">paint cells on the grid to create it</span>`;
    } else if (this._active === 0) {
      panel.innerHTML = `<span class="name">Erase</span><span class="meta">drag over cells to remove them from any zone</span>`;
    }

    const hint = zones.size || adding
      ? "Click or drag on the grid to paint the selected zone. Painting over another zone moves those cells."
      : "No zones yet. Each zone becomes its own occupancy sensor in Home Assistant.";
    const removingAll = this._confirmedEmpty && this._zones().size === 0;
    this._actionButtons(hint, !!this._edit, () => { this._edit = null; this._confirmedEmpty = false; this._box = null; this._render(); }, () => this._save(), removingAll ? `This removes all ${this._entityZones().size} zones from the device. Press Save again to confirm.` : null);
  }

  _esc(text) {
    return String(text).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
  }

  // swap the zone panel for a name box; the name is stored by the integration, not on the device
  _renameZone(panel, id, current) {
    panel.innerHTML = `<span class="name"><span class="dot" style="background:${this._zoneColor(id)}"></span>Zone ${id}</span>`;
    const input = document.createElement("input");
    input.className = "name-input";
    input.maxLength = 32;
    input.placeholder = "Name (empty to clear)";
    input.value = current || "";
    panel.appendChild(input);
    const group = document.createElement("span");
    group.className = "btns";
    const cancel = document.createElement("button");
    cancel.className = "secondary small";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => { this._controlsKey = null; this._render(); });
    group.appendChild(cancel);
    const save = document.createElement("button");
    save.className = "small";
    save.textContent = "Save name";
    const submit = async () => {
      await this._runService("set_zone_name", { zone_id: id, name: input.value.trim() });
      this._controlsKey = null;
      this._render();
    };
    save.addEventListener("click", submit);
    input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") submit(); if (ev.key === "Escape") cancel.click(); });
    group.appendChild(save);
    panel.appendChild(group);
    input.focus();
    input.select();
  }

  _freeZoneId(zones, max) {
    for (let id = 1; id <= max; id++) if (!zones.has(id)) return id;
    return 0;
  }

  _deleteZone(id) {
    const zones = this._startEdit();
    zones.delete(id);
    this._active = [...zones.keys()].sort((a, b) => a - b)[0] || this._freeZoneId(zones, this._maxZones());
    this._render();
  }

  _regionTools(tools, panel, regions) {
    const key = this._mode;
    const meta = REGION_META[key];
    const count = regions[key].size;
    panel.innerHTML = `<span class="name"><span class="dot" style="background:${meta.color}"></span>${meta.label}</span><span class="meta">${count ? `${count} cells` : "not set"} · ${meta.help}</span><span class="spacer"></span>`;
    const clear = document.createElement("button");
    clear.className = "secondary small";
    const inverted = key === "monitoring";
    clear.textContent = inverted ? "Full range" : "Clear";
    clear.title = inverted ? "Monitor the whole grid" : "Remove every cell of this region";
    clear.disabled = this._saving || (inverted ? count === ROWS * COLS : count === 0);
    clear.addEventListener("click", () => {
      const cells = this._startRegionEdit(key);
      cells.clear();
      if (inverted) for (let i = 0; i < ROWS * COLS; i++) cells.add(i);
      this._render();
    });
    panel.appendChild(clear);

    const dirty = !!(this._regionEdit && this._regionEdit.key === key);
    this._actionButtons("Click or drag on the grid to add cells; drag from a filled cell to remove.", dirty, () => { this._regionEdit = null; this._box = null; this._render(); }, () => this._saveRegion());
  }

  _actionButtons(hint, dirty, onRevert, onSave, warning = null) {
    const footer = this.shadowRoot.querySelector(".footer");
    footer.classList.toggle("dirty", dirty);
    footer.classList.toggle("warn", !!warning);
    footer.querySelector(".hint").textContent = warning || (dirty ? "You have unsaved changes." : hint);
    const actions = footer.querySelector(".actions");
    actions.innerHTML = "";

    const revert = document.createElement("button");
    revert.className = "ghost";
    revert.textContent = "Revert";
    revert.disabled = !dirty || this._saving;
    revert.addEventListener("click", onRevert);
    actions.appendChild(revert);

    const save = document.createElement("button");
    save.textContent = this._saving ? "Saving…" : warning ? "Save anyway" : "Save";
    save.disabled = !dirty || this._saving;
    save.addEventListener("click", onSave);
    actions.appendChild(save);
  }

  // ---------------------------------------------------------------- editing

  _onPointer(ev, down) {
    if (down) {
      this._pointerDown = true;
      ev.target.setPointerCapture?.(ev.pointerId);
    } else if (!this._pointerDown) {
      return;
    }
    const cell = this.shadowRoot.elementFromPoint(ev.clientX, ev.clientY);
    const idx = cell?.dataset?.index;
    if (idx === undefined) return;
    const index = Number(idx);
    if (this._mode === "zones") this._paintZone(index, down);
    else this._paintRegion(index, down);
    this._render();
  }

  _endStroke() {
    if (!this._pointerDown) return;
    this._pointerDown = false;
    this._render(); // the cropped box catches up with what was painted
  }

  _paintZone(index, down) {
    const zones = this._startEdit();
    if (down) {
      // first cell decides whether this stroke paints or erases the active zone
      this._paintValue = this._active !== 0 && !zones.get(this._active)?.cells.has(index);
    }
    for (const zone of zones.values()) zone.cells.delete(index);
    if (this._active !== 0 && this._paintValue) {
      if (!zones.has(this._active)) zones.set(this._active, { cells: new Set(), proximity: true, type: 0 });
      zones.get(this._active).cells.add(index);
    }
    for (const [id, zone] of [...zones]) if (zone.cells.size === 0) zones.delete(id);
  }

  _paintRegion(index, down) {
    const cells = this._startRegionEdit(this._mode);
    if (down) this._paintValue = !cells.has(index);
    if (this._paintValue) cells.add(index);
    else cells.delete(index);
  }

  _toggleProximity(id) {
    const zones = this._startEdit();
    if (zones.has(id)) zones.get(id).proximity = !zones.get(id).proximity;
    this._render();
  }

  _cellsToRowCol(set) {
    return [...set].sort((a, b) => a - b).map((idx) => [Math.floor(idx / COLS), idx % COLS]);
  }

  async _runService(service, data) {
    const error = this.shadowRoot.querySelector(".error");
    error.textContent = "";
    const deviceId = this._deviceId();
    if (!deviceId) {
      error.textContent = "Cannot resolve the device of " + this._config.entity;
      return false;
    }
    this._saving = true;
    this._render();
    try {
      await this._hass.callService("aqara_fp400_matter", service, { device_id: deviceId, ...data });
      return true;
    } catch (err) {
      error.textContent = err?.message || String(err);
      return false;
    } finally {
      this._saving = false;
      this._render();
    }
  }

  async _save() {
    if (this._zones().size === 0 && this._entityZones().size > 0 && !this._confirmedEmpty) {
      this._confirmedEmpty = true; // next Save goes through; the footer explains
      this._controlsKey = null;
      this._render();
      return;
    }
    this._confirmedEmpty = false;
    const zones = [...this._zones()].map(([id, zone]) => ({
      id,
      proximity_detection: zone.proximity,
      type: zone.type || 0,
      cells: this._cellsToRowCol(zone.cells),
    }));
    if (await this._runService("set_zones", { zones })) this._savedEdit("_edit");
  }

  async _saveRegion() {
    const key = this._mode;
    const cells = this._cellsToRowCol(this._regions()[key]);
    if (await this._runService("set_region", { region: key, cells })) this._savedEdit("_regionEdit");
  }

  _savedEdit(which) {
    this[which] = null;
    this._box = null;
    this._render();
  }
}

customElements.define("aqara-fp400-matter-zone-card", AqaraFp400ZoneCard);
// The card was "aqara-fp400-zone-card" before 1.4.0; keep that type working unless another card already owns it.
if (!customElements.get("aqara-fp400-zone-card")) {
  customElements.define("aqara-fp400-zone-card", class extends AqaraFp400ZoneCard {});
}
window.customCards = window.customCards || [];
window.customCards.push({
  type: "aqara-fp400-matter-zone-card",
  name: "Aqara FP400 zone card",
  description: "Paint detection zones and regions and watch tracked people on the FP400 grid.",
  preview: false,
});
