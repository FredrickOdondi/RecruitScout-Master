import { describe, it, expect } from 'vitest';
import { jobId, indeedJobKey, clientKey, legacyJobId } from '../../src/shared/job-id';

const link = (tk: string) => `https://it.indeed.com/viewjob?jk=CBA85F1A8EE6774F&from=vjs&tk=${tk}&viewtype=embedded`;

describe('jobId', () => {
  it('gives an Indeed job the same id whatever tracking code its link carries', () => {
    expect(jobId(link('1k910u1b32260000'), 'AE', 'Chaberton', 'DRD')).toBe('in-cba85f1a8ee6774f-drd');
    expect(jobId(link('1k9136q5ojvl7800'), 'AE', 'Chaberton Italia srl', 'DRD')).toBe('in-cba85f1a8ee6774f-drd');
  });

  it('keeps one row per client', () => {
    expect(jobId(link('a'), 't', 'c', 'Relizont Milano')).toBe('in-cba85f1a8ee6774f-relizont-milano');
    expect(jobId(link('a'), 't', 'c', 'ETalentum Milan')).toBe('in-cba85f1a8ee6774f-etalentum-milan');
    expect(jobId(link('a'), 't', 'c', null)).toBe('in-cba85f1a8ee6774f');
    expect(jobId(link('a'), 't', 'c', '  ')).toBe('in-cba85f1a8ee6774f');
  });

  it('keeps the old id for other sites and Indeed links without a job number', () => {
    const url = 'https://www.trovolavoro.it/offerta/123';
    expect(jobId(url, 'Dev', 'Acme', 'DRD')).toBe(legacyJobId(url, 'Dev', 'Acme'));
    expect(jobId('https://it.indeed.com/jobs?q=dev', 'Dev', 'Acme')).toBe(legacyJobId('https://it.indeed.com/jobs?q=dev', 'Dev', 'Acme'));
  });
});

describe('parts', () => {
  it('reads jk only from Indeed links', () => {
    expect(indeedJobKey('https://es.indeed.com/viewjob?jk=1bc9fef18bbf3472')).toBe('1bc9fef18bbf3472');
    expect(indeedJobKey('https://evil.example/viewjob?jk=1bc9fef18bbf3472')).toBeNull();
    expect(indeedJobKey('not a url')).toBeNull();
  });

  it('turns client names into id parts', () => {
    expect(clientKey('YOURgroup')).toBe('yourgroup');
    expect(clientKey('Relizont — Merate!')).toBe('relizont-merate');
  });
});
