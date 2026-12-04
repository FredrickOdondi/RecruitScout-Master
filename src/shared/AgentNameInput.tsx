import React, { useEffect, useRef, useState } from 'react';

type Props = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> & {
  value: string;
  /** Called with the trimmed name once typing is done, only when it changed. */
  onCommit: (name: string) => void;
};

/** Saves this long after the last keystroke too, since a popup can close without a blur. */
const IDLE_SAVE_MS = 1500;

/**
 * Input for the agent's name (friendName). The name is the agent's identity in
 * the queue and the agent list, so it is saved when typing is done (blur,
 * Enter, or a pause), not on every keystroke, which registered "S", "Si",
 * "Sil"… as separate agents.
 */
export default function AgentNameInput({ value, onCommit, onBlur, onKeyDown, ...rest }: Props) {
  const [draft, setDraft] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ draft, value, onCommit });
  latest.current = { draft, value, onCommit };

  // A change from elsewhere (another tab, MCP) replaces what is shown; our own
  // trimmed save does not (it would eat a space typed before a pause)
  useEffect(() => {
    setDraft(current => (current.trim() === value.trim() ? current : value));
  }, [value]);

  const commit = () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const { draft: current, value: saved, onCommit: save } = latest.current;
    const name = current.trim();
    if (name !== saved.trim()) save(name);
  };

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  return (
    <input
      type="text"
      autoComplete="off"
      spellCheck={false}
      {...rest}
      value={draft}
      onChange={e => {
        setDraft(e.target.value);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(commit, IDLE_SAVE_MS);
      }}
      onBlur={e => { commit(); onBlur?.(e); }}
      onKeyDown={e => {
        if (e.key === 'Enter') commit();
        onKeyDown?.(e);
      }}
    />
  );
}
