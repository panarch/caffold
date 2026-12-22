use std::{
    collections::HashSet,
    fs::File,
    io::{self, Read},
};

use lzma_rust2::XzReader;
use sha2::{Digest, Sha256};

use super::super::preset_catalog::{PresetFile, PresetFont};

pub(super) async fn extract(
    archive: File,
    preset: &'static PresetFont,
) -> Result<Vec<(&'static PresetFile, Vec<u8>)>, String> {
    let (send, receive) = tokio::sync::oneshot::channel();
    tokio::task::spawn_blocking(move || {
        let files = selected_files(archive, preset, || send.is_closed());
        let _ = send.send(files);
    });
    receive.await.map_err(|error| error.to_string())?
}

/// The verified upstream archive may contain many other families and styles.
fn selected_files(
    archive: File,
    preset: &'static PresetFont,
    cancelled: impl Fn() -> bool,
) -> Result<Vec<(&'static PresetFile, Vec<u8>)>, String> {
    let reader = XzReader::new(archive, false);
    // Bound the expanded tar stream as well as each selected member.
    let mut limited = reader.take(2 * 1024 * 1024 * 1024);
    let files = read_members(&mut limited, preset, cancelled).map_err(|e| e.to_string())?;
    if limited.limit() == 0 {
        return Err("The expanded font archive exceeded the size limit.".into());
    }
    Ok(files)
}

fn read_members(
    reader: impl Read,
    preset: &'static PresetFont,
    cancelled: impl Fn() -> bool,
) -> io::Result<Vec<(&'static PresetFile, Vec<u8>)>> {
    let mut archive = tar::Archive::new(reader);
    let mut found = HashSet::new();
    let mut files = Vec::new();
    for entry in archive.entries()? {
        if cancelled() {
            return Err(io::Error::other("Font installation cancelled."));
        }
        let mut entry = entry?;
        let Some(file) = preset
            .files()
            .find(|file| entry.path_bytes().as_ref() == file.path.as_bytes())
        else {
            continue;
        };

        if !entry.header().entry_type().is_file()
            || entry.size() != file.bytes
            || !found.insert(file.path)
        {
            return Err(io::Error::other("Invalid font archive member."));
        }
        let mut bytes = Vec::with_capacity(file.bytes as usize);
        entry.read_to_end(&mut bytes)?;
        if bytes.len() as u64 != file.bytes
            || format!("{:x}", Sha256::digest(&bytes)) != file.sha256
        {
            return Err(io::Error::other(
                "The font archive member failed verification.",
            ));
        }
        files.push((file, bytes));
    }
    if files.len() != preset.files().count() {
        return Err(io::Error::other(
            "The font archive is missing a pinned file.",
        ));
    }
    Ok(files)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::fonts::tests::{fixture_bytes, fixture_catalog};

    fn tar(members: &[(&str, &[u8])]) -> Vec<u8> {
        let mut builder = tar::Builder::new(Vec::new());
        for (name, bytes) in members {
            let mut header = tar::Header::new_gnu();
            header.set_size(bytes.len() as u64);
            builder.append_data(&mut header, name, *bytes).unwrap();
        }
        builder.into_inner().unwrap()
    }

    #[test]
    fn selects_only_pinned_members_and_checks_their_contents() {
        let fixture = &fixture_catalog(String::new())[0];
        let face = fixture_bytes("GeistMono-Regular.ttf");
        let license = fixture_bytes("OFL.txt");
        let archive = tar(&[
            ("extra/file", b"unused"),
            ("OFL.txt", &license),
            ("GeistMono-Regular.ttf", &face),
        ]);
        let files = read_members(&archive[..], fixture, || false).unwrap();
        assert_eq!(files.len(), 2);
        assert_eq!(files[0].1, license);
        assert_eq!(files[1].1, face);
    }

    #[test]
    fn cancellation_interrupts_extraction() {
        let fixture = &fixture_catalog(String::new())[0];
        let archive = tar(&[("extra", b"unused")]);
        let error = read_members(&archive[..], fixture, || true).err().unwrap();
        assert!(error.to_string().contains("cancelled"));
    }

    #[test]
    fn refuses_a_member_of_the_wrong_size() {
        let fixture = &fixture_catalog(String::new())[0];
        let archive = tar(&[("OFL.txt", b"too short")]);
        let error = read_members(&archive[..], fixture, || false).err().unwrap();
        assert!(error.to_string().contains("Invalid font archive member"));
    }

    #[test]
    fn refuses_a_repeated_member() {
        let fixture = &fixture_catalog(String::new())[0];
        let license = fixture_bytes("OFL.txt");
        let archive = tar(&[("OFL.txt", &license), ("OFL.txt", &license)]);
        let error = read_members(&archive[..], fixture, || false).err().unwrap();
        assert!(error.to_string().contains("Invalid font archive member"));
    }

    #[test]
    fn refuses_changed_bytes_of_the_expected_size() {
        let fixture = &fixture_catalog(String::new())[0];
        let mut license = fixture_bytes("OFL.txt");
        license[0] ^= 1;
        let archive = tar(&[("OFL.txt", &license)]);
        let error = read_members(&archive[..], fixture, || false).err().unwrap();
        assert!(error.to_string().contains("failed verification"));
    }

    #[test]
    fn refuses_an_incomplete_family() {
        let fixture = &fixture_catalog(String::new())[0];
        let archive = tar(&[("OFL.txt", &fixture_bytes("OFL.txt"))]);
        let error = read_members(&archive[..], fixture, || false).err().unwrap();
        assert!(error.to_string().contains("missing a pinned file"));
    }
}
