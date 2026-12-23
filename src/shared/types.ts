export type Mode = 'Create' | 'Ask' | 'Analyze' | 'Decide'
export type Tool = 'image' | 'edit-image' | 'write' | 'code' | 'brief' | 'chat' | 'research' | 'analyze' | 'compare' | 'jev'
export type Model = { id: string; label: string; vision: boolean; research: boolean }
export type Settings = {
  text: { baseUrl: string; apiStyle: 'responses' | 'chat'; models: Model[] }
  image: { baseUrl: string; model: string; reuseTextKey: boolean }
  jev: { baseUrl: string; model: string }
}
export type PublicSettings = Settings & { keys: { text: boolean; image: boolean; jev: boolean }; secureStorage: boolean; generationEnabled: boolean }
export type SettingsUpdate = Settings & { secrets?: { text?: string; image?: string; jev?: string } }
export type Project = { id: string; name: string; goal: string; instructions: string; referenceIds: string[]; createdAt: string; updatedAt: string }
export type Criterion = { id: string; name: string; weight: number }
export type Option = { id: string; name: string; evidence: string }
export type DecisionInput = { options: Option[]; criteria: Criterion[]; assumptions: string }
export type Task = {
  id: string; projectId: string; title: string; mode: Mode; tool: Tool; model: string; draft: string;
  attachmentIds: string[]; selectedOutputId: string | null; createdAt: string; updatedAt: string;
  image: { size: '1024x1024' | '1536x1024' | '1024x1536'; quality: 'auto' | 'low' | 'medium' | 'high'; format: 'png' | 'jpeg' | 'webp'; preservation: string; useSelected: boolean };
  decision: DecisionInput; codeFilename: string;
}
export type ColumnStats = { column: string; count: number; missing: number; numericCount: number; nonNumericCount: number; sum: number | null; mean: number | null; min: number | null; max: number | null }
export type TableData = { headers: string[]; rows: string[][]; rowCount: number; stats: ColumnStats[] }
export type Asset = { id: string; projectId: string; name: string; mime: string; size: number; kind: 'image' | 'text' | 'csv' | 'pdf'; text?: string; table?: TableData; pages?: number; createdAt: string }
export type Source = { url: string; title: string; start?: number; end?: number }
export type Score = { optionId: string; criterionId: string; score: number | null; evidence: string }
export type DecisionResult = {
  input: DecisionInput; scores: Score[]; totals: { optionId: string; total: number | null }[];
  recommendation: string | null; explanation: string; insufficientEvidence: boolean;
  jev?: { choice: string; probabilities: Record<string, number>; confidence: number; model: string }
}
export type Output = {
  id: string; taskId: string; projectId: string; parentId: string | null; kind: 'text' | 'code' | 'image' | 'analysis' | 'decision';
  title: string; content: string; assetId?: string; filename?: string; sources: Source[]; decision?: DecisionResult;
  inputSnapshot: { prompt: string; instructions: string; goal: string; assetIds: string[]; model: string; tool: Tool; preservation?: string };
  origin: 'provider' | 'manual' | 'restore' | 'local'; createdAt: string;
}
export type Run = { id: string; taskId: string; projectId: string; tool: Tool; model: string; prompt: string; status: 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted'; error?: string; createdAt: string; finishedAt?: string }
export type Session = { view: 'home' | 'projects' | 'library' | 'history' | 'settings' | 'task'; projectId: string | null; taskId: string | null; homeDraft: string; mode: Mode }
export type Snapshot = { projects: Project[]; tasks: Task[]; assets: Asset[]; outputs: Output[]; runs: Run[]; settings: PublicSettings; session: Session; dataPath: string }
export type TaskPatch = Partial<Pick<Task, 'title' | 'mode' | 'tool' | 'model' | 'draft' | 'attachmentIds' | 'selectedOutputId' | 'image' | 'decision' | 'codeFilename'>>
export type CommandMap = {
  'image.state': { args: undefined; result: import('./image').ImageStudioState }
  'image.start': { args: import('./image').ImageRequest; result: import('./image').ImageJob }
  'image.useInVideo': { args: { assetId: string }; result: Project }
  'asset.download': { args: { id: string }; result: string }
  'ugc.manualScript': { args: { projectId: string }; result: import('./ugc').UgcProject }
  snapshot: { args: undefined; result: Snapshot }
  'project.create': { args: { name: string; goal?: string }; result: Project }
  'project.update': { args: { id: string; name: string; goal: string; instructions: string; referenceIds: string[] }; result: Project }
  'task.create': { args: { projectId: string; mode: Mode; tool: Tool; draft?: string }; result: Task }
  'task.update': { args: { id: string; patch: TaskPatch }; result: Task }
  'session.update': { args: Partial<Session>; result: Session }
  'settings.save': { args: SettingsUpdate; result: PublicSettings }
  'settings.test': { args: { provider: 'text' | 'image' | 'jev' }; result: { message: string; models: string[] } }
  'assets.import': { args: { projectId: string }; result: { assets: Asset[]; errors: string[] } }
  'asset.preview': { args: { id: string; projectId: string }; result: string }
  'task.run': { args: { taskId: string }; result: Output }
  'task.cancel': { args: { taskId: string }; result: void }
  'output.save': { args: { id: string; content: string; filename?: string }; result: Output }
  'output.restore': { args: { id: string }; result: Output }
  'output.reweight': { args: { id: string; criteria: Criterion[] }; result: Output }
  'output.export': { args: { id: string; format: 'native' | 'json' | 'csv' | 'html' }; result: string | null }
  'project.export': { args: { id: string }; result: string | null }
  'link.open': { args: { url: string }; result: void }
  'ugc.sample': { args: undefined; result: import('./ugc').UgcProject }
  'ugc.get': { args: { projectId: string }; result: import('./ugc').UgcSnapshot }
  'ugc.update': { args: { projectId: string; draft: Pick<import('./ugc').UgcProject, 'productImageId' | 'productName' | 'facts' | 'price' | 'offer' | 'cta' | 'presenterId' | 'style' | 'language'> }; result: import('./ugc').UgcProject }
  'ugc.confirm': { args: { projectId: string }; result: import('./ugc').UgcProject }
  'ugc.configure': { args: { projectId: string }; result: import('./ugc').UgcProject }
  'ugc.script': { args: { projectId: string; requestId?: string }; result: import('./ugc').UgcProject }
  'ugc.scene.update': { args: { projectId: string; index: number; patch: Pick<import('./ugc').UgcScene, 'title' | 'narration' | 'visualPrompt'> }; result: import('./ugc').UgcProject }
  'ugc.start': { args: { projectId: string; sceneIndex?: number; requestId?: string; providerImage?: string }; result: import('./ugc').UgcJob }
}
export interface SynapseAPI { invoke<K extends keyof CommandMap>(command: K, args: CommandMap[K]['args']): Promise<CommandMap[K]['result']> }
export const DEFAULT_SETTINGS: Settings = {
  text: { baseUrl: 'https://api.openai.com/v1', apiStyle: 'responses', models: [{ id: 'gpt-4.1-mini', label: 'GPT-4.1 mini', vision: true, research: true }, { id: 'gpt-4.1', label: 'GPT-4.1', vision: true, research: true }] },
  image: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-image-1.5', reuseTextKey: true },
  jev: { baseUrl: 'https://api.typesafe.ai/v1', model: 'jev-latest' }
}
export const DEFAULT_SESSION: Session = { view: 'home', projectId: null, taskId: null, homeDraft: '', mode: 'Create' }
export const MODE_TOOLS: Record<Mode, { id: Tool; label: string }[]> = {
  Create: [{ id: 'image', label: 'Generate image' }, { id: 'edit-image', label: 'Edit image' }, { id: 'write', label: 'Write' }, { id: 'code', label: 'Code' }, { id: 'brief', label: 'Creative brief' }],
  Ask: [{ id: 'chat', label: 'Conversation' }, { id: 'research', label: 'Web research' }],
  Analyze: [{ id: 'analyze', label: 'Analyze files' }],
  Decide: [{ id: 'compare', label: 'Compare & evaluate' }, { id: 'jev', label: 'Jev · advanced' }]
}
