-- Additive Phase 2A storage. Existing projects, images and tables are retained.
CREATE TABLE IF NOT EXISTS voiceover_generations (
 owner TEXT NOT NULL, id TEXT NOT NULL, project_id TEXT NOT NULL,
 request_id TEXT NOT NULL, status TEXT NOT NULL, revision INTEGER NOT NULL,
 value TEXT NOT NULL, created_at TEXT NOT NULL,
 PRIMARY KEY(owner,id), UNIQUE(owner,request_id)
);
CREATE TABLE IF NOT EXISTS video_jobs (
 owner TEXT NOT NULL, id TEXT NOT NULL, project_id TEXT NOT NULL,
 request_id TEXT NOT NULL, status TEXT NOT NULL, revision INTEGER NOT NULL,
 value TEXT NOT NULL, created_at TEXT NOT NULL,
 PRIMARY KEY(owner,id), UNIQUE(owner,request_id)
);
CREATE INDEX IF NOT EXISTS voiceover_project ON voiceover_generations(owner,project_id,created_at);
CREATE INDEX IF NOT EXISTS video_job_project ON video_jobs(owner,project_id,created_at);
CREATE UNIQUE INDEX IF NOT EXISTS voiceover_one_active ON voiceover_generations(owner,project_id) WHERE status IN ('queued','generating');
CREATE UNIQUE INDEX IF NOT EXISTS video_one_active ON video_jobs(owner,project_id) WHERE status IN ('queued','generating_motion','motion_ready','lip_syncing');
