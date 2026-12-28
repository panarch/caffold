//! Open an already resolved path without following any symlinks.
use rustix::fs::{AtFlags, FileType, Mode, OFlags, open, openat, statat};
use std::{
    fs::File,
    io,
    path::{Component, Path},
};

pub(super) fn open_resolved(root: &Path, logical: &Path) -> io::Result<File> {
    let mut directory = open("/", directory_flags(), Mode::empty())?;
    // Starting at / also refuses a symlink in an ancestor of the configured root.
    for component in root
        .components()
        .chain(logical.parent().into_iter().flat_map(Path::components))
    {
        match component {
            Component::RootDir => {}
            Component::Normal(name) => {
                directory = openat(&directory, name, directory_flags(), Mode::empty())?;
            }
            _ => return Err(io::Error::other("the resolved file path changed; retry")),
        }
    }

    let name = logical
        .file_name()
        .ok_or_else(|| io::Error::other("not a regular file"))?;
    let metadata = statat(&directory, name, AtFlags::SYMLINK_NOFOLLOW)?;
    if FileType::from_raw_mode(metadata.st_mode) != FileType::RegularFile {
        return Err(io::Error::other(
            "not a regular file, or the path changed; retry",
        ));
    }
    // NONBLOCK keeps a regular file swapped for a FIFO from blocking open.
    // The opened handle is checked again before reading any bytes.
    Ok(File::from(openat(
        &directory,
        name,
        OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK,
        Mode::empty(),
    )?))
}

fn directory_flags() -> OFlags {
    // Traversal needs search permission, not permission to list a directory.
    #[cfg(target_os = "macos")]
    let access = OFlags::from_bits_retain(libc::O_SEARCH as _);
    #[cfg(target_os = "linux")]
    let access = OFlags::PATH;
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let access = OFlags::RDONLY;
    access | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::DIRECTORY
}
