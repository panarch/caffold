use std::{
    collections::HashSet,
    sync::{Arc, Mutex},
};

/// Turns whose completion notices are muted across clones of this runtime.
#[derive(Clone, Default)]
pub(super) struct CompletionPushMutes {
    turns: Arc<Mutex<HashSet<(String, String)>>>,
}

impl CompletionPushMutes {
    pub(super) fn mute(&self, task_id: &str, turn_id: &str) {
        let key = (task_id.to_owned(), turn_id.to_owned());
        self.turns.lock().unwrap().insert(key);
    }

    pub(super) fn take(&self, task_id: &str, turn_id: &str) -> bool {
        let key = (task_id.to_owned(), turn_id.to_owned());
        self.turns.lock().unwrap().remove(&key)
    }
}

#[cfg(test)]
mod tests {
    use super::CompletionPushMutes;

    #[test]
    fn only_the_matching_task_and_turn_consume_a_mute() {
        let mutes = CompletionPushMutes::default();
        mutes.mute("first", "prepare");

        assert!(!mutes.take("second", "prepare"));
        assert!(!mutes.take("first", "work"));
        assert!(mutes.take("first", "prepare"));
    }

    #[test]
    fn clones_share_one_mute_even_when_marked_twice() {
        let mutes = CompletionPushMutes::default();
        let bridge = mutes.clone();
        mutes.mute("task", "prepare");
        mutes.mute("task", "prepare");

        assert!(bridge.take("task", "prepare"));
        assert!(!mutes.take("task", "prepare"));
    }
}
