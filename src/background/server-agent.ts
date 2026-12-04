/**
 * Server agent preset.
 *
 * On a server the extension runs in a Chromium nobody clicks on, so it cannot
 * be set up from the popup. The agent container's start script
 * (docker/agent/start.sh) writes server-agent.json into the unpacked
 * extension. When that file is there, the service worker names the agent,
 * makes it use the stored Indeed accounts and, the first time only, turns
 * queue polling on. On a laptop the file is missing and nothing changes.
 */
import { storage } from '../shared/storage';

export interface ServerAgentConfig {
  /** The worker name the dashboard, the queue and MCP know this agent by. */
  agentName: string;
  /** Whether polling is switched on the first time the preset is applied. */
  startPolling: boolean;
}

/** Set once polling has been switched on, so a later stop from the dashboard survives restarts. */
const PRESET_APPLIED_KEY = 'recruitscout_server_preset_applied';

let configPromise: Promise<ServerAgentConfig | null> | null = null;

/** Reads server-agent.json from the extension, or null when this is not a server agent. */
export function getServerAgentConfig(): Promise<ServerAgentConfig | null> {
  if (!configPromise) {
    configPromise = (async () => {
      try {
        const res = await fetch(chrome.runtime.getURL('server-agent.json'), { cache: 'no-store' });
        if (!res.ok) return null;
        const raw = await res.json();
        const agentName = typeof raw?.agentName === 'string' ? raw.agentName.trim() : '';
        if (!agentName) return null;
        return { agentName, startPolling: raw.startPolling !== false };
      } catch {
        return null;
      }
    })();
  }
  return configPromise;
}

export async function isServerAgent(): Promise<boolean> {
  return (await getServerAgentConfig()) !== null;
}

/** Applies the server preset to the settings. Safe to call on every service worker start. */
export async function applyServerAgentPreset(): Promise<void> {
  const config = await getServerAgentConfig();
  if (!config) return;

  const alreadyApplied = (await storage.get<boolean>(PRESET_APPLIED_KEY)) === true;
  const settings = await storage.getSettings();
  const switchPollingOn = config.startPolling && !alreadyApplied;

  if (settings.friendName !== config.agentName || settings.indeedCookieMode !== 'stored' || (switchPollingOn && !settings.pollingEnabled)) {
    await storage.setSettings({
      friendName: config.agentName,
      indeedCookieMode: 'stored',
      ...(switchPollingOn ? { pollingEnabled: true } : {}),
    });
  }
  if (switchPollingOn) await storage.set(PRESET_APPLIED_KEY, true);

  console.log(`[RecruitScout] Server agent "${config.agentName}" — polling ${switchPollingOn || settings.pollingEnabled ? 'on' : 'off'}.`);
}
