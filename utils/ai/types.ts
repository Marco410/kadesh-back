import type { AiProviderKey } from "./constants";
import type { TokenUsage } from "./tokenCredits";

export type { AiProviderKey };

/** A photo sent with the prompt (vision). Base64 without the `data:` prefix. */
export type AiImage = {
  mediaType: "image/jpeg" | "image/png" | "image/webp";
  base64: string;
};

export type AiCompletionParams = {
  apiKey: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
  /** Photos the model reads before the text. */
  images?: AiImage[];
  /** Gives up after this long (default 120 s). */
  timeoutMs?: number;
};

export type AiCompletionResult = {
  text: string;
  usage: TokenUsage;
};

export type AiProviderAdapter = {
  key: AiProviderKey;
  defaultModel: string;
  complete: (params: AiCompletionParams) => Promise<AiCompletionResult>;
};
