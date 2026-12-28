import { describe, expect, it } from 'vitest';
import { toRow } from '../../scripts/sheets-sync.mjs';
import { CSVExporter } from '../../src/lib/export/csv-exporter';
import { XLSXExporter } from '../../src/lib/export/xlsx-exporter';
import { cloudValue } from '../../src/popup/components/ExportTab';
import { IndeedExtractor } from '../../src/content/extraction/indeed-extractor';
import { formatSalary, parseAmount, parseSalary, parseSalaryInDescription, rereadSalary } from '../../src/shared/salary';

const label = (text: string) => formatSalary(parseSalary(text));
const inAd = (text: string) => formatSalary(parseSalaryInDescription(text));

describe('parseAmount', () => {
  it.each([['28.000', 28000], ['28,000', 28000], ['1.500,50', 1500.5], ['1,500.50', 1500.5], ['900,00', 900], ['8,5', 8.5], ['28 000', 28000], ['1.200.000', 1200000]])(
    '%s', (text, value) => expect(parseAmount(text)).toBe(value));
});

describe('salary on a job card', () => {
  it.each([
    ['1.500 € - 2.000 € al mese', '€1,500 - €2,000 per month'],
    ["Da 28.000 € all'anno", 'From €28,000 per year'],
    ['Fino a 1.800 € al mese', 'Up to €1,800 per month'],
    ["8 € - 10 € all'ora", '€8 - €10 per hour'],
    ['30.000 €-35.000 € all’anno', '€30,000 - €35,000 per year'],
    ['€900,00 al mese', '€900 per month'],
    ["20.950,34 € all'anno", '€20,950.34 per year'],
    ['150 € al giorno', '€150 per day'],
    ['24.000 € - 28.000 € al año', '€24,000 - €28,000 per year'],
    ['Desde 1.200 € al mes', 'From €1,200 per month'],
    ['$50,000 - $60,000 a year', '$50,000 - $60,000 per year'],
    ['RAL 28-35k', '€28,000 - €35,000 per year'],
    ['28.000 €', '€28,000'], // no period stated, none made up
    ['Tempo pieno', ''],
    ['3 posizioni aperte', ''],
    ["€0,10 all'ora", ''],
  ])('%s', (text, expected) => expect(label(text)).toBe(expected));
});

describe('salary in a description', () => {
  it.each([
    ['Contratto di lavoro: Tempo pieno Retribuzione: €900,00 - €1.200,00 al mese Benefit: Buoni pasto', '€900 - €1,200 per month'],
    ['Pacchetto retributivo: RAL indicativa tra € 30.000 e € 38.000, da definire', '€30,000 - €38,000 per year'],
    ['RAL fissa stimata tra i 70.000 e gli 80.000 euro, MBO pari al 10%', '€70,000 - €80,000 per year'],
    ['RAL di circa € 50.000 + provvigioni', '€50,000 per year'],
    ['Retribuzione: a partire da €1.600,00 al mese Domande', 'From €1,600 per month'],
    ['Buoni pasto da 8 € al giorno. Retribuzione: 1.400 € al mese', '€1,400 per month'],
    ['Azienda con un fatturato di 5.000.000 € e 120 dipendenti', ''],
    ['Welfare aziendale di 1.000 € annui', ''],
    ['Orario 08:30-17:30, 5 giorni, 3 anni di esperienza, CCNL Commercio 14 mensilità', ''],
  ])('%s', (text, expected) => expect(inAd(text)).toBe(expected));
});

describe('rereadSalary', () => {
  it('corrects what an older version saved', () => {
    expect(formatSalary(rereadSalary({ min: 1.5, max: 1.5, currency: 'EUR', period: 'yearly', raw: '1.500 € - 2.000 € al mese' }))).toBe('€1,500 - €2,000 per month');
    expect(rereadSalary({ min: 3, max: 3, currency: 'USD', period: 'yearly', raw: 'Cerchiamo 3 persone. '.repeat(20) })).toBeUndefined();
  });
  it('keeps what this version saved', () => {
    for (const s of [parseSalary("Da 28.000 € all'anno"), parseSalaryInDescription('Offriamo un contratto a tempo indeterminato. '.repeat(4) + 'Retribuzione: €900,00 - €1.200,00 al mese Benefit: Buoni pasto')]) {
      expect(formatSalary(rereadSalary(s))).toBe(formatSalary(s));
      expect(formatSalary(s)).not.toBe('');
    }
  });
});

describe('from the Indeed page to the sheet', () => {
  it('keeps the range and period, as text an Italian sheet cannot turn into another number', () => {
    const result = { title: 'Cuoco', company: 'Rossi', formattedLocation: 'Milano', viewJobLink: '/viewjob?jk=1', salarySnippet: { text: '1.500 € - 2.000 € al mese' } };
    const script = document.createElement('script');
    script.type = 'text/plain';
    script.textContent = `window.mosaic.providerData["mosaic-provider-jobcards"]=${JSON.stringify({ metaData: { mosaicProviderJobCardsModel: { results: [result, { ...result, title: 'Barista', salarySnippet: undefined }] } } })};`;
    document.body.append(script);
    const [cuoco, barista] = IndeedExtractor.extractAllJobs();
    script.remove();
    expect(formatSalary(cuoco.salary)).toBe('€1,500 - €2,000 per month');
    expect(formatSalary(barista.salary)).toBe('');
    expect(toRow({ salary: '€28,000' })[8]).toBe("'€28,000");
  });
});

describe('exports', () => {
  const saved = '€1,500 - €2,000 per month';
  const job = (salary: any) => ({ id: '1', title: 'Cuoco', company: 'Rossi', url: 'u', source: 'indeed', extractedAt: '', salary }) as any;
  it.each([
    ['a database job on the Export page', saved],
    ['a database job in the assistant', { raw: saved }],
    ['a job just scraped', { min: 1500, max: 2000, currency: 'EUR', period: 'monthly', raw: '1.500 € - 2.000 € al mese' }],
  ])('keep the salary of %s', (_, salary) => {
    const options = { fields: ['title', 'salary'] as any };
    expect(CSVExporter.export([job(salary)], options)).toContain(`Cuoco,"${saved}"`);
    expect(XLSXExporter.exportAsExcelXML([job(salary)], options)).toContain(saved);
    expect(XLSXExporter.export([job(salary)], options)).toContain(saved);
  });
  it('find database columns whatever their capitals', () => {
    const row = { title: 'Cuoco', companydomain: 'rossi.it', dateposted: '2026-12-28', employmenttype: 'full-time', salary: saved } as any;
    expect(['title', 'companyDomain', 'datePosted', 'employmentType', 'salary', 'location'].map(f => cloudValue(row, f)))
      .toEqual(['Cuoco', 'rossi.it', '2026-12-28', 'full-time', saved, '']);
  });
  it('leave it empty when there is none', () => {
    expect(CSVExporter.export([job(undefined)], { fields: ['title', 'salary'] as any })).toContain('Cuoco,\n');
  });
});
