/**
 * The login code as one box per digit, like Telegram's.
 *
 * A single real input sits invisibly over the boxes and takes the typing, so
 * paste, SMS autofill and screen readers work as with any field; the boxes
 * only draw its value. Digits pop in, the highlight glides to the next box,
 * a wrong code shakes the row and clears it, and a full code submits itself.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, useAnimate } from "motion/react";
import * as m from "motion/react-m";
import { GLIDE, POP } from "../motion";

interface CodeInputProps {
  length: number;
  busy: boolean;
  /** Changes to a message when a code is rejected. */
  error: string | null;
  onComplete: (code: string) => void;
}

export function CodeInput({ length, busy, error, onComplete }: CodeInputProps) {
  const [value, setValue] = useState("");
  const [focused, setFocused] = useState(true);
  const [scope, animate] = useAnimate<HTMLDivElement>();
  const input = useRef<HTMLInputElement>(null);
  const boxes = useRef<(HTMLDivElement | null)[]>([]);
  const [highlight, setHighlight] = useState<{ x: number; width: number } | null>(null);
  const submitted = useRef<string | null>(null);

  const active = Math.min(value.length, length - 1);

  // Where the highlight should sit: over the next box to fill.
  useLayoutEffect(() => {
    const place = () => {
      const box = boxes.current[active];
      if (box) setHighlight({ x: box.offsetLeft, width: box.offsetWidth });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [active, length]);

  // A full code goes in by itself, once.
  useEffect(() => {
    if (value.length === length && !busy && submitted.current !== value) {
      submitted.current = value;
      onComplete(value);
    }
  }, [value, length, busy, onComplete]);

  // A rejected code: shake, then clear for another try.
  useEffect(() => {
    if (!error || !scope.current) return;
    void animate(scope.current, { x: [0, -10, 9, -6, 4, -2, 0] }, { duration: 0.42, ease: "easeOut" }).then(() => {
      setValue("");
      submitted.current = null;
      input.current?.focus();
    });
  }, [error, animate, scope]);

  return (
    <div ref={scope} className="relative" onClick={() => input.current?.focus()}>
      <input
        ref={input}
        aria-label="Login code"
        autoFocus
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={length}
        value={value}
        disabled={busy}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(event) => setValue(event.target.value.replace(/\D/g, "").slice(0, length))}
        className="absolute inset-0 z-10 w-full cursor-text opacity-0"
      />
      <div aria-hidden className={`relative flex justify-center gap-2 transition-opacity ${busy ? "opacity-60" : ""}`}>
        {Array.from({ length }, (_, index) => {
          const digit = value[index];
          return (
            <div
              key={index}
              ref={(node) => {
                boxes.current[index] = node;
              }}
              className={`grid h-14 w-11 place-items-center rounded-2xl border bg-(--cg-field) text-2xl font-semibold tabular-nums transition-colors duration-200 ${digit ? "border-(--cg-accent)/40" : "border-(--cg-line)"}`}
            >
              <AnimatePresence initial={false}>
                {digit ? (
                  <m.span
                    key={digit + index}
                    initial={{ opacity: 0, y: 10, scale: 0.4 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.6, transition: { duration: 0.12 } }}
                    transition={POP}
                  >
                    {digit}
                  </m.span>
                ) : index === active && focused && !busy ? (
                  <span key="caret" className="cg-caret h-6 w-0.5 rounded-full bg-(--cg-accent)" />
                ) : null}
              </AnimatePresence>
            </div>
          );
        })}
        {highlight && focused && (
          <m.div
            className="pointer-events-none absolute top-0 left-0 h-14 rounded-2xl border-2 border-(--cg-accent) shadow-[0_0_0_4px_var(--cg-accent-soft)]"
            initial={false}
            animate={{ x: highlight.x, width: highlight.width }}
            transition={GLIDE}
          />
        )}
      </div>
    </div>
  );
}
