import { z } from 'zod'

// Server configuration only. Never import this module into renderer/client code.
export const DEFAULT_THINKER_MODEL = 'gpt-6.1-sol'
export const DEFAULT_IMAGE_MODEL = 'gpt-image-2.5-sunburst'

const optionalSecret = z.preprocess(
 value => typeof value === 'string' && !value.trim() ? undefined : value,
 z.string().trim().min(1).optional(),
)
const mockFlag = z.preprocess(
 value => value === undefined ? true : value === 'true' ? true : value === 'false' ? false : value,
 z.boolean(),
)
export const ServerEnvSchema = z.object({
 OPENAI_API_KEY: optionalSecret,
 OPENAI_TTS_MODEL: z.string().trim().min(1).default('gpt-4o-mini-tts'),
 OPENAI_TTS_VOICE: z.string().trim().min(1).default('marin'),
 THINKER_MODEL: z.string().trim().min(1).default(DEFAULT_THINKER_MODEL),
 IMAGE_MODEL: z.string().trim().min(1).default(DEFAULT_IMAGE_MODEL),
 USE_MOCK_ETAPE_2: mockFlag,
 SYNAPSE_KLING_AVATAR_ENABLED: z.preprocess(value => value === undefined ? false : value === 'true' ? true : value === 'false' ? false : value, z.boolean()),
 SYNAPSE_KLING_LEGACY_ENABLED: z.preprocess(value => value === undefined ? false : value === 'true' ? true : value === 'false' ? false : value, z.boolean()),
 SYNAPSE_KLING_LEGACY_CONFIRMED_AT: optionalSecret,
 SYNAPSE_KLING_NATIVE_CONFIRMED_AT: optionalSecret,
 ELEVENLABS_API_KEY: optionalSecret,
 ELEVENLABS_MODEL: z.string().trim().min(1).default('eleven_v4'),
 ELEVENLABS_DEFAULT_VOICE_ID: optionalSecret,
 SYNAPSE_KLING_MODEL: z.string().optional(),
 KLING_API_KEY: optionalSecret,
 KLING_BASE_URL: z.string().url().default('https://api-singapore.klingai.com'),
 KLING_VIDEO_RESOLUTION: z.literal('720p').default('720p'),
})
export type ServerEnv = z.infer<typeof ServerEnvSchema>

export function parseServerEnv(rawEnv: unknown): ServerEnv {
 return ServerEnvSchema.parse(rawEnv)
}

export function requireOpenAIKey(env: ServerEnv): string {
 if (!env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is not configured on the server.')
 return env.OPENAI_API_KEY
}
