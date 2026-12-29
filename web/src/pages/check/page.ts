// /check (Curb Check): is a stock token near its last market price? One read of all five stocks at one block, in the
// visitor's browser (data/check.ts). Facts only: a number that could not be read, or is stale, is never shown.
import { boot } from '../../shell/boot';
import './page.css';

import { ALERTS_BOT, MARKET_CLOCK, REOPEN_ORDERS } from '../../data/addresses';
import { CHECK_ASSETS, MAX_BLOCK_SKEW_MS, judge, onAmount, parseAmount, readCheck, type CheckAsset, type CheckProblem, type CheckReading, type CheckView } from '../../data/check';
import { readQuote, uniswapUrl, type TradeQuote } from '../../data/quote';
import { MINUTE } from '../../data/schedule';
import { countdown, type CountdownHandle } from '../../ui/countdown';
import { fmtBlock, fmtUsd } from '../../ui/format';
import { html, render } from '../../ui/html';
import { addressLinkHTML } from '../../ui/txlink';
import { bothTimes, utc } from '../../ui/when';
import { cardBlob, drawCard, loadCardFonts, type CardData } from './card';

boot({ page: 'check' });

const POLL_MS = 20_000;
/** A reading older than this is taken off the page: the pool moves all the time. */
const MAX_READING_AGE_MS = 90_000;
const PAGE_URL = 'https://curb.markets/check';
const HANDLE = 'curb_marketx';
const DASH = '—';

const main = document.getElementById('main')!;
const $ = <T extends Element = HTMLElement>(name: string) => main.querySelector<T>(`[data-ck-${name}]`)!;
const el = {
  form: $<HTMLFormElement>('form'),
  stocks: $('stocks'),
  amount: document.getElementById('ck-amount') as HTMLInputElement,
  amountNote: $('amount-note'),
  status: $('status'),
  gap: $('gap'),
  words: $('words'),
  alert: $('alert'),
  alertText: $('alert-text'),
  retry: $<HTMLButtonElement>('retry'),
  token: $('token'),
  tokenNote: $('token-note'),
  last: $('last'),
  lastNote: $('last-note'),
  amountLabel: $('amount-label'),
  amountOut: $('amount-out'),
  market: $('market'),
  nextLabel: $('next-label'),
  next: $('next'),
  countdown: $('countdown'),
  asof: $('asof'),
  card: $<HTMLCanvasElement>('card'),
  cardEmpty: $('card-empty'),
  save: $<HTMLButtonElement>('save'),
  copy: $<HTMLButtonElement>('copy'),
  send: $<HTMLButtonElement>('send'),
  post: $<HTMLAnchorElement>('post'),
  shareNote: $('share-note'),
  tabs: $('tabs'),
  payLabel: $('pay-label'),
  payUnit: $('pay-unit'),
  get: $('get'),
  getUnit: $('get-unit'),
  each: $('each'),
  go: $<HTMLAnchorElement>('go'),
  goLabel: $('go-label'),
  orderLink: $<HTMLAnchorElement>('order-link'),
  waitName: $('wait-name'),
  jumpName: $('jump-name'),
  alertsRow: $('alerts-row'),
  alertsLink: $<HTMLAnchorElement>('alerts-link'),
  pool: $('pool'),
  quote: $('quote'),
  feed: $('feed'),
  clock: $('clock'),
  shares: $('shares'),
};

/** Write only what changed, so a poll never disturbs a text selection or a screen reader. */
function put(node: Element, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

// ── words and numbers ──────────────────────────────────────────────────────────────────────────

const usd2 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const price = (n: number) => usd2.format(n);

function span(ms: number): string {
  const min = Math.max(0, Math.round(ms / MINUTE));
  if (min < 1) return 'under a minute';
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'}`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} hour${h === 1 ? '' : 's'}`;
  return `${Math.round(h / 24)} days`;
}

/** The gap as a figure and as words. Below 0.005% the two prices are level at the precision shown. */
function gapWords(pct: number): { figure: string; words: string; sentence: string } {
  const figure = `${Math.abs(pct).toFixed(2)}%`;
  if (Math.abs(pct) < 0.005) return { figure: '0.00%', words: 'level with the last market price', sentence: 'level with the last market price' };
  const words = `${pct > 0 ? 'above' : 'below'} the last market price`;
  return { figure, words, sentence: `${figure} ${words}` };
}

const SESSION = { regular: 'regular US session', extended: 'extended US session', overnight: 'overnight session' } as const;

function problemText(p: CheckProblem, v: CheckView): string {
  switch (p) {
    case 'token-unread':
      return 'The pool didn’t answer, so there is no token price.';
    case 'feed-unread':
      return 'The price feed didn’t answer, so there is no last market price.';
    case 'feed-stale':
      return `The market is open, but the price feed hasn’t updated since ${bothTimes(v.lastAtMs!)}. There is no current market price to compare with.`;
    case 'clock-unread':
      return 'MarketClock didn’t answer, so it isn’t known whether the market is open.';
    case 'clock-stale':
      return 'MarketClock has no recent update, so it isn’t known whether the market is open.';
  }
}

// ── state ──────────────────────────────────────────────────────────────────────────────────────

let stock: CheckAsset = CHECK_ASSETS.find((a) => a.id === new URLSearchParams(location.search).get('stock')) ?? CHECK_ASSETS[0]!;
let amount: number | null = parseAmount(el.amount.value);
let reading: CheckReading | null = null;
let failed = false;
let busy = false;
let announced = '';
let shareable: CardData | null = null;
let postText = '';

/** Why there is nothing to show, or null when the reading may be used. */
function blocked(): string | null {
  if (!reading) return failed ? 'Couldn’t read X Layer. Nothing is shown until it answers; this page keeps trying.' : '';
  const age = Date.now() - reading.blockMs;
  if (Math.abs(age) > MAX_BLOCK_SKEW_MS) {
    return `The newest block X Layer returned is ${span(Math.abs(age))} ${age > 0 ? 'behind' : 'ahead of'} this device’s clock. Either the node is behind or the clock is wrong, so no prices are shown.`;
  }
  if (age > MAX_READING_AGE_MS) return `Couldn’t refresh: the last reading is ${span(age)} old, so it has been taken down. This page keeps trying.`;
  return null;
}

// ── render ─────────────────────────────────────────────────────────────────────────────────────

let cd: CountdownHandle | null = null;
let cdKey = '';
function setCountdown(target: number | null, label = ''): void {
  const key = target === null ? '' : `${target}:${label}`;
  if (key === cdKey) return;
  cdKey = key;
  cd?.stop();
  cd = null;
  el.countdown.textContent = '';
  el.countdown.hidden = target === null;
  if (target !== null) cd = countdown(el.countdown, { target, label, onDone: () => void refresh() });
}

function setAlert(text: string): void {
  el.alert.hidden = !text;
  put(el.alertText, text);
}

function renderAll(): void {
  put(el.amountLabel, amount === null ? 'On your amount' : `On ${fmtUsd(amount)}`);
  const why = blocked();
  if (why !== null || !reading) {
    const waiting = !why;
    const blank = waiting ? '…' : DASH;
    put(el.gap, blank);
    el.gap.hidden = !waiting;
    put(el.words, waiting ? 'Reading X Layer' : 'No reading');
    for (const n of [el.token, el.last, el.amountOut, el.market, el.next]) put(n, blank);
    put(el.tokenNote, '');
    put(el.lastNote, '');
    put(el.nextLabel, 'Reopens');
    setCountdown(null);
    setAlert(why ?? '');
    put(el.asof, waiting ? 'Reading X Layer…' : 'No current reading.');
    setShare(null);
    renderTrade(null);
    announce(waiting ? '' : why!);
    return;
  }

  const v = judge(reading.bySymbol[stock.symbol]!, reading.blockMs);
  setAlert(v.problems.map((p) => problemText(p, v)).join(' '));

  const gap = v.gapPct === null ? null : gapWords(v.gapPct);
  put(el.gap, gap?.figure ?? DASH);
  el.gap.hidden = !gap;
  put(el.words, gap?.words ?? 'No gap to show');

  put(el.token, v.token === null ? DASH : price(v.token));
  put(el.tokenNote, v.token === null ? 'not read' : `for one ${stock.symbol}, in its pool on X Layer`);
  put(el.last, v.last === null ? DASH : price(v.last));
  put(el.lastNote, v.last !== null ? `last updated ${bothTimes(v.lastAtMs!)}, ${span(reading.blockMs - v.lastAtMs!)} ago` : v.problems.includes('feed-stale') ? 'no recent update' : 'not read');
  renderAmount(v);
  renderMarket(v);
  renderTrade(v);
  if (v.sharesPerToken !== null) {
    const s = v.sharesPerToken;
    put(el.shares, Math.abs(s - 1) < 0.00005 ? 'One token stands for one share. Both prices here are per token.' : `One token stands for ${s.toFixed(4)} shares, because dividends are added to it. Both prices here are per token, so they differ from the share price.`);
  } else put(el.shares, 'One token isn’t always exactly one share, because dividends are added to it. Both prices here are per token.');
  renderAsOf();
  setShare(cardFor(v));
  announce(gap ? `${stock.name}: the token is ${gap.sentence}. The market is ${v.market.state === 'unknown' ? 'not known to be open or shut' : v.market.state}.` : `${stock.name}: no gap to show.`);
}

function renderAmount(v: CheckView): void {
  if (amount === null || v.token === null) return put(el.amountOut, DASH);
  if (v.last === null) return put(el.amountOut, DASH);
  const r = onAmount(amount, v.token, v.last);
  const diff = Math.round(r.diff * 100) / 100;
  const compare = diff === 0 ? 'the same to the cent' : `${price(Math.abs(diff))} ${diff < 0 ? 'less' : 'more'}`;
  put(el.amountOut, `${fmtUsd(amount)} of the token comes to ${price(r.worth)} at the last market price, ${compare}.`);
}

function renderMarket(v: CheckView): void {
  const m = v.market;
  if (m.state === 'unknown') {
    put(el.market, 'Not known right now');
    put(el.nextLabel, 'Reopens');
    put(el.next, DASH);
    return setCountdown(null);
  }
  if (m.state === 'open') {
    put(el.market, `Open, ${SESSION[m.session]}`);
    put(el.nextLabel, 'Shuts next');
    put(el.next, m.untilMs === null ? 'No time published' : `${bothTimes(m.untilMs)}, not counting five-minute pauses between sessions`);
    return setCountdown(m.untilMs, 'Shuts in');
  }
  put(el.nextLabel, 'Reopens');
  if (m.halted) {
    put(el.market, 'Shut: trading is halted by the issuer');
    put(el.next, 'No time published');
    return setCountdown(null);
  }
  const pause = m.sinceMs !== null && m.reopenMs !== null && m.reopenMs - m.sinceMs <= 10 * MINUTE;
  put(el.market, pause ? 'Shut for the short pause between sessions' : m.sinceMs !== null ? `Shut since ${bothTimes(m.sinceMs)}` : 'Shut, outside the published timetable');
  put(el.next, m.reopenMs === null ? 'No time published' : m.overdue ? `Was due ${bothTimes(m.reopenMs)}; MarketClock hasn’t confirmed it yet` : bothTimes(m.reopenMs));
  setCountdown(m.reopenMs !== null && !m.overdue ? m.reopenMs : null, 'Reopens in');
}

function renderAsOf(): void {
  if (!reading) return;
  const s = Math.max(0, Math.round((Date.now() - reading.blockMs) / 1000));
  put(el.asof, `Read from X Layer at block ${fmtBlock(reading.block)}, ${s} second${s === 1 ? '' : 's'} ago.${failed ? ' The latest refresh failed; trying again.' : ' Refreshes by itself.'}`);
}

/** Screen readers hear a new answer when the visitor changes something or the state changes, not on every poll. */
let speakNext = true;
function announce(text: string): void {
  const kind = text.replace(/[\d.,]+%/g, '%');
  if (!text || (!speakNext && kind === announced)) return;
  speakNext = false;
  announced = kind;
  put(el.status, text);
}

function renderStock(): void {
  render(el.pool, addressLinkHTML(stock.pool));
  render(el.feed, addressLinkHTML(stock.feed));
  put(el.quote, stock.quote);
  renderLinks();
}

// ── acting on it ───────────────────────────────────────────────────────────────────────────────

/** Uniswap's answer for the stock and amount on the page. A quote for anything else, or an old one, is never shown. */
let quote: TradeQuote | null = null;
let quoting = '';
let quoteTimer: ReturnType<typeof setTimeout> | undefined;
let quoteFailed = '';

const quoteKey = () => (amount === null ? '' : `${stock.id}:${amount}`);
const quoteFresh = () => !!quote && `${quote.stock}:${quote.usd}` === quoteKey() && Date.now() - quote.atMs < MAX_READING_AGE_MS;

function askQuote(spot: number, delay: number): void {
  const key = quoteKey();
  if (!key || quoting === key) return;
  clearTimeout(quoteTimer);
  quoting = key;
  const [a, usd] = [stock, amount!];
  quoteTimer = setTimeout(async () => {
    let next: TradeQuote | null = null;
    try {
      next = await readQuote(a, usd, spot);
    } catch {
      /* the row says so */
    }
    if (quoteKey() !== key) return; // the visitor moved on; their new choice has its own request
    quoting = '';
    quoteFailed = next ? '' : key;
    if (next) quote = next;
    renderAll();
  }, delay);
}

let side: 'buy' | 'sell' = 'buy';

function setLink(a: HTMLAnchorElement, href: string | null): void {
  a.setAttribute('aria-disabled', String(!href));
  if (!href) a.removeAttribute('href');
  else if (a.href !== href) a.href = href;
}

/** What the trade card says about the order: "$142.07 each, 0.02% above the last market price." */
function eachWords(each: number, v: CheckView): string {
  const against = v.last === null ? '' : `, ${gapWords((each / v.last - 1) * 100).sentence}`;
  return `${price(each)} each${against}.${v.market.state === 'shut' ? ' The market is shut, and the price can jump when it reopens.' : ''}`;
}

function renderTrade(v: CheckView | null): void {
  const buying = side === 'buy';
  put(el.payLabel, buying ? 'You pay' : 'You sell');
  put(el.payUnit, buying ? stock.quote : `of ${stock.symbol}`);
  put(el.getUnit, buying ? stock.symbol : stock.quote);
  put(el.goLabel, buying ? 'Buy on Uniswap' : 'Sell on Uniswap');
  const spot = v?.token ?? null;
  if (!v || spot === null || amount === null) {
    put(el.get, blocked() === '' && amount !== null ? '…' : DASH);
    put(el.each, '');
    return setLink(el.go, null);
  }
  setLink(el.go, uniswapUrl(stock, side, amount, spot));
  if (!quoteFresh()) {
    const failedNow = quoteFailed === quoteKey();
    if (!failedNow) askQuote(spot, 350); // after a failure the next refresh asks again, not this render
    put(el.get, failedNow ? DASH : '…');
    return put(el.each, failedNow ? 'Uniswap’s quoter didn’t answer. Trying again.' : '');
  }
  const got = quote![side];
  if (!got) {
    put(el.get, DASH);
    return put(el.each, 'That’s more than this pool can take without moving the price over 10%. Try a smaller amount.');
  }
  put(el.get, buying ? got.out.toLocaleString('en-US', { maximumFractionDigits: got.out < 1 ? 6 : 4 }) : price(got.out));
  put(el.each, eachWords(got.each, v));
}

/** The Telegram link carries the alert: t.me/<bot>?start=nvidia_g200, or nvidia_r for the reopen (services/alerts). */
const ALERTS: readonly { value: string; label: string }[] = [
  { value: 'g100', label: 'the gap reaches 1%' },
  { value: 'g200', label: 'the gap reaches 2%' },
  { value: 'g500', label: 'the gap reaches 5%' },
  { value: 'r', label: 'the market reopens' },
];
let alertChoice = 'g200';
function renderLinks(): void {
  if (ALERTS_BOT) el.alertsLink.href = `https://t.me/${ALERTS_BOT}?start=${stock.id}_${alertChoice}`;
  el.orderLink.href = `/order?stock=${stock.id}${amount === null ? '' : `&amount=${amount}`}`;
  put(el.waitName, stock.name);
  put(el.jumpName, stock.name);
}

// ── the picture ────────────────────────────────────────────────────────────────────────────────

function cardFor(v: CheckView): CardData | null {
  if (!reading || v.gapPct === null || v.token === null || v.last === null || v.market.state === 'unknown') return null;
  const m = v.market;
  const now = utc(reading.blockMs);
  const short = (ms: number) => `${utc(ms).weekday.toUpperCase()} ${utc(ms).time} UTC`;
  let boxTop = 'REOPENING TIME';
  let boxMain = 'NOT PUBLISHED';
  if (m.state === 'open') [boxTop, boxMain] = ['OPEN UNTIL', m.untilMs === null ? 'FURTHER NOTICE' : short(m.untilMs)];
  else if (m.reopenMs !== null) [boxTop, boxMain] = [m.overdue ? 'WAS DUE TO OPEN' : 'DO NOT OPEN BEFORE', short(m.reopenMs)];
  const updated = utc(v.lastAtMs!);
  const gap = gapWords(v.gapPct).sentence;
  const reopens = m.state === 'shut' && m.reopenMs !== null && !m.overdue ? ` The market reopens ${utc(m.reopenMs).date}, ${utc(m.reopenMs).time} UTC.` : '';
  postText =
    m.state === 'open'
      ? `${stock.name}’s box is open: the token is trading, and so is the market.\n\nAt ${now.time} UTC on ${now.date} the token was ${gap}.`
      : `Schrödinger’s ${stock.name}: the token is trading, the market is shut.\n\nAt ${now.time} UTC on ${now.date} the token was ${gap}.${reopens}`;
  return {
    name: stock.name,
    open: m.state === 'open',
    token: price(v.token),
    tokenNote: `${stock.symbol} at ${now.time} UTC`,
    last: price(v.last),
    lastNote: `last price, ${updated.date} ${updated.time} UTC`,
    gap: `The token is ${gap}.`,
    boxTop,
    boxMain,
    date: `${now.date} ${now.year} · ${now.time} UTC`,
  };
}

const fonts = loadCardFonts();
let drawn = '';

function setShare(data: CardData | null): void {
  shareable = data;
  for (const b of [el.save, el.copy, el.send]) b.disabled = !data;
  el.post.setAttribute('aria-disabled', String(!data));
  el.card.hidden = !data;
  el.cardEmpty.hidden = !!data;
  if (!data) {
    drawn = '';
    el.post.removeAttribute('href');
    put(el.cardEmpty, blocked() === '' ? 'The picture appears once the prices are read.' : 'No picture while part of the result is missing.');
    return;
  }
  el.post.href = `https://x.com/intent/post?${new URLSearchParams({ text: postText, url: `${PAGE_URL}?stock=${stock.id}`, via: HANDLE })}`;
  const key = JSON.stringify(data);
  if (key === drawn) return;
  drawn = key;
  el.card.setAttribute('aria-label', `${data.open ? `${data.name}’s box is open: a whole cat in an open box.` : `Schrödinger’s ${data.name}: a cat in a box, half solid and half dashed.`} Token ${data.token}, last market price ${data.last}. ${data.gap}`);
  void fonts.then(() => {
    if (shareable === data) drawCard(el.card, data);
  });
}

const fileName = () => `curb-check-${stock.id}-${new Date(reading!.blockMs).toISOString().slice(0, 16).replace(/[T:]/g, '-')}.png`;
const canCopy = typeof ClipboardItem !== 'undefined' && !!navigator.clipboard?.write;
el.copy.hidden = !canCopy;
el.send.hidden = !(matchMedia('(pointer: coarse)').matches && !!navigator.canShare?.({ files: [new File([], 'curb-check.png', { type: 'image/png' })] }));

const ATTACH = 'X can’t attach the picture for you. Save or copy it, then add it to your post.';
let noteTimer: ReturnType<typeof setTimeout> | undefined;
function shareNote(text: string): void {
  put(el.shareNote, text);
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => put(el.shareNote, ATTACH), 6000);
}

el.save.addEventListener('click', async () => {
  if (!shareable) return;
  const name = fileName();
  try {
    const url = URL.createObjectURL(await cardBlob(el.card));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    shareNote('Picture saved.');
  } catch {
    shareNote('The picture couldn’t be made in this browser.');
  }
});

el.copy.addEventListener('click', async () => {
  if (!shareable) return;
  try {
    // The promise goes in unresolved: Safari only allows the copy while the click is still being handled.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': cardBlob(el.card) })]);
    shareNote('Picture copied. Paste it into your post.');
  } catch {
    shareNote('This browser didn’t allow the copy. Save the picture instead.');
  }
});

el.send.addEventListener('click', async () => {
  if (!shareable) return;
  const text = `${postText}\n\n${PAGE_URL}?stock=${stock.id}`;
  try {
    await navigator.share({ files: [new File([await cardBlob(el.card)], fileName(), { type: 'image/png' })], text });
  } catch (e) {
    if ((e as Error).name !== 'AbortError') shareNote('This browser didn’t allow sharing. Save the picture instead.');
  }
});

// ── reading ────────────────────────────────────────────────────────────────────────────────────

let timer: ReturnType<typeof setTimeout> | undefined;
async function refresh(): Promise<void> {
  if (busy) return;
  busy = true;
  clearTimeout(timer);
  el.retry.disabled = true;
  try {
    const next = await readCheck();
    // RPCs can answer from different heights: never step back in time.
    if (!reading || next.block >= reading.block || Date.now() - reading.blockMs > MAX_READING_AGE_MS) reading = next;
    failed = false;
  } catch {
    failed = true;
  } finally {
    busy = false;
    el.retry.disabled = false;
    // A new price needs a new quote; the old one stays up until it arrives.
    const spot = reading && blocked() === null ? reading.bySymbol[stock.symbol]!.token : null;
    if (spot !== null) askQuote(spot, 0);
    renderAll();
    if (!document.hidden) timer = setTimeout(() => void refresh(), POLL_MS);
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(timer);
  else {
    renderAll(); // takes down a reading that went stale while the tab was hidden
    void refresh();
  }
});
setInterval(() => {
  if (document.hidden || !reading) return;
  if (blocked() !== null) renderAll();
  else renderAsOf();
}, 1000);

// ── inputs ─────────────────────────────────────────────────────────────────────────────────────

render(
  el.stocks,
  html`${CHECK_ASSETS.map(
    (a) => html`<label class="ck-stock"><input class="ck-stock__input visually-hidden" type="radio" name="stock" value="${a.id}"${a === stock ? html` checked` : ''}><span class="ck-stock__face"><span class="ck-stock__name">${a.name}</span><span class="ck-stock__symbol">${a.symbol}</span></span></label>`,
  )}`,
);
render(el.clock, addressLinkHTML(MARKET_CLOCK));

// The card's tabs. "Buy at the open" and "Alert me" appear only once what they lead to exists.
const tabs = [...el.tabs.querySelectorAll<HTMLButtonElement>('[role=tab]')];
const [tabNow, tabWait, tabTell] = tabs as [HTMLButtonElement, HTMLButtonElement, HTMLButtonElement];
tabWait.hidden = REOPEN_ORDERS === null;
tabTell.hidden = ALERTS_BOT === null;
const shown = tabs.filter((t) => !t.hidden);
el.tabs.hidden = shown.length < 2;
el.tabs.style.setProperty('--tabs', String(shown.length));

function openTab(tab: HTMLButtonElement, focus = false): void {
  for (const t of tabs) {
    const on = t === tab;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
    document.getElementById(t.getAttribute('aria-controls')!)!.hidden = !on;
  }
  if (focus) tab.focus();
}
el.tabs.addEventListener('click', (e) => {
  const t = (e.target as HTMLElement).closest<HTMLButtonElement>('[role=tab]');
  if (t) openTab(t);
});
el.tabs.addEventListener('keydown', (e) => {
  const at = shown.indexOf(document.activeElement as HTMLButtonElement);
  const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: shown.length - 1 }[e.key];
  if (at < 0 || to === undefined) return;
  e.preventDefault();
  openTab(shown[(to + shown.length) % shown.length]!, true);
});
/** The Telegram bot sends people to /check#alerts. */
function followHash(): void {
  if (location.hash !== '#alerts' || tabTell.hidden) return;
  openTab(tabTell);
  el.tabs.scrollIntoView({ block: 'center' });
}
window.addEventListener('hashchange', followHash);
if (location.hash) followHash();
else openTab(tabNow);

for (const r of main.querySelectorAll<HTMLInputElement>('[data-ck-side]')) {
  r.addEventListener('change', () => {
    side = r.value as 'buy' | 'sell';
    renderAll();
  });
}
render(
  el.alertsRow,
  html`${ALERTS.map(
    (a) => html`<label class="ck-stock"><input class="ck-stock__input visually-hidden" type="radio" name="alert" value="${a.value}"${a.value === alertChoice ? html` checked` : ''}><span class="ck-stock__face"><span class="ck-stock__name">${a.label}</span></span></label>`,
  )}`,
);
el.alertsRow.addEventListener('change', (e) => {
  alertChoice = (e.target as HTMLInputElement).value;
  renderLinks();
});

el.stocks.addEventListener('change', (e) => {
  const next = CHECK_ASSETS.find((a) => a.id === (e.target as HTMLInputElement).value);
  if (!next) return;
  stock = next;
  const q = new URLSearchParams(location.search);
  q.set('stock', stock.id);
  history.replaceState(history.state, '', `${location.pathname}?${q}${location.hash}`);
  speakNext = true;
  renderStock();
  renderAll();
});

el.amount.addEventListener('input', () => {
  amount = parseAmount(el.amount.value);
  el.amount.setAttribute('aria-invalid', String(amount === null));
  put(el.amountNote, amount === null ? 'Enter an amount up to $10,000,000, like 1,000 or 250.50.' : '');
  renderLinks();
  renderAll();
});
el.amount.addEventListener('blur', () => {
  if (amount !== null) el.amount.value = amount.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2 });
});
el.form.addEventListener('submit', (e) => {
  e.preventDefault();
  el.amount.blur();
});
el.retry.addEventListener('click', () => void refresh());

renderStock();
renderAll();
void refresh();
