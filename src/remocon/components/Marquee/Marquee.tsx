import React, { useLayoutEffect, useRef, useState } from "react";

import * as styles from "./Marquee.module.scss";

const COPIES = 16;
const PIXELS_PER_SECOND = 60;

interface Props {
  children: React.ReactNode;
}

const Marquee = ({ children }: Props) => {
  const trackRef = useRef<HTMLDivElement>(null);
  const [seconds, setSeconds] = useState(0);

  // One round moves the track by half its width, so the time it takes has to
  // follow the title's length for every title to go by at the same speed. The
  // width changes when a font loads as well as with the title.
  useLayoutEffect(() => {
    const track = trackRef.current!;
    const measure = () => setSeconds(track.offsetWidth / 2 / PIXELS_PER_SECOND);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    return () => observer.disconnect();
  }, []);

  return (
    <div className={styles.marquee}>
      <div
        ref={trackRef}
        className={styles.track}
        style={{ animationDuration: `${seconds}s` }}
      >
        {Array.from({ length: COPIES }, (_, i) => (
          <React.Fragment key={i}>{children}</React.Fragment>
        ))}
      </div>
    </div>
  );
};

export default Marquee;
