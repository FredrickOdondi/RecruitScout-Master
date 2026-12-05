import { describe, it, expect } from 'vitest';
import {
  chooseCompanyDomain, domainMatchesCompany, domainNamePart, companyWords, sameCompanyName,
} from '../../src/background/company-domain';

describe('domainMatchesCompany', () => {
  it('accepts a domain that is the company name', () => {
    expect(domainMatchesCompany('michaelpage.com', 'Michael Page')).toBe(true);
    expect(domainMatchesCompany('www.michaelpage.co.uk', 'Michael Page International')).toBe(true);
    expect(domainMatchesCompany('gigroup.com', 'GiGroup')).toBe(true);
    expect(domainMatchesCompany('gigroup.it', 'Gi Group S.p.A.')).toBe(true);
    expect(domainMatchesCompany('emilav.com', 'Emilav Srl')).toBe(true);
    expect(domainMatchesCompany('matchpeople.it', 'Match People srl')).toBe(true);
    expect(domainMatchesCompany('randstaditalia.it', 'Randstad')).toBe(true);
    expect(domainMatchesCompany('hays.it', 'Hays')).toBe(true);
    expect(domainMatchesCompany('vog-products.com', 'VOG PRODUCTS')).toBe(true);
  });

  it('rejects the wrong websites seen on the server', () => {
    expect(domainMatchesCompany('vigeland.museum.no', 'VIGEL SPA')).toBe(false);
    expect(domainMatchesCompany('syounika.jp', 'S&You')).toBe(false);
    expect(domainMatchesCompany('link.me', 'Michael Page')).toBe(false);
    expect(domainMatchesCompany('redwood.lincs.sch.uk', 'Waddi Srl')).toBe(false);
    expect(domainMatchesCompany('risorsecad.com', 'Risorse SpA')).toBe(false);
    expect(domainMatchesCompany('haysusa.com', 'Hays')).toBe(false);
    expect(domainMatchesCompany('hay.nsw.gov.au', 'Hays')).toBe(false);
  });
});

describe('chooseCompanyDomain', () => {
  it('Michael Page: keeps the exact Clearbit match over a Wikidata domain that is not the name', () => {
    expect(chooseCompanyDomain('Michael Page', {
      clearbit: { domain: 'michaelpage.com', matchedName: 'Michael Page' }, wikidata: 'link.me',
    }).domain).toBe('michaelpage.com');
  });

  it('rejects low-confidence Clearbit guesses for other companies', () => {
    expect(chooseCompanyDomain('VIGEL SPA', { clearbit: { domain: 'vigeland.museum.no', matchedName: 'Vigeland Museum' } }).domain).toBe('');
    expect(chooseCompanyDomain('S&You', { clearbit: { domain: 'syounika.jp', matchedName: 'Syounika' } }).domain).toBe('');
    // the name, but on a foreign ending, for a company Clearbit did not name
    expect(chooseCompanyDomain('SPORTMEDICA SRL', { clearbit: { domain: 'sportmedica.rs', matchedName: 'Sport Medica Beograd' } }).domain).toBe('');
  });

  it('still takes a low-confidence guess that is the company name on a usual ending', () => {
    expect(chooseCompanyDomain('Esseci Studi e Consulenze Srl', {
      clearbit: { domain: 'esseci.it', matchedName: 'Esseci' },
    }).domain).toBe('esseci.it');
  });

  it('Hays: a Wikidata domain that is not the name is not taken', () => {
    expect(chooseCompanyDomain('Hays', { clearbit: { domain: 'hay.nsw.gov.au', matchedName: 'Hay Shire' }, wikidata: 'haysusa.com' }).domain).toBe('');
  });

  it('keeps the good cases', () => {
    expect(chooseCompanyDomain('Emilav Srl', { clearbit: { domain: 'emilav.com', matchedName: 'Emilav' } }).domain).toBe('emilav.com');
    expect(chooseCompanyDomain('Gi Group', { clearbit: { domain: 'gigroup.com', matchedName: 'Gi Group' }, wikidata: 'gigroup.com' }).domain).toBe('gigroup.com');
    expect(chooseCompanyDomain('Hays', { wikidata: 'hays.com' }).domain).toBe('hays.com');
    // a confident, exact name whose domain is not the name (brands, initials)
    expect(chooseCompanyDomain('Ferrovie dello Stato Italiane', {
      clearbit: { domain: 'fsitaliane.it', matchedName: 'Ferrovie dello Stato Italiane' },
    }).domain).toBe('fsitaliane.it');
  });
});

describe('names', () => {
  it('drops legal forms, filler and accents', () => {
    expect(companyWords('Risorse S.p.A.')).toEqual(['risorse']);
    expect(companyWords('Società Elettrica Srl')).toEqual(['societa', 'elettrica']);
  });

  it('compares names for the saved-domain table', () => {
    expect(sameCompanyName('Risorse SpA', 'risorse s.r.l.')).toBe(true);
    expect(sameCompanyName('Risorse SpA', 'risorse in crescita')).toBe(false);
    expect(sameCompanyName('Waddi Srl', 'waddington primary school')).toBe(false);
  });

  it('finds the name part of a domain', () => {
    expect(domainNamePart('https://www.acme.co.uk/about')).toBe('acme');
    expect(domainNamePart('waddingtonps.wa.edu.au')).toBe('waddingtonps');
    expect(domainNamePart('vigeland.museum.no')).toBe('museum');
  });
});
