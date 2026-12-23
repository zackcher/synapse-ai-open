import type { PublicSettings, Settings, SettingsUpdate } from '../shared/types'
import { DEFAULT_SETTINGS } from '../shared/types'
import { Store } from './store'
import { settingsSchema } from './validation'

export class SettingsStore {
  constructor(private store: Store, private env: Record<string, string | undefined> = process.env) {}
  private base(provider: 'text' | 'image' | 'jev') {
    return this.env[`SYNAPSE_${provider.toUpperCase()}_BASE_URL`] || DEFAULT_SETTINGS[provider].baseUrl
  }
  config(): Settings {
    const config = structuredClone((this.store.get('preferences', 'providers') as Settings | undefined) ?? DEFAULT_SETTINGS)
    for (const provider of ['text', 'image', 'jev'] as const) config[provider].baseUrl = this.base(provider)
    if(this.env.SYNAPSE_IMAGE_MODEL)config.image.model=this.env.SYNAPSE_IMAGE_MODEL
    if(this.env.SYNAPSE_IMAGE_KEY)config.image.reuseTextKey=false
    return config
  }
  public(): PublicSettings {
    return { ...this.config(), keys: { text: !!this.env.SYNAPSE_TEXT_KEY, image: !!this.env.SYNAPSE_IMAGE_KEY, jev: !!this.env.SYNAPSE_JEV_KEY }, secureStorage: false, generationEnabled: this.env.SYNAPSE_ENABLE_GENERATION === 'true' }
  }
  save(input: SettingsUpdate): PublicSettings {
    const parsed = settingsSchema.parse(input)
    if (parsed.secrets && Object.values(parsed.secrets).some(value => value !== undefined)) throw new Error('Provider keys belong in the server environment, never browser settings.')
    const { secrets: _unused, ...config } = parsed
    for (const provider of ['text', 'image', 'jev'] as const) {
      if (config[provider].baseUrl !== this.base(provider)) throw new Error('Provider endpoints are managed in the server environment.')
    }
    this.store.put('preferences', { ...config, id: 'providers' })
    return this.public()
  }
  key(provider: 'text' | 'image' | 'jev') {
    if (this.env.SYNAPSE_ENABLE_GENERATION !== 'true') throw new Error('Provider requests are disabled for this migration. Configure server credentials and SYNAPSE_ENABLE_GENERATION=true to enable real requests.')
    const config = this.config()
    settingsSchema.parse(config)
    const actual = provider === 'image' && config.image.reuseTextKey ? 'text' : provider
    const key = this.env[`SYNAPSE_${actual.toUpperCase()}_KEY`]
    if (!key) throw new Error(`Setup required: configure SYNAPSE_${actual.toUpperCase()}_KEY in the server environment.`)
    return key
  }
}
