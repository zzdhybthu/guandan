// End-to-end production-build verification in headless Chromium:
// Verifies the Discrete Non-Uniform 0-1 Win-Rate Slider UI, lazy model loading inside Web Worker,
// full round play through settlement across Guandan, Dou Dizhu, and Bashifen, and replay verification.
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { preview } from 'vite';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const names = (process.env.AI_TABLE_NAMES ?? '掼蛋,斗地主,八十分').split(',');

function takeTurn() {
  const buttons = [...document.querySelectorAll('button')].filter(
    (b) => !b.disabled && b.offsetWidth && b.offsetHeight,
  );
  const find = (pattern) => buttons.find((b) => pattern.test(b.innerText.trim()));
  if (find(/^导出本局牌谱$/)) return 'over';
  const advice = [...document.querySelectorAll('div,p,span')].find(
    (e) => !e.childElementCount && /^建议：/.test(e.textContent),
  );
  const hint = find(/^提示\s*(?:\(T\))?$/);
  if (advice) {
    if (hint && !window.cycledThisTurn) {
      hint.click();
      window.cycledThisTurn = true;
      window.cycledHints = (window.cycledHints || 0) + 1;
      return;
    }
    const msg = advice.textContent;
    const bid = msg.match(/叫\s*([123])\s*分/);
    const next =
      find(/^确认扣底/) ??
      (bid
        ? find(new RegExp('^' + bid[1] + '\\s*分'))
        : /不叫/.test(msg)
          ? find(/^不叫/)
          : /建议：不出/.test(msg)
            ? find(/^不出/)
            : find(/^出牌(\s|$)/));
    if (next) {
      next.click();
      window.cycledThisTurn = false;
      return;
    }
  }
  (hint ?? find(/^AI 推荐扣底|^AI 建议/))?.click();
}

async function loadReplayVerifier() {
  const out = `/tmp/verify-replay-bundle-${process.pid}.mjs`;
  await build({
    entryPoints: ['scripts/ai/verify/replay.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: out,
    external: ['node:fs', 'node:util'],
  });
  return import(out);
}

async function play(browser, url, dir, name, verifyReplay) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  try {
    const errors = [];
    const modelDownloads = [];
    const bgmDownloads = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    page.on('response', (response) => {
      const p = new URL(response.url()).pathname;
      if (p.includes('/models/')) modelDownloads.push({ path: p, status: response.status() });
      if (p.includes('/assets/bgm/')) bgmDownloads.push({ path: p, status: response.status() });
    });

    await page.goto(url);
    await page.waitForSelector('[data-testid="ai-tier-slider"]');
    if (modelDownloads.length > 0) {
      throw Error(`${name}: 模型在大厅提前加载: ${JSON.stringify(modelDownloads)}`);
    }

    // Verify independent BGM and SFX toggles in the lobby
    const sfxBtn = page.locator('button[title*="音效"]').first();
    const bgmBtn = page.locator('button[title*="背景音乐"]').first();
    await sfxBtn.click(); // mute SFX -> BGM must stay ON
    const bgmTitleAfterMute = await bgmBtn.getAttribute('title');
    if (!bgmTitleAfterMute?.includes('关闭背景音乐')) {
      throw Error(`${name}: muting SFX unexpectedly disabled BGM (title=${bgmTitleAfterMute})`);
    }
    await sfxBtn.click(); // restore SFX
    await bgmBtn.click(); // turn BGM off -> SFX must stay ON
    const sfxTitleAfterBgmOff = await sfxBtn.getAttribute('title');
    if (!sfxTitleAfterBgmOff?.includes('关闭音效')) {
      throw Error(`${name}: disabling BGM unexpectedly muted SFX (title=${sfxTitleAfterBgmOff})`);
    }
    await bgmBtn.click(); // turn BGM back on (starts Yosuga no Sora random BGM!)

    // Select game mode
    await page.getByRole('button', { name: new RegExp(name) }).first().click();

    // Verify 3 independent seat non-uniform win-rate sliders exist with >= 10 discrete stops each
    const sliders = page.locator('[data-testid="ai-tier-slider"]');
    const sliderCount = await sliders.count();
    if (sliderCount !== 3) {
      throw Error(`${name}: expected 3 seat AI sliders, got ${sliderCount}`);
    }
    let expectedTierCount = 0;
    for (let i = 0; i < 3; i++) {
      const stops = sliders.nth(i).locator('[data-tier-stop]');
      const tickCount = await stops.count();
      if (tickCount < 10) {
        throw Error(`${name}: seat ${i} expected >= 10 discrete stops, got ${tickCount}`);
      }
      if (i === 0) expectedTierCount = tickCount;
      else if (tickCount !== expectedTierCount) {
        throw Error(`${name}: seat ${i} tickCount ${tickCount} !== ${expectedTierCount}`);
      }
      // Verify stops have valid win-rate range in (0, 1) and min-max scaled slider pos [0, 1]
      const wr0 = Number(await stops.nth(0).getAttribute('data-win-rate'));
      const wrLast = Number(await stops.nth(tickCount - 1).getAttribute('data-win-rate'));
      const pos0 = Number(await stops.nth(0).getAttribute('data-slider-pos'));
      const posLast = Number(await stops.nth(tickCount - 1).getAttribute('data-slider-pos'));
      if (!(wr0 > 0 && wr0 < wrLast && wrLast < 1)) {
        throw Error(`${name}: invalid win-rate range [${wr0}, ${wrLast}]`);
      }
      if (Math.abs(pos0 - 0) > 1e-3 || Math.abs(posLast - 1) > 1e-3) {
        throw Error(`${name}: expected min-max scaled slider positions [0, 1], got [${pos0}, ${posLast}]`);
      }
    }

    // Pick 3 distinct AI tiers across East (T1 via Home), North (mid via Home + ArrowRight), West (Top via End)!
    const s0 = sliders.nth(0).locator('[role="slider"]');
    await s0.focus();
    await page.keyboard.press('Home'); // T1

    const s1 = sliders.nth(1).locator('[role="slider"]');
    await s1.focus();
    await page.keyboard.press('Home');
    const midSteps = Math.max(1, Math.floor(expectedTierCount / 2));
    for (let k = 0; k < midSteps; k++) await page.keyboard.press('ArrowRight');

    const s2 = sliders.nth(2).locator('[role="slider"]');
    await s2.focus();
    await page.keyboard.press('End'); // Strongest tier

    // Open Hint AI selector and verify its discrete slider matches full roster count (select strongest via End)
    const hintBtn = page.getByTitle(/^提示 AI/);
    await hintBtn.click();
    const panel = page.getByTestId('hint-config-panel');
    const hintTicks = await panel.locator('[data-tier-stop]').count();
    if (hintTicks !== expectedTierCount) {
      throw Error(`${name}: hint slider expected ${expectedTierCount} stops, got ${hintTicks}`);
    }
    const hintSlider = panel.locator('[role="slider"]');
    await hintSlider.focus();
    await page.keyboard.press('End'); // Strongest tier
    await hintBtn.click();

    // Start game & deal
    await page.getByRole('button', { name: '开始牌局' }).click();
    await page.getByRole('button', { name: '一键发牌' }).click();

    const deadline = Date.now() + 8 * 60 * 1000;
    while ((await page.evaluate(takeTurn)) !== 'over') {
      if (Date.now() >= deadline) {
        throw Error(name + ' 超时 ' + (await page.locator('body').innerText()).slice(-600));
      }
      await page.waitForTimeout(180);
    }

    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: '导出本局牌谱' }).click();
    const filePath = join(dir, name + '.json');
    await (await download).saveAs(filePath);

    const replayJson = JSON.parse(await readFile(filePath, 'utf8'));
    const verified = verifyReplay(replayJson);

    // Check that all 3 AI seats used 3 distinct tier IDs
    const aiSeatTiers = new Map();
    for (const action of replayJson.actions) {
      if (action.seat > 0 && action.aiTierId) {
        aiSeatTiers.set(action.seat, action.aiTierId);
      }
    }
    if (aiSeatTiers.size !== 3 || new Set(aiSeatTiers.values()).size !== 3) {
      throw Error(`${name}: expected 3 distinct AI tiers across seats, got ${JSON.stringify([...aiSeatTiers])}`);
    }
    const badDownload = modelDownloads.find((d) => ![200, 304].includes(d.status));
    if (badDownload) throw Error(`${name}: bad model HTTP status ${JSON.stringify(badDownload)}`);
    const badBgm = bgmDownloads.find((d) => ![200, 206, 304].includes(d.status));
    if (badBgm) throw Error(`${name}: bad BGM HTTP status ${JSON.stringify(badBgm)}`);
    if (bgmDownloads.length === 0) throw Error(`${name}: expected Yosuga no Sora BGM track to load`);
    if (errors.length) throw Error(`${name}: runtime errors:\n${errors.join('\n')}`);

    console.log(
      JSON.stringify({
        name,
        turns: verified.turns,
        assisted: verified.assisted,
        followedHints: verified.followedHints,
        tiers: Object.fromEntries(aiSeatTiers),
        modelDownloads: modelDownloads.length,
        bgmTrack: bgmDownloads[0]?.path,
      }),
    );
  } finally {
    await page.close();
  }
}

const { verifyReplay } = await loadReplayVerifier();
const dir = await mkdtemp(join(tmpdir(), 'table-replays-'));
const server = await preview({ preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
try {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    headless: true,
    args: ['--no-sandbox'],
  });
  try {
    for (const name of names) {
      await play(browser, server.resolvedUrls.local[0], dir, name, verifyReplay);
    }
  } finally {
    await browser.close();
  }
} finally {
  await new Promise((resolve) => server.httpServer.close(resolve));
  await rm(dir, { recursive: true, force: true });
}
