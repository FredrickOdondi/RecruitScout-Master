/** Made-up jobs for the tests. */
export function createMockJob(overrides: Partial<any> = {}): any {
  return {
    id: 'test-job-1',
    title: 'Software Engineer',
    company: 'Tech Company',
    location: 'San Francisco, CA',
    employmentType: 'full-time',
    url: 'https://example.com/job/123',
    description: 'Test job description',
    source: 'example.com',
    extractedAt: new Date().toISOString(),
    ...overrides,
  };
}

export function createMockJobs(count: number = 5): any[] {
  return Array.from({ length: count }, (_, i) => createMockJob({
    id: `test-job-${i}`,
    title: `Job ${i + 1}`,
  }));
}
