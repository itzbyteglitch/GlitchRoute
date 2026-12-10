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

export type ProviderCategory =
  | "frontier"
  | "fast-inference"
  | "aggregator"
  | "enterprise"
  | "regional"
  | "community";

export interface ProviderDefinition {
  id: string;
  name: string;
  baseUrl: string;
  protocol: Protocol;
  authKind: "api_key" | "oauth" | "none";
  modelsPath: string;
  docsUrl: string;
  category: ProviderCategory;
  supportsModelDiscovery: boolean;
  /** `binding` providers run through a Worker binding (Workers AI) instead of an HTTP fetch. */
  transport?: "http" | "binding";
  /** Preset ships a placeholder URL (resource name, project id) the user must edit. */
  requiresBaseUrlEdit?: boolean;
  note?: string;
  defaultHeaders?: Record<string, string>;
  oauth?: OAuthConfig;
  seedModels: Array<{
    id: string;
    displayName: string;
    contextTokens: number;
    inputCostPerMTok: number;
    outputCostPerMTok: number;
    capabilities: Partial<ModelCapabilities>;
  }>;
}

const chat = {
  chat: true,
  streaming: true,
  tools: true,
  structuredOutput: true,
  vision: false,
  audioInput: false,
  audioOutput: false,
  embeddings: false,
  imageGeneration: false,
} satisfies ModelCapabilities;

const vision = { ...chat, vision: true } satisfies ModelCapabilities;
const embedding = {
  ...chat,
  chat: false,
  streaming: false,
  tools: false,
  structuredOutput: false,
  embeddings: true,
} satisfies ModelCapabilities;

type Seed = [
  id: string,
  displayName: string,
  contextTokens: number,
  inputCostPerMTok: number,
  outputCostPerMTok: number,
  capabilities?: Partial<ModelCapabilities>,
];

function seed([id, displayName, contextTokens, input, output, caps]: Seed) {
  return {
    id,
    displayName,
    contextTokens,
    inputCostPerMTok: input,
    outputCostPerMTok: output,
    capabilities: caps ?? chat,
  };
}

function entry(
  id: string,
  name: string,
  baseUrl: string,
  category: ProviderCategory,
  docsUrl: string,
  seeds: Seed[] = [],
  extra: Partial<ProviderDefinition> = {},
): ProviderDefinition {
  return {
    id,
    name,
    baseUrl,
    protocol: "openai",
    authKind: "api_key",
    modelsPath: "/models",
    docsUrl,
    category,
    supportsModelDiscovery: true,
    seedModels: seeds.map(seed),
    ...extra,
  };
}

/**
 * 50 provider presets. Base URLs are the public API roots (without a trailing
 * `/chat/completions`); model seeds are editable starting points and every
 * provider supports live discovery.
 */
export const PROVIDER_CATALOG: ProviderDefinition[] = [
  entry("openai", "OpenAI", "https://api.openai.com/v1", "frontier", "https://platform.openai.com/docs/api-reference", [
    ["gpt-4o", "GPT-4o", 128000, 2.5, 10, vision],
    ["gpt-4o-mini", "GPT-4o mini", 128000, 0.15, 0.6, vision],
    ["o4-mini", "o4-mini", 200000, 1.1, 4.4, vision],
    ["text-embedding-3-small", "Embedding 3 Small", 8191, 0.02, 0, embedding],
  ]),
  entry("anthropic", "Anthropic", "https://api.anthropic.com/v1", "frontier", "https://docs.anthropic.com/en/api", [
    ["claude-sonnet-4-5", "Claude Sonnet 4.5", 200000, 3, 15, vision],
    ["claude-haiku-4-5", "Claude Haiku 4.5", 200000, 1, 5, vision],
  ], { protocol: "anthropic", defaultHeaders: { "anthropic-version": "2023-06-01" } }),
  entry("gemini", "Google Gemini", "https://generativelanguage.googleapis.com/v1beta", "frontier", "https://ai.google.dev/api", [
    ["gemini-2.5-pro", "Gemini 2.5 Pro", 1048576, 1.25, 10, vision],
    ["gemini-2.5-flash", "Gemini 2.5 Flash", 1048576, 0.3, 2.5, vision],
    ["text-embedding-004", "Gemini Embedding", 2048, 0, 0, embedding],
  ], {
    protocol: "gemini",
    authKind: "oauth",
    oauth: {
      authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://oauth2.googleapis.com/token",
      scopes: ["https://www.googleapis.com/auth/generative-language"],
      usePkce: true,
      clientIdEnv: "GOOGLE_OAUTH_CLIENT_ID",
      clientSecretEnv: "GOOGLE_OAUTH_CLIENT_SECRET",
      extraAuthParams: { access_type: "offline", prompt: "consent" },
    },
  }),
  entry("groq", "Groq", "https://api.groq.com/openai/v1", "fast-inference", "https://console.groq.com/docs", [
    ["llama-3.3-70b-versatile", "Llama 3.3 70B", 131072, 0.59, 0.79],
    ["llama-3.1-8b-instant", "Llama 3.1 8B Instant", 131072, 0.05, 0.08],
  ]),
  entry("mistral", "Mistral AI", "https://api.mistral.ai/v1", "frontier", "https://docs.mistral.ai", [
    ["mistral-large-latest", "Mistral Large", 131072, 2, 6],
    ["mistral-small-latest", "Mistral Small", 131072, 0.2, 0.6],
  ]),
  entry("codestral", "Mistral Codestral", "https://codestral.mistral.ai/v1", "frontier", "https://docs.mistral.ai/capabilities/code_generation/", [
    ["codestral-latest", "Codestral", 256000, 0.3, 0.9],
  ]),
  entry("deepseek", "DeepSeek", "https://api.deepseek.com/v1", "frontier", "https://api-docs.deepseek.com", [
    ["deepseek-chat", "DeepSeek Chat", 65536, 0.27, 1.1],
    ["deepseek-reasoner", "DeepSeek Reasoner", 65536, 0.55, 2.19],
  ]),
  entry("xai", "xAI Grok", "https://api.x.ai/v1", "frontier", "https://docs.x.ai", [
    ["grok-4", "Grok 4", 256000, 3, 15, vision],
    ["grok-3-mini", "Grok 3 Mini", 131072, 0.3, 0.5],
  ]),
  entry("openrouter", "OpenRouter", "https://openrouter.ai/api/v1", "aggregator", "https://openrouter.ai/docs", [
    ["openai/gpt-4o", "GPT-4o via OpenRouter", 128000, 2.5, 10, vision],
    ["anthropic/claude-sonnet-4.5", "Claude Sonnet 4.5 via OpenRouter", 200000, 3, 15, vision],
  ]),
  entry("together", "Together AI", "https://api.together.xyz/v1", "fast-inference", "https://docs.together.ai", [
    ["meta-llama/Llama-3.3-70B-Instruct-Turbo", "Llama 3.3 70B Turbo", 131072, 0.88, 0.88],
  ]),
  entry("fireworks", "Fireworks AI", "https://api.fireworks.ai/inference/v1", "fast-inference", "https://docs.fireworks.ai", [
    ["accounts/fireworks/models/llama-v3p3-70b-instruct", "Llama 3.3 70B", 131072, 0.9, 0.9],
  ]),
  entry("cerebras", "Cerebras", "https://api.cerebras.ai/v1", "fast-inference", "https://inference-docs.cerebras.ai", [
    ["llama-3.3-70b", "Llama 3.3 70B", 131072, 0.85, 1.2],
  ]),
  entry("sambanova", "SambaNova", "https://api.sambanova.ai/v1", "fast-inference", "https://docs.sambanova.ai", [
    ["Meta-Llama-3.3-70B-Instruct", "Llama 3.3 70B", 131072, 0.6, 1.2],
  ]),
  entry("deepinfra", "DeepInfra", "https://api.deepinfra.com/v1/openai", "fast-inference", "https://deepinfra.com/docs", [
    ["meta-llama/Llama-3.3-70B-Instruct", "Llama 3.3 70B", 131072, 0.23, 0.4],
  ]),
  entry("hyperbolic", "Hyperbolic", "https://api.hyperbolic.xyz/v1", "fast-inference", "https://docs.hyperbolic.xyz", [
    ["meta-llama/Llama-3.3-70B-Instruct", "Llama 3.3 70B", 131072, 0.4, 0.4],
  ]),
  entry("novita", "Novita AI", "https://api.novita.ai/openai/v1", "fast-inference", "https://novita.ai/docs", [
    ["meta-llama/llama-3.3-70b-instruct", "Llama 3.3 70B", 131072, 0.39, 0.39],
  ]),
  entry("lambda", "Lambda Inference", "https://api.lambda.ai/v1", "fast-inference", "https://docs.lambda.ai", [
    ["llama-3.3-70b-instruct-fp8", "Llama 3.3 70B FP8", 131072, 0.12, 0.3],
  ]),
  entry("baseten", "Baseten", "https://inference.baseten.co/v1", "fast-inference", "https://docs.baseten.co", [
    ["deepseek-ai/DeepSeek-V3", "DeepSeek V3", 131072, 0.77, 0.77],
  ]),
  entry("chutes", "Chutes", "https://llm.chutes.ai/v1", "community", "https://chutes.ai/docs", [
    ["deepseek-ai/DeepSeek-V3", "DeepSeek V3", 131072, 0.3, 1.2],
  ]),
  entry("featherless", "Featherless AI", "https://api.featherless.ai/v1", "community", "https://featherless.ai/docs", []),
  entry("ollama-cloud", "Ollama Cloud", "https://ollama.com/v1", "community", "https://docs.ollama.com/cloud", [
    ["gpt-oss:120b", "GPT-OSS 120B", 131072, 0, 0],
  ]),
  entry("nvidia", "NVIDIA NIM", "https://integrate.api.nvidia.com/v1", "enterprise", "https://docs.nvidia.com/nim", [
    ["meta/llama-3.3-70b-instruct", "Llama 3.3 70B", 131072, 0, 0],
  ]),
  entry("cohere", "Cohere", "https://api.cohere.com/compatibility/v1", "enterprise", "https://docs.cohere.com", [
    ["command-a-03-2025", "Command A", 256000, 2.5, 10],
  ]),
  entry("ai21", "AI21 Labs", "https://api.ai21.com/studio/v1", "enterprise", "https://docs.ai21.com", [
    ["jamba-large-1.7", "Jamba Large 1.7", 256000, 2, 8],
  ]),
  entry("upstage", "Upstage", "https://api.upstage.ai/v1", "enterprise", "https://developers.upstage.ai", [
    ["solar-pro2", "Solar Pro 2", 65536, 0.25, 0.25],
  ]),
  entry("huggingface", "Hugging Face Router", "https://router.huggingface.co/v1", "aggregator", "https://huggingface.co/docs/inference-providers", [
    ["meta-llama/Llama-3.3-70B-Instruct", "Llama 3.3 70B", 131072, 0.6, 0.6],
  ]),
  entry("replicate", "Replicate", "https://api.replicate.com/v1", "aggregator", "https://replicate.com/docs", [], {
    supportsModelDiscovery: false,
    note: "Replicate exposes per-model prediction endpoints; register models manually.",
  }),
  entry("requesty", "Requesty", "https://router.requesty.ai/v1", "aggregator", "https://docs.requesty.ai", [
    ["openai/gpt-4o-mini", "GPT-4o mini via Requesty", 128000, 0.15, 0.6, vision],
  ]),
  entry("unorouter", "UnoRouter", "https://api.unorouter.com/v1", "aggregator", "https://unorouter.com", []),
  entry("aimlapi", "AI/ML API", "https://api.aimlapi.com/v1", "aggregator", "https://docs.aimlapi.com", [
    ["gpt-4o-mini", "GPT-4o mini", 128000, 0.15, 0.6, vision],
  ]),
  entry("blackbox", "Blackbox AI", "https://api.blackbox.ai/v1", "aggregator", "https://docs.blackbox.ai", []),
  entry("bytez", "Bytez", "https://api.bytez.com/models/v2/openai/v1", "aggregator", "https://docs.bytez.com", []),
  entry("netwrck", "Netwrck", "https://netwrck.com/v1", "aggregator", "https://netwrck.com", []),
  entry("arcee", "Arcee AI", "https://api.arcee.ai/api/v1", "frontier", "https://docs.arcee.ai", [
    ["afm-4.5b", "AFM 4.5B", 65536, 0.2, 0.4],
  ]),
  entry("perplexity", "Perplexity", "https://api.perplexity.ai", "frontier", "https://docs.perplexity.ai", [
    ["sonar-pro", "Sonar Pro", 200000, 3, 15],
    ["sonar", "Sonar", 128000, 1, 1],
  ]),
  entry("moonshot", "Moonshot Kimi", "https://api.moonshot.ai/v1", "regional", "https://platform.moonshot.ai/docs", [
    ["kimi-k2-0905-preview", "Kimi K2", 256000, 0.6, 2.5],
  ]),
  entry("alibaba", "Alibaba DashScope", "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", "regional", "https://www.alibabacloud.com/help/en/model-studio", [
    ["qwen3-max", "Qwen3 Max", 262144, 1.2, 6],
    ["qwen3-coder-plus", "Qwen3 Coder Plus", 1048576, 1, 5],
  ]),
  entry("baidu", "Baidu Qianfan", "https://qianfan.baidubce.com/v2", "regional", "https://cloud.baidu.com/doc/WENXINWORKSHOP", [
    ["ernie-4.5-turbo-128k", "ERNIE 4.5 Turbo", 128000, 0.6, 1.8],
  ]),
  entry("bigmodel", "Zhipu GLM", "https://open.bigmodel.cn/api/paas/v4", "regional", "https://docs.bigmodel.cn", [
    ["glm-4.6", "GLM-4.6", 200000, 0.6, 2.2],
  ]),
  entry("minimax", "MiniMax", "https://api.minimax.io/v1", "regional", "https://platform.minimax.io/docs", [
    ["MiniMax-M2", "MiniMax M2", 200000, 0.3, 1.2],
  ]),
  entry("yi", "01.AI Yi", "https://api.lingyiwanwu.com/v1", "regional", "https://platform.lingyiwanwu.com/docs", [
    ["yi-lightning", "Yi Lightning", 16384, 0.14, 0.14],
  ]),
  entry("baichuan", "Baichuan", "https://api.baichuan-ai.com/v1", "regional", "https://platform.baichuan-ai.com/docs", [
    ["Baichuan4-Turbo", "Baichuan4 Turbo", 32768, 2, 2],
  ]),
  entry("stepfun", "StepFun", "https://api.stepfun.com/v1", "regional", "https://platform.stepfun.com/docs", [
    ["step-2-16k", "Step-2", 16384, 1, 2],
  ]),
  entry("volcengine", "Volcengine Ark", "https://ark.cn-beijing.volces.com/api/v3", "regional", "https://www.volcengine.com/docs/82379", [
    ["doubao-seed-1-6", "Doubao Seed 1.6", 256000, 0.1, 0.3],
  ]),
  entry("sparkdesk", "iFlytek Spark", "https://spark-api-open.xf-yun.com/v1", "regional", "https://www.xfyun.cn/doc/spark", [
    ["generalv3.5", "Spark 3.5", 8192, 0.5, 0.5],
  ]),
  entry("siliconflow", "SiliconFlow", "https://api.siliconflow.com/v1", "aggregator", "https://docs.siliconflow.com", [
    ["deepseek-ai/DeepSeek-V3", "DeepSeek V3", 131072, 0.27, 1.1],
  ]),
  entry("scaleway", "Scaleway Generative APIs", "https://api.scaleway.ai/v1", "enterprise", "https://www.scaleway.com/en/docs/generative-apis", [
    ["llama-3.3-70b-instruct", "Llama 3.3 70B", 131072, 0.9, 0.9],
  ]),
  entry("nebius", "Nebius AI Studio", "https://api.tokenfactory.nebius.com/v1", "enterprise", "https://docs.nebius.com", [
    ["meta-llama/Llama-3.3-70B-Instruct", "Llama 3.3 70B", 131072, 0.13, 0.4],
  ]),
  entry("azure-openai", "Azure OpenAI", "https://your-resource.openai.azure.com/openai/v1", "enterprise", "https://learn.microsoft.com/azure/ai-services/openai", [
    ["gpt-4o", "GPT-4o (deployment name)", 128000, 2.5, 10, vision],
  ], {
    requiresBaseUrlEdit: true,
    note: "Replace your-resource with your Azure OpenAI resource name. Model ids must match your deployment names.",
  }),
  entry("vertex", "Google Vertex AI", "https://us-central1-aiplatform.googleapis.com/v1/projects/your-project/locations/us-central1/publishers/google", "enterprise", "https://cloud.google.com/vertex-ai/generative-ai/docs", [
    ["gemini-2.5-flash", "Gemini 2.5 Flash", 1048576, 0.3, 2.5, vision],
  ], {
    protocol: "gemini",
    requiresBaseUrlEdit: true,
    note: "Replace your-project and the region. Vertex expects an OAuth bearer token from a service account.",
  }),
  entry("pollinations", "Pollinations (keyless)", "https://text.pollinations.ai/openai", "community", "https://github.com/pollinations/pollinations", [
    ["openai", "Pollinations GPT", 32000, 0, 0, chat],
    ["openai-fast", "Pollinations Fast", 32000, 0, 0, chat],
    ["openai-large", "Pollinations Large", 128000, 0, 0, chat],
  ], {
    authKind: "none",
    supportsModelDiscovery: false,
    note: "Keyless free tier: add an account with no credential and it routes immediately. Rate limited by the upstream, so pair it with a paid fallback.",
  }),
  entry("workers-ai", "Cloudflare Workers AI", "https://api.cloudflare.com/client/v4/accounts/me/ai/v1", "fast-inference", "https://developers.cloudflare.com/workers-ai/", [
    ["@cf/openai/gpt-oss-120b", "GPT-OSS 120B", 131072, 0.35, 0.75, chat],
    ["@cf/openai/gpt-oss-20b", "GPT-OSS 20B", 131072, 0.2, 0.3, chat],
    ["@cf/meta/llama-3.3-70b-instruct-fp8-fast", "Llama 3.3 70B", 24000, 0.29, 2.25, chat],
    ["@cf/qwen/qwen2.5-coder-32b-instruct", "Qwen2.5 Coder 32B", 32768, 0.66, 1, chat],
    ["@cf/meta/llama-3.2-11b-vision-instruct", "Llama 3.2 11B Vision", 16384, 0.49, 0.68, vision],
    ["@cf/baai/bge-small-en-v1.5", "BGE Small EN", 512, 0.02, 0, embedding],
  ], {
    authKind: "none",
    transport: "binding",
    supportsModelDiscovery: false,
    note: "Runs on your own Cloudflare account through the AI binding: no API key, no per-IP cap, and the free daily neuron allowance covers most testing.",
  }),
];

export function getProviderDefinition(id: string): ProviderDefinition | undefined {
  return PROVIDER_CATALOG.find((provider) => provider.id === id);
}

export function providerCatalogSummary() {
  return PROVIDER_CATALOG.map((p) => ({
    id: p.id,
    name: p.name,
    baseUrl: p.baseUrl,
    protocol: p.protocol,
    authKind: p.authKind,
    category: p.category,
    supportsOAuth: Boolean(p.oauth),
    supportsModelDiscovery: p.supportsModelDiscovery,
    requiresBaseUrlEdit: Boolean(p.requiresBaseUrlEdit),
    note: p.note ?? null,
    docsUrl: p.docsUrl,
    modelCount: p.seedModels.length,
  }));
}

export const CUSTOM_PROVIDER_ID = "custom";
