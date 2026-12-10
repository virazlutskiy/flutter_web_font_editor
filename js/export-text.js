import { FORMAT, FORMAT_VERSION, UPM } from "./constants.js";

const RESERVED = new Set([
  "if", "else", "for", "while", "do", "switch", "case", "break", "continue", "return",
  "class", "enum", "extends", "with", "implements", "var", "final", "const", "void",
  "true", "false", "null", "this", "super", "new", "try", "catch", "finally", "throw",
  "import", "export", "library", "part", "in", "is", "as", "on", "show", "hide",
  "deferred", "async", "await", "yield", "assert", "dynamic", "static", "get", "set",
  "operator", "covariant", "late", "required", "sealed", "base", "interface", "mixin",
  "typedef", "extension", "external", "factory", "of",
]);

export function toClassName(value) {
  const parts = String(value)
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1));
  let name = parts.join("");
  if (!name || /^[0-9]/.test(name)) name = `Icons${name}`;
  if (!/^[A-Za-z_]/.test(name)) name = "IconFont";
  return name;
}

export function toDartName(value) {
  let name = String(value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  if (!name) name = "icon";
  if (/^[0-9]/.test(name)) name = `i_${name}`;
  if (RESERVED.has(name)) name = `${name}_icon`;
  return name;
}

export function uniqueDartNames(icons) {
  const used = new Set();
  return icons.map((icon) => {
    const raw = String(icon.name || "");
    const base = /^[A-Za-z_][A-Za-z0-9_]*$/.test(raw) && !RESERVED.has(raw) ? raw : toDartName(raw);
    let name = base;
    let n = 2;
    while (used.has(name)) {
      name = `${base}_${n}`;
      n += 1;
    }
    used.add(name);
    return name;
  });
}

export function fileBase(value) {
  const cleaned = String(value)
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned || "icons";
}

export function snakeFile(className) {
  const snake = className
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .toLowerCase();
  return `${snake || "icons"}.dart`;
}

export function buildConfig(state) {
  return {
    format: FORMAT,
    version: FORMAT_VERSION,
    familyName: state.familyName,
    className: state.className,
    fontPackage: state.fontPackage || "",
    unitsPerEm: UPM,
    weightAxis: {
      tag: "wght",
      min: state.axis.min,
      default: state.axis.default,
      max: state.axis.max,
    },
    icons: state.icons.map((icon) => ({
      name: icon.name,
      codepoint: icon.codepoint,
      fileName: icon.fileName || "",
      svg: icon.masters?.min?.svg || icon.svg || "",
      masters: {
        min: icon.masters?.min?.svg || icon.svg || null,
        mid: icon.masters?.mid?.svg || null,
        max: icon.masters?.max?.svg || null,
        custom: (icon.custom || []).map((slot) => ({
          weight: slot.weight,
          svg: icon.masters?.[slot.key]?.svg || null,
        })),
      },
    })),
  };
}

function dartString(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

export function buildDart(state) {
  const names = uniqueDartNames(state.icons);
  const family = dartString(state.familyName);
  const pkg = String(state.fontPackage || "").trim();
  const pkgLine = pkg
    ? `  static const String _kFontPkg = '${dartString(pkg)}';`
    : "  static const String? _kFontPkg = null;";
  const fields = names
    .map((name, index) => {
      const hex = `0x${state.icons[index].codepoint.toString(16)}`;
      return `  static const IconData ${name} = IconData(${hex}, fontFamily: _kFontFam, fontPackage: _kFontPkg);`;
    })
    .join("\n");
  return `import 'package:flutter/widgets.dart';

class ${state.className} {
  ${state.className}._();

  static const _kFontFam = '${family}';
${pkgLine}


${fields}
}
`;
}
