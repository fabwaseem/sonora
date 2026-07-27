import {
  PROMPT_TEMPLATES,
  type PromptTemplateId,
} from "../prompts/templates";
import type { ChatMessage } from "../types/chat";
import {
  CLEANUP_SYSTEM,
  buildCleanupUserMessage,
  type CleanupPromptVars,
} from "../prompts/cleanup";

export class PromptService {
  listTemplates(): { id: PromptTemplateId; label: string }[] {
    return Object.values(PROMPT_TEMPLATES).map((t) => ({
      id: t.id,
      label: t.label,
    }));
  }

  build(
    id: PromptTemplateId,
    vars: Record<string, unknown>,
    opts?: { systemOverride?: string },
  ): ChatMessage[] {
    const tpl = PROMPT_TEMPLATES[id];
    if (!tpl) throw new Error(`Unknown prompt template: ${id}`);
    const system = (opts?.systemOverride || tpl.system).trim();
    const user = tpl.buildUser(vars).trim();
    const messages: ChatMessage[] = [];
    if (system) messages.push({ role: "system", content: system });
    messages.push({ role: "user", content: user });
    return messages;
  }

  buildCleanup(
    vars: CleanupPromptVars,
    opts?: { globalSystem?: string; customCleanup?: string },
  ): ChatMessage[] {
    const systemParts = [CLEANUP_SYSTEM];
    if (opts?.globalSystem?.trim()) systemParts.push(opts.globalSystem.trim());
    const user = buildCleanupUserMessage({
      ...vars,
      customInstructions:
        vars.customInstructions || opts?.customCleanup || undefined,
    });
    return [
      { role: "system", content: systemParts.join("\n\n") },
      { role: "user", content: user },
    ];
  }
}
