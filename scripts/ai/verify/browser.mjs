// Play the production build from the lobby through settlement, then replay the download.
import { chromium } from 'playwright-core';
import { preview } from 'vite';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const runner = fileURLToPath(new URL('../run.mjs', import.meta.url));
const names = (process.env.AI_TABLE_NAMES ?? '掼蛋,斗地主,八十分').split(',');
const configs = [
  { depthN: 120, vision: 'none', label: '仅记牌' },       // Human hint
  { depthN: 120, vision: 'none', label: '仅记牌' },
  { depthN: 16, vision: 'teammate', label: '队友视野' },
  { depthN: 60, vision: 'all', label: '全知视角' },
];

function takeTurn() {
  const buttons = [...document.querySelectorAll('button')].filter(b => !b.disabled && b.offsetWidth && b.offsetHeight);
  const find = pattern => buttons.find(b => pattern.test(b.innerText.trim()));
  if (find(/^导出本局牌谱$/)) return 'over';
  const advice = [...document.querySelectorAll('div,p,span')].find(e => !e.childElementCount && /^建议：/.test(e.textContent));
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
    const next = find(/^确认扣底/) ?? (bid ? find(new RegExp('^' + bid[1] + '\\s*分')) :
      /不叫/.test(msg) ? find(/^不叫/) : /建议：不出/.test(msg) ? find(/^不出/) : find(/^出牌(\s|$)/));
    if (next) {
      next.click();
      window.cycledThisTurn = false;
      return;
    }
  }
  (hint ?? find(/^AI 推荐扣底|^AI 建议/))?.click();
}

async function play(browser, url, dir, name) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  try {
    const errors = [], weights = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => {
      if (/\/tractor-model-[\w-]+\.json$/.test(new URL(response.url()).pathname)) weights.push(response.status());
    });
    await page.addInitScript(() => {
      const send = Worker.prototype.postMessage;
      const deliveries = new Map();
      window.workerChecks = { modelCopies: 0, badTransfers: 0, errors: [] };
      Worker.prototype.postMessage = function (msg, ...args) {
        if (!deliveries.has(this)) {
          deliveries.set(this, 0);
          this.addEventListener('message', e => { if (e.data?.error) window.workerChecks.errors.push(e.data.error); });
          this.addEventListener('error', e => window.workerChecks.errors.push(e.message));
        }
        if (msg.tractorModel) {
          window.workerChecks.modelCopies++;
          if (msg.gameId !== 'bashifen' || deliveries.get(this)) window.workerChecks.badTransfers++;
          deliveries.set(this, 1);
        }
        return send.call(this, msg, ...args);
      };
    });
    await page.goto(url);
    if (weights.length) throw Error('模型在大厅提前加载');
    await page.getByRole('button', { name: new RegExp(name) }).first().click();
    for (const [i, config] of configs.slice(1).entries()) {
      await page.getByRole('button', { name: config.depthN + '步', exact: true }).nth(i).click();
      await page.getByRole('button', { name: config.label, exact: true }).nth(i).click();
    }
    const toggle = page.getByTitle(/^提示推演强度/);
    await toggle.click();
    const panel = page.getByTestId('hint-config-panel');
    await panel.getByRole('button', { name: configs[0].depthN + '步', exact: true }).click();
    await panel.getByRole('button', { name: configs[0].label, exact: true }).click();
    await toggle.click();
    await page.getByRole('button', { name: '开始牌局' }).click();
    await page.getByRole('button', { name: '一键发牌' }).click();
    const deadline = Date.now() + 20 * 60 * 1000;
    while (await page.evaluate(takeTurn) !== 'over') {
      if (Date.now() >= deadline) throw Error(name + ' 超时 ' + (await page.locator('body').innerText()).slice(-800));
      await page.waitForTimeout(180);
    }
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: '导出本局牌谱' }).click();
    const path = join(dir, name + '.json');
    await (await download).saveAs(path);
    const { stdout } = await exec(process.execPath, [runner, 'replay', path]);
    const { turns, assisted, followedHints } = JSON.parse(stdout);
    const seats = new Set();
    for (const action of JSON.parse(await readFile(path, 'utf8')).actions) {
      const actual = action.seat === 0 ? action.hint?.config : action.policy;
      if (action.seat === 0 && !actual) continue;
      const expected = configs[action.seat];
      if (actual?.depthN !== expected.depthN || actual?.vision !== expected.vision) throw Error('席位配置与牌谱不符');
      seats.add(action.seat);
    }
    const { cycled, checks } = await page.evaluate(() => ({ cycled: window.cycledHints, checks: window.workerChecks }));
    if (!cycled || !assisted || !followedHints || seats.size !== 4) throw Error(name + ' 提示或席位未覆盖');
    if (weights.length !== Number(name === '八十分') || weights.some(code => ![200, 304].includes(code)) ||
      Boolean(checks.modelCopies) !== (name === '八十分') || checks.badTransfers) throw Error(name + ' 模型传输异常');
    errors.push(...checks.errors);
    if (errors.length) throw Error(name + ' ' + errors.join('\n'));
    console.log(JSON.stringify({ name, turns, assisted, followedHints, cycled, downloads: weights.length, modelCopies: checks.modelCopies }));
  } finally {
    await page.close();
  }
}

const dir = await mkdtemp(join(tmpdir(), 'table-replays-'));
const server = await preview({ preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
try {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true, args: ['--no-sandbox'] });
  try {
    const results = await Promise.allSettled(names.map(name => play(browser, server.resolvedUrls.local[0], dir, name)));
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  } finally { await browser.close(); }
} finally {
  await new Promise(resolve => server.httpServer.close(resolve));
  await rm(dir, { recursive: true, force: true });
}
