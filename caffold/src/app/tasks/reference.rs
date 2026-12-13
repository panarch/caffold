use serde::Serialize;

use crate::task_store::{TaskStoreError, TaskStoreTables};

/// A Task another record names by ID, as it stands now. Only an active Task
/// has a page to open, and a Task deleted since then keeps only its ID.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::app) struct TaskReference {
    thread_id: String,
    #[serde(flatten)]
    state: TaskReferenceState,
}

#[derive(Debug, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
enum TaskReferenceState {
    Active {
        #[serde(rename = "botId", skip_serializing_if = "Option::is_none")]
        bot_id: Option<String>,
        #[serde(rename = "displayName")]
        display_name: String,
    },
    Archived {
        #[serde(rename = "displayName")]
        display_name: String,
    },
    Deleted,
}

pub(in crate::app) fn task_reference(
    tables: &mut TaskStoreTables<'_>,
    task_id: &str,
) -> Result<TaskReference, TaskStoreError> {
    let state = if let Some(task) = tables.managed_task(task_id)? {
        TaskReferenceState::Active {
            bot_id: tables.bot_for_task(task_id)?.map(|bot| bot.bot_id),
            display_name: task.display_name,
        }
    } else if let Some(task) = tables.archived_managed_task(task_id)? {
        TaskReferenceState::Archived {
            display_name: task.display_name,
        }
    } else {
        TaskReferenceState::Deleted
    };
    Ok(TaskReference {
        thread_id: task_id.to_owned(),
        state,
    })
}
