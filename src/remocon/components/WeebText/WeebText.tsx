import React from "react";
import { isRomaji, toRomaji } from "wanakana";

import { toPlainWidth, toRomanizableReading } from "../../../common/kana";
import * as styles from "./WeebText.module.scss";

interface Props {
  bold?: boolean;
  text: string;
  yomi: string;
}

const WeebText = ({ bold, text, yomi }: Props) => {
  const plainText = toPlainWidth(text).trim();
  const romaji = toRomaji(toRomanizableReading(yomi)).trim();
  // The same again for a Korean name, which has no kana reading.
  const isHelpful = !isRomaji(plainText) && romaji !== plainText;

  return (
    <span>
      <span className={bold ? styles.bold : undefined}>{text}</span>
      {isHelpful && <span className={styles.romaji}> {romaji}</span>}
    </span>
  );
};

export default WeebText;
