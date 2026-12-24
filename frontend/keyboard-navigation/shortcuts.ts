import type { DisplayLocale } from "#app/localization.js";
import { message } from "#app/localization.js";
import { copy } from "./shortcuts.locale.js";

export const KEYBOARD_NAVIGATION_KEY = Object.freeze({
  ACTION_HINTS: "F",
  NAME_HINTS: "G",
  SCROLL_SELECT: "S",
  CONVERSATION_SWITCHER: "T",
  SHORTCUT_HELP: "?",
  SCROLL_DOWN: "J",
  SCROLL_UP: "K",
  SCROLL_HALF_DOWN: "D",
  SCROLL_HALF_UP: "U",
  SCROLL_LEFT: "H",
  SCROLL_RIGHT: "L",
  BACKSPACE: "Backspace",
  ESCAPE: "Escape",
});

// A key event as far as the shortcuts read it.
export type KeyEventLike = Partial<
  Pick<
    KeyboardEvent,
    | "key"
    | "code"
    | "repeat"
    | "isComposing"
    | "ctrlKey"
    | "altKey"
    | "metaKey"
    | "shiftKey"
  >
>;

export interface KeyChord {
  label: string;
  code: string;
  ctrl: boolean;
  meta: boolean;
  shift: boolean;
}

export interface ShortcutRow {
  keys: readonly string[];
  description: string;
  alternatives: boolean;
}

export interface ShortcutSection {
  title: string;
  description?: string;
  rows: readonly ShortcutRow[];
  note?: string;
}

export const KEYBOARD_SHORTCUT_CLOSE_EVENT = "caffold:keyboard-shortcut-close";

export const KEY_COMBINATION_ACTION = Object.freeze({
  TERMINAL: "terminal",
  SIDE_PANE: "side-pane",
  ACTION_HINTS: "action-hints",
});

// Key combinations work while typing, in the terminal, and with keyboard
// navigation off, so each holds Ctrl or ⌘: typing leaves those alone, and a
// shell never gets ⌘ or tells Ctrl+Shift+B from Ctrl+B. Each is read from the
// physical key, so a Korean input source, which types ₩ on Backquote, matches.
// Every action has one combination for Apple keyboards, listed first, and one
// without ⌘.
export const KEY_COMBINATIONS = Object.freeze([
  combination(
    KEY_COMBINATION_ACTION.TERMINAL,
    copy.openTerminalOrReturnFromIt,
    [
      chord("⌘J", { code: "KeyJ", meta: true }),
      chord("Ctrl+`", { code: "Backquote", ctrl: true }),
    ],
  ),
  combination(KEY_COMBINATION_ACTION.SIDE_PANE, copy.showOrHideSidePanel, [
    chord("⌘B", { code: "KeyB", meta: true }),
    chord("Ctrl+Shift+B", { code: "KeyB", ctrl: true, shift: true }),
  ]),
  combination(KEY_COMBINATION_ACTION.ACTION_HINTS, copy.showAvailableActions, [
    chord("⇧⌘F", { code: "KeyF", meta: true, shift: true }),
    chord("Ctrl+Shift+F", { code: "KeyF", ctrl: true, shift: true }),
  ]),
]);

export const KEYBOARD_SHORTCUT_HELP_SECTIONS: readonly ShortcutSection[] =
  Object.freeze([
    Object.freeze({
      get title() {
        return message(copy.navigation);
      },
      get rows() {
        return Object.freeze([
          shortcut(
            [KEYBOARD_NAVIGATION_KEY.ACTION_HINTS],
            message(copy.showAvailableActions),
          ),
          shortcut(
            [KEYBOARD_NAVIGATION_KEY.NAME_HINTS],
            message(copy.showNamesInCodeThatCanGoDefinition),
          ),
          shortcut(
            [KEYBOARD_NAVIGATION_KEY.SCROLL_SELECT],
            message(copy.selectScrollArea),
          ),
          shortcut(
            [KEYBOARD_NAVIGATION_KEY.CONVERSATION_SWITCHER],
            message(copy.switchConversation),
          ),
          shortcut(
            [KEYBOARD_NAVIGATION_KEY.SHORTCUT_HELP],
            message(copy.openOrCloseKeyboardShortcutHelp),
          ),
          shortcut(
            [KEYBOARD_NAVIGATION_KEY.ESCAPE],
            message(copy.leaveEditorWhenSurfaceSupportsIt),
          ),
        ]);
      },
    }),
    Object.freeze({
      get title() {
        return message(copy.choosingTarget);
      },
      get rows() {
        return Object.freeze([
          shortcut(
            [message(copy.shownCode)],
            message(copy.chooseMatchingActionOrScrollArea),
          ),
          shortcut(
            [KEYBOARD_NAVIGATION_KEY.SCROLL_SELECT],
            message(copy.switchScrollingSurfaceYouAreIn),
          ),
          shortcut(
            [KEYBOARD_NAVIGATION_KEY.BACKSPACE],
            message(copy.removeLastTypedLetter),
          ),
          shortcut(
            [KEYBOARD_NAVIGATION_KEY.ESCAPE],
            message(copy.exitTargetSelection),
          ),
        ]);
      },
    }),
    Object.freeze({
      get title() {
        return message(copy.scrolling);
      },
      get rows() {
        return Object.freeze([
          shortcut(
            [
              KEYBOARD_NAVIGATION_KEY.SCROLL_DOWN,
              KEYBOARD_NAVIGATION_KEY.SCROLL_UP,
            ],
            message(copy.scrollDownOrUp),
          ),
          shortcut(
            [
              KEYBOARD_NAVIGATION_KEY.SCROLL_HALF_DOWN,
              KEYBOARD_NAVIGATION_KEY.SCROLL_HALF_UP,
            ],
            message(copy.scrollDownOrUpByHalfPage),
          ),
          shortcut(
            [
              KEYBOARD_NAVIGATION_KEY.SCROLL_LEFT,
              KEYBOARD_NAVIGATION_KEY.SCROLL_RIGHT,
            ],
            message(copy.scrollLeftOrRight),
          ),
          shortcut(
            [KEYBOARD_NAVIGATION_KEY.ACTION_HINTS],
            message(copy.switchAvailableActions),
          ),
          shortcut(
            [KEYBOARD_NAVIGATION_KEY.SCROLL_SELECT],
            message(copy.selectAnotherScrollArea),
          ),
          shortcut(
            [KEYBOARD_NAVIGATION_KEY.ESCAPE],
            message(copy.exitScrollMode),
          ),
        ]);
      },
    }),
    Object.freeze({
      get title() {
        return message(copy.keyCombinations);
      },
      get description() {
        return message(copy.workWhileTypingInTerminalAndWithKeyboardNavigation);
      },
      get rows() {
        return Object.freeze(
          KEY_COMBINATIONS.map(({ chords, description }) =>
            shortcut(
              chords.map(({ label }) => label),
              description,
              { alternatives: true },
            ),
          ),
        );
      },
      get note() {
        return message(copy.inTerminalEscGoesProgramRunningThere);
      },
    }),
  ]);

export function matchesKeyboardNavigationKey(
  event: KeyEventLike | null | undefined,
  key: string,
  { compositionActive = false } = {},
) {
  return Boolean(
    event?.key === key &&
      !compositionActive &&
      !event.isComposing &&
      !event.repeat &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey,
  );
}

/** The action of the key combination `event` presses, or "" for none. */
export function keyCombinationAction(
  event: KeyEventLike | null | undefined,
  { compositionActive = false } = {},
) {
  if (
    !event ||
    event.repeat ||
    event.isComposing ||
    compositionActive ||
    event.altKey
  ) {
    return "";
  }
  const pressed = KEY_COMBINATIONS.find(({ chords }) =>
    chords.some(
      (chord) =>
        event.code === chord.code &&
        Boolean(event.ctrlKey) === chord.ctrl &&
        Boolean(event.metaKey) === chord.meta &&
        Boolean(event.shiftKey) === chord.shift,
    ),
  );
  return pressed?.action ?? "";
}

// `alternatives` marks keys that each do the whole action, rather than a pair
// such as J and K that splits it.
function shortcut(
  keys: string[],
  description: string,
  { alternatives = false } = {},
): ShortcutRow {
  return Object.freeze({
    keys: Object.freeze(keys),
    description,
    alternatives,
  });
}

function combination(
  action: string,
  description: Readonly<Record<DisplayLocale, string>>,
  chords: KeyChord[],
) {
  return Object.freeze({
    action,
    get description() {
      return message(description);
    },
    chords: Object.freeze(chords),
  });
}

function chord(
  label: string,
  {
    code,
    ctrl = false,
    meta = false,
    shift = false,
  }: { code: string; ctrl?: boolean; meta?: boolean; shift?: boolean },
): KeyChord {
  return Object.freeze({ label, code, ctrl, meta, shift });
}
