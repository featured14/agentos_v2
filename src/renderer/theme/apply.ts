import {
  cssVariables,
  parseSetting,
  resolveSetting,
  settingKey,
  type Resolved,
  type ThemeSetting,
} from "./circadian";

export function readSetting(): ThemeSetting {
  try {
    return parseSetting(localStorage.getItem(settingKey));
  } catch {
    return parseSetting(null);
  }
}

/** Resolves the theme for `now` and writes it onto <html> as custom properties. */
export function applyTheme(setting: ThemeSetting, now: Date): Resolved {
  const resolved = resolveSetting(setting, now);
  const root = document.documentElement;
  for (const [name, value] of cssVariables(resolved, setting.wave))
    root.style.setProperty(name, value);
  root.dataset.circadian =
    resolved.from === resolved.to
      ? resolved.from
      : `${resolved.from}-${resolved.to}`;
  return resolved;
}
