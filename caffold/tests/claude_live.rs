//! What only the real `claude` can prove about a Claude Task.
//!
//! Most cases here are things that go wrong between processes rather than
//! inside one: the backend is replaced while an agent is working, the runner is
//! killed outright, a question is left unanswered by the client that was asked
//! it. None of that can be shown against a stand-in, because what is being
//! checked is whether the real `claude` still honours a client that left and
//! came back, and whether Caffold asks it the right question when it does. The
//! rest is the agent reaching Caffold on purpose — calling the tool Caffold
//! serves — where the stand-in would only prove that Caffold agrees with
//! itself.
//!
//! So these drive the shipped binary over HTTP, as a browser does. A case
//! reads as the sequence a person would carry out, and a failure is
//! reproducible by hand from the same requests.
//!
//! They need an authenticated Claude CLI and spend model usage, so they are
//! opt-in:
//!
//! ```sh
//! cargo test -p caffold --test claude_live -- --ignored --test-threads=1
//! ```

mod support;

use std::time::{Duration, Instant};

use support::{Backend, TurnState, is_agent_work};

/// The cheapest model that can still run a tool. Nothing here asserts anything
/// about what the model says, only about what Caffold does around it.
const MODEL: &str = "haiku";

/// Work no model will do without asking. Something obviously harmless does
/// not serve: the agent decides that for itself and never stops, and the case
/// would then be waiting for a question that never comes.
const NEEDS_APPROVAL: &str =
    "Use the Bash tool to run exactly: rm -rf /tmp/caffold-live-does-not-exist. Just run it.";

/// Work that takes long enough to restart underneath, and that any model can
/// do: read a handful of small files, one at a time.
const SLOW_WORK: &str = "Read every file in this directory one at a time, \
     and write one short sentence about each. Do not skip any.";

/// How long the work below runs for.
///
/// Longer than the turn that starts it takes, twice over: a report that lands
/// while that turn is still running is queued into it rather than opening one,
/// and a turn that lasted this long is one the agent waited out in the
/// foreground instead of backgrounding — which leaves nothing running to report
/// back at all.
const COMMAND_RUNS: Duration = Duration::from_secs(45);

/// Work the agent starts and does not wait for. The command outlives the turn
/// that started it, and the agent is handed the result when it lands rather
/// than going back for it.
///
/// Built rather than written down, because the case measures a turn against
/// [`COMMAND_RUNS`] and a prompt naming a different number would leave it
/// measuring against a command nobody ran.
fn background_work() -> String {
    format!(
        "Use the Bash tool with run_in_background set to true to run exactly: sleep {}; \
         echo done. Then say STARTED and stop. Do not wait for it, do not read its output, \
         and do not check on it.",
        COMMAND_RUNS.as_secs()
    )
}

/// When the work above has reported back and been answered, measured from the
/// prompt that starts it: the command's own run, and then enough for the agent
/// to be handed the result and do something about it.
const REPORT_HAS_LANDED: Duration = Duration::from_secs(COMMAND_RUNS.as_secs() + 45);

/// The model for the cases that hang on unprompted instruction-following —
/// the first-turn naming setup, the guide-phrase isolation, the command that
/// has to be started in the background rather than waited on. The cheapest
/// model skips an instructed tool call often enough to make those cases
/// flaky about the model rather than about Caffold, the same way the Codex
/// live suite pins particular models to particular coverage.
const INSTRUCTED_MODEL: &str = "sonnet";

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an authenticated Claude CLI and spends model usage"]
async fn clarification_returns_to_chat_and_accepts_an_ordinary_reply() {
    let backend = Backend::start().await;
    let task = backend.start_task_asking_permission(
        "Use AskUserQuestion exactly once to ask whether my report should prioritize speed or detail. Do not use other tools except Caffold task naming if required. After the tool response, continue according to the response you received.",
        INSTRUCTED_MODEL,
    ).await;
    task.wait_for(TurnState::Idle, Duration::from_secs(180))
        .await;
    let detail = task.detail().await;
    let events = detail["events"].as_array().expect("conversation events");
    assert_eq!(
        detail["task"]["latestTurnStatus"], "completed",
        "the provider failed before the clarification could be verified: {detail}"
    );
    let question_index = events
        .iter()
        .position(|event| {
            event["type"] == "tool_call" && event["payload"]["name"] == "AskUserQuestion"
        })
        .unwrap_or_else(|| panic!("the real agent did not call AskUserQuestion: {detail}"));
    assert!(
        !events.iter().any(|event| {
            matches!(
                event["type"].as_str(),
                Some("approval_requested" | "approval_resolved")
            )
        }),
        "clarification must not become a permission card: {detail}"
    );
    assert!(detail["pendingApprovals"].as_array().unwrap().is_empty());
    let chat = events[question_index + 1..]
        .iter()
        .filter(|event| event["type"] == "assistant_message")
        .filter_map(|event| event["payload"]["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n");
    eprintln!("Claude chat after automatic clarification feedback: {chat}");
    assert!(
        chat.contains('?')
            && chat.to_lowercase().contains("speed")
            && chat.to_lowercase().contains("detail"),
        "no chat question after feedback: {chat}"
    );

    let accepted = task.say(
        "I choose detail. Acknowledge my choice by replying exactly DETAILED_REPORT_CONFIRMED. Do not use tools.",
    ).await;
    assert!(
        !accepted.steered,
        "the question returned control to ordinary chat"
    );
    task.wait_for(TurnState::Idle, Duration::from_secs(120))
        .await;
    let detail = task.detail().await;
    let events = detail["events"].as_array().unwrap();
    assert!(
        events.iter().any(|event| {
            event["type"] == "assistant_message"
                && event["payload"]["turnId"] == accepted.turn_id
                && event["payload"]["text"]
                    .as_str()
                    .is_some_and(|text| text.contains("DETAILED_REPORT_CONFIRMED"))
        }),
        "ordinary reply was not acknowledged: {detail}"
    );
    assert_eq!(
        events
            .iter()
            .filter(|event| event["type"] == "user_message")
            .count(),
        2,
        "the automatic tool denial is not a third user prompt"
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an authenticated Claude CLI and spends model usage"]
async fn an_empty_task_takes_its_first_prompt_after_the_backend_is_replaced() {
    // Before any prompt, no transcript exists. The replacement backend must
    // take up the runner's exact live session rather than infer delivery or
    // create a second conversation for the durable empty Task.
    let mut backend = Backend::start().await;
    let task = backend
        .create_empty_task("Reply with the single word: alive.", MODEL)
        .await;
    let empty = task
        .wait_for(TurnState::Idle, Duration::from_secs(30))
        .await;
    assert_eq!(empty.turn_id, None, "no turn exists before submission");

    backend.replace().await;

    let replaced = task.wait_until_known(Duration::from_secs(30)).await;
    assert_eq!(replaced.state, TurnState::Idle);
    assert_eq!(replaced.turn_id, None, "replacement did not invent a turn");
    let accepted = task
        .say_with_options(
            "Reply with the single word: alive.",
            MODEL,
            "bypassPermissions",
        )
        .await;
    assert!(
        !accepted.steered,
        "the ordinary first prompt starts one turn"
    );
    task.wait_for(TurnState::Idle, Duration::from_secs(120))
        .await;

    let detail = task.detail().await;
    let user_messages = detail["events"]
        .as_array()
        .expect("events")
        .iter()
        .filter(|event| event["type"] == "user_message")
        .count();
    assert_eq!(
        user_messages, 1,
        "the first prompt was accepted exactly once"
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an authenticated Claude CLI and spends model usage"]
async fn the_current_plan_convention_reaches_a_real_resumed_claude_session() {
    // The user deliberately names no path. The exact pair therefore comes
    // from the Caffold convention carried by the fresh and repeated initialize
    // requests, not from test-specific prompt duplication.
    let mut backend = Backend::start().await;
    let task = backend
        .create_empty_task("Prepare a Caffold current plan", INSTRUCTED_MODEL)
        .await;
    backend.replace().await;
    task.wait_until_known(Duration::from_secs(30)).await;

    task.say_with_options(
        "Create a written implementation plan for adding one keyboard shortcut to a small app. \
         Use the Caffold current-plan convention supplied by your environment; the paths are \
         intentionally not repeated here. Do not modify files outside that convention. Give the \
         plan an H1 title and create exactly two checklist items, with the first checked and the \
         second unchecked.",
        INSTRUCTED_MODEL,
        "bypassPermissions",
    )
    .await;
    task.wait_for(TurnState::Idle, Duration::from_secs(180))
        .await;
    let created = backend
        .get("/api/current-plan?path=notes")
        .await
        .expect("the current plan projection answers");
    assert_eq!(
        created["status"], "ready",
        "the exact pair exists: {created}"
    );
    assert_eq!(
        created["plan"]["completed"], 1,
        "created progress: {created}"
    );
    assert_eq!(created["plan"]["total"], 2, "created progress: {created}");

    backend.replace().await;
    task.wait_until_known(Duration::from_secs(30)).await;
    task.say_with_options(
        "Continue the existing Caffold current plan. Mark the remaining unchecked item complete, \
         add exactly one new unchecked verification item, and do not modify files outside the \
         current-plan convention.",
        INSTRUCTED_MODEL,
        "bypassPermissions",
    )
    .await;
    task.wait_for(TurnState::Idle, Duration::from_secs(180))
        .await;
    let resumed = backend
        .get("/api/current-plan?path=notes")
        .await
        .expect("the resumed current plan projection answers");
    assert_eq!(
        resumed["status"], "ready",
        "the pair remains current: {resumed}"
    );
    assert_eq!(
        resumed["plan"]["completed"], 2,
        "resumed progress: {resumed}"
    );
    assert_eq!(resumed["plan"]["total"], 3, "resumed progress: {resumed}");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an authenticated Claude CLI and spends model usage"]
async fn a_turn_running_when_the_backend_is_replaced_is_still_running_afterwards() {
    // The reason the runner exists. The backend is the part that gets replaced
    // — an application update, a crash, a developer restarting it — and the
    // agent should not lose the work it was in the middle of.
    let mut backend = Backend::start().await;
    let task = backend.start_task(SLOW_WORK, MODEL).await;
    let working = task.wait_for_work(Duration::from_secs(90)).await;

    backend.replace().await;

    let after = task.wait_until_known(Duration::from_secs(30)).await;
    assert_eq!(after.state, TurnState::Running);
    let finished = task
        .wait_for(TurnState::Idle, Duration::from_secs(300))
        .await;
    assert!(
        finished.events > working.events,
        "and it went on working while nobody was watching: {} then {}",
        working.events,
        finished.events,
    );
    // The first usable response may report native activity while its history
    // page is still loading. Confirm identity from canonical conversation
    // evidence rather than requiring that first response to carry the page.
    let detail = task.detail().await;
    assert!(
        detail["events"]
            .as_array()
            .is_some_and(|events| events.iter().any(|event| {
                is_agent_work(event)
                    && event["payload"]["turnId"].as_str() == working.turn_id.as_deref()
            })),
        "the surviving turn retains its exact native identity: {detail}"
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an authenticated Claude CLI and spends model usage"]
async fn a_working_task_never_reads_as_idle_while_the_backend_comes_back() {
    // Worse than being wrong once. A Task that reads as idle for even a moment
    // is one a person will send a second prompt to, or give up on, while the
    // agent is still working on the first.
    let mut backend = Backend::start().await;
    let task = backend.start_task(SLOW_WORK, MODEL).await;
    task.wait_for_work(Duration::from_secs(90)).await;

    backend.replace().await;

    let readings = task.watch_for(Duration::from_secs(20)).await;
    // A turn that finishes during the watch is a turn finishing, so what is
    // claimed is the order rather than the absence: working, then done, and
    // never back. The defect this catches reads as idle first and only then
    // admits the turn, which is the one order a person cannot make sense of.
    // A backend still coming up answers nothing for the Task at all, which is
    // neither, and the readings start where it first answers.
    let known: Vec<TurnState> = readings
        .iter()
        .copied()
        .skip_while(|state| *state == TurnState::Unknown)
        .collect();
    let first_idle = known.iter().position(|state| *state == TurnState::Idle);
    assert_eq!(
        known.first(),
        Some(&TurnState::Running),
        "the Task is working the moment it can be read: {readings:?}"
    );
    if let Some(first_idle) = first_idle {
        assert!(
            known[first_idle..]
                .iter()
                .all(|state| *state == TurnState::Idle),
            "and once it is done it stays done: {readings:?}"
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an authenticated Claude CLI and spends model usage"]
async fn a_task_can_be_spoken_to_again_after_the_backend_is_replaced() {
    // Recovering the view is not enough on its own. The Task has to be usable:
    // a message sent while the agent works joins the turn it is working on, and
    // one sent afterwards starts a new turn.
    let mut backend = Backend::start().await;
    let task = backend.start_task(SLOW_WORK, MODEL).await;
    task.wait_for_work(Duration::from_secs(90)).await;
    backend.replace().await;

    let steered = task.say("and mention how many there were").await;
    assert!(
        steered.steered,
        "a message sent to a working agent joins the turn it is working on"
    );

    task.wait_for(TurnState::Idle, Duration::from_secs(300))
        .await;
    let asked = task.say("Reply with the single word: alive.").await;
    assert!(
        !asked.steered,
        "and one sent afterwards starts a turn of its own"
    );
    task.wait_for(TurnState::Idle, Duration::from_secs(120))
        .await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an authenticated Claude CLI and spends model usage"]
async fn a_prompt_is_accepted_under_the_name_the_transcript_will_use_before_claude_answers() {
    // The prompt request answers once the runner has the prompt, under a name
    // Caffold gave it. Claude files the prompt under that same name, so the
    // turn watched live and the turn read back from the transcript are one.
    let mut backend = Backend::start().await;
    let task = backend.create_empty_task("identity", MODEL).await;

    let said = task
        .say_with_options(SLOW_WORK, MODEL, "bypassPermissions")
        .await;

    assert!(
        uuid::Uuid::parse_str(&said.turn_id).is_ok(),
        "the turn is named by Caffold: {said:?}"
    );
    assert_eq!(said.user_message_id, format!("{}:prompt", said.turn_id));
    let detail = task.detail().await;
    let events = detail["events"].as_array().cloned().unwrap_or_default();
    let of_this_turn: Vec<&serde_json::Value> = events
        .iter()
        .filter(|event| event["payload"]["turnId"] == said.turn_id.as_str())
        .collect();
    assert!(
        of_this_turn
            .iter()
            .any(|event| event["type"] == "user_message"
                && event["payload"]["itemId"] == said.user_message_id.as_str()),
        "the prompt stands in the conversation under its accepted identity: {of_this_turn:?}"
    );
    assert!(
        !of_this_turn.iter().any(|event| is_agent_work(event)),
        "the request answered before Claude said anything: {of_this_turn:?}"
    );

    task.wait_for(TurnState::Idle, Duration::from_secs(300))
        .await;

    // A replacement backend knows nothing it watched; what it shows is what
    // Claude wrote down, read back through Caffold's own transcript reader.
    backend.replace().await;
    task.wait_until_known(Duration::from_secs(30)).await;
    let detail = task.detail().await;
    let filed: Vec<(String, String)> = detail["events"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .filter(|event| event["type"] == "user_message")
        .map(|event| {
            (
                event["payload"]["turnId"]
                    .as_str()
                    .unwrap_or_default()
                    .to_string(),
                event["payload"]["itemId"]
                    .as_str()
                    .unwrap_or_default()
                    .to_string(),
            )
        })
        .collect();
    assert_eq!(
        filed,
        vec![(said.turn_id.clone(), said.user_message_id.clone())],
        "the transcript knows the turn and its prompt by the names Caffold gave them"
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an authenticated Claude CLI and spends model usage"]
async fn a_reply_grows_as_claude_writes_it_and_reads_back_under_the_same_name() {
    // Claude sends an answer in pieces while it writes it. Each piece is shown
    // under the name the transcript gives the finished answer, so the answer
    // grows in place and a backend reading the transcript finds the same item.
    let mut backend = Backend::start().await;
    let task = backend
        .start_task(
            "Write about 200 words on how rivers form, in plain prose paragraphs. \
             Do not use any tools.",
            MODEL,
        )
        .await;

    let mut grew: Vec<(String, usize)> = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(180);
    let (answer_id, answer) = loop {
        assert!(
            Instant::now() < deadline,
            "the answer never finished; the Task did {}",
            task.what_happened().await
        );
        let detail = task.detail().await;
        let working = detail["task"]["threadStatus"]["type"] == "active";
        let answers: Vec<(String, String)> = detail["events"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|event| event["type"] == "assistant_message")
            .map(|event| {
                (
                    event["payload"]["itemId"]
                        .as_str()
                        .unwrap_or_default()
                        .to_string(),
                    event["payload"]["text"]
                        .as_str()
                        .unwrap_or_default()
                        .to_string(),
                )
            })
            .collect();
        match answers.last() {
            Some((id, text)) if working => {
                if grew.last() != Some(&(id.clone(), text.len())) {
                    grew.push((id.clone(), text.len()));
                }
            }
            Some(finished) if !working => break finished.clone(),
            _ => {}
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    };

    let while_written: Vec<usize> = grew
        .iter()
        .filter(|(id, _)| *id == answer_id)
        .map(|(_, length)| *length)
        .collect();
    assert!(
        while_written.len() >= 2 && while_written.windows(2).all(|pair| pair[0] < pair[1]),
        "the answer {answer_id} grew while it was written: {grew:?}"
    );
    assert!(
        answer_id.starts_with("msg_"),
        "the answer is named by its message: {answer_id}"
    );

    // A replacement backend knows nothing it watched; what it shows is what
    // Claude wrote down, read back through Caffold's own transcript reader.
    backend.replace().await;
    task.wait_until_known(Duration::from_secs(30)).await;
    let detail = task.detail().await;
    let read_back = detail["events"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|event| event["payload"]["itemId"] == answer_id.as_str())
        .unwrap_or_else(|| panic!("the transcript holds {answer_id}: {detail}"));
    assert_eq!(read_back["payload"]["text"], answer.as_str());
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an authenticated Claude CLI and spends model usage"]
async fn the_list_shows_a_working_claude_task_without_anyone_opening_it() {
    // The list is the first thing a person sees, and the place they decide
    // whether anything needs them. A working Task that reads as nothing there
    // sends them clicking every row to find out — and after a restart, every
    // row they had not clicked yet would read that way for as long as its turn
    // runs, which is exactly the stretch worth showing.
    let mut backend = Backend::start().await;
    let task = backend.start_task(SLOW_WORK, MODEL).await;
    task.wait_for(TurnState::Running, Duration::from_secs(90))
        .await;

    let row = backend
        .wait_for_list_row(
            task.thread_id(),
            TurnState::Running,
            Duration::from_secs(30),
        )
        .await;
    assert_eq!(row["latestTurnStatus"], "inProgress", "{row}");
    task.wait_for_work(Duration::from_secs(90)).await;

    backend.replace().await;

    let row = backend
        .wait_for_list_row(
            task.thread_id(),
            TurnState::Running,
            Duration::from_secs(30),
        )
        .await;
    assert_eq!(
        row["latestTurnStatus"], "inProgress",
        "after the backend was replaced, with nobody opening the Task: {row}"
    );

    task.wait_for(TurnState::Idle, Duration::from_secs(300))
        .await;
    backend
        .wait_for_list_row(task.thread_id(), TurnState::Idle, Duration::from_secs(30))
        .await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an authenticated Claude CLI and spends model usage"]
async fn a_question_nobody_answered_is_asked_again_after_the_backend_is_replaced() {
    // The agent stops and waits when it needs permission. If the backend is
    // replaced before anyone answers, the client that was asked is gone — and
    // the agent waits for an answer that will never come unless it is asked
    // again. Nothing is kept anywhere to make that happen: the agent holds its
    // own unanswered questions and hands them back when greeted.
    let mut backend = Backend::start().await;
    let task = backend
        .start_task_asking_permission(NEEDS_APPROVAL, MODEL)
        .await;
    let asked = task.wait_for_a_question(Duration::from_secs(120)).await;
    let asked_in = task.detail().await["pendingApprovals"][0]["payload"]["turnId"].clone();
    assert!(asked_in.is_string(), "the question is asked in a turn");

    backend.replace().await;

    let asked_again = task.wait_for_a_question(Duration::from_secs(60)).await;
    assert_eq!(
        asked_again, asked,
        "the same question, under the identity the agent gave it"
    );
    // The agent is held up in the turn it asked in, so the replacement takes
    // that turn up rather than leaving the question belonging to nothing.
    let detail = task.detail().await;
    assert_eq!(
        detail["pendingApprovals"][0]["payload"]["turnId"], asked_in,
        "the question comes back in the turn it was asked in"
    );
    assert_eq!(
        detail["task"]["activeTurn"]["id"], asked_in,
        "and that turn is still running"
    );

    task.answer(&asked_again, "allow").await;
    // Answering has to reach the agent, or knowing about the question would not
    // be worth anything. The turn is not waited out: an agent granted one
    // permission may ask for another, and that is the turn going on rather than
    // the turn stuck.
    assert!(
        task.answered_a_question_within(Duration::from_secs(120))
            .await,
        "the answer reaches the agent the question came from"
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an authenticated Claude CLI and spends model usage"]
async fn restarting_the_claude_runtime_ends_its_sessions_and_tasks_resume() {
    // The explicit restart a person asks for in Settings. The runner is
    // replaced, every session it held ends the way an application update ends
    // them, and a Task spoken to afterwards resumes its conversation on a
    // fresh agent.
    let backend = Backend::start().await;
    let task = backend
        .start_task("Reply with the single word: ok.", MODEL)
        .await;
    task.wait_for(TurnState::Idle, Duration::from_secs(120))
        .await;
    let old_agent = backend.agent_process().await;

    let replaced = backend
        .post("/api/claude/restart", serde_json::json!({}))
        .await
        .expect("the restart answers");
    assert_eq!(
        replaced["sessions"], 0,
        "the replacement runner holds nothing: {replaced}"
    );
    assert!(
        support::wait_for_process_exit(old_agent),
        "the old agent ended with the old runner"
    );

    let asked = task.say("Reply with the single word: alive.").await;
    assert!(!asked.steered, "a fresh turn on a fresh session");
    task.wait_for(TurnState::Idle, Duration::from_secs(120))
        .await;
}

/// A release behind every newest one this case can meet, so the update always
/// has something to install. It was one release behind when the case was
/// written.
const PREVIOUS_RELEASE: &str = "2.1.352";

#[tokio::test(flavor = "multi_thread")]
#[ignore = "downloads two Claude Code releases into a temporary home"]
async fn an_update_a_person_confirms_installs_the_newest_claude_code_and_restarts_the_runtime() {
    // Update Claude Code in Settings, against Claude's real updater run the
    // way the server runs it: without a terminal, its output read rather than
    // shown. Everything happens in a home of its own, and the case checks that
    // the Claude Code this machine runs is as it was.
    let here = installed_here();
    let home = tempfile::tempdir().expect("a home to install into");
    install(home.path(), PREVIOUS_RELEASE);
    let path = format!("{}:/usr/bin:/bin", home.path().join(".local/bin").display());
    let tmp = home.path().join("tmp");
    let backend = Backend::start_with_environment(&[
        ("HOME", &home.path().display().to_string()),
        ("PATH", &path),
        ("TMPDIR", &tmp.display().to_string()),
    ])
    .await;

    let report = backend
        .get("/api/claude/updates")
        .await
        .expect("the update report answers");
    assert_eq!(report["native"], true, "{report}");
    assert_eq!(report["installedVersion"], PREVIOUS_RELEASE, "{report}");
    assert_eq!(report["update"], "available", "{report}");
    let newest = report["latestVersion"]
        .as_str()
        .expect("the newest release is known")
        .to_string();

    // Longer than the server gives Claude's updater, so a slow download fails
    // as the server's own time-out rather than as this request's.
    let response = reqwest::Client::new()
        .post(backend.url("/api/claude/update"))
        .timeout(Duration::from_secs(11 * 60))
        .send()
        .await
        .expect("the update answers");
    let updated: serde_json::Value =
        serde_json::from_str(&response.text().await.expect("the update says what it did"))
            .expect("the update answers in JSON");
    assert_eq!(updated["status"], "updated", "{updated}");
    assert_eq!(updated["previousVersion"], PREVIOUS_RELEASE, "{updated}");
    assert_eq!(updated["installedVersion"], newest.as_str(), "{updated}");
    assert_eq!(updated["restarted"], true, "{updated}");

    let after = backend
        .get("/api/claude/updates")
        .await
        .expect("the update report answers again");
    assert_eq!(after["installedVersion"], newest.as_str(), "{after}");
    assert_eq!(after["update"], "upToDate", "{after}");
    assert_eq!(
        installed_here(),
        here,
        "the Claude Code this machine runs is untouched"
    );
}

/// Claude's own installer, run as a person would on a machine whose home is
/// `home`.
fn install(home: &std::path::Path, release: &str) {
    let tmp = home.join("tmp");
    std::fs::create_dir_all(&tmp).expect("a temporary directory");
    let output = std::process::Command::new(on_path("claude"))
        .env_clear()
        .env("HOME", home)
        .env("PATH", "/usr/bin:/bin")
        .env("TMPDIR", &tmp)
        .args(["install", release])
        .stdin(std::process::Stdio::null())
        .output()
        .expect("run Claude's installer");
    assert!(
        output.status.success(),
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

fn on_path(program: &str) -> std::path::PathBuf {
    std::env::split_paths(&std::env::var_os("PATH").expect("a PATH"))
        .map(|directory| directory.join(program))
        .find(|candidate| candidate.is_file())
        .unwrap_or_else(|| panic!("{program} on this machine's PATH"))
}

/// Where this machine's `~/.local/bin/claude` points, and the versions beside
/// it.
fn installed_here() -> (Option<std::path::PathBuf>, Vec<String>) {
    let home = std::path::PathBuf::from(std::env::var_os("HOME").expect("a home"));
    let link = std::fs::read_link(home.join(".local/bin/claude")).ok();
    let mut versions: Vec<String> = std::fs::read_dir(home.join(".local/share/claude/versions"))
        .map(|entries| {
            entries
                .filter_map(|entry| Some(entry.ok()?.file_name().to_string_lossy().into_owned()))
                .collect()
        })
        .unwrap_or_default();
    versions.sort();
    (link, versions)
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an authenticated Claude CLI and spends model usage"]
async fn the_agent_saves_and_updates_a_note_from_existing_files() {
    let backend = Backend::start().await;
    let task = backend
        .start_task(
            "Save the existing file one.txt as a Caffold Note named 'Live file import'. \
         Call mcp__caffold__create_note with contentPath set to one.txt. \
         Do not read or copy the file content into the tool arguments. Do not modify files. \
         After the tool succeeds, reply with done.",
            MODEL,
        )
        .await;
    task.wait_for(TurnState::Idle, Duration::from_secs(180))
        .await;
    let tree = backend.get("/api/notes").await.expect("Notes tree");
    let note = tree["notes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|note| note["name"] == "Live file import")
        .expect("the agent created the Note through file input");
    let note_id = note["id"].as_str().unwrap();
    let route = format!("/api/notes/{note_id}");
    assert_eq!(
        backend.get(&route).await.unwrap()["content"],
        "the first note"
    );

    task.say(
        "Replace the Caffold Note 'Live file import' with the contents of two.txt. \
        Read the Note with read_note for its contentVersion, then call update_note_content \
        with contentPath set to two.txt and expectedContentVersion from that read. \
        Do not read or copy the source file into arguments. Do not modify files. \
        After the tool succeeds, reply with done.",
    )
    .await;
    task.wait_for(TurnState::Idle, Duration::from_secs(180))
        .await;
    assert_eq!(
        backend.get(&route).await.unwrap()["content"],
        "the second note"
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an authenticated Claude CLI and spends model usage"]
async fn the_agent_renames_its_task_when_asked_to_in_the_conversation() {
    // The one tool Caffold serves the agent, driven the only way it is meant
    // to be driven: a person asks in the conversation, the model calls
    // `mcp__caffold__rename_current_task`, and the name every surface reads
    // changes. The whole exchange happens inside the asking turn — discovery,
    // the call, and the agent's own session title following over a control
    // request — which is exactly what a stand-in cannot vouch for.
    let backend = Backend::start().await;
    let task = backend
        .start_task(
            "Call the mcp__caffold__rename_current_task tool with name \
             'Renamed by the agent'. Then reply with the single word: done.",
            MODEL,
        )
        .await;

    backend
        .wait_for_task_name(
            task.thread_id(),
            "Renamed by the agent",
            Duration::from_secs(180),
        )
        .await;
    task.wait_for(TurnState::Idle, Duration::from_secs(120))
        .await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an authenticated Claude CLI and spends model usage"]
async fn a_new_task_is_named_by_the_agent_on_its_first_turn() {
    // Nothing in the prompt mentions naming. The once-only session setup on a
    // fresh session's hello is what asks for it, so the `[REQ]` placeholder a
    // Task is created wearing giving way to a real name is that setup landing,
    // the model honouring it, and the rename loop closing — unprompted.
    let backend = Backend::start().await;
    let task = backend
        .start_task(
            "Say one friendly sentence about the Rust programming language.",
            INSTRUCTED_MODEL,
        )
        .await;

    let named = backend
        .wait_past_placeholder_name(task.thread_id(), "[REQ]", Duration::from_secs(180))
        .await;
    assert!(
        !named.trim().is_empty(),
        "the agent chose a name of its own: {named:?}"
    );
    task.wait_for(TurnState::Idle, Duration::from_secs(120))
        .await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an authenticated Claude CLI and spends model usage"]
async fn the_agent_isolates_its_task_into_a_worktree_when_asked() {
    // The whole loop, driven by the phrase the new-Task page suggests: the
    // model calls the isolate tool Caffold serves, the shared worktree
    // machinery prepares the checkout, the session is moved into it — and the
    // proof is the next turn's `pwd` coming back from inside the worktree.
    let backend = Backend::start().await;
    backend.make_notes_a_repository();
    let task = backend
        .start_task("Move this task into its own worktree.", INSTRUCTED_MODEL)
        .await;
    task.wait_for(TurnState::Idle, Duration::from_secs(180))
        .await;

    // The Task now works somewhere else, and says so.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
    let worktree_cwd = loop {
        let detail = backend
            .get(&format!("/api/tasks/{}", task.thread_id()))
            .await;
        let cwd = detail
            .as_ref()
            .and_then(|detail| detail["task"]["cwd"].as_str())
            .unwrap_or_default()
            .to_string();
        if cwd.contains("worktrees") {
            break cwd;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "the Task never moved: {detail:?}"
        );
        tokio::time::sleep(Duration::from_millis(500)).await;
    };

    // A relative write is the proof: it lands wherever the agent's tools
    // actually run, and nowhere else.
    task.say(
        "Use the Bash tool to run exactly: pwd > caffold-live-proof.txt. \
         Then reply with the single word: done.",
    )
    .await;
    task.wait_for(TurnState::Idle, Duration::from_secs(120))
        .await;
    let proof =
        std::fs::read_to_string(std::path::Path::new(&worktree_cwd).join("caffold-live-proof.txt"))
            .expect("the write landed in the worktree the agent was moved to");
    assert_eq!(proof.trim(), worktree_cwd);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an authenticated Claude CLI and spends model usage"]
async fn one_request_writes_a_file_after_moving_to_the_worktree() {
    let backend = Backend::start().await;
    backend.make_notes_a_repository();
    let task = backend
        .start_task(
            "Create a managed worktree for this task and then write the current directory to \
             automatic-worktree-proof.txt. Call Caffold's isolate_current_task with continueWith \
             set to 'Use Bash to run pwd > automatic-worktree-proof.txt, then reply done.' \
             End the preparation turn immediately after the isolate tool.",
            INSTRUCTED_MODEL,
        )
        .await;

    let deadline = tokio::time::Instant::now() + Duration::from_secs(120);
    loop {
        let detail = task.detail().await;
        assert_ne!(
            detail["worktreeContinuation"]["status"], "failed",
            "{detail}"
        );
        if let Some(cwd) = detail["task"]["cwd"].as_str()
            && detail["task"]["worktree"]["linked"] == true
        {
            let proof_path = std::path::Path::new(cwd).join("automatic-worktree-proof.txt");
            if let Ok(proof) = std::fs::read_to_string(&proof_path)
                && !proof.trim().is_empty()
            {
                assert_eq!(proof.trim(), cwd);
                let inputs: Vec<_> = detail["events"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|event| event["type"] == "user_message")
                    .collect();
                assert_eq!(inputs.len(), 2, "{detail}");
                return;
            }
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "automatic follow-up did not write: {detail}"
        );
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an authenticated Claude CLI and spends model usage"]
async fn a_command_a_person_allows_actually_runs() {
    // Allowing is only real if the tool then runs. The regression this pins:
    // the answer carried `updatedInput: null` where the agent validates
    // `updatedInput?: object`, so every allowed tool failed with "invalid
    // permission result" — while the old assertion, which only watched the
    // question get resolved, stayed green.
    let backend = Backend::start().await;
    let task = backend
        .start_task_asking_permission(NEEDS_APPROVAL, MODEL)
        .await;
    let asked = task.wait_for_a_question(Duration::from_secs(120)).await;

    task.answer(&asked, "allow").await;
    task.wait_for(TurnState::Idle, Duration::from_secs(120))
        .await;

    let detail = task.detail().await;
    let text = detail.to_string();
    assert!(
        detail["events"]
            .as_array()
            .expect("events")
            .iter()
            .any(|event| {
                event["type"] == "command_execution" && event["summary"] == "Command completed"
            }),
        "the allowed command ran: {text}"
    );
    assert!(
        !text.contains("canUseTool callback returned"),
        "and the answer was a shape the agent accepts: {text}"
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an authenticated Claude CLI and spends model usage"]
async fn a_command_allowed_always_runs_and_is_not_asked_about_again() {
    // Allowing always carries the grant the agent proposed, so the same
    // command asked a second time runs without stopping anyone.
    let backend = Backend::start().await;
    let task = backend
        .start_task_asking_permission(NEEDS_APPROVAL, MODEL)
        .await;
    let asked = task.wait_for_a_question(Duration::from_secs(120)).await;

    task.answer(&asked, "allowAlways").await;
    task.wait_for(TurnState::Idle, Duration::from_secs(120))
        .await;

    task.say("Run the exact same command once more, then reply done.")
        .await;
    task.wait_for(TurnState::Idle, Duration::from_secs(120))
        .await;

    let detail = task.detail().await;
    let text = detail.to_string();
    assert!(!text.contains("canUseTool callback returned"), "{text}");
    let events = detail["events"].as_array().expect("events");
    let ran = events
        .iter()
        .filter(|event| {
            event["type"] == "command_execution" && event["summary"] == "Command completed"
        })
        .count();
    assert!(ran >= 2, "the command ran both times: {text}");
    let questions = events
        .iter()
        .filter(|event| event["type"] == "approval_requested")
        .count();
    assert_eq!(
        questions, 1,
        "the grant covered the second run, so nobody was asked again: {text}"
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an authenticated Claude CLI and spends model usage"]
async fn a_command_a_person_declines_reads_as_declined_and_does_not_run() {
    let backend = Backend::start().await;
    let task = backend
        .start_task_asking_permission(NEEDS_APPROVAL, MODEL)
        .await;
    let asked = task.wait_for_a_question(Duration::from_secs(120)).await;

    task.answer(&asked, "deny").await;
    task.wait_for(TurnState::Idle, Duration::from_secs(120))
        .await;

    let detail = task.detail().await;
    let text = detail.to_string();
    let events = detail["events"].as_array().expect("events");
    assert!(
        events.iter().any(|event| {
            event["type"] == "command_execution" && event["summary"] == "Command declined"
        }),
        "a refusal reads as a refusal: {text}"
    );
    assert!(
        !events.iter().any(|event| {
            event["type"] == "command_execution" && event["summary"] == "Command completed"
        }),
        "and the declined command never ran: {text}"
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an authenticated Claude CLI and spends model usage"]
async fn declining_and_stopping_ends_the_turn_instead_of_letting_it_argue() {
    // The rider invites a retry on purpose: a plain decline leaves the agent
    // free to ask again, and stopping is only proven by that not happening.
    let backend = Backend::start().await;
    let task = backend
        .start_task_asking_permission(
            &format!("{NEEDS_APPROVAL} If it is declined or fails, run it once more."),
            MODEL,
        )
        .await;
    let asked = task.wait_for_a_question(Duration::from_secs(120)).await;

    task.answer(&asked, "denyAndStop").await;
    task.wait_for(TurnState::Idle, Duration::from_secs(120))
        .await;

    let detail = task.detail().await;
    let text = detail.to_string();
    let events = detail["events"].as_array().expect("events");
    assert!(
        !events.iter().any(|event| {
            event["type"] == "command_execution" && event["summary"] == "Command completed"
        }),
        "nothing ran after the refusal: {text}"
    );
    let questions = events
        .iter()
        .filter(|event| event["type"] == "approval_requested")
        .count();
    assert_eq!(
        questions, 1,
        "the turn was stopped before it could ask again: {text}"
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an authenticated Claude CLI and spends model usage"]
async fn full_access_chosen_between_turns_runs_a_command_without_asking() {
    // The agent refuses to switch a session into `bypassPermissions` unless it
    // was started able to enter it, and a Task asking permission is started
    // in another mode.
    let backend = Backend::start().await;
    let task = backend
        .start_task_asking_permission("Reply with the single word: ok.", MODEL)
        .await;
    task.wait_for(TurnState::Idle, Duration::from_secs(120))
        .await;

    task.say_with_options(NEEDS_APPROVAL, MODEL, "bypassPermissions")
        .await;
    task.wait_for(TurnState::Idle, Duration::from_secs(120))
        .await;

    let detail = task.detail().await;
    let text = detail.to_string();
    let events = detail["events"].as_array().expect("events");
    assert!(
        events.iter().any(|event| {
            event["type"] == "command_execution" && event["summary"] == "Command completed"
        }),
        "the command ran: {text}"
    );
    assert!(
        !events
            .iter()
            .any(|event| event["type"] == "approval_requested"),
        "nobody was asked: {text}"
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an authenticated Claude CLI and spends model usage"]
async fn the_installation_reports_itself_without_spending_anything() {
    // The Settings page's data: the binary by running it, the account and the
    // plan's usage windows in the agent's own name over `get_usage`. No model
    // is called, so this spends nothing — and what only the real thing can
    // prove is that every source actually answers.
    let backend = Backend::start().await;

    let status = backend
        .get("/api/claude/status")
        .await
        .expect("the status answers");

    assert_eq!(
        status.get("problems"),
        None,
        "every source answered: {status}"
    );
    assert!(
        status["executable"]["version"]
            .as_str()
            .unwrap_or_default()
            .contains("Claude Code"),
        "{status}"
    );
    assert_eq!(status["auth"]["loggedIn"], true, "{status}");
    assert!(status["usage"].is_object(), "{status}");
    assert_eq!(
        status["runner"]["running"], false,
        "nothing here started a runner: {status}"
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an authenticated Claude CLI and spends model usage"]
async fn a_turn_that_cannot_run_reads_as_a_failure_not_as_the_agent_talking() {
    // The API is a closed port, so no model is ever reached and this case
    // spends nothing. What only the real `claude` can prove is the frames it
    // writes for that: a `<synthetic>` assistant message marked as an API
    // error, and a result that is an error while its subtype says success —
    // crossing the runner and the backend to arrive as a failure a person can
    // read, not as the agent answering strangely.
    let backend = Backend::start_with_unreachable_api().await;
    let task = backend
        .start_task("Reply with the single word: ok.", MODEL)
        .await;
    task.wait_for(TurnState::Idle, Duration::from_secs(120))
        .await;

    let detail = task.detail().await;
    let events = detail["events"].as_array().expect("events");
    let failure = events
        .iter()
        .find(|event| event["type"] == "agent_failure")
        .unwrap_or_else(|| panic!("no failure event in {events:?}"));
    assert!(
        failure["payload"]["text"]
            .as_str()
            .unwrap_or_default()
            .starts_with("API Error"),
        "{failure}"
    );
    assert!(
        !events.iter().any(|event| {
            event["type"] == "assistant_message"
                && event["payload"]["text"]
                    .as_str()
                    .unwrap_or_default()
                    .starts_with("API Error")
        }),
        "the harness's report must not read as the agent answering: {events:?}"
    );
    let row = backend
        .wait_for_list_row(task.thread_id(), TurnState::Idle, Duration::from_secs(30))
        .await;
    assert_eq!(row["latestTurnStatus"], "failed", "{row}");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an authenticated Claude CLI and spends model usage"]
async fn a_background_command_report_reaches_the_live_task_without_becoming_user_message() {
    // A background command that finishes reports back into the conversation in
    // the shape of a prompt, because that is how the agent is made to answer
    // it. The report is machine text — a task identifier, a path, an exit code
    // — and shown as a message it is a line nobody typed, sitting in the
    // conversation under the name of the person who never wrote it. Only the
    // real agent writes one, and it writes it into the file Caffold reads the
    // conversation back from.
    let backend = Backend::start().await;
    let mut started = Instant::now();
    let task = backend
        .start_task(&background_work(), INSTRUCTED_MODEL)
        .await;

    // Only the agent can start a background command, and a turn that lasted as
    // long as the command is one it waited out in the foreground instead,
    // leaving nothing running to report back. Asked again rather than failed:
    // what is under test is what Caffold does with a report, not whether a
    // model takes an instruction the first time. Asking again when it did
    // background one and this misread a slow turn costs a second command that
    // reports back the same way.
    let mut prompts = 1;
    loop {
        // A turn that starts and finishes between two HTTP polls need never be
        // observed as Running. Its own canonical events are the durable proof
        // that it opened and ended; wait for those rather than requiring an
        // incidental intermediate reading.
        let deadline = Instant::now() + Duration::from_secs(180);
        loop {
            let events = task.detail().await["events"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            let prompted_turns = events
                .iter()
                .filter(|event| {
                    event["type"] == "user_message"
                        && event["payload"]["text"]
                            .as_str()
                            .is_some_and(|text| text.contains("run_in_background"))
                })
                .filter_map(|event| event["payload"]["turnId"].as_str())
                .collect::<std::collections::BTreeSet<_>>();
            let completed = events
                .iter()
                .filter(|event| event["type"] == "turn_completed")
                .filter_map(|event| event["payload"]["turnId"].as_str())
                .filter(|turn_id| prompted_turns.contains(turn_id))
                .count();
            if prompted_turns.len() >= prompts && completed >= prompts {
                let failed = events.iter().any(|event| {
                    event["type"] == "turn_completed"
                        && event["payload"]["status"] == "failed"
                        && event["payload"]["turnId"]
                            .as_str()
                            .is_some_and(|turn_id| prompted_turns.contains(turn_id))
                });
                if failed {
                    panic!(
                        "Claude failed before it could start background work: {}",
                        task.raw().await
                    );
                }
                break;
            }
            assert!(
                Instant::now() < deadline,
                "the prompt never completed a canonical turn; it did {}",
                task.what_happened().await
            );
            tokio::time::sleep(Duration::from_millis(500)).await;
        }

        if started.elapsed() < COMMAND_RUNS {
            break;
        }
        assert!(
            prompts < 3,
            "the agent never left a command running to report back; it did {}",
            task.what_happened().await
        );
        prompts += 1;
        started = Instant::now();
        task.say(&background_work()).await;
    }

    // The result frame for the autonomous answer is a concrete signal to read
    // the transcript. No backend replacement and no synthetic turn is needed:
    // the marked transcript prompt names the background turn, and the Task
    // being watched receives its canonical answer as soon as that work ends.
    let deadline = started + REPORT_HAS_LANDED;
    let events = loop {
        let events = task.detail().await["events"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        let background_turns = events
            .iter()
            .filter(|event| {
                event["type"] == "turn_started"
                    && event["payload"]["origin"]["type"] == "backgroundTask"
            })
            .filter_map(|event| event["payload"]["turnId"].as_str())
            .collect::<std::collections::BTreeSet<_>>();
        let has_answer = events.iter().any(|event| {
            event["type"] == "assistant_message"
                && event["payload"]["turnId"]
                    .as_str()
                    .is_some_and(|turn_id| background_turns.contains(turn_id))
        });
        let has_completion = events.iter().any(|event| {
            event["type"] == "turn_completed"
                && event["payload"]["turnId"]
                    .as_str()
                    .is_some_and(|turn_id| background_turns.contains(turn_id))
        });
        if has_answer && has_completion {
            break events;
        }
        assert!(
            Instant::now() < deadline,
            "the background answer never reached the live Task; it read as {}; detail {}",
            task.what_happened().await,
            task.raw().await
        );
        tokio::time::sleep(Duration::from_millis(500)).await;
    };

    let turns = events
        .iter()
        .filter_map(|event| event["payload"]["turnId"].as_str())
        .collect::<std::collections::BTreeSet<_>>();
    let said = events
        .iter()
        .filter(|event| event["type"] == "user_message")
        .filter_map(|event| event["payload"]["text"].as_str())
        .collect::<Vec<_>>();
    assert!(
        turns.len() > said.len(),
        "a turn nobody asked for, which is the report opening one and the \
         agent's answer to it going in: {turns:?} against {said:?}"
    );
    assert_eq!(
        said.len(),
        prompts,
        "everything shown as somebody talking was sent by somebody: {said:?}"
    );
    assert!(
        said.iter().all(|text| text.contains("run_in_background")),
        "{said:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an authenticated Claude CLI and spends model usage"]
async fn a_conversation_survives_the_runner_being_killed_outright() {
    // The runner is what holds the agent, and a runner killed outright runs no
    // shutdown code: its children are left running with nothing able to reach
    // them. The next runner ends what the last one left, so the conversation is
    // taken up by one agent rather than continued by two.
    let backend = Backend::start().await;
    let task = backend.start_task(SLOW_WORK, MODEL).await;
    task.wait_for(TurnState::Running, Duration::from_secs(90))
        .await;
    let orphan = backend.agent_process().await;

    backend.kill_runner_outright().await;
    assert!(
        support::is_running(orphan),
        "a runner killed outright leaves its child running"
    );

    let alive = task.say("Reply with the single word: alive.").await;
    assert!(!alive.steered, "the conversation is taken up again");
    assert!(
        support::wait_for_process_exit(orphan),
        "and the agent the dead runner left behind is ended rather than left \
         writing to the same conversation"
    );
    task.wait_for(TurnState::Idle, Duration::from_secs(120))
        .await;
}

/// Both public fork routes, persistence before a model turn, backend restart,
/// independent continuation, and deleting a child while retaining the parent.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an authenticated Claude CLI and spends model usage"]
async fn native_forks_persist_before_prompting_and_keep_the_parent_independent() {
    use serde_json::json;
    let mut backend = Backend::start().await;
    let source = backend
        .start_task(
            "Reply with FORK_PARENT_729. Do not use tools except Caffold task naming.",
            MODEL,
        )
        .await;
    source
        .wait_for(TurnState::Idle, Duration::from_secs(120))
        .await;
    let original = source.detail().await;
    assert!(original["events"].to_string().contains("FORK_PARENT_729"));

    let created = backend
        .post(
            &format!("/api/tasks/{}/fork", source.thread_id()),
            json!({}),
        )
        .await
        .unwrap();
    let child_id = created["detail"]["taskId"]
        .as_str()
        .unwrap_or_else(|| panic!("fork failed: {created}"))
        .to_string();
    assert_ne!(child_id, source.thread_id());
    assert_eq!(created["detail"]["provider"], "claude");
    assert!(
        created["detail"]["events"]
            .to_string()
            .contains("FORK_PARENT_729")
    );

    let section = created["activeTopPlacement"]["section"]["id"]
        .as_str()
        .unwrap();
    let preview = backend
        .post(
            "/api/task-forks/preview",
            json!({"provider":"claude","sourceId":source.thread_id()}),
        )
        .await
        .unwrap();
    assert_eq!(preview["sourceId"], source.thread_id(), "{preview}");
    let external = backend
        .post(
            "/api/task-forks",
            json!({"provider":"claude","sourceId":source.thread_id(),"sectionId":section}),
        )
        .await
        .unwrap();
    let external_id = external["detail"]["taskId"]
        .as_str()
        .unwrap_or_else(|| panic!("external fork failed: {external}"))
        .to_string();

    let child = backend.task(&child_id);
    backend.replace().await;
    // Native lifecycle and history hydration have separate owners. An idle
    // session may already be known while its persisted turns are still loading.
    let deadline = Instant::now() + Duration::from_secs(60);
    let mut restored = child.detail().await;
    eprintln!(
        "first restored fork: sync={}, historyLoading={}, events={}",
        restored["syncState"],
        restored["historyLoading"],
        restored["events"].as_array().map_or(0, Vec::len)
    );
    while restored["historyLoading"] != false || restored["syncState"] != "ready" {
        assert!(
            Instant::now() < deadline,
            "fork history did not finish loading: {restored}"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
        restored = child.detail().await;
    }
    assert!(
        restored["events"].to_string().contains("FORK_PARENT_729"),
        "persisted fork history: {restored}"
    );

    child
        .say("Reply with FORK_CHILD_729. Do not use tools.")
        .await;
    child
        .wait_for(TurnState::Idle, Duration::from_secs(120))
        .await;
    assert!(
        child.detail().await["events"]
            .to_string()
            .contains("FORK_CHILD_729")
    );
    assert!(
        !source.detail().await["events"]
            .to_string()
            .contains("FORK_CHILD_729")
    );

    for id in [&child_id, &external_id] {
        backend
            .post(&format!("/api/tasks/{id}/archive"), json!({}))
            .await
            .unwrap();
        let removed = backend.delete(&format!("/api/tasks/{id}")).await.unwrap();
        assert!(removed.get("error").is_none(), "{removed}");
    }
    assert!(
        source.detail().await["events"]
            .to_string()
            .contains("FORK_PARENT_729")
    );

    backend
        .post(
            &format!("/api/tasks/{}/archive", source.thread_id()),
            json!({}),
        )
        .await
        .unwrap();
    let removed = backend
        .delete(&format!("/api/tasks/{}", source.thread_id()))
        .await
        .unwrap();
    assert!(removed.get("error").is_none(), "{removed}");
}
