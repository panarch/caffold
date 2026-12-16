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
    Update(BoardUpdate),
    CreateLists(Vec<NewList>),
    DeleteLists(Vec<String>),
    CreateBoxes(Vec<NewBox>),
    DeleteBoxes(Vec<String>),
    Reopen(Vec<ReopenIssue>),
    Close(Vec<String>),
    CreateLabels(Vec<NewLabel>),
    DeleteLabels(Vec<String>),
    Link(Vec<Link>),
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NewIssue {
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub label_ids: Vec<String>,
    pub task_id: Option<String>,
    #[serde(flatten)]
    pub target: IssueTarget,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReopenIssue {
    pub issue_id: String,
    #[serde(flatten)]
    pub target: IssueTarget,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(
    untagged,
    rename_all_fields = "camelCase",
    deny_unknown_fields,
    expecting = "Supply integer row and column with optional boxId, or listId with optional zero-based listPosition."
)]
pub(crate) enum IssueTarget {
    Card {
        row: i32,
        column: i32,
        #[serde(default, deserialize_with = "nullable")]
        box_id: Option<Option<String>>,
    },
    List {
        list_id: String,
        list_position: Option<usize>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EditIssue {
    pub issue_id: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub label_ids: Option<Vec<String>>,
    #[serde(default, deserialize_with = "nullable")]
    pub task_id: Option<Option<String>>,
    #[serde(flatten)]
    pub placement: PlacementEdit,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(
    untagged,
    rename_all_fields = "camelCase",
    deny_unknown_fields,
    expecting = "Check integer row and column, string boxId or listId, and zero-based integer listPosition."
)]
pub(crate) enum PlacementEdit {
    Move(IssueTarget),
    Reorder {
        list_position: usize,
    },
    Current {
        #[serde(default, deserialize_with = "nullable")]
        box_id: Option<Option<String>>,
    },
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

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct NewList {
    pub name: String,
    pub color: String,
    pub position: Option<i64>,
    pub row: i32,
    pub column: i32,
    pub row_span: i64,
    #[serde(default)]
    pub join_left: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct EditList {
    pub list_id: String,
    pub name: Option<String>,
    pub color: Option<String>,
    pub position: Option<i64>,
    pub row: Option<i32>,
    pub column: Option<i32>,
    pub row_span: Option<i64>,
    pub join_left: Option<bool>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct BoardUpdate {
    pub issues: Vec<EditIssue>,
    pub lists: Vec<EditList>,
    pub boxes: Vec<EditBox>,
    pub labels: Vec<EditLabel>,
    pub set_edges: Vec<Edge>,
    pub remove_edges: Vec<Edge>,
}

// Missing preserves the old reference. Explicit null removes it.
fn nullable<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}

type BatchParser = fn(&[Value]) -> Result<BoardCall, String>;

struct Tool {
    name: &'static str,
    help: &'static str,
    batch: Batch,
    parse: BatchParser,
}

struct Batch {
    key: &'static str,
    required: &'static [&'static str],
    optional: &'static [&'static str],
}

const TOOLS: &[Tool] = &[
    Tool {
        name: "get_board",
        help: "Read this bot's open issues, directed edges, all labels, all boxes and lists \
            (including empty ones), list membership and order with paths and linked Tasks \
            and remaining schedules. Use get_issues for descriptions and closed \
            neighbors.",
        batch: Batch {
            key: "",
            required: &[],
            optional: &[],
        },
        parse: |_| Ok(BoardCall::Board),
    },
    Tool {
        name: "list_closed_issues",
        help: "Read this bot's latest 20 closed issues. Use nextCursor as cursor for older \
            issues.",
        batch: Batch {
            key: "cursor",
            required: &[],
            optional: &[],
        },
        parse: |a| {
            Ok(BoardCall::Closed(
                a.first().and_then(Value::as_str).map(str::to_owned),
            ))
        },
    },
    Tool {
        name: "get_issues",
        help: "Read open or closed issues in order, including Markdown and incoming and \
            outgoing connections.",
        batch: Batch {
            key: "issueIds",
            required: &[],
            optional: &[],
        },
        parse: |a| items(a).map(BoardCall::Issues),
    },
    Tool {
        name: "create_issues",
        help: "Create issues with row and column or listId and optional final zero-based \
            listPosition (default append). Row increases down, column right from (0,0). \
            Negative coordinates are allowed. Description is Markdown. Optional boxId \
            assigns one box. A linked regular Task is independent of subscriptions.",
        batch: Batch {
            key: "issues",
            required: &["title"],
            optional: &[
                "description",
                "labelIds",
                "taskId",
                "boxId",
                "row",
                "column",
                "listId",
                "listPosition",
            ],
        },
        parse: |a| items(a).map(BoardCall::Create),
    },
    Tool {
        name: "close_issues",
        help: "Close open issues. Clear their cells, boxes and lists and compact list order \
            and retain connections, Tasks and schedules.",
        batch: Batch {
            key: "issueIds",
            required: &[],
            optional: &[],
        },
        parse: |a| items(a).map(BoardCall::Close),
    },
    Tool {
        name: "reopen_issues",
        help: "Reopen each issue with a new row and column (optional boxId), or listId and \
            optional final zero-based listPosition.",
        batch: Batch {
            key: "issues",
            required: &["issueId"],
            optional: &["row", "column", "boxId", "listId", "listPosition"],
        },
        parse: |a| items(a).map(BoardCall::Reopen),
    },
    Tool {
        name: "create_labels",
        help: "Define labels shared by issues and connections. Omit position to append.",
        batch: Batch {
            key: "labels",
            required: &["name", "color"],
            optional: &["position"],
        },
        parse: |a| items(a).map(BoardCall::CreateLabels),
    },
    Tool {
        name: "delete_labels",
        help: "Delete labels and clear their uses. Keep the issues and connections.",
        batch: Batch {
            key: "labelIds",
            required: &[],
            optional: &[],
        },
        parse: |a| items(a).map(BoardCall::DeleteLabels),
    },
    Tool {
        name: "create_lists",
        help: "Create ordered lists, including empty ones. Reserve one column from (row, \
            column) and rowSpan rows (at least two). Position controls menu order only. \
            Set joinLeft (default false) to share the gap with the adjacent list to the left \
            when both start on the same row and have equal rowSpan. \
            Use returned IDs and paths.",
        batch: Batch {
            key: "lists",
            required: &["name", "color", "row", "column", "rowSpan"],
            optional: &["position", "joinLeft"],
        },
        parse: |a| items(a).map(BoardCall::CreateLists),
    },
    Tool {
        name: "delete_lists",
        help: "Delete empty lists only. Move all members out with update_board first.",
        batch: Batch {
            key: "listIds",
            required: &[],
            optional: &[],
        },
        parse: |a| items(a).map(BoardCall::DeleteLists),
    },
    Tool {
        name: "create_boxes",
        help: "Create empty boxes. Omit position to append. Use the returned boxId in \
            create_issues or update_board, and path for links.",
        batch: Batch {
            key: "boxes",
            required: &["name", "color"],
            optional: &["position"],
        },
        parse: |a| items(a).map(BoardCall::CreateBoxes),
    },
    Tool {
        name: "delete_boxes",
        help: "Delete boxes and clear membership on their issues. Keep the issues and \
            connections.",
        batch: Batch {
            key: "boxIds",
            required: &[],
            optional: &[],
        },
        parse: |a| items(a).map(BoardCall::DeleteBoxes),
    },
    Tool {
        name: "set_schedule_issue_links",
        help: "Link remaining schedules to an issue or pass null to unlink. Timing and \
            delivery stay unchanged.",
        batch: Batch {
            key: "links",
            required: &["scheduleId", "issueId"],
            optional: &[],
        },
        parse: |a| items(a).map(BoardCall::Link),
    },
];

const UPDATE: &str = "update_board";
const EDITS: &[Batch] = &[
    Batch {
        key: "issues",
        required: &["issueId"],
        optional: &[
            "title",
            "description",
            "taskId",
            "labelIds",
            "boxId",
            "row",
            "column",
            "listId",
            "listPosition",
        ],
    },
    Batch {
        key: "lists",
        required: &["listId"],
        optional: &[
            "name", "color", "position", "row", "column", "rowSpan", "joinLeft",
        ],
    },
    Batch {
        key: "boxes",
        required: &["boxId"],
        optional: &["name", "color", "position"],
    },
    Batch {
        key: "labels",
        required: &["labelId"],
        optional: &["name", "color", "position"],
    },
    Batch {
        key: "setEdges",
        required: &["sourceIssueId", "targetIssueId"],
        optional: &["labelId"],
    },
    Batch {
        key: "removeEdges",
        required: &["sourceIssueId", "targetIssueId"],
        optional: &[],
    },
];

pub(super) fn definitions() -> impl Iterator<Item = Value> {
    const HELP: &str = "Atomically edit one or more nonempty arrays. Use row and column together for \
        a cell, or listId for a list (clears box). listPosition is a final zero-based \
        slot, omitted arrivals append. Swaps are allowed. Omitted fields stay \
        unchanged. Clear with description \"\", taskId or boxId null, labelIds []. \
        lists[].joinLeft toggles the left boundary and follows the list even without a matching neighbor. \
        Existing directed edges require labelId (null clears it).";

    TOOLS
        .iter()
        .map(|t| definition(t.name, t.help, std::slice::from_ref(&t.batch)))
        .chain(std::iter::once_with(|| definition(UPDATE, HELP, EDITS)))
}

pub(super) fn contains(name: &str) -> bool {
    name == UPDATE || TOOLS.iter().any(|t| t.name == name)
}

pub(super) fn parse(name: &str, args: &Value) -> Option<Result<BoardCall, String>> {
    if name == UPDATE {
        return Some(parse_update(args).map(BoardCall::Update));
    }
    TOOLS.iter().find(|t| t.name == name).map(|t| t.call(args))
}

fn parse_update(args: &Value) -> Result<BoardUpdate, String> {
    let obj = args
        .as_object()
        .filter(|o| !o.is_empty())
        .ok_or("Supply at least one nonempty array.")?;

    let mut update = BoardUpdate::default();
    for (key, value) in obj {
        let batch = EDITS
            .iter()
            .find(|b| b.key == key)
            .ok_or_else(|| format!("Unknown update_board field {key}."))?;
        let values = value
            .as_array()
            .filter(|a| !a.is_empty())
            .ok_or_else(|| format!("Supply one or more {key}."))?;
        batch.validate(values, true)?;

        let context = |err: String| format!("{key} {err}");
        match key.as_str() {
            "issues" => update.issues = items(values).map_err(context)?,
            "lists" => update.lists = items(values).map_err(context)?,
            "boxes" => update.boxes = items(values).map_err(context)?,
            "labels" => update.labels = items(values).map_err(context)?,
            "setEdges" => update.set_edges = items(values).map_err(context)?,
            "removeEdges" => update.remove_edges = items(values).map_err(context)?,
            _ => unreachable!(),
        }
    }
    Ok(update)
}

fn definition(name: &str, help: &str, batches: &[Batch]) -> Value {
    let mut schema = json!({
        "type": "object",
        "properties": {},
        "required": [],
        "additionalProperties": false
    });
    if name == UPDATE {
        schema["minProperties"] = json!(1);
    }

    for batch in batches {
        if batch.key.is_empty() {
            continue;
        }
        schema["properties"][batch.key] = batch.schema();
        if name != UPDATE && batch.key != "cursor" {
            schema["required"] = json!([batch.key]);
        }
    }

    json!({"name":name,"description":help,"inputSchema":schema})
}

impl Tool {
    fn call(&self, args: &Value) -> Result<BoardCall, String> {
        let empty = serde_json::Map::new();
        let obj = if args.is_null() {
            &empty
        } else {
            args.as_object().ok_or("Expected an object.")?
        };
        if let Some(key) = obj
            .keys()
            .find(|k| self.batch.key.is_empty() || k.as_str() != self.batch.key)
        {
            return Err(format!("{} does not accept {key}.", self.name));
        }

        let values = match self.batch.key {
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
        self.batch.validate(values, false)?;
        (self.parse)(values)
    }
}

impl Batch {
    fn schema(&self) -> Value {
        let string = json!({"type":"string","minLength":1});
        if self.key == "cursor" {
            return string;
        }

        let mut item = string.clone();
        if !self.required.is_empty() {
            item = json!({
                "type": "object",
                "properties": {},
                "required": self.required,
                "additionalProperties": false
            });
            for &field in self.required.iter().chain(self.optional) {
                item["properties"][field] = match field {
                    "row" | "column" => {
                        json!({"type":"integer","minimum":i32::MIN,"maximum":i32::MAX})
                    }
                    "joinLeft" => json!({"type":"boolean"}),
                    "rowSpan" => json!({"type":"integer","minimum":2}),
                    "listPosition" => json!({"type":"integer","minimum":0}),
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
        json!({"type":"array","items":item,"minItems":1})
    }

    fn nullable(&self, field: &str) -> bool {
        matches!(
            (self.key, field),
            ("links", "issueId") | ("setEdges", "labelId") | ("issues", "taskId" | "boxId")
        )
    }

    fn validate(&self, values: &[Value], edit: bool) -> Result<(), String> {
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

            if self.key == "issues" {
                let cell = fields.contains_key("row");
                let list = fields.contains_key("listId");
                let position = fields.contains_key("listPosition");
                if !edit && !cell && !list {
                    return Err(err("Supply row and column or listId."));
                }
                if (list || position) && (cell || fields.contains_key("boxId")) {
                    return Err(err("Choose either a cell with optional boxId or a list."));
                }
                if v["listPosition"].as_i64().is_some_and(|p| p < 0) {
                    return Err(err("listPosition starts at zero."));
                }
            }
            if v["rowSpan"].as_i64().is_some_and(|n| n < 2) {
                return Err(err("rowSpan must be at least 2."));
            }
            if edit && fields.len() < 2 {
                return Err(err("Supply changes."));
            }

            let id = self.required[0];
            if id.ends_with("Id") && !targets.insert((v[id].as_str(), v["targetIssueId"].as_str()))
            {
                return Err(err("Duplicate target."));
            }
        }
        Ok(())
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
    fn left_join_requires_a_boolean_when_supplied() {
        let create = definitions().find(|d| d["name"] == "create_lists").unwrap();
        let list = &create["inputSchema"]["properties"]["lists"]["items"];
        assert_eq!(list["properties"]["joinLeft"]["type"], "boolean");
        let bad = json!({"lists":[{
            "name":"Queue","row":0,"column":0,"rowSpan":2,"color":"blue","joinLeft":1
        }]});
        assert!(parse("create_lists", &bad).unwrap().is_err());

        let update = definitions().find(|d| d["name"] == "update_board").unwrap();
        let edit = &update["inputSchema"]["properties"]["lists"]["items"];
        assert_eq!(edit["properties"]["joinLeft"]["type"], "boolean");
        let null = json!({"lists":[{"listId":"l","joinLeft":null}]});
        assert!(parse("update_board", &null).unwrap().is_err());
        let text = json!({"lists":[{"listId":"l","joinLeft":"false"}]});
        assert!(parse("update_board", &text).unwrap().is_err());
    }

    #[test]
    fn shapes_and_partial_edits_are_checked_before_dispatch() {
        assert_eq!(definitions().count(), 14);
        assert!(parse("move_issues", &json!({})).is_none());
        for old in [
            "update_issues",
            "update_boxes",
            "update_labels",
            "set_issue_edges",
            "remove_issue_edges",
        ] {
            assert!(!contains(old));
            assert!(parse(old, &json!({})).is_none());
        }

        for (name, args) in [
            ("update_board", json!({})),
            ("update_board", json!({"lists":[]})),
            (
                "update_board",
                json!({"lists":[{"listId":"l","rowSpan":1}]}),
            ),
            ("update_board", json!({"lists":[{"listId":"l","row":1}]})),
            (
                "update_board",
                json!({"issues":[{"issueId":"i","listId":null}]}),
            ),
            (
                "update_board",
                json!({"issues":[{"issueId":"i","listPosition":null}]}),
            ),
            (
                "update_board",
                json!({"issues":[{"issueId":"i","listPosition":-1}]}),
            ),
            (
                "update_board",
                json!({"issues":[{"issueId":"i","listId":"l","boxId":null}]}),
            ),
            (
                "update_board",
                json!({"issues":[{"issueId":"i","listId":"l","row":1,"column":1}]}),
            ),
            (
                "update_board",
                json!({"lists":[{"listId":"l","position":false}]}),
            ),
            ("update_board", json!({"botId":"elsewhere"})),
            ("reopen_issues", json!({"issues":[{"issueId":"i"}]})),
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
            ("update_board", json!({"boxes":[{"boxId":"a"}]})),
            (
                "update_board",
                json!({"boxes":[{"boxId":"a","name":"b"},{"boxId":"a","position":1}]}),
            ),
            ("delete_boxes", json!({"boxIds":["a","a"]})),
            ("update_board", json!({"issues":[{"issueId":"a","row":0}]})),
            (
                "update_board",
                json!({"issues":[{"issueId":"a","column":0}]}),
            ),
            (
                "update_board",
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
                "update_board",
                json!({"issues":[{"issueId":"a","row":0.5,"column":1}]}),
            ),
            ("reopen_issues", json!({"issues":[{"issueId":"a","row":1}]})),
            ("update_board", json!({"issues":[{"issueId":"a"}]})),
            (
                "update_board",
                json!({"issues":[{"issueId":"a","labelIds":["a","a"]}]}),
            ),
            (
                "update_board",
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
                "update_board",
                json!({"removeEdges":[{"sourceIssueId":"a","targetIssueId":"b","labelId":"x"}]}),
            ),
            (
                "update_board",
                json!({"setEdges":[{"sourceIssueId":"a","targetIssueId":"b"},{"sourceIssueId":"a","targetIssueId":"b"}]}),
            ),
        ] {
            assert!(parse(name, &args).unwrap().is_err(), "{name} {args}");
        }
        let BoardCall::Update(BoardUpdate { issues: edits, .. }) = parse(
            "update_board",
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
    fn malformed_destinations_cannot_fall_back_to_a_title_only_edit() {
        let member = json!({"issues":[{"issueId":"i","title":"X","listId":false}]});
        assert!(parse("update_board", &member).unwrap().is_err());

        let slot = json!({"issues":[{"issueId":"i","title":"X","listPosition":"0"}]});
        let error = parse("update_board", &slot).unwrap().unwrap_err();
        assert!(error.contains("listPosition"), "{error}");

        let card = json!({"issues":[{"issueId":"i","title":"X","row":0,"column":2147483648_i64}]});
        assert!(parse("update_board", &card).unwrap().is_err());

        let boxed = json!({"issues":[{"issueId":"i","title":"X","boxId":42}]});
        assert!(parse("update_board", &boxed).unwrap().is_err());
    }

    #[test]
    fn issue_edits_distinguish_moving_assigning_and_leaving_a_box() {
        let BoardCall::Update(BoardUpdate { issues: edits, .. }) = parse(
            "update_board",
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
            edits[0].placement,
            PlacementEdit::Move(IssueTarget::Card {
                row: 0,
                column: 1,
                box_id: None,
            })
        );
        assert_eq!(
            edits[1].placement,
            PlacementEdit::Current {
                box_id: Some(Some("review".into()))
            }
        );
        assert_eq!(
            edits[2].placement,
            PlacementEdit::Current { box_id: Some(None) }
        );
    }
}
