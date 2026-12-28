import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ExtensionMessage, MessageType } from '../../src/shared/types';

type Reply = (response: unknown) => void;
type Listener = (message: unknown, sender: unknown, reply: Reply) => boolean;

/** Just enough of Chrome for the router and the saved state, in memory. */
const browser = vi.hoisted(() => {
  const saved: Record<string, unknown> = {};
  const fake = {
    saved,
    listeners: [] as Listener[],
    toTab: (_tabId: number, _message: any, reply: Reply) => reply(undefined),
  };
  (globalThis as any).chrome = {
    runtime: { onMessage: { addListener: (l: Listener) => fake.listeners.push(l) } },
    storage: {
      local: {
        get: async (key: string) => (key in saved ? { [key]: saved[key] } : {}),
        set: async (items: object) => { Object.assign(saved, items); },
        remove: async (key: string) => { delete saved[key]; },
      },
    },
    tabs: { sendMessage: (tabId: number, message: unknown, reply: Reply) => fake.toTab(tabId, message, reply) },
  };
  return fake;
});

import { messageRouter } from '../../src/background/message-router';
import { StateManager, stateManager } from '../../src/background/state-manager';

/** Sends a message the way the popup and dashboard do. */
const send = (message: Partial<ExtensionMessage> & { _id?: string }) =>
  new Promise<any>(resolve => browser.listeners[0](message, {}, resolve));

beforeEach(async () => {
  await stateManager.resetState();
  messageRouter.on(MessageType.GET_STATE, async () => stateManager.getState());
});

describe('messages to the background worker', () => {
  it('reach their handler and get its answer', async () => {
    await stateManager.setState({ status: 'running', extractedJobs: 5 });
    expect(await send({ type: MessageType.GET_STATE })).toMatchObject({ status: 'running', extractedJobs: 5 });
  });

  it('carry their id back with the answer', async () => {
    expect(await send({ type: MessageType.GET_STATE, _id: 'm1' })).toMatchObject({ _id: 'm1', data: { status: 'idle' } });
  });

  it('get the error when the handler fails', async () => {
    messageRouter.on(MessageType.GET_STATE, async () => { throw new Error('storage is full'); });
    expect(await send({ type: MessageType.GET_STATE })).toEqual({ error: 'storage is full' });
  });

  it('get an error when nothing handles them', async () => {
    expect(await send({ type: 'NOT_A_TYPE' as MessageType, _id: 'm2' })).toEqual({ _id: 'm2', error: 'Unknown message type: NOT_A_TYPE' });
  });
});

describe('messages to a page', () => {
  it("return the page's answer", async () => {
    browser.toTab = (tabId, message, reply) => reply({ _id: message._id, data: { tabId, type: message.type } });
    expect(await messageRouter.sendToContent(7, { type: MessageType.EXTRACT_JOBS } as ExtensionMessage))
      .toEqual({ tabId: 7, type: MessageType.EXTRACT_JOBS });
  });
});

describe('state', () => {
  it('survives a restart of the worker', async () => {
    await stateManager.setState({ status: 'paused', extractedJobs: 12 });
    const restarted = new (StateManager as any)() as StateManager;
    expect(restarted.getState().status).toBe('idle');
    await restarted.initialize();
    expect(restarted.getState()).toMatchObject({ status: 'paused', extractedJobs: 12 });
  });
});
