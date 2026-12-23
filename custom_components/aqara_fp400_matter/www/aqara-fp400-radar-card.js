/*
 * Aqara FP400 radar card — the zone card's picture (zones, regions, sensor) plus the people in it, like the
 * Aqara app: a blue person symbol where the radar sees someone, and a frame around every zone that is occupied
 * or was occupied within the last 10 seconds. Read-only apart from the live tracking button.
 *
 *   type: custom:aqara-fp400-radar-card
 *   entity: sensor.<device>_zones     # optional; only needed with more than one FP400, found by itself otherwise
 *   zoom: true                        # optional (default on): cut away the part of the grid below the zones and regions
 *   person_count: false               # optional (default on): the number of people, shown only while someone is in the room
 *   turn_off_button: true             # optional (default off): a button to turn live tracking off as well, not only on
 *   name: ...                         # optional: the title like in Home Assistant (text, or device / area / entity names)
 *   zone_names:                       # optional: show other names than the integration's, by zone number
 *     1: Armchair
 *   software_zone_names:              # optional: the same for software zones
 *     1: Shelf
 *
 * There is a visual editor for all of this. Positions need the integration's live tracking switch to be on (the card
 * has a button to turn it on, and with turn_off_button one to turn it off). Without it the zone frames still work,
 * from the per-zone occupancy sensors, but no person symbol is drawn. The entry/exit region is framed like a zone
 * while someone is in it.
 * Wall, corner and ceiling mounts follow the device's install mode and side-install setting, like the zone card.
 */

const DOMAIN = "aqara_fp400_matter";
const AHEAD = 8; // svg x of x = 0 cm; columns grow as x decreases (same as the zone card's AHEAD_COL)
const CELL_CM = 50;
const CEILING_ROW0 = 2; // the ceiling view is rows 2..17 of the cell mask
const CEILING_ROWS = 16;
const FOOT_CM = 30.48;
const GUTTER = 1.6; // left gutter (grid units) for the distance labels
const EDGE_INSET = 0.08; // outlines on the border of the view are drawn half a stroke inside, so they are not cut off
const MAX_CELL_PX = 28; // the grid is never drawn larger than this per cell, so a zoomed small room stays a small card
const MIN_ZOOM = 6; // the zoomed view is at least this many rows tall
const HOLD_MS = 10000; // a zone stays framed this long after the last person was seen in it
const PERSON_COLOR = "#4d63f5";
const SOFT_COLOR = "#795548";
// Cool hues only, so a zone is never mistaken for the green/red/amber region outlines (same as the zone card).
const ZONE_COLORS = ["#4f8ef7", "#a35bf7", "#19b5c9", "#e0409a", "#6e6cf0", "#7fb3ff", "#c084fc", "#ff8ad8"];
const REGION_KEYS = ["entry_exit", "interference", "monitoring"];
const REGION_META = {
  entry_exit: { color: "#3bbf6a", dash: "" },
  interference: { color: "#f75f4f", dash: "" },
  monitoring: { color: "#f2b600", dash: "0.35 0.25" },
};
const STRINGS = {
  en: {
    "people.one": "1 person", "people.other": "{n} people",
    live_off: "Live tracking is off", enable: "Turn on", disable: "Turn off", zone: "Zone {id}", not_found: "FP400 zones sensor not found",
    "target.person": "Person", "target.not_person": "Not a person", "target.fan": "Fan", "target.pet": "Pet",
    "target.curtain": "Curtain", "target.green_plants": "Plant", "target.sweeper": "Robot vacuum",
    "target.air_purifier": "Air purifier", "target.child": "Child",
    tip: "{label} · {dist} from the sensor", tip_in: " · in {zones}", soft: "Software zone {id}",
    "ed.entity": "FP400 zones sensor", "ed.entity_help": "Optional. Only needed with more than one FP400.",
    "ed.zoom": "Zoom into the room", "ed.zoom_help": "Cuts away the part of the grid below the zones and regions, the width stays.",
    "ed.name": "Name", "ed.name_help": "Your own text, or the names of device, area and entity. Without a choice: the device name.",
    "ed.person_count": "Show the number of people", "ed.person_count_help": "Only shown while someone is in the room.",
    "ed.turn_off_button": "Button to turn live tracking off", "ed.turn_off_button_help": "The button to turn it on is always there. Anyone at the display could turn it off: the software zones then stop, and the zone occupancy sensors fall back to the enter and leave events.",
    "ed.rename": "Name for {zone}", "ed.rename_help": "Leave empty to keep \"{name}\".", "ed.rename_help_none": "Leave empty to keep the default name.",
  },
  nl: {
    "people.one": "1 persoon", "people.other": "{n} personen",
    live_off: "Live volgen staat uit", enable: "Inschakelen", disable: "Uitschakelen", zone: "Zone {id}", soft: "Softwarezone {id}", not_found: "FP400-zonesensor niet gevonden",
    "target.person": "Persoon", "target.not_person": "Geen persoon", "target.fan": "Ventilator", "target.pet": "Huisdier",
    "target.curtain": "Gordijn", "target.green_plants": "Plant", "target.sweeper": "Robotstofzuiger",
    "target.air_purifier": "Luchtreiniger", "target.child": "Kind",
    tip: "{label} · {dist} van de sensor", tip_in: " · in {zones}",
    "ed.entity": "Zonesensor van de FP400", "ed.entity_help": "Optioneel. Alleen nodig bij meer dan één FP400.",
    "ed.zoom": "In de kamer inzoomen", "ed.zoom_help": "Snijdt het deel van het raster onder de zones en gebieden weg, de breedte blijft.",
    "ed.name": "Naam", "ed.name_help": "Eigen tekst of de namen van apparaat, gebied en entiteit. Zonder keuze: de apparaatnaam.",
    "ed.person_count": "Aantal personen tonen", "ed.person_count_help": "Wordt alleen getoond zolang er iemand in de kamer is.",
    "ed.turn_off_button": "Knop om live volgen uit te schakelen", "ed.turn_off_button_help": "De knop om het in te schakelen is er altijd. Iedereen bij het scherm zou het kunnen uitschakelen: de softwarezones stoppen dan, en de zonebezettingssensoren vallen terug op de binnenkomst- en vertrekgebeurtenissen.",
    "ed.rename": "Naam voor {zone}", "ed.rename_help": "Leeg laten om “{name}” te behouden.", "ed.rename_help_none": "Leeg laten om de standaardnaam te behouden.",
  },
  de: {
    "people.one": "1 Person", "people.other": "{n} Personen",
    live_off: "Live-Tracking ist aus", enable: "Einschalten", disable: "Ausschalten", zone: "Zone {id}", not_found: "FP400-Zonensensor nicht gefunden",
    "target.person": "Person", "target.not_person": "Keine Person", "target.fan": "Ventilator", "target.pet": "Haustier",
    "target.curtain": "Vorhang", "target.green_plants": "Pflanze", "target.sweeper": "Saugroboter",
    "target.air_purifier": "Luftreiniger", "target.child": "Kind",
    tip: "{label} · {dist} vom Sensor", tip_in: " · in {zones}", soft: "Software-Zone {id}",
    "ed.entity": "Zonensensor des FP400", "ed.entity_help": "Optional. Nur nötig, wenn du mehrere FP400 hast.",
    "ed.zoom": "In den Raum zoomen", "ed.zoom_help": "Schneidet den Teil des Rasters unterhalb der Zonen und Bereiche ab, die Breite bleibt.",
    "ed.name": "Name", "ed.name_help": "Eigener Text oder die Namen von Gerät, Bereich und Entity. Ohne Auswahl: der Gerätename.",
    "ed.person_count": "Personenzahl anzeigen", "ed.person_count_help": "Wird nur angezeigt, solange sich jemand im Raum befindet.",
    "ed.turn_off_button": "Knopf zum Ausschalten des Live-Trackings", "ed.turn_off_button_help": "Der Knopf zum Einschalten ist immer da. Jeder am Display könnte es ausschalten: Die Software-Zonen stoppen dann, und die Zonenbelegung fällt auf die Betreten- und Verlassen-Ereignisse zurück.",
    "ed.rename": "Name für {zone}", "ed.rename_help": "Leer lassen, um „{name}“ zu behalten.", "ed.rename_help_none": "Leer lassen, um den Standardnamen zu behalten.",
  },
};
const SVG_NS = "http://www.w3.org/2000/svg";

const isPerson = (t) => !t.type || t.type === "person" || t.type === "child";

function translate(hass, key, vars = {}) {
  const lang = String(hass?.locale?.language || hass?.language || "en").toLowerCase();
  const table = STRINGS[lang] || STRINGS[lang.split("-")[0]] || STRINGS.en;
  return (table[key] ?? STRINGS.en[key] ?? key).replace(/\{(\w+)\}/g, (m, name) => (name in vars ? String(vars[name]) : m));
}

const isZonesSensor = (hass, id) => {
  const a = id.startsWith("sensor.") ? hass.states[id]?.attributes : null;
  return !!a && Array.isArray(a.zones) && a.max_zones !== undefined;
};

// The Zones sensor: the configured entity (or, if that is another entity of the same device, the device's Zones
// sensor), else the first one found. `memo` keeps the answer, because this runs on every state change of the system.
// The Zones sensor the card picker fills in: for a suggested entity of this integration (or a Zones sensor) the
// Zones sensor of its device, else the first Zones sensor there is.
function suggestZonesEntity(hass, suggested) {
  // (the entity lists the card picker hands to getStubConfig can be empty)
  for (const id of suggested || []) {
    if (!hass.states[id] || (hass.entities?.[id]?.platform !== DOMAIN && !isZonesSensor(hass, id))) continue;
    const found = findZonesEntity(hass, id);
    if (found && isZonesSensor(hass, found)) return found;
  }
  return Object.keys(hass.states).find((id) => isZonesSensor(hass, id)) || null;
}

// Home Assistant 2026.6+: the card picker offers the card for an entity the user picks. Any entity of this
// integration gets the card with the Zones sensor of its device.
function suggestionFor(hass, entityId, type) {
  if (hass?.entities?.[entityId]?.platform !== DOMAIN) return null;
  const zones = findZonesEntity(hass, entityId);
  return zones && isZonesSensor(hass, zones) ? { config: { type, entity: zones } } : null;
}

function findZonesEntity(hass, configured, memo = {}) {
  const key = configured || "";
  if (memo.id && memo.key === key && isZonesSensor(hass, memo.id)) return memo.id;
  let id = null;
  if (configured) {
    id = configured;
    const dev = !isZonesSensor(hass, configured) && hass.entities?.[configured]?.device_id;
    if (dev) id = Object.keys(hass.entities).find((e) => hass.entities[e].device_id === dev && isZonesSensor(hass, e)) || configured;
  } else {
    id = Object.keys(hass.states).find((e) => isZonesSensor(hass, e)) || null;
  }
  memo.key = key;
  memo.id = id;
  return id;
}

class AqaraFp400RadarCard extends HTMLElement {
  // the card picker adds the card with the FP400's Zones sensor already filled in
  static getStubConfig(hass, entities, entitiesFallback) {
    const entity = hass?.states ? suggestZonesEntity(hass, [...(entities || []), ...(entitiesFallback || [])]) : null;
    return entity ? { entity } : {};
  }

  static getConfigElement() {
    return document.createElement("aqara-fp400-radar-card-editor");
  }

  setConfig(config) {
    const names = (map) => (map && typeof map === "object" && !Array.isArray(map) ? map : {});
    this._config = {
      entity: config?.entity || null,
      zoom: config?.zoom !== false,
      person_count: config?.person_count !== false,
      turn_off_button: config?.turn_off_button === true,
      name: config?.name,
      zone_names: names(config?.zone_names),
      software_zone_names: names(config?.software_zone_names),
    };
    this._seen = this._seen || new Map(); // zone key -> ms timestamp of the last person seen in it
    this._map = null;
    this._sig = null;
    this._memo = {};
    this._gridKey = null;
    this._staticSig = null;
    if (!this.shadowRoot) this._build();
    if (this._hass) this._render();
  }

  set hass(hass) {
    this._hass = hass;
    if (this._changed(hass)) this._render();
  }

  getCardSize() {
    return 8;
  }

  connectedCallback() {
    if (this._hass && this._config) this._render();
  }

  disconnectedCallback() {
    clearTimeout(this._timer);
    this._timer = null;
  }

  // ---------------------------------------------------------------- texts

  _t(key, vars) {
    return translate(this._hass, key, vars);
  }

  // ---------------------------------------------------------------- entities

  // Everything besides the Zones sensor is looked up on the same device, so renamed entity ids and other languages work; derived ids are the fallback.
  _ids(hass) {
    const zonesId = findZonesEntity(hass, this._config.entity, this._memo);
    const zoneState = zonesId && hass.states[zonesId];
    const zoneKey = zoneState ? (zoneState.attributes.zones || []).map((z) => z.id).join(",") : "";
    const old = this._map;
    if (old && old.zonesId === zonesId && old.entities === hass.entities && old.zoneKey === zoneKey) return old;

    const out = { zonesId, entities: hass.entities, zoneKey, regions: null, targets: null, toggle: null, selects: [], occ: new Map(), watched: [] };
    this._map = out;
    if (!zoneState) return out;
    const base = zonesId.replace(/^sensor\./, "").replace(/_zones$/, "");
    const dev = hass.entities?.[zonesId]?.device_id;
    const sibs = dev ? Object.keys(hass.entities).filter((id) => hass.entities[id].device_id === dev) : [];
    const attrs = (id) => hass.states[id]?.attributes || {};
    out.regions = sibs.find((id) => id.startsWith("sensor.") && attrs(id).regions && typeof attrs(id).regions === "object") || `sensor.${base}_regions`;
    out.targets = sibs.find((id) => id.startsWith("sensor.") && Array.isArray(attrs(id).targets)) || `sensor.${base}_tracked_people`;
    out.toggle = sibs.find((id) => id.startsWith("switch.")) || `switch.${base}_live_tracking`;
    out.selects = sibs.filter((id) => id.startsWith("select."));
    if (!out.selects.length) out.selects = [`select.${base}_install_mode`, `select.${base}_side_install_position`];
    for (const id of sibs) {
      const a = attrs(id);
      if (id.startsWith("binary_sensor.") && a.zone != null && !a.rectangle) out.occ.set(Number(a.zone), id);
    }
    for (const z of zoneState.attributes.zones || []) {
      if (!out.occ.has(z.id)) out.occ.set(z.id, `binary_sensor.${base}_zone_${z.id}_occupancy`);
    }
    out.watched = [zonesId, out.regions, out.targets, out.toggle, ...out.selects, ...out.occ.values()];
    return out;
  }

  // hass changes on every state of the whole system: only draw again when something this card shows changed
  _changed(hass) {
    if (!this._config || !this.shadowRoot) return false;
    const ids = this._ids(hass);
    if (!ids.zonesId || !hass.states[ids.zonesId]) return true;
    const sig = ids.watched.map((id) => hass.states[id]);
    sig.push(hass.locale?.language, hass.language, hass.config?.unit_system?.length, hass.entities, hass.devices, hass.areas, hass.floors);
    const old = this._sig;
    this._sig = sig;
    return !(old && old.length === sig.length && old.every((s, i) => s === sig[i]));
  }

  _mount(hass, ids) {
    const states = ids.selects.map((id) => hass.states[id]?.state);
    if (states.includes("top_mount")) return "ceiling";
    if (states.includes("left_corner")) return "left_corner";
    if (states.includes("right_corner")) return "right_corner";
    return "wall";
  }

  // ---------------------------------------------------------------- build

  _build() {
    const root = this.attachShadow({ mode: "open" });
    this._uid = `fp${Math.random().toString(36).slice(2, 8)}`;
    root.innerHTML = `
      <style>
        :host { display: block; }
        ha-card { display: block; padding: 16px; }
        * { box-sizing: border-box; }
        .header { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
        .title { font-size: 1.15em; font-weight: 500; line-height: 1.3; }
        .sub { color: var(--secondary-text-color); font-size: 0.85em; margin-top: 2px; display: flex; align-items: center; gap: 6px; }
        .live-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--secondary-text-color); opacity: 0.5; }
        .live-dot.on { background: #3bbf6a; opacity: 1; box-shadow: 0 0 0 3px rgba(59, 191, 106, 0.25); }
        button { flex: none; font: inherit; background: var(--primary-color); color: var(--text-primary-color, #fff); border: 0; border-radius: 8px; padding: 6px 14px; min-height: 36px; cursor: pointer; font-size: 0.88em; }
        button.on { background: none; color: var(--primary-color); box-shadow: inset 0 0 0 1px var(--primary-color); }
        button[hidden] { display: none; }

        .grid { position: relative; width: 100%; margin: 0 auto; border-radius: 10px; background: var(--secondary-background-color); overflow: hidden; user-select: none; }
        svg { width: 100%; height: 100%; display: block; }
        .cells { fill: none; stroke: var(--divider-color, rgba(127,127,127,0.3)); stroke-width: 0.03; }
        .gridline { stroke: var(--primary-text-color); stroke-opacity: 0.12; stroke-width: 0.04; }
        .ahead { stroke: var(--primary-text-color); stroke-opacity: 0.12; stroke-width: 0.04; stroke-dasharray: 0.3 0.3; }
        .label { fill: var(--secondary-text-color); font-size: 0.55px; font-family: inherit; }
        .shade { fill: var(--primary-text-color); fill-opacity: 0.07; }
        .shade.edge { fill-opacity: 0.04; }
        .zone { fill-opacity: 0.3; }
        .zone.on { fill-opacity: 0.55; }
        .frame { fill: none; stroke-width: 0.16; stroke-linecap: square; stroke-linejoin: round; }
        .region-outline { fill: none; stroke-width: 0.14; stroke-linecap: square; stroke-linejoin: round; }
        .region-outline.on { stroke-width: 0.16; }
        .region-fill { fill-opacity: 0.25; }
        .soft { fill: ${SOFT_COLOR}; fill-opacity: 0.1; stroke: ${SOFT_COLOR}; stroke-width: 0.08; stroke-dasharray: 0.3 0.2; stroke-opacity: 0.75; }
        .soft.on { fill-opacity: 0.4; stroke-dasharray: none; stroke-opacity: 1; stroke-width: 0.16; }
        .zone-label { fill: var(--primary-text-color); text-anchor: middle; dominant-baseline: central; pointer-events: none; font-family: inherit; }
        .zone-label.on { font-weight: 700; }
        .sensor { fill: var(--primary-text-color); pointer-events: none; }
        .sensor-halo { fill: var(--primary-text-color); fill-opacity: 0.08; pointer-events: none; }
        .sensor-ring { fill: none; stroke: var(--secondary-background-color); stroke-width: 0.08; }
        .person { transition: transform 0.35s linear; }
        .person .halo { opacity: 1; }
        .person.still .halo { opacity: 0.45; }
        .person .disc { fill: ${PERSON_COLOR}; stroke: #fff; stroke-width: 0.07; }
        .person .glyph { fill: #fff; }
        .other .dot { fill: var(--secondary-text-color); stroke: var(--card-background-color, #fff); stroke-width: 0.1; stroke-dasharray: 0.12 0.08; }
      </style>
      <ha-card>
        <div class="header">
          <div>
            <div class="title"></div>
            <div class="sub"><span class="live-dot"></span><span class="sub-text"></span></div>
          </div>
          <button class="toggle" hidden></button>
        </div>
        <div class="grid"><svg></svg></div>
      </ha-card>`;
    this._svg = root.querySelector("svg");
    root.querySelector(".toggle").addEventListener("click", () => {
      const id = this._map?.toggle;
      if (id) this._hass.callService("switch", this._live ? "turn_off" : "turn_on", { entity_id: id });
    });
  }

  _el(tag, attrs = {}, cls = "") {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    if (cls) el.setAttribute("class", cls);
    return el;
  }

  _visible(r) {
    return !this._ceiling || (r >= CEILING_ROW0 && r < CEILING_ROW0 + CEILING_ROWS);
  }

  // svg y of a row's top edge; row 0 is the row next to the sensor, at the top
  _rowY(r) {
    return this._ceiling ? r - CEILING_ROW0 : r;
  }

  // svg y of a distance from the sensor in cm (signed on a ceiling: + runs down the view from the middle)
  _distY(cm) {
    return (this._ceiling ? CEILING_ROWS / 2 : 0) + cm / CELL_CM;
  }

  _fmtDist(cm) {
    return this._imperial ? `${(cm / FOOT_CM).toFixed(1)} ft` : `${(cm / 100).toFixed(1)} m`;
  }

  _feetInches(cm) {
    const inches = Math.round(cm / 2.54);
    return `${Math.floor(inches / 12)}′${inches % 12}″`;
  }

  _buildGrid(cols, rows, mount, imperial) {
    this._cols = cols;
    this._rows = rows;
    this._mountMode = mount;
    this._ceiling = mount === "ceiling";
    this._imperial = imperial;
    const viewRows = this._ceiling ? CEILING_ROWS : rows;
    const svg = this._svg;
    svg.innerHTML = "";
    this._viewKey = null; // the view box is set by _applyView
    this._labels = [];

    const defs = this._el("defs");
    const glow = this._el("radialGradient", { id: `${this._uid}-glow` });
    glow.appendChild(this._el("stop", { offset: "0.35", "stop-color": PERSON_COLOR, "stop-opacity": "0.45" }));
    glow.appendChild(this._el("stop", { offset: "1", "stop-color": PERSON_COLOR, "stop-opacity": "0" }));
    defs.appendChild(glow);
    svg.appendChild(defs);

    // cell lines, then a guide line + distance label every metre (2 rows, so they sit on cell edges)
    let d = "";
    for (let c = 0; c <= cols; c++) d += `M${c} 0V${viewRows}`;
    for (let r = 0; r <= viewRows; r++) d += `M0 ${r}H${cols}`;
    svg.appendChild(this._el("path", { d }, "cells"));
    const label = (cm) => (imperial ? this._feetInches(cm) : `${cm / 100} m`);
    const guide = (cm) => {
      const y = this._distY(cm);
      svg.appendChild(this._el("line", { x1: 0, y1: y, x2: cols, y2: y }, "gridline"));
      const t = this._el("text", { x: -0.25, y: y + 0.2, "text-anchor": "end" }, "label");
      t.textContent = label(Math.abs(cm));
      svg.appendChild(t);
      this._labels.push(t);
    };
    if (this._ceiling) {
      for (let k = 2; k < CEILING_ROWS / 2; k += 2) {
        guide(k * CELL_CM);
        guide(-k * CELL_CM);
      }
      svg.appendChild(this._el("line", { x1: AHEAD, y1: 0, x2: AHEAD, y2: viewRows }, "ahead"));
      svg.appendChild(this._el("line", { x1: 0, y1: viewRows / 2, x2: cols, y2: viewRows / 2 }, "ahead"));
    } else {
      for (let r = 2; r < rows; r += 2) guide(r * CELL_CM);
      if (mount === "wall") svg.appendChild(this._el("line", { x1: AHEAD, y1: 0, x2: AHEAD, y2: rows }, "ahead"));
    }

    this._gShade = svg.appendChild(this._el("g"));
    this._gZones = svg.appendChild(this._el("g"));
    this._gRegions = svg.appendChild(this._el("g"));
    this._gSoft = svg.appendChild(this._el("g"));
    this._gFrames = svg.appendChild(this._el("g"));
    this._gLabels = svg.appendChild(this._el("g"));
    this._gSensor = svg.appendChild(this._el("g"));
    this._gPeople = svg.appendChild(this._el("g"));
    this._people = new Map();
    this._drawSensor(cols, mount);
  }

  // the part of the grid that is shown: all of it, or with `zoom` everything down to the last row that holds a zone,
  // region or software zone (plus one row). Only the bottom, the far side from the sensor, is cut: width and the
  // distance labels stay as they are.
  _boxFor(zones, regions, soft) {
    const [cols, viewRows] = [this._cols, this._ceiling ? CEILING_ROWS : this._rows];
    const full = { x0: 0, x1: cols, y0: 0, y1: viewRows };
    if (!this._config.zoom) return full;
    let bottom = 0;
    const addCells = (cells) => {
      for (const idx of cells) {
        const r = Math.floor(idx / cols);
        if (this._visible(r)) bottom = Math.max(bottom, this._rowY(r) + 1);
      }
    };
    for (const z of zones.values()) addCells(z.cells);
    for (const key of REGION_KEYS) addCells(regions[key]);
    for (const z of soft.values()) bottom = Math.max(bottom, this._distY(z.y0), this._distY(z.y1));
    if (bottom <= 0) return full;
    return { ...full, y1: Math.min(viewRows, Math.max(MIN_ZOOM, Math.ceil(bottom) + 1)) };
  }

  _applyView(box) {
    this._box = box; // what people are clamped to
    const view = `${box.x0 - GUTTER} ${box.y0} ${box.x1 - box.x0 + GUTTER} ${box.y1 - box.y0}`;
    if (view === this._viewKey) return; // render runs several times a second with live tracking
    this._viewKey = view;
    this._svg.setAttribute("viewBox", view);
    const grid = this.shadowRoot.querySelector(".grid");
    grid.style.aspectRatio = `${box.x1 - box.x0 + GUTTER} / ${box.y1 - box.y0}`;
    grid.style.maxWidth = `${(box.x1 - box.x0 + GUTTER) * MAX_CELL_PX}px`;
    for (const t of this._labels) t.setAttribute("x", box.x0 - 0.25);
  }

  // the mask cell of a target: as reported, else worked out from its position
  _cellIdx(t, cols) {
    if (Number.isFinite(t.row) && Number.isFinite(t.col)) return t.row * cols + t.col;
    const y = this._distY(t.y);
    return (Math.floor(y) + (this._ceiling ? CEILING_ROW0 : 0)) * cols + Math.floor(AHEAD - t.x / CELL_CM);
  }

  _drawSensor(cols, mount) {
    const g = this._gSensor;
    if (mount === "ceiling") {
      const [cx, cy] = [AHEAD, CEILING_ROWS / 2];
      g.appendChild(this._el("circle", { cx, cy, r: 1.4 }, "sensor-halo"));
      g.appendChild(this._el("circle", { cx, cy, r: 0.5 }, "sensor"));
      g.appendChild(this._el("circle", { cx, cy, r: 0.3 }, "sensor-ring"));
      g.appendChild(this._el("circle", { cx, cy, r: 0.11, fill: "var(--card-background-color, #fff)" }));
      return;
    }
    const sx = mount === "left_corner" ? 0 : mount === "right_corner" ? cols : AHEAD;
    g.appendChild(this._el("circle", { cx: sx, cy: 0, r: 1.4 }, "sensor-halo"));
    const tri = this._el("path", { d: `M ${sx - 0.55} 0 L ${sx} 0.65 L ${sx + 0.55} 0 Z` }, "sensor");
    if (mount !== "wall") tri.setAttribute("transform", `rotate(${mount === "left_corner" ? -45 : 45} ${sx} 0)`);
    g.appendChild(tri);
  }

  // ---------------------------------------------------------------- shapes

  _cellPath(indices) {
    let d = "";
    for (const idx of indices) {
      const r = Math.floor(idx / this._cols);
      if (this._visible(r)) d += `M${idx % this._cols} ${this._rowY(r)}h1v1h-1z`;
    }
    return d;
  }

  // the perimeter of a set of cells (boundary edges only)
  _outline(cells) {
    const [cols, rows] = [this._cols, this._rows];
    const viewRows = this._ceiling ? CEILING_ROWS : rows;
    const has = (r, c) => r >= 0 && r < rows && c >= 0 && c < cols && cells.has(r * cols + c);
    // an edge on the border of the grid sits half a stroke inside it, where the view does not cut it off
    const X = (v) => Math.min(cols - EDGE_INSET, Math.max(EDGE_INSET, v));
    const Y = (v) => Math.min(viewRows - EDGE_INSET, Math.max(EDGE_INSET, v));
    let d = "";
    for (const idx of cells) {
      const r = Math.floor(idx / cols);
      const c = idx % cols;
      if (!this._visible(r)) continue;
      const y = this._rowY(r);
      if (!has(r + 1, c)) d += `M${X(c)} ${Y(y + 1)}H${X(c + 1)}`;
      if (!has(r - 1, c)) d += `M${X(c)} ${Y(y)}H${X(c + 1)}`;
      if (!has(r, c - 1)) d += `M${X(c)} ${Y(y)}V${Y(y + 1)}`;
      if (!has(r, c + 1)) d += `M${X(c + 1)} ${Y(y)}V${Y(y + 1)}`;
    }
    return d;
  }

  // a zone name, wrapped and shrunk to fit `width` grid units, centred on (cx, cy)
  _label(cx, cy, width, text, on) {
    const words = String(text).split(/\s+/).filter(Boolean);
    if (!words.length) return null;
    const longest = Math.max(...words.map((w) => w.length));
    let fs = 0.55;
    if (longest * 0.55 * fs > width) fs = Math.max(0.32, width / (longest * 0.55));
    const per = Math.max(1, Math.floor(width / (0.55 * fs)));
    const lines = [];
    let cur = "";
    for (const w of words) {
      if (cur && cur.length + 1 + w.length > per) {
        lines.push(cur);
        cur = w;
      } else cur = cur ? `${cur} ${w}` : w;
    }
    lines.push(cur);
    const lh = fs * 1.15;
    const t = this._el("text", { x: cx, y: cy - ((lines.length - 1) * lh) / 2, "font-size": fs }, "zone-label" + (on ? " on" : ""));
    lines.forEach((line, i) => {
      const s = this._el("tspan", { x: cx, dy: i ? lh : 0 });
      s.textContent = line;
      t.appendChild(s);
    });
    return t;
  }

  // the name placed on the zone cell nearest to the zone's centre, as wide as the zone
  _cellsLabel(cells, text, on) {
    const pts = [];
    let [sx, sy, c0, c1] = [0, 0, this._cols, -1];
    for (const idx of cells) {
      const r = Math.floor(idx / this._cols);
      const c = idx % this._cols;
      if (!this._visible(r)) continue;
      pts.push([c + 0.5, this._rowY(r) + 0.5]);
      sx += c + 0.5;
      sy += this._rowY(r) + 0.5;
      c0 = Math.min(c0, c);
      c1 = Math.max(c1, c);
    }
    if (!pts.length) return null;
    const [mx, my] = [sx / pts.length, sy / pts.length];
    let best = pts[0];
    for (const p of pts) if ((p[0] - mx) ** 2 + (p[1] - my) ** 2 < (best[0] - mx) ** 2 + (best[1] - my) ** 2) best = p;
    return this._label(best[0], best[1], c1 - c0 + 1, text, on);
  }

  // zones, regions and software zones: redrawn only when they or their occupied state change
  _drawStatic(zones, regions, soft, occupied) {
    const [cols, rows] = [this._cols, this._rows];
    for (const g of [this._gShade, this._gZones, this._gRegions, this._gSoft, this._gFrames, this._gLabels]) g.innerHTML = "";

    if (regions.monitoring.size) {
      const outside = [];
      for (let i = 0; i < rows * cols; i++) if (!regions.monitoring.has(i)) outside.push(i);
      this._gShade.appendChild(this._el("path", { d: this._cellPath(outside) }, "shade"));
    } else if (this._ceiling) { // the Aqara app shades the outermost columns of the ceiling view as "edge"
      const edge = [];
      for (let r = 0; r < rows; r++) edge.push(r * cols, r * cols + cols - 1);
      this._gShade.appendChild(this._el("path", { d: this._cellPath(edge) }, "shade edge"));
    }

    for (const [id, z] of zones) {
      if (!z.cells.size) continue;
      const color = ZONE_COLORS[(id - 1) % ZONE_COLORS.length];
      const on = occupied.has(`z${id}`);
      this._gZones.appendChild(this._el("path", { d: this._cellPath(z.cells), fill: color }, "zone" + (on ? " on" : "")));
      if (on) this._gFrames.appendChild(this._el("path", { d: this._outline(z.cells), stroke: color }, "frame"));
      const label = this._cellsLabel(z.cells, z.name || this._t("zone", { id }), on);
      if (label) this._gLabels.appendChild(label);
    }

    for (const key of [...REGION_KEYS].reverse()) { // monitoring first, entry/exit on top: its edge is never covered
      if (!regions[key].size) continue;
      const meta = REGION_META[key];
      const on = key === "entry_exit" && occupied.has("e"); // someone is in the entry/exit region: framed like a zone
      if (on) this._gRegions.appendChild(this._el("path", { d: this._cellPath(regions[key]), fill: meta.color }, "region-fill"));
      const attrs = { d: this._outline(regions[key]), stroke: meta.color };
      if (meta.dash) attrs["stroke-dasharray"] = meta.dash;
      this._gRegions.appendChild(this._el("path", attrs, "region-outline" + (on ? " on" : "")));
    }

    for (const [id, z] of soft) {
      const [ya, yb] = [this._distY(z.y0), this._distY(z.y1)];
      const [x, y, w, h] = [AHEAD - z.x1 / CELL_CM, Math.min(ya, yb), (z.x1 - z.x0) / CELL_CM, Math.abs(yb - ya)];
      const on = occupied.has(`s${id}`);
      this._gSoft.appendChild(this._el("rect", { x, y, width: w, height: h }, "soft" + (on ? " on" : "")));
      const label = this._label(x + w / 2, y + h / 2, w, z.name || this._t("soft", { id }), on);
      if (label) this._gLabels.appendChild(label);
    }
  }

  // ---------------------------------------------------------------- people

  _personEl(kind) {
    const g = this._el("g", {}, kind === "person" ? "person" : "person other");
    g._kind = kind;
    if (kind === "person") {
      g.appendChild(this._el("circle", { r: 1.25, fill: `url(#${this._uid}-glow)` }, "halo"));
      g.appendChild(this._el("circle", { r: 0.72 }, "disc"));
      g.appendChild(this._el("circle", { cx: 0, cy: -0.17, r: 0.17 }, "glyph"));
      g.appendChild(this._el("path", { d: "M-0.33 0.36C-0.33 0.08 -0.18 0.05 0 0.05C0.18 0.05 0.33 0.08 0.33 0.36Z" }, "glyph"));
    } else {
      g.appendChild(this._el("circle", { r: 0.3 }, "dot"));
    }
    g.appendChild(this._el("title"));
    return g;
  }

  _renderPeople(targets, zones) {
    const b = this._box;
    const keep = new Set();
    for (const t of targets) {
      const key = String(t.id);
      keep.add(key);
      const kind = isPerson(t) ? "person" : "other";
      let g = this._people.get(key);
      if (g && g._kind !== kind) {
        g.remove();
        g = null;
      }
      const cx = Math.min(b.x1 - 0.7, Math.max(b.x0 + 0.7, AHEAD - t.x / CELL_CM));
      const cy = Math.min(b.y1 - 0.7, Math.max(b.y0 + 0.7, this._distY(t.y)));
      const fresh = !g;
      if (fresh) g = this._personEl(kind);
      g.style.transform = `translate(${cx}px, ${cy}px)`; // set before inserting: a new symbol does not glide in
      g.classList.toggle("still", t.activity === "still");
      const label = this._t(STRINGS.en[`target.${t.type}`] ? `target.${t.type}` : "target.person");
      const inside = (t.zones || []).map((id) => zones.get(id)?.name || this._t("zone", { id }));
      g.querySelector("title").textContent =
        this._t("tip", { label, dist: this._fmtDist(Math.hypot(t.x, t.y)) }) + (inside.length ? this._t("tip_in", { zones: inside.join(", ") }) : "");
      if (fresh) {
        this._people.set(key, g);
        this._gPeople.appendChild(g);
      }
    }
    for (const [key, g] of this._people) {
      if (!keep.has(key)) {
        g.remove();
        this._people.delete(key);
      }
    }
  }

  // The title like Home Assistant names things: the `name` option is what hass.formatEntityName() takes (a text, or
  // device / area / floor / entity names). Without it: the device's name.
  _title(hass, ids, state) {
    const name = this._config.name;
    const set = name !== undefined && name !== null && name !== "" && !(Array.isArray(name) && !name.length);
    if (set && typeof hass.formatEntityName === "function") {
      try {
        const text = hass.formatEntityName(state, name);
        if (text) return text;
      } catch {
        // an unknown name item: fall through to the default
      }
    } else if (typeof name === "string" && name) return name;
    const device = hass.devices?.[hass.entities?.[ids.zonesId]?.device_id];
    const title = device?.name_by_user || device?.name || String(state.attributes.friendly_name || "").replace(/\s+(?:radar\s+)?zon(?:es?|en|as?)$/i, "");
    return title.replace(/\s+radar$/i, "") || "FP400";
  }

  // ---------------------------------------------------------------- render

  _render() {
    const hass = this._hass;
    if (!hass || !this.shadowRoot || !this._config) return;
    const root = this.shadowRoot;
    const ids = this._ids(hass);
    const state = ids.zonesId && hass.states[ids.zonesId];
    const subText = root.querySelector(".sub-text");
    const toggle = root.querySelector(".toggle");
    if (!state) {
      root.querySelector(".title").textContent = "FP400";
      subText.textContent = this._t("not_found");
      toggle.hidden = true;
      return;
    }
    const attrs = state.attributes;
    const cols = Number(attrs.grid_cols) || 16;
    const rows = Number(attrs.grid_rows) || 20;
    const mount = this._mount(hass, ids);
    const imperial = hass.config?.unit_system?.length === "mi";
    const gridKey = `${cols}x${rows}:${mount}:${imperial}`;
    if (gridKey !== this._gridKey) {
      this._gridKey = gridKey;
      this._staticSig = null;
      this._buildGrid(cols, rows, mount, imperial);
    }

    const zones = new Map();
    const own = (map, id) => (typeof map[id] === "string" && map[id].trim() ? map[id].trim() : null); // names from the card's config
    for (const z of attrs.zones || []) {
      zones.set(z.id, { name: own(this._config.zone_names, z.id) ?? (z.name || ""), cells: new Set((z.cells || []).map(([r, c]) => r * cols + c)) });
    }
    const soft = new Map();
    for (const z of attrs.software_zones || []) {
      soft.set(z.id, { name: own(this._config.software_zone_names, z.id) ?? (z.name || ""), x0: z.x0, y0: z.y0, x1: z.x1, y1: z.y1, targets: z.targets || "people" });
    }
    const regAttr = hass.states[ids.regions]?.attributes?.regions || {};
    const regions = {};
    for (const key of REGION_KEYS) regions[key] = new Set((regAttr[key] || []).map(([r, c]) => r * cols + c));

    const tState = hass.states[ids.targets];
    const targets = tState?.attributes?.targets || [];
    const live = !!tState?.attributes?.live_tracking;
    this._live = live;
    const persons = targets.filter(isPerson);

    // who is in which zone now; with live tracking a zone counts as occupied until HOLD_MS after the last person left it
    const now = Date.now();
    const present = new Set();
    for (const [id, z] of zones) {
      const inside = persons.some((t) => (t.zones || []).includes(id) || (Number.isFinite(t.row) && Number.isFinite(t.col) && z.cells.has(t.row * cols + t.col)));
      // no position stream: the zone's own occupancy sensor is all there is
      if (inside || (!live && hass.states[ids.occ.get(id)]?.state === "on")) present.add(`z${id}`);
    }
    for (const [id, z] of soft) {
      const list = z.targets === "all" ? targets : persons;
      if (list.some((t) => t.x >= z.x0 && t.x <= z.x1 && t.y >= z.y0 && t.y <= z.y1)) present.add(`s${id}`);
    }
    const entry = regions.entry_exit;
    if (entry.size && persons.some((t) => entry.has(this._cellIdx(t, cols)))) present.add("e");
    for (const key of present) this._seen.set(key, now);
    // someone who stayed put (no updates) and then left was there until this update, not only until the last one
    // that showed them, so the hold runs from now
    for (const key of this._present || []) if (!present.has(key)) this._seen.set(key, now);
    this._present = present;
    // the hold is for live positions; without them the occupancy sensors have their own off delay
    const hold = live ? HOLD_MS : 0;
    const occupied = new Set(present);
    let next = Infinity;
    for (const [key, seen] of this._seen) {
      if (present.has(key)) continue;
      const left = hold - (now - seen);
      if (left <= 0) this._seen.delete(key);
      else {
        occupied.add(key);
        next = Math.min(next, left);
      }
    }
    clearTimeout(this._timer);
    this._timer = next < Infinity ? setTimeout(() => this._render(), next + 50) : null; // frames go out without a state change

    this._applyView(this._boxFor(zones, regions, soft));
    const sig = JSON.stringify([
      gridKey,
      [...zones].map(([id, z]) => [id, z.name, [...z.cells]]),
      REGION_KEYS.map((k) => [...regions[k]]),
      [...soft].map(([id, z]) => [id, z.name, z.x0, z.y0, z.x1, z.y1]),
      [...occupied].sort(),
      this._hass.locale?.language || this._hass.language,
    ]);
    if (sig !== this._staticSig) {
      this._staticSig = sig;
      this._drawStatic(zones, regions, soft, occupied);
    }
    this._renderPeople(live ? targets : [], zones);

    root.querySelector(".title").textContent = this._title(hass, ids, state);
    root.querySelector(".live-dot").classList.toggle("on", live);
    // the number of people only while someone is in the room (and if wanted); nothing at all when the room is empty
    const n = persons.length;
    subText.textContent = !live
      ? this._t("live_off")
      : n > 0 && this._config.person_count
        ? this._t(n === 1 ? "people.one" : "people.other", { n })
        : "";
    toggle.textContent = this._t(live ? "disable" : "enable");
    toggle.classList.toggle("on", live);
    // turning live tracking off is opt-in: on a shared wall display anyone could tap it, and the software zones stop
    // with it (zone occupancy falls back to the enter/leave events), which automations may rely on
    toggle.hidden = !hass.states[ids.toggle] || (live && !this._config.turn_off_button);
  }
}

// The visual editor: Home Assistant's own ha-form, so it looks and behaves like the editors of the built-in cards.
class AqaraFp400RadarCardEditor extends HTMLElement {
  setConfig(config) {
    this._config = { ...config };
    this._update();
  }

  set hass(hass) {
    this._hass = hass;
    this._update();
  }

  _t(key, vars) {
    return translate(this._hass, key, vars);
  }

  // the zones the sensor reports, so every one gets a name field
  _zoneInfo() {
    const id = findZonesEntity(this._hass, this._config.entity || null, (this._memo ||= {}));
    const attrs = (id && this._hass.states[id]?.attributes) || {};
    const pick = (list) => (list || []).map((z) => ({ id: z.id, name: z.name || "" }));
    return { zones: pick(attrs.zones), soft: pick(attrs.software_zones) };
  }

  _update() {
    if (!this._hass || !this._config) return;
    if (!this._form) {
      this._form = document.createElement("ha-form");
      this._form.computeLabel = (item) => this._label(item);
      this._form.computeHelper = (item) => this._helper(item);
      this._form.addEventListener("value-changed", (ev) => {
        ev.stopPropagation();
        this._changed(ev.detail.value);
      });
      this.appendChild(this._form);
    }
    if (this._sensorsFor !== this._hass.entities || !this._sensors) {
      this._sensorsFor = this._hass.entities;
      this._sensors = Object.keys(this._hass.states).filter((id) => isZonesSensor(this._hass, id));
    }
    const info = (this._info = this._zoneInfo());
    const names = this._config.zone_names || {};
    const softNames = this._config.software_zone_names || {};
    const data = { entity: this._config.entity || "", name: this._config.name, zoom: this._config.zoom !== false, person_count: this._config.person_count !== false, turn_off_button: this._config.turn_off_button === true };
    for (const z of info.zones) data[`zone_${z.id}`] = names[z.id] ?? "";
    for (const z of info.soft) data[`soft_${z.id}`] = softNames[z.id] ?? "";
    // a new schema re-renders every field: only build one when the zones changed
    this._zonesId = findZonesEntity(this._hass, this._config.entity || null, (this._memo ||= {}));
    const key = JSON.stringify([info, this._sensors, this._zonesId, this._hass.locale?.language || this._hass.language]);
    if (key !== this._schemaKey) {
      this._schemaKey = key;
      this._form.schema = [
        // only the Zones sensors, found by their attributes (entity ids differ with the language)
        { name: "entity", selector: { entity: this._sensors.length ? { include_entities: this._sensors } : { domain: "sensor" } } },
        { name: "name", selector: { entity_name: { entity_id: this._zonesId } } },
        { name: "zoom", selector: { boolean: {} } },
        { name: "person_count", selector: { boolean: {} } },
        { name: "turn_off_button", selector: { boolean: {} } },
        ...info.zones.map((z) => ({ name: `zone_${z.id}`, selector: { text: {} } })),
        ...info.soft.map((z) => ({ name: `soft_${z.id}`, selector: { text: {} } })),
      ];
    }
    this._form.hass = this._hass;
    this._form.data = data;
  }

  _zoneOf(item) {
    const m = /^(zone|soft)_(\d+)$/.exec(item.name);
    if (!m) return null;
    const id = Number(m[2]);
    const z = (m[1] === "zone" ? this._info.zones : this._info.soft).find((e) => e.id === id);
    return { id, name: z?.name || "", label: this._t(m[1] === "zone" ? "zone" : "soft", { id }) };
  }

  _label(item) {
    if (item.name === "entity") return this._t("ed.entity");
    if (item.name === "zoom") return this._t("ed.zoom");
    if (item.name === "name") return this._t("ed.name");
    if (item.name === "person_count") return this._t("ed.person_count");
    if (item.name === "turn_off_button") return this._t("ed.turn_off_button");
    const z = this._zoneOf(item);
    return z ? this._t("ed.rename", { zone: z.label }) : item.name;
  }

  _helper(item) {
    if (item.name === "entity") return this._t("ed.entity_help");
    if (item.name === "zoom") return this._t("ed.zoom_help");
    if (item.name === "name") return this._t("ed.name_help");
    if (item.name === "person_count") return this._t("ed.person_count_help");
    if (item.name === "turn_off_button") return this._t("ed.turn_off_button_help");
    const z = this._zoneOf(item);
    return z ? (z.name ? this._t("ed.rename_help", { name: z.name }) : this._t("ed.rename_help_none")) : undefined;
  }

  _changed(value) {
    const config = { ...this._config };
    const set = (key, on, val) => (on ? (config[key] = val) : delete config[key]);
    set("entity", !!value.entity, value.entity);
    set("zoom", value.zoom === false, false);
    set("person_count", value.person_count === false, false); // on is the default
    set("turn_off_button", value.turn_off_button === true, true); // off is the default
    const name = value.name;
    set("name", !(name === undefined || name === null || name === "" || (Array.isArray(name) && !name.length)), name);
    // names of zones the sensor does not report right now stay as they are
    for (const [prefix, key, list] of [["zone", "zone_names", this._info.zones], ["soft", "software_zone_names", this._info.soft]]) {
      const names = { ...config[key] };
      for (const z of list) {
        const v = String(value[`${prefix}_${z.id}`] ?? "");
        if (v.trim()) names[z.id] = v; // not trimmed here, or a space could never be typed; the card trims
        else delete names[z.id];
      }
      set(key, Object.keys(names).length > 0, names);
    }
    this.dispatchEvent(new CustomEvent("config-changed", { detail: { config }, bubbles: true, composed: true }));
  }
}

customElements.define("aqara-fp400-radar-card-editor", AqaraFp400RadarCardEditor);
customElements.define("aqara-fp400-radar-card", AqaraFp400RadarCard);
window.customCards = window.customCards || [];
window.customCards.push({
  type: "aqara-fp400-radar-card",
  name: "Aqara FP400 radar card",
  description: "Zones and regions of the FP400 with the people in them, like the Aqara app.",
  preview: false,
  getEntitySuggestion: (hass, entityId) => suggestionFor(hass, entityId, "custom:aqara-fp400-radar-card"),
});
