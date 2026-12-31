//! Reads a whole file for a viewer to show, as text or as bytes. Each kind of
//! viewer accepts its own file types and size limit; a download is the file as
//! it is and lives with `RootedFs::open_download` instead. A video is not read
//! but streamed from its file, so it has no size limit.
//!
//! Opening a file runs every check that does not need its contents and names
//! the file's version, so a viewer that already shows that version need not
//! read it again. It also refuses text over the limit, reading only the file's
//! beginning to tell whether it is text at all. An image, document or video can
//! also be read one part at a time. An image can also come from a blob git
//! keeps, named by its id, which is also its version. A text file can be read
//! against a git base, which adds where its lines differ from that base.

use std::{
    fs,
    io::{Read, Seek, SeekFrom},
    path::Path,
    time::UNIX_EPOCH,
};

use serde::Serialize;

use super::{
    FsError, ResolvedPath, RootedFs, modified_ms, relative_path_string,
    syntax::{self, LineSpans},
};
use crate::git;

pub const MAX_FILE_BYTES: u64 = 1024 * 1024;
pub const MAX_IMAGE_BYTES: u64 = 10 * 1024 * 1024;
const MAX_DOCUMENT_BYTES: u64 = 100 * 1024 * 1024;
/// How much of a file too large to show as text is read to tell whether it is
/// text at all.
const BINARY_CHECK_BYTES: u64 = 8 * 1024;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileResponse {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub modified_ms: Option<u64>,
    pub language: String,
    pub content: String,
    pub syntax_spans: Option<Vec<LineSpans>>,
    /// Where the file differs from the base it was opened against, when one
    /// was asked for and git compared the same contents this read.
    pub line_changes: Option<FileLineChanges>,
}

/// The lines a file adds since its base, as first and last line, and each
/// place it removed lines, as the line they followed (0 before the first).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileLineChanges {
    pub added: Vec<(u64, u64)>,
    pub removed_after: Vec<u64>,
}

/// A file a viewer shows as bytes, with the Content-Type its extension names.
#[derive(Debug)]
pub struct FileBytes {
    pub content_type: &'static str,
    pub body: FileBody,
}

#[derive(Debug)]
pub enum FileBody {
    Read(Vec<u8>),
    /// A video's file, at the first byte to send, and how many bytes to send.
    Streamed {
        file: fs::File,
        len: u64,
    },
}

/// A text file opened for a viewer and not read yet, and the base it is
/// compared with, if one was asked for and git can compare the file there.
pub struct OpenedText {
    opened: Opened,
    changes: Option<ChangeBase>,
}

/// Where git compares a text file from: the file in its repository, the base,
/// and whether git tracks the file at all.
struct ChangeBase {
    repository: git::Repository,
    repo_relative_path: String,
    base: git::DiffBase,
    untracked: bool,
}

/// An image, document or video opened for a viewer and not read yet.
pub struct OpenedBinary {
    source: BinarySource,
    content_type: &'static str,
}

enum BinarySource {
    File(Opened),
    Video(Opened),
    Blob(OpenedBlob),
}

/// A blob git keeps that passed every check but those on its contents.
struct OpenedBlob {
    repository: git::Repository,
    id: String,
    size: u64,
    requested_path: String,
}

impl RootedFs {
    pub fn read_text(&self, requested_path: &str) -> Result<FileResponse, FsError> {
        self.open_text(requested_path)?.read()
    }

    pub fn open_text(&self, requested_path: &str) -> Result<OpenedText, FsError> {
        let resolved = self.resolve_existing(requested_path)?;
        let opened = open_regular(resolved, requested_path, MAX_FILE_BYTES)?;
        if opened.over_limit() {
            return Err(opened.refuse_large_text());
        }
        Ok(OpenedText {
            opened,
            changes: None,
        })
    }

    /// Opens the file as `open_text` does, to be read with where it differs
    /// from `base`: `HEAD`, or a ref whose merge base with HEAD is compared.
    /// A file outside a repository, or a base git cannot resolve, is read
    /// without that.
    pub fn open_text_against(
        &self,
        requested_path: &str,
        base: &str,
    ) -> Result<OpenedText, FsError> {
        let mut text = self.open_text(requested_path)?;
        text.changes = self.change_base(requested_path, base);
        Ok(text)
    }

    fn change_base(&self, requested_path: &str, base: &str) -> Option<ChangeBase> {
        let file = self.repository_file(requested_path, requested_path).ok()?;
        let base = git::diff_base(&file.repository, base)?;
        let untracked = git::is_untracked(&file.repository, &file.repo_relative_path)?;
        Some(ChangeBase {
            repository: file.repository,
            repo_relative_path: file.repo_relative_path,
            base,
            untracked,
        })
    }

    pub fn open_image(&self, requested_path: &str) -> Result<OpenedBinary, FsError> {
        let resolved = self.resolve_existing(requested_path)?;
        let content_type =
            image_content_type(&resolved.logical).ok_or_else(|| FsError::UnsupportedImage {
                path: requested_path.to_string(),
            })?;
        Ok(OpenedBinary {
            source: BinarySource::File(open_bounded(resolved, requested_path, MAX_IMAGE_BYTES)?),
            content_type,
        })
    }

    /// The image `file_path` as blob `blob_id` of the repository
    /// `requested_path` belongs to.
    pub fn open_git_image(
        &self,
        requested_path: &str,
        file_path: &str,
        blob_id: &str,
    ) -> Result<OpenedBinary, FsError> {
        let file = self.repository_file(requested_path, file_path)?;
        let content_type =
            image_content_type(Path::new(&file.path)).ok_or_else(|| FsError::UnsupportedImage {
                path: file_path.to_string(),
            })?;
        let requested_path = format!("{file_path} at {blob_id}");
        let size = git::blob_size(&file.repository, blob_id).ok_or_else(|| FsError::NotFound {
            path: requested_path.clone(),
        })?;
        if size > MAX_IMAGE_BYTES {
            return Err(FsError::FileTooLarge {
                path: requested_path,
                size,
                limit: MAX_IMAGE_BYTES,
            });
        }
        Ok(OpenedBinary {
            source: BinarySource::Blob(OpenedBlob {
                repository: file.repository,
                id: blob_id.to_string(),
                size,
                requested_path,
            }),
            content_type,
        })
    }

    pub fn open_document(&self, requested_path: &str) -> Result<OpenedBinary, FsError> {
        let resolved = self.resolve_existing(requested_path)?;
        if let Some(content_type) = video_content_type(&resolved.logical) {
            return Ok(OpenedBinary {
                source: BinarySource::Video(open_bounded(resolved, requested_path, u64::MAX)?),
                content_type,
            });
        }
        let content_type = document_content_type(&resolved.logical).ok_or_else(|| {
            FsError::UnsupportedDocument {
                path: requested_path.to_string(),
            }
        })?;
        Ok(OpenedBinary {
            source: BinarySource::File(open_bounded(resolved, requested_path, MAX_DOCUMENT_BYTES)?),
            content_type,
        })
    }
}

impl OpenedText {
    /// A file read against a base changes its answer when the base commit
    /// moves or git starts tracking it, so both join the file's version.
    pub fn version(&self) -> Option<String> {
        let version = self.opened.version()?;
        Some(match &self.changes {
            Some(changes) => format!(
                "{version}-{}-{}",
                changes.base.commit,
                u8::from(changes.untracked)
            ),
            None => version,
        })
    }

    pub fn read(self) -> Result<FileResponse, FsError> {
        let file = self.opened.read()?;
        if looks_binary(&file.bytes) {
            return Err(FsError::BinaryFile {
                path: file.requested_path,
            });
        }
        let content = String::from_utf8(file.bytes).map_err(|_| FsError::InvalidUtf8 {
            path: file.requested_path,
        })?;

        let line_changes = self.changes.and_then(|changes| {
            git::line_changes(
                &changes.repository,
                &changes.base,
                &changes.repo_relative_path,
                changes.untracked,
                content.as_bytes(),
            )
        });
        let syntax = syntax::file_syntax(&file.resolved.logical, &content);

        Ok(FileResponse {
            path: relative_path_string(&file.resolved.logical),
            name: display_name(&file.resolved),
            size: file.metadata.len(),
            modified_ms: modified_ms(&file.metadata),
            language: syntax.language,
            content,
            syntax_spans: syntax.spans,
            line_changes: line_changes.map(|changes| FileLineChanges {
                added: changes.added,
                removed_after: changes.removed_after,
            }),
        })
    }
}

impl OpenedBinary {
    /// A blob is named by its id, which changes whenever its contents do.
    pub fn version(&self) -> Option<String> {
        match &self.source {
            BinarySource::File(opened) | BinarySource::Video(opened) => opened.version(),
            BinarySource::Blob(blob) => Some(blob.id.clone()),
        }
    }

    pub fn read(self) -> Result<FileBytes, FsError> {
        let body = match self.source {
            BinarySource::File(opened) => FileBody::Read(opened.read()?.bytes),
            BinarySource::Video(opened) => FileBody::Streamed {
                len: opened.metadata.len(),
                file: opened.file,
            },
            BinarySource::Blob(blob) => FileBody::Read(
                git::read_blob(&blob.repository, &blob.id, MAX_IMAGE_BYTES)
                    .ok_or_else(|| blob.read_failed())?,
            ),
        };
        Ok(FileBytes {
            content_type: self.content_type,
            body,
        })
    }

    /// The size the file had when it was checked.
    pub fn size(&self) -> u64 {
        match &self.source {
            BinarySource::File(opened) | BinarySource::Video(opened) => opened.metadata.len(),
            BinarySource::Blob(blob) => blob.size,
        }
    }

    /// Reads bytes `first` through `last`, both within the checked size, and
    /// keeps nothing else: a file is read from `first`, a video is left to
    /// stream from there, and a blob streams past the bytes before it.
    pub fn read_part(self, first: u64, last: u64) -> Result<FileBytes, FsError> {
        let body = match self.source {
            BinarySource::File(opened) => FileBody::Read(opened.read_part(first, last)?),
            BinarySource::Video(opened) => opened.stream_part(first, last)?,
            BinarySource::Blob(blob) => FileBody::Read(
                git::read_blob_part(&blob.repository, &blob.id, first, last)
                    .ok_or_else(|| blob.read_failed())?,
            ),
        };
        Ok(FileBytes {
            content_type: self.content_type,
            body,
        })
    }
}

impl OpenedBlob {
    fn read_failed(&self) -> FsError {
        FsError::GitCommandFailed {
            action: "read blob",
            path: self.requested_path.clone(),
        }
    }
}

/// A regular file open for reading, and the largest one its viewer takes.
struct Opened {
    resolved: ResolvedPath,
    requested_path: String,
    metadata: fs::Metadata,
    file: fs::File,
    limit: u64,
}

struct BoundedFile {
    resolved: ResolvedPath,
    requested_path: String,
    metadata: fs::Metadata,
    bytes: Vec<u8>,
}

impl Opened {
    /// Names the file by its size and modification time as they were when it
    /// was checked. A file system that keeps no modification time gives none.
    fn version(&self) -> Option<String> {
        let modified = self.metadata.modified().ok()?;
        let since_epoch = modified.duration_since(UNIX_EPOCH).ok()?;
        Some(format!(
            "{:x}-{:x}",
            self.metadata.len(),
            since_epoch.as_nanos()
        ))
    }

    fn over_limit(&self) -> bool {
        self.metadata.len() > self.limit
    }

    /// Why a file over the limit is not shown as text. A binary file is refused
    /// at any size, so the file's beginning is checked for one before its size
    /// is given as the reason.
    fn refuse_large_text(mut self) -> FsError {
        let mut beginning = Vec::with_capacity(BINARY_CHECK_BYTES as usize);
        if let Err(source) = self
            .file
            .by_ref()
            .take(BINARY_CHECK_BYTES)
            .read_to_end(&mut beginning)
        {
            return FsError::Io {
                action: "read file",
                path: self.requested_path,
                source,
            };
        }

        if looks_binary(&beginning) {
            return FsError::BinaryFile {
                path: self.requested_path,
            };
        }
        self.too_large()
    }

    fn too_large(self) -> FsError {
        FsError::FileTooLarge {
            path: self.requested_path,
            size: self.metadata.len(),
            limit: self.limit,
        }
    }

    // The size is checked again after reading, because the file can grow after
    // it was checked; the read itself stops one byte past the limit.
    fn read(self) -> Result<BoundedFile, FsError> {
        let Self {
            resolved,
            requested_path,
            metadata,
            mut file,
            limit,
        } = self;
        let mut bytes = Vec::with_capacity(metadata.len() as usize);
        file.by_ref()
            .take(limit + 1)
            .read_to_end(&mut bytes)
            .map_err(|source| FsError::Io {
                action: "read file",
                path: requested_path.clone(),
                source,
            })?;

        if bytes.len() as u64 > limit {
            return Err(FsError::FileTooLarge {
                path: requested_path,
                size: bytes.len() as u64,
                limit,
            });
        }

        Ok(BoundedFile {
            resolved,
            requested_path,
            metadata,
            bytes,
        })
    }

    // A file that shrank since it was checked cannot fill the part and fails.
    fn read_part(mut self, first: u64, last: u64) -> Result<Vec<u8>, FsError> {
        let mut bytes = vec![0; (last - first + 1) as usize];
        self.file
            .seek(SeekFrom::Start(first))
            .and_then(|_| self.file.read_exact(&mut bytes))
            .map_err(|source| FsError::Io {
                action: "read file",
                path: self.requested_path,
                source,
            })?;
        Ok(bytes)
    }

    fn stream_part(mut self, first: u64, last: u64) -> Result<FileBody, FsError> {
        self.file
            .seek(SeekFrom::Start(first))
            .map_err(|source| FsError::Io {
                action: "read file",
                path: self.requested_path,
                source,
            })?;
        Ok(FileBody::Streamed {
            file: self.file,
            len: last - first + 1,
        })
    }
}

fn open_bounded(
    resolved: ResolvedPath,
    requested_path: &str,
    limit: u64,
) -> Result<Opened, FsError> {
    let opened = open_regular(resolved, requested_path, limit)?;
    if opened.over_limit() {
        return Err(opened.too_large());
    }
    Ok(opened)
}

// The file is checked before it is opened, so opening never waits on something
// that is not a regular file.
fn open_regular(
    resolved: ResolvedPath,
    requested_path: &str,
    limit: u64,
) -> Result<Opened, FsError> {
    let metadata = fs::metadata(&resolved.absolute).map_err(|source| FsError::Io {
        action: "read metadata",
        path: requested_path.to_string(),
        source,
    })?;

    if metadata.is_dir() {
        return Err(FsError::IsDirectory {
            path: requested_path.to_string(),
        });
    }

    if !metadata.is_file() {
        return Err(FsError::NotFile {
            path: requested_path.to_string(),
        });
    }

    let file = fs::File::open(&resolved.absolute).map_err(|source| FsError::Io {
        action: "open file",
        path: requested_path.to_string(),
        source,
    })?;

    Ok(Opened {
        resolved,
        requested_path: requested_path.to_string(),
        metadata,
        file,
        limit,
    })
}

// Text in UTF-8 or a legacy encoding has no zero byte. UTF-16 text has them and
// counts as binary.
fn looks_binary(bytes: &[u8]) -> bool {
    bytes.contains(&0)
}

fn display_name(resolved: &ResolvedPath) -> String {
    resolved
        .logical
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| relative_path_string(&resolved.logical))
}

fn document_content_type(path: &Path) -> Option<&'static str> {
    let extension = path.extension()?.to_string_lossy().to_lowercase();
    match extension.as_str() {
        "hwp" => Some("application/x-hwp"),
        "hwpx" => Some("application/x-hwpx"),
        "pdf" => Some("application/pdf"),
        "docx" => Some("application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
        "pptx" => Some("application/vnd.openxmlformats-officedocument.presentationml.presentation"),
        "xlsx" => Some("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
        "xlsm" => Some("application/vnd.ms-excel.sheet.macroEnabled.12"),
        // An audio file is read whole for its preview, as a document is.
        "aac" => Some("audio/aac"),
        "flac" => Some("audio/flac"),
        "m4a" => Some("audio/mp4"),
        "mp3" => Some("audio/mpeg"),
        "wav" => Some("audio/wav"),
        _ => None,
    }
}

fn video_content_type(path: &Path) -> Option<&'static str> {
    let extension = path.extension()?.to_string_lossy().to_lowercase();
    match extension.as_str() {
        "m4v" | "mp4" => Some("video/mp4"),
        "mov" => Some("video/quicktime"),
        "webm" => Some("video/webm"),
        _ => None,
    }
}

fn image_content_type(path: &Path) -> Option<&'static str> {
    let extension = path.extension()?.to_string_lossy().to_lowercase();
    match extension.as_str() {
        "avif" => Some("image/avif"),
        "gif" => Some("image/gif"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "png" => Some("image/png"),
        "svg" => Some("image/svg+xml; charset=utf-8"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_up_to_the_limit_and_refuses_one_byte_more() {
        let temp = tempfile::tempdir().unwrap();
        fs::write(temp.path().join("four.bin"), b"abcd").unwrap();
        fs::write(temp.path().join("five.bin"), b"abcde").unwrap();
        let rooted = RootedFs::new(temp.path()).unwrap();

        let four = rooted.resolve_existing("four.bin").unwrap();
        assert_eq!(
            open_bounded(four, "four.bin", 4)
                .unwrap()
                .read()
                .unwrap()
                .bytes,
            b"abcd"
        );

        let five = rooted.resolve_existing("five.bin").unwrap();
        assert!(matches!(
            open_bounded(five, "five.bin", 4),
            Err(FsError::FileTooLarge {
                size: 5,
                limit: 4,
                ..
            })
        ));
    }

    #[test]
    fn a_version_follows_the_files_size_and_modification_time() {
        let temp = tempfile::tempdir().unwrap();
        let notes = temp.path().join("notes.md");
        let set_modified = |seconds| {
            fs::File::options()
                .write(true)
                .open(&notes)
                .unwrap()
                .set_modified(UNIX_EPOCH + std::time::Duration::from_secs(seconds))
                .unwrap();
        };
        let rooted = RootedFs::new(temp.path()).unwrap();
        let version = || rooted.open_text("notes.md").unwrap().version().unwrap();

        fs::write(&notes, "first").unwrap();
        set_modified(1_700_000_000);
        let first = version();
        assert_eq!(version(), first);

        fs::write(&notes, "fixed").unwrap();
        set_modified(1_700_000_001);
        let later = version();
        assert_ne!(later, first);

        fs::write(&notes, "longer").unwrap();
        set_modified(1_700_000_001);
        assert_ne!(version(), later);
    }

    #[test]
    fn reads_only_the_part_asked_for() {
        let temp = tempfile::tempdir().unwrap();
        let digits = temp.path().join("digits.png");
        fs::write(&digits, b"0123456789").unwrap();
        let rooted = RootedFs::new(temp.path()).unwrap();
        let part = |first, last| {
            sent(
                rooted
                    .open_image("digits.png")
                    .unwrap()
                    .read_part(first, last)
                    .unwrap(),
            )
        };

        assert_eq!(rooted.open_image("digits.png").unwrap().size(), 10);
        assert_eq!(part(0, 0), b"0");
        assert_eq!(part(9, 9), b"9");
        assert_eq!(part(3, 6), b"3456");
        assert_eq!(part(0, 9), b"0123456789");

        let opened = rooted.open_image("digits.png").unwrap();
        fs::File::options()
            .write(true)
            .open(&digits)
            .unwrap()
            .set_len(3)
            .unwrap();
        assert!(matches!(
            opened.read_part(5, 9),
            Err(FsError::Io {
                action: "read file",
                ..
            })
        ));
    }

    #[test]
    fn refuses_a_directory_and_anything_but_a_regular_file() {
        let temp = tempfile::tempdir().unwrap();
        fs::create_dir(temp.path().join("src")).unwrap();
        let _listener =
            std::os::unix::net::UnixListener::bind(temp.path().join("agent.sock")).unwrap();
        let rooted = RootedFs::new(temp.path()).unwrap();

        assert!(matches!(
            rooted.read_text("src"),
            Err(FsError::IsDirectory { .. })
        ));
        assert!(matches!(
            rooted.read_text("agent.sock"),
            Err(FsError::NotFile { .. })
        ));
    }

    #[test]
    fn reads_text_with_its_language_and_colors() {
        let temp = tempfile::tempdir().unwrap();
        fs::create_dir(temp.path().join("src")).unwrap();
        fs::write(temp.path().join("src/main.rs"), "fn main() {}\n").unwrap();
        let rooted = RootedFs::new(temp.path()).unwrap();

        let file = rooted.read_text("src/main.rs").unwrap();

        assert_eq!(file.path, "src/main.rs");
        assert_eq!(file.name, "main.rs");
        assert_eq!(file.size, 13);
        assert_eq!(file.language, "Rust");
        assert_eq!(file.content, "fn main() {}\n");
        assert_eq!(file.syntax_spans.as_ref().map(Vec::len), Some(1));
    }

    #[test]
    fn rejects_binary_file() {
        let temp = tempfile::tempdir().unwrap();
        fs::write(temp.path().join("binary.bin"), b"abc\0def").unwrap();

        let rooted = RootedFs::new(temp.path()).unwrap();

        assert!(matches!(
            rooted.read_text("binary.bin"),
            Err(FsError::BinaryFile { .. })
        ));
    }

    #[test]
    fn rejects_invalid_utf8_file() {
        let temp = tempfile::tempdir().unwrap();
        fs::write(temp.path().join("invalid.txt"), [0xff, 0xfe, 0xfd]).unwrap();

        let rooted = RootedFs::new(temp.path()).unwrap();

        assert!(matches!(
            rooted.read_text("invalid.txt"),
            Err(FsError::InvalidUtf8 { .. })
        ));
    }

    #[test]
    fn rejects_large_file() {
        let temp = tempfile::tempdir().unwrap();
        fs::write(
            temp.path().join("large.txt"),
            vec![b'a'; MAX_FILE_BYTES as usize + 1],
        )
        .unwrap();

        let rooted = RootedFs::new(temp.path()).unwrap();

        assert!(matches!(
            rooted.read_text("large.txt"),
            Err(FsError::FileTooLarge { .. })
        ));
    }

    #[test]
    fn a_large_file_is_binary_when_its_beginning_is() {
        let temp = tempfile::tempdir().unwrap();
        let large = MAX_FILE_BYTES as usize + 1;
        let zero_at = |index: usize| {
            let mut bytes = vec![b'a'; large];
            bytes[index] = 0;
            bytes
        };
        let checked = BINARY_CHECK_BYTES as usize;
        fs::write(temp.path().join("app.apk"), zero_at(checked - 1)).unwrap();
        fs::write(temp.path().join("late.log"), zero_at(checked)).unwrap();
        let rooted = RootedFs::new(temp.path()).unwrap();

        assert!(matches!(
            rooted.read_text("app.apk"),
            Err(FsError::BinaryFile { path }) if path == "app.apk"
        ));
        assert!(matches!(
            rooted.read_text("late.log"),
            Err(FsError::FileTooLarge { path, size, limit: MAX_FILE_BYTES })
                if path == "late.log" && size == large as u64
        ));
    }

    #[cfg(unix)]
    #[test]
    fn a_large_file_that_cannot_be_opened_is_not_refused_for_its_size() {
        use std::os::unix::fs::PermissionsExt;

        let temp = tempfile::tempdir().unwrap();
        let private = temp.path().join("private.log");
        sparse_file(&private, MAX_FILE_BYTES + 1);
        fs::set_permissions(&private, fs::Permissions::from_mode(0o000)).unwrap();
        let rooted = RootedFs::new(temp.path()).unwrap();

        let result = rooted.read_text("private.log");

        fs::set_permissions(&private, fs::Permissions::from_mode(0o600)).unwrap();
        assert!(matches!(
            result,
            Err(FsError::Io {
                action: "open file",
                ..
            })
        ));
    }

    #[test]
    fn reads_supported_image_preview() {
        let temp = tempfile::tempdir().unwrap();
        fs::write(
            temp.path().join("preview.svg"),
            r#"<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>"#,
        )
        .unwrap();

        let rooted = RootedFs::new(temp.path()).unwrap();
        let image = rooted
            .open_image("preview.svg")
            .and_then(OpenedBinary::read)
            .unwrap();

        assert_eq!(image.content_type, "image/svg+xml; charset=utf-8");
        assert!(sent(image).starts_with(b"<svg"));
    }

    #[test]
    fn rejects_unsupported_image_preview_type() {
        let temp = tempfile::tempdir().unwrap();
        fs::write(temp.path().join("notes.txt"), "hello").unwrap();

        let rooted = RootedFs::new(temp.path()).unwrap();

        assert!(matches!(
            rooted.open_image("notes.txt").and_then(OpenedBinary::read),
            Err(FsError::UnsupportedImage { .. })
        ));
    }

    #[test]
    fn rejects_large_image() {
        let temp = tempfile::tempdir().unwrap();
        fs::File::create(temp.path().join("large.png"))
            .unwrap()
            .set_len(MAX_IMAGE_BYTES + 1)
            .unwrap();

        let rooted = RootedFs::new(temp.path()).unwrap();

        assert!(matches!(
            rooted.open_image("large.png").and_then(OpenedBinary::read),
            Err(FsError::FileTooLarge { .. })
        ));
    }

    #[test]
    fn reads_each_document_kind_with_its_content_type() {
        let temp = tempfile::tempdir().unwrap();
        let documents = [
            ("manual.pdf", "application/pdf"),
            ("report.HWP", "application/x-hwp"),
            ("form.hwpx", "application/x-hwpx"),
            (
                "Minutes.DOCX",
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            ),
            (
                "deck.pptx",
                "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            ),
            (
                "budget.xlsx",
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ),
            (
                "macros.xlsm",
                "application/vnd.ms-excel.sheet.macroEnabled.12",
            ),
            ("voice.aac", "audio/aac"),
            ("master.flac", "audio/flac"),
            ("theme.M4A", "audio/mp4"),
            ("podcast.mp3", "audio/mpeg"),
            ("take.wav", "audio/wav"),
            ("demo.mp4", "video/mp4"),
            ("trailer.M4V", "video/mp4"),
            ("screen.mov", "video/quicktime"),
            ("clip.webm", "video/webm"),
        ];
        for (name, _) in documents {
            fs::write(temp.path().join(name), name.as_bytes()).unwrap();
        }

        let rooted = RootedFs::new(temp.path()).unwrap();

        for (name, content_type) in documents {
            let file = rooted
                .open_document(name)
                .and_then(OpenedBinary::read)
                .unwrap();
            assert_eq!(file.content_type, content_type, "{name}");
            assert_eq!(sent(file), name.as_bytes(), "{name}");
        }
    }

    #[test]
    fn refuses_a_file_no_document_viewer_draws() {
        let temp = tempfile::tempdir().unwrap();
        let names = [
            "report.doc",
            "deck.ppt",
            "budget.xls",
            "loop.ogg",
            "film.mkv",
            "notes.txt",
            "archive",
        ];
        for name in names {
            fs::write(temp.path().join(name), b"legacy").unwrap();
        }

        let rooted = RootedFs::new(temp.path()).unwrap();

        for name in names {
            assert!(
                matches!(
                    rooted.open_document(name).and_then(OpenedBinary::read),
                    Err(FsError::UnsupportedDocument { .. })
                ),
                "{name}"
            );
        }
    }

    #[test]
    fn refuses_a_directory_named_like_a_document() {
        let temp = tempfile::tempdir().unwrap();
        fs::create_dir(temp.path().join("bundle.pdf")).unwrap();

        let rooted = RootedFs::new(temp.path()).unwrap();

        assert!(matches!(
            rooted
                .open_document("bundle.pdf")
                .and_then(OpenedBinary::read),
            Err(FsError::IsDirectory { .. })
        ));
    }

    #[test]
    fn reads_a_document_of_100_mib_and_refuses_a_larger_one_of_every_kind() {
        let temp = tempfile::tempdir().unwrap();
        sparse_file(&temp.path().join("limit.xlsx"), 100 * 1024 * 1024);
        for extension in [
            "pdf", "docx", "pptx", "xlsx", "xlsm", "hwp", "hwpx", "aac", "flac", "m4a", "mp3",
            "wav",
        ] {
            sparse_file(
                &temp.path().join(format!("large.{extension}")),
                100 * 1024 * 1024 + 1,
            );
        }

        let rooted = RootedFs::new(temp.path()).unwrap();

        assert_eq!(
            sent(
                rooted
                    .open_document("limit.xlsx")
                    .and_then(OpenedBinary::read)
                    .unwrap()
            )
            .len(),
            100 * 1024 * 1024
        );

        for extension in [
            "pdf", "docx", "pptx", "xlsx", "xlsm", "hwp", "hwpx", "aac", "flac", "m4a", "mp3",
            "wav",
        ] {
            assert!(
                matches!(
                    rooted
                        .open_document(&format!("large.{extension}"))
                        .and_then(OpenedBinary::read),
                    Err(FsError::FileTooLarge { .. })
                ),
                "{extension}"
            );
        }
    }

    #[test]
    fn streams_a_video_of_any_size_from_the_part_asked_for() {
        let temp = tempfile::tempdir().unwrap();
        let large = 100 * 1024 * 1024 + 1;
        sparse_file(&temp.path().join("long.mp4"), large);
        fs::write(temp.path().join("digits.webm"), b"0123456789").unwrap();
        let rooted = RootedFs::new(temp.path()).unwrap();
        let part = |first, last| {
            rooted
                .open_document("digits.webm")
                .unwrap()
                .read_part(first, last)
                .unwrap()
        };

        let long = rooted.open_document("long.mp4").unwrap();
        assert_eq!(long.size(), large);
        assert!(matches!(
            long.read().unwrap().body,
            FileBody::Streamed { len, .. } if len == large
        ));
        assert!(matches!(
            rooted
                .open_document("long.mp4")
                .unwrap()
                .read_part(large - 2, large - 1)
                .unwrap()
                .body,
            FileBody::Streamed { len: 2, .. }
        ));

        assert!(matches!(
            part(0, 9).body,
            FileBody::Streamed { len: 10, .. }
        ));
        assert_eq!(sent(part(3, 6)), b"3456");
        assert_eq!(sent(part(9, 9)), b"9");
    }

    #[test]
    fn refuses_a_document_outside_the_browsing_root() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("root");
        fs::create_dir(&root).unwrap();
        fs::write(temp.path().join("outside.pptx"), b"PK\x03\x04").unwrap();
        std::os::unix::fs::symlink(temp.path().join("outside.pptx"), root.join("link.pptx"))
            .unwrap();

        let rooted = RootedFs::new(&root).unwrap();

        assert!(matches!(
            rooted
                .open_document("../outside.pptx")
                .and_then(OpenedBinary::read),
            Err(FsError::PathEscapesRoot)
        ));
        assert!(matches!(
            rooted
                .open_document("link.pptx")
                .and_then(OpenedBinary::read),
            Err(FsError::PathEscapesRoot)
        ));
    }

    // A file of this length without writing its bytes, so a limit of many
    // megabytes is tested without the disk traffic.
    fn sparse_file(path: &Path, len: u64) {
        fs::File::create(path).unwrap().set_len(len).unwrap();
    }

    fn sent(file: FileBytes) -> Vec<u8> {
        match file.body {
            FileBody::Read(bytes) => bytes,
            FileBody::Streamed { file, len } => {
                let mut bytes = Vec::new();
                file.take(len).read_to_end(&mut bytes).unwrap();
                bytes
            }
        }
    }
}
