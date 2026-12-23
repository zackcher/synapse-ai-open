CREATE TABLE IF NOT EXISTS synapse_generations (
 owner TEXT NOT NULL, id TEXT NOT NULL, project_id TEXT NOT NULL,
 type TEXT NOT NULL CHECK(type IN ('thinker','image')),
 status TEXT NOT NULL, thinker_model TEXT NOT NULL, image_model TEXT NOT NULL,
 original_input TEXT NOT NULL, concept TEXT, prompt TEXT NOT NULL,
 output_r2_key TEXT, error_message TEXT, value TEXT NOT NULL,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 PRIMARY KEY(owner,id)
);
CREATE INDEX IF NOT EXISTS synapse_generations_owner_created ON synapse_generations(owner,created_at DESC);
CREATE INDEX IF NOT EXISTS synapse_generations_project ON synapse_generations(owner,project_id,created_at DESC);
