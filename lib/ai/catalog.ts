export type Provider = 'openrouter' | 'anthropic' | 'openai' | 'google'
export type Tier = 'free' | 'paid'

export const PROVIDERS: { id: Provider; label: string; keyEnv: string }[] = [
  { id: 'openrouter', label: 'OpenRouter (many models, free tier available)', keyEnv: 'OPENROUTER_API_KEY' },
  { id: 'anthropic', label: 'Anthropic (Claude)', keyEnv: 'ANTHROPIC_API_KEY' },
  { id: 'openai', label: 'OpenAI', keyEnv: 'OPENAI_API_KEY' },
  { id: 'google', label: 'Google (Gemini)', keyEnv: 'GOOGLE_API_KEY' },
]

/** Starting points only. Model availability and free quotas change; confirm in the provider's console. */
export const PRESETS: { label: string; tier: Tier; provider: Provider; model: string; note: string }[] = [
  { label: 'Claude Sonnet 5.5', tier: 'paid', provider: 'anthropic', model: 'claude-sonnet-5-5', note: 'Balanced quality and cost' },
  { label: 'Claude Haiku 5.5', tier: 'paid', provider: 'anthropic', model: 'claude-haiku-5-5', note: 'Fast and low cost, good for extraction' },
  { label: 'Claude Opus 5.5', tier: 'paid', provider: 'anthropic', model: 'claude-opus-5-5', note: 'Highest quality, for hard reasoning' },
  { label: 'OpenRouter free model (example)', tier: 'free', provider: 'openrouter', model: 'meta-llama/llama-3.3-70b-instruct:free', note: 'Example ID. Check the current free list on openrouter.ai' },
]

/** One-click free models, in the order they are tried. IDs come from each provider's own free list; confirm there if one is rejected. */
export const QUICK_FREE: { id: string; label: string; provider: Provider; model: string; note: string }[] = [
  { id: 'gemini', label: 'Google Gemini Flash', provider: 'google', model: 'gemini-flash-latest', note: 'Best free option for long statements. If the test fails, copy the current Flash name from aistudio.google.com' },
  { id: 'or-free', label: 'OpenRouter Free Router', provider: 'openrouter', model: 'openrouter/free', note: 'Picks any currently free model that fits the request, so it never goes out of date' },
  { id: 'nemo-ultra', label: 'Nemotron 3 Ultra', provider: 'openrouter', model: 'nvidia/nemotron-3-ultra-550b-a55b:free', note: 'Most used free model on OpenRouter' },
  { id: 'nemo-vl', label: 'Nemotron 3.5 Super VL', provider: 'openrouter', model: 'nvidia/nemotron-3.5-super-vl:free', note: 'Backup' },
  { id: 'nemo-light', label: 'Nemotron 3.5 Lightning', provider: 'openrouter', model: 'nvidia/nemotron-3.5-lightning:free', note: 'Fast, light backup' },
]

/** Everything the "Add a model" dropdown offers. One entry per model; the key is entered at add time. */
export const MODEL_CHOICES: { id: string; label: string; tier: Tier; provider: Provider; model: string; note: string }[] = [
  ...QUICK_FREE.map(q => ({ id: q.id, label: q.label, tier: 'free' as Tier, provider: q.provider, model: q.model, note: q.note })),
  { id: 'claude-haiku', label: 'Claude Haiku 5.5', tier: 'paid', provider: 'anthropic', model: 'claude-haiku-5-5', note: 'Fast and low cost, good for extraction' },
  { id: 'claude-sonnet', label: 'Claude Sonnet 5.5', tier: 'paid', provider: 'anthropic', model: 'claude-sonnet-5-5', note: 'Balanced quality and cost' },
  { id: 'claude-opus', label: 'Claude Opus 5.5', tier: 'paid', provider: 'anthropic', model: 'claude-opus-5-5', note: 'Highest quality, for hard reasoning' },
]
