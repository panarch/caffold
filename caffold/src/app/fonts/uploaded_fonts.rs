use std::{
    io::{self, Write},
    path::{Path, PathBuf},
    sync::Arc,
};

use flate2::{Compression, write::GzEncoder};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::sync::Mutex;
use tracing::warn;
use uuid::Uuid;

use super::{
    FaceWeight, FileFormat, FontRole,
    font_file::{self, FontFacts, UnreadableFont},
};

const FONT_RECORD: &str = "font.json";
const ID_PREFIX: &str = "upload-";

/// A readable font Caffold has no use for.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum UnusableFont {
    Italic,
    UnusedWeight(u16),
    NarrowVariableRange { min: u16, max: u16 },
    NotMonospaced,
}

#[derive(Debug)]
pub(super) enum AddFontError {
    Unreadable(UnreadableFont),
    Unusable(UnusableFont),
    Storage(io::Error),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum MissingFace {
    Regular,
    Bold,
}

/// Fonts people upload, one directory per font under
/// `<data>/fonts/uploads/<id>/`: `font.json`, each face as `<sha256>.<ext>`,
/// and a gzip copy of each face to send to browsers.
#[derive(Clone)]
pub(super) struct UploadedFonts {
    inner: Arc<Inner>,
}

struct Inner {
    directory: PathBuf,
    /// Serializes changes, which read every record to find a font's family.
    changes: Mutex<()>,
}

pub(super) struct UploadedFont {
    pub(super) id: String,
    record: FontRecord,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct FontRecord {
    name: String,
    faces: Vec<StoredFace>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct StoredFace {
    pub(super) sha256: String,
    pub(super) format: FileFormat,
    pub(super) weight: FaceWeight,
    monospaced: bool,
    bytes: u64,
}

pub(super) struct UploadedFile {
    pub(super) path: PathBuf,
    pub(super) gzip: PathBuf,
    pub(super) format: FileFormat,
}

impl UploadedFonts {
    pub(super) fn new(directory: PathBuf) -> Self {
        Self {
            inner: Arc::new(Inner {
                directory,
                changes: Mutex::new(()),
            }),
        }
    }

    /// Adds one face to the font of the same family, or starts a new font.
    pub(super) async fn add(&self, bytes: Vec<u8>) -> Result<UploadedFont, AddFontError> {
        let facts = font_file::inspect(&bytes).map_err(AddFontError::Unreadable)?;
        accept(&facts).map_err(AddFontError::Unusable)?;
        let face = StoredFace {
            sha256: format!("{:x}", Sha256::digest(&bytes)),
            format: facts.format,
            weight: facts.weight,
            monospaced: facts.monospaced,
            bytes: bytes.len() as u64,
        };
        let _changes = self.inner.changes.lock().await;
        let family = family_key(&facts.name);
        let existing = self
            .read_all()
            .await
            .map_err(AddFontError::Storage)?
            .into_iter()
            .find(|font| family_key(&font.record.name) == family);
        let (id, mut record) = match existing {
            Some(font) => (font.id, font.record),
            None => (
                format!("{ID_PREFIX}{}", Uuid::new_v4()),
                FontRecord {
                    name: facts.name,
                    faces: Vec::new(),
                },
            ),
        };
        let directory = self.inner.directory.join(&id);
        tokio::fs::create_dir_all(&directory)
            .await
            .map_err(AddFontError::Storage)?;
        write_face(&directory, &face, bytes)
            .await
            .map_err(AddFontError::Storage)?;
        merge(&mut record.faces, face);
        write_record(&directory, &record)
            .await
            .map_err(AddFontError::Storage)?;
        remove_unused_files(&directory, &record)
            .await
            .map_err(AddFontError::Storage)?;
        Ok(UploadedFont { id, record })
    }

    pub(super) async fn list(&self) -> io::Result<Vec<UploadedFont>> {
        let mut fonts = self.read_all().await?;
        fonts.sort_by_key(|font| family_key(&font.record.name));
        Ok(fonts)
    }

    pub(super) async fn find(&self, id: &str) -> io::Result<Option<UploadedFont>> {
        if !is_upload_id(id) {
            return Ok(None);
        }
        Ok(read_font(&self.inner.directory, id).await)
    }

    /// Removes a font and its files. A font that is already gone is not an error.
    pub(super) async fn remove(&self, id: &str) -> io::Result<()> {
        if !is_upload_id(id) {
            return Ok(());
        }
        let _changes = self.inner.changes.lock().await;
        match tokio::fs::remove_dir_all(self.inner.directory.join(id)).await {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }

    /// The stored file a face hash names, with its gzip copy.
    pub(super) async fn face_file(&self, sha256: &str) -> io::Result<Option<UploadedFile>> {
        Ok(self.read_all().await?.into_iter().find_map(|font| {
            let face = font
                .record
                .faces
                .iter()
                .find(|face| face.sha256 == sha256)?;
            let path = self
                .inner
                .directory
                .join(&font.id)
                .join(face_file_name(face));
            Some(UploadedFile {
                gzip: gzip_path(&path),
                path,
                format: face.format,
            })
        }))
    }

    async fn read_all(&self) -> io::Result<Vec<UploadedFont>> {
        let mut entries = match tokio::fs::read_dir(&self.inner.directory).await {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error),
        };
        let mut fonts = Vec::new();
        while let Some(entry) = entries.next_entry().await? {
            let Ok(id) = entry.file_name().into_string() else {
                continue;
            };
            if is_upload_id(&id)
                && let Some(font) = read_font(&self.inner.directory, &id).await
            {
                fonts.push(font);
            }
        }
        Ok(fonts)
    }
}

impl UploadedFont {
    pub(super) fn name(&self) -> &str {
        &self.record.name
    }

    pub(super) fn variable(&self) -> bool {
        self.record
            .faces
            .iter()
            .any(|face| matches!(face.weight, FaceWeight::Range { .. }))
    }

    /// Interface needs a variable font; code needs a monospaced one. A font
    /// still missing a face shows the role it will have.
    pub(super) fn roles(&self) -> Vec<FontRole> {
        let monospaced = self.record.faces.iter().all(|face| face.monospaced);
        [
            self.variable().then_some(FontRole::Interface),
            monospaced.then_some(FontRole::Code),
        ]
        .into_iter()
        .flatten()
        .collect()
    }

    pub(super) fn missing(&self) -> Option<MissingFace> {
        if self.variable() {
            return None;
        }
        let has = |weight| {
            self.record
                .faces
                .iter()
                .any(|face| face.weight == FaceWeight::Fixed { weight })
        };
        match (has(400), has(700)) {
            (true, true) => None,
            (false, _) => Some(MissingFace::Regular),
            (true, false) => Some(MissingFace::Bold),
        }
    }

    pub(super) fn bytes(&self) -> u64 {
        self.record.faces.iter().map(|face| face.bytes).sum()
    }

    /// The faces to draw with, once no face is missing.
    pub(super) fn faces(&self) -> Option<&[StoredFace]> {
        self.missing().is_none().then_some(&self.record.faces)
    }
}

fn accept(facts: &FontFacts) -> Result<(), UnusableFont> {
    if facts.italic {
        return Err(UnusableFont::Italic);
    }
    match facts.weight {
        FaceWeight::Range { .. } if facts.weight.covers_interface_weights() => Ok(()),
        FaceWeight::Range { min, max } => Err(UnusableFont::NarrowVariableRange { min, max }),
        FaceWeight::Fixed { weight } if weight != 400 && weight != 700 => {
            Err(UnusableFont::UnusedWeight(weight))
        }
        FaceWeight::Fixed { .. } if !facts.monospaced => Err(UnusableFont::NotMonospaced),
        FaceWeight::Fixed { .. } => Ok(()),
    }
}

/// A variable face replaces the whole font, and so does a static face added
/// to a variable font. A static face replaces only its own weight.
fn merge(faces: &mut Vec<StoredFace>, face: StoredFace) {
    let variable = |face: &StoredFace| matches!(face.weight, FaceWeight::Range { .. });
    if variable(&face) || faces.iter().any(variable) {
        faces.clear();
    } else {
        faces.retain(|existing| existing.weight != face.weight);
    }
    faces.push(face);
    faces.sort_by_key(|face| match face.weight {
        FaceWeight::Fixed { weight } => weight,
        FaceWeight::Range { min, .. } => min,
    });
}

async fn read_font(directory: &Path, id: &str) -> Option<UploadedFont> {
    let path = directory.join(id).join(FONT_RECORD);
    let text = match tokio::fs::read_to_string(&path).await {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return None,
        Err(error) => {
            warn!(%error, path = %path.display(), "could not read an uploaded font");
            return None;
        }
    };
    match serde_json::from_str(&text) {
        Ok(record) => Some(UploadedFont {
            id: id.to_string(),
            record,
        }),
        Err(error) => {
            warn!(%error, path = %path.display(), "could not read an uploaded font");
            None
        }
    }
}

async fn write_face(directory: &Path, face: &StoredFace, bytes: Vec<u8>) -> io::Result<()> {
    let path = directory.join(face_file_name(face));
    if tokio::fs::try_exists(&path).await? && tokio::fs::try_exists(gzip_path(&path)).await? {
        return Ok(());
    }
    let compressed = tokio::task::spawn_blocking({
        let bytes = bytes.clone();
        move || {
            let mut encoder = GzEncoder::new(Vec::new(), Compression::best());
            encoder.write_all(&bytes)?;
            encoder.finish()
        }
    })
    .await
    .map_err(io::Error::other)??;
    replace_file(&path, &bytes).await?;
    replace_file(&gzip_path(&path), &compressed).await
}

async fn write_record(directory: &Path, record: &FontRecord) -> io::Result<()> {
    let text = serde_json::to_string_pretty(record).map_err(io::Error::other)?;
    replace_file(&directory.join(FONT_RECORD), text.as_bytes()).await
}

/// Writes beside the target and renames over it, so a reader never sees half a file.
async fn replace_file(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut part = path.as_os_str().to_owned();
    part.push(".part");
    let part = PathBuf::from(part);
    tokio::fs::write(&part, bytes).await?;
    tokio::fs::rename(&part, path).await
}

async fn remove_unused_files(directory: &Path, record: &FontRecord) -> io::Result<()> {
    let mut kept = vec![FONT_RECORD.to_string()];
    for face in &record.faces {
        let name = face_file_name(face);
        kept.push(format!("{name}.gz"));
        kept.push(name);
    }
    let mut entries = tokio::fs::read_dir(directory).await?;
    while let Some(entry) = entries.next_entry().await? {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !kept.contains(&name) {
            tokio::fs::remove_file(entry.path()).await?;
        }
    }
    Ok(())
}

fn face_file_name(face: &StoredFace) -> String {
    format!("{}.{}", face.sha256, face.format.extension())
}

fn gzip_path(path: &Path) -> PathBuf {
    let mut gzip = path.as_os_str().to_owned();
    gzip.push(".gz");
    PathBuf::from(gzip)
}

fn family_key(name: &str) -> String {
    name.trim().to_lowercase()
}

fn is_upload_id(id: &str) -> bool {
    id.strip_prefix(ID_PREFIX)
        .is_some_and(|uuid| Uuid::parse_str(uuid).is_ok_and(|parsed| parsed.to_string() == uuid))
}

#[cfg(test)]
mod tests {
    use std::io::Read;

    use flate2::read::GzDecoder;
    use tempfile::TempDir;

    use super::*;

    const REGULAR: &[u8] = include_bytes!("fixtures/GeistMono-Regular.ttf");
    const BOLD: &[u8] = include_bytes!("fixtures/GeistMono-Bold.otf");
    const VARIABLE_MONO: &[u8] = include_bytes!("fixtures/GeistMono-Variable.ttf");

    fn store() -> (TempDir, UploadedFonts) {
        let temp = TempDir::new().unwrap();
        let fonts = UploadedFonts::new(temp.path().join("uploads"));
        (temp, fonts)
    }

    fn names(directory: &Path) -> Vec<String> {
        let mut names: Vec<_> = std::fs::read_dir(directory)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    fn sorted(mut names: Vec<String>) -> Vec<String> {
        names.sort();
        names
    }

    fn sha256(bytes: &[u8]) -> String {
        format!("{:x}", Sha256::digest(bytes))
    }

    #[tokio::test]
    async fn gathers_regular_and_bold_into_one_code_font() {
        let (temp, fonts) = store();

        let regular = fonts.add(REGULAR.to_vec()).await.unwrap();
        assert_eq!(regular.name(), "Geist Mono");
        assert_eq!(regular.roles(), [FontRole::Code]);
        assert_eq!(regular.missing(), Some(MissingFace::Bold));
        assert!(regular.faces().is_none());

        let both = fonts.add(BOLD.to_vec()).await.unwrap();
        assert_eq!(both.id, regular.id);
        assert_eq!(both.missing(), None);
        assert_eq!(both.bytes(), (REGULAR.len() + BOLD.len()) as u64);
        let weights: Vec<_> = both
            .faces()
            .unwrap()
            .iter()
            .map(|face| face.weight)
            .collect();
        assert_eq!(
            weights,
            [
                FaceWeight::Fixed { weight: 400 },
                FaceWeight::Fixed { weight: 700 }
            ]
        );

        let directory = temp.path().join("uploads").join(&both.id);
        assert_eq!(
            names(&directory),
            sorted(vec![
                format!("{}.otf", sha256(BOLD)),
                format!("{}.otf.gz", sha256(BOLD)),
                format!("{}.ttf", sha256(REGULAR)),
                format!("{}.ttf.gz", sha256(REGULAR)),
                FONT_RECORD.to_string(),
            ])
        );
        assert_eq!(fonts.list().await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn keeps_a_gzip_copy_of_each_face() {
        let (_temp, fonts) = store();
        fonts.add(REGULAR.to_vec()).await.unwrap();

        let file = fonts.face_file(&sha256(REGULAR)).await.unwrap().unwrap();
        assert_eq!(file.format, FileFormat::Truetype);
        assert_eq!(std::fs::read(&file.path).unwrap(), REGULAR);
        let mut unpacked = Vec::new();
        GzDecoder::new(std::fs::File::open(&file.gzip).unwrap())
            .read_to_end(&mut unpacked)
            .unwrap();
        assert_eq!(unpacked, REGULAR);
        assert!(std::fs::metadata(&file.gzip).unwrap().len() < REGULAR.len() as u64);
        assert!(fonts.face_file("not-a-hash").await.unwrap().is_none());
    }

    #[tokio::test]
    async fn a_variable_face_replaces_the_font_and_serves_both_roles() {
        let (temp, fonts) = store();
        let regular = fonts.add(REGULAR.to_vec()).await.unwrap();

        let variable = fonts.add(VARIABLE_MONO.to_vec()).await.unwrap();
        assert_eq!(variable.id, regular.id);
        assert!(variable.variable());
        assert_eq!(variable.roles(), [FontRole::Interface, FontRole::Code]);
        assert_eq!(variable.missing(), None);
        assert_eq!(
            names(&temp.path().join("uploads").join(&variable.id)),
            sorted(vec![
                FONT_RECORD.to_string(),
                format!("{}.ttf", sha256(VARIABLE_MONO)),
                format!("{}.ttf.gz", sha256(VARIABLE_MONO)),
            ])
        );

        let static_again = fonts.add(BOLD.to_vec()).await.unwrap();
        assert!(!static_again.variable());
        assert_eq!(static_again.missing(), Some(MissingFace::Regular));
    }

    #[tokio::test]
    async fn a_proportional_variable_font_is_for_the_interface_only() {
        let (_temp, fonts) = store();
        let font = fonts
            .add(include_bytes!("fixtures/Geist-Variable.ttf").to_vec())
            .await
            .unwrap();
        assert_eq!(font.name(), "Geist");
        assert_eq!(font.roles(), [FontRole::Interface]);
    }

    #[tokio::test]
    async fn the_same_file_twice_changes_nothing() {
        let (_temp, fonts) = store();
        fonts.add(REGULAR.to_vec()).await.unwrap();
        let again = fonts.add(REGULAR.to_vec()).await.unwrap();
        assert_eq!(again.record.faces.len(), 1);
    }

    #[tokio::test]
    async fn names_why_a_font_is_not_kept() {
        let (temp, fonts) = store();
        let rejected = |bytes: &[u8]| {
            let fonts = fonts.clone();
            let bytes = bytes.to_vec();
            async move { fonts.add(bytes).await.err().unwrap() }
        };
        assert!(matches!(
            rejected(include_bytes!("fixtures/GeistMono-Italic.ttf")).await,
            AddFontError::Unusable(UnusableFont::Italic)
        ));
        assert!(matches!(
            rejected(include_bytes!("fixtures/GeistMono-Medium.ttf")).await,
            AddFontError::Unusable(UnusableFont::UnusedWeight(500))
        ));
        assert!(matches!(
            rejected(include_bytes!("fixtures/GeistMono-Narrow.ttf")).await,
            AddFontError::Unusable(UnusableFont::NarrowVariableRange { min: 300, max: 500 })
        ));
        assert!(matches!(
            rejected(include_bytes!("fixtures/Geist-Regular.ttf")).await,
            AddFontError::Unusable(UnusableFont::NotMonospaced)
        ));
        assert!(matches!(
            rejected(include_bytes!("fixtures/GeistMono.ttc")).await,
            AddFontError::Unreadable(UnreadableFont::Collection)
        ));
        assert!(matches!(
            rejected(include_bytes!("fixtures/GeistMono-Regular.woff2")).await,
            AddFontError::Unreadable(UnreadableFont::WebFont)
        ));
        assert!(!temp.path().join("uploads").exists());
    }

    #[tokio::test]
    async fn removes_a_font_by_its_id_only() {
        let (temp, fonts) = store();
        let font = fonts.add(REGULAR.to_vec()).await.unwrap();

        fonts.remove("../uploads").await.unwrap();
        fonts.remove("upload-not-a-uuid").await.unwrap();
        assert!(fonts.find(&font.id).await.unwrap().is_some());

        fonts.remove(&font.id).await.unwrap();
        assert!(fonts.find(&font.id).await.unwrap().is_none());
        assert!(!temp.path().join("uploads").join(&font.id).exists());
        fonts.remove(&font.id).await.unwrap();
    }

    #[tokio::test]
    async fn skips_a_font_whose_record_cannot_be_read() {
        let (temp, fonts) = store();
        let font = fonts.add(REGULAR.to_vec()).await.unwrap();
        let other = temp
            .path()
            .join("uploads")
            .join(format!("{ID_PREFIX}{}", Uuid::new_v4()));
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(other.join(FONT_RECORD), "{").unwrap();
        std::fs::create_dir_all(temp.path().join("uploads/not-an-upload")).unwrap();

        let ids: Vec<_> = fonts
            .list()
            .await
            .unwrap()
            .into_iter()
            .map(|font| font.id)
            .collect();
        assert_eq!(ids, [font.id]);
    }
}
