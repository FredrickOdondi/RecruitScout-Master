import { SalaryInfo, SalaryPeriod } from './types';

/**
 * Reads and writes salaries: Italian, Spanish and English ads, European and
 * American numbers ("28.000 €", "$28,000", "28k").
 *
 * An amount only counts with a currency (or "RAL") next to it, and a period is
 * only given when the ad states one. No salary is better than a wrong one.
 */

const SYMBOLS: Record<string, string> = { USD: '$', EUR: '€', GBP: '£', CAD: 'C$', AUD: 'A$', JPY: '¥', INR: '₹', CHF: 'CHF ' };

const NUMBER = String.raw`\d{1,3}(?:[.,'\u00a0\u202f ]\d{3})+(?!\d)(?:[.,]\d{1,2}(?!\d))?|\d+(?:[.,]\d{1,2}(?!\d))?`;
const AMOUNT = String.raw`(${NUMBER})\s?(k\b|mila\b)?(?:,-)?`;
const CURRENCY = String.raw`(?:C\$|A\$|[€$£¥₹]|\b(?:euros?|EUR|USD|GBP|CAD|AUD|CHF)\b)`;
const TO = String.raw`\s*(?:[-–—/]|\b(?:ad?|ed?(?:\s+(?:i|gli))?|ai|agli|to|and|y|hasta|fino\s+ad?)\b)\s*`;

/** One amount, or two joined as a range, with the currency on any side of either. */
const MONEY = new RegExp(
  String.raw`(?<![\d.,])(${CURRENCY})?\s?${AMOUNT}\s?(${CURRENCY})?(?:${TO}(${CURRENCY})?\s?${AMOUNT}(?![\d%])\s?(${CURRENCY})?)?`, 'gi');

const PERIODS: [SalaryPeriod, RegExp][] = [
  ['hourly', /all['’]\s?ora\b|\bl['’]ora\b|\borari[aoe]?\b|\b(?:per|por|a|la|an)\s+(?:ora|hora|hour)\b|\bhourly\b|\/\s?(?:h|hr|ora|hora|hour)\b/i],
  ['daily', /\b(?:al|per)\s+giorno\b|\bgiornalier[aoi]\b|\b(?:per|a)\s+day\b|\bdaily\b|\b(?:al|por)\s+d[ií]a\b|\/\s?(?:day|giorno|gg)\b/i],
  ['weekly', /\b(?:a|alla|per)\s+settimana\b|\bsettimanal[ei]\b|\b(?:per|a)\s+week\b|\bweekly\b|\b(?:a la|por)\s+semana\b|\/\s?(?:week|wk|settimana)\b/i],
  ['monthly', /\b(?:al|per)\s+mese\b|\bmensil[ei]\b|\b(?:per|a)\s+month\b|\bmonthly\b|\b(?:al|por)\s+mes\b|\bmensual(?:es)?\b|\/\s?(?:mese|mes|month|mo)\b/i],
  ['yearly', /all['’]\s?anno\b|\bl['’]anno\b|\bannu[aeoi]\b|\bannual[ei]?(?:es|ly)?\b|\b(?:per|a)\s+year\b|\byearly\b|\bper\s+anno\b|\b(?:al|por)\s+a[ñn]o\b|\bR\.?A\.?L\b|\/\s?(?:anno|a[ñn]o|year|yr)\b/i],
];

const PAY_WORDS = /\bR\.?A\.?L\b|retribu|stipendi|compens[oi]\b|\bpaga\b|salari|\bsalary\b|\bwages?\b|\bpay\b|remunera|\brimborso\s+(?:mensile|spese\s+di\s+stage)|indennit[àa]\s+(?:di\s+)?(?:stage|tirocinio|mensile|partecipazione)|\blord[ioae]\b|\bnett[ioae]\b|\bsueldo\b|\bbrut[oa]s?\b|\bgross\b/i;
const NOT_PAY = /buon[oi]\s|ticket|welfare|premi[oa]?\b|bonus|benefit|fatturat|ricav|budget|incentiv|provvigion|commission|milion|million|miliard|billion|\bmln\b|\bmld\b|revenue|turnover|\bcapital|investiment|investment|sconto|voucher|contribut|finanziament|dietas|trasfert[ae]\s|rimborso\s+(?:chilometric|km|spese\s+(?:viaggi|auto))/i;

/** Believable amounts in a description, where a number near a pay word can be anything. */
const LIMITS: Record<SalaryPeriod, [number, number]> = {
  hourly: [4, 200], daily: [20, 1500], weekly: [100, 6000], monthly: [250, 25000], yearly: [8000, 500000],
};

/** "28.000", "28,000", "1.500,50" and "8,50" as numbers. */
export function parseAmount(text: string): number {
  const s = text.replace(/['\s\u00a0\u202f]/g, '');
  const decimal = /[.,]\d{1,2}$/.exec(s);
  const whole = (decimal ? s.slice(0, decimal.index) : s).replace(/[.,]/g, '');
  return Number(decimal ? `${whole}.${decimal[0].slice(1)}` : whole);
}

function currencyCode(text: string): string {
  const t = text.toUpperCase();
  if (t.startsWith('EURO')) return 'EUR';
  return Object.keys(SYMBOLS).find(code => t === code || t === SYMBOLS[code].trim()) || 'EUR';
}

/** The period named nearest after the amount, or else just before it. */
function findPeriod(before: string, after: string): SalaryPeriod | undefined {
  let best: { period: SalaryPeriod; at: number } | undefined;
  for (const [period, words] of PERIODS) {
    const at = after.search(words);
    if (at >= 0 && (!best || at < best.at)) best = { period, at };
  }
  if (best) return best.period;
  for (const [period, words] of PERIODS) {
    let at = -1;
    for (const m of before.matchAll(new RegExp(words.source, 'gi'))) at = m.index!;
    if (at >= 0 && (!best || at > best.at)) best = { period, at };
  }
  return best?.period;
}

function findSalary(text: string, isDescription: boolean): SalaryInfo | null {
  const clean = text.replace(/\s+/g, ' ');
  for (const m of clean.matchAll(MONEY)) {
    const [all, cur1, a, kA, cur2, cur3, b, kB, cur4] = m;
    const start = m.index!;
    const end = start + all.length;
    const before = clean.slice(Math.max(0, start - 60), start);
    // Up to the end of the sentence or list item the amount is in
    const after = clean.slice(end, end + 45).split(/[;•]|\.\s|\s[-–]\s/)[0];
    const currency = cur1 || cur2 || cur3 || cur4;
    const isRal = /\bR\.?A\.?L\b[^\d]{0,30}$/i.test(before);
    if (!currency && !isRal) continue;

    let min = parseAmount(a) * (kA ? 1000 : 1);
    let max = b === undefined ? min : parseAmount(b) * (kB ? 1000 : 1);
    // "28-35k" and "28/35.000": the thousands are only written once
    if (b !== undefined && min < 1000 && max >= 1000 && min * 1000 <= max) min *= 1000;
    // "RAL 28-35"
    if (isRal && max < 1000) { min *= 1000; max *= 1000; }
    // €0,10 and €1 are fillers for a pay the employer did not want to state
    if (!min || max <= 1 || max < min) continue;

    const period = findPeriod(before.slice(-40), after);
    if (isDescription) {
      // What follows a "+" or "Benefit:" comes on top of the pay
      const extra = after.slice(0, 25).split(/\+|\bbenefit/i)[0];
      if (NOT_PAY.test(before.slice(-35)) || NOT_PAY.test(extra)) continue;
      if (!period && !PAY_WORDS.test(before)) continue;
      if (period && !PAY_WORDS.test(before + ' ' + after)) continue;
      const [low, high] = period ? LIMITS[period] : [LIMITS.monthly[0], LIMITS.yearly[1]];
      if (min < low || max > high) continue;
    }

    const salary: SalaryInfo = {
      min, max, currency: currency ? currencyCode(currency) : 'EUR', period,
      raw: isDescription ? before + all + clean.slice(end, end + 45) : text,
    };
    if (b === undefined) {
      if (/\b(?:da|dai|from|desde|a\s+partire\s+da|starting\s+at|minimo|almeno)\s*$/i.test(before)) delete salary.max;
      else if (/\b(?:fino\s+ad?|up\s+to|hasta|massimo|max\.?)\s*$/i.test(before)) delete salary.min;
    }
    return salary;
  }
  return null;
}

/** The salary in a short label, such as the one on a job card. */
export function parseSalary(text: string | null | undefined): SalaryInfo | null {
  return text ? findSalary(text, false) : null;
}

/** The salary in a job description: only an amount the text presents as pay. */
export function parseSalaryInDescription(text: string | null | undefined): SalaryInfo | null {
  return text ? findSalary(text, true) : null;
}

/** A salary saved in this browser, read again from its text: older versions misread European numbers. */
export function rereadSalary(saved: SalaryInfo | null | undefined): SalaryInfo | undefined {
  if (typeof saved?.raw !== 'string') return saved ?? undefined;
  return (saved.raw.length < 100 ? parseSalary(saved.raw) : parseSalaryInDescription(saved.raw)) ?? undefined;
}

const PERIOD_TEXT: Record<SalaryPeriod, string> = {
  hourly: 'per hour', daily: 'per day', weekly: 'per week', monthly: 'per month', yearly: 'per year',
};

/**
 * "€28,000 - €35,000 per year": the one way a salary is written, in the database, sheets and exports.
 * Jobs from the database already have it as text, which is kept as it is.
 */
export function formatSalary(salary: SalaryInfo | string | null | undefined): string {
  if (!salary) return '';
  if (typeof salary === 'string') return salary;
  const symbol = salary.currency ? SYMBOLS[salary.currency.toUpperCase()] ?? `${salary.currency} ` : '';
  const money = (n: number) => symbol + n.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });
  const { min, max } = salary;
  let text = '';
  if (min && max) text = min === max ? money(min) : `${money(min)} - ${money(max)}`;
  else if (min) text = `From ${money(min)}`;
  else if (max) text = `Up to ${money(max)}`;
  if (!text) return typeof salary.raw === 'string' ? salary.raw : '';
  return salary.period ? `${text} ${PERIOD_TEXT[salary.period]}` : text;
}
