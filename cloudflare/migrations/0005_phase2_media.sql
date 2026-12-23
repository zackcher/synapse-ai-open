-- Extend the active-job guard to cover final media persistence. Existing data is retained.
CREATE UNIQUE INDEX IF NOT EXISTS video_one_active_media ON video_jobs(owner,project_id) WHERE status IN ('queued','generating_motion','motion_ready','lip_syncing','saving_video');
