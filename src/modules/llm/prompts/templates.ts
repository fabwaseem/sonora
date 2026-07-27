import {
  CLEANUP_SYSTEM,
  buildCleanupUserMessage,
  type CleanupPromptVars,
} from "./cleanup";

export type PromptTemplateId =
  | "cleanup"
  | "email"
  | "coding"
  | "rewrite"
  | "translate"
  | "summarize";

export interface PromptTemplate {
  id: PromptTemplateId;
  label: string;
  system: string;
  buildUser: (vars: Record<string, unknown>) => string;
}

export const PROMPT_TEMPLATES: Record<PromptTemplateId, PromptTemplate> = {
  cleanup: {
    id: "cleanup",
    label: "Cleanup transcript",
    system: CLEANUP_SYSTEM,
    buildUser: (vars) =>
      buildCleanupUserMessage(vars as unknown as CleanupPromptVars),
  },
  email: {
    id: "email",
    label: "Email polish",
    system:
      "Rewrite the text as a clear professional email body. Keep facts. No subject line unless asked. Return only the email body.",
    buildUser: (v) => String(v.text || v.transcript || ""),
  },
  coding: {
    id: "coding",
    label: "Coding dictation",
    system:
      "Clean dictated programming notes. Preserve identifiers, paths, and code exactly. Fix only speech artifacts around them. Return only the cleaned text.",
    buildUser: (v) => String(v.text || v.transcript || ""),
  },
  rewrite: {
    id: "rewrite",
    label: "Rewrite",
    system:
      "Rewrite for clarity while preserving meaning. Do not invent facts. Return only the rewritten text.",
    buildUser: (v) => String(v.text || v.transcript || ""),
  },
  translate: {
    id: "translate",
    label: "Translate",
    system:
      "Translate the text into the target language. Preserve meaning. Return only the translation.",
    buildUser: (v) =>
      `Target language: ${v.language || "en"}\n\n${String(v.text || v.transcript || "")}`,
  },
  summarize: {
    id: "summarize",
    label: "Summarize",
    system:
      "Summarize concisely. Do not invent facts. Return only the summary.",
    buildUser: (v) => String(v.text || v.transcript || ""),
  },
};
