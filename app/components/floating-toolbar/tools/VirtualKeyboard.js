"use client";

import { useCallback, useState } from "react";
import { KeyIcon } from "../icons";

const KB_ABC = [
  ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"],
  ["q", "w", "e", "r", "t", "y", "u", "i", "o", "p"],
  ["a", "s", "d", "f", "g", "h", "j", "k", "l"],
  ["Shift", "z", "x", "c", "v", "b", "n", "m", "Backspace"],
  ["Space", ".", ",", "?", "Enter"]
];

const KB_SYM = [
  ["!", "@", "#", "$", "%", "^", "&", "*", "(", ")"],
  ["-", "+", "=", "_", "/", "\\", "[", "]", "{", "}"],
  [";", ":", "'", "\"", ",", ".", "<", ">", "|", "~"],
  ["Backspace", "Space", "Enter"]
];

function insertChar(char) {
  const element = document.activeElement;
  const isInput = element && (element.tagName === "INPUT" || element.tagName === "TEXTAREA");

  if (!isInput) return;

  const start = element.selectionStart ?? element.value.length;
  const end = element.selectionEnd ?? element.value.length;
  const nextValue = element.value.slice(0, start) + char + element.value.slice(end);
  const proto = element.tagName === "INPUT" ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;

  Object.getOwnPropertyDescriptor(proto, "value").set.call(element, nextValue);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.selectionStart = element.selectionEnd = start + char.length;
}

function deleteChar() {
  const element = document.activeElement;
  const isInput = element && (element.tagName === "INPUT" || element.tagName === "TEXTAREA");

  if (!isInput) return;

  const start = element.selectionStart ?? element.value.length;
  const end = element.selectionEnd ?? element.value.length;
  const nextValue = start === end
    ? element.value.slice(0, Math.max(0, start - 1)) + element.value.slice(end)
    : element.value.slice(0, start) + element.value.slice(end);
  const nextStart = start === end ? Math.max(0, start - 1) : start;
  const proto = element.tagName === "INPUT" ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;

  Object.getOwnPropertyDescriptor(proto, "value").set.call(element, nextValue);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.selectionStart = element.selectionEnd = nextStart;
}

export default function VirtualKeyboard({ mode = "abc" }) {
  const [shift, setShift] = useState(false);
  const [caps, setCaps] = useState(false);

  const pressKey = useCallback((key) => {
    if (key === "Shift") {
      if (shift) {
        setShift(false);
        setCaps((value) => !value);
      } else {
        setShift(true);
      }
      return;
    }

    if (key === "Backspace") {
      deleteChar();
      return;
    }

    let char = key === "Space" ? " " : key === "Enter" ? "\n" : key;
    const upper = shift || caps;

    if (char.length === 1 && /[a-z]/i.test(char)) {
      char = upper ? char.toUpperCase() : char.toLowerCase();
    }

    insertChar(char);
    if (shift) setShift(false);
  }, [shift, caps]);

  const upper = shift || caps;
  const rows = mode === "abc" ? KB_ABC : KB_SYM;

  return (
    <div className="ft-keyboard">
      {rows.map((row, rowIndex) => (
        <div key={`${mode}-${rowIndex}`} className="ft-kb-row">
          {row.map((key) => {
            const hasIcon = key === "Enter" || key === "Shift" || key === "Backspace";
            const display = key.length === 1 && upper ? key.toUpperCase() : key;
            const className = [
              "ft-kb-key",
              key === "Space" ? "ft-kb-space" : "",
              key === "Enter" ? "ft-kb-enter" : "",
              key === "Backspace" ? "ft-kb-back" : "",
              key === "Shift" ? "ft-kb-shift" : "",
              key === "Shift" && upper ? "ft-kb-active" : ""
            ].filter(Boolean).join(" ");

            return (
              <button
                key={key}
                className={className}
                aria-label={hasIcon ? key : undefined}
                aria-pressed={key === "Shift" ? upper : undefined}
                onPointerDown={(event) => {
                  event.preventDefault();
                  pressKey(key);
                }}
                type="button"
              >
                {hasIcon ? <KeyIcon name={key} /> : display}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}
