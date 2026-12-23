import type { z } from 'zod'
import type { ThinkerOutputSchema } from './thinker.schema'

export type ThinkerOutput = z.infer<typeof ThinkerOutputSchema>
