// /order: leave a buy order that waits for the market to open (src/ReopenOrders.sol). The page reads the contract,
// the visitor's wallet and their orders; every change is one transaction they sign, simulated first (data/wallet.ts).
import { boot } from '../../shell/boot';
import '../check/page.css';
import './page.css';

import { MARKET_CLOCK, REOPEN_ORDERS } from '../../data/addresses';
import { CHECK_ASSETS, judge, parseAmount, readCheck, type CheckAsset, type CheckMarket } from '../../data/check';
import { SHOWN_ORDERS, allow, allowanceFor, cancel, freeBalance, place, readDesk, readMarketsMatch, type Coin, type Desk, type OrderView, type Verdict } from '../../data/orders';
import { DAY } from '../../data/schedule';
import type { Address } from '../../data/types';
import type { TxButtonHandle } from '../../ui/button';
import { fmtUsd } from '../../ui/format';
import { html, render, type SafeHTML } from '../../ui/html';
import { addressLinkHTML, txLinkHTML } from '../../ui/txlink';
import { bothTimes } from '../../ui/when';
import { gate, loadWallet, mountWalletBar, txAction, txErrorName } from '../notes/instrument';

boot({ page: 'order' });

const POLL_MS = 15_000;
const main = document.getElementById('main')!;
const $ = <T extends Element = HTMLElement>(name: string) => main.querySelector<T>(`[data-od-${name}]`)!;
const el = {
  wallet: $('wallet'),
  stop: $('stop'),
  form: $<HTMLFormElement>('form'),
  stocks: $('stocks'),
  amount: document.getElementById('od-amount') as HTMLInputElement,
  coin: $('coin'),
  get: $('get'),
  symbol: $('symbol'),
  back: $<HTMLAnchorElement>('back'),
  optionsNow: $('options-now'),
  steps: $('steps'),
  connect: $<HTMLButtonElement>('connect'),
  another: $<HTMLButtonElement>('another'),
  amountNote: $('amount-note'),
  premium: $<HTMLSelectElement>('premium'),
  session: $<HTMLSelectElement>('session'),
  days: $<HTMLSelectElement>('days'),
  summary: $('summary'),
  allow: $<HTMLButtonElement>('allow'),
  allowStatus: $('allow-status'),
  place: $<HTMLButtonElement>('place'),
  placeStatus: $('place-status'),
  hint: $('hint'),
  orders: $('orders'),
  ordersNote: $('orders-note'),
  cancelStatus: $('cancel-status'),
  perm: $('perm'),
  permText: $('perm-text'),
  permBtn: $<HTMLButtonElement>('perm-btn'),
  permStatus: $('perm-status'),
  contract: $('contract'),
};

function put(node: Element, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

const live = REOPEN_ORDERS !== null;
const usd = (v: bigint) => fmtUsd(Number(v) / 1e6);
const pct = (bps: number) => `${bps / 100}%`;

// ── state ──────────────────────────────────────────────────────────────────────────────────────

let stock: CheckAsset = CHECK_ASSETS.find((a) => a.id === new URLSearchParams(location.search).get('stock')) ?? CHECK_ASSETS[0]!;
let desk: Desk | null = null;
let market: { stock: string; state: CheckMarket } | null = null;
/** Why this page can't be used at all, or ''. */
let stopped = live ? '' : 'This isn’t live yet. The contract behind it hasn’t been deployed.';
let readFailed = false;
/** The contract's five markets are the ones on this page. Checked once; nothing can be ordered before that. */
let matched = false;
let cancelling: number | null = null;
/** The order on the form has just been placed. Editing the form, or "Place another", starts over. */
let done = false;
let allowTx: TxButtonHandle | undefined;
let placeTx: TxButtonHandle | undefined;

const query = new URLSearchParams(location.search);
if (parseAmount(query.get('amount') ?? '') !== null) el.amount.value = query.get('amount')!;

const bar = mountWalletBar(el.wallet, { live });
const coin = (): Coin => stock.quote;

/** What the form says, or why it can't be an order. */
function draft(): { amountIn: bigint; maxPremiumBps: number; regularOnly: boolean; deadlineS: number } | string {
  const n = parseAmount(el.amount.value);
  const max = desk ? Number(desk.maxOrder) / 1e6 : null;
  if (n === null || n < 1 || (max !== null && n > max)) return `Enter an amount from $1 to ${max === null ? 'the limit' : fmtUsd(max)}.`;
  // A minute short of the full 30 days the contract allows, so a slow block can't push it over.
  const deadlineS = Math.floor(((desk?.nowMs ?? Date.now()) + Number(el.days.value) * DAY) / 1000) - 60;
  return { amountIn: BigInt(Math.round(n * 1e6)), maxPremiumBps: Number(el.premium.value), regularOnly: el.session.value === 'regular', deadlineS };
}

// ── render ─────────────────────────────────────────────────────────────────────────────────────

const WAITING: Record<Verdict, string> = {
  ready: 'The market is open and the checks pass. It fills when the price is within your limit.',
  'not-open': '',
  expired: 'Ran out without filling. Nothing was bought.',
  'clock-not-watching': 'Waiting: MarketClock has no recent update.',
  'market-shut': 'Waiting: the market is shut.',
  'not-regular-session': 'Waiting for the regular US session.',
  'corporate-action': 'Waiting: a split or dividend is being applied to the token.',
  'feed-stale': 'Waiting: the market price hasn’t moved in the last hour.',
  'price-pushed-up': 'Waiting: the pool’s price has jumped in the last two minutes.',
  'not-funded': 'Can’t fill: your wallet or your permission doesn’t cover it.',
};

function orderHTML(o: OrderView): SafeHTML {
  const state = o.status === 'filled' ? 'Bought. The tokens are in your wallet.' : o.status === 'cancelled' ? 'Cancelled. Nothing was bought.' : o.verdict ? WAITING[o.verdict] : 'Not read';
  const open = o.status === 'open' && o.verdict !== 'expired';
  return html`<li class="od-order" data-state="${o.status}">
    <p class="od-order__head"><span>${usd(o.amountIn)} of ${o.asset.name}</span><span class="t-small muted">Order ${o.id}</span></p>
    <p class="od-order__state">${state}</p>
    ${open ? html`<div class="od-order__row"><p class="t-small muted">At most ${pct(o.maxPremiumBps)} above the market price, ${o.regularOnly ? 'regular US session only' : 'any open session'}, until ${bothTimes(o.deadlineMs)}.</p>
    <button class="btn btn--quiet" type="button" data-cancel="${o.id}"${cancelling !== null ? html` disabled` : ''}><span class="btn__label">${cancelling === o.id ? 'Cancelling…' : 'Cancel this order'}</span></button></div>` : ''}
  </li>`;
}

let drawnOrders = '';
function renderOrders(): void {
  const list = desk?.orders ?? [];
  const next = html`${list.map(orderHTML)}`;
  if (next.value !== drawnOrders) {
    drawnOrders = next.value;
    render(el.orders, next);
  }
  put(el.ordersNote, !bar.account() ? 'They show here once you connect a wallet.' : !desk?.coins ? 'Reading X Layer…' : list.length === SHOWN_ORDERS ? `The newest ${SHOWN_ORDERS}.` : list.length ? '' : 'No orders from this wallet yet.');

  const spare = excess();
  el.perm.hidden = !spare;
  if (spare) put(el.permText, `The contract may still take up to ${usd(spare.allowance)} ${spare.coin} from this wallet. Your open orders need ${usd(spare.needed)}.`);
}

/** A coin whose allowance is more than the open orders need. */
function excess(): { coin: Coin; allowance: bigint; needed: bigint } | null {
  if (!desk?.coins) return null;
  for (const c of ['USDG', 'USDC'] as const) {
    const needed = desk.committed[c];
    if (desk.coins[c].allowance > needed) return { coin: c, allowance: desk.coins[c].allowance, needed };
  }
  return null;
}

/** The next reopening, when the market is shut and a time is published. */
const reopensMs = () => (market?.stock === stock.id && market.state.state === 'shut' && !market.state.overdue ? market.state.reopenMs : null);

function marketWords(regularOnly: boolean): string {
  const m = market?.stock === stock.id ? market.state : null;
  if (!m || m.state === 'unknown') return '';
  if (m.state === 'open' && regularOnly && m.session !== 'regular') return ' The market is open now, but not in the regular US session.';
  if (m.state === 'open') return ' The market is open now, so it could fill within a minute or two.';
  const at = reopensMs();
  return at === null ? ' The market is shut.' : ` The market is shut until ${bothTimes(at)}.`;
}

type Step = 'connect' | 'allow' | 'place' | 'done';

/** Show one button, for the step the visitor is on, and mark the steps behind it. */
function showStep(step: Step): void {
  const order: Step[] = ['connect', 'allow', 'place', 'done'];
  const buttons: Record<Step, HTMLButtonElement> = { connect: el.connect, allow: el.allow, place: el.place, done: el.another };
  const focused = document.activeElement;
  for (const s of order) buttons[s].hidden = s !== step;
  // The button that was just pressed is gone: keep a keyboard user where they were.
  if (focused instanceof HTMLButtonElement && focused !== buttons[step] && Object.values(buttons).includes(focused)) buttons[step].focus();
  for (const li of el.steps.querySelectorAll<HTMLElement>('[data-step]')) {
    const at = order.indexOf(li.dataset.step as Step);
    li.toggleAttribute('data-done', at < order.indexOf(step));
    if (li.dataset.step === step) li.setAttribute('aria-current', 'step');
    else li.removeAttribute('aria-current');
  }
}

function renderForm(): void {
  const d = draft();
  const bad = typeof d === 'string';
  const c = coin();
  const free = desk?.coins ? freeBalance(desk, c) : null;
  put(el.coin, c);
  put(el.symbol, stock.symbol);
  put(el.amountNote, free !== null ? `This wallet has ${usd(free)} in ${c} to use. The most for one order is ${usd(desk!.maxOrder)}.` : desk ? `The most for one order is ${usd(desk.maxOrder)}.` : '');
  el.amount.setAttribute('aria-invalid', String(bad));
  put(el.optionsNow, `At most ${pct(Number(el.premium.value))} above the market price, ${el.session.value === 'regular' ? 'regular US session only' : 'any open session'}, kept for ${el.days.selectedOptions[0]!.text}`);

  const last = checked?.bySymbol[stock.symbol]?.feed?.price ?? null;
  const tokens = bad || last === null ? null : Number(d.amountIn) / 1e6 / last;
  put(el.get, tokens === null ? (checked || bad ? '—' : '…') : tokens.toLocaleString('en-US', { maximumFractionDigits: tokens < 1 ? 6 : 4 }));
  put(
    el.summary,
    bad ? '' : `Buys ${usd(d.amountIn)} of ${stock.name} once its market is open${d.regularOnly ? ' for the regular US session' : ''}, for no more than ${pct(d.maxPremiumBps)} above the market price, everything included. Expect to pay up to that. If it hasn’t bought by ${bothTimes(d.deadlineS * 1000)}, it ends.${marketWords(d.regularOnly)}`,
  );

  // Which button, and what stands in its way.
  const permission = bad || !desk?.coins ? null : allowanceFor(desk, c, d.amountIn);
  const reopen = reopensMs();
  let stop: string | null = null;
  if (stopped) stop = stopped;
  else if (!bar.account()) stop = null;
  else if (!desk?.coins || !matched) stop = readFailed ? 'Couldn’t read X Layer. Trying again.' : 'Reading X Layer…';
  else if (bad) stop = d;
  else if (free! < d.amountIn && !done) stop = `This wallet has ${usd(free!)} in ${c} to use, and the order needs ${usd(d.amountIn)}.`;
  else if (reopen !== null && d.deadlineS * 1000 <= reopen) stop = 'The order would end before the market reopens. Open Options and keep it for longer.';

  // A transaction in flight keeps its own button, whatever the numbers say meanwhile.
  const step: Step = done ? 'done' : !bar.account() ? 'connect' : placeTx?.state === 'pending' ? 'place' : allowTx?.state === 'pending' ? 'allow' : permission?.enough ? 'place' : 'allow';
  showStep(step);
  el.connect.disabled = !!stopped;
  gate([el.allow, el.place], null, stop);
  const busy = placeTx?.state === 'pending' || allowTx?.state === 'pending';
  if (done) {
    if (!el.hint.querySelector('a')) render(el.hint, html`Order placed. It’s in <a href="#yours">your orders</a>, and you can cancel it there until it buys.`);
  }
  else if (busy) put(el.hint, '');
  else if (stop || step === 'connect') put(el.hint, stop && stop !== stopped ? stop : '');
  else if (step === 'allow') put(el.hint, `Lets the contract use up to ${usd(permission!.needed)} ${c}${permission!.needed > (d as { amountIn: bigint }).amountIn ? ', for this order and the ones you have open' : ''}. It can only spend it on your orders. Next, you place the order.`);
  else put(el.hint, 'Last step. Nothing is spent until the order buys.');
}

function renderAll(): void {
  el.wallet.hidden = !bar.account();
  el.back.href = `/check?stock=${stock.id}`;
  el.stop.hidden = !stopped;
  put(el.stop, stopped);
  renderForm();
  renderOrders();
}

// ── reading ────────────────────────────────────────────────────────────────────────────────────

let timer: ReturnType<typeof setTimeout> | undefined;
let run = 0;
async function refresh(): Promise<void> {
  if (!live) return;
  clearTimeout(timer);
  const mine = ++run;
  const who = bar.account();
  const [d, m, same] = await Promise.allSettled([readDesk(who), readCheck(), matched || readMarketsMatch()]);
  if (mine !== run) return; // a newer read (another account, or after a transaction) is on its way
  if (d.status === 'fulfilled') {
    // RPCs can answer from different heights: a transaction just confirmed must not vanish again.
    if (!desk || !!desk.coins !== !!d.value.coins || d.value.block >= desk.block) desk = d.value;
    readFailed = false;
  } else readFailed = true;
  if (same.status === 'fulfilled') {
    matched = same.value;
    stopped = matched ? '' : 'This page and the contract disagree about which tokens to buy, so ordering is switched off.';
  }
  if (m.status === 'fulfilled') {
    checked = m.value;
    readMarket();
  }
  renderAll();
  if (!document.hidden) timer = setTimeout(() => void refresh(), POLL_MS);
}

let checked: Awaited<ReturnType<typeof readCheck>> | null = null;
function readMarket(): void {
  market = checked ? { stock: stock.id, state: judge(checked.bySymbol[stock.symbol]!, checked.blockMs).market } : null;
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(timer);
  else void refresh();
});

bar.onChange(() => {
  desk = null;
  done = false;
  allowTx?.reset();
  placeTx?.reset();
  renderAll();
  void refresh();
});

// ── writing ────────────────────────────────────────────────────────────────────────────────────

/** The wallet can switch accounts behind the page. Never send from an account the page isn't showing. */
async function sameAccount(): Promise<Address> {
  const now = (await loadWallet()).connectedAccount();
  if (!now || now.toLowerCase() !== bar.account()?.toLowerCase()) throw new Error('your wallet switched accounts. Disconnect and connect again');
  return now;
}

let asked: { coin: Coin; needed: bigint } | null = null;
allowTx = txAction(
  el.allow,
  async () => {
    await sameAccount();
    const d = draft();
    if (typeof d === 'string' || !desk) throw new Error('the form changed');
    asked = { coin: coin(), needed: allowanceFor(desk, coin(), d.amountIn).needed };
    return allow(asked.coin, asked.needed);
  },
  {
    status: el.allowStatus,
    after: (o) => {
      // Move on at once instead of offering the same step again until the next read. An older read can't undo it.
      if (desk?.coins && asked) {
        const { coin: c, needed } = asked;
        desk = { ...desk, block: Math.max(desk.block, o.block), coins: { ...desk.coins, [c]: { ...desk.coins[c], allowance: needed } } };
      }
      allowTx!.reset();
      renderAll();
      void refresh();
    },
  },
);

placeTx = txAction(
  el.place,
  async () => {
    await sameAccount();
    const d = draft();
    if (typeof d === 'string') throw new Error('the form changed');
    return place({ asset: stock, ...d });
  },
  {
    status: el.placeStatus,
    after: () => {
      done = true;
      allowTx!.reset();
      renderAll();
      void refresh();
    },
  },
);

const permTx = txAction(
  el.permBtn,
  async () => {
    await sameAccount();
    const spare = excess();
    if (!spare) throw new Error('nothing to lower');
    return allow(spare.coin, spare.needed);
  },
  {
    status: el.permStatus,
    after: () => {
      permTx.reset();
      void refresh();
    },
  },
);

el.orders.addEventListener('click', async (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-cancel]');
  if (!b || cancelling !== null) return;
  const id = Number(b.dataset.cancel);
  cancelling = id;
  renderOrders();
  put(el.cancelStatus, 'Waiting for the wallet and the chain…');
  try {
    await sameAccount();
    const o = await cancel(id);
    if (o.status === 'success') render(el.cancelStatus, html`Order ${id} cancelled: ${txLinkHTML(o.hash)}`);
    else put(el.cancelStatus, `Order ${id} wasn’t cancelled: the transaction reverted.`);
  } catch (err) {
    const why = txErrorName(err);
    put(el.cancelStatus, why === 'OrderNotOpen()' ? `Order ${id} has already filled or been cancelled.` : why === 'Rejected in wallet' ? 'Rejected in the wallet. Nothing was sent.' : `Order ${id} wasn’t cancelled: ${why}`);
  } finally {
    cancelling = null;
    renderOrders();
    void refresh();
  }
});

// ── inputs ─────────────────────────────────────────────────────────────────────────────────────

render(
  el.stocks,
  html`${CHECK_ASSETS.map(
    (a) => html`<label class="ck-stock"><input class="ck-stock__input visually-hidden" type="radio" name="stock" value="${a.id}"${a === stock ? html` checked` : ''}><span class="ck-stock__face"><span class="ck-stock__name">${a.name}</span><span class="ck-stock__symbol">${a.symbol}</span></span></label>`,
  )}`,
);
el.contract.innerHTML = REOPEN_ORDERS ? html`${addressLinkHTML(REOPEN_ORDERS)} on X Layer, reading MarketClock ${addressLinkHTML(MARKET_CLOCK)}`.value : 'Not deployed yet';

el.form.addEventListener('input', (e) => {
  const picked = CHECK_ASSETS.find((a) => (e.target as HTMLInputElement).name === 'stock' && a.id === (e.target as HTMLInputElement).value);
  if (picked) {
    stock = picked;
    readMarket();
    const q = new URLSearchParams(location.search);
    q.set('stock', stock.id);
    history.replaceState(history.state, '', `${location.pathname}?${q}${location.hash}`);
  }
  startOver();
});
/** A new order starts clean; a transaction still in flight keeps its own status line. */
function startOver(): void {
  done = false;
  for (const t of [allowTx!, placeTx!]) if (t.state !== 'pending') t.reset();
  renderAll();
}
el.another.addEventListener('click', startOver);
el.connect.addEventListener('click', () => el.wallet.querySelector<HTMLButtonElement>('[data-wallet-connect]')?.click());
el.connect.setAttribute('aria-haspopup', 'dialog');
el.form.addEventListener('submit', (e) => {
  e.preventDefault();
  el.amount.blur();
});

renderAll();
void refresh();
