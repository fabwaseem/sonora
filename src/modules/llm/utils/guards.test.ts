import { passesGuards } from "./guards.ts";
import { buildCleanupUserMessage } from "../prompts/cleanup.ts";
import { DEFAULT_LLM_SETTINGS } from "../types/settings.ts";

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(msg);
}

assert(
  passesGuards(
    "see https://example.com/docs and C:\\Users\\a\\file.txt",
    "See https://example.com/docs and C:\\Users\\a\\file.txt",
  ),
  "should keep urls and paths",
);

assert(
  !passesGuards("open https://example.com/secret", "open the website please"),
  "should reject dropped urls",
);

const user = buildCleanupUserMessage({
  transcript: "um hello",
  language: "en",
  knownWords: ["Sonora"],
});
assert(user.includes("um hello"), "user msg includes transcript");
assert(user.includes("Sonora"), "user msg includes dictionary");
assert(DEFAULT_LLM_SETTINGS.serverUrl.includes("8080"), "default llama port");

console.log("llm guards/prompts: ok");
