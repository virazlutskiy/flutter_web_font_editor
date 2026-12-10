import { ASCENT, FORMAT, START_CODEPOINT, UPM, WEIGHT_DEFAULT, formatAxis } from "./constants.js?v=2";
import { buildDart, buildConfig, fileBase, snakeFile, toClassName, toDartName, uniqueDartNames } from "./export-text.js?v=2";
import { buildVariableFont } from "./font.js?v=4";
import { contourBounds, contoursAtWeight, contoursToPath, extractSvgs, parseSvg } from "./svg.js?v=2";
import { fitContours, prepareIcon } from "./masters.js?v=5";
import { parseTtf } from "./ttf-import.js?v=14";
import { zipStore } from "./zip.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const PREVIEW_FAMILY = "IconFontPreview";

const state = {
  familyName: "MyIcons",
  className: "MyIcons",
  classTouched: false,
  fontPackage: "",
  axis: { min: 1, default: 1.25, max: 2 },
  icons: [],
  selectedId: null,
  armed: null,
  point: null,
  weight: WEIGHT_DEFAULT,
  weightEntry: null,
  fontError: "",
};

let seq = 1;
let fontToken = 0;
let loadedFace = null;
let fontTimer = 0;

const $ = (selector) => document.querySelector(selector);

function setStatus(message, isError = false) {
  const node = $("#status");
  node.textContent = message;
  node.classList.toggle("error", isError);
}

function selectedIcon() {
  return state.icons.find((icon) => icon.id === state.selectedId) || null;
}

function nextCodepoint() {
  const used = new Set(state.icons.map((icon) => icon.codepoint));
  let code = START_CODEPOINT;
  while (used.has(code)) code += 1;
  if (code > 0xf8ff) throw new Error("No free Unicode code points left in the Private Use Area");
  return code;
}

function uniqueName(base) {
  const names = new Set(state.icons.map((icon) => icon.name));
  if (!names.has(base)) return base;
  let n = 2;
  while (names.has(`${base}_${n}`)) n += 1;
  return `${base}_${n}`;
}

function nameFromFile(fileName) {
  const base = String(fileName || "")
    .split(/[/\\]/)
    .pop()
    .replace(/\.svg$/i, "")
    .trim();
  return base || "icon";
}

function sameWeight(a, b) {
  return Math.abs(Number(a) - Number(b)) < 0.0005;
}

function slots(icon) {
  const anchors = [
    { key: "min", weight: state.axis.min, custom: false },
    { key: "mid", weight: state.axis.default, custom: false },
    { key: "max", weight: state.axis.max, custom: false },
  ];
  const custom = (icon?.custom || []).map((slot) => ({ key: slot.key, weight: slot.weight, custom: true }));
  return [...anchors, ...custom].sort((a, b) => a.weight - b.weight || Number(a.custom) - Number(b.custom));
}

function axisBounds() {
  let min = state.axis.min;
  let max = state.axis.max;
  for (const icon of state.icons) {
    for (const slot of icon.custom || []) {
      if (slot.weight < min) min = slot.weight;
      if (slot.weight > max) max = slot.weight;
    }
  }
  return { min: round3(min), default: state.axis.default, max: round3(max) };
}

function glyph(icon) {
  const key = `${state.axis.min}|${state.axis.default}|${state.axis.max}|${slots(icon)
    .map((slot) => `${slot.key}:${slot.weight}:${icon.masters[slot.key]?.svg?.length || 0}`)
    .join(",")}`;
  if (icon.glyphKey !== key) {
    icon.glyph = prepareIcon(icon.masters, state.axis, icon.custom || []);
    icon.glyphKey = key;
  }
  return icon.glyph;
}

function thumb(icon) {
  const drawn = glyph(icon);
  const vb = drawn.viewBox;
  const pad = Math.max(vb.w, vb.h) * 0.08;
  const d = contoursToPath(drawn.at(state.axis.default));
  return `<svg viewBox="${vb.x - pad} ${vb.y - pad} ${vb.w + pad * 2} ${vb.h + pad * 2}" aria-hidden="true"><path d="${d}"></path></svg>`;
}

function putMaster(icon, slot, svg, fileName) {
  const geometry = parseSvg(svg);
  icon.masters[slot] = { svg, geometry, fileName: fileName || "" };
  if (slot === "min") {
    icon.svg = svg;
    icon.fileName = fileName || icon.fileName;
  }
  icon.glyphKey = "";
  return geometry;
}

function addSvg(svg, fileName, options = {}) {
  if (!options.forceNew && state.armed) {
    const icon = state.icons.find((item) => item.id === state.armed.iconId);
    const slot = state.armed.slot;
    if (icon?.masters && slot) {
      putMaster(icon, slot, svg, fileName);
      const weight = slots(icon).find((item) => item.key === slot)?.weight ?? state.axis.min;
      state.weight = weight;
      state.selectedId = icon.id;
      state.armed = null;
      icon.placed = "master";
      icon.placedWeight = weight;
      return icon;
    }
  }
  const geometry = parseSvg(svg);
  const icon = {
    id: seq,
    name: uniqueName(nameFromFile(fileName)),
    codepoint: nextCodepoint(),
    fileName: fileName || "",
    svg,
    masters: {
      min: { svg, geometry, fileName: fileName || "" },
      mid: null,
      max: null,
    },
    custom: [],
    glyphKey: "",
    placed: "new",
    placedWeight: state.axis.min,
  };
  seq += 1;
  state.icons.push(icon);
  state.selectedId = icon.id;
  state.weight = state.axis.min;
  return icon;
}

function fontIcons() {
  return state.icons.map((icon) => {
    const drawn = glyph(icon);
    return {
      name: icon.name,
      codepoint: icon.codepoint,
      viewBox: drawn.viewBox,
      contoursAt: (weight) => drawn.at(weight),
      masterWeights: slots(icon).filter((slot) => icon.masters[slot.key]).map((slot) => slot.weight),
    };
  });
}

function validate() {
  const problems = [];
  if (!state.icons.length) problems.push("No icons.");
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(state.className)) problems.push("The Dart class name is not valid.");
  const names = uniqueDartNames(state.icons);
  if (new Set(names).size !== names.length) problems.push("Icon names collided after they were cleaned up.");
  if (!(state.axis.min > 0 && state.axis.min < state.axis.default && state.axis.default < state.axis.max)) {
    problems.push("Regular weight must be strictly between the minimum and the maximum.");
  }
  const codes = new Set();
  for (const icon of state.icons) {
    if (!validCodepoint(icon.codepoint)) problems.push(`"${icon.name}": invalid Unicode.`);
    if (codes.has(icon.codepoint)) problems.push(`Unicode ${hex(icon.codepoint)} is used more than once.`);
    codes.add(icon.codepoint);
  }
  return problems;
}

function validCodepoint(value) {
  return Number.isInteger(value) && ((value >= 0x21 && value <= 0xd7ff) || (value >= 0xe000 && value <= 0xfffd));
}

function hex(value) {
  return `0x${value.toString(16).toUpperCase()}`;
}

function round3(value) {
  return Math.round(Number(value) * 1000) / 1000;
}

function clampWeight(value) {
  const n = Number(value);
  const bounds = axisBounds();
  if (!Number.isFinite(n)) return bounds.default;
  return round3(Math.min(bounds.max, Math.max(bounds.min, n)));
}

function snapWeight(value) {
  const weight = clampWeight(value);
  const bounds = axisBounds();
  const span = bounds.max - bounds.min;
  const threshold = Math.max(span * 0.045, 0.02);
  const icon = selectedIcon();
  const stops = icon ? slots(icon).map((slot) => slot.weight) : [bounds.min, bounds.default, bounds.max];
  let nearest = null;
  let nearestDistance = threshold;
  for (const stop of stops) {
    const distance = Math.abs(weight - stop);
    if (distance < nearestDistance) {
      nearest = stop;
      nearestDistance = distance;
    }
  }
  return nearest ?? weight;
}

function syncAxisInputs() {
  $("#axis-min").value = formatAxis(state.axis.min);
  $("#axis-default").value = formatAxis(state.axis.default);
  $("#axis-max").value = formatAxis(state.axis.max);
}

function renderList() {
  const list = $("#icon-list");
  list.replaceChildren();
  if (!state.icons.length) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "Nothing here yet.";
    list.append(empty);
    return;
  }
  for (const icon of state.icons) {
    const item = document.createElement("li");
    if (icon.id === state.selectedId) item.className = "selected";
    item.innerHTML = thumb(icon);
    const meta = document.createElement("div");
    meta.className = "meta";
    const title = document.createElement("span");
    title.textContent = icon.name;
    const code = document.createElement("small");
    const filled = slots(icon).filter((slot) => icon.masters[slot.key]).map((slot) => formatAxis(slot.weight));
    const generated = filled.length === 1 && icon.masters.min?.geometry.hasStroke && !icon.masters.min.geometry.hasFill;
    code.textContent = `${hex(icon.codepoint)} · ${generated ? "stroke" : filled.join(", ")}`;
    meta.append(title, code);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Delete";
    remove.addEventListener("click", (event) => {
      event.stopPropagation();
      removeIcon(icon.id);
    });
    item.append(meta, remove);
    item.addEventListener("click", () => {
      if (state.selectedId !== icon.id) {
        state.armed = null;
        state.point = null;
        state.weightEntry = null;
      }
      state.selectedId = icon.id;
      renderList();
      renderDetail();
      renderSamples();
    });
    list.append(item);
  }
}

function removeIcon(id) {
  state.icons = state.icons.filter((icon) => icon.id !== id);
  if (state.selectedId === id) state.selectedId = state.icons[0]?.id ?? null;
  if (state.armed?.iconId === id) state.armed = null;
  renderList();
  renderDetail();
  scheduleFont();
  remember();
  setStatus("Icon removed.");
}

function renderDetail() {
  const root = $("#detail");
  root.replaceChildren();
  const icon = selectedIcon();
  if (!icon) {
    const empty = document.createElement("div");
    empty.className = "import-empty";
    const text = document.createElement("p");
    text.textContent = "Drop an SVG, a TTF, or config.json";
    const choose = document.createElement("button");
    choose.type = "button";
    choose.textContent = "Choose files";
    choose.addEventListener("click", () => $("#file-input").click());
    empty.append(text, choose);
    root.append(empty);
    return;
  }

  const nameLabel = document.createElement("label");
  nameLabel.textContent = "Name";
  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.value = icon.name;
  nameInput.addEventListener("input", () => {
    icon.name = nameInput.value;
    renderList();
  });
  nameInput.addEventListener("change", () => remember());
  nameLabel.append(nameInput);

  const codeLabel = document.createElement("label");
  codeLabel.textContent = "Unicode";
  const codeInput = document.createElement("input");
  codeInput.type = "text";
  codeInput.value = hex(icon.codepoint);
  codeInput.addEventListener("change", () => {
    const parsed = parseCodepoint(codeInput.value);
    if (!validCodepoint(parsed)) {
      codeInput.value = hex(icon.codepoint);
      setStatus("Unicode must be from 0x21 to 0xFFFD, with no surrogates.", true);
      return;
    }
    icon.codepoint = parsed;
    codeInput.value = hex(parsed);
    renderList();
    scheduleFont();
    remember();
  });
  codeLabel.append(codeInput);

  const fields = document.createElement("div");
  fields.className = "bar";
  fields.style.border = "0";
  fields.style.padding = "0";
  fields.style.margin = "0";
  fields.append(nameLabel, codeLabel);

  const warnings = document.createElement("ul");
  warnings.className = "warn";
  for (const slot of slots(icon)) {
    const master = icon.masters[slot.key];
    if (!master) continue;
    for (const warning of master.geometry.warnings) {
      const item = document.createElement("li");
      item.textContent = `${formatAxis(slot.weight)}: ${warning}`;
      warnings.append(item);
    }
  }
  for (const note of glyph(icon).notes) {
    const item = document.createElement("li");
    item.textContent = note;
    warnings.append(item);
  }

  const grid = document.createElement("div");
  grid.className = "grid-wrap";
  grid.id = "glyph-grid";
  const metrics = document.createElement("p");
  metrics.className = "metrics";
  metrics.id = "glyph-metrics";
  const tools = document.createElement("div");
  tools.className = "point-tools";
  const deletePoint = document.createElement("button");
  deletePoint.type = "button";
  deletePoint.id = "delete-point";
  deletePoint.textContent = "Delete point";
  deletePoint.disabled = true;
  deletePoint.addEventListener("click", () => deleteSelectedPoint());
  const pointNote = document.createElement("span");
  pointNote.id = "point-note";
  pointNote.className = "ident";
  tools.append(deletePoint, pointNote);

  const variants = document.createElement("div");
  variants.className = "variants";
  const variantLabel = document.createElement("span");
  variantLabel.textContent = "Weight";
  const ticks = document.createElement("div");
  ticks.className = "ticks";
  for (const slot of slots(icon)) {
    const button = document.createElement("button");
    button.type = "button";
    const filled = Boolean(icon.masters[slot.key]);
    const armed = state.armed?.iconId === icon.id && state.armed?.slot === slot.key;
    button.className = [filled ? "filled" : "empty", armed ? "armed" : ""].filter(Boolean).join(" ");
    button.textContent = filled ? formatAxis(slot.weight) : `${formatAxis(slot.weight)} · empty`;
    button.addEventListener("click", () => {
      const same = state.armed?.iconId === icon.id && state.armed?.slot === slot.key;
      state.weightEntry = null;
      state.weight = slot.weight;
      state.armed = same ? null : { iconId: icon.id, slot: slot.key };
      renderDetail();
      renderSamples();
      setStatus("");
    });
    ticks.append(button);
  }
  if (state.weightEntry === icon.id) {
    const entry = document.createElement("input");
    entry.type = "number";
    entry.id = "weight-entry";
    entry.className = "axis";
    entry.step = "0.01";
    entry.min = "0.05";
    entry.placeholder = "1.5";
    entry.setAttribute("aria-label", "New weight");
    entry.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        cancelWeightEntry();
      }
      if (event.key === "Enter") {
        event.preventDefault();
        commitWeightEntry(icon, entry.value);
      }
    });
    entry.addEventListener("blur", () => commitWeightEntry(icon, entry.value));
    ticks.append(entry);
  } else {
    const add = document.createElement("button");
    add.type = "button";
    add.textContent = "Add";
    add.addEventListener("click", () => {
      state.weightEntry = icon.id;
      renderDetail();
      $("#weight-entry")?.focus();
    });
    ticks.append(add);
  }
  variants.append(variantLabel, ticks);
  const hint = document.createElement("p");
  hint.className = "ident";
  const armedSlot = slots(icon).find((slot) => state.armed?.iconId === icon.id && state.armed?.slot === slot.key);
  if (armedSlot && (armedSlot.custom || (armedSlot.key !== "min" && icon.masters[armedSlot.key]))) {
    const clear = document.createElement("button");
    clear.type = "button";
    clear.textContent = `Remove ${formatAxis(armedSlot.weight)}`;
    clear.addEventListener("click", () => {
      const label = formatAxis(armedSlot.weight);
      if (armedSlot.custom) {
        icon.custom = (icon.custom || []).filter((slot) => slot.key !== armedSlot.key);
        delete icon.masters[armedSlot.key];
      } else icon.masters[armedSlot.key] = null;
      icon.glyphKey = "";
      state.armed = null;
      state.point = null;
      state.weight = clampWeight(state.weight);
      const bounds = axisBounds();
      renderList();
      renderDetail();
      scheduleFont();
      remember();
      setStatus(`Weight ${label} removed. wght axis: ${formatAxis(bounds.min)} … ${formatAxis(bounds.max)}.`);
    });
    hint.append(clear, " ");
  }
  hint.append(variantHint(icon, armedSlot));

  const weight = document.createElement("div");
  weight.className = "weight";
  const weightLabel = document.createElement("label");
  weightLabel.textContent = "Preview";
  const bounds = axisBounds();
  const slider = document.createElement("input");
  slider.type = "range";
  slider.min = String(bounds.min);
  slider.max = String(bounds.max);
  slider.step = "0.01";
  slider.value = String(state.weight);
  const number = document.createElement("input");
  number.type = "number";
  number.min = String(bounds.min);
  number.max = String(bounds.max);
  number.step = "0.01";
  number.value = formatAxis(state.weight);
  const applyWeight = (value) => {
    state.weight = clampWeight(value);
    slider.value = String(state.weight);
    number.value = formatAxis(state.weight);
    updateGeometry();
    renderSamples();
  };
  slider.addEventListener("input", () => applyWeight(snapWeight(slider.value)));
  number.addEventListener("change", () => applyWeight(number.value));
  weightLabel.append(slider);
  weight.append(weightLabel, number);

  root.append(fields, warnings, variants, hint, grid, tools, metrics, weight);
  updateGeometry();
}

function variantHint(icon, armedSlot) {
  if (armedSlot) {
    const verb = icon.masters[armedSlot.key] ? "replaces" : "fills";
    return `The next SVG ${verb} weight ${formatAxis(armedSlot.weight)}. Drop a file on the grid or paste with ⌘V. Click again to clear the selection.`;
  }
  const all = slots(icon);
  const filled = all.filter((slot) => icon.masters[slot.key]);
  const centerline = filled.length === 1 && isCenterline(icon.masters[filled[0].key].geometry);
  if (centerline) return "This is one stroke for every weight. Move a point on the selected weight and only that weight changes.";
  if (filled.length < all.length) return "Pick an empty weight, then move a point or paste an SVG.";
  return "Every weight is filled. Select one to replace it.";
}

function parseWeightInput(text) {
  const value = round3(Number(String(text).trim().replace(",", ".")));
  return Number.isFinite(value) ? value : null;
}

let weightEntryLock = false;

function cancelWeightEntry() {
  state.weightEntry = null;
  renderDetail();
}

function commitWeightEntry(icon, raw) {
  if (weightEntryLock) return;
  const text = String(raw ?? "").trim();
  if (!text) {
    cancelWeightEntry();
    return;
  }
  const value = parseWeightInput(text);
  if (!(value > 0)) {
    setStatus("Weight must be greater than zero.", true);
    return;
  }
  if (slots(icon).some((slot) => sameWeight(slot.weight, value))) {
    if (state.weightEntry !== icon.id) return;
    setStatus(`Weight ${formatAxis(value)} is already on this icon.`, true);
    return;
  }
  weightEntryLock = true;
  const key = `w${Math.round(value * 1000)}`;
  icon.custom = icon.custom || [];
  icon.custom.push({ key, weight: value });
  icon.masters[key] = null;
  icon.glyphKey = "";
  state.weightEntry = null;
  state.weight = value;
  state.armed = { iconId: icon.id, slot: key };
  state.point = null;
  const bounds = axisBounds();
  const expanded = value < state.axis.min - 0.0005 || value > state.axis.max + 0.0005;
  remember();
  renderList();
  renderDetail();
  scheduleFont();
  weightEntryLock = false;
  setStatus(
    expanded
      ? `Weight ${formatAxis(value)} added. The wght axis is now ${formatAxis(bounds.min)} … ${formatAxis(bounds.max)}.`
      : `Weight ${formatAxis(value)} added. It is empty: paste an SVG or move a point.`,
  );
}

function parseCodepoint(text) {
  const raw = text.trim().toLowerCase();
  if (!raw) return null;
  return raw.startsWith("0x") ? Number.parseInt(raw.slice(2), 16) : Number.parseInt(raw, 10);
}

function updateGeometry() {
  const icon = selectedIcon();
  const grid = $("#glyph-grid");
  const metrics = $("#glyph-metrics");
  if (!icon || !grid || !metrics) return;
  const drawn = glyph(icon);
  const slotKey = editSlot(icon);
  if (state.point && (state.point.iconId !== icon.id || state.point.slot !== slotKey)) state.point = null;
  const model = editableModel(icon, slotKey);
  const slot = slots(icon).find((item) => item.key === slotKey) || slots(icon)[0];
  const editing = model?.kind === "fill"
    ? model.contours.map((contour) => contour.display)
    : model
      ? fitContours(contoursAtWeight(icon.masters[slotKey].geometry, slot.weight), icon.masters[slotKey].geometry.viewBox, model.base)
      : drawn.at(state.weight);
  const blend = model && Math.abs(slot.weight - state.weight) > 0.02 ? drawn.at(state.weight) : null;
  const bounds = contourBounds(editing);
  drawGrid(grid, drawn.viewBox, editing, bounds, model, blend);
  metrics.textContent = "";
  const note = $("#point-note");
  const button = $("#delete-point");
  if (button) button.disabled = !state.point;
  if (note) note.textContent = blend ? "The outline follows the weight on the slider." : "";
}

function editSlot(icon) {
  if (state.armed?.iconId === icon.id) return state.armed.slot;
  const filled = slots(icon).filter((slot) => icon.masters[slot.key]);
  if (!filled.length) return "min";
  return filled.reduce((best, slot) =>
    Math.abs(slot.weight - state.weight) < Math.abs(best.weight - state.weight) ? slot : best,
  ).key;
}

function isCenterline(geometry) {
  return Boolean(geometry?.hasStroke && !geometry.hasFill);
}

function cloneContour(points) {
  return points.map((point) => ({ x: point.x, y: point.y, on: true }));
}

function outlineAt(icon, slotKey) {
  const slot = slots(icon).find((item) => item.key === slotKey) || slots(icon)[0];
  const drawn = glyph(icon);
  return {
    viewBox: { ...drawn.viewBox },
    contours: drawn.at(slot.weight).filter((points) => points.length >= 3).map(cloneContour),
  };
}

function installFill(icon, slotKey, viewBox, contours) {
  const geometry = {
    viewBox: { ...viewBox },
    shapes: [{ kind: "fill", contours: contours.map(cloneContour) }],
    warnings: [],
    hasStroke: false,
    hasFill: true,
    strokeWidths: [],
  };
  const svg = contoursToSvg(geometry.viewBox, geometry.shapes[0].contours);
  icon.masters[slotKey] = { svg, geometry, fileName: "" };
  if (slotKey === "min") icon.svg = svg;
  icon.glyphKey = "";
}

function separateThickness(icon, slotKey) {
  if (icon.masters[slotKey]) return false;
  const drawn = glyph(icon);
  const keys = slots(icon).filter((slot) => !icon.masters[slot.key]).map((slot) => slot.key);
  const filled = slots(icon).filter((slot) => icon.masters[slot.key]);
  if (filled.length === 1 && isCenterline(icon.masters[filled[0].key].geometry)) keys.push(filled[0].key);
  const snaps = keys
    .map((key) => {
      const slot = slots(icon).find((item) => item.key === key);
      return {
        key,
        viewBox: { ...drawn.viewBox },
        contours: drawn.at(slot.weight).filter((points) => points.length >= 3).map(cloneContour),
      };
    })
    .filter((snap) => snap.contours.length);
  if (!snaps.some((snap) => snap.key === slotKey)) return false;
  for (const snap of snaps) installFill(icon, snap.key, snap.viewBox, snap.contours);
  return true;
}

function provisionalModel(icon, slotKey) {
  const outline = outlineAt(icon, slotKey);
  if (!outline.contours.length) return null;
  const contours = outline.contours.map((points) => ({ points, closed: true, display: points }));
  return {
    kind: "fill",
    provisional: true,
    iconId: icon.id,
    slot: slotKey,
    from: outline.viewBox,
    base: outline.viewBox,
    contours,
  };
}

function mapBox(point, from, to) {
  return {
    x: to.x + ((point.x - from.x) / from.w) * to.w,
    y: to.y + ((point.y - from.y) / from.h) * to.h,
    on: true,
  };
}

function unmapBox(point, from, to) {
  return {
    x: from.x + ((point.x - to.x) / to.w) * from.w,
    y: from.y + ((point.y - to.y) / to.h) * from.h,
    on: true,
  };
}

function editableModel(icon, slotKey) {
  const geometry = icon.masters[slotKey]?.geometry;
  if (!geometry) return provisionalModel(icon, slotKey);
  const base = glyph(icon).viewBox;
  const from = geometry.viewBox;
  const fills = geometry.shapes.filter((shape) => shape.kind === "fill" && shape.contours?.length);
  const contours = [];
  if (fills.length) {
    for (const shape of fills) {
      for (const points of shape.contours) {
        if (points.length < 3) continue;
        contours.push({ points, closed: true, display: points.map((point) => mapBox(point, from, base)) });
      }
    }
  } else {
    for (const shape of geometry.shapes) {
      if (shape.kind !== "stroke") continue;
      for (const subpath of shape.subpaths) {
        if (subpath.points.length < 2) continue;
        contours.push({
          points: subpath.points,
          closed: Boolean(subpath.closed),
          display: subpath.points.map((point) => mapBox(point, from, base)),
        });
      }
    }
  }
  if (!contours.length) return null;
  return { kind: fills.length ? "fill" : "stroke", iconId: icon.id, slot: slotKey, from, base, contours };
}

function syncMasterSvg(icon, slotKey) {
  const master = icon.masters[slotKey];
  if (!master) return;
  const viewBox = master.geometry.viewBox;
  const parts = [];
  for (const shape of master.geometry.shapes) {
    if (shape.kind === "fill") {
      parts.push(`<path fill="black" d="${contoursToPath(shape.contours)}"/>`);
      continue;
    }
    for (const subpath of shape.subpaths) {
      const body = subpath.points
        .map((point, index) => `${index === 0 ? "M" : "L"}${point.x.toFixed(3)} ${point.y.toFixed(3)}`)
        .join("");
      parts.push(
        `<path fill="none" stroke="black" stroke-width="${shape.width}" stroke-linecap="${shape.cap}" stroke-linejoin="${shape.join}" d="${body}${subpath.closed ? "Z" : ""}"/>`,
      );
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}">${parts.join("")}</svg>`;
  master.svg = svg;
  if (slotKey === "min") icon.svg = svg;
  icon.glyphKey = "";
}

function deleteSelectedPoint() {
  const icon = selectedIcon();
  if (!icon || state.point?.iconId !== icon.id) return;
  const current = editableModel(icon, state.point.slot);
  const currentContour = current?.contours[state.point.contour];
  const minimum = currentContour?.closed ? 3 : 2;
  if (!currentContour || currentContour.points.length <= minimum) {
    setStatus(currentContour?.closed ? "A closed contour needs at least three points." : "A stroke needs at least two points.", true);
    return;
  }
  const separated = separateThickness(icon, state.point.slot);
  const model = editableModel(icon, state.point.slot);
  const contour = model?.contours[state.point.contour];
  if (!contour || !icon.masters[model.slot]) return;
  contour.points.splice(state.point.index, 1);
  state.point = null;
  icon.glyphKey = "";
  syncMasterSvg(icon, model.slot);
  remember();
  renderList();
  scheduleFont();
  if (separated) renderDetail();
  else updateGeometry();
  setStatus("Point removed.");
}

let pointDrag = null;
let pointDeselectTimer = 0;

function clientToSvg(svg, event) {
  const point = svg.createSVGPoint();
  point.x = event.clientX;
  point.y = event.clientY;
  const matrix = svg.getScreenCTM();
  if (!matrix) return null;
  const mapped = point.matrixTransform(matrix.inverse());
  return { x: mapped.x, y: mapped.y };
}

function hitPoint(model, location, radius) {
  let best = null;
  let bestDistance = radius;
  model.contours.forEach((contour, contourIndex) => {
    contour.display.forEach((point, index) => {
      const distance = Math.hypot(point.x - location.x, point.y - location.y);
      if (distance <= bestDistance) {
        bestDistance = distance;
        best = { contour: contourIndex, index };
      }
    });
  });
  return best;
}

function hitEdge(model, location, radius) {
  let best = null;
  let bestDistance = radius;
  model.contours.forEach((contour, contourIndex) => {
    const count = contour.display.length;
    const last = contour.closed ? count : count - 1;
    for (let index = 0; index < last; index += 1) {
      const start = contour.display[index];
      const end = contour.display[(index + 1) % count];
      const placed = pointOnSegment(location, start, end);
      if (placed.distance <= bestDistance) {
        bestDistance = placed.distance;
        best = { contour: contourIndex, index, point: placed.point };
      }
    }
  });
  return best;
}

function pointOnSegment(location, start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = dx * dx + dy * dy;
  if (length === 0) {
    return { distance: Math.hypot(location.x - start.x, location.y - start.y), point: { x: start.x, y: start.y } };
  }
  const t = Math.max(0, Math.min(1, ((location.x - start.x) * dx + (location.y - start.y) * dy) / length));
  const point = { x: start.x + dx * t, y: start.y + dy * t };
  return { distance: Math.hypot(location.x - point.x, location.y - point.y), point };
}

function moveDraggedPoint(event) {
  if (!pointDrag) return;
  const icon = state.icons.find((item) => item.id === pointDrag.iconId);
  const svg = document.querySelector("#glyph-grid svg");
  if (!icon || !svg) return;
  if (separateThickness(icon, pointDrag.slot)) pointDrag.separated = true;
  const model = editableModel(icon, pointDrag.slot);
  const contour = model?.contours[pointDrag.contour];
  const location = clientToSvg(svg, event);
  if (!contour || !location) return;
  const master = unmapBox(location, model.from, model.base);
  contour.points[pointDrag.index].x = master.x;
  contour.points[pointDrag.index].y = master.y;
  pointDrag.changed = true;
  icon.glyphKey = "";
  updateGeometry();
}

function endPointDrag() {
  window.removeEventListener("pointermove", moveDraggedPoint);
  window.removeEventListener("pointerup", endPointDrag);
  const changed = pointDrag?.changed;
  const separated = pointDrag?.separated;
  const icon = state.icons.find((item) => item.id === pointDrag?.iconId);
  const slot = pointDrag?.slot;
  pointDrag = null;
  if (!changed || !icon || !slot) return;
  syncMasterSvg(icon, slot);
  remember();
  renderList();
  scheduleFont();
  if (separated) renderDetail();
  else updateGeometry();
}

function drawGrid(host, viewBox, contours, bounds, model = null, blend = null) {
  const pad = Math.max(viewBox.w, viewBox.h) * 0.22;
  const extraLeft = bounds ? Math.max(0, viewBox.x - bounds.minX) : 0;
  const extraRight = bounds ? Math.max(0, bounds.maxX - (viewBox.x + viewBox.w)) : 0;
  const extraTop = bounds ? Math.max(0, viewBox.y - bounds.minY) : 0;
  const extraBottom = bounds ? Math.max(0, bounds.maxY - (viewBox.y + viewBox.h)) : 0;
  const margin = Math.max(pad, extraLeft, extraRight, extraTop, extraBottom) + viewBox.w * 0.04;
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", `${viewBox.x - margin} ${viewBox.y - margin} ${viewBox.w + margin * 2} ${viewBox.h + margin * 2}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Em grid and glyph");

  const frame = document.createElementNS(SVG_NS, "rect");
  frame.setAttribute("x", viewBox.x);
  frame.setAttribute("y", viewBox.y);
  frame.setAttribute("width", viewBox.w);
  frame.setAttribute("height", viewBox.h);
  frame.setAttribute("fill", "#1c2038");
  svg.append(frame);

  const step = viewBox.w <= 40 ? 1 : viewBox.w <= 80 ? 2 : Math.ceil(viewBox.w / 24);
  const grid = document.createElementNS(SVG_NS, "g");
  grid.setAttribute("stroke", "rgba(255,255,255,0.08)");
  grid.setAttribute("stroke-width", String(viewBox.w / 400));
  for (let x = 0; x <= viewBox.w + 0.01; x += step) {
    const line = document.createElementNS(SVG_NS, "line");
    line.setAttribute("x1", viewBox.x + x);
    line.setAttribute("x2", viewBox.x + x);
    line.setAttribute("y1", viewBox.y);
    line.setAttribute("y2", viewBox.y + viewBox.h);
    grid.append(line);
  }
  for (let y = 0; y <= viewBox.h + 0.01; y += step) {
    const line = document.createElementNS(SVG_NS, "line");
    line.setAttribute("y1", viewBox.y + y);
    line.setAttribute("y2", viewBox.y + y);
    line.setAttribute("x1", viewBox.x);
    line.setAttribute("x2", viewBox.x + viewBox.w);
    grid.append(line);
  }
  svg.append(grid);

  const cross = document.createElementNS(SVG_NS, "path");
  const cx = viewBox.x + viewBox.w / 2;
  const cy = viewBox.y + viewBox.h / 2;
  cross.setAttribute("d", `M${cx} ${viewBox.y}V${viewBox.y + viewBox.h}M${viewBox.x} ${cy}H${viewBox.x + viewBox.w}`);
  cross.setAttribute("fill", "none");
  cross.setAttribute("stroke", "#9aeff8");
  cross.setAttribute("stroke-width", String(viewBox.w / 280));
  cross.setAttribute("stroke-dasharray", String(viewBox.w / 40));
  svg.append(cross);

  const baselineY = viewBox.y + (viewBox.h * ASCENT) / UPM;
  const baseline = document.createElementNS(SVG_NS, "line");
  baseline.setAttribute("x1", viewBox.x - margin * 0.35);
  baseline.setAttribute("x2", viewBox.x + viewBox.w + margin * 0.15);
  baseline.setAttribute("y1", baselineY);
  baseline.setAttribute("y2", baselineY);
  baseline.setAttribute("stroke", "#f4c6e6");
  baseline.setAttribute("stroke-width", String(viewBox.w / 180));
  svg.append(baseline);

  const edge = document.createElementNS(SVG_NS, "rect");
  edge.setAttribute("x", viewBox.x);
  edge.setAttribute("y", viewBox.y);
  edge.setAttribute("width", viewBox.w);
  edge.setAttribute("height", viewBox.h);
  edge.setAttribute("fill", "none");
  edge.setAttribute("stroke", "rgba(244,246,251,0.72)");
  edge.setAttribute("stroke-width", String(viewBox.w / 200));
  svg.append(edge);

  if (bounds) {
    const box = document.createElementNS(SVG_NS, "rect");
    box.setAttribute("x", bounds.minX);
    box.setAttribute("y", bounds.minY);
    box.setAttribute("width", Math.max(0, bounds.maxX - bounds.minX));
    box.setAttribute("height", Math.max(0, bounds.maxY - bounds.minY));
    box.setAttribute("fill", "none");
    box.setAttribute("stroke", "#b7c0d6");
    box.setAttribute("stroke-dasharray", String(viewBox.w / 50));
    box.setAttribute("stroke-width", String(viewBox.w / 350));
    svg.append(box);
  }

  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", contoursToPath(contours));
  path.setAttribute("fill", "#f4f6fb");
  path.setAttribute("fill-rule", "nonzero");
  svg.append(path);

  if (blend) {
    const ghost = document.createElementNS(SVG_NS, "path");
    ghost.setAttribute("d", contoursToPath(blend));
    ghost.setAttribute("fill", "none");
    ghost.setAttribute("stroke", "#cbbaf8");
    ghost.setAttribute("stroke-width", String(viewBox.w / 70));
    ghost.setAttribute("opacity", "0.7");
    svg.append(ghost);
  }

  if (model) {
    const radius = viewBox.w * 0.012;
    model.contours.forEach((contour, contourIndex) => {
      contour.display.forEach((point, index) => {
        const handle = document.createElementNS(SVG_NS, "circle");
        const selected = state.point?.iconId === model.iconId
          && state.point.slot === model.slot
          && state.point.contour === contourIndex
          && state.point.index === index;
        handle.setAttribute("cx", String(point.x));
        handle.setAttribute("cy", String(point.y));
        handle.setAttribute("r", String(selected ? radius * 1.45 : radius));
        handle.setAttribute("fill", selected ? "#cbbaf8" : "#141628");
        handle.setAttribute("stroke", "#cbbaf8");
        handle.setAttribute("stroke-width", String(viewBox.w / 260));
        svg.append(handle);
      });
    });
    svg.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      const location = clientToSvg(svg, event);
      if (!location) return;
      const pointHit = hitPoint(model, location, viewBox.w * 0.06);
      if (!pointHit) {
        window.clearTimeout(pointDeselectTimer);
        pointDeselectTimer = window.setTimeout(() => {
          if (pointDrag) return;
          state.point = null;
          updateGeometry();
        }, 450);
        return;
      }
      event.preventDefault();
      window.clearTimeout(pointDeselectTimer);
      state.point = { iconId: model.iconId, slot: model.slot, contour: pointHit.contour, index: pointHit.index };
      pointDrag = { ...state.point, changed: false };
      window.addEventListener("pointermove", moveDraggedPoint);
      window.addEventListener("pointerup", endPointDrag);
      updateGeometry();
    });
    svg.addEventListener("dblclick", (event) => {
      const location = clientToSvg(svg, event);
      if (!location) return;
      if (hitPoint(model, location, viewBox.w * 0.06)) return;
      const edge = hitEdge(model, location, viewBox.w * 0.07);
      if (!edge) return;
      event.preventDefault();
      window.clearTimeout(pointDeselectTimer);
      const icon = state.icons.find((item) => item.id === model.iconId);
      if (!icon) return;
      const separated = separateThickness(icon, model.slot);
      const live = editableModel(icon, model.slot);
      const contour = live?.contours[edge.contour];
      if (!contour || !icon.masters[live.slot]) return;
      contour.points.splice(edge.index + 1, 0, unmapBox(edge.point, live.from, live.base));
      state.point = { iconId: model.iconId, slot: model.slot, contour: edge.contour, index: edge.index + 1 };
      syncMasterSvg(icon, model.slot);
      remember();
      renderList();
      scheduleFont();
      if (separated) renderDetail();
      else updateGeometry();
      setStatus("Point added.");
    });
  }

  const label = document.createElementNS(SVG_NS, "text");
  label.setAttribute("text-anchor", "end");
  label.setAttribute("x", viewBox.x - viewBox.w * 0.03);
  label.setAttribute("y", baselineY - viewBox.w * 0.015);
  label.setAttribute("fill", "#f4c6e6");
  label.setAttribute("font-size", String(viewBox.w * 0.055));
  label.textContent = "baseline";
  svg.append(label);

  host.replaceChildren(svg);
}

function renderSamples() {
  const row = $("#sample-row");
  const note = $("#sample-note");
  row.replaceChildren();
  const icon = selectedIcon();
  if (!icon || state.fontError || !loadedFace) {
    note.textContent = state.fontError || "The font shows up here after you add an icon.";
    return;
  }
  const bounds = axisBounds();
  const stops = [bounds.min, bounds.default, bounds.max, state.weight, ...slots(icon).map((slot) => slot.weight)];
  const unique = [...new Set(stops)];
  for (const weight of unique) {
    const sample = document.createElement("div");
    sample.className = "sample";
    const box = document.createElement("div");
    box.className = "em-box";
    const glyph = document.createElement("span");
    glyph.textContent = String.fromCodePoint(icon.codepoint);
    glyph.style.fontVariationSettings = `"wght" ${weight}`;
    box.append(glyph);
    const caption = document.createElement("span");
    caption.textContent = `wght ${formatAxis(weight)}`;
    sample.append(box, caption);
    row.append(sample);
  }
  note.textContent = "";
}

function scheduleFont() {
  window.clearTimeout(fontTimer);
  fontTimer = window.setTimeout(() => {
    refreshFont().catch((error) => {
      state.fontError = error.message || "Could not build the font";
      setStatus(state.fontError, true);
      renderSamples();
    });
  }, 80);
}

async function refreshFont() {
  const token = ++fontToken;
  if (!state.icons.length) {
    if (loadedFace) document.fonts.delete(loadedFace);
    loadedFace = null;
    state.fontError = "";
    renderSamples();
    return;
  }
  const bytes = buildVariableFont({ familyName: state.familyName, icons: fontIcons(), axis: axisBounds() });
  if (token !== fontToken) return;
  const face = new FontFace(PREVIEW_FAMILY, bytes);
  await face.load();
  if (token !== fontToken) return;
  if (loadedFace) document.fonts.delete(loadedFace);
  document.fonts.add(face);
  loadedFace = face;
  state.fontError = "";
  renderSamples();
}

function download(bytes, filename, type) {
  const blob = new Blob([bytes], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function exportZip() {
  const problems = validate();
  if (problems.length) {
    setStatus(problems.join(" "), true);
    return;
  }
  try {
    const icons = fontIcons();
    const font = buildVariableFont({ familyName: state.familyName, icons, axis: axisBounds() });
    const base = fileBase(state.familyName);
    const fontFile = `${base}.ttf`;
    const dartFile = snakeFile(state.className);
    const snapshot = {
      familyName: state.familyName,
      className: state.className,
      fontPackage: state.fontPackage,
      axis: state.axis,
      icons: state.icons,
    };
    const zip = zipStore([
      { name: fontFile, data: font },
      { name: dartFile, data: buildDart(snapshot) },
      { name: "config.json", data: JSON.stringify(buildConfig(snapshot), null, 2) },
    ]);
    download(zip, `${base}.zip`, "application/zip");
    setStatus("");
  } catch (error) {
    setStatus(error.message || "Could not build the archive", true);
  }
}

function cleanFamily(value) {
  const cleaned = value.replace(/[^\p{L}\p{N} _.-]+/gu, " ").replace(/\s+/g, " ").trim();
  return cleaned.slice(0, 64) || "MyIcons";
}

async function ingestText(text, fileName = "", options = {}) {
  const trimmed = text.trim();
  if (fileName.toLowerCase().endsWith(".json") || trimmed.startsWith("{")) {
    let data;
    try {
      data = JSON.parse(trimmed);
    } catch {
      data = null;
    }
    if (data && data.format === FORMAT) {
      loadConfig(data);
      return;
    }
    if (fileName.toLowerCase().endsWith(".json")) throw new Error("This JSON is not an icon set");
  }
  const svgs = extractSvgs(text);
  if (!svgs.length) throw new Error("The data has no SVG");
  const errors = [];
  let created = 0;
  let masters = 0;
  for (const svg of svgs) {
    try {
      const icon = addSvg(svg, fileName, options);
      if (icon.placed === "master") masters += 1;
      else created += 1;
    } catch (error) {
      errors.push(error.message);
    }
  }
  if (created || masters) {
    renderList();
    renderDetail();
    scheduleFont();
    remember();
  }
  if (errors.length && !created && !masters) throw new Error(errors.join(" "));
  const parts = [];
  if (created === 1) parts.push("New icon saved as weight 1.");
  else if (created) parts.push(`New icons: ${created}, each saved as weight 1.`);
  if (masters) parts.push("A weight variant was saved on the selected icon.");
  if (created) parts.push("Select 1.25 or 2 and paste a heavier SVG.");
  setStatus(errors.length ? `${parts.join(" ")} Skipped: ${errors.join(" ")}` : parts.join(" "), errors.length > 0);
}

function loadConfig(data) {
  if (state.icons.length && !window.confirm("Replace the current set with icons from config.json?")) return;
  const errors = [];
  state.icons = [];
  state.armed = null;
  for (const item of data.icons || []) {
    try {
      const minSvg = item.masters?.min || item.svg;
      if (!minSvg) throw new Error(`No SVG for "${item.name || "icon"}"`);
      const icon = addSvg(minSvg, item.fileName || item.name || "");
      if (item.name) icon.name = item.name;
      if (validCodepoint(item.codepoint)) icon.codepoint = item.codepoint;
      if (item.masters?.mid) putMaster(icon, "mid", item.masters.mid, "");
      if (item.masters?.max) putMaster(icon, "max", item.masters.max, "");
      for (const extra of item.masters?.custom || []) {
        const weight = round3(extra.weight);
        if (!(weight > 0) || slots(icon).some((slot) => sameWeight(slot.weight, weight))) continue;
        const key = `w${Math.round(weight * 1000)}`;
        icon.custom.push({ key, weight });
        if (extra.svg) putMaster(icon, key, extra.svg, "");
        else icon.masters[key] = null;
      }
    } catch (error) {
      errors.push(error.message);
    }
  }
  if (data.familyName) {
    state.familyName = cleanFamily(data.familyName);
    $("#family").value = state.familyName;
  }
  if (data.className) {
    state.className = toClassName(data.className);
    state.classTouched = true;
    $("#class-name").value = state.className;
  }
  if (typeof data.fontPackage === "string") {
    state.fontPackage = data.fontPackage.replace(/[^A-Za-z0-9_]/g, "").slice(0, 64);
    $("#font-package").value = state.fontPackage;
  }
  const axis = data.weightAxis;
  if (axis && axis.min > 0 && axis.min < axis.default && axis.default < axis.max) {
    state.axis = { min: round3(axis.min), default: round3(axis.default), max: round3(axis.max) };
    state.weight = state.axis.default;
    syncAxisInputs();
  }
  state.selectedId = state.icons[0]?.id ?? null;
  renderList();
  renderDetail();
  scheduleFont();
  const suffix = errors.length ? ` Skipped: ${errors.length}.` : "";
  setStatus(`Opened a set of ${state.icons.length} icons.${suffix}`, errors.length > 0);
  remember();
}

function contoursToSvg(viewBox, contours) {
  const path = contoursToPath(contours);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}"><path fill="#111" d="${path}"/></svg>`;
}

function mastersForEditor(glyph, axis) {
  const min = glyph.masters?.min;
  const mid = glyph.masters?.mid?.length ? glyph.masters.mid : glyph.contours;
  const max = glyph.masters?.max;
  if (!(axis.default > axis.min)) return { min: mid, mid: null, max };
  if (!(axis.default < axis.max)) return { min, mid: null, max: mid };
  return { min, mid, max };
}

function axisForEditor(axis) {
  const min = round3(axis.min);
  const max = round3(axis.max);
  let usual = round3(axis.default);
  let note = "";
  let preview = usual;
  if (!(min < usual && usual < max)) {
    const edge = usual <= min ? "the minimum" : "the maximum";
    preview = usual <= min ? min : max;
    usual = round3(min + (max - min) / 2);
    note = `In the font, the regular weight matches ${edge}. Ends ${formatAxis(min)} and ${formatAxis(max)} are kept; regular in the editor is ${formatAxis(usual)}.`;
  }
  return { axis: { min, default: usual, max }, note, preview };
}

function placeFontGlyph(glyph, source) {
  const svg = {};
  for (const key of ["min", "mid", "max"]) {
    if (source[key]?.length) svg[key] = contoursToSvg(glyph.viewBox, source[key]);
  }
  const primary = svg.min ? "min" : svg.mid ? "mid" : "max";
  const icon = addSvg(svg[primary], `${glyph.name}.svg`, { forceNew: true });
  if (primary !== "min") {
    icon.masters[primary] = icon.masters.min;
    icon.masters.min = null;
  }
  for (const key of ["min", "mid", "max"]) {
    if (key !== primary && svg[key]) putMaster(icon, key, svg[key], "");
  }
  if (validCodepoint(glyph.codepoint) && !state.icons.some((item) => item !== icon && item.codepoint === glyph.codepoint)) {
    icon.codepoint = glyph.codepoint;
  }
  return ["min", "mid", "max"].filter((key) => icon.masters[key]).length;
}

async function ingestFont(bytes, fileName = "") {
  const parsed = parseTtf(bytes);
  if (!parsed.glyphs.length) throw new Error("The font has no outlines that can be opened");
  if (state.icons.length && !window.confirm("Replace the current set with icons from the font?")) return;
  state.icons = [];
  state.armed = null;
  state.point = null;
  state.selectedId = null;
  state.familyName = cleanFamily(parsed.familyName);
  $("#family").value = state.familyName;
  if (!state.classTouched) {
    state.className = toClassName(state.familyName);
    $("#class-name").value = state.className;
  }
  const axis = parsed.axis;
  const useAxis = Boolean(axis && axis.min > 0 && axis.max > axis.min);
  const edited = useAxis ? axisForEditor(axis) : null;
  if (edited) {
    state.axis = edited.axis;
    state.weight = edited.preview;
    syncAxisInputs();
  }
  const errors = [];
  const variedNames = [];
  for (const glyph of parsed.glyphs) {
    try {
      const source = useAxis ? mastersForEditor(glyph, axis) : { min: glyph.contours, mid: null, max: null };
      const filled = placeFontGlyph(glyph, source);
      if (filled > 1) variedNames.push(glyph.name);
    } catch (error) {
      errors.push(error.message);
    }
  }
  const variedIcon = state.icons.find((icon) => variedNames.includes(icon.name));
  state.selectedId = variedIcon?.id ?? state.icons[0]?.id ?? null;
  state.weight = edited ? edited.preview : state.axis.min;
  renderList();
  renderDetail();
  scheduleFont();
  remember();
  const parts = [`Opened font "${state.familyName}": ${state.icons.length}.`];
  if (variedNames.length === 1) parts.push(`Weights saved on ${variedNames[0]}.`);
  else if (variedNames.length) parts.push(`Weights saved on ${variedNames.length} icons.`);
  else if (useAxis) parts.push("Glyphs have a single outline, with no separate weights.");
  if (edited?.note) parts.push(edited.note);
  else parts.push("This is a static font: the outline was saved as weight 1.");
  if (parsed.truncated) parts.push("Showing the first 500.");
  if (parsed.skipped) parts.push(`Empty and utility glyphs: ${parsed.skipped}.`);
  if (parsed.compoundWarning) parts.push("Composite glyphs assembled from point indexes were skipped.");
  if (parsed.compoundVariations) parts.push("Weights on composite glyphs were not parsed.");
  if (errors.length) parts.push(`Could not open: ${errors.length}.`);
  if (fileName) parts[0] = `Opened ${fileName}: ${state.icons.length}.`;
  setStatus(parts.join(" "), errors.length > 0);
}

async function ingestFile(file, options) {
  const name = file.name.toLowerCase();
  if (name.endsWith(".ttf") || name.endsWith(".otf")) {
    await ingestFont(new Uint8Array(await file.arrayBuffer()), file.name);
    return;
  }
  const text = await file.text();
  await ingestText(text, file.name, options);
}

const history = { entries: [], index: -1, mute: false };

function captureHistory() {
  return JSON.stringify({
    familyName: state.familyName,
    className: state.className,
    classTouched: state.classTouched,
    fontPackage: state.fontPackage,
    axis: state.axis,
    weight: state.weight,
    selectedId: state.selectedId,
    armed: state.armed,
    point: state.point,
    seq,
    icons: state.icons.map((icon) => ({
      id: icon.id,
      name: icon.name,
      codepoint: icon.codepoint,
      fileName: icon.fileName || "",
      masters: {
        min: icon.masters.min?.svg || null,
        mid: icon.masters.mid?.svg || null,
        max: icon.masters.max?.svg || null,
      },
      custom: (icon.custom || []).map((slot) => ({
        key: slot.key,
        weight: slot.weight,
        svg: icon.masters[slot.key]?.svg || null,
      })),
    })),
  });
}

function remember() {
  if (history.mute) return;
  const shot = captureHistory();
  if (history.entries[history.index] === shot) return;
  history.entries.splice(history.index + 1);
  history.entries.push(shot);
  history.index = history.entries.length - 1;
  if (history.entries.length > 80) {
    history.entries.shift();
    history.index -= 1;
  }
  updateHistoryButtons();
}

function updateHistoryButtons() {
  const undoButton = $("#undo");
  const redoButton = $("#redo");
  if (!undoButton || !redoButton) return;
  undoButton.disabled = history.index <= 0;
  redoButton.disabled = history.index < 0 || history.index >= history.entries.length - 1;
}

function applyHistory(shot) {
  const data = JSON.parse(shot);
  history.mute = true;
  try {
    state.icons = [];
    state.armed = null;
    state.point = null;
    let maxId = 0;
    for (const item of data.icons) {
      if (!item.masters?.min) continue;
      const icon = addSvg(item.masters.min, item.fileName || item.name || "", { forceNew: true });
      icon.id = item.id;
      icon.name = item.name;
      icon.codepoint = item.codepoint;
      icon.fileName = item.fileName || "";
      if (item.masters.mid) putMaster(icon, "mid", item.masters.mid, "");
      if (item.masters.max) putMaster(icon, "max", item.masters.max, "");
      for (const extra of item.custom || []) {
        if (!(extra.weight > 0) || !extra.key) continue;
        icon.custom.push({ key: extra.key, weight: round3(extra.weight) });
        if (extra.svg) putMaster(icon, extra.key, extra.svg, "");
        else icon.masters[extra.key] = null;
      }
      maxId = Math.max(maxId, item.id);
    }
    seq = Math.max(data.seq || 1, maxId + 1);
    state.familyName = data.familyName;
    state.className = data.className;
    state.classTouched = Boolean(data.classTouched);
    state.fontPackage = data.fontPackage || "";
    state.axis = data.axis;
    state.weight = data.weight;
    state.selectedId = state.icons.some((icon) => icon.id === data.selectedId) ? data.selectedId : state.icons[0]?.id ?? null;
    state.armed = data.armed && state.icons.some((icon) => icon.id === data.armed.iconId) ? data.armed : null;
    state.point = data.point && state.icons.some((icon) => icon.id === data.point.iconId) ? data.point : null;
    $("#family").value = state.familyName;
    $("#class-name").value = state.className;
    $("#font-package").value = state.fontPackage;
    syncAxisInputs();
  } finally {
    history.mute = false;
  }
  renderList();
  renderDetail();
  scheduleFont();
  updateHistoryButtons();
}

function undo() {
  if (history.index <= 0) return;
  history.index -= 1;
  applyHistory(history.entries[history.index]);
  setStatus("Undone.");
}

function redo() {
  if (history.index >= history.entries.length - 1) return;
  history.index += 1;
  applyHistory(history.entries[history.index]);
  setStatus("Redone.");
}

function bind() {
  $("#family").addEventListener("change", (event) => {
    state.familyName = cleanFamily(event.target.value);
    event.target.value = state.familyName;
    if (!state.classTouched) {
      state.className = toClassName(state.familyName);
      $("#class-name").value = state.className;
      renderDetail();
    }
    remember();
  });
  $("#class-name").addEventListener("change", (event) => {
    state.classTouched = true;
    state.className = toClassName(event.target.value);
    event.target.value = state.className;
    renderDetail();
    remember();
  });
  $("#font-package").addEventListener("change", (event) => {
    state.fontPackage = event.target.value.replace(/[^A-Za-z0-9_]/g, "").slice(0, 64);
    event.target.value = state.fontPackage;
    remember();
  });
  for (const id of ["axis-min", "axis-default", "axis-max"]) {
    $(`#${id}`).addEventListener("change", () => {
      const min = Number($("#axis-min").value);
      const usual = Number($("#axis-default").value);
      const max = Number($("#axis-max").value);
      if (!(min > 0 && min < usual && usual < max)) {
        setStatus("Regular weight must be strictly between the minimum and the maximum. All three numbers must be greater than zero.", true);
        syncAxisInputs();
        return;
      }
      const next = { min: round3(min), default: round3(usual), max: round3(max) };
      const clash = state.icons.some((icon) =>
        (icon.custom || []).some((slot) => [next.min, next.default, next.max].some((value) => sameWeight(slot.weight, value))),
      );
      if (clash) {
        setStatus("That weight is already on an icon. Choose another number.", true);
        syncAxisInputs();
        return;
      }
      state.axis = next;
      state.weight = clampWeight(state.weight);
      syncAxisInputs();
      renderDetail();
      scheduleFont();
      remember();
      setStatus(`wght axis: ${formatAxis(state.axis.min)} … ${formatAxis(state.axis.max)}, regular ${formatAxis(state.axis.default)}.`);
    });
  }
  $("#export").addEventListener("click", exportZip);
  $("#paste").addEventListener("click", async () => {
    try {
      const text = await navigator.clipboard.readText();
      await ingestText(text);
    } catch (error) {
      setStatus(error.message || "Could not read the clipboard. Press ⌘V on the page.", true);
    }
  });
  $("#clear").addEventListener("click", () => {
    if (!state.icons.length) return;
    if (!window.confirm("Delete every icon in the set?")) return;
    state.icons = [];
    state.selectedId = null;
    state.armed = null;
    state.point = null;
    renderList();
    renderDetail();
    scheduleFont();
    remember();
    setStatus("Set cleared.");
  });
  $("#browse").addEventListener("click", () => $("#file-input").click());
  $("#file-input").addEventListener("change", async (event) => {
    const files = [...event.target.files];
    event.target.value = "";
    await ingestFiles(files, { forceNew: true });
  });

  const list = document.querySelector(".list");
  let listDragDepth = 0;
  for (const type of ["dragenter", "dragover"]) {
    list.addEventListener(type, (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (type === "dragenter") listDragDepth += 1;
      list.classList.add("hot");
    });
  }
  list.addEventListener("dragleave", (event) => {
    event.stopPropagation();
    listDragDepth -= 1;
    if (listDragDepth <= 0) {
      listDragDepth = 0;
      list.classList.remove("hot");
    }
  });
  list.addEventListener("drop", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    listDragDepth = 0;
    list.classList.remove("hot");
    await ingestTransfer(event.dataTransfer, { forceNew: true });
  });

  const detail = $("#detail");
  let detailDragDepth = 0;
  detail.addEventListener("dragenter", (event) => {
    event.preventDefault();
    event.stopPropagation();
    detailDragDepth += 1;
    detail.classList.add("hot");
  });
  detail.addEventListener("dragover", (event) => {
    event.preventDefault();
    event.stopPropagation();
    detail.classList.add("hot");
  });
  detail.addEventListener("dragleave", (event) => {
    event.stopPropagation();
    detailDragDepth -= 1;
    if (detailDragDepth <= 0) {
      detailDragDepth = 0;
      detail.classList.remove("hot");
    }
  });
  detail.addEventListener("drop", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    detailDragDepth = 0;
    detail.classList.remove("hot");
    await ingestTransfer(event.dataTransfer, state.armed ? undefined : { forceNew: true });
  });

  window.addEventListener("dragover", (event) => event.preventDefault());
  window.addEventListener("drop", (event) => event.preventDefault());

  document.addEventListener("paste", async (event) => {
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    const data = event.clipboardData;
    if (!data) return;
    const files = [...data.files];
    if (files.length) {
      event.preventDefault();
      await ingestFiles(files);
      return;
    }
    const text = data.getData("text/plain") || data.getData("text/html");
    if (!text || !extractSvgs(text).length) return;
    event.preventDefault();
    try {
      await ingestText(text);
    } catch (error) {
      setStatus(error.message, true);
    }
  });

  document.addEventListener("keydown", (event) => {
    const tag = document.activeElement?.tagName;
    const typing = tag === "INPUT" || tag === "TEXTAREA";
    const meta = event.metaKey || event.ctrlKey;
    if (!typing && meta && event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
      return;
    }
    if (!typing && meta && event.key.toLowerCase() === "y") {
      event.preventDefault();
      redo();
      return;
    }
    if (typing) return;
    if (event.key !== "Backspace" && event.key !== "Delete") return;
    if (state.point?.iconId === state.selectedId) {
      event.preventDefault();
      deleteSelectedPoint();
      return;
    }
    if (!state.selectedId) return;
    event.preventDefault();
    removeIcon(state.selectedId);
  });

  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  $("#undo").title = mac ? "⌘Z" : "Ctrl+Z";
  $("#redo").title = mac ? "⌘⇧Z" : "Ctrl+Y";
  $("#undo").addEventListener("click", () => undo());
  $("#redo").addEventListener("click", () => redo());
  remember();
}

async function ingestFiles(files, options) {
  const errors = [];
  for (const file of files) {
    try {
      await ingestFile(file, options);
    } catch (error) {
      errors.push(`${file.name}: ${error.message}`);
    }
  }
  if (errors.length) setStatus(errors.join(" "), true);
}

async function ingestTransfer(dataTransfer, options) {
  const files = [...dataTransfer.files];
  if (files.length) {
    await ingestFiles(files, options);
    return;
  }
  const text = dataTransfer.getData("text/plain") || dataTransfer.getData("text/html");
  if (!text) return;
  try {
    await ingestText(text, "", options);
  } catch (error) {
    setStatus(error.message, true);
  }
}

bind();
renderList();
renderDetail();
renderSamples();
if (location.protocol === "file:") {
  setStatus("Open this page over http, not as a file. Browsers do not load modules from file://.", true);
}
