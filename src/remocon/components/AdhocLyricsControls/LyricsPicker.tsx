import React from "react";
import Picker from "react-mobile-picker-scroll";

interface Props {
  lyrics: readonly string[];
  selectedIndex: number;
  onSelectLine: (line: number) => void;
}

const LyricsPicker = ({ lyrics, selectedIndex, onSelectLine }: Props) => {
  const formattedLyrics = lyrics.map((line, i) => `${i} | ${line}`);
  // The picker answers a value it doesn't have by selecting the first line.
  const shownIndex = Math.min(selectedIndex, lyrics.length - 1);
  return (
    <Picker
      optionGroups={{ lyrics: formattedLyrics }}
      valueGroups={{ lyrics: formattedLyrics[shownIndex] }}
      onChange={(_: string, line: string) =>
        onSelectLine(parseInt(line.split(" | ", 1)[0], 10))
      }
    />
  );
};

export default LyricsPicker;
