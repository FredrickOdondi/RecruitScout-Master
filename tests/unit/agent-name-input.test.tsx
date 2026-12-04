import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import AgentNameInput from '../../src/shared/AgentNameInput';

// React only sees a change when the value goes through the native setter
function type(input: HTMLInputElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  for (let i = 1; i <= text.length; i++) {
    setter.call(input, text.slice(0, i));
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

describe('AgentNameInput', () => {
  let container: HTMLDivElement;
  let root: Root;
  let onCommit: ReturnType<typeof vi.fn>;

  function render(value = '') {
    act(() => root.render(<AgentNameInput value={value} onCommit={onCommit} />));
    return container.querySelector('input')!;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    onCommit = vi.fn();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it('saves the whole name once, on blur, not per keystroke', () => {
    const input = render();
    act(() => type(input, 'Silvio@RecruitScout.tech'));
    expect(onCommit).not.toHaveBeenCalled();
    act(() => { input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith('Silvio@RecruitScout.tech');
  });

  it('saves on Enter, trimmed', () => {
    const input = render();
    act(() => type(input, '  server-2 '));
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(onCommit).toHaveBeenCalledWith('server-2');
  });

  it('saves after a pause, for a popup that closes without a blur', () => {
    const input = render();
    act(() => type(input, 'fred'));
    act(() => { vi.advanceTimersByTime(1000); });
    expect(onCommit).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(600); });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith('fred');
  });

  it('does not save an unchanged name', () => {
    const input = render('fred');
    act(() => { input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
    expect(onCommit).not.toHaveBeenCalled();
  });
});
