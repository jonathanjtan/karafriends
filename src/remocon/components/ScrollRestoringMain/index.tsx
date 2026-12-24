import React, { useLayoutEffect, useRef } from "react";
import { useLocation, useNavigationType } from "react-router";

// Long enough for a page to refill from the store or from a quick request.
const RESTORE_TIMEOUT_MS = 2000;

// The page scrolls inside <main>, not the window, so the browser can't put the
// position back on its own. Without this, "back" from a song lands at the top
// of the results it was picked from.
const ScrollRestoringMain = ({ children }: { children: React.ReactNode }) => {
  const ref = useRef<HTMLElement>(null);
  const { key } = useLocation();
  const navigationType = useNavigationType();
  const positions = useRef(new Map<string, number>());
  const currentKey = useRef(key);
  const restoring = useRef(false);

  useLayoutEffect(() => {
    currentKey.current = key;
    const main = ref.current!;
    if (navigationType !== "POP") {
      if (navigationType === "PUSH") main.scrollTop = 0;
      positions.current.set(key, main.scrollTop);
      return;
    }

    const target = positions.current.get(key) ?? 0;
    const deadline = Date.now() + RESTORE_TIMEOUT_MS;
    let frame = 0;
    const stop = () => {
      restoring.current = false;
      cancelAnimationFrame(frame);
    };
    const restore = () => {
      main.scrollTop = target;
      // The page may still be a spinner, too short to scroll that far.
      if (Math.abs(main.scrollTop - target) > 1 && Date.now() < deadline) {
        frame = requestAnimationFrame(restore);
      } else {
        restoring.current = false;
      }
    };
    restoring.current = true;
    restore();
    // Whoever starts scrolling meanwhile wins.
    main.addEventListener("touchstart", stop);
    main.addEventListener("wheel", stop);
    return () => {
      stop();
      main.removeEventListener("touchstart", stop);
      main.removeEventListener("wheel", stop);
    };
  }, [key]);

  return (
    <main
      ref={ref}
      onScroll={(e) => {
        if (restoring.current) return;
        positions.current.set(currentKey.current, e.currentTarget.scrollTop);
      }}
    >
      {children}
    </main>
  );
};

export default ScrollRestoringMain;
