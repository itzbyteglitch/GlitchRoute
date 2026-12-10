import type { ModelCapabilities, Protocol } from "@glitchroute/shared";

export interface OAuthConfig {
  authorizeUrl: string;
  tokenUrl: string;
  scopes: string[];
  usePkce: boolean;
  clientIdEnv?: string;
  clientSecretEnv?: string;
  extraAuthParams?: Record<string, string>;
}

export interface ProviderDefinition {
  id: string;
  name: string;
  baseUrl: string;
  protocol: Protocol;
  authKind: "api_key" | "oauth" | "none";
  modelsPath: string;
  docsUrl: string;
  supportsModelDiscovery: boolean;
  defaultHeaders?: Record<string, string>;
  oauth?: OAuthConfig;
  /** Seed models inserted on provider creation (id, display name, capabilities, context). */
  seedModels: Array<{
    id: string;
    displayName: string;
    contextTokens: number;
    inputCostPerMTok: number;
    outputCostPerMTok: number;
    capabilities: Partial<ModelCapabilities>;
  }>;
}

const base = {
  chat: true,
  streaming: true,
  tools: true,
  structuredOutput: false,
  vision: false,
  audioInput: false,
  audioOutput: false,
  embeddings: false,
  imageGeneration: false,
} satisfies ModelCapabilities;

export const PROVIDER_CATALOG: ProviderDefinition[] = [
  {
    id: "openai",
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    protocol: "openai",
    authKind: "api_key",
    modelsPath: "/models",
    docsUrl: "https://platform.openai.com/docs/api-reference",
    supportsModelDiscovery: true,
    seedModels: [
      { id: "gpt-4o", displayName: "GPT-4o", contextTokens: 128000, inputCostPerMTok: 2.5, outputCostPerMTok: 10, capabilities: { ...base, vision: true, structuredOutput: true } },
      { id: "gpt-4o-mini", displayName: "GPT-4o mini", contextTokens: 128000, inputCostPerMTok: 0.15, outputCostPerMTok: 0.6, capabilities: { ...base, vision: true, structuredOutput: true } },
      { id: "text-embedding-3-small", displayName: "Embedding 3 Small", contextTokens: 8191, inputCostPerMTok: 0.02, outputCostPerMTok: 0, capabilities: { ...base, chat: false, streaming: false, tools: false, embeddings: true } },
    ],
  },
  {
    id: "anthropic",
    name: "Anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    protocol: "anthropic",
    authKind: "api_key",
    modelsPath: "/models",
    docsUrl: "https://docs.anthropic.com/en/api",
    supportsModelDiscovery: true,
    defaultHeaders: { "anthropic-version": "2023-06-01" },
    seedModels: [
      { id: "claude-sonnet-4-5", displayName: "Claude Sonnet 4.5", contextTokens: 200000, inputCostPerMTok: 3, outputCostPerMTok: 15, capabilities: { ...base, vision: true } },
      { id: "claude-haiku-4-5", displayName: "Claude Haiku 4.5", contextTokens: 200000, inputCostPerMTok: 1, outputCostPerMTok: 5, capabilities: { ...base, vision: true } },
    ],
  },
  {
    id: "google",
    name: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    protocol: "gemini",
    authKind: "oauth",
    modelsPath: "/models",
    docsUrl: "https://ai.google.dev/api",
    supportsModelDiscovery: true,
    oauth: {
      authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://oauth2.googleapis.com/token",
      scopes: ["https://www.googleapis.com/auth/generative-language"],
      usePkce: true,
      clientIdEnv: "GOOGLE_OAUTH_CLIENT_ID",
      clientSecretEnv: "GOOGLE_OAUTH_CLIENT_SECRET",
      extraAuthParams: { access_type: "offline", prompt: "consent" },
    },
    seedModels: [
      { id: "gemini-2.5-pro", displayName: "Gemini 2.5 Pro", contextTokens: 1048576, inputCostPerMTok: 1.25, outputCostPerMTok: 10, capabilities: { ...base, vision: true, structuredOutput: true } },
      { id: "gemini-2.5-flash", displayName: "Gemini 2.5 Flash", contextTokens: 1048576, inputCostPerMTok: 0.3, outputCostPerMTok: 2.5, capabilities: { ...base, vision: true, structuredOutput: true } },
      { id: "text-embedding-004", displayName: "Gemini Embedding", contextTokens: 2048, inputCostPerMTok: 0, outputCostPerMTok: 0, capabilities: { ...base, chat: false, streaming: false, tools: false, embeddings: true } },
    ],
  },
  {
    id: "groq",
    name: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    protocol: "openai",
    authKind: "api_key",
    modelsPath: "/models",
    docsUrl: "https://console.groq.com/docs",
    supportsModelDiscovery: true,
    seedModels: [
      { id: "llama-3.3-70b-versatile", displayName: "Llama 3.3 70B", contextTokens: 131072, inputCostPerMTok: 0.59, outputCostPerMTok: 0.79, capabilities: { ...base } },
    ],
  },
  {
    id: "mistral",
    name: "Mistral",
    baseUrl: "https://api.mistral.ai/v1",
    protocol: "openai",
    authKind: "api_key",
    modelsPath: "/models",
    docsUrl: "https://docs.mistral.ai",
    supportsModelDiscovery: true,
    seedModels: [
      { id: "mistral-large-latest", displayName: "Mistral Large", contextTokens: 131072, inputCostPerMTok: 2, outputCostPerMTok: 6, capabilities: { ...base } },
    ],
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    protocol: "openai",
    authKind: "api_key",
    modelsPath: "/models",
    docsUrl: "https://api-docs.deepseek.com",
    supportsModelDiscovery: true,
    seedModels: [
      { id: "deepseek-chat", displayName: "DeepSeek Chat", contextTokens: 65536, inputCostPerMTok: 0.27, outputCostPerMTok: 1.1, capabilities: { ...base } },
      { id: "deepseek-reasoner", displayName: "DeepSeek Reasoner", contextTokens: 65536, inputCostPerMTok: 0.55, outputCostPerMTok: 2.19, capabilities: { ...base } },
    ],
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    protocol: "openai",
    authKind: "api_key",
    modelsPath: "/models",
    docsUrl: "https://openrouter.ai/docs",
    supportsModelDiscovery: true,
    defaultHeaders: { "HTTP-Referer": "https://glitchroute.dev", "X-Title": "GlitchRoute" },
    seedModels: [],
  },
  {
    id: "together",
    name: "Together AI",
    baseUrl: "https://api.together.xyz/v1",
    protocol: "openai",
    authKind: "api_key",
    modelsPath: "/models",
    docsUrl: "https://docs.together.ai",
    supportsModelDiscovery: true,
    seedModels: [],
  },
  {
    id: "fireworks",
    name: "Fireworks AI",
    baseUrl: "https://api.fireworks.ai/inference/v1",
    protocol: "openai",
    authKind: "api_key",
    modelsPath: "/models",
    docsUrl: "https://docs.fireworks.ai",
    supportsModelDiscovery: true,
    seedModels: [],
  },
  {
    id: "xai",
    name: "xAI",
    baseUrl: "https://api.x.ai/v1",
    protocol: "openai",
    authKind: "api_key",
    modelsPath: "/models",
    docsUrl: "https://docs.x.ai",
    supportsModelDiscovery: true,
    seedModels: [
      { id: "grok-4", displayName: "Grok 4", contextTokens: 256000, inputCostPerMTok: 3, outputCostPerMTok: 15, capabilities: { ...base, vision: true } },
    ],
  },
  {
    id: "cerebras",
    name: "Cerebras",
    baseUrl: "https://api.cerebras.ai/v1",
    protocol: "openai",
    authKind: "api_key",
    modelsPath: "/models",
    docsUrl: "https://inference-docs.cerebras.ai",
    supportsModelDiscovery: true,
    seedModels: [],
  },
  {
    id: "cohere",
    name: "Cohere",
    baseUrl: "https://api.cohere.com/compatibility/v1",
    protocol: "openai",
    authKind: "api_key",
    modelsPath: "/models",
    docsUrl: "https://docs.cohere.com",
    supportsModelDiscovery: true,
    seedModels: [],
  },
  {
    id: "moonshot",
    name: "Moonshot",
    baseUrl: "https://api.moonshot.ai/v1",
    protocol: "openai",
    authKind: "api_key",
    modelsPath: "/models",
    docsUrl: "https://platform.moonshot.ai/docs",
    supportsModelDiscovery: true,
    seedModels: [],
  },
  {
    id: "perplexity",
    name: "Perplexity",
    baseUrl: "https://api.perplexity.ai",
    protocol: "openai",
    authKind: "api_key",
    modelsPath: "/models",
    docsUrl: "https://docs.perplexity.ai",
    supportsModelDiscovery: false,
    seedModels: [
      { id: "sonar-pro", displayName: "Sonar Pro", contextTokens: 200000, inputCostPerMTok: 3, outputCostPerMTok: 15, capabilities: { ...base, tools: false } },
    ],
  },
];

export const CUSTOM_PROVIDER_ID = "custom";

export function getProviderDefinition(id: string): ProviderDefinition | undefined {
  return PROVIDER_CATALOG.find((p) => p.id === id);
}

export function providerCatalogSummary() {
  return PROVIDER_CATALOG.map((p) => ({
    id: p.id,
    name: p.name,
    baseUrl: p.baseUrl,
    protocol: p.protocol,
    authKind: p.authKind,
    supportsOAuth: Boolean(p.oauth),
    supportsModelDiscovery: p.supportsModelDiscovery,
    docsUrl: p.docsUrl,
  }));
}
