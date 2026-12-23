import { z } from 'zod'
import { advancePhase2 } from '../../../cloudflare/native/phase2'
import type { CloudStore } from '../../../cloudflare/native/store'
export function handleVideoStatusRoute(jobId:string,store:CloudStore){return advancePhase2(store,'video',z.string().uuid().parse(jobId))}
