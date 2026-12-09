import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, openSync, closeSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { hashPassword, normalizeEmail } from './credentials.mjs'
import { DEFAULT_DATABASE_PATH } from './config.mjs'

export const SCHEMA_VERSION = 11
const SCHEMA_V1 = `
  CREATE TABLE organizations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 100),
    created_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE workspaces (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id),
    name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 100),
    created_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE memberships (
    user_id TEXT NOT NULL REFERENCES users(id),
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    role TEXT NOT NULL CHECK(role IN ('admin', 'viewer')),
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, workspace_id)
  ) STRICT;
  CREATE TABLE sites (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 100),
    normalized_name TEXT NOT NULL,
    region TEXT NOT NULL CHECK(length(region) BETWEEN 2 AND 120),
    created_at TEXT NOT NULL,
    UNIQUE(workspace_id, normalized_name)
  ) STRICT;
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    csrf_token TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL CHECK(expires_at > created_at),
    FOREIGN KEY (user_id, workspace_id) REFERENCES memberships(user_id, workspace_id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX sessions_expiry ON sessions(expires_at);
  CREATE INDEX sessions_user ON sessions(user_id, created_at);
  CREATE TABLE audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    actor_user_id TEXT NOT NULL REFERENCES users(id),
    occurred_at TEXT NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT NOT NULL,
    details TEXT NOT NULL
  ) STRICT;
  CREATE INDEX audit_workspace_latest ON audit(workspace_id, occurred_at DESC, id DESC);
  CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit
  BEGIN SELECT RAISE(ABORT, 'Audit records are append-only'); END;
  CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit
  BEGIN SELECT RAISE(ABORT, 'Audit records are append-only'); END;
  PRAGMA user_version = 1;
`
const SCHEMA_V2 = `
  CREATE TABLE sources (
    id TEXT PRIMARY KEY,
    site_id TEXT NOT NULL REFERENCES sites(id),
    name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 100),
    normalized_name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind = 'browser_camera'),
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    UNIQUE(site_id, normalized_name)
  ) STRICT;
  PRAGMA user_version = 2;
`
const SCHEMA_V3 = `
  CREATE TABLE captures (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    site_id TEXT NOT NULL REFERENCES sites(id),
    source_id TEXT NOT NULL REFERENCES sources(id),
    created_by TEXT NOT NULL REFERENCES users(id),
    state TEXT NOT NULL CHECK(state IN ('open', 'closed', 'interrupted', 'expired', 'deleted')),
    frame_count INTEGER NOT NULL DEFAULT 0 CHECK(frame_count BETWEEN 0 AND 30),
    total_bytes INTEGER NOT NULL DEFAULT 0 CHECK(total_bytes >= 0),
    started_at TEXT NOT NULL,
    deadline_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    finished_at TEXT,
    close_reason TEXT,
    purged_at TEXT,
    created_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX captures_workspace_latest ON captures(workspace_id, created_at DESC, id DESC);
  CREATE UNIQUE INDEX captures_source_open ON captures(source_id) WHERE state = 'open';
  CREATE INDEX captures_retention ON captures(expires_at, purged_at);
  CREATE TABLE capture_frames (
    id TEXT PRIMARY KEY,
    capture_id TEXT NOT NULL REFERENCES captures(id),
    sequence INTEGER NOT NULL CHECK(sequence BETWEEN 1 AND 30),
    sha256 TEXT NOT NULL CHECK(length(sha256) = 64),
    bytes INTEGER NOT NULL CHECK(bytes BETWEEN 1 AND 524288),
    width INTEGER NOT NULL CHECK(width BETWEEN 1 AND 1280),
    height INTEGER NOT NULL CHECK(height BETWEEN 1 AND 1280),
    client_captured_at TEXT NOT NULL,
    received_at TEXT NOT NULL,
    UNIQUE(capture_id, sequence),
    UNIQUE(capture_id, id)
  ) STRICT;
  CREATE INDEX capture_frames_capture_sequence ON capture_frames(capture_id, sequence);
  PRAGMA user_version = 3;
`

const SCHEMA_V4 = `
  CREATE UNIQUE INDEX sites_scope ON sites(id, workspace_id);
  CREATE UNIQUE INDEX sources_site_scope ON sources(id, site_id);
  CREATE TABLE integrations (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    site_id TEXT NOT NULL,
    source_id TEXT,
    created_by TEXT NOT NULL REFERENCES users(id),
    name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 80),
    purpose TEXT NOT NULL CHECK(length(purpose) BETWEEN 10 AND 300),
    kind TEXT NOT NULL CHECK(kind IN ('vms', 'traffic', 'access_control', 'operations')),
    token_hash TEXT NOT NULL UNIQUE CHECK(length(token_hash) = 64),
    created_at TEXT NOT NULL,
    revoked_at TEXT,
    last_received_at TEXT,
    UNIQUE(id, workspace_id, site_id),
    FOREIGN KEY(site_id, workspace_id) REFERENCES sites(id, workspace_id),
    FOREIGN KEY(source_id, site_id) REFERENCES sources(id, site_id)
  ) STRICT;
  CREATE INDEX integrations_workspace_active ON integrations(workspace_id, revoked_at);
  CREATE INDEX integrations_site ON integrations(site_id, created_at);
  CREATE TRIGGER integrations_immutable BEFORE UPDATE ON integrations
    WHEN NEW.id IS NOT OLD.id OR NEW.workspace_id IS NOT OLD.workspace_id
      OR NEW.site_id IS NOT OLD.site_id OR NEW.source_id IS NOT OLD.source_id
      OR NEW.created_by IS NOT OLD.created_by OR NEW.name IS NOT OLD.name
      OR NEW.purpose IS NOT OLD.purpose OR NEW.kind IS NOT OLD.kind
      OR NEW.token_hash IS NOT OLD.token_hash OR NEW.created_at IS NOT OLD.created_at
      OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS NOT OLD.revoked_at)
  BEGIN SELECT RAISE(ABORT, 'Integration registration is immutable'); END;
  CREATE TABLE external_reports (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    site_id TEXT NOT NULL,
    source_id TEXT,
    integration_id TEXT NOT NULL,
    external_id TEXT NOT NULL CHECK(length(external_id) BETWEEN 1 AND 100),
    type TEXT NOT NULL CHECK(type IN ('camera_offline', 'zone_entry', 'line_crossing', 'traffic_queue', 'equipment_alarm')),
    occurred_at TEXT NOT NULL,
    received_at TEXT NOT NULL,
    summary TEXT NOT NULL CHECK(length(summary) BETWEEN 5 AND 500),
    location TEXT CHECK(location IS NULL OR length(location) BETWEEN 1 AND 120),
    body_digest TEXT NOT NULL CHECK(length(body_digest) = 64),
    state TEXT NOT NULL DEFAULT 'new' CHECK(state IN ('new', 'acknowledged', 'dismissed')),
    reviewed_at TEXT,
    reviewed_by TEXT REFERENCES users(id),
    review_note TEXT CHECK(review_note IS NULL OR length(review_note) <= 500),
    UNIQUE(integration_id, external_id),
    FOREIGN KEY(site_id, workspace_id) REFERENCES sites(id, workspace_id),
    FOREIGN KEY(source_id, site_id) REFERENCES sources(id, site_id),
    FOREIGN KEY(integration_id, workspace_id, site_id) REFERENCES integrations(id, workspace_id, site_id)
  ) STRICT;
  CREATE INDEX external_reports_site_latest ON external_reports(site_id, received_at DESC, id DESC);
  CREATE INDEX external_reports_workspace ON external_reports(workspace_id);
  CREATE TRIGGER external_reports_source_scope BEFORE INSERT ON external_reports
    WHEN NOT EXISTS (SELECT 1 FROM integrations i WHERE i.id = NEW.integration_id
      AND i.source_id IS NEW.source_id)
  BEGIN SELECT RAISE(ABORT, 'Report source must match integration'); END;
  CREATE TRIGGER external_reports_immutable BEFORE UPDATE ON external_reports
    WHEN NEW.id IS NOT OLD.id OR NEW.workspace_id IS NOT OLD.workspace_id
      OR NEW.site_id IS NOT OLD.site_id OR NEW.source_id IS NOT OLD.source_id
      OR NEW.integration_id IS NOT OLD.integration_id OR NEW.external_id IS NOT OLD.external_id
      OR NEW.type IS NOT OLD.type OR NEW.occurred_at IS NOT OLD.occurred_at
      OR NEW.received_at IS NOT OLD.received_at OR NEW.summary IS NOT OLD.summary
      OR NEW.location IS NOT OLD.location OR NEW.body_digest IS NOT OLD.body_digest
  BEGIN SELECT RAISE(ABORT, 'External report body is immutable'); END;
  PRAGMA user_version = 4;
`

const SCHEMA_V5 = `
  CREATE TABLE network_sources (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    site_id TEXT NOT NULL,
    name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 80),
    normalized_name TEXT NOT NULL,
    endpoint TEXT NOT NULL CHECK(length(endpoint) <= 500),
    purpose TEXT NOT NULL CHECK(length(purpose) BETWEEN 10 AND 300),
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    FOREIGN KEY(site_id, workspace_id) REFERENCES sites(id, workspace_id),
    UNIQUE(site_id, normalized_name)
  ) STRICT;
  CREATE INDEX network_sources_workspace ON network_sources(workspace_id);
  PRAGMA user_version = 5;
`

const SCHEMA_V6 = `
  CREATE UNIQUE INDEX captures_scope ON captures(id, workspace_id, site_id);
  CREATE TABLE analysis_runs (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    site_id TEXT NOT NULL,
    capture_id TEXT NOT NULL,
    created_by TEXT NOT NULL REFERENCES users(id),
    name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 80),
    purpose TEXT NOT NULL CHECK(length(purpose) BETWEEN 10 AND 300),
    detector_version TEXT NOT NULL,
    config_json TEXT NOT NULL CHECK(json_valid(config_json) AND length(config_json) <= 4096),
    frame_manifest_json TEXT NOT NULL CHECK(json_valid(frame_manifest_json) AND length(frame_manifest_json) <= 32768),
    state TEXT NOT NULL CHECK(state IN ('processing','completed','failed','interrupted','canceled')),
    result_json TEXT CHECK(result_json IS NULL OR (json_valid(result_json) AND length(result_json) <= 100000)),
    error_code TEXT,
    created_at TEXT NOT NULL,
    completed_at TEXT,
    UNIQUE(id, workspace_id, site_id),
    FOREIGN KEY(site_id, workspace_id) REFERENCES sites(id, workspace_id),
    FOREIGN KEY(capture_id, workspace_id, site_id) REFERENCES captures(id, workspace_id, site_id)
  ) STRICT;
  CREATE INDEX analysis_runs_site_latest ON analysis_runs(site_id, created_at DESC);
  CREATE TRIGGER analysis_runs_immutable BEFORE UPDATE ON analysis_runs
    WHEN NEW.id IS NOT OLD.id OR NEW.workspace_id IS NOT OLD.workspace_id
      OR NEW.site_id IS NOT OLD.site_id OR NEW.capture_id IS NOT OLD.capture_id
      OR NEW.created_by IS NOT OLD.created_by OR NEW.name IS NOT OLD.name
      OR NEW.purpose IS NOT OLD.purpose OR NEW.detector_version IS NOT OLD.detector_version
      OR NEW.config_json IS NOT OLD.config_json OR NEW.frame_manifest_json IS NOT OLD.frame_manifest_json
      OR NEW.created_at IS NOT OLD.created_at OR OLD.state IS NOT 'processing'
  BEGIN SELECT RAISE(ABORT, 'Analysis provenance is immutable'); END;
  CREATE TABLE derived_situations (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    site_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    episode_index INTEGER NOT NULL CHECK(episode_index BETWEEN 0 AND 29),
    state TEXT NOT NULL DEFAULT 'new' CHECK(state IN ('new','acknowledged','investigating','dismissed','resolved')),
    review_note TEXT CHECK(review_note IS NULL OR length(review_note) <= 500),
    reviewed_by TEXT REFERENCES users(id),
    reviewed_at TEXT,
    revision INTEGER NOT NULL DEFAULT 0 CHECK(revision >= 0),
    UNIQUE(run_id, episode_index),
    FOREIGN KEY(run_id, workspace_id, site_id) REFERENCES analysis_runs(id, workspace_id, site_id) ON DELETE CASCADE,
    FOREIGN KEY(site_id, workspace_id) REFERENCES sites(id, workspace_id)
  ) STRICT;
  CREATE INDEX derived_situations_site ON derived_situations(site_id, state);
  CREATE TRIGGER derived_situations_immutable BEFORE UPDATE ON derived_situations
    WHEN NEW.id IS NOT OLD.id OR NEW.workspace_id IS NOT OLD.workspace_id
      OR NEW.site_id IS NOT OLD.site_id OR NEW.run_id IS NOT OLD.run_id
      OR NEW.episode_index IS NOT OLD.episode_index OR NEW.revision IS NOT OLD.revision + 1
  BEGIN SELECT RAISE(ABORT, 'Situation origin is immutable and reviews must advance'); END;
  PRAGMA user_version = 6;
`

const SCHEMA_V7 = `
  CREATE TABLE sources_v7 (
    id TEXT PRIMARY KEY,
    site_id TEXT NOT NULL REFERENCES sites(id),
    name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 100),
    normalized_name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('browser_camera','rtsp')),
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    UNIQUE(site_id, kind, normalized_name)
  ) STRICT;
  INSERT INTO sources_v7 SELECT * FROM sources;
  INSERT INTO sources_v7 SELECT id,site_id,name,normalized_name,'rtsp',created_by,created_at FROM network_sources;
  DROP TABLE sources;
  ALTER TABLE sources_v7 RENAME TO sources;
  CREATE UNIQUE INDEX sources_site_scope ON sources(id,site_id);
  CREATE UNIQUE INDEX network_sources_scope ON network_sources(id,workspace_id,site_id);
  CREATE TRIGGER sources_rtsp_scope BEFORE INSERT ON sources WHEN NEW.kind='rtsp'
    AND NOT EXISTS(SELECT 1 FROM network_sources WHERE id=NEW.id AND site_id=NEW.site_id)
    BEGIN SELECT RAISE(ABORT,'Network source scope is required'); END;
  CREATE TABLE network_capture_origins (
    capture_id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    site_id TEXT NOT NULL,
    network_source_id TEXT NOT NULL,
    purpose TEXT NOT NULL CHECK(length(purpose) BETWEEN 10 AND 300),
    decoder_version TEXT NOT NULL DEFAULT 'rtsp-png-sampler-v1',
    decoded_frames INTEGER NOT NULL DEFAULT 0 CHECK(decoded_frames>=0),
    skipped_frames INTEGER NOT NULL DEFAULT 0 CHECK(skipped_frames>=0),
    FOREIGN KEY(capture_id,workspace_id,site_id) REFERENCES captures(id,workspace_id,site_id),
    FOREIGN KEY(network_source_id,workspace_id,site_id) REFERENCES network_sources(id,workspace_id,site_id)
  ) STRICT;
  CREATE TRIGGER network_capture_origins_immutable BEFORE UPDATE ON network_capture_origins
    WHEN NEW.capture_id IS NOT OLD.capture_id OR NEW.workspace_id IS NOT OLD.workspace_id
      OR NEW.site_id IS NOT OLD.site_id OR NEW.network_source_id IS NOT OLD.network_source_id
      OR NEW.purpose IS NOT OLD.purpose OR NEW.decoder_version IS NOT OLD.decoder_version
    BEGIN SELECT RAISE(ABORT,'Network capture provenance is immutable'); END;
  CREATE TRIGGER network_capture_origins_scope BEFORE INSERT ON network_capture_origins
    WHEN NOT EXISTS(SELECT 1 FROM captures c JOIN sources s ON s.id=c.source_id
      WHERE c.id=NEW.capture_id AND c.source_id=NEW.network_source_id AND s.kind='rtsp')
    BEGIN SELECT RAISE(ABORT,'Capture must belong to the network source'); END;
  CREATE TABLE network_capture_frames (
    frame_id TEXT PRIMARY KEY,
    capture_id TEXT NOT NULL,
    decoder_received_at TEXT NOT NULL,
    decoder_sequence INTEGER NOT NULL CHECK(decoder_sequence>0),
    FOREIGN KEY(capture_id,frame_id) REFERENCES capture_frames(capture_id,id) ON DELETE CASCADE,
    FOREIGN KEY(capture_id) REFERENCES network_capture_origins(capture_id)
  ) STRICT;
  CREATE TRIGGER network_capture_frames_immutable BEFORE UPDATE ON network_capture_frames
    BEGIN SELECT RAISE(ABORT,'Decoder frame provenance is immutable'); END;
  PRAGMA user_version=7;
`

const SCHEMA_V8 = `
  CREATE TABLE intelligence_observations (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    site_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    capture_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    frame_id TEXT,
    ordinal INTEGER NOT NULL CHECK(ordinal BETWEEN 0 AND 29),
    kind TEXT NOT NULL CHECK(kind IN ('visual_change_comparison')),
    quality TEXT NOT NULL CHECK(quality IN ('measured','gap_reset','ambiguous_global_change')),
    observed_at TEXT NOT NULL,
    received_at TEXT NOT NULL,
    detector_version TEXT NOT NULL,
    payload_json TEXT NOT NULL CHECK(json_valid(payload_json) AND length(payload_json) <= 8192),
    created_at TEXT NOT NULL,
    UNIQUE(run_id,ordinal),
    UNIQUE(id,workspace_id,site_id),
    FOREIGN KEY(site_id,workspace_id) REFERENCES sites(id,workspace_id),
    FOREIGN KEY(source_id,site_id) REFERENCES sources(id,site_id),
    FOREIGN KEY(run_id,workspace_id,site_id) REFERENCES analysis_runs(id,workspace_id,site_id) ON DELETE CASCADE,
    FOREIGN KEY(capture_id,workspace_id,site_id) REFERENCES captures(id,workspace_id,site_id)
    -- Frame references intentionally do not enforce media existence: evidence metadata survives expiry/deletion.
  ) STRICT;
  CREATE INDEX intelligence_observations_run ON intelligence_observations(run_id,ordinal);
  CREATE TABLE intelligence_events (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    site_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    capture_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    episode_index INTEGER NOT NULL CHECK(episode_index BETWEEN 0 AND 29),
    kind TEXT NOT NULL CHECK(kind IN ('zone_pixel_change_episode')),
    first_observed_at TEXT NOT NULL,
    last_observed_at TEXT NOT NULL,
    detector_version TEXT NOT NULL,
    payload_json TEXT NOT NULL CHECK(json_valid(payload_json) AND length(payload_json) <= 16384),
    created_at TEXT NOT NULL,
    UNIQUE(run_id,episode_index),
    UNIQUE(id,workspace_id,site_id),
    FOREIGN KEY(site_id,workspace_id) REFERENCES sites(id,workspace_id),
    FOREIGN KEY(source_id,site_id) REFERENCES sources(id,site_id),
    FOREIGN KEY(run_id,workspace_id,site_id) REFERENCES analysis_runs(id,workspace_id,site_id) ON DELETE CASCADE,
    FOREIGN KEY(capture_id,workspace_id,site_id) REFERENCES captures(id,workspace_id,site_id)
  ) STRICT;
  CREATE INDEX intelligence_events_site ON intelligence_events(site_id,last_observed_at DESC);
  CREATE TABLE intelligence_event_observations (
    event_id TEXT NOT NULL,
    observation_id TEXT NOT NULL,
    ordinal INTEGER NOT NULL CHECK(ordinal BETWEEN 0 AND 29),
    PRIMARY KEY(event_id,observation_id),
    FOREIGN KEY(event_id) REFERENCES intelligence_events(id) ON DELETE CASCADE,
    FOREIGN KEY(observation_id) REFERENCES intelligence_observations(id) ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE intelligence_situation_events (
    situation_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    PRIMARY KEY(situation_id,event_id),
    FOREIGN KEY(situation_id) REFERENCES derived_situations(id) ON DELETE CASCADE,
    FOREIGN KEY(event_id) REFERENCES intelligence_events(id) ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE intelligence_evidence (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    site_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    situation_id TEXT NOT NULL,
    capture_id TEXT NOT NULL,
    frame_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('supporting_frame')),
    sha256 TEXT NOT NULL CHECK(length(sha256)=64),
    received_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(event_id,frame_id),
    FOREIGN KEY(run_id,workspace_id,site_id) REFERENCES analysis_runs(id,workspace_id,site_id) ON DELETE CASCADE,
    FOREIGN KEY(event_id,workspace_id,site_id) REFERENCES intelligence_events(id,workspace_id,site_id) ON DELETE CASCADE,
    FOREIGN KEY(situation_id) REFERENCES derived_situations(id) ON DELETE CASCADE
    -- Frame references intentionally do not enforce media existence: evidence metadata survives expiry/deletion.
  ) STRICT;
  CREATE INDEX intelligence_evidence_situation ON intelligence_evidence(situation_id,received_at);
  PRAGMA user_version=8;
`

const SCHEMA_V9 = `
  CREATE TABLE IF NOT EXISTS semantic_detections (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    site_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    capture_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    frame_id TEXT NOT NULL,
    detection_index INTEGER NOT NULL CHECK(detection_index BETWEEN 0 AND 99),
    category TEXT NOT NULL CHECK(length(category) BETWEEN 1 AND 40),
    confidence REAL NOT NULL CHECK(confidence >= 0 AND confidence <= 1),
    payload_json TEXT NOT NULL CHECK(json_valid(payload_json) AND length(payload_json) <= 12288),
    observed_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(run_id,frame_id,detection_index),
    UNIQUE(id,workspace_id,site_id),
    FOREIGN KEY(site_id,workspace_id) REFERENCES sites(id,workspace_id),
    FOREIGN KEY(source_id,site_id) REFERENCES sources(id,site_id),
    FOREIGN KEY(run_id,workspace_id,site_id) REFERENCES analysis_runs(id,workspace_id,site_id) ON DELETE CASCADE,
    FOREIGN KEY(capture_id,workspace_id,site_id) REFERENCES captures(id,workspace_id,site_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS semantic_detections_run ON semantic_detections(run_id,frame_id,detection_index);
  CREATE TABLE IF NOT EXISTS semantic_tracks (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    site_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    category TEXT NOT NULL CHECK(length(category) BETWEEN 1 AND 40),
    first_observed_at TEXT NOT NULL,
    last_observed_at TEXT NOT NULL,
    payload_json TEXT NOT NULL CHECK(json_valid(payload_json) AND length(payload_json) <= 24576),
    created_at TEXT NOT NULL,
    UNIQUE(run_id,id),
    FOREIGN KEY(site_id,workspace_id) REFERENCES sites(id,workspace_id),
    FOREIGN KEY(source_id,site_id) REFERENCES sources(id,site_id),
    FOREIGN KEY(run_id,workspace_id,site_id) REFERENCES analysis_runs(id,workspace_id,site_id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX IF NOT EXISTS semantic_tracks_run ON semantic_tracks(run_id,last_observed_at);
  CREATE TABLE IF NOT EXISTS semantic_events (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    site_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    capture_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    episode_index INTEGER NOT NULL CHECK(episode_index BETWEEN 0 AND 999),
    kind TEXT NOT NULL CHECK(kind IN ('zone_entry','zone_exit','zone_dwell','access_no_match','semantic_situation')),
    first_observed_at TEXT NOT NULL,
    last_observed_at TEXT NOT NULL,
    payload_json TEXT NOT NULL CHECK(json_valid(payload_json) AND length(payload_json) <= 24576),
    created_at TEXT NOT NULL,
    UNIQUE(run_id,episode_index),
    UNIQUE(id,workspace_id,site_id),
    FOREIGN KEY(site_id,workspace_id) REFERENCES sites(id,workspace_id),
    FOREIGN KEY(source_id,site_id) REFERENCES sources(id,site_id),
    FOREIGN KEY(run_id,workspace_id,site_id) REFERENCES analysis_runs(id,workspace_id,site_id) ON DELETE CASCADE,
    FOREIGN KEY(capture_id,workspace_id,site_id) REFERENCES captures(id,workspace_id,site_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS semantic_events_site ON semantic_events(site_id,last_observed_at DESC);
  CREATE TABLE IF NOT EXISTS semantic_situation_events (
    situation_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    PRIMARY KEY(situation_id,event_id),
    FOREIGN KEY(event_id) REFERENCES semantic_events(id) ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE IF NOT EXISTS semantic_evidence (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    site_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    situation_id TEXT NOT NULL,
    capture_id TEXT NOT NULL,
    frame_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('supporting_frame')),
    sha256 TEXT NOT NULL CHECK(length(sha256)=64),
    received_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(event_id,frame_id),
    FOREIGN KEY(run_id,workspace_id,site_id) REFERENCES analysis_runs(id,workspace_id,site_id) ON DELETE CASCADE,
    FOREIGN KEY(event_id) REFERENCES semantic_events(id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX IF NOT EXISTS semantic_evidence_situation ON semantic_evidence(situation_id,received_at);
  PRAGMA user_version=9;
`

const SCHEMA_V10 = `
  CREATE TABLE IF NOT EXISTS live_runs (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    site_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    created_by TEXT NOT NULL REFERENCES users(id),
    purpose TEXT NOT NULL CHECK(length(purpose) BETWEEN 10 AND 300),
    detector_version TEXT NOT NULL,
    config_json TEXT NOT NULL CHECK(json_valid(config_json) AND length(config_json) <= 8192),
    state TEXT NOT NULL CHECK(state IN ('starting','running','stopping','completed','failed','canceled')),
    metrics_json TEXT NOT NULL CHECK(json_valid(metrics_json) AND length(metrics_json) <= 32768),
    latest_json TEXT CHECK(latest_json IS NULL OR (json_valid(latest_json) AND length(latest_json) <= 100000)),
    started_at TEXT NOT NULL,
    stopped_at TEXT,
    reason TEXT,
    UNIQUE(id,workspace_id,site_id),
    FOREIGN KEY(site_id,workspace_id) REFERENCES sites(id,workspace_id),
    FOREIGN KEY(source_id,site_id) REFERENCES sources(id,site_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS live_runs_site_latest ON live_runs(site_id,started_at DESC,id DESC);
  CREATE TABLE IF NOT EXISTS live_segments (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    site_id TEXT NOT NULL,
    segment_index INTEGER NOT NULL CHECK(segment_index BETWEEN 0 AND 999999),
    file_name TEXT NOT NULL CHECK(length(file_name) BETWEEN 1 AND 255),
    bytes INTEGER NOT NULL CHECK(bytes > 0),
    sha256 TEXT NOT NULL CHECK(length(sha256)=64),
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    UNIQUE(run_id,segment_index),
    FOREIGN KEY(run_id,workspace_id,site_id) REFERENCES live_runs(id,workspace_id,site_id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX IF NOT EXISTS live_segments_run ON live_segments(run_id,segment_index);
  CREATE TABLE IF NOT EXISTS live_events (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    site_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    event_index INTEGER NOT NULL CHECK(event_index BETWEEN 0 AND 999999),
    kind TEXT NOT NULL CHECK(kind IN ('live_zone_entry','live_track_loss','live_situation')),
    track_id TEXT,
    occurred_at TEXT NOT NULL,
    payload_json TEXT NOT NULL CHECK(json_valid(payload_json) AND length(payload_json) <= 24576),
    created_at TEXT NOT NULL,
    UNIQUE(run_id,event_index),
    UNIQUE(id,workspace_id,site_id),
    FOREIGN KEY(run_id,workspace_id,site_id) REFERENCES live_runs(id,workspace_id,site_id) ON DELETE CASCADE,
    FOREIGN KEY(site_id,workspace_id) REFERENCES sites(id,workspace_id),
    FOREIGN KEY(source_id,site_id) REFERENCES sources(id,site_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS live_events_site_latest ON live_events(site_id,occurred_at DESC,id DESC);
  CREATE TABLE IF NOT EXISTS live_situations (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    site_id TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'new' CHECK(state IN ('new','acknowledged','investigating','dismissed','resolved')),
    review_note TEXT CHECK(review_note IS NULL OR length(review_note) <= 500),
    reviewed_by TEXT REFERENCES users(id),
    reviewed_at TEXT,
    revision INTEGER NOT NULL DEFAULT 0 CHECK(revision >= 0),
    UNIQUE(run_id,event_id),
    UNIQUE(id,workspace_id,site_id),
    FOREIGN KEY(run_id,workspace_id,site_id) REFERENCES live_runs(id,workspace_id,site_id) ON DELETE CASCADE,
    FOREIGN KEY(event_id,workspace_id,site_id) REFERENCES live_events(id,workspace_id,site_id) ON DELETE CASCADE,
    FOREIGN KEY(site_id,workspace_id) REFERENCES sites(id,workspace_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS live_situations_site ON live_situations(site_id,state);
  PRAGMA user_version=10;
`

// Retention is deliberately additive.  A null site policy disables live media
// expiry, and each run receives its own immutable nullable snapshot when a
// caller creates it.  Existing v10 rows therefore remain retained with no
// expiry until a caller supplies a snapshot for a new run.
const SCHEMA_V11 = `
  ALTER TABLE sites ADD COLUMN live_recording_retention_ms INTEGER
    CHECK(live_recording_retention_ms IS NULL OR live_recording_retention_ms >= 0);
  ALTER TABLE live_runs ADD COLUMN recording_retention_ms INTEGER
    CHECK(recording_retention_ms IS NULL OR recording_retention_ms >= 0);
  ALTER TABLE live_segments ADD COLUMN expires_at TEXT;
  ALTER TABLE live_segments ADD COLUMN media_state TEXT NOT NULL DEFAULT 'retained'
    CHECK(media_state IN ('retained','purge_pending','purged','unavailable'));
  ALTER TABLE live_segments ADD COLUMN purged_at TEXT;
  CREATE INDEX live_segments_retention ON live_segments(expires_at,media_state,purged_at);
  CREATE TRIGGER live_runs_retention_snapshot_immutable BEFORE UPDATE OF recording_retention_ms ON live_runs
    WHEN NEW.recording_retention_ms IS NOT OLD.recording_retention_ms
    BEGIN SELECT RAISE(ABORT,'Live run retention snapshot is immutable'); END;
  PRAGMA user_version=11;
`

export function openDatabase(databasePath = DEFAULT_DATABASE_PATH) {
  const path = databasePath === ':memory:' ? databasePath : resolve(databasePath)
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    try {
      closeSync(openSync(path, 'wx', 0o600))
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }
  const database = new DatabaseSync(path)
  try {
    database.exec(
      'PRAGMA foreign_keys = OFF; PRAGMA legacy_alter_table = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA recursive_triggers = ON;',
    )
    transaction(database, () => {
      const version = database.prepare('PRAGMA user_version').get().user_version
      if (version > SCHEMA_VERSION)
        throw new Error('Database schema is newer than this server supports.')
      if (version === 0) database.exec(SCHEMA_V1)
      if (version < 2) database.exec(SCHEMA_V2)
      if (version < 3) database.exec(SCHEMA_V3)
      if (version < 4) database.exec(SCHEMA_V4)
      if (version < 5) database.exec(SCHEMA_V5)
      if (version < 6) database.exec(SCHEMA_V6)
      if (version < 7) database.exec(SCHEMA_V7)
      if (version < 8) database.exec(SCHEMA_V8)
      if (version < 9) database.exec(SCHEMA_V9)
      if (version < 10) database.exec(SCHEMA_V10)
      if (version < 11) database.exec(SCHEMA_V11)
      if (database.prepare('PRAGMA foreign_key_check').get())
        throw new Error('Database scope integrity failed during migration.')
      assertDatabaseIntegrity(database)
    })
    database.exec('PRAGMA foreign_keys = ON; PRAGMA legacy_alter_table = OFF;')
    return database
  } catch (error) {
    database.close()
    throw error
  }
}

export function inspectDatabaseIntegrity(database) {
  const checks = {}
  try {
    for (const check of ['quick_check', 'integrity_check']) {
      const rows = database.prepare(`PRAGMA ${check}(1)`).all()
      checks[check] = rows.length === 1 ? rows[0][check] : 'invalid_result'
    }
    const foreignKeyViolations = database.prepare('PRAGMA foreign_key_check').all().length
    const evidenceRelationshipViolations = evidenceIntegrityViolations(database)
    return {
      status:
        checks.quick_check === 'ok' &&
        checks.integrity_check === 'ok' &&
        foreignKeyViolations === 0 &&
        evidenceRelationshipViolations === 0
          ? 'ok'
          : 'failed',
      checks,
      foreignKeyViolations,
      evidenceRelationshipViolations,
    }
  } catch {
    return {
      status: 'failed',
      checks,
      foreignKeyViolations: null,
      evidenceRelationshipViolations: null,
    }
  }
}

// Foreign keys protect individual rows and scope columns, but SQLite cannot
// express every relationship between an event, its originating run and its
// review/evidence records. Keep this bounded and read-only so startup,
// maintenance and readiness all fail closed on cross-run evidence corruption.
export function evidenceIntegrityViolations(database) {
  const checks = [
    `SELECT count(*) AS n FROM live_situations s
       JOIN live_events e ON e.id=s.event_id
       WHERE e.run_id<>s.run_id OR e.workspace_id<>s.workspace_id OR e.site_id<>s.site_id`,
    `SELECT count(*) AS n FROM live_events e
       JOIN live_runs r ON r.id=e.run_id
       WHERE e.workspace_id<>r.workspace_id OR e.site_id<>r.site_id OR e.source_id<>r.source_id`,
    `SELECT count(*) AS n FROM intelligence_situation_events se
       JOIN derived_situations s ON s.id=se.situation_id
       JOIN intelligence_events e ON e.id=se.event_id
       WHERE e.run_id<>s.run_id OR e.workspace_id<>s.workspace_id OR e.site_id<>s.site_id`,
    `SELECT count(*) AS n FROM intelligence_event_observations eo
       JOIN intelligence_events e ON e.id=eo.event_id
       JOIN intelligence_observations o ON o.id=eo.observation_id
       WHERE e.run_id<>o.run_id OR e.workspace_id<>o.workspace_id OR e.site_id<>o.site_id`,
    `SELECT count(*) AS n FROM intelligence_evidence x
       JOIN intelligence_events e ON e.id=x.event_id
       JOIN derived_situations s ON s.id=x.situation_id
       WHERE x.run_id<>e.run_id OR x.run_id<>s.run_id OR
         x.workspace_id<>e.workspace_id OR x.workspace_id<>s.workspace_id OR
         x.site_id<>e.site_id OR x.site_id<>s.site_id OR
         x.event_id NOT IN (SELECT event_id FROM intelligence_situation_events WHERE situation_id=x.situation_id)`,
    `SELECT count(*) AS n FROM semantic_situation_events se
       JOIN derived_situations s ON s.id=se.situation_id
       JOIN semantic_events e ON e.id=se.event_id
       WHERE e.run_id<>s.run_id OR e.workspace_id<>s.workspace_id OR e.site_id<>s.site_id`,
    `SELECT count(*) AS n FROM semantic_evidence x
       JOIN semantic_events e ON e.id=x.event_id
       JOIN derived_situations s ON s.id=x.situation_id
       WHERE x.run_id<>e.run_id OR x.run_id<>s.run_id OR
         x.workspace_id<>e.workspace_id OR x.workspace_id<>s.workspace_id OR
         x.site_id<>e.site_id OR x.site_id<>s.site_id OR
         x.event_id NOT IN (SELECT event_id FROM semantic_situation_events WHERE situation_id=x.situation_id)`,
  ]
  return checks.reduce((total, sql) => total + Number(database.prepare(sql).get().n), 0)
}

function assertDatabaseIntegrity(database) {
  const result = inspectDatabaseIntegrity(database)
  for (const check of ['quick_check', 'integrity_check']) {
    if (result.checks[check] !== 'ok')
      throw new Error(`Database ${check} failed integrity validation.`)
  }
  if (result.foreignKeyViolations !== 0)
    throw new Error('Database scope integrity failed during migration.')
  if (result.evidenceRelationshipViolations !== 0)
    throw new Error('Database evidence relationship integrity failed during migration.')
}

// Callbacks are synchronous: no transaction is held open across an await.
export function transaction(database, callback) {
  database.exec('BEGIN IMMEDIATE')
  try {
    const result = callback()
    database.exec('COMMIT')
    return result
  } catch (error) {
    database.exec('ROLLBACK')
    throw error
  }
}

export function setupRequired(database) {
  return !database.prepare('SELECT 1 FROM organizations LIMIT 1').get()
}

function cleanLabel(value, label, max = 100) {
  const cleaned = typeof value === 'string' ? value.trim() : ''
  if ([...cleaned].length < 2 || [...cleaned].length > max || /[\p{Cc}\p{Cs}]/u.test(cleaned)) {
    throw new Error(
      `${label} must contain between 2 and ${max} characters without control characters.`,
    )
  }
  return cleaned
}

// Local provisioning helper for setup and isolated tests, never an HTTP endpoint.
// Every call creates real organization/workspace/user records, not sample sites.
export async function provisionWorkspace(
  database,
  {
    organization,
    workspaceName = 'Main workspace',
    email,
    password,
    name = 'Administrator',
    role = 'admin',
    now = Date.now,
    initialOnly = false,
  },
) {
  const organizationName = cleanLabel(organization, 'Organization')
  const workspace = cleanLabel(workspaceName, 'Workspace')
  const displayName = cleanLabel(name, 'Name')
  const normalizedEmail = normalizeEmail(email)
  if (!['admin', 'viewer'].includes(role)) throw new Error('Unknown membership role.')
  if (initialOnly && !setupRequired(database)) throw new Error('Setup has already been completed.')
  const credentials = await hashPassword(password)
  return transaction(database, () => {
    if (initialOnly && !setupRequired(database))
      throw new Error('Setup has already been completed.')
    const organizationId = randomUUID()
    const workspaceId = randomUUID()
    const userId = randomUUID()
    const createdAt = new Date(now()).toISOString()
    database
      .prepare('INSERT INTO organizations (id, name, created_at) VALUES (?, ?, ?)')
      .run(organizationId, organizationName, createdAt)
    database
      .prepare('INSERT INTO workspaces (id, organization_id, name, created_at) VALUES (?, ?, ?, ?)')
      .run(workspaceId, organizationId, workspace, createdAt)
    database
      .prepare(
        'INSERT INTO users (id, name, email, password_salt, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(userId, displayName, normalizedEmail, credentials.salt, credentials.hash, createdAt)
    database
      .prepare(
        'INSERT INTO memberships (user_id, workspace_id, role, created_at) VALUES (?, ?, ?, ?)',
      )
      .run(userId, workspaceId, role, createdAt)
    appendAudit(database, {
      workspaceId,
      userId,
      occurredAt: createdAt,
      actor: displayName,
      action: 'workspace.created',
      target: workspace,
      details: 'Created organization, workspace and initial membership through local setup.',
    })
    return { organizationId, workspaceId, userId }
  })
}

export function bootstrap(database, options) {
  return provisionWorkspace(database, { ...options, role: 'admin', initialOnly: true })
}

export function appendAudit(
  database,
  { workspaceId, userId, occurredAt, actor, action, target, details },
) {
  database
    .prepare(
      `INSERT INTO audit
    (workspace_id, actor_user_id, occurred_at, actor, action, target, details)
    VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(workspaceId, userId, occurredAt, actor, action, target, details)
}

/**
 * Public source contract: { id, siteId, name, kind, createdAt, createdBy } only.
 * createdBy is the creator's current display name (users.name, selected as
 * created_by_name), never a user ID or email. createdAt is an ISO-8601 timestamp.
 * kind is 'browser_camera': registration metadata, not camera connectivity/health.
 */
export function serializeSource(row) {
  return {
    id: row.id,
    siteId: row.site_id,
    name: row.name,
    kind: row.kind,
    createdAt: row.created_at,
    createdBy: row.created_by_name,
  }
}

export function normalizeSiteName(name) {
  return name.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()
}
