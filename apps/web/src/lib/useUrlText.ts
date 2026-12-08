import { useEffect, useRef, useState } from 'react';

/**
 * A text box whose value is kept in the URL. The router applies a URL change a
 * moment after the keystroke, so a box bound straight to the URL is reset to
 * the older text under a fast typist (or on a slow phone) and drops letters.
 * Here the box owns what is typed, and takes the URL's value only when someone
 * else changed it ("Clear all", a chip, Back).
 *
 * `commit` writes the URL and returns the text the URL will now hold.
 */
export function useUrlText(value: string, commit: (typed: string) => string): [string, (typed: string) => void] {
  const [text, setText] = useState(value);
  const sent = useRef<string[]>([]);

  useEffect(() => {
    const at = sent.current.lastIndexOf(value);
    if (at >= 0) {
      // Our own write arriving; anything sent after it is still on its way.
      sent.current = sent.current.slice(at + 1);
      return;
    }
    setText(value);
  }, [value]);

  const type = (typed: string) => {
    setText(typed);
    const next = commit(typed);
    // Nothing to wait for when the URL does not change ("2" then "2.").
    if (next !== (sent.current.at(-1) ?? value)) sent.current.push(next);
  };
  return [text, type];
}
