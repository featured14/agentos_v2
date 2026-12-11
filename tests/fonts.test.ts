import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

// npm test builds first, so out/renderer is the app the window loads.
const renderer = resolve("out/renderer");

it("ships every font the stylesheet loads, with its licence", () => {
  const css = readFileSync(resolve(renderer, "index.css"), "utf8");
  const urls = [...css.matchAll(/url\(["']?([^)"']+)["']?\)/g)].map(
    (match) => match[1],
  );
  expect(urls).toEqual(
    expect.arrayContaining([
      "./fonts/Geist-Variable.woff2",
      "./fonts/GeistMono-Variable.woff2",
      "./fonts/InterVariable.woff2",
    ]),
  );
  for (const url of urls) {
    // Local, relative files only: the CSP has no network sources.
    expect(url).toMatch(/^\.\/fonts\/[\w-]+\.woff2$/);
    expect(existsSync(resolve(renderer, url!))).toBe(true);
  }
  for (const licence of ["Geist-OFL.txt", "Inter-OFL.txt"])
    expect(existsSync(resolve(renderer, "fonts", licence))).toBe(true);
});

it("lets the page load its own fonts and nothing else", () => {
  const html = readFileSync(resolve(renderer, "index.html"), "utf8");
  const csp = /Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1];
  expect(csp?.split(";").map((part) => part.trim())).toContain(
    "font-src 'self'",
  );
});
