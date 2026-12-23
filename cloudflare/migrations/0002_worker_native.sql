CREATE TABLE IF NOT EXISTS synapse_records (
 owner TEXT NOT NULL, collection TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL,
 PRIMARY KEY (owner, collection, id)
);
CREATE INDEX IF NOT EXISTS synapse_records_list ON synapse_records(owner, collection, updated_at);
CREATE TABLE IF NOT EXISTS synapse_jobs (
 owner TEXT NOT NULL, id TEXT NOT NULL, request_id TEXT NOT NULL, kind TEXT NOT NULL, state TEXT NOT NULL,
 project_id TEXT NOT NULL, value TEXT NOT NULL, next_poll INTEGER NOT NULL, lease_until INTEGER NOT NULL, created_at TEXT NOT NULL,
 PRIMARY KEY (owner,id), UNIQUE(owner,request_id)
);
CREATE INDEX IF NOT EXISTS synapse_jobs_owner ON synapse_jobs(owner,kind,created_at);
CREATE INDEX IF NOT EXISTS synapse_jobs_due ON synapse_jobs(state,next_poll,lease_until);

CREATE UNIQUE INDEX IF NOT EXISTS synapse_jobs_one_active_project ON synapse_jobs(owner,project_id) WHERE state IN ('submitting','queued','running');
