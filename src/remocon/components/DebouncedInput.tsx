import React, { useEffect, useRef } from "react";

interface Props extends React.InputHTMLAttributes<HTMLInputElement> {
  period: number;
}

const DebouncedInput = ({ period, onChange, ...props }: Props) => {
  const timeout = useRef(0);

  useEffect(() => () => clearTimeout(timeout.current), []);

  const handleChange = onChange
    ? (e: React.ChangeEvent<HTMLInputElement>) => {
        clearTimeout(timeout.current);
        timeout.current = window.setTimeout(() => onChange(e), period);
      }
    : undefined;
  // Enter searches at once and puts the phone's keyboard away. An Enter that
  // only confirms an IME conversion is left alone.
  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing || e.keyCode === 229) {
      return;
    }
    clearTimeout(timeout.current);
    onChange?.(e as unknown as React.ChangeEvent<HTMLInputElement>);
    e.currentTarget.blur();
  };

  return (
    <input
      onChange={handleChange}
      onKeyDown={handleKeyDown}
      enterKeyHint="search"
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      {...props}
    />
  );
};

export default DebouncedInput;
