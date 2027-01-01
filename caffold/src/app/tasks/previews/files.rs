//! A separate origin, without Caffold routes, SPA fallback or directory listings.
use super::{BrowserAuth, valid_id};
use crate::{app::regular_file::open_resolved, task_store::TaskStore};
use axum::{
    Router,
    extract::State,
    http::{StatusCode, Uri, header},
    middleware::map_response,
    response::{IntoResponse, Response},
    routing::get,
};
use percent_encoding::percent_decode_str;
use std::{
    io::{self, Read},
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
};
use tokio::{net::TcpListener, sync::broadcast};

fn router(root: PathBuf, store: TaskStore) -> Router {
    Router::new().fallback(get(file)).with_state((root, store))
}

pub(super) fn serve(
    auth: BrowserAuth,
    listener: TcpListener,
    root: PathBuf,
    store: TaskStore,
    mut shutdown: broadcast::Receiver<()>,
) {
    let router = auth
        .protect(router(root, store))
        .layer(map_response(preview_headers));

    tokio::spawn(async move {
        if let Err(error) = axum::serve(listener, router)
            .with_graceful_shutdown(async move {
                let _ = shutdown.recv().await;
            })
            .await
        {
            tracing::error!(%error, "Preview server stopped");
        }
    });
}

async fn file(State((root, store)): State<(PathBuf, TaskStore)>, uri: Uri) -> Response {
    let result = tokio::task::spawn_blocking(move || read(&root, &store, uri.path())).await;

    match result.unwrap_or(Err(StatusCode::INTERNAL_SERVER_ERROR)) {
        Ok((mime, bytes)) => ([(header::CONTENT_TYPE, mime)], bytes).into_response(),
        Err(code) => (code, code.to_string()).into_response(),
    }
}

async fn preview_headers(mut response: Response) -> Response {
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    response.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        header::HeaderValue::from_static("nosniff"),
    );
    response
}

fn read(root: &Path, store: &TaskStore, path: &str) -> Result<(&'static str, Vec<u8>), StatusCode> {
    let (id, relative) = preview_path(path)?;
    let registered = store
        .read(|tables| tables.preview(id))
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    if registered.is_none() {
        return Err(StatusCode::NOT_FOUND);
    }

    let bytes = contents(root, &relative).map_err(|_| StatusCode::NOT_FOUND)?;
    let mime = mime_guess::from_path(&relative)
        .first_raw()
        .unwrap_or("application/octet-stream");
    Ok((mime, bytes))
}

fn preview_path(path: &str) -> Result<(&str, PathBuf), StatusCode> {
    let (id, rest) = path
        .strip_prefix('/')
        .and_then(|p| p.split_once('/'))
        .ok_or(StatusCode::NOT_FOUND)?;
    if !valid_id(id) {
        return Err(StatusCode::NOT_FOUND);
    }

    let file = if rest.is_empty() { "index.html" } else { rest };
    let mut relative = PathBuf::from(id);
    for part in file.split('/') {
        let name = percent_decode_str(part)
            .decode_utf8()
            .map_err(|_| StatusCode::NOT_FOUND)?;
        if matches!(&*name, "" | "." | "..") || name.contains(['/', '\\', '\0', '%']) {
            return Err(StatusCode::NOT_FOUND);
        }
        relative.push(&*name);
    }
    Ok((id, relative))
}

fn contents(root: &Path, relative: &Path) -> io::Result<Vec<u8>> {
    let mut file = open_resolved(root, relative)?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.nlink() != 1 {
        return Err(io::Error::other("Expected a regular file"));
    }
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_store::Preview;
    use chrono::Utc;
    use reqwest::Client;
    use std::{fs, os::unix::fs::symlink};
    use tokio::sync::broadcast;
    use uuid::Uuid;

    #[tokio::test]
    async fn preview_http_serves_current_files_until_the_row_is_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let store = TaskStore::memory().unwrap();
        let id = Uuid::new_v4().to_string();
        let site = root.join(&id);
        fs::create_dir_all(site.join("assets")).unwrap();
        fs::write(site.join("index.html"), "<link href='assets/test.css'>").unwrap();
        let css = site.join("assets/test.css");
        fs::write(&css, "old").unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let url = format!("{base}/{id}/");
        let (shutdown, receiver) = broadcast::channel(1);

        let (auth, _) = BrowserAuth::open(&root, 5178).unwrap();
        let cookie = auth.test_cookie();
        serve(auth, listener, root.clone(), store.clone(), receiver);

        let guest = Client::new();
        for request in [guest.get(&url), guest.head(&url)] {
            let response = request.send().await.unwrap();
            assert_eq!(response.status(), 401);
            assert_eq!(response.headers()["cache-control"], "no-store");
            assert_eq!(response.headers()["x-content-type-options"], "nosniff");
            assert!(response.bytes().await.unwrap().is_empty());
        }

        let client = Client::builder()
            .default_headers([(header::COOKIE, cookie)].into_iter().collect())
            .build()
            .unwrap();
        assert_eq!(client.get(&url).send().await.unwrap().status(), 404);

        let preview = Preview {
            preview_id: id.clone(),
            task_id: "task".into(),
            title: "Page".into(),
            description: String::new(),
            created_at: Utc::now().naive_utc(),
        };
        store.transaction(|t| t.insert_preview(&preview)).unwrap();

        let response = client.get(&url).send().await.unwrap();
        assert_eq!(response.headers()["cache-control"], "no-store");
        assert_eq!(response.headers()["content-type"], "text/html");
        assert!(response.text().await.unwrap().contains("assets/test.css"));

        let asset = format!("{url}assets/test.css");
        let head = client.head(&asset).send().await.unwrap();
        assert_eq!(head.headers()["content-type"], "text/css");
        assert!(head.bytes().await.unwrap().is_empty());
        let response = client.get(&asset).send().await.unwrap();
        assert_eq!(response.text().await.unwrap(), "old");

        fs::write(&css, "changed").unwrap();
        let response = client.get(&asset).send().await.unwrap();
        assert_eq!(response.text().await.unwrap(), "changed");

        for path in ["/api/health", "/api/tasks", "/"] {
            let response = client.get(format!("{base}{path}")).send().await.unwrap();
            assert_eq!(response.status(), 404, "{path}");
        }
        assert_eq!(client.post(&url).send().await.unwrap().status(), 403);

        fs::write(root.join("outside"), "private").unwrap();
        symlink(root.join("outside"), site.join("link")).unwrap();
        symlink(&root, site.join("escape")).unwrap();
        for path in [
            "missing",
            "assets/",
            "link",
            "escape/outside",
            "../outside",
            "%2E%2E/outside",
            "..%2Foutside",
            "%252e%252e/outside",
            "%5coutside",
            "%00",
        ] {
            assert_eq!(
                read(&root, &store, &format!("/{id}/{path}")).unwrap_err(),
                StatusCode::NOT_FOUND,
                "{path}"
            );
        }

        store.transaction(|t| t.delete_preview(&id)).unwrap();
        assert_eq!(client.get(&url).send().await.unwrap().status(), 404);
        let missing = client.get(&asset).send().await.unwrap();
        assert_eq!(missing.status(), 404);
        assert_eq!(missing.text().await.unwrap(), "404 Not Found");
        shutdown.send(()).unwrap();
    }
}
