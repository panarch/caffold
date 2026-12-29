use std::{
    collections::HashSet,
    path::Path,
    sync::{Arc, Mutex, MutexGuard},
};

use gluesql::{
    core::query_builder::{Execute, begin, commit, rollback},
    prelude::{Error as GlueError, Glue, MemoryStorage, RedbStorage},
};
use thiserror::Error;

use crate::agent::NORMAL_SPEED;

mod board_box;
mod board_issue;
mod board_issue_label;
mod board_label;
mod board_label_section;
mod board_list;
mod board_node;
mod board_node_edge;
mod bot_call;
mod bot_schedule;
mod bot_schedule_run;
mod bot_task_subscription;
mod managed_bot;
mod managed_section;
mod managed_task;
mod managed_workspace;
mod managed_worktree;
mod migration;
mod note;
mod note_content_change;
mod note_directory;
mod preview;
mod push_installation;
mod push_vapid_key;
mod schema_migration;

pub(crate) use board_box::BoardBox;
#[cfg(test)]
pub(crate) use board_issue::take_issue_updates;
pub(crate) use board_issue::{BoardIssue, IssuePlacement};
pub(crate) use board_issue_label::BoardIssueLabel;
pub(crate) use board_label::BoardLabel;
pub(crate) use board_label_section::BoardLabelSection;
pub(crate) use board_list::{BoardList, ListBounds};
pub(crate) use board_node::BoardNode;
pub(crate) use board_node_edge::BoardNodeEdge;
pub(crate) use bot_call::BotCall;
pub(crate) use bot_schedule::BotSchedule;
pub(crate) use bot_schedule_run::BotScheduleRun;
pub(crate) use managed_bot::ManagedBot;
pub(crate) use managed_section::{ManagedSection, SectionComposerSettings};
pub(crate) use managed_task::{ManagedTask, RecentPrompt, RunBy, TaskProvider};
pub(crate) use managed_workspace::ManagedWorkspace;
pub(crate) use managed_worktree::{CheckoutAnchor, ManagedWorktree, ManagedWorktreeState};
pub(crate) use migration::migrate_to_latest as migrate_task_store;
pub(crate) use note::{Note, NoteContentUpdate, NoteSummary, NoteVersionOrigin};
pub(crate) use note_content_change::{NoteChangeSummary, NoteContentChange};
pub(crate) use note_directory::NoteDirectory;
pub(crate) use preview::Preview;
pub(crate) use push_installation::{
    PushInstallation, PushInstallationSummary, PushSubscriptionInput,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ComposerSettings {
    pub model: Option<String>,
    pub reasoning_effort: Option<String>,
    /// [`NORMAL_SPEED`], or a faster speed under the agent's own name for it.
    pub speed: String,
    pub permission_mode: Option<String>,
}

impl Default for ComposerSettings {
    fn default() -> Self {
        Self {
            model: None,
            reasoning_effort: None,
            speed: NORMAL_SPEED.to_string(),
            permission_mode: None,
        }
    }
}

#[derive(Debug, Error)]
pub(crate) enum TaskStoreError {
    #[error("Preview not found for this conversation.")]
    PreviewNotFound,
    #[error("Invalid history for Note {note_id} at v{version}: {reason}")]
    InvalidNoteHistory {
        note_id: String,
        version: i64,
        reason: &'static str,
    },
    #[error("{0}")]
    BoardInput(String),
    #[error("Issue is open.")]
    IssueOpen,
    #[error("invalid thread pagination cursor")]
    InvalidCursor,
    #[error("unexpected task store payload")]
    UnexpectedPayload,
    #[error("invalid thread row column: {0}")]
    InvalidRow(&'static str),
    #[error("archived thread cannot be claimed as active: {0}")]
    ArchivedTaskCannotBeClaimed(String),
    #[error("task cannot be reordered: {0}")]
    TaskReorderUnavailable(&'static str),
    #[error("task reorder conflicts with the current Section order: {0}")]
    TaskReorderConflict(&'static str),
    #[error("task cannot be pinned or unpinned: {0}")]
    TaskPinUnavailable(&'static str),
    #[error("Section cannot be reordered: {0}")]
    SectionReorderUnavailable(&'static str),
    #[error("Section reorder conflicts with the current order: {0}")]
    SectionReorderConflict(&'static str),
    #[error("managed worktree already exists for thread: {0}")]
    DuplicateManagedWorktreeTask(String),
    #[error("managed worktree path is already owned: {0}")]
    DuplicateManagedWorktreePath(String),
    #[error("invalid managed worktree state: {0}")]
    InvalidManagedWorktreeState(String),
    #[error("managed worktree state has an invalid checkout anchor: {0}")]
    InvalidManagedWorktreeCheckoutAnchor(String),
    #[error("managed worktree {worktree_id} cannot transition from {actual} to {expected}")]
    ManagedWorktreeStateConflict {
        worktree_id: String,
        actual: String,
        expected: String,
    },
    #[error("managed worktree cannot transition from {from} to {to}")]
    InvalidManagedWorktreeTransition { from: String, to: String },
    #[error("Caffold schema v{0} requires migration before opening")]
    MigrationRequired(i64),
    #[error("Caffold migration path does not exist: {0}")]
    MigrationPathMissing(String),
    #[error("Caffold migration path is not a file: {0}")]
    MigrationPathNotFile(String),
    #[error(
        "Caffold schema v{found} in {path} comes from a release before Caffold v0.7.0 and can no longer be upgraded. Open it once with Caffold v0.16.0 to upgrade it, or remove it to start with an empty Task list."
    )]
    UnsupportedOlderSchemaVersion { found: i64, path: String },
    #[error("Caffold schema v{found} is newer than supported schema v{supported}")]
    UnsupportedNewerSchemaVersion { found: i64, supported: i64 },
    #[error("unexpected table in Caffold schema: {0}")]
    UnexpectedSchemaTable(String),
    #[error("invalid Caffold schema table: {0}")]
    InvalidSchemaTable(String),
    #[error("invalid Caffold schema migration history")]
    InvalidSchemaMigrationHistory,
    #[error("incomplete Caffold thread schema")]
    IncompleteSchema,
    #[error("task store mutex was poisoned")]
    Poisoned,
    #[error("task store error: {0}")]
    Glue(#[from] GlueError),
    #[error("filesystem error while preparing task store: {0}")]
    Io(#[from] std::io::Error),
}

type Result<T> = std::result::Result<T, TaskStoreError>;

#[derive(Clone)]
pub(crate) enum TaskStore {
    Memory(Arc<Mutex<Glue<MemoryStorage>>>),
    Redb(Arc<Mutex<Glue<RedbStorage>>>),
}

pub(crate) enum TaskStoreTables<'a> {
    Memory(&'a mut Glue<MemoryStorage>),
    Redb(&'a mut Glue<RedbStorage>),
}

impl TaskStoreTables<'_> {
    pub(crate) fn preview_count(&mut self, task: &str) -> Result<usize> {
        match self {
            Self::Memory(g) => preview::count(g, task),
            Self::Redb(g) => preview::count(g, task),
        }
    }

    pub(crate) fn all_previews(&mut self) -> Result<Vec<Preview>> {
        match self {
            Self::Memory(glue) => preview::all(glue),
            Self::Redb(glue) => preview::all(glue),
        }
    }

    pub(crate) fn previews(&mut self, task: &str) -> Result<Vec<Preview>> {
        match self {
            Self::Memory(g) => preview::list(g, task),
            Self::Redb(g) => preview::list(g, task),
        }
    }

    pub(crate) fn preview(&mut self, id: &str) -> Result<Option<Preview>> {
        match self {
            Self::Memory(g) => preview::by_id(g, id),
            Self::Redb(g) => preview::by_id(g, id),
        }
    }

    pub(crate) fn insert_preview(&mut self, row: &Preview) -> Result<()> {
        match self {
            Self::Memory(g) => preview::insert(g, row),
            Self::Redb(g) => preview::insert(g, row),
        }
    }

    pub(crate) fn update_preview(&mut self, row: &Preview) -> Result<()> {
        match self {
            Self::Memory(g) => preview::update(g, row),
            Self::Redb(g) => preview::update(g, row),
        }
    }

    pub(crate) fn delete_preview(&mut self, id: &str) -> Result<()> {
        match self {
            Self::Memory(g) => preview::delete(g, id),
            Self::Redb(g) => preview::delete(g, id),
        }
    }

    pub(crate) fn remember_voice(
        &mut self,
        id: &str,
        provider: &str,
        model: &str,
        name: &str,
    ) -> Result<()> {
        match self {
            Self::Memory(g) => managed_bot::remember_voice(g, id, provider, model, name),
            Self::Redb(g) => managed_bot::remember_voice(g, id, provider, model, name),
        }
    }

    pub(crate) fn insert_call(&mut self, row: &BotCall) -> Result<()> {
        match self {
            Self::Memory(g) => bot_call::insert(g, row),
            Self::Redb(g) => bot_call::insert(g, row),
        }
    }

    pub(crate) fn call(&mut self, id: &str) -> Result<Option<BotCall>> {
        match self {
            Self::Memory(g) => bot_call::by_id(g, id),
            Self::Redb(g) => bot_call::by_id(g, id),
        }
    }

    pub(crate) fn calls(
        &mut self,
        bot: Option<&str>,
        before: Option<(i64, &str)>,
        limit: i64,
    ) -> Result<Vec<BotCall>> {
        match self {
            Self::Memory(g) => bot_call::page(g, bot, before, limit),
            Self::Redb(g) => bot_call::page(g, bot, before, limit),
        }
    }

    pub(crate) fn calls_between(&mut self, from: i64, to: i64) -> Result<Vec<BotCall>> {
        match self {
            Self::Memory(g) => bot_call::between(g, from, to),
            Self::Redb(g) => bot_call::between(g, from, to),
        }
    }

    pub(crate) fn connect_call(&mut self, id: &str, at: i64) -> Result<()> {
        match self {
            Self::Memory(g) => bot_call::connect(g, id, at),
            Self::Redb(g) => bot_call::connect(g, id, at),
        }
    }

    pub(crate) fn finish_call(
        &mut self,
        id: &str,
        at: i64,
        result: &str,
        reason: Option<&str>,
    ) -> Result<()> {
        match self {
            Self::Memory(g) => bot_call::finish(g, id, at, result, reason),
            Self::Redb(g) => bot_call::finish(g, id, at, result, reason),
        }
    }

    pub(crate) fn summarize_call(&mut self, id: &str, summary: &str) -> Result<()> {
        match self {
            Self::Memory(g) => bot_call::summarize(g, id, summary),
            Self::Redb(g) => bot_call::summarize(g, id, summary),
        }
    }

    pub(crate) fn delete_call(&mut self, id: &str) -> Result<()> {
        match self {
            Self::Memory(g) => bot_call::remove(g, id),
            Self::Redb(g) => bot_call::remove(g, id),
        }
    }

    pub(crate) fn managed_bots(&mut self) -> Result<Vec<ManagedBot>> {
        match self {
            Self::Memory(glue) => managed_bot::list(glue),
            Self::Redb(glue) => managed_bot::list(glue),
        }
    }

    pub(crate) fn managed_bot(&mut self, id: &str) -> Result<Option<ManagedBot>> {
        match self {
            Self::Memory(glue) => managed_bot::by_id(glue, id),
            Self::Redb(glue) => managed_bot::by_id(glue, id),
        }
    }

    pub(crate) fn bot_for_task(&mut self, task_id: &str) -> Result<Option<ManagedBot>> {
        match self {
            Self::Memory(glue) => managed_bot::for_task(glue, task_id),
            Self::Redb(glue) => managed_bot::for_task(glue, task_id),
        }
    }

    pub(crate) fn is_bot(&mut self, task_id: &str) -> Result<bool> {
        Ok(self.bot_for_task(task_id)?.is_some())
    }

    pub(crate) fn workspaces(&mut self) -> Result<Vec<ManagedWorkspace>> {
        match self {
            Self::Memory(glue) => managed_workspace::list(glue),
            Self::Redb(glue) => managed_workspace::list(glue),
        }
    }

    pub(crate) fn workspace(&mut self, id: &str) -> Result<Option<ManagedWorkspace>> {
        match self {
            Self::Memory(glue) => managed_workspace::by_id(glue, id),
            Self::Redb(glue) => managed_workspace::by_id(glue, id),
        }
    }

    pub(crate) fn insert_workspace(&mut self, id: &str, name: &str) -> Result<()> {
        match self {
            Self::Memory(glue) => managed_workspace::insert(glue, id, name),
            Self::Redb(glue) => managed_workspace::insert(glue, id, name),
        }
    }

    pub(crate) fn rename_workspace(&mut self, id: &str, name: &str) -> Result<()> {
        match self {
            Self::Memory(glue) => managed_workspace::rename(glue, id, name),
            Self::Redb(glue) => managed_workspace::rename(glue, id, name),
        }
    }

    pub(crate) fn move_workspace_before(&mut self, id: &str, before: Option<&str>) -> Result<()> {
        match self {
            Self::Memory(glue) => managed_workspace::move_before(glue, id, before),
            Self::Redb(glue) => managed_workspace::move_before(glue, id, before),
        }
    }

    pub(crate) fn delete_workspace(&mut self, id: &str) -> Result<bool> {
        match self {
            Self::Memory(glue) => managed_workspace::delete(glue, id),
            Self::Redb(glue) => managed_workspace::delete(glue, id),
        }
    }

    pub(crate) fn register_bot(
        &mut self,
        bot_id: &str,
        task_id: &str,
        workspace: &str,
    ) -> Result<()> {
        if self.workspace(workspace)?.is_none() {
            return Err(TaskStoreError::BoardInput("Unknown workspace.".into()));
        }

        match self {
            Self::Memory(glue) => managed_bot::insert_at_top(glue, bot_id, task_id, workspace),
            Self::Redb(glue) => managed_bot::insert_at_top(glue, bot_id, task_id, workspace),
        }
    }

    pub(crate) fn change_workspace(&mut self, id: &str, workspace: &str) -> Result<()> {
        if self.workspace(workspace)?.is_none() || self.managed_bot(id)?.is_none() {
            return Err(TaskStoreError::BoardInput(
                "Unknown bot or workspace.".into(),
            ));
        }

        match self {
            Self::Memory(glue) => managed_bot::change_workspace(glue, id, workspace),
            Self::Redb(glue) => managed_bot::change_workspace(glue, id, workspace),
        }
    }

    #[cfg(test)]
    pub(crate) fn insert_bot(&mut self, id: &str, task: &str) -> Result<()> {
        self.insert_workspace(id, id)?;
        self.register_bot(id, task, id)
    }

    pub(crate) fn move_bot_before(&mut self, id: &str, before: Option<&str>) -> Result<()> {
        match self {
            Self::Memory(glue) => managed_bot::move_before(glue, id, before),
            Self::Redb(glue) => managed_bot::move_before(glue, id, before),
        }
    }

    pub(crate) fn delete_bot(&mut self, id: &str) -> Result<bool> {
        match self {
            Self::Memory(glue) => managed_bot::delete(glue, id),
            Self::Redb(glue) => managed_bot::delete(glue, id),
        }
    }

    pub(crate) fn remove_nodes(&mut self, ids: &[String]) -> Result<()> {
        match self {
            Self::Memory(glue) => board_node::remove(glue, ids),
            Self::Redb(glue) => board_node::remove(glue, ids),
        }
    }

    pub(crate) fn node_ids(&mut self, workspace: &str) -> Result<Vec<String>> {
        match self {
            Self::Memory(glue) => board_node::ids(glue, workspace),
            Self::Redb(glue) => board_node::ids(glue, workspace),
        }
    }

    pub(crate) fn insert_nodes(&mut self, rows: &[BoardNode<'_>]) -> Result<()> {
        match self {
            Self::Memory(glue) => board_node::insert(glue, rows),
            Self::Redb(glue) => board_node::insert(glue, rows),
        }
    }

    pub(crate) fn insert_issues(&mut self, rows: &[BoardIssue]) -> Result<()> {
        match self {
            Self::Memory(glue) => board_issue::insert(glue, rows),
            Self::Redb(glue) => board_issue::insert(glue, rows),
        }
    }

    pub(crate) fn remove_board_issues(&mut self, ids: &[String]) -> Result<()> {
        match self {
            Self::Memory(glue) => board_issue::remove_workspace(glue, ids),
            Self::Redb(glue) => board_issue::remove_workspace(glue, ids),
        }
    }

    pub(crate) fn delete_issue(&mut self, id: &str) -> Result<()> {
        match self {
            Self::Memory(glue) => board_issue::delete(glue, id),
            Self::Redb(glue) => board_issue::delete(glue, id),
        }
    }

    pub(crate) fn update_issue(&mut self, row: &BoardIssue) -> Result<()> {
        match self {
            Self::Memory(glue) => board_issue::update(glue, row),
            Self::Redb(glue) => board_issue::update(glue, row),
        }
    }

    pub(crate) fn issue(&mut self, id: &str) -> Result<Option<BoardIssue>> {
        match self {
            Self::Memory(glue) => board_issue::get(glue, id),
            Self::Redb(glue) => board_issue::get(glue, id),
        }
    }

    pub(crate) fn issues_by_ids(
        &mut self,
        workspace: &str,
        ids: &[String],
    ) -> Result<Vec<BoardIssue>> {
        match self {
            Self::Memory(glue) => board_issue::by_ids(glue, workspace, ids),
            Self::Redb(glue) => board_issue::by_ids(glue, workspace, ids),
        }
    }

    pub(crate) fn open_issues(&mut self, workspace: &str) -> Result<Vec<BoardIssue>> {
        match self {
            Self::Memory(glue) => board_issue::open(glue, workspace),
            Self::Redb(glue) => board_issue::open(glue, workspace),
        }
    }

    pub(crate) fn open_issues_for_task(&mut self, task: &str) -> Result<Vec<BoardIssue>> {
        match self {
            Self::Memory(glue) => board_issue::open_for_task(glue, task),
            Self::Redb(glue) => board_issue::open_for_task(glue, task),
        }
    }

    pub(crate) fn issue_list_positions(
        &mut self,
        workspace: &str,
        lists: &HashSet<&str>,
    ) -> Result<Vec<(String, i64)>> {
        match self {
            Self::Memory(glue) => board_issue::list_positions(glue, workspace, lists),
            Self::Redb(glue) => board_issue::list_positions(glue, workspace, lists),
        }
    }

    pub(crate) fn closed_issue_tasks(&mut self, workspace: &str) -> Result<Vec<String>> {
        match self {
            Self::Memory(glue) => board_issue::closed_task_ids(glue, workspace),
            Self::Redb(glue) => board_issue::closed_task_ids(glue, workspace),
        }
    }

    pub(crate) fn closed_issues(
        &mut self,
        workspace: &str,
        before: Option<(i64, &str)>,
        limit: i64,
    ) -> Result<Vec<BoardIssue>> {
        match self {
            Self::Memory(glue) => board_issue::page(glue, workspace, before, limit),
            Self::Redb(glue) => board_issue::page(glue, workspace, before, limit),
        }
    }

    pub(crate) fn clear_issue_task(&mut self, task: &str) -> Result<()> {
        match self {
            Self::Memory(glue) => board_issue::clear_task(glue, task),
            Self::Redb(glue) => board_issue::clear_task(glue, task),
        }
    }

    pub(crate) fn clear_issue_bot(&mut self, bot: &str) -> Result<()> {
        match self {
            Self::Memory(glue) => board_issue::clear_bot(glue, bot),
            Self::Redb(glue) => board_issue::clear_bot(glue, bot),
        }
    }

    pub(crate) fn set_node_box(&mut self, id: &str, parent: Option<&str>) -> Result<()> {
        match self {
            Self::Memory(glue) => board_node::set_box(glue, id, parent),
            Self::Redb(glue) => board_node::set_box(glue, id, parent),
        }
    }

    pub(crate) fn move_box_children(
        &mut self,
        workspace: &str,
        from: &str,
        to: Option<&str>,
    ) -> Result<()> {
        match self {
            Self::Memory(glue) => board_node::move_children(glue, workspace, from, to),
            Self::Redb(glue) => board_node::move_children(glue, workspace, from, to),
        }
    }

    pub(crate) fn insert_boxes(&mut self, rows: &[BoardBox]) -> Result<()> {
        match self {
            Self::Memory(glue) => board_box::insert(glue, rows),
            Self::Redb(glue) => board_box::insert(glue, rows),
        }
    }

    pub(crate) fn remove_board_boxes(&mut self, ids: &[String]) -> Result<()> {
        match self {
            Self::Memory(glue) => board_box::remove_workspace(glue, ids),
            Self::Redb(glue) => board_box::remove_workspace(glue, ids),
        }
    }

    pub(crate) fn delete_box(&mut self, id: &str) -> Result<()> {
        match self {
            Self::Memory(glue) => board_box::delete(glue, id),
            Self::Redb(glue) => board_box::delete(glue, id),
        }
    }

    pub(crate) fn update_box(&mut self, row: &BoardBox) -> Result<()> {
        match self {
            Self::Memory(glue) => board_box::update(glue, row),
            Self::Redb(glue) => board_box::update(glue, row),
        }
    }

    pub(crate) fn board_boxes(&mut self, workspace: &str) -> Result<Vec<BoardBox>> {
        match self {
            Self::Memory(glue) => board_box::list(glue, workspace),
            Self::Redb(glue) => board_box::list(glue, workspace),
        }
    }

    pub(crate) fn insert_lists(&mut self, rows: &[BoardList]) -> Result<()> {
        match self {
            Self::Memory(glue) => board_list::insert(glue, rows),
            Self::Redb(glue) => board_list::insert(glue, rows),
        }
    }

    pub(crate) fn remove_board_lists(&mut self, ids: &[String]) -> Result<()> {
        match self {
            Self::Memory(glue) => board_list::remove_workspace(glue, ids),
            Self::Redb(glue) => board_list::remove_workspace(glue, ids),
        }
    }

    pub(crate) fn delete_list(&mut self, id: &str) -> Result<()> {
        match self {
            Self::Memory(glue) => board_list::delete(glue, id),
            Self::Redb(glue) => board_list::delete(glue, id),
        }
    }

    pub(crate) fn update_list(&mut self, row: &BoardList) -> Result<()> {
        match self {
            Self::Memory(glue) => board_list::update(glue, row),
            Self::Redb(glue) => board_list::update(glue, row),
        }
    }

    pub(crate) fn board_lists(&mut self, workspace: &str) -> Result<Vec<BoardList>> {
        match self {
            Self::Memory(glue) => board_list::list(glue, workspace),
            Self::Redb(glue) => board_list::list(glue, workspace),
        }
    }

    pub(crate) fn set_issue_position(&mut self, id: &str, list: &str, position: i64) -> Result<()> {
        match self {
            Self::Memory(glue) => board_issue::set_position(glue, id, list, position),
            Self::Redb(glue) => board_issue::set_position(glue, id, list, position),
        }
    }

    pub(crate) fn insert_labels(&mut self, rows: &[BoardLabel]) -> Result<()> {
        match self {
            Self::Memory(glue) => board_label::insert(glue, rows),
            Self::Redb(glue) => board_label::insert(glue, rows),
        }
    }

    pub(crate) fn remove_board_labels(&mut self, workspace: &str) -> Result<()> {
        match self {
            Self::Memory(glue) => board_label::remove_workspace(glue, workspace),
            Self::Redb(glue) => board_label::remove_workspace(glue, workspace),
        }
    }

    pub(crate) fn delete_label(&mut self, id: &str) -> Result<()> {
        match self {
            Self::Memory(glue) => board_label::delete(glue, id),
            Self::Redb(glue) => board_label::delete(glue, id),
        }
    }

    pub(crate) fn update_label(&mut self, row: &BoardLabel) -> Result<()> {
        match self {
            Self::Memory(glue) => board_label::update(glue, row),
            Self::Redb(glue) => board_label::update(glue, row),
        }
    }

    pub(crate) fn board_labels(&mut self, workspace: &str) -> Result<Vec<BoardLabel>> {
        match self {
            Self::Memory(glue) => board_label::list(glue, workspace),
            Self::Redb(glue) => board_label::list(glue, workspace),
        }
    }

    pub(crate) fn insert_label_sections(&mut self, rows: &[BoardLabelSection]) -> Result<()> {
        match self {
            Self::Memory(glue) => board_label_section::insert(glue, rows),
            Self::Redb(glue) => board_label_section::insert(glue, rows),
        }
    }

    pub(crate) fn remove_board_label_sections(&mut self, workspace: &str) -> Result<()> {
        match self {
            Self::Memory(glue) => board_label_section::remove_workspace(glue, workspace),
            Self::Redb(glue) => board_label_section::remove_workspace(glue, workspace),
        }
    }

    pub(crate) fn delete_label_section(&mut self, id: &str) -> Result<()> {
        match self {
            Self::Memory(glue) => board_label_section::delete(glue, id),
            Self::Redb(glue) => board_label_section::delete(glue, id),
        }
    }

    pub(crate) fn update_label_section(&mut self, row: &BoardLabelSection) -> Result<()> {
        match self {
            Self::Memory(glue) => board_label_section::update(glue, row),
            Self::Redb(glue) => board_label_section::update(glue, row),
        }
    }

    pub(crate) fn board_label_sections(
        &mut self,
        workspace: &str,
    ) -> Result<Vec<BoardLabelSection>> {
        match self {
            Self::Memory(glue) => board_label_section::list(glue, workspace),
            Self::Redb(glue) => board_label_section::list(glue, workspace),
        }
    }

    pub(crate) fn insert_issue_labels(&mut self, rows: &[BoardIssueLabel]) -> Result<()> {
        match self {
            Self::Memory(glue) => board_issue_label::insert(glue, rows),
            Self::Redb(glue) => board_issue_label::insert(glue, rows),
        }
    }

    pub(crate) fn issue_labels(&mut self, ids: &[String]) -> Result<Vec<BoardIssueLabel>> {
        match self {
            Self::Memory(glue) => board_issue_label::connected_rows(glue, ids),
            Self::Redb(glue) => board_issue_label::connected_rows(glue, ids),
        }
    }

    pub(crate) fn remove_issue_labels(&mut self, ids: &[String]) -> Result<()> {
        match self {
            Self::Memory(glue) => board_issue_label::remove(glue, ids),
            Self::Redb(glue) => board_issue_label::remove(glue, ids),
        }
    }

    pub(crate) fn remove_label_links(&mut self, id: &str) -> Result<()> {
        match self {
            Self::Memory(glue) => board_issue_label::remove_label(glue, id),
            Self::Redb(glue) => board_issue_label::remove_label(glue, id),
        }
    }

    pub(crate) fn insert_node_edges(&mut self, rows: &[BoardNodeEdge]) -> Result<()> {
        match self {
            Self::Memory(glue) => board_node_edge::insert(glue, rows),
            Self::Redb(glue) => board_node_edge::insert(glue, rows),
        }
    }

    pub(crate) fn node_edges(&mut self, ids: &[String]) -> Result<Vec<BoardNodeEdge>> {
        match self {
            Self::Memory(glue) => board_node_edge::connected_rows(glue, ids),
            Self::Redb(glue) => board_node_edge::connected_rows(glue, ids),
        }
    }

    pub(crate) fn remove_node_edges(&mut self, ids: &[String]) -> Result<()> {
        match self {
            Self::Memory(glue) => board_node_edge::remove(glue, ids),
            Self::Redb(glue) => board_node_edge::remove(glue, ids),
        }
    }

    pub(crate) fn delete_node_edge(&mut self, source: &str, target: &str) -> Result<()> {
        match self {
            Self::Memory(glue) => board_node_edge::delete(glue, source, target),
            Self::Redb(glue) => board_node_edge::delete(glue, source, target),
        }
    }

    pub(crate) fn transfer_schedule(&mut self, id: &str, to: &str) -> Result<()> {
        match self {
            Self::Memory(glue) => bot_schedule::transfer(glue, id, to),
            Self::Redb(glue) => bot_schedule::transfer(glue, id, to),
        }
    }

    pub(crate) fn unlink_bot_schedules(&mut self, bot: &str) -> Result<()> {
        match self {
            Self::Memory(glue) => bot_schedule::unlink_bot(glue, bot),
            Self::Redb(glue) => bot_schedule::unlink_bot(glue, bot),
        }
    }

    pub(crate) fn link_schedule(&mut self, schedule: &str, issue: Option<&str>) -> Result<()> {
        match self {
            Self::Memory(glue) => bot_schedule::link(glue, schedule, issue),
            Self::Redb(glue) => bot_schedule::link(glue, schedule, issue),
        }
    }

    pub(crate) fn clear_schedule_issue(&mut self, id: &str) -> Result<()> {
        match self {
            Self::Memory(glue) => bot_schedule::clear_issue(glue, id),
            Self::Redb(glue) => bot_schedule::clear_issue(glue, id),
        }
    }

    pub(crate) fn insert_schedule(&mut self, row: &BotSchedule) -> Result<()> {
        match self {
            Self::Memory(glue) => bot_schedule::insert(glue, row),
            Self::Redb(glue) => bot_schedule::insert(glue, row),
        }
    }

    pub(crate) fn schedule(&mut self, id: &str) -> Result<Option<BotSchedule>> {
        match self {
            Self::Memory(glue) => bot_schedule::get(glue, id),
            Self::Redb(glue) => bot_schedule::get(glue, id),
        }
    }

    pub(crate) fn schedule_neighbors(
        &mut self,
        row: &BotSchedule,
    ) -> Result<(Option<String>, Option<String>)> {
        match self {
            Self::Memory(glue) => bot_schedule::neighbors(glue, row),
            Self::Redb(glue) => bot_schedule::neighbors(glue, row),
        }
    }

    pub(crate) fn current_schedules(&mut self, bot: &str) -> Result<Vec<BotSchedule>> {
        match self {
            Self::Memory(glue) => bot_schedule::current(glue, bot),
            Self::Redb(glue) => bot_schedule::current(glue, bot),
        }
    }

    pub(crate) fn due_schedules(&mut self, now: i64) -> Result<Vec<BotSchedule>> {
        match self {
            Self::Memory(glue) => bot_schedule::due(glue, now),
            Self::Redb(glue) => bot_schedule::due(glue, now),
        }
    }

    pub(crate) fn advance_schedule(
        &mut self,
        id: &str,
        expected: i64,
        next: Option<i64>,
    ) -> Result<bool> {
        match self {
            Self::Memory(glue) => bot_schedule::advance(glue, id, expected, next),
            Self::Redb(glue) => bot_schedule::advance(glue, id, expected, next),
        }
    }

    pub(crate) fn schedule_ids(&mut self, bot: &str) -> Result<Vec<String>> {
        match self {
            Self::Memory(glue) => bot_schedule::ids(glue, bot),
            Self::Redb(glue) => bot_schedule::ids(glue, bot),
        }
    }

    pub(crate) fn remove_bot_schedules(&mut self, bot: &str) -> Result<()> {
        match self {
            Self::Memory(glue) => bot_schedule::remove_bot(glue, bot),
            Self::Redb(glue) => bot_schedule::remove_bot(glue, bot),
        }
    }

    pub(crate) fn insert_schedule_run(&mut self, row: &BotScheduleRun) -> Result<()> {
        match self {
            Self::Memory(glue) => bot_schedule_run::insert(glue, row),
            Self::Redb(glue) => bot_schedule_run::insert(glue, row),
        }
    }

    pub(crate) fn schedule_runs(
        &mut self,
        ids: &[String],
        before: Option<(i64, &str)>,
        limit: i64,
    ) -> Result<Vec<BotScheduleRun>> {
        match self {
            Self::Memory(glue) => bot_schedule_run::page(glue, ids, before, limit),
            Self::Redb(glue) => bot_schedule_run::page(glue, ids, before, limit),
        }
    }

    pub(crate) fn schedule_runs_between(
        &mut self,
        from: i64,
        to: i64,
    ) -> Result<Vec<BotScheduleRun>> {
        match self {
            Self::Memory(glue) => bot_schedule_run::between(glue, from, to),
            Self::Redb(glue) => bot_schedule_run::between(glue, from, to),
        }
    }

    pub(crate) fn remove_schedule_runs(&mut self, ids: &[String]) -> Result<()> {
        match self {
            Self::Memory(glue) => bot_schedule_run::remove(glue, ids),
            Self::Redb(glue) => bot_schedule_run::remove(glue, ids),
        }
    }

    pub(crate) fn subscribed_tasks(&mut self, bot: &str) -> Result<HashSet<String>> {
        match self {
            Self::Memory(glue) => bot_task_subscription::tasks(glue, bot),
            Self::Redb(glue) => bot_task_subscription::tasks(glue, bot),
        }
    }

    pub(crate) fn subscribed_bots(&mut self, task: &str) -> Result<HashSet<String>> {
        match self {
            Self::Memory(glue) => bot_task_subscription::bots(glue, task),
            Self::Redb(glue) => bot_task_subscription::bots(glue, task),
        }
    }

    pub(crate) fn set_task_subscription(
        &mut self,
        bot: &str,
        task: &str,
        subscribed: bool,
    ) -> Result<bool> {
        match self {
            Self::Memory(glue) => bot_task_subscription::set(glue, bot, task, subscribed),
            Self::Redb(glue) => bot_task_subscription::set(glue, bot, task, subscribed),
        }
    }

    pub(crate) fn remove_task_subscriptions(&mut self, task: &str) -> Result<()> {
        match self {
            Self::Memory(glue) => bot_task_subscription::remove_task(glue, task),
            Self::Redb(glue) => bot_task_subscription::remove_task(glue, task),
        }
    }

    pub(crate) fn remove_bot_subscriptions(&mut self, bot: &str) -> Result<()> {
        match self {
            Self::Memory(glue) => bot_task_subscription::remove_bot(glue, bot),
            Self::Redb(glue) => bot_task_subscription::remove_bot(glue, bot),
        }
    }

    pub(crate) fn insert_managed_task(&mut self, task: &ManagedTask) -> Result<()> {
        match self {
            Self::Memory(glue) => managed_task::insert(glue, task),
            Self::Redb(glue) => managed_task::insert(glue, task),
        }
    }

    pub(crate) fn managed_section(&mut self, id: &str) -> Result<Option<ManagedSection>> {
        match self {
            Self::Memory(glue) => managed_section::get(glue, id),
            Self::Redb(glue) => managed_section::get(glue, id),
        }
    }

    pub(crate) fn managed_sections(&mut self) -> Result<Vec<ManagedSection>> {
        match self {
            Self::Memory(glue) => managed_section::list(glue),
            Self::Redb(glue) => managed_section::list(glue),
        }
    }

    pub(crate) fn active_managed_tasks(&mut self) -> Result<Vec<ManagedTask>> {
        match self {
            Self::Memory(glue) => managed_task::list_all_active(glue),
            Self::Redb(glue) => managed_task::list_all_active(glue),
        }
    }

    /// The Sections that hold a Task, active or archived.
    pub(crate) fn sections_with_tasks(&mut self) -> Result<HashSet<String>> {
        match self {
            Self::Memory(glue) => managed_task::section_ids(glue),
            Self::Redb(glue) => managed_task::section_ids(glue),
        }
    }

    pub(crate) fn managed_tasks_for_provider(
        &mut self,
        provider: TaskProvider,
    ) -> Result<Vec<ManagedTask>> {
        match self {
            Self::Memory(glue) => managed_task::list_for_provider(glue, provider),
            Self::Redb(glue) => managed_task::list_for_provider(glue, provider),
        }
    }

    pub(crate) fn managed_worktrees(&mut self) -> Result<Vec<ManagedWorktree>> {
        match self {
            Self::Memory(glue) => managed_worktree::list(glue),
            Self::Redb(glue) => managed_worktree::list(glue),
        }
    }

    pub(crate) fn find_task(&mut self, task_id: &str) -> Result<Option<ManagedTask>> {
        match self {
            Self::Memory(glue) => managed_task::find(glue, task_id),
            Self::Redb(glue) => managed_task::find(glue, task_id),
        }
    }

    pub(crate) fn managed_task(&mut self, task_id: &str) -> Result<Option<ManagedTask>> {
        match self {
            Self::Memory(glue) => managed_task::get(glue, task_id),
            Self::Redb(glue) => managed_task::get(glue, task_id),
        }
    }

    pub(crate) fn archived_managed_task(&mut self, task_id: &str) -> Result<Option<ManagedTask>> {
        match self {
            Self::Memory(glue) => managed_task::get_archived(glue, task_id),
            Self::Redb(glue) => managed_task::get_archived(glue, task_id),
        }
    }

    pub(crate) fn upsert_managed_section(&mut self, section: &ManagedSection) -> Result<()> {
        match self {
            Self::Memory(glue) => managed_section::upsert(glue, section),
            Self::Redb(glue) => managed_section::upsert(glue, section),
        }
    }

    pub(crate) fn insert_managed_section_at_top(
        &mut self,
        section_id: &str,
        logical_path: &str,
    ) -> Result<ManagedSection> {
        match self {
            Self::Memory(glue) => managed_section::insert_at_top(glue, section_id, logical_path),
            Self::Redb(glue) => managed_section::insert_at_top(glue, section_id, logical_path),
        }
    }

    pub(crate) fn move_managed_section_before(
        &mut self,
        section_id: &str,
        before_section_id: Option<&str>,
    ) -> Result<bool> {
        match self {
            Self::Memory(glue) => managed_section::move_before(glue, section_id, before_section_id),
            Self::Redb(glue) => managed_section::move_before(glue, section_id, before_section_id),
        }
    }

    pub(crate) fn update_managed_section_composer_settings(
        &mut self,
        section_id: &str,
        provider: TaskProvider,
        settings: &ComposerSettings,
    ) -> Result<Option<ManagedSection>> {
        match self {
            Self::Memory(glue) => {
                managed_section::update_composer_settings(glue, section_id, provider, settings)
            }
            Self::Redb(glue) => {
                managed_section::update_composer_settings(glue, section_id, provider, settings)
            }
        }
    }

    pub(crate) fn claim_managed_task_at_top(
        &mut self,
        task: ManagedTask,
        display_name: &str,
        section_id: &str,
        now_ms: u64,
    ) -> Result<ManagedTask> {
        match self {
            Self::Memory(glue) => {
                managed_task::claim_at_top(glue, task, display_name, section_id, now_ms)
            }
            Self::Redb(glue) => {
                managed_task::claim_at_top(glue, task, display_name, section_id, now_ms)
            }
        }
    }

    pub(crate) fn place_managed_task_at_top(
        &mut self,
        task_id: &str,
        section_id: &str,
    ) -> Result<Option<ManagedTask>> {
        match self {
            Self::Memory(glue) => managed_task::place_at_top(glue, task_id, section_id),
            Self::Redb(glue) => managed_task::place_at_top(glue, task_id, section_id),
        }
    }

    pub(crate) fn restore_managed_task_at_top(
        &mut self,
        task_id: &str,
        section_id: &str,
    ) -> Result<Option<ManagedTask>> {
        match self {
            Self::Memory(glue) => managed_task::restore_at_top(glue, task_id, section_id),
            Self::Redb(glue) => managed_task::restore_at_top(glue, task_id, section_id),
        }
    }

    pub(crate) fn archive_managed_task(
        &mut self,
        task_id: &str,
        archived_at_ms: u64,
    ) -> Result<Option<ManagedTask>> {
        match self {
            Self::Memory(glue) => managed_task::archive(glue, task_id, archived_at_ms),
            Self::Redb(glue) => managed_task::archive(glue, task_id, archived_at_ms),
        }
    }

    pub(crate) fn delete_active_managed_task(&mut self, task_id: &str) -> Result<bool> {
        match self {
            Self::Memory(glue) => managed_task::delete(glue, task_id),
            Self::Redb(glue) => managed_task::delete(glue, task_id),
        }
    }

    pub(crate) fn move_managed_task_before(
        &mut self,
        task_id: &str,
        before_task_id: Option<&str>,
    ) -> Result<bool> {
        match self {
            Self::Memory(glue) => managed_task::move_before(glue, task_id, before_task_id),
            Self::Redb(glue) => managed_task::move_before(glue, task_id, before_task_id),
        }
    }

    pub(crate) fn pin_managed_task(&mut self, task_id: &str) -> Result<bool> {
        match self {
            Self::Memory(glue) => managed_task::pin(glue, task_id),
            Self::Redb(glue) => managed_task::pin(glue, task_id),
        }
    }

    pub(crate) fn unpin_managed_task(&mut self, task_id: &str) -> Result<bool> {
        match self {
            Self::Memory(glue) => managed_task::unpin(glue, task_id),
            Self::Redb(glue) => managed_task::unpin(glue, task_id),
        }
    }

    pub(crate) fn update_managed_task_composer_settings(
        &mut self,
        task_id: &str,
        settings: &ComposerSettings,
    ) -> Result<Option<ManagedTask>> {
        match self {
            Self::Memory(glue) => managed_task::update_composer_settings(glue, task_id, settings),
            Self::Redb(glue) => managed_task::update_composer_settings(glue, task_id, settings),
        }
    }

    pub(crate) fn delete_archived_managed_task(&mut self, task_id: &str) -> Result<bool> {
        match self {
            Self::Memory(glue) => managed_task::delete_archived(glue, task_id),
            Self::Redb(glue) => managed_task::delete_archived(glue, task_id),
        }
    }

    pub(crate) fn delete_managed_worktree(&mut self, worktree_id: &str) -> Result<bool> {
        match self {
            Self::Memory(glue) => managed_worktree::delete(glue, worktree_id),
            Self::Redb(glue) => managed_worktree::delete(glue, worktree_id),
        }
    }

    pub(crate) fn transition_managed_worktree(
        &mut self,
        worktree_id: &str,
        expected: ManagedWorktreeState,
        next: ManagedWorktreeState,
        next_anchor: Option<CheckoutAnchor>,
        updated_at_ms: u64,
    ) -> Result<ManagedWorktree> {
        match self {
            Self::Memory(glue) => managed_worktree::transition(
                glue,
                worktree_id,
                expected,
                next,
                next_anchor,
                updated_at_ms,
            ),
            Self::Redb(glue) => managed_worktree::transition(
                glue,
                worktree_id,
                expected,
                next,
                next_anchor,
                updated_at_ms,
            ),
        }
    }

    pub(crate) fn reconnect_managed_worktree(
        &mut self,
        expected: &ManagedWorktree,
        common_dir: &str,
    ) -> Result<()> {
        match self {
            Self::Memory(glue) => managed_worktree::reconnect(glue, expected, common_dir),
            Self::Redb(glue) => managed_worktree::reconnect(glue, expected, common_dir),
        }
    }

    pub(crate) fn transfer_worktree_owner(
        &mut self,
        expected: &ManagedWorktree,
        target: &str,
        now_ms: u64,
    ) -> Result<()> {
        match self {
            Self::Memory(glue) => managed_worktree::transfer_owner(glue, expected, target, now_ms),
            Self::Redb(glue) => managed_worktree::transfer_owner(glue, expected, target, now_ms),
        }
    }

    pub(crate) fn reconnect_managed_task(
        &mut self,
        expected: &ManagedTask,
        cwd: &str,
    ) -> Result<()> {
        let bot = self.is_bot(&expected.task_id)?;
        match self {
            Self::Memory(glue) => managed_task::reconnect_cwd(glue, expected, cwd, bot),
            Self::Redb(glue) => managed_task::reconnect_cwd(glue, expected, cwd, bot),
        }
    }

    pub(crate) fn note_directories(&mut self) -> Result<Vec<NoteDirectory>> {
        match self {
            Self::Memory(glue) => note_directory::list(glue),
            Self::Redb(glue) => note_directory::list(glue),
        }
    }

    pub(crate) fn note_directory(&mut self, directory_id: &str) -> Result<Option<NoteDirectory>> {
        match self {
            Self::Memory(glue) => note_directory::get(glue, directory_id),
            Self::Redb(glue) => note_directory::get(glue, directory_id),
        }
    }

    pub(crate) fn insert_note_directory(&mut self, directory: &NoteDirectory) -> Result<()> {
        match self {
            Self::Memory(glue) => note_directory::insert(glue, directory),
            Self::Redb(glue) => note_directory::insert(glue, directory),
        }
    }

    pub(crate) fn rename_note_directory(
        &mut self,
        directory_id: &str,
        name: &str,
        now_ms: u64,
    ) -> Result<bool> {
        match self {
            Self::Memory(glue) => note_directory::rename(glue, directory_id, name, now_ms),
            Self::Redb(glue) => note_directory::rename(glue, directory_id, name, now_ms),
        }
    }

    pub(crate) fn move_note_directory(
        &mut self,
        directory_id: &str,
        parent_directory_id: Option<&str>,
        now_ms: u64,
    ) -> Result<bool> {
        match self {
            Self::Memory(glue) => {
                note_directory::move_to(glue, directory_id, parent_directory_id, now_ms)
            }
            Self::Redb(glue) => {
                note_directory::move_to(glue, directory_id, parent_directory_id, now_ms)
            }
        }
    }

    pub(crate) fn delete_note_directory(&mut self, directory_id: &str) -> Result<bool> {
        match self {
            Self::Memory(glue) => note_directory::delete(glue, directory_id),
            Self::Redb(glue) => note_directory::delete(glue, directory_id),
        }
    }

    pub(crate) fn note_directory_has_child_directories(
        &mut self,
        directory_id: &str,
    ) -> Result<bool> {
        match self {
            Self::Memory(glue) => note_directory::has_child_directories(glue, directory_id),
            Self::Redb(glue) => note_directory::has_child_directories(glue, directory_id),
        }
    }

    pub(crate) fn note_summaries(&mut self) -> Result<Vec<NoteSummary>> {
        match self {
            Self::Memory(glue) => note::list_summaries(glue),
            Self::Redb(glue) => note::list_summaries(glue),
        }
    }

    pub(crate) fn note(&mut self, note_id: &str) -> Result<Option<Note>> {
        match self {
            Self::Memory(glue) => note::get(glue, note_id),
            Self::Redb(glue) => note::get(glue, note_id),
        }
    }

    pub(crate) fn insert_note(&mut self, note: &Note) -> Result<()> {
        match self {
            Self::Memory(glue) => note::insert(glue, note),
            Self::Redb(glue) => note::insert(glue, note),
        }
    }

    pub(crate) fn update_note_content(
        &mut self,
        note_id: &str,
        content: &str,
        expected_content_version: i64,
        task_id: &str,
        now_ms: u64,
    ) -> Result<NoteContentUpdate> {
        match self {
            Self::Memory(glue) => note::update_content(
                glue,
                note_id,
                content,
                expected_content_version,
                task_id,
                now_ms,
            ),
            Self::Redb(glue) => note::update_content(
                glue,
                note_id,
                content,
                expected_content_version,
                task_id,
                now_ms,
            ),
        }
    }

    pub(crate) fn note_version_origin(
        &mut self,
        note_id: &str,
    ) -> Result<Option<NoteVersionOrigin>> {
        match self {
            Self::Memory(glue) => note::version_origin(glue, note_id),
            Self::Redb(glue) => note::version_origin(glue, note_id),
        }
    }

    pub(crate) fn insert_note_change(&mut self, change: &NoteContentChange) -> Result<()> {
        match self {
            Self::Memory(glue) => note_content_change::insert(glue, change),
            Self::Redb(glue) => note_content_change::insert(glue, change),
        }
    }

    pub(crate) fn note_change_summaries(
        &mut self,
        note_id: &str,
    ) -> Result<Vec<NoteChangeSummary>> {
        match self {
            Self::Memory(glue) => note_content_change::list(glue, note_id),
            Self::Redb(glue) => note_content_change::list(glue, note_id),
        }
    }

    pub(crate) fn note_change(
        &mut self,
        note_id: &str,
        version: i64,
    ) -> Result<Option<NoteContentChange>> {
        match self {
            Self::Memory(glue) => note_content_change::get(glue, note_id, version),
            Self::Redb(glue) => note_content_change::get(glue, note_id, version),
        }
    }

    pub(crate) fn delete_note_changes(&mut self, note_id: &str) -> Result<()> {
        match self {
            Self::Memory(glue) => note_content_change::delete_for_note(glue, note_id),
            Self::Redb(glue) => note_content_change::delete_for_note(glue, note_id),
        }
    }

    pub(crate) fn rename_note(
        &mut self,
        note_id: &str,
        name: &str,
        task_id: &str,
        now_ms: u64,
    ) -> Result<bool> {
        match self {
            Self::Memory(glue) => note::rename(glue, note_id, name, task_id, now_ms),
            Self::Redb(glue) => note::rename(glue, note_id, name, task_id, now_ms),
        }
    }

    pub(crate) fn move_note(
        &mut self,
        note_id: &str,
        directory_id: Option<&str>,
        task_id: &str,
        now_ms: u64,
    ) -> Result<bool> {
        match self {
            Self::Memory(glue) => note::move_to(glue, note_id, directory_id, task_id, now_ms),
            Self::Redb(glue) => note::move_to(glue, note_id, directory_id, task_id, now_ms),
        }
    }

    pub(crate) fn note_directory_has_notes(&mut self, directory_id: &str) -> Result<bool> {
        match self {
            Self::Memory(glue) => note::any_in_directory(glue, directory_id),
            Self::Redb(glue) => note::any_in_directory(glue, directory_id),
        }
    }

    pub(crate) fn delete_note(&mut self, note_id: &str) -> Result<bool> {
        match self {
            Self::Memory(glue) => note::delete(glue, note_id),
            Self::Redb(glue) => note::delete(glue, note_id),
        }
    }
}

impl TaskStore {
    pub(crate) fn memory() -> Result<Self> {
        let mut glue = Glue::new(MemoryStorage::default());
        migration::initialize_memory(&mut glue)?;
        Ok(Self::Memory(Arc::new(Mutex::new(glue))))
    }

    pub(crate) fn redb(path: impl AsRef<Path>) -> Result<Self> {
        let path = path.as_ref();
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let storage = RedbStorage::new(path)?;
        let mut glue = Glue::new(storage);
        migration::initialize_redb(&mut glue, path)?;
        Ok(Self::Redb(Arc::new(Mutex::new(glue))))
    }

    #[cfg(test)]
    pub(crate) fn claim(&self, task: ManagedTask, now_ms: u64) -> Result<ManagedTask> {
        match self {
            Self::Memory(glue) => managed_task::claim(&mut *lock_glue(glue)?, task, now_ms),
            Self::Redb(glue) => managed_task::claim(&mut *lock_glue(glue)?, task, now_ms),
        }
    }

    pub(crate) fn update_display_name(
        &self,
        task_id: &str,
        display_name: &str,
    ) -> Result<Option<ManagedTask>> {
        match self {
            Self::Memory(glue) => {
                managed_task::update_display_name(&mut *lock_glue(glue)?, task_id, display_name)
            }
            Self::Redb(glue) => {
                managed_task::update_display_name(&mut *lock_glue(glue)?, task_id, display_name)
            }
        }
    }

    pub(crate) fn read<T>(
        &self,
        operation: impl FnOnce(&mut TaskStoreTables<'_>) -> Result<T>,
    ) -> Result<T> {
        match self {
            Self::Memory(glue) => {
                let mut glue = lock_glue(glue)?;
                operation(&mut TaskStoreTables::Memory(&mut glue))
            }
            Self::Redb(glue) => {
                let mut glue = lock_glue(glue)?;
                operation(&mut TaskStoreTables::Redb(&mut glue))
            }
        }
    }

    pub(crate) fn transaction<T>(
        &self,
        operation: impl FnOnce(&mut TaskStoreTables<'_>) -> Result<T>,
    ) -> Result<T> {
        match self {
            Self::Memory(glue) => {
                let mut glue = lock_glue(glue)?;
                let previous = glue.storage.clone();
                match operation(&mut TaskStoreTables::Memory(&mut glue)) {
                    Ok(value) => Ok(value),
                    Err(error) => {
                        glue.storage = previous;
                        Err(error)
                    }
                }
            }
            Self::Redb(glue) => {
                let mut glue = lock_glue(glue)?;
                begin().execute(&mut *glue)?;
                let result = operation(&mut TaskStoreTables::Redb(&mut glue));
                match result {
                    Ok(value) => match commit().execute(&mut *glue) {
                        Ok(_) => Ok(value),
                        Err(error) => {
                            let _ = rollback().execute(&mut *glue);
                            Err(error.into())
                        }
                    },
                    Err(error) => {
                        let _ = rollback().execute(&mut *glue);
                        Err(error)
                    }
                }
            }
        }
    }

    pub(crate) fn get(&self, task_id: &str) -> Result<Option<ManagedTask>> {
        match self {
            Self::Memory(glue) => managed_task::get(&mut *lock_glue(glue)?, task_id),
            Self::Redb(glue) => managed_task::get(&mut *lock_glue(glue)?, task_id),
        }
    }

    #[cfg(test)]
    pub(crate) fn get_archived(&self, task_id: &str) -> Result<Option<ManagedTask>> {
        match self {
            Self::Memory(glue) => managed_task::get_archived(&mut *lock_glue(glue)?, task_id),
            Self::Redb(glue) => managed_task::get_archived(&mut *lock_glue(glue)?, task_id),
        }
    }

    pub(crate) fn find(&self, task_id: &str) -> Result<Option<ManagedTask>> {
        self.read(|tables| tables.find_task(task_id))
    }

    #[cfg(test)]
    pub(crate) fn list(
        &self,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<(Vec<ManagedTask>, Option<String>)> {
        match self {
            Self::Memory(glue) => managed_task::list(&mut *lock_glue(glue)?, cursor, limit),
            Self::Redb(glue) => managed_task::list(&mut *lock_glue(glue)?, cursor, limit),
        }
    }

    pub(crate) fn list_archived(
        &self,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<(Vec<ManagedTask>, Option<String>)> {
        match self {
            Self::Memory(glue) => {
                managed_task::list_archived(&mut *lock_glue(glue)?, cursor, limit)
            }
            Self::Redb(glue) => managed_task::list_archived(&mut *lock_glue(glue)?, cursor, limit),
        }
    }

    #[cfg(test)]
    pub(crate) fn archive(
        &self,
        task_id: &str,
        archived_at_ms: u64,
    ) -> Result<Option<ManagedTask>> {
        self.transaction(|tables| tables.archive_managed_task(task_id, archived_at_ms))
    }

    #[cfg(test)]
    pub(crate) fn restore(&self, task_id: &str) -> Result<Option<ManagedTask>> {
        match self {
            Self::Memory(glue) => managed_task::restore(&mut *lock_glue(glue)?, task_id),
            Self::Redb(glue) => managed_task::restore(&mut *lock_glue(glue)?, task_id),
        }
    }

    pub(crate) fn update_observed_recency(
        &self,
        task_id: &str,
        activity_ms: u64,
    ) -> Result<Option<ManagedTask>> {
        match self {
            Self::Memory(glue) => {
                managed_task::update_observed_recency(&mut *lock_glue(glue)?, task_id, activity_ms)
            }
            Self::Redb(glue) => {
                managed_task::update_observed_recency(&mut *lock_glue(glue)?, task_id, activity_ms)
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn update_archived_observed_recency(
        &self,
        task_id: &str,
        activity_ms: u64,
    ) -> Result<Option<ManagedTask>> {
        match self {
            Self::Memory(glue) => managed_task::update_archived_observed_recency(
                &mut *lock_glue(glue)?,
                task_id,
                activity_ms,
            ),
            Self::Redb(glue) => managed_task::update_archived_observed_recency(
                &mut *lock_glue(glue)?,
                task_id,
                activity_ms,
            ),
        }
    }

    #[cfg(test)]
    pub(crate) fn update_completed_at(
        &self,
        task_id: &str,
        completed_at_ms: u64,
    ) -> Result<Option<ManagedTask>> {
        match self {
            Self::Memory(glue) => {
                managed_task::update_completed_at(&mut *lock_glue(glue)?, task_id, completed_at_ms)
            }
            Self::Redb(glue) => {
                managed_task::update_completed_at(&mut *lock_glue(glue)?, task_id, completed_at_ms)
            }
        }
    }

    pub(crate) fn record_completed_turn(
        &self,
        task_id: &str,
        completed_at_ms: u64,
        acknowledged: bool,
    ) -> Result<Option<ManagedTask>> {
        match self {
            Self::Memory(glue) => managed_task::record_completed_turn(
                &mut *lock_glue(glue)?,
                task_id,
                completed_at_ms,
                acknowledged,
            ),
            Self::Redb(glue) => managed_task::record_completed_turn(
                &mut *lock_glue(glue)?,
                task_id,
                completed_at_ms,
                acknowledged,
            ),
        }
    }

    pub(crate) fn mark_seen(
        &self,
        task_id: &str,
        canonical_activity_ms: u64,
        completed_at_ms: Option<u64>,
        opened_at_ms: u64,
    ) -> Result<Option<ManagedTask>> {
        match self {
            Self::Memory(glue) => managed_task::mark_seen(
                &mut *lock_glue(glue)?,
                task_id,
                canonical_activity_ms,
                completed_at_ms,
                opened_at_ms,
            ),
            Self::Redb(glue) => managed_task::mark_seen(
                &mut *lock_glue(glue)?,
                task_id,
                canonical_activity_ms,
                completed_at_ms,
                opened_at_ms,
            ),
        }
    }

    /// The person's latest prompts to this Task, oldest first.
    pub(crate) fn recent_prompts(&self, task_id: &str) -> Result<Vec<RecentPrompt>> {
        match self {
            Self::Memory(glue) => managed_task::recent_prompts(&mut *lock_glue(glue)?, task_id),
            Self::Redb(glue) => managed_task::recent_prompts(&mut *lock_glue(glue)?, task_id),
        }
    }

    /// Keeps a prompt the Task's agent took, dropping the oldest past the
    /// limit. `false` when there is no such active Task.
    pub(crate) fn record_prompt(&self, task_id: &str, prompt: RecentPrompt) -> Result<bool> {
        match self {
            Self::Memory(glue) => {
                managed_task::record_prompt(&mut *lock_glue(glue)?, task_id, prompt)
            }
            Self::Redb(glue) => {
                managed_task::record_prompt(&mut *lock_glue(glue)?, task_id, prompt)
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn update_composer_settings(
        &self,
        task_id: &str,
        settings: &ComposerSettings,
    ) -> Result<Option<ManagedTask>> {
        match self {
            Self::Memory(glue) => {
                managed_task::update_composer_settings(&mut *lock_glue(glue)?, task_id, settings)
            }
            Self::Redb(glue) => {
                managed_task::update_composer_settings(&mut *lock_glue(glue)?, task_id, settings)
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn delete(&self, task_id: &str) -> Result<bool> {
        match self {
            Self::Memory(glue) => managed_task::delete(&mut *lock_glue(glue)?, task_id),
            Self::Redb(glue) => managed_task::delete(&mut *lock_glue(glue)?, task_id),
        }
    }

    #[cfg(test)]
    pub(crate) fn delete_archived(&self, task_id: &str) -> Result<bool> {
        match self {
            Self::Memory(glue) => managed_task::delete_archived(&mut *lock_glue(glue)?, task_id),
            Self::Redb(glue) => managed_task::delete_archived(&mut *lock_glue(glue)?, task_id),
        }
    }

    pub(crate) fn create_worktree(&self, worktree: ManagedWorktree) -> Result<ManagedWorktree> {
        match self {
            Self::Memory(glue) => managed_worktree::create(&mut *lock_glue(glue)?, worktree),
            Self::Redb(glue) => managed_worktree::create(&mut *lock_glue(glue)?, worktree),
        }
    }

    pub(crate) fn worktree(&self, worktree_id: &str) -> Result<Option<ManagedWorktree>> {
        match self {
            Self::Memory(glue) => managed_worktree::get(&mut *lock_glue(glue)?, worktree_id),
            Self::Redb(glue) => managed_worktree::get(&mut *lock_glue(glue)?, worktree_id),
        }
    }

    pub(crate) fn worktree_for_task(&self, task_id: &str) -> Result<Option<ManagedWorktree>> {
        match self {
            Self::Memory(glue) => managed_worktree::get_for_task(&mut *lock_glue(glue)?, task_id),
            Self::Redb(glue) => managed_worktree::get_for_task(&mut *lock_glue(glue)?, task_id),
        }
    }

    pub(crate) fn managed_worktrees(&self) -> Result<Vec<ManagedWorktree>> {
        match self {
            Self::Memory(glue) => managed_worktree::list(&mut *lock_glue(glue)?),
            Self::Redb(glue) => managed_worktree::list(&mut *lock_glue(glue)?),
        }
    }

    pub(crate) fn transition_worktree(
        &self,
        worktree_id: &str,
        expected: ManagedWorktreeState,
        next: ManagedWorktreeState,
        next_anchor: Option<CheckoutAnchor>,
        updated_at_ms: u64,
    ) -> Result<ManagedWorktree> {
        self.transaction(|tables| {
            tables.transition_managed_worktree(
                worktree_id,
                expected,
                next,
                next_anchor,
                updated_at_ms,
            )
        })
    }

    pub(crate) fn delete_worktree(&self, worktree_id: &str) -> Result<bool> {
        match self {
            Self::Memory(glue) => managed_worktree::delete(&mut *lock_glue(glue)?, worktree_id),
            Self::Redb(glue) => managed_worktree::delete(&mut *lock_glue(glue)?, worktree_id),
        }
    }

    pub(crate) fn push_installation(&self, client_id: &str) -> Result<Option<PushInstallation>> {
        match self {
            Self::Memory(glue) => push_installation::get(&mut *lock_glue(glue)?, client_id),
            Self::Redb(glue) => push_installation::get(&mut *lock_glue(glue)?, client_id),
        }
    }

    pub(crate) fn active_push_installations(&self) -> Result<Vec<PushInstallation>> {
        match self {
            Self::Memory(glue) => push_installation::list_active(&mut *lock_glue(glue)?),
            Self::Redb(glue) => push_installation::list_active(&mut *lock_glue(glue)?),
        }
    }

    pub(crate) fn push_installation_summaries(&self) -> Result<Vec<PushInstallationSummary>> {
        match self {
            Self::Memory(glue) => push_installation::list_summaries(&mut *lock_glue(glue)?),
            Self::Redb(glue) => push_installation::list_summaries(&mut *lock_glue(glue)?),
        }
    }

    pub(crate) fn upsert_push_installation(
        &self,
        input: PushSubscriptionInput,
        now_ms: u64,
    ) -> Result<PushInstallation> {
        match self {
            Self::Memory(glue) => push_installation::upsert(&mut *lock_glue(glue)?, input, now_ms),
            Self::Redb(glue) => {
                push_installation::upsert_transactional(&mut *lock_glue(glue)?, input, now_ms)
            }
        }
    }

    pub(crate) fn revoke_push_installation(&self, client_id: &str, now_ms: u64) -> Result<()> {
        match self {
            Self::Memory(glue) => {
                push_installation::revoke(&mut *lock_glue(glue)?, client_id, now_ms)
            }
            Self::Redb(glue) => {
                push_installation::revoke_transactional(&mut *lock_glue(glue)?, client_id, now_ms)
            }
        }
    }

    pub(crate) fn delete_invalid_push_installation(
        &self,
        client_id: &str,
        endpoint: &str,
    ) -> Result<bool> {
        match self {
            Self::Memory(glue) => push_installation::delete_if_endpoint_matches(
                &mut *lock_glue(glue)?,
                client_id,
                endpoint,
            ),
            Self::Redb(glue) => push_installation::delete_if_endpoint_matches(
                &mut *lock_glue(glue)?,
                client_id,
                endpoint,
            ),
        }
    }

    pub(crate) fn load_or_create_vapid_private_key(
        &self,
        generated_private_key: &str,
        now_ms: u64,
    ) -> Result<String> {
        match self {
            Self::Memory(glue) => push_vapid_key::load_or_create(
                &mut *lock_glue(glue)?,
                generated_private_key,
                now_ms,
            ),
            Self::Redb(glue) => push_vapid_key::load_or_create(
                &mut *lock_glue(glue)?,
                generated_private_key,
                now_ms,
            ),
        }
    }
}

/// Allocate one position in a sorted list with the moving item already removed.
/// Rewrite only this list, and only when the adjacent positions have no gap.
fn ordered_positions(
    rows: Vec<(&str, i64)>,
    id: &str,
    before: Option<&str>,
    mut update: impl FnMut(&str, i64) -> Result<()>,
) -> Result<i64> {
    let index = match before {
        None => rows.len(),
        Some(anchor) => rows.iter().position(|(k, _)| *k == anchor).ok_or(
            TaskStoreError::TaskReorderConflict("anchor not in this list"),
        )?,
    };

    let prev = index.checked_sub(1).map(|i| rows[i].1);
    let next = rows.get(index).map(|r| r.1);
    if let Some(pos) = managed_section::sparse_position_between(prev, next) {
        return Ok(pos);
    }

    let rank = |i: usize| {
        i64::try_from(i)
            .ok()
            .and_then(|v| v.checked_mul(1024))
            .ok_or(TaskStoreError::InvalidRow("position"))
    };

    for (i, (key, old)) in rows.into_iter().enumerate() {
        let pos = rank(i + usize::from(i >= index))?;
        if old != pos && key != id {
            update(key, pos)?;
        }
    }

    rank(index)
}

fn lock_glue<T>(glue: &Arc<Mutex<T>>) -> Result<MutexGuard<'_, T>> {
    glue.lock().map_err(|_| TaskStoreError::Poisoned)
}

#[cfg(test)]
mod tests {
    use gluesql::core::query_builder::table;

    use super::*;

    #[test]
    fn owner_transfer_is_atomic_and_survives_redb_restart_without_changing_the_checkout() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("handoff.redb");
        for store in [
            TaskStore::memory().unwrap(),
            TaskStore::redb(&path).unwrap(),
        ] {
            let mut expected = worktree("same", "source");
            expected.state = ManagedWorktreeState::Ready;
            expected.checkout_anchor = None;
            store.create_worktree(expected.clone()).unwrap();

            let failed = store.transaction(|tables| {
                tables.transfer_worktree_owner(&expected, "target", 200)?;
                Err::<(), _>(TaskStoreError::InvalidRow("injected_after_transfer"))
            });
            assert!(failed.is_err());
            assert_eq!(
                store.worktree_for_task("source").unwrap(),
                Some(expected.clone())
            );

            store
                .transaction(|tables| tables.transfer_worktree_owner(&expected, "target", 200))
                .unwrap();
            let mut transferred = expected.clone();
            transferred.task_id = Some("target".into());
            transferred.updated_at_ms = 200;
            assert_eq!(store.worktree_for_task("source").unwrap(), None);
            assert_eq!(
                store.worktree_for_task("target").unwrap(),
                Some(transferred)
            );

            assert!(
                store
                    .transaction(|tables| tables.transfer_worktree_owner(
                        &expected,
                        "duplicate",
                        300
                    ))
                    .is_err()
            );
        }

        let reopened = TaskStore::redb(&path).unwrap();
        assert_eq!(
            reopened
                .worktree_for_task("target")
                .unwrap()
                .unwrap()
                .worktree_id,
            "same"
        );
        assert!(reopened.worktree_for_task("source").unwrap().is_none());
    }

    #[test]
    fn recent_prompts_survive_a_redb_restart() {
        let temp = tempfile::tempdir().unwrap();
        let database = temp.path().join("tasks.redb");
        let prompt = RecentPrompt {
            turn_id: "turn-1".to_string(),
            prompt: "워드 고치는 건 그냥 승인해".to_string(),
        };
        {
            let store = TaskStore::redb(&database).unwrap();
            store
                .claim(
                    ManagedTask::new(
                        "task",
                        RunBy::Grok {
                            cwd: "/repo".into(),
                        },
                        Some(1),
                        None,
                        None,
                    ),
                    1,
                )
                .unwrap();
            assert!(store.record_prompt("task", prompt.clone()).unwrap());
        }

        let reopened = TaskStore::redb(&database).unwrap();
        assert_eq!(reopened.recent_prompts("task").unwrap(), vec![prompt]);
    }

    #[test]
    fn reconnect_task_success_survives_a_later_failure_and_redb_restart() {
        let temp = tempfile::tempdir().unwrap();
        let database = temp.path().join("tasks.redb");
        let store = TaskStore::redb(&database).unwrap();
        let mut originals = Vec::new();
        for (id, run_by, archived) in [
            (
                "active",
                RunBy::Claude {
                    cwd: "/old/sub".into(),
                    config_dir: None,
                },
                false,
            ),
            ("archived", RunBy::Grok { cwd: "/old".into() }, true),
        ] {
            let task = store
                .claim(ManagedTask::new(id, run_by, Some(1), None, None), 1)
                .unwrap();
            originals.push(if archived {
                store.archive(id, 2).unwrap().unwrap()
            } else {
                task
            });
        }

        store
            .transaction(|tables| tables.reconnect_managed_task(&originals[0], "/new/sub"))
            .unwrap();

        let mut stale = originals[1].clone();
        stale.display_name = "Changed elsewhere".into();
        assert!(
            store
                .transaction(|tables| {
                    tables.reconnect_managed_task(&originals[1], "/new")?;
                    tables.reconnect_managed_task(&stale, "/wrong")
                })
                .is_err()
        );
        assert_eq!(
            store.get_archived("archived").unwrap(),
            Some(originals[1].clone())
        );

        store
            .transaction(|tables| tables.reconnect_managed_task(&originals[1], "/new"))
            .unwrap();

        let mut unavailable = worktree("unavailable", "archived");
        unavailable.state = ManagedWorktreeState::Removing;
        unavailable.checkout_anchor = None;
        store.create_worktree(unavailable).unwrap();
        store
            .transition_worktree(
                "unavailable",
                ManagedWorktreeState::Removing,
                ManagedWorktreeState::Archived,
                None,
                5,
            )
            .unwrap();
        drop(store);

        let reopened = TaskStore::redb(&database).unwrap();
        originals[0].run_by = RunBy::Claude {
            cwd: "/new/sub".into(),
            config_dir: None,
        };
        originals[1].run_by = RunBy::Grok { cwd: "/new".into() };
        assert_eq!(reopened.get("active").unwrap(), Some(originals[0].clone()));
        assert_eq!(
            reopened.get_archived("archived").unwrap(),
            Some(originals[1].clone())
        );
        let record = reopened.worktree("unavailable").unwrap().unwrap();
        assert_eq!(record.state, ManagedWorktreeState::Archived);
        assert_eq!(record.checkout_anchor, None);
        assert!(
            reopened
                .transition_worktree(
                    "unavailable",
                    ManagedWorktreeState::Archived,
                    ManagedWorktreeState::Restoring,
                    None,
                    6
                )
                .is_err()
        );
    }

    #[test]
    fn reconnect_paths_roll_back_together_and_survive_redb_restart() {
        let temp = tempfile::tempdir().unwrap();
        let database = temp.path().join("tasks.redb");
        let store = TaskStore::redb(&database).unwrap();
        let section = ManagedSection {
            section_id: "section".into(),
            logical_path: "old".into(),
            position: 4096,
            last_composer_settings: None,
        };
        store
            .transaction(|tables| tables.upsert_managed_section(&section))
            .unwrap();
        let mut one = worktree("one", "thread-one");
        one.state = ManagedWorktreeState::Ready;
        one.checkout_anchor = None;
        let mut two = worktree("two", "thread-two");
        two.state = ManagedWorktreeState::Archived;
        two.repository_git_dir = one.repository_git_dir.clone();
        store.create_worktree(one.clone()).unwrap();
        store.create_worktree(two.clone()).unwrap();
        let mut stale = two.clone();
        stale.updated_at_ms += 1;

        let result = store.transaction(|tables| {
            tables.reconnect_managed_worktree(&one, "/new/.git")?;
            let mut moved = section.clone();
            moved.logical_path = "new".into();
            tables.upsert_managed_section(&moved)?;
            tables.reconnect_managed_worktree(&stale, "/new/.git")
        });
        assert!(result.is_err());
        assert_eq!(store.worktree("one").unwrap(), Some(one.clone()));
        assert_eq!(
            store
                .read(|tables| tables.managed_sections())
                .unwrap()
                .as_slice(),
            std::slice::from_ref(&section)
        );

        store
            .transaction(|tables| {
                tables.reconnect_managed_worktree(&one, "/new/.git")?;
                tables.reconnect_managed_worktree(&two, "/new/.git")?;
                let mut moved = section.clone();
                moved.logical_path = "new".into();
                tables.upsert_managed_section(&moved)
            })
            .unwrap();

        drop(store);
        let reopened = TaskStore::redb(&database).unwrap();
        let mut expected = one;
        expected.repository_git_dir = "/new/.git".into();
        assert_eq!(reopened.worktree("one").unwrap(), Some(expected));
        let mut expected = two;
        expected.repository_git_dir = "/new/.git".into();
        assert_eq!(reopened.worktree("two").unwrap(), Some(expected));
        let mut moved = section;
        moved.logical_path = "new".into();
        assert_eq!(
            reopened.read(|tables| tables.managed_sections()).unwrap(),
            [moved]
        );
    }

    fn task(id: &str) -> ManagedTask {
        ManagedTask::new(id, RunBy::Codex, Some(20), None, None)
    }

    fn worktree(id: &str, task_id: &str) -> ManagedWorktree {
        ManagedWorktree {
            worktree_id: id.to_string(),
            task_id: Some(task_id.to_string()),
            repository_git_dir: format!("/repositories/{id}/.git"),
            worktree_path: format!("/managed/{id}"),
            state: ManagedWorktreeState::IsolatingClean,
            checkout_anchor: Some(CheckoutAnchor {
                branch_name: format!("caffold/{id}"),
                head_sha: "abc123".to_string(),
            }),
            created_at_ms: 100,
            updated_at_ms: 100,
        }
    }

    #[test]
    fn memory_and_redb_backends_share_the_same_store_contract() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("nested/caffold.redb");
        let memory = TaskStore::memory().unwrap();
        let redb = TaskStore::redb(&path).unwrap();

        for (index, store) in [&memory, &redb].into_iter().enumerate() {
            let task_id = format!("task-{index}");
            let claimed = store.claim(task(&task_id), 100).unwrap();
            assert_eq!(store.get(&task_id).unwrap(), Some(claimed));
            assert_eq!(store.list(None, 10).unwrap().0.len(), 1);

            let observed = store
                .update_observed_recency(&task_id, 30)
                .unwrap()
                .unwrap();
            assert_eq!(observed.last_observed_recency_ms, Some(30));
            let completed = store.update_completed_at(&task_id, 40).unwrap().unwrap();
            assert!(completed.unseen());
            let seen = store
                .mark_seen(&task_id, 30, Some(40), 50)
                .unwrap()
                .unwrap();
            assert!(!seen.unseen());
            let configured = store
                .update_composer_settings(
                    &task_id,
                    &ComposerSettings {
                        model: Some("gpt-test".to_string()),
                        reasoning_effort: Some("xhigh".to_string()),
                        speed: "ultrafast".to_string(),
                        permission_mode: None,
                    },
                )
                .unwrap()
                .unwrap();
            assert_eq!(configured.model.as_deref(), Some("gpt-test"));
            assert_eq!(configured.speed, "ultrafast");

            let section_id = format!("section-{index}");
            let peer_section_id = format!("section-peer-{index}");
            let peer_id = format!("task-peer-{index}");
            store
                .transaction(|tables| {
                    tables.upsert_managed_section(&ManagedSection {
                        section_id: section_id.clone(),
                        logical_path: format!("Workspace/{index}"),
                        position: 0,
                        last_composer_settings: None,
                    })?;
                    let inserted = tables.insert_managed_section_at_top(
                        &peer_section_id,
                        &format!("Workspace/peer-{index}"),
                    )?;
                    assert_eq!(inserted.section_id, peer_section_id);
                    assert!(
                        tables.move_managed_section_before(&section_id, Some(&peer_section_id),)?
                    );
                    assert_eq!(
                        tables
                            .managed_sections()?
                            .iter()
                            .map(|section| section.section_id.as_str())
                            .collect::<Vec<_>>(),
                        [section_id.as_str(), peer_section_id.as_str()]
                    );
                    tables.place_managed_task_at_top(&task_id, &section_id)?;
                    tables.claim_managed_task_at_top(
                        task(&peer_id),
                        "Peer task",
                        &section_id,
                        100,
                    )?;
                    assert!(tables.move_managed_task_before(&task_id, Some(&peer_id),)?);
                    Ok(())
                })
                .unwrap();
            let ordered = store
                .read(|tables| {
                    let mut tasks = tables
                        .active_managed_tasks()?
                        .into_iter()
                        .filter(|task| task.section_id() == Some(section_id.as_str()))
                        .collect::<Vec<_>>();
                    tasks.sort_by_key(|task| task.position_in_section());
                    Ok(tasks)
                })
                .unwrap();
            assert_eq!(
                ordered
                    .iter()
                    .map(|task| task.task_id.as_str())
                    .collect::<Vec<_>>(),
                [task_id.as_str(), peer_id.as_str()]
            );

            let worktree_id = format!("worktree-{index}");
            store
                .create_worktree(worktree(&worktree_id, &task_id))
                .unwrap();
            store
                .transition_worktree(
                    &worktree_id,
                    ManagedWorktreeState::IsolatingClean,
                    ManagedWorktreeState::Ready,
                    None,
                    110,
                )
                .unwrap();
            let ready = store.worktree(&worktree_id).unwrap().unwrap();
            assert_eq!(store.worktree_for_task(&task_id).unwrap(), Some(ready));

            let archived = store.archive(&task_id, 60).unwrap().unwrap();
            assert_eq!(store.get_archived(&task_id).unwrap(), Some(archived));
            assert_eq!(store.list_archived(None, 10).unwrap().0.len(), 1);
            let archived = store
                .update_archived_observed_recency(&task_id, 70)
                .unwrap()
                .unwrap();
            assert_eq!(archived.last_observed_recency_ms, Some(70));

            let deleted_task_id = format!("archived-delete-{index}");
            store.claim(task(&deleted_task_id), 100).unwrap();
            store.archive(&deleted_task_id, 60).unwrap().unwrap();
            assert!(store.delete_archived(&deleted_task_id).unwrap());
            assert!(store.get_archived(&deleted_task_id).unwrap().is_none());

            assert!(store.restore(&task_id).unwrap().is_some());
            assert!(store.delete(&task_id).unwrap());

            let client_id = format!("00000000-0000-4000-8000-00000000000{index}");
            let subscription = PushSubscriptionInput {
                client_id: client_id.clone(),
                installation_label: format!("Chrome on macOS · 000{index}"),
                endpoint: format!("https://push.example/{index}"),
                p256dh: format!("public-key-{index}"),
                auth: format!("auth-{index}"),
                expiration_time_ms: None,
            };
            assert!(
                store
                    .upsert_push_installation(subscription.clone(), 1_000)
                    .unwrap()
                    .is_active()
            );
            assert_eq!(store.active_push_installations().unwrap().len(), 1);
            assert_eq!(store.push_installation_summaries().unwrap().len(), 1);
            store.revoke_push_installation(&client_id, 2_000).unwrap();
            assert_eq!(
                store
                    .push_installation(&client_id)
                    .unwrap()
                    .unwrap()
                    .revoked_at_ms,
                Some(2_000)
            );
            store.upsert_push_installation(subscription, 3_000).unwrap();
            assert_eq!(
                store
                    .load_or_create_vapid_private_key(&format!("private-key-{index}"), 1_000)
                    .unwrap(),
                format!("private-key-{index}")
            );

            let directory_id = format!("directory-{index}");
            let note_id = format!("note-{index}");
            store
                .transaction(|tables| {
                    tables.insert_note_directory(&NoteDirectory {
                        directory_id: directory_id.clone(),
                        parent_directory_id: None,
                        name: "Decisions".to_string(),
                        created_at_ms: 1_000,
                        updated_at_ms: 1_000,
                    })?;
                    tables.insert_note(&Note {
                        note_id: note_id.clone(),
                        directory_id: Some(directory_id.clone()),
                        name: "Storage".to_string(),
                        content: "first".to_string(),
                        content_version: 1,
                        created_by_task_id: "writer".to_string(),
                        updated_by_task_id: "writer".to_string(),
                        created_at_ms: 1_000,
                        updated_at_ms: 1_000,
                    })?;
                    assert_eq!(
                        tables.update_note_content(&note_id, "second", 1, "editor", 2_000)?,
                        NoteContentUpdate::Updated {
                            content_version: 2,
                            previous_content: "first".into()
                        }
                    );
                    assert!(tables.note_directory_has_notes(&directory_id)?);
                    assert!(!tables.note_directory_has_child_directories(&directory_id)?);
                    Ok(())
                })
                .unwrap();
            let (directories, summaries, note) = store
                .read(|tables| {
                    Ok((
                        tables.note_directories()?,
                        tables.note_summaries()?,
                        tables.note(&note_id)?,
                    ))
                })
                .unwrap();
            assert_eq!(directories.len(), 1);
            assert_eq!(summaries.len(), 1);
            let note = note.unwrap();
            assert_eq!(note.content, "second");
            assert_eq!(note.updated_by_task_id, "editor");
        }

        redb.claim(task("persisted"), 200).unwrap();
        drop(redb);
        let reopened = TaskStore::redb(&path).unwrap();
        assert!(reopened.get("persisted").unwrap().is_some());
        assert_eq!(
            reopened
                .read(|tables| tables.note("note-1"))
                .unwrap()
                .map(|note| note.content_version),
            Some(2)
        );
        assert!(reopened.worktree("worktree-1").unwrap().is_some());
        assert_eq!(reopened.active_push_installations().unwrap().len(), 1);
        assert_eq!(
            reopened
                .load_or_create_vapid_private_key("replacement", 5_000)
                .unwrap(),
            "private-key-1"
        );
    }

    #[test]
    fn redb_open_rejects_legacy_schema_without_running_migration_or_losing_its_version() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("legacy-v0.redb");
        {
            let mut glue = Glue::new(RedbStorage::new(&path).unwrap());
            table("managed_threads")
                .create_table()
                .add_column("thread_id TEXT PRIMARY KEY")
                .add_column("last_observed_recency_ms INTEGER NULL")
                .add_column("claimed_at_ms INTEGER")
                .add_column("last_opened_at_ms INTEGER NULL")
                .add_column("last_seen_activity_ms INTEGER NULL")
                .add_column("model TEXT NULL")
                .add_column("reasoning_effort TEXT NULL")
                .execute(&mut glue)
                .unwrap();
        }

        assert!(matches!(
            TaskStore::redb(&path),
            Err(TaskStoreError::UnsupportedOlderSchemaVersion { found: 0, .. })
        ));
        assert_eq!(
            std::fs::read_dir(temp.path())
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .collect::<Vec<_>>(),
            [path.file_name().unwrap().to_os_string()]
        );
    }

    #[test]
    fn poisoned_backend_lock_is_reported_as_a_store_error() {
        let glue = Arc::new(Mutex::new(Glue::new(MemoryStorage::default())));
        let poison = Arc::clone(&glue);
        let _ = std::thread::spawn(move || {
            let _guard = poison.lock().unwrap();
            panic!("poison test mutex");
        })
        .join();
        let store = TaskStore::Memory(glue);

        assert!(matches!(store.get("task"), Err(TaskStoreError::Poisoned)));
    }

    #[test]
    fn scoped_redb_schedule_cleanup_preserves_the_other_bot_after_reopening() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("tasks.redb");
        let store = TaskStore::redb(&path).unwrap();
        store
            .transaction(|t| {
                for (bot, id, next_run_at) in [
                    ("a", "old", None),
                    ("a", "new", Some(946684800000)),
                    ("b", "kept", Some(946684800000)),
                ] {
                    t.insert_schedule(&BotSchedule {
                        previous_schedule_id: None,
                        issue_id: None,
                        schedule_id: id.into(),
                        bot_id: bot.into(),
                        name: "Check".into(),
                        prompt: "Report".into(),
                        dtstart: "20000101T000000Z".into(),
                        rrule: None,
                        next_run_at,
                    })?;
                    t.insert_schedule_run(&BotScheduleRun {
                        run_id: id.into(),
                        schedule_id: id.into(),
                        scheduled_at: 946684800000,
                        attempted_at: 946684800000,
                        result: "accepted".into(),
                        reason: None,
                    })?;
                }
                Ok(())
            })
            .unwrap();

        store
            .transaction(|t| {
                assert_eq!(t.current_schedules("a")?.len(), 1);
                let ids = t.schedule_ids("a")?;
                assert_eq!(ids.len(), 2);
                t.remove_schedule_runs(&ids)?;
                t.remove_bot_schedules("a")
            })
            .unwrap();

        drop(store);
        TaskStore::redb(&path)
            .unwrap()
            .read(|t| {
                assert!(t.schedule_ids("a")?.is_empty());
                assert_eq!(t.current_schedules("b")?[0].schedule_id, "kept");
                let ids = ["old".to_owned(), "new".to_owned(), "kept".to_owned()];
                let runs = t.schedule_runs(&ids, None, 10)?;
                assert_eq!(runs.len(), 1);
                assert_eq!(runs[0].schedule_id, "kept");
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn scoped_redb_transaction_rolls_back_all_touched_tables() {
        let temp = tempfile::tempdir().unwrap();
        let store = TaskStore::redb(temp.path().join("caffold.redb")).unwrap();
        let section = ManagedSection {
            section_id: "section-rollback".to_string(),
            logical_path: "Workspace/rollback".to_string(),
            position: 0,
            last_composer_settings: None,
        };

        let result = store.transaction(|tables| {
            tables.upsert_managed_section(&section)?;
            tables.claim_managed_task_at_top(
                task("thread-rollback"),
                "Rollback task",
                &section.section_id,
                100,
            )?;
            Err::<(), _>(TaskStoreError::InvalidRow("injected_transaction_failure"))
        });

        assert!(matches!(
            result,
            Err(TaskStoreError::InvalidRow("injected_transaction_failure"))
        ));
        assert_eq!(
            store
                .read(|tables| Ok((tables.managed_sections()?, tables.active_managed_tasks()?)))
                .unwrap(),
            (Vec::new(), Vec::new())
        );
    }

    #[test]
    fn scoped_redb_read_lists_managed_worktrees_with_the_tasks_they_hold() {
        let temp = tempfile::tempdir().unwrap();
        let store = TaskStore::redb(temp.path().join("caffold.redb")).unwrap();
        store.claim(task("thread-isolated"), 100).unwrap();
        let recorded = store
            .create_worktree(worktree("worktree-isolated", "thread-isolated"))
            .unwrap();

        let (tasks, worktrees) = store
            .read(|tables| Ok((tables.active_managed_tasks()?, tables.managed_worktrees()?)))
            .unwrap();

        assert_eq!(
            tasks
                .iter()
                .map(|task| task.task_id.as_str())
                .collect::<Vec<_>>(),
            ["thread-isolated"]
        );
        assert_eq!(worktrees, [recorded]);
    }
}
