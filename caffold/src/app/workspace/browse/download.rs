use std::{io, time::SystemTime};

use axum::{
    body::{Body, Bytes},
    extract::{Query, State},
    http::{HeaderMap, HeaderValue, header},
    response::{IntoResponse, Response},
};
use chrono::{DateTime, Utc};
use futures_util::{Stream, stream};
use tokio::io::AsyncReadExt;

use crate::{
    app::{
        content_disposition::attachment_disposition,
        error::ApiError,
        workspace::{PathQuery, WorkspaceState},
    },
    fs::DownloadFile,
};

const DOWNLOAD_CHUNK_BYTES: usize = 64 * 1024;

pub(super) async fn download(
    State(state): State<WorkspaceState>,
    Query(query): Query<PathQuery>,
) -> Result<Response, ApiError> {
    let download = state.fs.open_download(&query.path)?;
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    headers.insert(header::CONTENT_LENGTH, HeaderValue::from(download.size));
    headers.insert(
        header::CONTENT_DISPOSITION,
        attachment_disposition(&download.name),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if let Some(modified) = download.modified.and_then(http_date) {
        headers.insert(header::LAST_MODIFIED, modified);
    }

    Ok((headers, Body::from_stream(file_chunks(download))).into_response())
}

// The time as an HTTP date, the form `Last-Modified` carries: whole seconds in
// GMT, such as `Fri, 14 Nov 2025 09:30:05 GMT`.
fn http_date(time: SystemTime) -> Option<HeaderValue> {
    let date = DateTime::<Utc>::from(time).format("%a, %d %b %Y %H:%M:%S GMT");
    HeaderValue::from_str(&date.to_string()).ok()
}

// The stream stops at the size the response announced, so a file that grows
// while it downloads cannot overrun its Content-Length.
fn file_chunks(download: DownloadFile) -> impl Stream<Item = io::Result<Bytes>> {
    let reader = tokio::fs::File::from_std(download.file).take(download.size);
    stream::try_unfold(reader, |mut reader| async move {
        let mut chunk = vec![0; DOWNLOAD_CHUNK_BYTES];
        let read = reader.read(&mut chunk).await?;
        if read == 0 {
            return Ok(None);
        }
        chunk.truncate(read);
        Ok(Some((Bytes::from(chunk), reader)))
    })
}

#[cfg(test)]
mod tests {
    use std::{
        path::Path,
        sync::Arc,
        time::{Duration, UNIX_EPOCH},
    };

    use axum::{
        Router,
        body::to_bytes,
        http::{Request, StatusCode},
    };
    use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
    use serde_json::Value;
    use tower::ServiceExt;

    use super::super::router;
    use super::*;
    use crate::fs::RootedFs;

    fn app(root: &Path) -> Router {
        router().with_state(WorkspaceState::new(Arc::new(RootedFs::new(root).unwrap())))
    }

    async fn request(app: Router, uri: &str) -> Response {
        app.oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn download_streams_the_whole_file_as_an_attachment() {
        let root = tempfile::tempdir().unwrap();
        let bytes = [
            &[0, 159, 146, 150][..],
            &vec![b'a'; DOWNLOAD_CHUNK_BYTES * 2 + 1],
        ]
        .concat();
        std::fs::write(root.path().join("보고서 \"최종\".bin"), &bytes).unwrap();
        let path = utf8_percent_encode("보고서 \"최종\".bin", NON_ALPHANUMERIC);

        let response = request(app(root.path()), &format!("/api/download?path={path}")).await;

        assert_eq!(response.status(), StatusCode::OK);
        let headers = response.headers();
        assert_eq!(headers[header::CONTENT_TYPE], "application/octet-stream");
        assert_eq!(headers[header::CONTENT_LENGTH], bytes.len().to_string());
        assert_eq!(
            headers[header::CONTENT_DISPOSITION],
            "attachment; filename=\"___ ____.bin\"; \
             filename*=UTF-8''%EB%B3%B4%EA%B3%A0%EC%84%9C%20%22%EC%B5%9C%EC%A2%85%22.bin"
        );
        assert_eq!(headers[header::CACHE_CONTROL], "no-store");
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        assert_eq!(body, bytes);
    }

    #[tokio::test]
    async fn download_names_when_the_file_last_changed() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("report.pdf");
        std::fs::write(&path, b"%PDF").unwrap();
        std::fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(UNIX_EPOCH + Duration::from_millis(1_763_112_605_750))
            .unwrap();

        let response = request(app(root.path()), "/api/download?path=report.pdf").await;

        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers()[header::LAST_MODIFIED],
            "Fri, 14 Nov 2025 09:30:05 GMT"
        );
    }

    #[tokio::test]
    async fn download_answers_a_directory_with_a_json_error() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir(root.path().join("dist")).unwrap();

        let response = request(app(root.path()), "/api/download?path=dist").await;

        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        let body = to_bytes(response.into_body(), 64 * 1024).await.unwrap();
        let body: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(body["error"]["code"], "is_directory");
    }
}
