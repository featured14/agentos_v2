// Temporary diagnostic spec: collects timing data and reports it through a failure.
import { _electron as electron, expect, test } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test.setTimeout(120_000);

test("diag sidebar", { tag: ["@renderer"] }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "agentos-diag-"));
  const app = await electron.launch({
    args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
    env: { ...process.env, AGENTOS_E2E_USER_DATA: directory },
  });
  const log: unknown[] = [];
  let pointer = [400, 30];
  try {
    const page = await app.firstWindow();
    await expect(
      page.getByRole("heading", { name: "No agents yet" }),
    ).toBeVisible();
    const sample = (tag: string) =>
      page
        .evaluate(
          ([tag, x, y]) => {
            const s = document.querySelector<HTMLElement>(".app-sidebar")!;
            const gap = document.querySelector<HTMLElement>(
              '[data-slot="sidebar-gap"]',
            );
            const hit = document.elementFromPoint(x as number, y as number);
            return {
              tag,
              t: Math.round(performance.now()),
              w: +s.getBoundingClientRect().width.toFixed(2),
              gw: gap ? +gap.getBoundingClientRect().width.toFixed(2) : null,
              hover: s.matches(":hover"),
              click: s.hasAttribute("data-collapse-click"),
              anim: s
                .getAnimations()
                .map(
                  (a) =>
                    `${(a as CSSTransition).transitionProperty}:${a.playState}:${Math.round(Number(a.currentTime))}`,
                ),
              hit: hit
                ? `${hit.tagName}.${hit.getAttribute("data-slot") ?? hit.className}`
                : null,
              vis: document.visibilityState,
            };
          },
          [tag, pointer[0], pointer[1]] as const,
        )
        .then((r) => log.push(r));
    const frames = () =>
      page.evaluate(
        () =>
          new Promise<number>((done) => {
            let n = 0;
            const end = performance.now() + 500;
            const tick = () =>
              performance.now() < end
                ? (n++, requestAnimationFrame(tick))
                : done(n);
            requestAnimationFrame(tick);
            setTimeout(() => done(-n), 1500);
          }),
      );
    log.push({ framesIn500ms: await frames() });
    const move = async (x: number, y: number) => {
      pointer = [x, y];
      const start = Date.now();
      const r = await Promise.race([
        page.mouse.move(x, y).then(() => "ok"),
        new Promise((done) => setTimeout(() => done("HANG"), 3000)),
      ]);
      const ms = Date.now() - start;
      if (r !== "ok" || ms > 300) log.push({ move: [x, y], r, ms });
      return r;
    };
    await move(400, 30);
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    for (let i = 0; i < 12; i++) {
      await sample(`collapse+${i}`);
      await page.waitForTimeout(60);
    }
    await move(400, 180);
    const box = (await page.locator(".app-sidebar").boundingBox())!;
    await move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 8; i++) {
      await sample(`hover+${i}`);
      await page.waitForTimeout(60);
    }
    await page.keyboard.press("Escape");
    for (let i = 0; i < 6; i++) {
      await sample(`esc+${i}`);
      await page.waitForTimeout(60);
    }
    await move(400, 30);
    for (let i = 0; i < 8; i++) {
      await sample(`leave+${i}`);
      await page.waitForTimeout(60);
    }
    log.push({ framesIn500ms: await frames() });
    // Pointer sweep like sidebar.spec.ts.
    await move(1, 1);
    await page.waitForTimeout(400);
    await sample("sweep-start");
    const width = 228;
    let hangs = 0;
    for (const y of [1, 25, 62, 200, 400, 600]) {
      const columns = [1, 18, 38, 57, 59, 82, 130, 200, 226, 227];
      for (const x of columns) {
        const r = await move(x, y);
        if (r !== "ok") {
          hangs++;
          await sample(`hang(${x},${y})`);
          log.push({ framesIn500ms: await frames() });
          if (hangs > 3) break;
        } else {
          const w = await page.evaluate(() =>
            document.querySelector(".app-sidebar")!.getBoundingClientRect()
              .width,
          );
          if (Math.abs(w - width) > 0.5) await sample(`narrow(${x},${y})`);
        }
      }
      if (hangs > 3) break;
    }
    await sample("sweep-end");
  } finally {
    await app.close().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  }
  throw new Error(`DIAG ${JSON.stringify(log)}`);
});
