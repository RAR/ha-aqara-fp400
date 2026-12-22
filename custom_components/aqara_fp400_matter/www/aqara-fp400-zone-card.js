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
// the Software layer's snap choices in cm per unit system ("free" keeps whole cm), see _snapCm
const SNAP_KEYS = ["coarse", "normal", "fine", "free"];
const SNAPS = {
  metric: { coarse: 50, normal: 10, fine: 5, free: 1 },
  imperial: { coarse: FOOT_CM, normal: FOOT_CM / 2, fine: FOOT_CM / 4, free: 1 },
};
const SNAP_LABELS = { metric: { coarse: "50 cm", normal: "10 cm", fine: "5 cm" }, imperial: { coarse: "1 ft", normal: "6 in", fine: "3 in" } };
const SNAP_STORE = "aqara-fp400-zone-card.snap";
const SOFT_COLOR = "#795548";
const MAX_SOFT_ZONES = 16;
const GUTTER = 1.6; // left gutter (grid units) for the distance labels
// Cool hues only, so a zone is never mistaken for the green/red/amber region outlines.
const ZONE_COLORS = ["#4f8ef7", "#a35bf7", "#19b5c9", "#e0409a", "#6e6cf0", "#7fb3ff", "#c084fc", "#ff8ad8"];
const REGION_KEYS = ["entry_exit", "interference", "monitoring"];
const REGION_META = {
  entry_exit: { color: "#3bbf6a", dash: "" },
  interference: { color: "#f75f4f", dash: "" },
  monitoring: { color: "#f2b600", dash: "0.35 0.25" },
};
// Card texts per language. The card follows the user's Home Assistant language and falls back to English for a
// missing language or key. {name} is filled in by _t().
const STRINGS = {
  en: {
    "target.person": "Person", "target.not_person": "Not a person", "target.fan": "Fan", "target.pet": "Pet",
    "target.curtain": "Curtain", "target.green_plants": "Plant", "target.sweeper": "Robot vacuum",
    "target.air_purifier": "Air purifier", "target.child": "Child", "target.unknown": "Unknown target",
    "region.entry_exit": "Entry/Exit", "region.entry_exit.help": "Where people walk in and out. Paint the doorway cells.",
    "region.interference": "Interference", "region.interference.help": "Things that fool the radar (fans, curtains). Paint them to ignore them.",
    "region.monitoring": "Monitoring", "region.monitoring.help": "The area the sensor watches. Cells outside it are ignored.",
    "activity.active": "active", "activity.still": "still",
    "people.one": "1 person", "people.other": "{n} people", "others": " + {n} other",
    "live": " · live", "live_off": " · live tracking off", "entity_not_found": "entity not found",
    "target_title": "{label} {id}: {along}, {side}, {activity}", "target_in": ", in {zones}",
    "ahead": "{dist} ahead", "back": "{dist} back", "forward": "{dist} forward", "right": "{dist} right", "left": "{dist} left",
    "sync.synced": "Synced", "sync.saving": "Saving…", "sync.unsaved": "Unsaved changes", "sync.error": "Error: {error}",
    "sync.region_error": "Error: {region}: {error}", "sync.learning_left": "Learning… {n} s",
    "sync.learning_reading": "Learning… reading zones", "sync.verifying": "Verifying…",
    "sync.learning_done_one": "Learning done · 1 zone", "sync.learning_done_other": "Learning done · {n} zones",
    "layer.zones": "Zones", "layer.zones.help": "Detection zones — each one becomes an occupancy sensor",
    "zone": "Zone {id}", "new_zone": "New zone {id}",
    "forget.name": "Person {id}",
    "forget.meta": "Forget this target? The sensor drops it; a real person is picked up again within seconds. For a spot that keeps producing ghosts, paint it into the interference region.",
    "cancel": "Cancel", "forget": "Forget",
    "chip.select": "Select zone {id} to paint it", "chip.new": "New zone — paint cells on the grid",
    "erase": "Erase", "erase.help": "Drag over cells to remove them from any zone", "erase.meta": "drag over cells to remove them from any zone",
    "add_zone": "+ Add zone", "all_zones_used": "All {max} zones are in use",
    "learn": "Learn", "learning": "Learning…",
    "learn.help": "AI space background learning: the sensor watches the room for about half a minute and proposes zones itself",
    "zone.meta_named": "zone {id} · ", "zone.meta": "{cells} · proximity {state}", "on": "on", "off": "off",
    "rename": "Rename", "name": "Name", "proximity_off": "Proximity off", "proximity_on": "Proximity on",
    "proximity.help": "The zone's proximity detection setting (field 3 of the zone struct)", "delete": "Delete",
    "new_zone.meta": "paint cells on the grid to create it",
    "hint.zones": "Click or drag on the grid to paint the selected zone. Painting over another zone moves those cells.",
    "hint.no_zones": "No zones yet. Each zone becomes its own occupancy sensor in Home Assistant.",
    "warn.remove_all": "This removes all {n} zones from the device. Press Save again to confirm.",
    "name.placeholder": "Name (empty to clear)", "save_name": "Save name",
    "cells.one": "1 cell", "cells": "{n} cells", "not_set": "not set", "full_range": "Full range", "clear": "Clear",
    "full_range.help": "Monitor the whole grid", "clear.help": "Remove every cell of this region",
    "hint.region": "Click or drag on the grid to add cells; drag from a filled cell to remove.",
    "unsaved": "You have unsaved changes.", "revert": "Revert", "save": "Save", "save_anyway": "Save anyway",
    "saving": "Saving…", "no_device": "Cannot resolve the device of {entity}",
    "layer.software": "Software", "layer.software.help": "Rectangles drawn with a fine snap and matched against the tracked positions (needs live tracking)",
    "soft.hint": "Drag on the grid to draw the selected rectangle; drag the rectangle to move it, or an edge or corner to resize it. Each one becomes an occupancy sensor.",
    "soft.live_off": "Live tracking is off, so these zones stay empty until it is switched on.",
    "soft.draw": "drag on the grid to draw it", "soft.delay": "Off delay (s)", "soft.delay.help": "Seconds the zone stays on after the last sign of someone; empty uses the shared zone off delay",
    "soft.targets_all": "Counts: all targets", "soft.targets_people": "Counts: people only",
    "soft.snap": "Snap", "soft.snap.free": "Free",
    "soft.snap.help": "The step the rectangle edges move in, remembered in this browser; Free follows the pointer to the centimetre",
    "soft.targets.help": "Which tracked targets turn the zone on: people only (person or child), or all of them, including targets the sensor still reports as unknown or has taken for a pet, a fan or a curtain",
  },
  nl: {
    "target.person": "Persoon", "target.not_person": "Geen persoon", "target.fan": "Ventilator", "target.pet": "Huisdier",
    "target.curtain": "Gordijn", "target.green_plants": "Plant", "target.sweeper": "Robotstofzuiger",
    "target.air_purifier": "Luchtreiniger", "target.child": "Kind", "target.unknown": "Onbekend doel",
    "region.entry_exit": "In-/uitgang", "region.entry_exit.help": "Waar mensen binnenkomen en weggaan. Kleur de cellen bij de deur.",
    "region.interference": "Storing", "region.interference.help": "Dingen die de radar misleiden (ventilatoren, gordijnen). Kleur ze in om ze te negeren.",
    "region.monitoring": "Bewaking", "region.monitoring.help": "Het gebied dat de sensor bewaakt. Cellen daarbuiten worden genegeerd.",
    "activity.active": "actief", "activity.still": "stil",
    "people.one": "1 persoon", "people.other": "{n} personen", "others": " + {n} overig",
    "live": " · live", "live_off": " · live volgen uit", "entity_not_found": "entiteit niet gevonden",
    "target_title": "{label} {id}: {along}, {side}, {activity}", "target_in": ", in {zones}",
    "ahead": "{dist} vooruit", "back": "{dist} achter", "forward": "{dist} voor", "right": "{dist} rechts", "left": "{dist} links",
    "sync.synced": "Gesynchroniseerd", "sync.saving": "Opslaan…", "sync.unsaved": "Niet-opgeslagen wijzigingen", "sync.error": "Fout: {error}",
    "sync.region_error": "Fout: {region}: {error}", "sync.learning_left": "Leren… {n} s",
    "sync.learning_reading": "Leren… zones uitlezen", "sync.verifying": "Controleren…",
    "sync.learning_done_one": "Leren klaar · 1 zone", "sync.learning_done_other": "Leren klaar · {n} zones",
    "layer.zones": "Zones", "layer.zones.help": "Detectiezones — elke zone wordt een aanwezigheidssensor",
    "zone": "Zone {id}", "new_zone": "Nieuwe zone {id}",
    "forget.name": "Persoon {id}",
    "forget.meta": "Dit doel vergeten? De sensor laat het los; een echt persoon wordt binnen enkele seconden opnieuw opgepikt. Kleur een plek die steeds spookdoelen geeft in bij het storingsgebied.",
    "cancel": "Annuleren", "forget": "Vergeten",
    "chip.select": "Selecteer zone {id} om hem in te kleuren", "chip.new": "Nieuwe zone — kleur cellen in op het raster",
    "erase": "Wissen", "erase.help": "Sleep over cellen om ze uit elke zone te verwijderen", "erase.meta": "sleep over cellen om ze uit elke zone te verwijderen",
    "add_zone": "+ Zone toevoegen", "all_zones_used": "Alle {max} zones zijn in gebruik",
    "learn": "Leren", "learning": "Leren…",
    "learn.help": "AI-achtergrondleren van de ruimte: de sensor bekijkt de kamer ongeveer een halve minuut en stelt zelf zones voor",
    "zone.meta_named": "zone {id} · ", "zone.meta": "{cells} · nabijheid {state}", "on": "aan", "off": "uit",
    "rename": "Hernoemen", "name": "Naam geven", "proximity_off": "Nabijheid uit", "proximity_on": "Nabijheid aan",
    "proximity.help": "De instelling nabijheidsdetectie van de zone (veld 3 van de zonestructuur)", "delete": "Verwijderen",
    "new_zone.meta": "kleur cellen in op het raster om hem te maken",
    "hint.zones": "Klik of sleep op het raster om de geselecteerde zone in te kleuren. Over een andere zone kleuren verplaatst die cellen.",
    "hint.no_zones": "Nog geen zones. Elke zone wordt een eigen aanwezigheidssensor in Home Assistant.",
    "warn.remove_all": "Dit verwijdert alle {n} zones van het apparaat. Druk nogmaals op Opslaan om te bevestigen.",
    "name.placeholder": "Naam (leeg om te wissen)", "save_name": "Naam opslaan",
    "cells.one": "1 cel", "cells": "{n} cellen", "not_set": "niet ingesteld", "full_range": "Volledig bereik", "clear": "Wissen",
    "full_range.help": "Het hele raster bewaken", "clear.help": "Alle cellen van dit gebied verwijderen",
    "hint.region": "Klik of sleep op het raster om cellen toe te voegen; sleep vanaf een gevulde cel om te verwijderen.",
    "unsaved": "Je hebt niet-opgeslagen wijzigingen.", "revert": "Terugzetten", "save": "Opslaan", "save_anyway": "Toch opslaan",
    "saving": "Opslaan…", "no_device": "Kan het apparaat van {entity} niet vinden",
    "layer.software": "Software", "layer.software.help": "Rechthoeken met fijne uitlijning, vergeleken met de gevolgde posities (live volgen nodig)",
    "soft.hint": "Sleep op het raster om de geselecteerde rechthoek te tekenen; sleep de rechthoek om hem te verplaatsen, of een rand of hoek om hem te vergroten of verkleinen. Elke rechthoek wordt een aanwezigheidssensor.",
    "soft.live_off": "Live volgen staat uit, dus deze zones blijven leeg tot het wordt ingeschakeld.",
    "soft.draw": "sleep op het raster om hem te tekenen", "soft.delay": "Uitschakelvertraging (s)", "soft.delay.help": "Seconden dat de zone aan blijft na het laatste teken van iemand; leeg gebruikt de gedeelde vertraging van zones",
    "soft.targets_all": "Telt: alle doelen", "soft.targets_people": "Telt: alleen personen",
    "soft.snap": "Raster", "soft.snap.free": "Vrij",
    "soft.snap.help": "De stap waarin de randen van de rechthoek verspringen, onthouden in deze browser; Vrij volgt de aanwijzer tot op de centimeter",
    "soft.targets.help": "Welke gevolgde doelen de zone aanzetten: alleen personen (persoon of kind), of alle, ook doelen die de sensor nog als onbekend meldt of voor een huisdier, ventilator of gordijn aanziet",
  },
  de: {
    "target.person": "Person", "target.not_person": "Keine Person", "target.fan": "Ventilator", "target.pet": "Haustier",
    "target.curtain": "Vorhang", "target.green_plants": "Pflanze", "target.sweeper": "Saugroboter",
    "target.air_purifier": "Luftreiniger", "target.child": "Kind", "target.unknown": "Unbekanntes Ziel",
    "region.entry_exit": "Ein-/Ausgang", "region.entry_exit.help": "Wo Personen den Raum betreten und verlassen. Die Zellen an der Tür einfärben.",
    "region.interference": "Störquellen", "region.interference.help": "Dinge, die das Radar täuschen (Ventilatoren, Vorhänge). Einfärben, um sie zu ignorieren.",
    "region.monitoring": "Überwachung", "region.monitoring.help": "Der Bereich, den der Sensor überwacht. Zellen außerhalb werden ignoriert.",
    "activity.active": "aktiv", "activity.still": "ruhig",
    "people.one": "1 Person", "people.other": "{n} Personen", "others": " + {n} weitere",
    "live": " · live", "live_off": " · Live-Tracking aus", "entity_not_found": "Entität nicht gefunden",
    "target_title": "{label} {id}: {along}, {side}, {activity}", "target_in": ", in {zones}",
    "ahead": "{dist} voraus", "back": "{dist} zurück", "forward": "{dist} vorn", "right": "{dist} rechts", "left": "{dist} links",
    "sync.synced": "Synchronisiert", "sync.saving": "Wird gespeichert…", "sync.unsaved": "Ungespeicherte Änderungen", "sync.error": "Fehler: {error}",
    "sync.region_error": "Fehler: {region}: {error}", "sync.learning_left": "Lernen… {n} s",
    "sync.learning_reading": "Lernen… Zonen werden gelesen", "sync.verifying": "Wird überprüft…",
    "sync.learning_done_one": "Lernen fertig · 1 Zone", "sync.learning_done_other": "Lernen fertig · {n} Zonen",
    "layer.zones": "Zonen", "layer.zones.help": "Erfassungszonen — jede wird zu einem eigenen Belegungssensor",
    "zone": "Zone {id}", "new_zone": "Neue Zone {id}",
    "forget.name": "Person {id}",
    "forget.meta": "Dieses Ziel vergessen? Der Sensor verwirft es. Eine echte Person wird innerhalb von Sekunden wieder erfasst. Eine Stelle, die immer wieder Geisterziele erzeugt, in den Störquellen-Bereich einfärben.",
    "cancel": "Abbrechen", "forget": "Vergessen",
    "chip.select": "Zone {id} zum Einfärben auswählen", "chip.new": "Neue Zone — Zellen im Raster einfärben",
    "erase": "Entfernen", "erase.help": "Über Zellen ziehen, um sie aus jeder Zone zu entfernen", "erase.meta": "über Zellen ziehen, um sie aus jeder Zone zu entfernen",
    "add_zone": "+ Zone hinzufügen", "all_zones_used": "Alle {max} Zonen sind belegt",
    "learn": "Lernen", "learning": "Lernen…",
    "learn.help": "KI-Hintergrundlernen des Raums: Der Sensor beobachtet den Raum etwa eine halbe Minute und schlägt selbst Zonen vor",
    "zone.meta_named": "Zone {id} · ", "zone.meta": "{cells} · Annäherung {state}", "on": "an", "off": "aus",
    "rename": "Umbenennen", "name": "Benennen", "proximity_off": "Annäherung aus", "proximity_on": "Annäherung an",
    "proximity.help": "Die Einstellung Annäherungserkennung der Zone (Feld 3 der Zonenstruktur)", "delete": "Löschen",
    "new_zone.meta": "Zellen im Raster einfärben, um sie anzulegen",
    "hint.zones": "Auf das Raster klicken oder darüber ziehen, um die ausgewählte Zone einzufärben. Wird über eine andere Zone gefärbt, wechseln deren Zellen.",
    "hint.no_zones": "Noch keine Zonen angelegt. Jede Zone wird in Home Assistant zu einem eigenen Belegungssensor.",
    "warn.remove_all": "Damit werden alle {n} Zonen vom Gerät entfernt. Zum Bestätigen erneut auf Speichern drücken.",
    "name.placeholder": "Name (leer zum Entfernen)", "save_name": "Name speichern",
    "cells.one": "1 Zelle", "cells": "{n} Zellen", "not_set": "nicht festgelegt", "full_range": "Ganzer Bereich", "clear": "Leeren",
    "full_range.help": "Das ganze Raster überwachen", "clear.help": "Alle Zellen dieses Bereichs entfernen",
    "hint.region": "Auf das Raster klicken oder darüber ziehen, um Zellen hinzuzufügen. Von einer gefüllten Zelle aus ziehen, um Zellen zu entfernen.",
    "unsaved": "Es gibt ungespeicherte Änderungen.", "revert": "Verwerfen", "save": "Speichern", "save_anyway": "Trotzdem speichern",
    "saving": "Wird gespeichert…", "no_device": "Gerät von {entity} nicht gefunden",
    "layer.software": "Software", "layer.software.help": "Rechtecke mit feinem Raster, abgeglichen mit den verfolgten Positionen (Live-Tracking nötig)",
    "soft.hint": "Auf dem Raster ziehen, um das gewählte Rechteck zu zeichnen; das Rechteck ziehen, um es zu verschieben, oder eine Kante oder Ecke, um die Größe zu ändern. Jedes Rechteck wird ein Anwesenheitssensor.",
    "soft.live_off": "Live-Tracking ist aus, daher bleiben diese Zonen leer, bis es eingeschaltet wird.",
    "soft.draw": "auf dem Raster ziehen, um sie zu zeichnen", "soft.delay": "Ausschaltverzögerung (s)", "soft.delay.help": "Sekunden, die die Zone nach dem letzten Anzeichen einer Person an bleibt; leer verwendet die gemeinsame Verzögerung der Zonen",
    "soft.targets_all": "Zählt: alle Ziele", "soft.targets_people": "Zählt: nur Personen",
    "soft.snap": "Raster", "soft.snap.free": "Frei",
    "soft.snap.help": "Die Schrittweite, in der die Kanten des Rechtecks springen, in diesem Browser gespeichert; Frei folgt dem Zeiger zentimetergenau",
    "soft.targets.help": "Welche verfolgten Ziele die Zone einschalten: nur Personen (Person oder Kind) oder alle, auch Ziele, die der Sensor noch als unbekannt meldet oder für ein Haustier, einen Ventilator oder einen Vorhang hält",
  },
};
const SVG_NS = "http://www.w3.org/2000/svg";

class AqaraFp400ZoneCard extends HTMLElement {
  // The card picker fills in the FP400's Zones sensor: for a suggested entity of this integration the Zones sensor
  // of its device, else the first one. Zones sensors are found by their attributes, so entity ids in other
  // languages or renamed ones work too; the "_zones" suffix is the fallback.
  static getStubConfig(hass, entities, entitiesFallback) {
    const suggested = [...(entities || []), ...(entitiesFallback || [])];
    const states = hass?.states || {};
    const isZones = (id) => id.startsWith("sensor.") && Array.isArray(states[id]?.attributes?.zones) && states[id].attributes.max_zones !== undefined;
    let entity = null;
    for (const id of suggested || []) {
      if (!states[id] || (hass.entities?.[id]?.platform !== "aqara_fp400_matter" && !isZones(id))) continue;
      const dev = hass.entities?.[id]?.device_id;
      entity = isZones(id) ? id : dev && Object.keys(hass.entities).find((e) => hass.entities[e].device_id === dev && isZones(e));
      if (entity) break;
    }
    entity = entity || Object.keys(states).find(isZones) || Object.keys(states).find((id) => id.startsWith("sensor.") && id.endsWith("_zones"));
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
    this._softEdit = null; // software zones edit: Map<id, {name, x0, y0, x1, y1}> in cm
    this._softActive = 1;
    this._softDraw = null; // the drag in progress: draw, move or resize, see _softPointer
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

  // the user's Home Assistant language if the card has texts for it (also "nl" for "nl-BE"), else English
  _lang() {
    const lang = String(this._hass?.locale?.language || this._hass?.language || "en").toLowerCase();
    if (STRINGS[lang]) return lang;
    return STRINGS[lang.split("-")[0]] ? lang.split("-")[0] : "en";
  }

  // a card text in the user's language with its {name} placeholders filled in from vars
  _t(key, vars = {}) {
    const text = STRINGS[this._lang()][key] ?? STRINGS.en[key] ?? key;
    return text.replace(/\{(\w+)\}/g, (m, name) => (name in vars ? String(vars[name]) : m));
  }

  // "1 cell" / "5 cells"
  _cellsText(n) {
    return n === 1 ? this._t("cells.one") : this._t("cells", { n });
  }

  // the device's activity value (active, still) in the user's language; other values as they are
  _activity(value) {
    return STRINGS[this._lang()][`activity.${value}`] ?? value;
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
        .cell { stroke: var(--divider-color, rgba(127,127,127,0.3)); stroke-width: 0.025; fill: var(--primary-text-color); fill-opacity: 0; cursor: var(--fp-cursor, crosshair); transition: fill-opacity 0.1s; }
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
        .soft { fill: #795548; fill-opacity: 0.12; stroke: #795548; stroke-width: 0.08; stroke-dasharray: 0.3 0.2; pointer-events: none; }
        .soft.active { stroke-width: 0.14; fill-opacity: 0.2; }
        .soft.occupied { fill-opacity: 0.4; }
        .soft.outline { fill: none; stroke-opacity: 0.75; }
        .soft-handle { fill: #795548; pointer-events: none; }
        .subgrid line { stroke: #795548; stroke-opacity: 0.22; stroke-width: 0.012; pointer-events: none; }
        .subgrid.fine line { stroke-opacity: 0.12; }
        .soft-label { font-size: 0.7px; fill: #795548; text-anchor: middle; dominant-baseline: central; pointer-events: none; }
        .target-halo { fill: var(--primary-color); fill-opacity: 0.18; }
        .target.other { fill: var(--secondary-text-color); stroke: var(--card-background-color, #fff); stroke-dasharray: 0.12 0.08; }
        .target.other.still { fill: var(--card-background-color, #fff); stroke: var(--secondary-text-color); }

        .tools { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 12px; }
        .tools .snap { margin-left: auto; display: inline-flex; align-items: center; gap: 6px; font-size: 0.86em; color: var(--secondary-text-color); }
        .tools .snap select { font: inherit; min-height: 34px; padding: 4px 8px; border-radius: 8px; border: 1px solid var(--divider-color); background: var(--card-background-color); color: var(--primary-text-color); }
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
    if (this._config.crop && !this._ceiling && editingRegion !== "monitoring" && this._mode !== "software" && regions.monitoring.size) {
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
      for (const z of this._soft().values()) { // their outlines are drawn on every layer
        const [ya, yb] = [this._distY(z.y0), this._distY(z.y1)];
        box.x0 = Math.max(0, Math.min(box.x0, AHEAD_COL - z.x1 / CELL_CM - 0.5));
        box.x1 = Math.min(COLS, Math.max(box.x1, AHEAD_COL - z.x0 / CELL_CM + 0.5));
        box.y0 = Math.max(0, Math.min(box.y0, Math.min(ya, yb) - 0.5));
        box.y1 = Math.min(ROWS, Math.max(box.y1, Math.max(ya, yb) + 0.5));
      }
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
    return `${COLS}x${ROWS}:${this._ceiling ? "ceiling" : "side"}:${this._imperial() ? "ft" : "m"}:${this._snapKey()}`;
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

    // the Software layer's snap (see _snapCm), drawn from the sensor outwards; shown on that layer only, and not
    // at all for a free snap (lines every cm would only grey the grid)
    const step = this._snapCm();
    this._subgrid = this._el("g", { style: "display:none" }, step < 10 ? "subgrid fine" : "subgrid");
    const [yMin, yMax] = this._ceiling ? [(-CEILING_ROWS / 2) * CELL_CM, (CEILING_ROWS / 2) * CELL_CM] : [0, ROWS * CELL_CM];
    if (this._snapKey() !== "free") {
      for (let k = Math.ceil(((AHEAD_COL - COLS) * CELL_CM) / step); k * step <= AHEAD_COL * CELL_CM; k++) {
        const x = AHEAD_COL - (k * step) / CELL_CM;
        this._subgrid.appendChild(this._el("line", { x1: x, y1: 0, x2: x, y2: viewRows }));
      }
      for (let k = Math.ceil(yMin / step); k * step <= yMax; k++) {
        const y = this._distY(k * step);
        this._subgrid.appendChild(this._el("line", { x1: 0, y1: y, x2: COLS, y2: y }));
      }
    }
    this._svg.appendChild(this._subgrid);

    this._regionLayer = this._el("g");
    this._svg.appendChild(this._regionLayer);

    this._softLayer = this._el("g");
    this._svg.appendChild(this._softLayer);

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
    return name ? name : this._t("zone", { id });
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
    this._live = live;
    root.querySelector(".live-dot").classList.toggle("on", live);
    const activity = targetsState?.attributes?.activity_state;
    const people = targets.filter((t) => !t.type || t.type === "person" || t.type === "child").length;
    const others = targets.length - people;
    root.querySelector(".sub-text").textContent = state
      ? `${people === 1 ? this._t("people.one") : this._t("people.other", { n: people })}${others ? this._t("others", { n: others }) : ""}${activity && activity !== "unknown" ? ` · ${this._activity(activity)}` : ""}${live ? this._t("live") : this._t("live_off")}`
      : this._t("entity_not_found");
    this._renderSync(state);

    const zones = this._zones();
    const regions = this._regions();
    const editingRegion = REGION_KEYS.includes(this._mode) ? this._mode : null;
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
      if (!editingRegion && this._mode === "zones" && this._active > 0 && zoneId === null && !rect.classList.contains("outside")) {
        rect.classList.add("hover-zone");
        rect.style.fill = this._zoneColor(this._active);
      }
    });

    // regions are drawn as a single outline around their area (the edited one is solid, above)
    this._regionLayer.innerHTML = "";
    for (const key of [...REGION_KEYS].reverse()) { // monitoring first, entry/exit on top: its edge is never covered
      if (key === editingRegion || regions[key].size === 0) continue;
      const path = this._regionOutline(regions[key], REGION_META[key]);
      if (editingRegion) path.classList.add("dim");
      this._regionLayer.appendChild(path);
    }

    // software zones: filled and labelled on their own layer, a dashed outline on the others
    const softMode = this._mode === "software";
    this._softLayer.innerHTML = "";
    this._subgrid.style.display = softMode ? "" : "none";
    if (!softMode) this.shadowRoot.querySelector(".grid").style.removeProperty("--fp-cursor");
    for (const [id, z] of this._soft()) {
      const [ya, yb] = [this._distY(z.y0), this._distY(z.y1)];
      const x = AHEAD_COL - z.x1 / CELL_CM;
      const y = Math.min(ya, yb);
      const w = (z.x1 - z.x0) / CELL_CM;
      const h = Math.abs(yb - ya);
      if (!softMode) {
        this._softLayer.appendChild(this._el("rect", { x, y, width: w, height: h }, "soft outline"));
        continue;
      }
      const counted = (t) => z.targets === "all" || !t.type || t.type === "person" || t.type === "child";
      const inside = targets.some((t) => counted(t) && t.x >= z.x0 && t.x <= z.x1 && t.y >= z.y0 && t.y <= z.y1);
      const cls = "soft" + (id === this._softActive ? " active" : "") + (inside ? " occupied" : "");
      this._softLayer.appendChild(this._el("rect", { x, y, width: w, height: h }, cls));
      const label = this._el("text", { x: x + w / 2, y: y + h / 2 }, "soft-label");
      label.textContent = z.name || String(id);
      this._softLayer.appendChild(label);
      if (id === this._softActive) { // corner handles: the selected rectangle can be resized and moved
        for (const [hx, hy] of [[x, y], [x + w, y], [x, y + h], [x + w, y + h]]) {
          this._softLayer.appendChild(this._el("rect", { x: hx - 0.09, y: hy - 0.09, width: 0.18, height: 0.18 }, "soft-handle"));
        }
      }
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
      const along = this._ceiling ? this._t(t.y < 0 ? "back" : "forward", { dist: this._fmtDist(Math.abs(t.y)) }) : this._t("ahead", { dist: this._fmtDist(t.y) });
      const label = this._t(STRINGS.en[`target.${t.type}`] ? `target.${t.type}` : "target.person");
      const side = this._t(t.x < 0 ? "right" : "left", { dist: this._fmtDist(Math.abs(t.x)) });
      title.textContent = this._t("target_title", { label, id: t.id, along, side, activity: this._activity(t.activity) }) + (t.zones?.length ? this._t("target_in", { zones: t.zones.map((z) => this._zoneLabel(z, zones)).join(", ") }) : "");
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
      this._softActive, !!this._softEdit, this._live,
      // the rectangle sizes are left out while dragging: the buttons must not be replaced under the pointer
      [...this._soft()].map(([id, z]) => (this._pointerDown ? [id, z.name] : [id, z.name, z.off_delay, z.targets, z.x0, z.y0, z.x1, z.y1])),
      [...zones].map(([id, z]) => [id, z.cells.size, z.proximity, z.name]),
      REGION_KEYS.map((k) => regions[k].size),
      state?.attributes?.max_zones,
      this._learning(state).active,
      this._lang(),
    ]);
    // a field in the panel being typed in keeps its focus: the controls are rebuilt after it loses it
    const typing = !!this.shadowRoot.activeElement?.matches?.(".panel input");
    if (key !== this._controlsKey && !typing) {
      this._controlsKey = key;
      this._renderLayers(zones, regions);
      this._renderTools(zones, regions, state);
    }
  }

  // an SVG path tracing the perimeter of a set of cells (boundary edges only)
  _regionOutline(cells, meta) {
    const has = (r, c) => r >= 0 && r < ROWS && c >= 0 && c < COLS && cells.has(r * COLS + c);
    // an edge on the border of the grid is drawn half a stroke inside it, where the view does not cut it off
    const inset = 0.08;
    const viewRows = this._viewRows();
    const X = (v) => Math.min(COLS - inset, Math.max(inset, v));
    const Y = (v) => Math.min(viewRows - inset, Math.max(inset, v));
    const seg = [];
    for (const idx of cells) {
      const r = Math.floor(idx / COLS);
      const c = idx % COLS;
      const yTop = this._rowY(r);
      const yBot = yTop + 1;
      const [yNear, yFar] = this._top ? [yTop, yBot] : [yBot, yTop]; // edges toward / away from the sensor
      if (!has(r + 1, c)) seg.push(`M ${X(c)} ${Y(yFar)} L ${X(c + 1)} ${Y(yFar)}`);
      if (!has(r - 1, c)) seg.push(`M ${X(c)} ${Y(yNear)} L ${X(c + 1)} ${Y(yNear)}`);
      if (!has(r, c - 1)) seg.push(`M ${X(c)} ${Y(yTop)} L ${X(c)} ${Y(yBot)}`);
      if (!has(r, c + 1)) seg.push(`M ${X(c + 1)} ${Y(yTop)} L ${X(c + 1)} ${Y(yBot)}`);
    }
    const attrs = { d: seg.join(" "), stroke: meta.color };
    if (meta.dash) attrs["stroke-dasharray"] = meta.dash;
    return this._el("path", attrs, "region-outline");
  }

  _renderSync(state) {
    const el = this.shadowRoot.querySelector(".sync");
    let text = this._t("sync.synced");
    let cls = "";
    const dirty = this._mode === "zones" ? !!this._edit : this._mode === "software" ? !!this._softEdit : !!(this._regionEdit && this._regionEdit.key === this._mode);
    if (this._saving) {
      text = this._t("sync.saving");
      cls = "busy";
    } else if (dirty) {
      text = this._t("sync.unsaved");
      cls = "dirty";
    } else {
      const rstate = this._hass.states[this._regionsEntity()]?.attributes;
      // a region error is shown on every layer: a rejected monitoring range matters even while editing zones
      const badRegion = REGION_KEYS.find((k) => rstate?.error?.[k]);
      const regionError = badRegion && this._t("sync.region_error", { region: this._t(`region.${badRegion}`), error: rstate.error[badRegion] });
      if (this._mode === "zones") {
        const learning = this._learning(state);
        if (learning.active) [text, cls] = [learning.left ? this._t("sync.learning_left", { n: learning.left }) : this._t("sync.learning_reading"), "busy"];
        else if (state?.attributes?.pending) [text, cls] = [this._t("sync.verifying"), "busy"];
        else if (state?.attributes?.error) [text, cls] = [this._t("sync.error", { error: state.attributes.error }), "bad"];
        else if (regionError) [text, cls] = [regionError, "bad"];
        else if (learning.fresh) text = learning.zones === 1 ? this._t("sync.learning_done_one") : this._t("sync.learning_done_other", { n: learning.zones });
        // tick the countdown (and clear the "done" note) without waiting for a state change
        clearTimeout(this._learnTick);
        if (learning.active || learning.fresh) this._learnTick = setTimeout(() => { this._controlsKey = null; this._render(); }, 1000);
      } else if (rstate?.pending?.[this._mode]) [text, cls] = [this._t("sync.verifying"), "busy"];
      else if (rstate?.error?.[this._mode]) [text, cls] = [this._t("sync.error", { error: rstate.error[this._mode] }), "bad"];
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
    mk("zones", `${this._t("layer.zones")}${zones.size ? ` (${zones.size})` : ""}`, `<span class="dot zones"></span>`, this._t("layer.zones.help"));
    for (const key of REGION_KEYS) {
      const m = REGION_META[key];
      mk(key, this._t(`region.${key}`), `<span class="dot ring" style="color:${m.color}${regions[key].size ? "" : ";opacity:0.4"}"></span>`, this._t(`region.${key}.help`));
    }
    const soft = this._soft();
    mk("software", `${this._t("layer.software")}${soft.size ? ` (${soft.size})` : ""}`, `<span class="dot" style="background:${SOFT_COLOR}"></span>`, this._t("layer.software.help"));
  }

  _renderTools(zones, regions, state) {
    const tools = this.shadowRoot.querySelector(".tools");
    const panel = this.shadowRoot.querySelector(".panel");
    tools.innerHTML = "";
    panel.innerHTML = "";
    panel.className = "panel";
    if (this._mode === "zones") this._zoneTools(tools, panel, zones, state);
    else if (this._mode === "software") this._softTools(tools, panel);
    else this._regionTools(tools, panel, regions);
    if (this._forget != null) this._forgetPanel(panel);
  }

  // offered after a click on a target dot: the sensor drops that track (a real person comes back)
  _forgetPanel(panel) {
    const id = this._forget;
    panel.innerHTML = `<span class="name">${this._esc(this._t("forget.name", { id }))}</span>
      <span class="meta">${this._t("forget.meta")}</span><span class="spacer"></span>`;
    const group = document.createElement("span");
    group.className = "btns";
    const cancel = document.createElement("button");
    cancel.className = "secondary small";
    cancel.textContent = this._t("cancel");
    cancel.addEventListener("click", () => { this._forget = null; this._render(); });
    group.appendChild(cancel);
    const forget = document.createElement("button");
    forget.className = "secondary small danger";
    forget.textContent = this._t("forget");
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
      chip.innerHTML = `<span class="dot" style="background:${this._zoneColor(id)}"></span><span>${this._esc(exists ? this._zoneLabel(id, zones) : this._t("zone", { id }))}</span>` + (exists ? `<span class="n">${zones.get(id).cells.size}</span>` : "");
      chip.title = exists ? this._t("chip.select", { id }) : this._t("chip.new");
      chip.addEventListener("click", () => { this._active = id; this._render(); });
      tools.appendChild(chip);
    }
    if (zones.size) {
      const erase = document.createElement("span");
      erase.className = "chip erase" + (this._active === 0 ? " active" : "");
      erase.innerHTML = `<span class="dot"></span><span>${this._t("erase")}</span>`;
      erase.title = this._t("erase.help");
      erase.addEventListener("click", () => { this._active = 0; this._render(); });
      tools.appendChild(erase);
    }
    const nextId = this._freeZoneId(zones, max);
    if (!adding) {
      const add = document.createElement("button");
      add.className = "ghost";
      add.textContent = this._t("add_zone");
      add.disabled = !nextId || this._saving;
      add.title = nextId ? "" : this._t("all_zones_used", { max });
      add.addEventListener("click", () => { this._active = nextId; this._render(); });
      tools.appendChild(add);
    }
    const learning = this._learning(state);
    const learn = document.createElement("button");
    learn.className = "ghost";
    learn.textContent = learning.active ? this._t("learning") : this._t("learn");
    learn.title = this._t("learn.help");
    learn.disabled = this._saving || learning.active || !!this._edit;
    learn.addEventListener("click", async () => { await this._runService("start_learning", {}); this._controlsKey = null; this._render(); });
    tools.appendChild(learn);

    // detail panel for the selected zone
    if (zones.has(this._active)) {
      const zone = zones.get(this._active);
      panel.innerHTML = `<span class="name"><span class="dot" style="background:${this._zoneColor(this._active)}"></span>${this._esc(this._zoneLabel(this._active, zones))}</span>
        <span class="meta">${zone.name ? this._t("zone.meta_named", { id: this._active }) : ""}${this._t("zone.meta", { cells: this._cellsText(zone.cells.size), state: this._t(zone.proximity ? "on" : "off") })}</span><span class="spacer"></span>`;
      const group = document.createElement("span");
      group.className = "btns";
      const rename = document.createElement("button");
      rename.className = "secondary small";
      rename.textContent = zone.name ? this._t("rename") : this._t("name");
      rename.disabled = this._saving;
      rename.addEventListener("click", () => this._renameZone(panel, this._active, zone.name));
      group.appendChild(rename);
      const toggle = document.createElement("button");
      toggle.className = "secondary small";
      toggle.textContent = zone.proximity ? this._t("proximity_off") : this._t("proximity_on");
      toggle.title = this._t("proximity.help");
      toggle.disabled = this._saving;
      toggle.addEventListener("click", () => this._toggleProximity(this._active));
      group.appendChild(toggle);
      const del = document.createElement("button");
      del.className = "secondary small danger";
      del.textContent = this._t("delete");
      del.disabled = this._saving;
      del.addEventListener("click", () => this._deleteZone(this._active));
      group.appendChild(del);
      panel.appendChild(group);
    } else if (adding) {
      panel.innerHTML = `<span class="name"><span class="dot" style="background:${this._zoneColor(this._active)}"></span>${this._esc(this._t("new_zone", { id: this._active }))}</span>
        <span class="meta">${this._t("new_zone.meta")}</span>`;
    } else if (this._active === 0) {
      panel.innerHTML = `<span class="name">${this._t("erase")}</span><span class="meta">${this._t("erase.meta")}</span>`;
    }

    const hint = zones.size || adding
      ? this._t("hint.zones")
      : this._t("hint.no_zones");
    const removingAll = this._confirmedEmpty && this._zones().size === 0;
    this._actionButtons(hint, !!this._edit, () => { this._edit = null; this._confirmedEmpty = false; this._box = null; this._render(); }, () => this._save(), removingAll ? this._t("warn.remove_all", { n: this._entityZones().size }) : null);
  }

  _esc(text) {
    return String(text).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
  }

  // swap the zone panel for a name box; the name is stored by the integration, not on the device
  _renameZone(panel, id, current) {
    panel.innerHTML = `<span class="name"><span class="dot" style="background:${this._zoneColor(id)}"></span>${this._esc(this._t("zone", { id }))}</span>`;
    const input = document.createElement("input");
    input.className = "name-input";
    input.maxLength = 32;
    input.placeholder = this._t("name.placeholder");
    input.value = current || "";
    panel.appendChild(input);
    const group = document.createElement("span");
    group.className = "btns";
    const cancel = document.createElement("button");
    cancel.className = "secondary small";
    cancel.textContent = this._t("cancel");
    cancel.addEventListener("click", () => { this._controlsKey = null; this._render(); });
    group.appendChild(cancel);
    const save = document.createElement("button");
    save.className = "small";
    save.textContent = this._t("save_name");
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
    panel.innerHTML = `<span class="name"><span class="dot" style="background:${meta.color}"></span>${this._t(`region.${key}`)}</span><span class="meta">${count ? this._cellsText(count) : this._t("not_set")} · ${this._t(`region.${key}.help`)}</span><span class="spacer"></span>`;
    const clear = document.createElement("button");
    clear.className = "secondary small";
    const inverted = key === "monitoring";
    clear.textContent = inverted ? this._t("full_range") : this._t("clear");
    clear.title = inverted ? this._t("full_range.help") : this._t("clear.help");
    clear.disabled = this._saving || (inverted ? count === ROWS * COLS : count === 0);
    clear.addEventListener("click", () => {
      const cells = this._startRegionEdit(key);
      cells.clear();
      if (inverted) for (let i = 0; i < ROWS * COLS; i++) cells.add(i);
      this._render();
    });
    panel.appendChild(clear);

    const dirty = !!(this._regionEdit && this._regionEdit.key === key);
    this._actionButtons(this._t("hint.region"), dirty, () => { this._regionEdit = null; this._box = null; this._render(); }, () => this._saveRegion());
  }

  _actionButtons(hint, dirty, onRevert, onSave, warning = null) {
    const footer = this.shadowRoot.querySelector(".footer");
    footer.classList.toggle("dirty", dirty);
    footer.classList.toggle("warn", !!warning);
    footer.querySelector(".hint").textContent = warning || (dirty ? this._t("unsaved") : hint);
    const actions = footer.querySelector(".actions");
    actions.innerHTML = "";

    const revert = document.createElement("button");
    revert.className = "ghost";
    revert.textContent = this._t("revert");
    revert.disabled = !dirty || this._saving;
    revert.addEventListener("click", onRevert);
    actions.appendChild(revert);

    const save = document.createElement("button");
    save.textContent = this._saving ? this._t("saving") : warning ? this._t("save_anyway") : this._t("save");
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
      if (this._mode === "software") this._softCursor(ev);
      return;
    }
    if (this._mode === "software") {
      this._softPointer(ev, down);
      this._render();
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
    const d = this._softDraw;
    this._softDraw = null;
    if (d && d.mode === "draw" && !d.changed && this._mode === "software") {
      // a click (no drag) on another rectangle selects it; the smallest one where they overlap
      const hit = [...this._soft()]
        .filter(([id, z]) => id !== d.id && d.raw.x >= z.x0 && d.raw.x <= z.x1 && d.raw.y >= z.y0 && d.raw.y <= z.y1)
        .sort(([, a], [, b]) => (a.x1 - a.x0) * (a.y1 - a.y0) - (b.x1 - b.x0) * (b.y1 - b.y0))[0];
      if (hit) this._softActive = hit[0];
    }
    this._render(); // the cropped box catches up with what was painted
  }

  // ---------------------------------------------------------------- software zones

  _entitySoft() {
    const zones = new Map();
    for (const z of this._hass?.states[this._config.entity]?.attributes?.software_zones || []) {
      zones.set(z.id, { name: z.name || "", x0: z.x0, y0: z.y0, x1: z.x1, y1: z.y1, off_delay: z.off_delay ?? null, targets: z.targets || "people" });
    }
    return zones;
  }

  _soft() {
    return this._softEdit || this._entitySoft();
  }

  _startSoftEdit() {
    if (!this._softEdit) {
      this._softEdit = new Map();
      for (const [id, z] of this._entitySoft()) this._softEdit.set(id, { ...z });
    }
    return this._softEdit;
  }

  // the snap in cm: the choice made on the Software layer (kept in this browser), by default 10 cm, or half a
  // foot on a US customary card
  _snapCm() {
    return SNAPS[this._imperial() ? "imperial" : "metric"][this._snapKey()];
  }

  _snapKey() {
    if (!this._snap) {
      let stored = null;
      try {
        stored = window.localStorage.getItem(SNAP_STORE);
      } catch (e) {
        // storage blocked: the default for this page
      }
      this._snap = SNAP_KEYS.includes(stored) ? stored : "normal";
    }
    return this._snap;
  }

  _setSnap(key) {
    this._snap = key;
    try {
      window.localStorage.setItem(SNAP_STORE, key);
    } catch (e) {
      // storage blocked: kept until the page reloads
    }
    this._render(); // the fine grid follows (see _gridKey)
  }

  // a software zone's side, to the cm in metres or to the inch in feet and inches
  _fmtSize(cm) {
    return this._imperial() ? this._feetInches(cm) : `${(cm / 100).toFixed(2)} m`;
  }

  // a pointer position in the sensor's own x/y frame in cm (what the position stream uses), snapped unless raw
  _cmAt(ev, raw = false) {
    const pt = this._svg.createSVGPoint();
    pt.x = ev.clientX;
    pt.y = ev.clientY;
    const p = pt.matrixTransform(this._svg.getScreenCTM().inverse());
    const x = (AHEAD_COL - p.x) * CELL_CM;
    const y = (p.y - this._distY(0)) * (this._top ? 1 : -1) * CELL_CM;
    if (raw) return { x, y };
    const snap = this._snapCm();
    const clamp = (v) => Math.max(-2000, Math.min(2000, Math.round(Math.round(v / snap) * snap)));
    return { x: clamp(x), y: clamp(y) };
  }

  // What a press at this (unsnapped) position grabs on the selected rectangle: {ex, ey} names the edges
  // within reach (both: a corner; neither: the body, which moves it), null when the press is outside it.
  _softHit(ev) {
    const z = this._soft().get(this._softActive);
    if (!z) return null;
    const p = this._cmAt(ev, true);
    const reach = (8 / (this._svg.getScreenCTM().a || 1)) * CELL_CM; // 8 px in cm
    const tx = Math.min(reach, (z.x1 - z.x0) / 4);
    const ty = Math.min(reach, (z.y1 - z.y0) / 4);
    if (p.x < z.x0 - reach || p.x > z.x1 + reach || p.y < z.y0 - reach || p.y > z.y1 + reach) return null;
    const ex = p.x <= z.x0 + tx ? "x0" : p.x >= z.x1 - tx ? "x1" : null;
    const ey = p.y <= z.y0 + ty ? "y0" : p.y >= z.y1 - ty ? "y1" : null;
    return { ex, ey };
  }

  // the cursor says what a press would do: move, resize along an axis or from a corner, or draw
  _softCursor(ev) {
    const hit = this._softHit(ev);
    let cursor = "crosshair";
    if (hit) {
      const left = hit.ex === "x1"; // x grows to the left on screen
      const top = (hit.ey === "y0") === !!this._top;
      cursor = hit.ex && hit.ey ? (left === top ? "nwse-resize" : "nesw-resize") : hit.ex ? "ew-resize" : hit.ey ? "ns-resize" : "move";
    }
    this.shadowRoot.querySelector(".grid").style.setProperty("--fp-cursor", cursor);
  }

  // press on the selected rectangle: its body moves it, an edge or corner resizes it; press anywhere else:
  // that point is a corner and the rectangle is drawn from it to the pointer
  _softPointer(ev, down) {
    const p = this._cmAt(ev);
    if (down) {
      const hit = this._softHit(ev);
      const orig = this._soft().get(this._softActive);
      this._softDraw = hit
        ? { id: this._softActive, mode: hit.ex || hit.ey ? "resize" : "move", ex: hit.ex, ey: hit.ey, start: p, orig: { ...orig } }
        : { id: this._softActive, mode: "draw", anchor: p, raw: this._cmAt(ev, true) };
      this._softDraw.press = { x: ev.clientX, y: ev.clientY };
      return;
    }
    const d = this._softDraw;
    if (!d) return;
    // a few pixels of wobble in a click change nothing, which matters with a fine or free snap
    if (!d.changed && Math.hypot(ev.clientX - d.press.x, ev.clientY - d.press.y) < 4) return;
    const snap = Math.floor(this._snapCm()); // the snapped points are whole cm, so one step can be a cm short
    let rect;
    if (d.mode === "draw") {
      rect = { x0: Math.min(p.x, d.anchor.x), y0: Math.min(p.y, d.anchor.y), x1: Math.max(p.x, d.anchor.x), y1: Math.max(p.y, d.anchor.y) };
    } else if (d.mode === "move") {
      const o = d.orig;
      const dx = Math.max(-2000 - o.x0, Math.min(2000 - o.x1, p.x - d.start.x));
      const dy = Math.max(-2000 - o.y0, Math.min(2000 - o.y1, p.y - d.start.y));
      rect = { x0: o.x0 + dx, y0: o.y0 + dy, x1: o.x1 + dx, y1: o.y1 + dy };
    } else {
      const o = { ...d.orig };
      if (d.ex) o[d.ex] = p.x;
      if (d.ey) o[d.ey] = p.y;
      rect = { x0: Math.min(o.x0, o.x1), y0: Math.min(o.y0, o.y1), x1: Math.max(o.x0, o.x1), y1: Math.max(o.y0, o.y1) };
    }
    if (rect.x1 - rect.x0 < snap || rect.y1 - rect.y0 < snap) return; // a click is not a rectangle
    const shown = this._soft().get(d.id);
    if (shown && shown.x0 === rect.x0 && shown.y0 === rect.y0 && shown.x1 === rect.x1 && shown.y1 === rect.y1) return;
    // the name, delay and targets are read now, not at the press: a field edited just before the drag commits after the press
    const edit = this._startSoftEdit();
    const current = edit.get(d.id) || { name: "", off_delay: null, targets: "people" };
    edit.set(d.id, { name: current.name, off_delay: current.off_delay, targets: current.targets, ...rect });
    d.changed = true;
  }

  _softTools(tools, panel) {
    const soft = this._soft();
    const active = this._softActive;
    const ids = [...soft.keys()].sort((a, b) => a - b);
    const nextId = [...Array(MAX_SOFT_ZONES).keys()].map((i) => i + 1).find((i) => !soft.has(i));
    const adding = !soft.has(active);
    const chip = (id, exists) => {
      const c = document.createElement("span");
      c.className = "chip" + (active === id ? " active" : "") + (exists ? "" : " new");
      c.innerHTML = `<span class="dot" style="background:${SOFT_COLOR}"></span><span>${this._esc(exists && soft.get(id).name ? soft.get(id).name : this._t("zone", { id }))}</span>`;
      c.addEventListener("click", () => { this._softActive = id; this._render(); });
      tools.appendChild(c);
    };
    for (const id of ids) chip(id, true);
    if (adding) chip(active, false);
    else if (nextId) {
      const add = document.createElement("button");
      add.className = "ghost";
      add.textContent = this._t("add_zone");
      add.disabled = this._saving;
      add.addEventListener("click", () => { this._softActive = nextId; this._render(); });
      tools.appendChild(add);
    }
    const snap = document.createElement("label");
    snap.className = "snap";
    snap.title = this._t("soft.snap.help");
    snap.textContent = this._t("soft.snap");
    const select = document.createElement("select");
    const units = this._imperial() ? "imperial" : "metric";
    for (const key of SNAP_KEYS) {
      const option = document.createElement("option");
      option.value = key;
      option.textContent = key === "free" ? this._t("soft.snap.free") : SNAP_LABELS[units][key];
      option.selected = key === this._snapKey();
      select.appendChild(option);
    }
    select.addEventListener("change", () => this._setSnap(select.value));
    snap.appendChild(select);
    tools.appendChild(snap);
    if (!adding) {
      const z = soft.get(active);
      panel.innerHTML = `<span class="name"><span class="dot" style="background:${SOFT_COLOR}"></span>${this._esc(z.name || this._t("zone", { id: active }))}</span>
        <span class="meta">${this._fmtSize(z.x1 - z.x0)} × ${this._fmtSize(z.y1 - z.y0)}</span><span class="spacer"></span>`;
      const input = document.createElement("input");
      input.className = "name-input";
      input.maxLength = 32;
      input.placeholder = this._t("name.placeholder");
      input.value = z.name;
      // committed as you type and without rebuilding the controls: a rebuild on blur would replace the
      // button that is being clicked, and a rebuild while typing would drop the focus
      input.addEventListener("input", () => {
        const edit = this._startSoftEdit();
        if (edit.has(active)) edit.get(active).name = input.value.trim();
        this._softTouched();
      });
      panel.appendChild(input);
      const delay = document.createElement("input");
      delay.className = "name-input";
      delay.type = "number";
      delay.min = "0";
      delay.max = "3600";
      delay.style.maxWidth = "9em";
      delay.placeholder = this._t("soft.delay");
      delay.title = this._t("soft.delay.help");
      delay.value = z.off_delay ?? "";
      delay.addEventListener("input", () => {
        const edit = this._startSoftEdit();
        const seconds = delay.value === "" ? null : Math.min(3600, Math.max(0, Number(delay.value)));
        if (edit.has(active)) edit.get(active).off_delay = Number.isFinite(seconds) ? seconds : null;
        this._softTouched();
      });
      panel.appendChild(delay);
      const group = document.createElement("span");
      group.className = "btns";
      // shows what the zone counts now; a click switches it (the label is updated here, the next render rebuilds it the same)
      const targets = document.createElement("button");
      targets.className = "secondary small";
      targets.title = this._t("soft.targets.help");
      targets.disabled = this._saving;
      const label = (mode) => this._t(mode === "all" ? "soft.targets_all" : "soft.targets_people");
      targets.textContent = label(z.targets);
      targets.addEventListener("click", () => {
        const edit = this._startSoftEdit();
        if (!edit.has(active)) return;
        const zone = edit.get(active);
        zone.targets = zone.targets === "all" ? "people" : "all";
        targets.textContent = label(zone.targets);
        this._softTouched();
      });
      group.appendChild(targets);
      const del = document.createElement("button");
      del.className = "secondary small danger";
      del.textContent = this._t("delete");
      del.disabled = this._saving;
      del.addEventListener("click", () => {
        this._startSoftEdit().delete(active);
        this._softActive = [...this._softEdit.keys()].sort((a, b) => a - b)[0] || 1;
        this._controlsKey = null;
        this._render();
      });
      group.appendChild(del);
      panel.appendChild(group);
    } else {
      panel.innerHTML = `<span class="name"><span class="dot" style="background:${SOFT_COLOR}"></span>${this._esc(this._t("new_zone", { id: active }))}</span>
        <span class="meta">${this._t("soft.draw")}</span>`;
    }
    const hint = this._live ? this._t("soft.hint") : this._t("soft.live_off");
    this._actionButtons(hint, !!this._softEdit, () => { this._softEdit = null; this._box = null; this._render(); }, () => this._saveSoft());
  }

  // the footer after a field edit, in place (see _softTools)
  _softTouched() {
    const root = this.shadowRoot;
    const footer = root.querySelector(".footer");
    footer.classList.add("dirty");
    footer.querySelector(".hint").textContent = this._t("unsaved");
    footer.querySelectorAll(".actions button").forEach((b) => { b.disabled = this._saving; });
    const sync = root.querySelector(".sync");
    sync.textContent = this._t("sync.unsaved");
    sync.className = "sync dirty";
  }

  async _saveSoft() {
    const zones = [...this._soft()].map(([id, z]) => ({ id, name: z.name || "", x0: z.x0, y0: z.y0, x1: z.x1, y1: z.y1, targets: z.targets || "people", ...(z.off_delay == null ? {} : { off_delay: z.off_delay }) }));
    if (await this._runService("set_software_zones", { zones })) this._savedEdit("_softEdit");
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
      error.textContent = this._t("no_device", { entity: this._config.entity });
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
  // Home Assistant 2026.6+: the card picker offers the card for an entity the user picks. Any entity of this
  // integration gets the card with the Zones sensor of its device (found by its attributes).
  getEntitySuggestion: (hass, entityId) => {
    if (hass?.entities?.[entityId]?.platform !== "aqara_fp400_matter") return null;
    const isZones = (id) => id.startsWith("sensor.") && Array.isArray(hass.states[id]?.attributes?.zones) && hass.states[id].attributes.max_zones !== undefined;
    const dev = hass.entities[entityId].device_id;
    const zones = isZones(entityId) ? entityId : dev && Object.keys(hass.entities).find((id) => hass.entities[id].device_id === dev && isZones(id));
    return zones ? { config: { type: "custom:aqara-fp400-matter-zone-card", entity: zones } } : null;
  },
});
