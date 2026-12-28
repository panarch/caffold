pub(super) mod v10;
pub(super) mod v11;
pub(super) mod v12;
pub(super) mod v13;
pub(super) mod v14;
pub(super) mod v15;
pub(super) mod v16;
pub(super) mod v17;
pub(super) mod v18;
pub(super) mod v19;
pub(super) mod v20;
pub(super) mod v21;
pub(super) mod v22;
pub(super) mod v23;
pub(super) mod v24;
pub(super) mod v25;
pub(super) mod v26;
pub(super) mod v27;
pub(super) mod v28;
pub(super) mod v29;
pub(super) mod v30;
pub(super) mod v31;
pub(super) mod v32;
pub(super) mod v33;
pub(super) mod v34;
pub(super) mod v35;
pub(super) mod v5;
pub(super) mod v6;
pub(super) mod v7;
pub(super) mod v8;
pub(super) mod v9;

use gluesql::{
    core::{
        data::Schema,
        query_builder::{Execute, table},
        store::{GStore, GStoreMut, Planner},
    },
    prelude::Glue,
};
use std::collections::BTreeSet;

use crate::task_store::{Result, TaskStoreError};

pub(super) fn create_table<S>(
    glue: &mut Glue<S>,
    table_name: &'static str,
    column_definitions: &[&str],
) -> Result<()>
where
    S: GStore + GStoreMut + Planner,
{
    let mut query = table(table_name).create_table();
    for definition in column_definitions {
        query = query.add_column(*definition);
    }
    query.execute(glue)?;
    Ok(())
}

fn validate_table<S>(glue: &Glue<S>, table_name: &str, column_definitions: &[&str]) -> Result<()>
where
    S: GStore + GStoreMut + Planner,
{
    let actual = glue
        .storage
        .fetch_schema(table_name)?
        .ok_or(TaskStoreError::IncompleteSchema)?;
    let expected = Schema::from_ddl(&format!(
        "CREATE TABLE {table_name} ({});",
        column_definitions.join(", ")
    ))?;
    if actual.column_defs != expected.column_defs {
        return Err(TaskStoreError::InvalidSchemaTable(table_name.to_string()));
    }
    Ok(())
}

fn validate_table_names<S, const N: usize>(glue: &Glue<S>, expected: [&str; N]) -> Result<()>
where
    S: GStore + GStoreMut + Planner,
{
    let actual = glue
        .storage
        .fetch_all_schemas()?
        .into_iter()
        .map(|schema| schema.table_name)
        .collect::<BTreeSet<_>>();
    let expected = expected
        .into_iter()
        .map(str::to_string)
        .collect::<BTreeSet<_>>();
    if actual != expected {
        return Err(TaskStoreError::IncompleteSchema);
    }
    Ok(())
}
