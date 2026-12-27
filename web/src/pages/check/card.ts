/**
 * The picture a visitor can share: 1600×900 on a canvas, always Street ink. While the market is shut the cat in the
 * box is half drawn and half dashed (the token trades, the market doesn't); while it is open the cat is whole and
 * the box is open. The art is Curb's own (videos/curb-launch/social/src/curb-18-box.html). Colours come from tokens.css.
 */
import { cssVar } from '../../ui/tokens';

export interface CardData {
  name: string;
  open: boolean;
  token: string;
  tokenNote: string;
  last: string;
  lastNote: string;
  /** e.g. "Right now the token is 0.69% above the last market price." */
  gap: string;
  boxTop: string;
  boxMain: string;
  /** top-left label, e.g. "Sun 27 Dec 2026" */
  date: string;
}

export const CARD_W = 1600;
export const CARD_H = 900;
const MID = CARD_W / 2;

/** Loaded here under its own name: in fonts.css an arrows-only "Bodoni Moda" face can win over the roman letters. */
const DISPLAY = '"Curb Card Bodoni", "Bodoni Moda", "Times New Roman", serif';
const TEXT = '"Libre Franklin", Arial, sans-serif';
const DATA = '"Martian Mono", "Courier New", monospace';

const CAT =
  'M800 432 C818 432 834 434 848 438 L888 376 C893 369 902 371 904 380 L918 470 C932 492 938 516 934 542 C928 580 904 606 872 618 C896 634 912 660 918 700 L682 700 C688 660 704 634 728 618 C696 606 672 580 666 542 C662 516 668 492 682 470 L696 380 C698 371 707 369 712 376 L752 438 C766 434 782 432 800 432 Z';

/** Every face the card uses. Resolves even if one fails: the fallback stack still draws. */
export async function loadCardFonts(): Promise<void> {
  if (!document.fonts) return;
  for (const [file, style] of [['bodoni-moda', 'normal'], ['bodoni-moda-italic', 'italic']] as const) {
    document.fonts.add(new FontFace('Curb Card Bodoni', `url(/fonts/${file}.woff2) format("woff2")`, { style, weight: '400 900' }));
  }
  await Promise.allSettled(
    [`500 100px ${DISPLAY}`, `italic 500 100px ${DISPLAY}`, `400 30px ${TEXT}`, `400 20px ${DATA}`, `700 40px ${DATA}`].map((f) => document.fonts.load(f)),
  );
}

export function drawCard(canvas: HTMLCanvasElement, d: CardData): void {
  const c = canvas.getContext('2d');
  if (!c) return;
  const ink = cssVar('--ink');
  const ivory = cssVar('--ivory');
  const amber = cssVar('--streetlamp');
  const slate = cssVar('--slate');

  const fill = (path: string | Path2D, colour: string, alpha = 1) => {
    c.globalAlpha = alpha;
    c.fillStyle = colour;
    c.fill(typeof path === 'string' ? new Path2D(path) : path);
    c.globalAlpha = 1;
  };
  const stroke = (path: string, colour: string, width: number, dash: number[] = []) => {
    c.strokeStyle = colour;
    c.lineWidth = width;
    c.setLineDash(dash);
    c.stroke(new Path2D(path));
    c.setLineDash([]);
  };
  const spacing = (px: number) => {
    if ('letterSpacing' in c) c.letterSpacing = `${px}px`;
  };
  const text = (s: string, x: number, y: number, font: string, colour: string, align: CanvasTextAlign = 'left', track = 0, alpha = 1) => {
    c.font = font;
    spacing(track);
    c.textAlign = align;
    c.fillStyle = colour;
    c.globalAlpha = alpha;
    c.fillText(s, x, y);
    c.globalAlpha = 1;
    spacing(0);
  };

  c.reset?.();
  c.textBaseline = 'alphabetic';
  c.lineCap = 'round';
  c.lineJoin = 'round';

  // ground, dot grid, lamplight behind the box
  c.fillStyle = ink;
  c.fillRect(0, 0, CARD_W, CARD_H);
  c.fillStyle = ivory;
  c.globalAlpha = 0.07;
  for (let y = 30; y < CARD_H; y += 60) for (let x = 30; x < CARD_W; x += 60) c.fillRect(x - 1, y - 1, 2, 2);
  c.globalAlpha = 1;
  c.save();
  c.translate(MID, 594);
  c.scale(544, 468);
  const lamp = c.createRadialGradient(0, 0, 0, 0, 0, 1);
  lamp.addColorStop(0, amber);
  lamp.addColorStop(1, `${amber}00`); // the token is a six-digit hex: same colour, no alpha
  c.globalAlpha = d.open ? 0.26 : 0.18;
  c.fillStyle = lamp;
  c.fillRect(-1, -1, 2, 2);
  c.restore();

  // frame and corner labels
  c.lineCap = 'butt';
  c.lineJoin = 'miter';
  for (const p of ['M44 70 V45 H70', 'M1530 45 H1555 V70', 'M44 830 V855 H70', 'M1530 855 H1555 V830']) stroke(p, ivory, 2);
  c.lineCap = 'round';
  c.lineJoin = 'round';
  const small = `400 17px ${DATA}`;
  text('CURB', 84, 86, `700 17px ${DATA}`, ivory, 'left', 2);
  text(d.date.toUpperCase(), 168, 86, small, ivory, 'left', 2, 0.62);
  text('CURB.MARKETS/CHECK', 84, 826, small, ivory, 'left', 2);
  text('X LAYER · CHAIN 196', 1516, 826, small, ivory, 'right', 2, 0.62);

  // headline: roman ivory + italic amber, shrunk to fit
  const [roman, italic] = d.open ? [`${d.name}’s box `, 'is open.'] : ['Schrödinger’s ', `${d.name}.`];
  let size = 128;
  const widths = (): [number, number] => {
    c.font = `500 ${size}px ${DISPLAY}`;
    const a = c.measureText(roman).width;
    c.font = `italic 500 ${size}px ${DISPLAY}`;
    return [a, c.measureText(italic).width];
  };
  let [a, b] = widths();
  while (a + b > 1360 && size > 60) {
    size -= 2;
    [a, b] = widths();
  }
  const left = MID - (a + b) / 2;
  text(roman, left, 214, `500 ${size}px ${DISPLAY}`, ivory);
  text(italic, left + a, 214, `italic 500 ${size}px ${DISPLAY}`, amber);
  text(d.open ? 'The token is trading. So is the market.' : 'The token is trading. The market is shut.', MID, 282, `400 31px ${TEXT}`, ivory, 'center', 0, 0.74);
  text(d.gap, MID, 325, `400 31px ${TEXT}`, ivory, 'center', 0, 0.96);

  drawCat(c, d.open, { ink, ivory, amber, slate }, fill, stroke);

  // the box label
  text(d.boxTop, MID, 717, `600 19px ${DATA}`, ink, 'center', 1.5);
  let label = 31;
  c.font = `700 ${label}px ${DATA}`;
  while (c.measureText(d.boxMain).width > 340 && label > 18) c.font = `700 ${(label -= 1)}px ${DATA}`;
  text(d.boxMain, MID, 759, `700 ${label}px ${DATA}`, ink, 'center');

  // the two sides
  const side = (x: number, align: CanvasTextAlign, k: string, s: string, colour: string, n: string, note: string) => {
    text(k, x, 458, `400 21px ${DATA}`, slate, align, 2.9);
    text(s, x, 551, `500 84px ${DISPLAY}`, colour, align);
    text(n, x, 630, `700 46px ${DATA}`, ivory, align);
    text(note, x, 669, `400 22px ${TEXT}`, slate, align);
  };
  side(110, 'left', 'THE TOKEN', 'Trading', amber, d.token, d.tokenNote);
  side(1490, 'right', 'THE MARKET', d.open ? 'Open' : 'Shut', ivory, d.last, d.lastNote);
  text('Curb has no coin. This isn’t one.', MID, 829, `400 21px ${TEXT}`, slate, 'center');
}

type Fill = (path: string | Path2D, colour: string, alpha?: number) => void;
type Stroke = (path: string, colour: string, width: number, dash?: number[]) => void;

function drawCat(c: CanvasRenderingContext2D, open: boolean, k: { ink: string; ivory: string; amber: string; slate: string }, fill: Fill, stroke: Stroke): void {
  /** The solid half: flap, ear, eye, muzzle, whiskers. Drawn on the left; mirrored when the cat is whole. */
  const solidHalf = () => {
    const flap = 'M600 660 L520 606 L602 590 L660 646';
    fill(flap, k.ink);
    fill(flap, k.ivory, 0.06);
    stroke(flap, k.amber, 4);
    c.save();
    c.beginPath();
    c.rect(0, 0, MID + 0.5, CARD_H);
    c.clip();
    fill(CAT, k.ivory);
    fill('M700 402 L710 452 L738 444 Z', k.amber, 0.85);
    fill('M706 528 C716 500 756 498 770 530 C756 552 720 554 706 528 Z', k.amber);
    fill(ellipse(740, 528, 8, 20), k.ink);
    fill(ellipse(744, 519, 4, 4), k.ivory);
    stroke('M800 572 V575 C792 590 774 590 768 580', k.ink, 3);
    fill('M784 556 L816 556 L800 572 Z', k.amber);
    c.restore();
    stroke('M676 560 L606 548', k.ivory, 3);
    stroke('M678 574 L610 582', k.ivory, 3);
  };
  const solidPaw = () => {
    fill('M700 684 C700 654 748 654 748 684 C748 694 700 694 700 684 Z', k.ivory);
    stroke('M716 672 L716 688 M732 672 L732 688', k.ink, 3);
  };
  const mirrored = (draw: () => void) => {
    c.save();
    c.translate(CARD_W, 0);
    c.scale(-1, 1);
    draw();
    c.restore();
  };

  solidHalf();
  if (open) mirrored(solidHalf);
  else {
    stroke('M1000 660 L1080 606 L998 590 L940 646', k.slate, 4, [10, 10]);
    c.save();
    c.beginPath();
    c.rect(MID, 0, MID, CARD_H);
    c.clip();
    fill(CAT, k.ink);
    fill(CAT, k.ivory, 0.02);
    stroke(CAT, k.slate, 4, [10, 10]);
    stroke('M842 512 L880 546 M880 512 L842 546', k.slate, 5);
    stroke('M800 574 C808 590 826 590 832 580', k.slate, 3);
    fill('M784 556 L816 556 L800 572 Z', k.slate);
    c.restore();
    stroke('M924 560 L994 548', k.slate, 3, [7, 9]);
    stroke('M922 574 L990 582', k.slate, 3, [7, 9]);
    stroke('M800 434 V658', k.ink, 3);
  }

  fill('M600 660 L1000 660 L984 800 L616 800 Z', k.amber);
  fill('M600 660 L1000 660 L998 676 L602 676 Z', k.ink, 0.18);
  solidPaw();
  if (open) mirrored(solidPaw);
  else {
    const paw = 'M852 684 C852 654 900 654 900 684 C900 694 852 694 852 684 Z';
    fill(paw, k.ink);
    stroke(paw, k.slate, 3, [7, 6]);
  }
}

function ellipse(x: number, y: number, rx: number, ry: number): Path2D {
  const p = new Path2D();
  p.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  return p;
}

export function cardBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('no picture'))), 'image/png'));
}
