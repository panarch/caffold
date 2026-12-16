//! Bot-only board tools. A mutation always describes one atomic batch.
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;

const COLORS: &[&str] = &[
    "gray", "slate", "brown", "red", "coral", "orange", "amber", "yellow", "lime", "green", "teal",
    "cyan", "sky", "blue", "indigo", "violet", "purple", "magenta", "pink", "rose",
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum BoardCall {
    Board,
    Issues(Vec<String>),
    Closed(Option<String>),
    Create(Vec<NewIssue>),
    Edit(Vec<EditIssue>),
    CreateBoxes(Vec<NewBox>),
    EditBoxes(Vec<EditBox>),
    DeleteBoxes(Vec<String>),
    Reopen(Vec<Placement>),
    Close(Vec<String>),
    SetEdges(Vec<Edge>),
    RemoveEdges(Vec<Edge>),
    CreateLabels(Vec<NewLabel>),
    EditLabels(Vec<EditLabel>),
    DeleteLabels(Vec<String>),
    Link(Vec<Link>),
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct NewIssue {
    pub title: String,
    pub row: i32,
    pub column: i32,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub label_ids: Vec<String>,
    pub task_id: Option<String>,
    pub box_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct EditIssue {
    pub issue_id: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub label_ids: Option<Vec<String>>,
    #[serde(default, deserialize_with = "nullable")]
    pub task_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "nullable")]
    pub box_id: Option<Option<String>>,
    pub row: Option<i32>,
    pub column: Option<i32>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Placement {
    pub issue_id: String,
    pub row: Option<i32>,
    pub column: Option<i32>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Edge {
    pub source_issue_id: String,
    pub target_issue_id: String,
    #[serde(default, deserialize_with = "nullable")]
    pub label_id: Option<Option<String>>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct NewLabel {
    pub name: String,
    pub color: String,
    pub position: Option<i64>,
}
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct EditLabel {
    pub label_id: String,
    pub name: Option<String>,
    pub color: Option<String>,
    pub position: Option<i64>,
}
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct NewBox {
    pub name: String,
    pub color: String,
    pub position: Option<i64>,
}
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct EditBox {
    pub box_id: String,
    pub name: Option<String>,
    pub color: Option<String>,
    pub position: Option<i64>,
}
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Link {
    pub schedule_id: String,
    pub issue_id: Option<String>,
}

// Missing preserves the old reference. Explicit null removes it.
fn nullable<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}

type BatchParser = fn(&[Value]) -> Result<BoardCall, String>;
struct Tool {
    name: &'static str,
    help: &'static str,
    key: &'static str,
    required: &'static [&'static str],
    optional: &'static [&'static str],
    parse: BatchParser,
}
const TOOLS: &[Tool] = &[
    Tool {
        name: "get_board",
        help: "Read this bot's open issues, directed edges, all labels, all boxes (including empty ones) with paths and linked Tasks and remaining schedules. Use get_issues for descriptions and closed neighbors.",
        key: "",
        required: &[],
        optional: &[],
        parse: |_| Ok(BoardCall::Board),
    },
    Tool {
        name: "list_closed_issues",
        help: "Read this bot's latest 20 closed issues. Use nextCursor as cursor for older issues.",
        key: "cursor",
        required: &[],
        optional: &[],
        parse: |a| {
            Ok(BoardCall::Closed(
                a.first().and_then(Value::as_str).map(str::to_owned),
            ))
        },
    },
    Tool {
        name: "get_issues",
        help: "Read open or closed issues in order, including Markdown and incoming and outgoing connections.",
        key: "issueIds",
        required: &[],
        optional: &[],
        parse: |a| items(a).map(BoardCall::Issues),
    },
    Tool {
        name: "create_issues",
        help: "Create issues in free cells. Row increases down, column right from (0,0). Negative coordinates are allowed. Description is Markdown. Optional boxId assigns one box. A linked regular Task is independent of subscriptions.",
        key: "issues",
        required: &["title", "row", "column"],
        optional: &["description", "labelIds", "taskId", "boxId"],
        parse: |a| items(a).map(BoardCall::Create),
    },
    Tool {
        name: "update_issues",
        help: "Edit supplied fields only. Set boxId to assign a box or null to leave it. Supply row and column together to move open issues. Final cells must be free, swaps are allowed. Clear with description \"\", taskId null or labelIds [].",
        key: "issues",
        required: &["issueId"],
        optional: &[
            "title",
            "description",
            "labelIds",
            "taskId",
            "boxId",
            "row",
            "column",
        ],
        parse: |a| items(a).map(BoardCall::Edit),
    },
    Tool {
        name: "close_issues",
        help: "Close open issues. Free their cells and retain connections, Tasks and schedules.",
        key: "issueIds",
        required: &[],
        optional: &[],
        parse: |a| items(a).map(BoardCall::Close),
    },
    Tool {
        name: "reopen_issues",
        help: "Reopen closed issues at their previous cells or specify both row and column.",
        key: "issues",
        required: &["issueId"],
        optional: &["row", "column"],
        parse: |a| items(a).map(BoardCall::Reopen),
    },
    Tool {
        name: "set_issue_edges",
        help: "Connect different issues in the specified direction. For an existing connection supply a new labelId or null to clear.",
        key: "edges",
        required: &["sourceIssueId", "targetIssueId"],
        optional: &["labelId"],
        parse: |a| items(a).map(BoardCall::SetEdges),
    },
    Tool {
        name: "remove_issue_edges",
        help: "Remove only these directed connections.",
        key: "edges",
        required: &["sourceIssueId", "targetIssueId"],
        optional: &[],
        parse: |a| items(a).map(BoardCall::RemoveEdges),
    },
    Tool {
        name: "create_labels",
        help: "Define labels shared by issues and connections. Omit position to append.",
        key: "labels",
        required: &["name", "color"],
        optional: &["position"],
        parse: |a| items(a).map(BoardCall::CreateLabels),
    },
    Tool {
        name: "update_labels",
        help: "Rename, recolor or reorder labels everywhere. Lower positions come first.",
        key: "labels",
        required: &["labelId"],
        optional: &["name", "color", "position"],
        parse: |a| items(a).map(BoardCall::EditLabels),
    },
    Tool {
        name: "delete_labels",
        help: "Delete labels and clear their uses. Keep the issues and connections.",
        key: "labelIds",
        required: &[],
        optional: &[],
        parse: |a| items(a).map(BoardCall::DeleteLabels),
    },
    Tool {
        name: "create_boxes",
        help: "Create empty boxes. Omit position to append. Use the returned boxId in create_issues or update_issues, and path for links.",
        key: "boxes",
        required: &["name", "color"],
        optional: &["position"],
        parse: |a| items(a).map(BoardCall::CreateBoxes),
    },
    Tool {
        name: "update_boxes",
        help: "Change a box name, color or list position without moving its issues.",
        key: "boxes",
        required: &["boxId"],
        optional: &["name", "color", "position"],
        parse: |a| items(a).map(BoardCall::EditBoxes),
    },
    Tool {
        name: "delete_boxes",
        help: "Delete boxes and clear membership on all their open and closed issues. Keep the issues and connections.",
        key: "boxIds",
        required: &[],
        optional: &[],
        parse: |a| items(a).map(BoardCall::DeleteBoxes),
    },
    Tool {
        name: "set_schedule_issue_links",
        help: "Link remaining schedules to an issue or pass null to unlink. Timing and delivery stay unchanged.",
        key: "links",
        required: &["scheduleId", "issueId"],
        optional: &[],
        parse: |a| items(a).map(BoardCall::Link),
    },
];

pub(super) fn definitions() -> impl Iterator<Item = Value> {
    TOOLS.iter().map(Tool::definition)
}
pub(super) fn contains(name: &str) -> bool {
    TOOLS.iter().any(|t| t.name == name)
}
pub(super) fn parse(name: &str, args: &Value) -> Option<Result<BoardCall, String>> {
    TOOLS.iter().find(|t| t.name == name).map(|t| t.call(args))
}

impl Tool {
    fn definition(&self) -> Value {
        let string = json!({"type":"string","minLength":1});
        let mut schema =
            json!({"type":"object","properties":{},"required":[],"additionalProperties":false});
        match self.key {
            "" => {}
            "cursor" => schema["properties"]["cursor"] = string,
            key => {
                let mut item = string.clone();
                if !self.required.is_empty() {
                    item = json!({"type":"object","properties":{},"required":self.required,"additionalProperties":false});
                    for &field in self.required.iter().chain(self.optional) {
                        item["properties"][field] = match field {
                            "row" | "column" => {
                                json!({"type":"integer","minimum":i32::MIN,"maximum":i32::MAX})
                            }
                            "position" => json!({"type":"integer"}),
                            "color" => json!({"type":"string","enum":COLORS}),
                            "labelIds" => json!({"type":"array","items":string,"uniqueItems":true}),
                            "description" => json!({"type":"string"}),
                            _ if self.nullable(field) => {
                                json!({"type":["string","null"],"minLength":1})
                            }
                            _ => string.clone(),
                        };
                    }
                }
                schema["properties"][key] = json!({"type":"array","items":item,"minItems":1});
                schema["required"] = json!([key]);
            }
        }
        json!({"name":self.name,"description":self.help,"inputSchema":schema})
    }

    fn nullable(&self, field: &str) -> bool {
        matches!(
            (self.key, field),
            ("links", "issueId") | ("edges", "labelId") | ("issues", "taskId" | "boxId")
        )
    }

    fn call(&self, args: &Value) -> Result<BoardCall, String> {
        let empty = serde_json::Map::new();
        let obj = if args.is_null() {
            &empty
        } else {
            args.as_object().ok_or("Expected an object.")?
        };
        if let Some(key) = obj
            .keys()
            .find(|k| self.key.is_empty() || k.as_str() != self.key)
        {
            return Err(format!("{} does not accept {key}.", self.name));
        }
        let values = match self.key {
            "" => &[][..],
            "cursor" => match obj.get("cursor") {
                None => &[],
                Some(v) if v.as_str().is_some_and(|s| !s.trim().is_empty()) => {
                    std::slice::from_ref(v)
                }
                _ => return Err("Expected a non-empty cursor.".into()),
            },
            key => obj
                .get(key)
                .and_then(Value::as_array)
                .filter(|a| !a.is_empty())
                .ok_or_else(|| format!("Supply one or more {key}."))?
                .as_slice(),
        };
        let mut targets = HashSet::new();
        for (i, v) in values.iter().enumerate() {
            let err = |why: &str| format!("{} item {}: {why}", self.key, i + 1);
            if self.required.is_empty() {
                if v.as_str().is_none_or(|s| s.trim().is_empty())
                    || !targets.insert((v.as_str(), None))
                {
                    return Err(err("Expected a unique, non-empty ID."));
                }
                continue;
            }
            let fields = v.as_object().ok_or_else(|| err("Expected an object."))?;
            for key in self.required {
                if !fields.contains_key(*key) {
                    return Err(err(&format!("Missing {key}.")));
                }
            }
            for (name, value) in fields {
                let key = name.as_str();
                if !self.required.contains(&key) && !self.optional.contains(&key) {
                    return Err(err(&format!("Unexpected {key}.")));
                }
                if value.is_null() && !self.nullable(key)
                    || key != "description" && value.as_str().is_some_and(|s| s.trim().is_empty())
                {
                    return Err(err(&format!("Invalid {key}.")));
                }
            }
            if let Some(ids) = v["labelIds"].as_array() {
                let mut seen = HashSet::new();
                if ids.iter().any(|id| {
                    id.as_str()
                        .is_none_or(|s| s.trim().is_empty() || !seen.insert(s))
                }) {
                    return Err(err("Invalid or duplicate label ID."));
                }
            }
            if v["color"].as_str().is_some_and(|s| !COLORS.contains(&s)) {
                return Err(err("Use a color from the palette."));
            }
            if fields.contains_key("row") != fields.contains_key("column") {
                return Err(err("Supply row and column together."));
            }
            if self.name.starts_with("update_") && fields.len() < 2 {
                return Err(err("Supply changes."));
            }
            let id = self.required[0];
            if id.ends_with("Id") && !targets.insert((v[id].as_str(), v["targetIssueId"].as_str()))
            {
                return Err(err("Duplicate target."));
            }
        }
        (self.parse)(values)
    }
}

fn items<T: serde::de::DeserializeOwned>(values: &[Value]) -> Result<Vec<T>, String> {
    values
        .iter()
        .enumerate()
        .map(|(i, v)| serde_json::from_value(v.clone()).map_err(|e| format!("Item {}: {e}", i + 1)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shapes_and_partial_edits_are_checked_before_dispatch() {
        assert_eq!(definitions().count(), 16);
        assert!(parse("move_issues", &json!({})).is_none());
        for (name, args) in [
            ("get_board", json!({"botId":"other"})),
            ("get_board", json!([])),
            ("create_boxes", json!({"boxes":[]})),
            (
                "create_boxes",
                json!({"boxes":[{"name":" ","color":"pink"}]}),
            ),
            (
                "create_boxes",
                json!({"boxes":[{"name":"Review","color":"bad"}]}),
            ),
            ("update_boxes", json!({"boxes":[{"boxId":"a"}]})),
            (
                "update_boxes",
                json!({"boxes":[{"boxId":"a","name":"b"},{"boxId":"a","position":1}]}),
            ),
            ("delete_boxes", json!({"boxIds":["a","a"]})),
            ("update_issues", json!({"issues":[{"issueId":"a","row":0}]})),
            (
                "update_issues",
                json!({"issues":[{"issueId":"a","column":0}]}),
            ),
            (
                "update_issues",
                json!({"issues":[{"issueId":"a","boxId":" " }]}),
            ),
            ("list_closed_issues", json!({"cursor":""})),
            ("get_issues", json!({"issueIds":[]})),
            ("get_issues", json!({"issueIds":["a","a"]})),
            (
                "create_issues",
                json!({"issues":[{"title":"  ","row":1,"column":0}]}),
            ),
            (
                "update_issues",
                json!({"issues":[{"issueId":"a","row":0.5,"column":1}]}),
            ),
            ("reopen_issues", json!({"issues":[{"issueId":"a","row":1}]})),
            ("update_issues", json!({"issues":[{"issueId":"a"}]})),
            (
                "update_issues",
                json!({"issues":[{"issueId":"a","labelIds":["a","a"]}]}),
            ),
            (
                "update_issues",
                json!({"issues":[{"issueId":"a","title":null}]}),
            ),
            (
                "create_labels",
                json!({"labels":[{"name":"x","color":"not-a-color"}]}),
            ),
            (
                "set_schedule_issue_links",
                json!({"links":[{"scheduleId":"a"}]}),
            ),
            (
                "remove_issue_edges",
                json!({"edges":[{"sourceIssueId":"a","targetIssueId":"b","labelId":"x"}]}),
            ),
            (
                "set_issue_edges",
                json!({"edges":[{"sourceIssueId":"a","targetIssueId":"b"},{"sourceIssueId":"a","targetIssueId":"b"}]}),
            ),
        ] {
            assert!(parse(name, &args).unwrap().is_err(), "{name} {args}");
        }
        let BoardCall::Edit(edits) = parse(
            "update_issues",
            &json!({"issues":[{"issueId":"x","taskId":null},{"issueId":"y","description":""}]}),
        )
        .unwrap()
        .unwrap() else {
            panic!()
        };
        assert_eq!(edits[0].task_id, Some(None));
        assert_eq!(edits[1].task_id, None);
    }

    #[test]
    fn issue_edits_distinguish_moving_assigning_and_leaving_a_box() {
        let BoardCall::Edit(edits) = parse(
            "update_issues",
            &json!({"issues":[
                {"issueId":"a","row":0,"column":1},
                {"issueId":"b","boxId":"review"},
                {"issueId":"c","boxId":null}
            ]}),
        )
        .unwrap()
        .unwrap() else {
            panic!()
        };
        assert_eq!(
            (edits[0].row, edits[0].column, &edits[0].box_id),
            (Some(0), Some(1), &None)
        );
        assert_eq!(edits[1].box_id, Some(Some("review".into())));
        assert_eq!(edits[2].box_id, Some(None));
    }
}
