import { defineManifest } from '@crxjs/vite-plugin';
import packageJson from './package.json';

export default defineManifest({
  manifest_version: 3,
  name: 'RecruitScout - Job Data Extractor',
  version: packageJson.version,
  // Fixes the extension's ID to gajoiiobkogkdboceidieeioggjenehp on every computer.
  // Without it Chrome makes the ID from the folder path, and Google only signs in the ID
  // registered for the client_id below. This is the public half; it is not a secret.
  key: 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAy0NMy+vIQ09NV8aMepekoxSZrax9RHqduOIIn0bAGqxbezXAtpcENExigQhLMzhfy4sELAH+PWui19C7eyldk9Xa2gZUvNJUvfI0Hk6Jy5SXGrgdT5eCPwCLUd8WDCxtkbBQTrnhvG9ioPx6WAAy27AKjm8K47cOaRDXT3lXxWFBw63nY+E6Ck/HpMdli7aFkgfeOZpi2WYOzidW4m6LSftljxeG87TfoBU5gzFlwUWrzUhPHs8bS5IUTPLiFnn2D2ZPmjLeBFGxefcpXlEJEkmrIlbXJ/Y6qmx7SI+wxdIFr6qNLWuW6h82spyTJSJjtOujH0Y1DPXL6O3tkUtFAQIDAQAB',
  description: 'Extract job listing data from any job board website with a single click. Supports LinkedIn, Indeed, Glassdoor, and 20+ other platforms.',
  permissions: [
    'storage',
    'unlimitedStorage', // rows held for a Google Sheet must not be lost to the 10 MB limit
    'activeTab',
    'tabs',
    'scripting',
    'offscreen',
    'alarms',
    'identity',
    'cookies'
  ],
  oauth2: {
    client_id: '115904503078-uo6086fg23p32frupfkqsgg6432nps2r.apps.googleusercontent.com',
    scopes: [
      'https://www.googleapis.com/auth/spreadsheets',
      'https://www.googleapis.com/auth/drive.readonly'
    ]
  },
  host_permissions: [
    'https://www.linkedin.com/*',
    '*://*.indeed.com/*',
    '*://*.indeed.it/*',
    '*://*.indeed.co.uk/*',
    '*://*.trovolavoro.com/*',
    '*://*.trovolavoro.it/*',
    'https://www.glassdoor.com/*',
    'https://www.monster.com/*',
    'https://www.ziprecruiter.com/*',
    'https://www.careerbuilder.com/*',
    'https://www.simplyhired.com/*',
    'https://www.jobs.net/*',
    'https://www.jobrapido.com/*',
    'https://www.neuvoo.com/*',
    'https://www.snagajob.com/*',
    'https://www.dice.com/*',
    'https://www.guru.com/*',
    'https://www.upwork.com/*',
    'https://www.freelancer.com/*',
    'https://jobs.careers.microsoft.com/*',
    'https://careers.google.com/*',
    'https://careers.apple.com/*',
    'https://jobs.netflix.com/*',
    'https://amazon.jobs/*',
    'http://localhost:5173/*',
    'http://72.60.215.34/*',
    'http://72.60.215.34:8000/*',
    'https://supabase.72-60-215-34.sslip.io/*',
    'https://next-api.useplunk.com/*',
    'https://sheets.googleapis.com/*',
    'https://www.googleapis.com/*',
    'https://api.openai.com/*',
    'https://autocomplete.clearbit.com/*',
    'https://qyceqgttvvairnaxwicm.supabase.co/*',
    'https://*.supabase.co/*',
    'https://www.wikidata.org/*',
    'https://html.duckduckgo.com/*'
  ],
  background: {
    service_worker: 'src/background/service-worker.ts',
    type: 'module'
  },
  content_scripts: [
    {
      matches: [
        'https://www.linkedin.com/*',
        '*://*.indeed.com/*',
        '*://*.indeed.it/*',
        '*://*.indeed.co.uk/*',
        '*://*.trovolavoro.com/*',
        '*://*.trovolavoro.it/*',
        'https://www.glassdoor.com/*',
        'https://www.monster.com/*',
        'https://www.ziprecruiter.com/*',
        'https://www.careerbuilder.com/*',
        'https://www.simplyhired.com/*',
        'https://www.jobs.net/*',
        'https://www.jobrapido.com/*',
        'https://www.neuvoo.com/*',
        'https://www.snagajob.com/*',
        'https://www.dice.com/*',
        'https://www.guru.com/*',
        'https://www.upwork.com/*',
        'https://www.freelancer.com/*',
        'https://jobs.careers.microsoft.com/*',
        'https://careers.google.com/*',
        'https://careers.apple.com/*',
        'https://jobs.netflix.com/*',
        'https://www.amazon.jobs/*',
        'http://localhost:5173/*',
        'http://72.60.215.34/*'
      ],
      js: ['src/content/index.ts'],
      run_at: 'document_end'
    }
  ],
  action: {
    default_popup: 'src/popup/index.html',
    default_icon: {
      '16': 'public/icons/icon-16.png',
      '32': 'public/icons/icon-32.png',
      '48': 'public/icons/icon-48.png',
      '128': 'public/icons/icon-128.png'
    }
  },
  icons: {
    '16': 'public/icons/icon-16.png',
    '32': 'public/icons/icon-32.png',
    '48': 'public/icons/icon-48.png',
    '128': 'public/icons/icon-128.png'
  },
  web_accessible_resources: [
    {
      resources: ['public/icons/*'],
      matches: ['<all_urls>']
    },
    {
      // Preferences page — opened via email link by external recruiter contacts
      resources: ['src/preferences/index.html'],
      matches: ['<all_urls>']
    }
  ],
  options_page: 'src/dashboard/index.html'
});
