import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createVimKeyEngine, keyEventToken, type VimCommand } from "./vimEngine";
import { keysForVimCommand } from "./vimKeymap";
import {
  firstNonWhitespaceColumn,
  lastTextColumn,
  orderedTextPositions,
  selectedBlockCharacters,
  stepGraphemeColumn,
  wordColumn,
} from "./vimText";

function fakeKeyEvent(
  key: string,
  options: {
    ctrlKey?: boolean;
    altKey?: boolean;
    metaKey?: boolean;
    shiftKey?: boolean;
    defaultPrevented?: boolean;
    isComposing?: boolean;
    repeat?: boolean;
    target?: EventTarget | null;
  } = {},
): KeyboardEvent & { prevented: boolean; stopped: boolean } {
  const state = {
    prevented: options.defaultPrevented ?? false,
    stopped: false,
  };
  return {
    key,
    ctrlKey: options.ctrlKey ?? false,
    altKey: options.altKey ?? false,
    metaKey: options.metaKey ?? false,
    shiftKey: options.shiftKey ?? false,
    isComposing: options.isComposing ?? false,
    repeat: options.repeat ?? false,
    keyCode: 0,
    target: options.target ?? null,
    get defaultPrevented() {
      return state.prevented;
    },
    get prevented() {
      return state.prevented;
    },
    get stopped() {
      return state.stopped;
    },
    composedPath: () => (options.target ? [options.target] : []),
    preventDefault() {
      state.prevented = true;
    },
    stopPropagation() {
      state.stopped = true;
    },
  } as unknown as KeyboardEvent & { prevented: boolean; stopped: boolean };
}

function fakeDocument(): Document {
  return {
    querySelectorAll: () => [],
    defaultView: null,
  } as unknown as Document;
}

describe("vimText motion helpers", () => {
  it("orders positions across blocks and columns", () => {
    expect(orderedTextPositions({ block: 2, column: 1 }, { block: 0, column: 5 })).toEqual([
      { block: 0, column: 5 },
      { block: 2, column: 1 },
    ]);
    expect(orderedTextPositions({ block: 1, column: 6 }, { block: 1, column: 2 })).toEqual([
      { block: 1, column: 2 },
      { block: 1, column: 6 },
    ]);
  });

  it("extracts character selections within one block and across multiple blocks", () => {
    expect(
      selectedBlockCharacters(["hello world"], { block: 0, column: 0 }, { block: 0, column: 4 }),
    ).toBe("hello");
    expect(
      selectedBlockCharacters(
        ["first line", "middle line", "third line"],
        { block: 0, column: 6 },
        { block: 2, column: 4 },
        "\n",
      ),
    ).toBe("line\nmiddle line\nthird");
  });

  it("steps words forward and backward for small and big words", () => {
    const sample = "foo.bar baz_qux";
    expect(wordColumn(sample, 0, 1, false)).toBe(3); // '.'
    expect(wordColumn(sample, 3, 1, false)).toBe(4); // 'bar'
    expect(wordColumn(sample, 0, 1, true)).toBe(8); // 'baz_qux'
    expect(wordColumn(sample, 10, -1, false)).toBe(8);
    expect(wordColumn(sample, 8, -1, false)).toBe(4);
    expect(wordColumn(sample, 8, -1, true)).toBe(0);
    expect(firstNonWhitespaceColumn("   hello")).toBe(3);
    expect(lastTextColumn("abc")).toBe(2);
  });
});

describe("vimKeymap presets and platform safety", () => {
  it("keeps andrii-vim default bindings and swaps motions for standard vim", () => {
    const down = { id: "cursorDown", keys: ["t", "j", "ArrowDown"] };
    const up = { id: "cursorUp", keys: ["n", "k", "ArrowUp"] };
    const searchNext = { id: "searchNext", keys: [";"] };

    expect(keysForVimCommand(down, "andrii-vim", false)).toEqual(["t", "j", "ArrowDown"]);
    expect(keysForVimCommand(up, "andrii-vim", false)).toEqual(["n", "k", "ArrowUp"]);
    expect(keysForVimCommand(searchNext, "andrii-vim", false)).toEqual([";"]);

    expect(keysForVimCommand(down, "vim", false)).toEqual(["j", "ArrowDown"]);
    expect(keysForVimCommand(up, "vim", false)).toEqual(["k", "ArrowUp"]);
    expect(keysForVimCommand(searchNext, "vim", false)).toEqual(["n", ";"]);
  });

  it("uses Ctrl+d/Ctrl+u on macOS and avoids Mod+d/Mod+u clash on Linux/Windows", () => {
    const down = { id: "halfPageDown", keys: ["Ctrl+d"] };
    const up = { id: "halfPageUp", keys: ["Ctrl+u"] };

    expect(keysForVimCommand(down, "andrii-vim", true)).toContain("Ctrl+d");
    expect(keysForVimCommand(up, "andrii-vim", true)).toContain("Ctrl+u");

    expect(keysForVimCommand(down, "andrii-vim", false)).not.toContain("Ctrl+d");
    expect(keysForVimCommand(up, "andrii-vim", false)).not.toContain("Ctrl+u");
    expect(keysForVimCommand(down, "andrii-vim", false)).toContain("Alt+d");
    expect(keysForVimCommand(up, "andrii-vim", false)).toContain("Alt+u");
  });
});

describe("createVimKeyEngine", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("handles count prefixes and multi-key sequences with pendingKeys updates", () => {
    const calls: Array<{ id: string; count?: number }> = [];
    const pendingHistory: string[] = [];
    const commands: VimCommand[] = [
      {
        id: "cursorDown",
        group: "move",
        keys: ["t", "j"],
        run: (count) => calls.push({ id: "cursorDown", ...(count === undefined ? {} : { count }) }),
      },
      {
        id: "top",
        group: "move",
        keys: ["g g"],
        run: (count) => calls.push({ id: "top", ...(count === undefined ? {} : { count }) }),
      },
      {
        id: "gotoSidebar",
        group: "panes",
        keys: ["g s"],
        run: () => calls.push({ id: "gotoSidebar" }),
      },
      {
        id: "foldToggle",
        group: "folds",
        keys: ["z a"],
        run: () => calls.push({ id: "foldToggle" }),
      },
    ];

    const engine = createVimKeyEngine({
      getKeyset: () => "andrii-vim",
      isMac: () => false,
      getCommands: () => commands,
      onPendingKeysChange: (pending) => pendingHistory.push(pending),
      doc: fakeDocument(),
    });

    // Leading 0 is ignored; 3t runs cursorDown(3).
    expect(engine.handleKeyDown(fakeKeyEvent("0"))).toBe(false);
    expect(engine.handleKeyDown(fakeKeyEvent("3"))).toBe(true);
    expect(engine.handleKeyDown(fakeKeyEvent("t"))).toBe(true);
    expect(calls).toEqual([{ id: "cursorDown", count: 3 }]);

    // Multi-key g s runs gotoSidebar; g g runs top.
    expect(engine.handleKeyDown(fakeKeyEvent("g"))).toBe(true);
    expect(engine.handleKeyDown(fakeKeyEvent("s"))).toBe(true);
    expect(engine.handleKeyDown(fakeKeyEvent("g"))).toBe(true);
    expect(engine.handleKeyDown(fakeKeyEvent("g"))).toBe(true);
    expect(engine.handleKeyDown(fakeKeyEvent("z"))).toBe(true);
    expect(engine.handleKeyDown(fakeKeyEvent("a"))).toBe(true);

    expect(calls).toEqual([
      { id: "cursorDown", count: 3 },
      { id: "gotoSidebar" },
      { id: "top" },
      { id: "foldToggle" },
    ]);
    expect(pendingHistory).toContain("3");
    expect(pendingHistory).toContain("g");
    expect(pendingHistory).toContain("z");
  });

  it("cancels pending prefix on Escape and timeout without invoking commands", () => {
    vi.useFakeTimers();
    const ran = vi.fn();
    let pending = "";
    const engine = createVimKeyEngine({
      getKeyset: () => "andrii-vim",
      isMac: () => false,
      getCommands: () => [
        { id: "top", group: "move", keys: ["g g"], run: ran },
        { id: "cancel", group: "select", keys: ["Escape"], run: ran },
      ],
      onPendingKeysChange: (next) => {
        pending = next;
      },
      doc: fakeDocument(),
    });

    engine.handleKeyDown(fakeKeyEvent("g"));
    expect(pending).toBe("g");
    engine.handleKeyDown(fakeKeyEvent("Escape"));
    expect(pending).toBe("");
    expect(ran).not.toHaveBeenCalled();

    engine.handleKeyDown(fakeKeyEvent("g"));
    expect(pending).toBe("g");
    vi.advanceTimersByTime(1600);
    expect(pending).toBe("");
  });

  it("never intercepts Ctrl+d on Linux while allowing it on macOS", () => {
    const halfDown = vi.fn();
    const commands: VimCommand[] = [
      { id: "halfPageDown", group: "move", keys: ["Ctrl+d"], run: halfDown },
    ];

    const linuxEngine = createVimKeyEngine({
      getKeyset: () => "andrii-vim",
      isMac: () => false,
      getCommands: () => commands,
      doc: fakeDocument(),
    });
    const ctrlD = fakeKeyEvent("d", { ctrlKey: true });
    expect(linuxEngine.handleKeyDown(ctrlD)).toBe(false);
    expect(ctrlD.prevented).toBe(false);
    expect(halfDown).not.toHaveBeenCalled();

    const altD = fakeKeyEvent("d", { altKey: true });
    expect(linuxEngine.handleKeyDown(altD)).toBe(true);
    expect(halfDown).toHaveBeenCalledTimes(1);

    const macEngine = createVimKeyEngine({
      getKeyset: () => "andrii-vim",
      isMac: () => true,
      getCommands: () => commands,
      doc: fakeDocument(),
    });
    const macCtrlD = fakeKeyEvent("d", { ctrlKey: true });
    expect(macEngine.handleKeyDown(macCtrlD)).toBe(true);
    expect(halfDown).toHaveBeenCalledTimes(2);
  });

  it("does nothing when vimKeyset is off", () => {
    const ran = vi.fn();
    const engine = createVimKeyEngine({
      getKeyset: () => "off",
      isMac: () => false,
      getCommands: () => [{ id: "cursorDown", group: "move", keys: ["t"], run: ran }],
      doc: fakeDocument(),
    });
    const event = fakeKeyEvent("t");
    expect(engine.handleKeyDown(event)).toBe(false);
    expect(ran).not.toHaveBeenCalled();
  });

  it("times out numeric counts and lets modified shortcuts pass through on mismatch", () => {
    vi.useFakeTimers();
    try {
      const pendingHistory: string[] = [];
      const down = vi.fn();
      const engine = createVimKeyEngine({
        getKeyset: () => "vim",
        isMac: () => false,
        getCommands: () => [{ id: "cursorDown", group: "move", keys: ["j"], run: down }],
        sequenceTimeoutMs: 500,
        onPendingKeysChange: (pending) => pendingHistory.push(pending),
        doc: fakeDocument(),
      });

      expect(engine.handleKeyDown(fakeKeyEvent("4"))).toBe(true);
      expect(pendingHistory.at(-1)).toBe("4");
      vi.advanceTimersByTime(600);
      expect(pendingHistory.at(-1)).toBe("");

      expect(engine.handleKeyDown(fakeKeyEvent("3"))).toBe(true);
      const ctrlC = fakeKeyEvent("c", { ctrlKey: true });
      expect(engine.handleKeyDown(ctrlC)).toBe(false);
      expect(ctrlC.prevented).toBe(false);
      expect(pendingHistory.at(-1)).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps surrogate-pair emoji and combining marks intact when stepping and moving by word", () => {
    const text = "😊 test";
    expect(stepGraphemeColumn(text, 0, 1)).toBe(2);
    expect(stepGraphemeColumn(text, 2, -1)).toBe(0);
    expect(selectedBlockCharacters([text], { block: 0, column: 0 }, { block: 0, column: 0 })).toBe(
      "😊",
    );
    const nfd = "cafe\u0301 world";
    expect(wordColumn(nfd, 0, 1, false)).toBe(6);
    expect(wordColumn(nfd, 6, -1, false)).toBe(0);
  });

  it("formats Shift only on named keys so uppercase letters stay distinct", () => {
    expect(
      keyEventToken({ key: "T", ctrlKey: false, altKey: false, metaKey: false, shiftKey: true }),
    ).toBe("T");
    expect(
      keyEventToken({ key: "Tab", ctrlKey: false, altKey: false, metaKey: false, shiftKey: true }),
    ).toBe("Shift+Tab");
    expect(
      keyEventToken({ key: "d", ctrlKey: true, altKey: false, metaKey: false, shiftKey: false }),
    ).toBe("Ctrl+d");
  });
});
