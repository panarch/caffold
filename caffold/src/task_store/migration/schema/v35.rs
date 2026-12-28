use gluesql::{
    core::store::{GStore, GStoreMut, Planner},
    prelude::Glue,
};

use super::{validate_table, validate_table_names};
use crate::task_store::{Result, schema_migration};

pub(in crate::task_store::migration) fn validate<S>(glue: &Glue<S>) -> Result<()>
where
    S: GStore + GStoreMut + Planner,
{
    validate_table_names(
        glue,
        [
            MANAGED_TASKS_TABLE,
            WORKSPACES,
            MANAGED_BOTS_TABLE,
            CALLS_TABLE,
            PREVIEWS,
            SUBSCRIPTIONS_TABLE,
            ISSUE_TABLE,
            LABEL_TABLE,
            LABEL_SECTION_TABLE,
            BOX_TABLE,
            LIST_TABLE,
            ISSUE_LABEL_TABLE,
            NODE_TABLE,
            NODE_EDGE_TABLE,
            SCHEDULES_TABLE,
            RUNS_TABLE,
            MANAGED_SECTIONS_TABLE,
            MANAGED_WORKTREES_TABLE,
            PUSH_INSTALLATIONS_TABLE,
            PUSH_VAPID_KEYS_TABLE,
            NOTE_DIRECTORIES_TABLE,
            NOTES_TABLE,
            NOTE_CONTENT_CHANGES_TABLE,
            schema_migration::TABLE_NAME,
        ],
    )?;

    validate_table(glue, ISSUE_TABLE, ISSUE_COLUMNS)?;
    validate_table(glue, LABEL_TABLE, LABEL_COLUMNS)?;
    validate_table(glue, LABEL_SECTION_TABLE, LABEL_SECTION_COLUMNS)?;
    validate_table(glue, LIST_TABLE, LIST_COLUMNS)?;
    validate_table(glue, BOX_TABLE, BOX_COLUMNS)?;
    validate_table(glue, ISSUE_LABEL_TABLE, ISSUE_LABEL_COLUMNS)?;
    validate_table(glue, NODE_TABLE, NODE_COLUMNS)?;
    validate_table(glue, NODE_EDGE_TABLE, NODE_EDGE_COLUMNS)?;

    validate_table(glue, SCHEDULES_TABLE, SCHEDULE_COLUMNS)?;
    validate_table(glue, RUNS_TABLE, RUN_COLUMNS)?;

    validate_table(glue, SUBSCRIPTIONS_TABLE, SUBSCRIPTION_COLUMNS)?;
    validate_table(glue, WORKSPACES, WORKSPACE_COLUMNS)?;
    validate_table(glue, PREVIEWS, PREVIEW_COLUMNS)?;
    validate_table(glue, CALLS_TABLE, CALL_COLUMNS)?;
    validate_table(glue, MANAGED_BOTS_TABLE, MANAGED_BOT_COLUMN_DEFINITIONS)?;
    validate_table(glue, MANAGED_TASKS_TABLE, MANAGED_TASK_COLUMN_DEFINITIONS)?;
    validate_table(
        glue,
        MANAGED_SECTIONS_TABLE,
        MANAGED_SECTION_COLUMN_DEFINITIONS,
    )?;
    validate_table(
        glue,
        MANAGED_WORKTREES_TABLE,
        MANAGED_WORKTREE_COLUMN_DEFINITIONS,
    )?;

    validate_table(
        glue,
        PUSH_INSTALLATIONS_TABLE,
        PUSH_INSTALLATION_COLUMN_DEFINITIONS,
    )?;
    validate_table(
        glue,
        PUSH_VAPID_KEYS_TABLE,
        PUSH_VAPID_KEY_COLUMN_DEFINITIONS,
    )?;

    validate_table(
        glue,
        NOTE_DIRECTORIES_TABLE,
        NOTE_DIRECTORY_COLUMN_DEFINITIONS,
    )?;
    validate_table(glue, NOTES_TABLE, NOTE_COLUMN_DEFINITIONS)?;
    validate_table(
        glue,
        NOTE_CONTENT_CHANGES_TABLE,
        NOTE_CONTENT_CHANGE_COLUMN_DEFINITIONS,
    )?;

    schema_migration::validate_table(glue)
}

pub(in crate::task_store::migration) const ISSUE_TABLE: &str = "board_issues";
pub(in crate::task_store::migration) const ISSUE_COLUMNS: &[&str] = &[
    "issue_id TEXT PRIMARY KEY",
    "title TEXT NOT NULL",
    "description TEXT NOT NULL",
    "row_index INTEGER NULL",
    "column_index INTEGER NULL",
    "task_id TEXT NULL",
    "closed_at INTEGER NULL",
    "list_id TEXT NULL",
    "list_position INTEGER NULL",
    "bot_id TEXT NULL",
];

pub(in crate::task_store::migration) const LIST_TABLE: &str = "board_lists";
pub(in crate::task_store::migration) const LIST_COLUMNS: &[&str] = &[
    "list_id TEXT PRIMARY KEY",
    "name TEXT NOT NULL",
    "color TEXT NOT NULL",
    "row_index INTEGER NOT NULL",
    "column_index INTEGER NOT NULL",
    "row_span INTEGER NOT NULL",
    "position INTEGER NOT NULL",
    "join_left BOOLEAN NOT NULL DEFAULT FALSE",
];

pub(in crate::task_store::migration) const LABEL_TABLE: &str = "board_labels";
pub(in crate::task_store::migration) const LABEL_COLUMNS: &[&str] = &[
    "label_id TEXT PRIMARY KEY",
    "workspace_id TEXT NOT NULL",
    "name TEXT NOT NULL",
    "color TEXT NOT NULL",
    "position INTEGER NOT NULL",
    "section_id TEXT NULL",
];

pub(in crate::task_store::migration) const LABEL_SECTION_TABLE: &str = "board_label_sections";
pub(in crate::task_store::migration) const LABEL_SECTION_COLUMNS: &[&str] = &[
    "section_id TEXT PRIMARY KEY",
    "workspace_id TEXT NOT NULL",
    "name TEXT NOT NULL",
    "position INTEGER NOT NULL",
];

pub(in crate::task_store::migration) const BOX_TABLE: &str = "board_boxes";
pub(in crate::task_store::migration) const BOX_COLUMNS: &[&str] = &[
    "box_id TEXT PRIMARY KEY",
    "name TEXT NOT NULL",
    "color TEXT NOT NULL",
    "position INTEGER NOT NULL",
];

pub(in crate::task_store::migration) const ISSUE_LABEL_TABLE: &str = "board_issue_labels";
pub(in crate::task_store::migration) const ISSUE_LABEL_COLUMNS: &[&str] =
    &["issue_id TEXT NOT NULL", "label_id TEXT NOT NULL"];

pub(in crate::task_store::migration) const NODE_TABLE: &str = "board_nodes";
pub(in crate::task_store::migration) const NODE_COLUMNS: &[&str] = &[
    "node_id TEXT PRIMARY KEY",
    "workspace_id TEXT NOT NULL",
    "box_id TEXT NULL",
];

pub(in crate::task_store::migration) const NODE_EDGE_TABLE: &str = "board_node_edges";
pub(in crate::task_store::migration) const NODE_EDGE_COLUMNS: &[&str] = &[
    "source_node_id TEXT NOT NULL",
    "target_node_id TEXT NOT NULL",
];

pub(in crate::task_store::migration) const SCHEDULES_TABLE: &str = "bot_schedules";
pub(in crate::task_store::migration) const SCHEDULE_COLUMNS: &[&str] = &[
    "schedule_id TEXT PRIMARY KEY",
    "bot_id TEXT NOT NULL",
    "name TEXT NOT NULL",
    "prompt TEXT NOT NULL",
    "dtstart TEXT NOT NULL",
    "rrule TEXT NULL",
    "next_run_at INTEGER NULL",
    "issue_id TEXT NULL",
    "previous_schedule_id TEXT NULL",
];

pub(in crate::task_store::migration) const RUNS_TABLE: &str = "bot_schedule_runs";
pub(in crate::task_store::migration) const RUN_COLUMNS: &[&str] = &[
    "run_id TEXT PRIMARY KEY",
    "schedule_id TEXT NOT NULL",
    "scheduled_at INTEGER NOT NULL",
    "attempted_at INTEGER NOT NULL",
    "result TEXT NOT NULL",
    "reason TEXT NULL",
];

const SUBSCRIPTIONS_TABLE: &str = "bot_task_subscriptions";
const SUBSCRIPTION_COLUMNS: &[&str] = &["bot_id TEXT NOT NULL", "task_id TEXT NOT NULL"];

const MANAGED_BOTS_TABLE: &str = "managed_bots";
pub(in crate::task_store::migration) const WORKSPACES: &str = "managed_workspaces";
pub(in crate::task_store::migration) const WORKSPACE_COLUMNS: &[&str] = &[
    "workspace_id TEXT PRIMARY KEY",
    "name TEXT NOT NULL",
    "position INTEGER NOT NULL",
];

pub(in crate::task_store::migration) const MANAGED_BOT_COLUMN_DEFINITIONS: &[&str] = &[
    "bot_id TEXT PRIMARY KEY",
    "task_id TEXT NOT NULL UNIQUE",
    "workspace_id TEXT NOT NULL",
    "position INTEGER NOT NULL",
    "last_voice_provider TEXT NULL",
    "last_voice_model TEXT NULL",
    "last_voice_name TEXT NULL",
];

pub(in crate::task_store::migration) const CALLS_TABLE: &str = "bot_calls";
pub(in crate::task_store::migration) const CALL_COLUMNS: &[&str] = &[
    "call_id TEXT PRIMARY KEY",
    "bot_id TEXT NOT NULL",
    "voice_provider TEXT NOT NULL",
    "voice_model TEXT NOT NULL",
    "voice_name TEXT NOT NULL",
    "created_at INTEGER NOT NULL",
    "connected_at INTEGER NULL",
    "ended_at INTEGER NULL",
    "result TEXT NULL",
    "reason TEXT NULL",
    "summary TEXT NULL",
];

pub(in crate::task_store::migration) const MANAGED_TASKS_TABLE: &str = "managed_tasks";
const MANAGED_TASK_COLUMN_DEFINITIONS: &[&str] = &[
    "task_id TEXT PRIMARY KEY",
    "archived_at TIMESTAMP NULL",
    "last_observed_recency_at TIMESTAMP NULL",
    "claimed_at TIMESTAMP",
    "last_opened_at TIMESTAMP NULL",
    "last_seen_activity_at TIMESTAMP NULL",
    "last_completed_at TIMESTAMP NULL",
    "model TEXT NULL",
    "reasoning_effort TEXT NULL",
    "display_name TEXT",
    "section_id TEXT NULL",
    "position_in_section INTEGER NULL",
    "provider TEXT NOT NULL DEFAULT 'codex'",
    "cwd TEXT NULL",
    "permission_mode TEXT NULL",
    "pin_position INTEGER NULL",
    "claude_config_dir TEXT NULL",
    "speed TEXT NOT NULL DEFAULT 'default'",
    "recent_prompts TEXT NULL",
];

pub(in crate::task_store::migration) const MANAGED_SECTIONS_TABLE: &str = "managed_sections";
const MANAGED_SECTION_COLUMN_DEFINITIONS: &[&str] = &[
    "section_id TEXT PRIMARY KEY",
    "logical_path TEXT",
    "position INTEGER",
    "last_model TEXT NULL",
    "last_reasoning_effort TEXT NULL",
    "last_permission_mode TEXT NULL",
    "last_speed TEXT NULL",
    "last_provider TEXT NULL",
];

pub(in crate::task_store::migration) const MANAGED_WORKTREES_TABLE: &str = "managed_worktrees";
const MANAGED_WORKTREE_COLUMN_DEFINITIONS: &[&str] = &[
    "worktree_id TEXT PRIMARY KEY",
    "task_id TEXT NULL",
    "repository_git_dir TEXT",
    "worktree_path TEXT",
    "state TEXT",
    "anchor_branch TEXT NULL",
    "anchor_head_sha TEXT NULL",
    "created_at TIMESTAMP",
    "updated_at TIMESTAMP",
];

const PUSH_INSTALLATIONS_TABLE: &str = "push_installations";
const PUSH_INSTALLATION_COLUMN_DEFINITIONS: &[&str] = &[
    "client_id TEXT PRIMARY KEY",
    "installation_label TEXT NULL",
    "endpoint TEXT NULL",
    "p256dh TEXT NULL",
    "auth TEXT NULL",
    "expiration_at TIMESTAMP NULL",
    "revoked_at TIMESTAMP NULL",
    "created_at TIMESTAMP",
    "updated_at TIMESTAMP",
];

const PUSH_VAPID_KEYS_TABLE: &str = "push_vapid_keys";
const PUSH_VAPID_KEY_COLUMN_DEFINITIONS: &[&str] = &[
    "key_id TEXT PRIMARY KEY",
    "private_key TEXT",
    "created_at TIMESTAMP",
];

const NOTE_DIRECTORIES_TABLE: &str = "note_directories";
const NOTE_DIRECTORY_COLUMN_DEFINITIONS: &[&str] = &[
    "directory_id TEXT PRIMARY KEY",
    "parent_directory_id TEXT NULL",
    "name TEXT",
    "created_at TIMESTAMP",
    "updated_at TIMESTAMP",
];

const NOTES_TABLE: &str = "notes";
const NOTE_COLUMN_DEFINITIONS: &[&str] = &[
    "note_id TEXT PRIMARY KEY",
    "directory_id TEXT NULL",
    "name TEXT",
    "content TEXT",
    "content_version INTEGER",
    "created_by_task_id TEXT",
    "updated_by_task_id TEXT",
    "created_at TIMESTAMP",
    "updated_at TIMESTAMP",
];

const NOTE_CONTENT_CHANGES_TABLE: &str = "note_content_changes";
const NOTE_CONTENT_CHANGE_COLUMN_DEFINITIONS: &[&str] = &[
    "change_id TEXT PRIMARY KEY",
    "note_id TEXT NOT NULL",
    "content_version INTEGER NOT NULL",
    "changed_at TIMESTAMP NOT NULL",
    "changed_by_task_id TEXT NULL",
    "reverse_patch TEXT NOT NULL",
    "content_sha256 TEXT NOT NULL",
    "previous_sha256 TEXT NOT NULL",
];

pub(in crate::task_store::migration) const PREVIEWS: &str = "previews";
pub(in crate::task_store::migration) const PREVIEW_COLUMNS: &[&str] = &[
    "preview_id TEXT PRIMARY KEY",
    "task_id TEXT NOT NULL",
    "title TEXT NOT NULL",
    "description TEXT NOT NULL",
    "created_at TIMESTAMP NOT NULL",
];
