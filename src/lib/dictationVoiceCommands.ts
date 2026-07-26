/**
 * Spoken voice commands for dictation — text inserts + editor hotkeys.
 * Phrases are matched longest-first at word boundaries.
 */

export type VoiceSegment =
  | { kind: "text"; text: string }
  | { kind: "hotkeys"; chords: string[]; label: string };

export type VoiceCommandCategory =
  | "format"
  | "punctuation"
  | "edit"
  | "select"
  | "nav";

export interface VoiceCommandDef {
  id: string;
  category: VoiceCommandCategory;
  /** Human label for the settings cheatsheet */
  label: string;
  phrases: string[];
  /** Insert literal text (new line, punctuation, …) */
  insert?: string;
  /** Windows SendInput chords, e.g. "ctrl+z", "ctrl+shift+left" */
  chords?: string[];
}

/** Exhaustive command catalog (Dragon / Voice Access–style). */
export const VOICE_COMMANDS: VoiceCommandDef[] = [
  // —— Format / structure ——
  {
    id: "new-line",
    category: "format",
    label: "New line",
    phrases: ["new line", "next line", "line break", "press enter", "hit enter"],
    insert: "\n",
  },
  {
    id: "new-paragraph",
    category: "format",
    label: "New paragraph",
    phrases: ["new paragraph", "next paragraph", "paragraph break"],
    insert: "\n\n",
  },
  {
    id: "tab",
    category: "format",
    label: "Tab",
    phrases: ["press tab", "hit tab", "insert tab", "tab key"],
    insert: "\t",
  },
  {
    id: "bullet",
    category: "format",
    label: "Bullet point",
    phrases: ["bullet point", "insert bullet", "add bullet"],
    insert: "\n• ",
  },
  {
    id: "numbered",
    category: "format",
    label: "Numbered item",
    phrases: ["numbered list", "number point", "next number"],
    insert: "\n1. ",
  },

  // —— Punctuation ——
  {
    id: "period",
    category: "punctuation",
    label: "Period",
    phrases: ["period", "full stop", "dot"],
    insert: ".",
  },
  {
    id: "comma",
    category: "punctuation",
    label: "Comma",
    phrases: ["comma"],
    insert: ",",
  },
  {
    id: "question",
    category: "punctuation",
    label: "Question mark",
    phrases: ["question mark"],
    insert: "?",
  },
  {
    id: "exclaim",
    category: "punctuation",
    label: "Exclamation mark",
    phrases: ["exclamation mark", "exclamation point"],
    insert: "!",
  },
  {
    id: "colon",
    category: "punctuation",
    label: "Colon",
    phrases: ["colon"],
    insert: ":",
  },
  {
    id: "semicolon",
    category: "punctuation",
    label: "Semicolon",
    phrases: ["semicolon", "semi colon"],
    insert: ";",
  },
  {
    id: "ellipsis",
    category: "punctuation",
    label: "Ellipsis",
    phrases: ["ellipsis", "dot dot dot"],
    insert: "…",
  },
  {
    id: "dash",
    category: "punctuation",
    label: "Dash",
    phrases: ["em dash", "dash"],
    insert: "—",
  },
  {
    id: "hyphen",
    category: "punctuation",
    label: "Hyphen",
    phrases: ["hyphen", "minus sign"],
    insert: "-",
  },
  {
    id: "open-quote",
    category: "punctuation",
    label: "Open quote",
    phrases: ["open quote", "begin quote", "quote open"],
    insert: "“",
  },
  {
    id: "close-quote",
    category: "punctuation",
    label: "Close quote",
    phrases: ["close quote", "end quote", "quote close", "unquote"],
    insert: "”",
  },
  {
    id: "open-paren",
    category: "punctuation",
    label: "Open parenthesis",
    phrases: ["open paren", "open parenthesis", "left paren"],
    insert: "(",
  },
  {
    id: "close-paren",
    category: "punctuation",
    label: "Close parenthesis",
    phrases: ["close paren", "close parenthesis", "right paren"],
    insert: ")",
  },
  {
    id: "open-bracket",
    category: "punctuation",
    label: "Open bracket",
    phrases: ["open bracket", "left bracket"],
    insert: "[",
  },
  {
    id: "close-bracket",
    category: "punctuation",
    label: "Close bracket",
    phrases: ["close bracket", "right bracket"],
    insert: "]",
  },
  {
    id: "open-brace",
    category: "punctuation",
    label: "Open brace",
    phrases: ["open brace", "left brace", "open curly"],
    insert: "{",
  },
  {
    id: "close-brace",
    category: "punctuation",
    label: "Close brace",
    phrases: ["close brace", "right brace", "close curly"],
    insert: "}",
  },
  {
    id: "at-sign",
    category: "punctuation",
    label: "At sign",
    phrases: ["at sign", "at symbol"],
    insert: "@",
  },
  {
    id: "hash",
    category: "punctuation",
    label: "Hashtag",
    phrases: ["hashtag", "hash sign", "pound sign"],
    insert: "#",
  },
  {
    id: "underscore",
    category: "punctuation",
    label: "Underscore",
    phrases: ["underscore"],
    insert: "_",
  },
  {
    id: "slash",
    category: "punctuation",
    label: "Slash",
    phrases: ["forward slash", "slash"],
    insert: "/",
  },
  {
    id: "backslash",
    category: "punctuation",
    label: "Backslash",
    phrases: ["backslash", "back slash"],
    insert: "\\",
  },
  {
    id: "percent",
    category: "punctuation",
    label: "Percent",
    phrases: ["percent sign", "percent"],
    insert: "%",
  },
  {
    id: "ampersand",
    category: "punctuation",
    label: "Ampersand",
    phrases: ["ampersand", "and sign"],
    insert: "&",
  },
  {
    id: "asterisk",
    category: "punctuation",
    label: "Asterisk",
    phrases: ["asterisk", "star sign"],
    insert: "*",
  },
  {
    id: "equals",
    category: "punctuation",
    label: "Equals",
    phrases: ["equals sign", "equal sign"],
    insert: "=",
  },
  {
    id: "plus",
    category: "punctuation",
    label: "Plus",
    phrases: ["plus sign"],
    insert: "+",
  },

  // —— Edit ——
  {
    id: "undo",
    category: "edit",
    label: "Undo",
    phrases: ["undo", "undo that", "undo last"],
    chords: ["ctrl+z"],
  },
  {
    id: "redo",
    category: "edit",
    label: "Redo",
    phrases: ["redo", "redo that"],
    chords: ["ctrl+y"],
  },
  {
    id: "scratch",
    category: "edit",
    label: "Scratch that",
    phrases: [
      "scratch that",
      "delete that",
      "strike that",
      "forget that",
      "wipe that",
    ],
    chords: ["ctrl+backspace"],
  },
  {
    id: "delete-word",
    category: "edit",
    label: "Delete previous word",
    phrases: [
      "delete previous word",
      "delete last word",
      "backspace word",
      "remove last word",
    ],
    chords: ["ctrl+backspace"],
  },
  {
    id: "delete-line",
    category: "edit",
    label: "Delete line",
    phrases: ["delete line", "delete this line", "clear line"],
    chords: ["home", "shift+end", "backspace"],
  },
  {
    id: "delete-paragraph",
    category: "edit",
    label: "Delete previous paragraph",
    phrases: [
      "delete previous paragraph",
      "delete last paragraph",
      "remove previous paragraph",
    ],
    chords: ["ctrl+shift+up", "backspace"],
  },
  {
    id: "delete-sentence",
    category: "edit",
    label: "Delete previous sentence",
    phrases: [
      "delete previous sentence",
      "delete last sentence",
      "remove previous sentence",
    ],
    // Approximate: select ~a sentence worth of words then delete
    chords: [
      "ctrl+shift+left",
      "ctrl+shift+left",
      "ctrl+shift+left",
      "ctrl+shift+left",
      "backspace",
    ],
  },
  {
    id: "backspace",
    category: "edit",
    label: "Backspace",
    phrases: ["backspace", "delete character", "press backspace"],
    chords: ["backspace"],
  },
  {
    id: "delete-forward",
    category: "edit",
    label: "Delete",
    phrases: ["press delete", "forward delete"],
    chords: ["delete"],
  },
  {
    id: "copy",
    category: "edit",
    label: "Copy",
    phrases: ["copy that", "copy", "copy selection"],
    chords: ["ctrl+c"],
  },
  {
    id: "cut",
    category: "edit",
    label: "Cut",
    phrases: ["cut that", "cut", "cut selection"],
    chords: ["ctrl+x"],
  },
  {
    id: "paste",
    category: "edit",
    label: "Paste",
    phrases: ["paste that", "paste", "paste here"],
    chords: ["ctrl+v"],
  },

  // —— Selection ——
  {
    id: "select-all",
    category: "select",
    label: "Select all",
    phrases: ["select all", "select everything"],
    chords: ["ctrl+a"],
  },
  {
    id: "select-prev-word",
    category: "select",
    label: "Select previous word",
    phrases: [
      "select previous word",
      "select last word",
      "select prior word",
    ],
    chords: ["ctrl+shift+left"],
  },
  {
    id: "select-next-word",
    category: "select",
    label: "Select next word",
    phrases: ["select next word", "select following word"],
    chords: ["ctrl+shift+right"],
  },
  {
    id: "select-prev-line",
    category: "select",
    label: "Select previous line",
    phrases: ["select previous line", "select last line", "select line above"],
    chords: ["shift+up"],
  },
  {
    id: "select-next-line",
    category: "select",
    label: "Select next line",
    phrases: ["select next line", "select line below"],
    chords: ["shift+down"],
  },
  {
    id: "select-prev-paragraph",
    category: "select",
    label: "Select previous paragraph",
    phrases: [
      "select previous paragraph",
      "select last paragraph",
      "select prior paragraph",
    ],
    chords: ["ctrl+shift+up"],
  },
  {
    id: "select-next-paragraph",
    category: "select",
    label: "Select next paragraph",
    phrases: ["select next paragraph", "select following paragraph"],
    chords: ["ctrl+shift+down"],
  },
  {
    id: "select-prev-sentence",
    category: "select",
    label: "Select previous sentence",
    phrases: [
      "select previous sentence",
      "select last sentence",
      "select prior sentence",
    ],
    chords: [
      "ctrl+shift+left",
      "ctrl+shift+left",
      "ctrl+shift+left",
      "ctrl+shift+left",
    ],
  },
  {
    id: "select-to-start",
    category: "select",
    label: "Select to start of line",
    phrases: [
      "select to start of line",
      "select to beginning of line",
      "select to line start",
    ],
    chords: ["shift+home"],
  },
  {
    id: "select-to-end",
    category: "select",
    label: "Select to end of line",
    phrases: ["select to end of line", "select to line end"],
    chords: ["shift+end"],
  },
  {
    id: "deselect",
    category: "select",
    label: "Deselect",
    phrases: ["deselect", "unselect", "clear selection"],
    chords: ["right"],
  },

  // —— Navigation ——
  {
    id: "go-start-line",
    category: "nav",
    label: "Go to start of line",
    phrases: [
      "go to start of line",
      "go to beginning of line",
      "line start",
      "beginning of line",
    ],
    chords: ["home"],
  },
  {
    id: "go-end-line",
    category: "nav",
    label: "Go to end of line",
    phrases: ["go to end of line", "line end", "end of line"],
    chords: ["end"],
  },
  {
    id: "go-start-doc",
    category: "nav",
    label: "Go to start",
    phrases: [
      "go to start",
      "go to beginning",
      "beginning of document",
      "start of document",
    ],
    chords: ["ctrl+home"],
  },
  {
    id: "go-end-doc",
    category: "nav",
    label: "Go to end",
    phrases: ["go to end", "end of document", "end of text"],
    chords: ["ctrl+end"],
  },
  {
    id: "move-left",
    category: "nav",
    label: "Move left",
    phrases: ["move left", "go left"],
    chords: ["left"],
  },
  {
    id: "move-right",
    category: "nav",
    label: "Move right",
    phrases: ["move right", "go right"],
    chords: ["right"],
  },
  {
    id: "move-up",
    category: "nav",
    label: "Move up",
    phrases: ["move up", "go up"],
    chords: ["up"],
  },
  {
    id: "move-down",
    category: "nav",
    label: "Move down",
    phrases: ["move down", "go down"],
    chords: ["down"],
  },
  {
    id: "word-left",
    category: "nav",
    label: "Previous word",
    phrases: ["previous word", "word left", "back one word"],
    chords: ["ctrl+left"],
  },
  {
    id: "word-right",
    category: "nav",
    label: "Next word",
    phrases: ["next word", "word right", "forward one word"],
    chords: ["ctrl+right"],
  },
  {
    id: "page-up",
    category: "nav",
    label: "Page up",
    phrases: ["page up"],
    chords: ["pageup"],
  },
  {
    id: "page-down",
    category: "nav",
    label: "Page down",
    phrases: ["page down"],
    chords: ["pagedown"],
  },
];

type PhraseEntry = { phrase: string; cmd: VoiceCommandDef };

let _sorted: PhraseEntry[] | null = null;

function phraseIndex(): PhraseEntry[] {
  if (_sorted) return _sorted;
  const entries: PhraseEntry[] = [];
  for (const cmd of VOICE_COMMANDS) {
    for (const p of cmd.phrases) {
      const phrase = normalizePhrase(p);
      if (phrase) entries.push({ phrase, cmd });
    }
  }
  entries.sort((a, b) => b.phrase.length - a.phrase.length);
  _sorted = entries;
  return entries;
}

export function normalizePhrase(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/['']/g, "'")
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Short list of high-value phrases to boost ASR recognition. */
export function voiceCommandBoostWords(): string[] {
  const priority = [
    "new line",
    "new paragraph",
    "undo",
    "redo",
    "scratch that",
    "delete that",
    "select previous paragraph",
    "select next paragraph",
    "select previous word",
    "select all",
    "copy that",
    "paste that",
    "cut that",
    "delete previous word",
    "delete previous paragraph",
    "go to end",
    "go to beginning",
    "bullet point",
    "question mark",
    "exclamation mark",
  ];
  return priority;
}

export function voiceCommandsByCategory(): Record<
  VoiceCommandCategory,
  VoiceCommandDef[]
> {
  const out: Record<VoiceCommandCategory, VoiceCommandDef[]> = {
    format: [],
    punctuation: [],
    edit: [],
    select: [],
    nav: [],
  };
  for (const c of VOICE_COMMANDS) out[c.category].push(c);
  return out;
}

/**
 * Split a transcript into typed text + hotkey actions.
 * Longest phrase match at token boundaries.
 */
export function parseVoiceCommands(transcript: string): VoiceSegment[] {
  const raw = transcript.replace(/\s+/g, " ").trim();
  if (!raw) return [];

  const norm = normalizePhrase(raw);
  if (!norm) return [{ kind: "text", text: raw }];

  // Map normalized char offsets → original (approx via word rebuild).
  // Work entirely on normalized tokens, then reconstruct text from original
  // by walking word-aligned slices of the original lowercased form.
  const origWords = raw.split(/\s+/);
  const normWords = norm.split(" ");
  // If word counts diverge (punctuation stripped), fall back to norm-only text.
  const useOrig = origWords.length === normWords.length;

  const segments: VoiceSegment[] = [];
  let i = 0;
  let textBuf: string[] = [];

  const flushText = () => {
    if (!textBuf.length) return;
    const joined = textBuf.join(" ").trim();
    textBuf = [];
    if (joined) segments.push({ kind: "text", text: joined });
  };

  const index = phraseIndex();

  while (i < normWords.length) {
    let matched: PhraseEntry | null = null;
    let matchLen = 0;
    const rest = normWords.slice(i).join(" ");
    for (const entry of index) {
      if (
        rest === entry.phrase ||
        rest.startsWith(`${entry.phrase} `)
      ) {
        matched = entry;
        matchLen = entry.phrase.split(" ").length;
        break;
      }
    }

    if (matched && matchLen > 0) {
      flushText();
      if (matched.cmd.insert != null) {
        // Attach insert to previous text when it's punctuation (no leading space).
        const ins = matched.cmd.insert;
        const last = segments[segments.length - 1];
        if (
          last?.kind === "text" &&
          ins.length <= 3 &&
          !ins.startsWith("\n") &&
          !ins.startsWith("\t")
        ) {
          last.text += ins;
        } else {
          segments.push({ kind: "text", text: ins });
        }
      } else if (matched.cmd.chords?.length) {
        segments.push({
          kind: "hotkeys",
          chords: matched.cmd.chords,
          label: matched.cmd.label,
        });
      }
      i += matchLen;
      continue;
    }

    textBuf.push(useOrig ? origWords[i]! : normWords[i]!);
    i += 1;
  }
  flushText();

  // Merge adjacent text segments (e.g. punct attached + following words).
  const merged: VoiceSegment[] = [];
  for (const seg of segments) {
    const prev = merged[merged.length - 1];
    if (seg.kind === "text" && prev?.kind === "text") {
      const a = prev.text;
      const b = seg.text;
      if (a.endsWith("\n") || a.endsWith("\t") || a.endsWith("• ")) {
        prev.text = a + b;
      } else if (/^[.,!?;:…—\-@#_%&*=+/\\"'”’)\]}]$/.test(b)) {
        prev.text = a + b;
      } else if (/^[.,!?;:…—\-@#_%&*=+/\\"'“”({\[]$/.test(a.slice(-1))) {
        prev.text = a + b;
      } else {
        prev.text = `${a} ${b}`;
      }
    } else {
      merged.push(seg);
    }
  }
  return merged;
}

export function segmentsHaveContent(segments: VoiceSegment[]): boolean {
  return segments.some(
    (s) =>
      (s.kind === "text" && s.text.length > 0) || s.kind === "hotkeys",
  );
}

export function segmentsTypedText(segments: VoiceSegment[]): string {
  return segments
    .filter((s): s is Extract<VoiceSegment, { kind: "text" }> => s.kind === "text")
    .map((s) => s.text)
    .join("");
}
