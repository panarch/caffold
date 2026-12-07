use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::{PoisonError, RwLock},
};

use serde::{Deserialize, Serialize};
use thiserror::Error;

const KEYWORDS_FILE_NAME: &str = "keywords.json";

// How many keywords the list holds and how long each may be: xAI refuses a
// longer list or keyword, and its bounds are the narrowest of the providers
// that receive the list.
const MAX_KEYWORDS: usize = 100;
const MAX_KEYWORD_CHARS: usize = 50;

/// The names and terms a person listed for cloud transcription to listen for.
///
/// Each cloud provider receives the list with every recording as a hint. A
/// fresh installation has an empty list, which sends nothing extra.
pub(super) struct KeywordStore {
    directory: PathBuf,
    keywords: RwLock<Result<Vec<String>, String>>,
}

impl KeywordStore {
    pub(super) fn open(directory: PathBuf) -> Self {
        let keywords = read_keywords(&directory.join(KEYWORDS_FILE_NAME));
        Self {
            directory,
            keywords: RwLock::new(keywords),
        }
    }

    pub(super) fn keywords(&self) -> Result<Vec<String>, KeywordError> {
        match &*self.keywords.read().unwrap_or_else(PoisonError::into_inner) {
            Ok(keywords) => Ok(keywords.clone()),
            Err(message) => Err(KeywordError::Unreadable(message.clone())),
        }
    }

    /// Saves the lines a person wrote as the list: each line trimmed, without
    /// blank lines or a line already listed.
    pub(super) fn save(&self, lines: &[String]) -> Result<(), KeywordError> {
        let keywords = keyword_list(lines)?;
        let mut current = self
            .keywords
            .write()
            .unwrap_or_else(PoisonError::into_inner);
        write_keywords(&self.directory, &keywords)?;
        *current = Ok(keywords);
        Ok(())
    }
}

#[derive(Debug, Error)]
pub(super) enum KeywordError {
    #[error("the stored keywords could not be read: {0}")]
    Unreadable(String),
    #[error("Keep the list to {MAX_KEYWORDS} keywords.")]
    TooMany,
    #[error("Keep each keyword to {MAX_KEYWORD_CHARS} characters: \"{0}\" is longer.")]
    TooLong(String),
    /// OpenAI refuses the whole recording when a keyword holds one of these.
    #[error("Keywords cannot contain <, >, or a line break: \"{0}\".")]
    ForbiddenCharacter(String),
    #[error("the keywords could not be saved: {0}")]
    Write(#[from] io::Error),
}

fn keyword_list(lines: &[String]) -> Result<Vec<String>, KeywordError> {
    let mut keywords: Vec<String> = Vec::new();
    for keyword in lines.iter().map(|line| line.trim()) {
        if keyword.is_empty() || keywords.iter().any(|listed| listed == keyword) {
            continue;
        }
        if keyword.contains(['<', '>', '\r', '\n']) {
            return Err(KeywordError::ForbiddenCharacter(keyword.to_string()));
        }
        if keyword.chars().count() > MAX_KEYWORD_CHARS {
            return Err(KeywordError::TooLong(keyword.to_string()));
        }
        if keywords.len() == MAX_KEYWORDS {
            return Err(KeywordError::TooMany);
        }
        keywords.push(keyword.to_string());
    }
    Ok(keywords)
}

#[derive(Deserialize, Serialize)]
struct StoredKeywords {
    keywords: Vec<String>,
}

fn read_keywords(path: &Path) -> Result<Vec<String>, String> {
    match fs::read(path) {
        Ok(body) => serde_json::from_slice::<StoredKeywords>(&body)
            .map(|stored| stored.keywords)
            .map_err(|error| error.to_string()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(error.to_string()),
    }
}

fn write_keywords(directory: &Path, keywords: &[String]) -> io::Result<()> {
    fs::create_dir_all(directory)?;
    let body = serde_json::to_vec_pretty(&StoredKeywords {
        keywords: keywords.to_vec(),
    })
    .map_err(io::Error::other)?;
    let path = directory.join(KEYWORDS_FILE_NAME);
    let replacement = path.with_extension("json.tmp");
    fs::write(&replacement, body)?;
    fs::rename(&replacement, path)
}

#[cfg(test)]
mod tests {
    use tempfile::TempDir;

    use super::*;

    fn lines(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    #[test]
    fn a_fresh_installation_has_no_keywords_and_writes_no_file() {
        let temp = TempDir::new().unwrap();
        let store = KeywordStore::open(temp.path().join("voice"));

        assert_eq!(store.keywords().unwrap(), Vec::<String>::new());
        assert!(!temp.path().join("voice").exists());
    }

    #[test]
    fn saved_keywords_survive_reopening() {
        let temp = TempDir::new().unwrap();
        let store = KeywordStore::open(temp.path().join("voice"));

        store
            .save(&lines(&["Caffold", ".caffold", "GlueSQL", "커밋"]))
            .unwrap();

        assert_eq!(
            KeywordStore::open(temp.path().join("voice"))
                .keywords()
                .unwrap(),
            lines(&["Caffold", ".caffold", "GlueSQL", "커밋"])
        );
        assert!(!temp.path().join("voice/keywords.json.tmp").exists());
    }

    #[test]
    fn saving_trims_each_line_and_drops_blank_and_repeated_lines() {
        let temp = TempDir::new().unwrap();
        let store = KeywordStore::open(temp.path().join("voice"));

        store
            .save(&lines(&[
                "  Caffold ",
                "",
                "   ",
                "GlueSQL",
                "Caffold",
                "caffold",
            ]))
            .unwrap();

        assert_eq!(
            store.keywords().unwrap(),
            lines(&["Caffold", "GlueSQL", "caffold"])
        );
    }

    #[test]
    fn saving_no_lines_clears_the_list() {
        let temp = TempDir::new().unwrap();
        let store = KeywordStore::open(temp.path().join("voice"));
        store.save(&lines(&["Caffold"])).unwrap();

        store.save(&lines(&["", "  "])).unwrap();

        assert_eq!(store.keywords().unwrap(), Vec::<String>::new());
        assert_eq!(
            KeywordStore::open(temp.path().join("voice"))
                .keywords()
                .unwrap(),
            Vec::<String>::new()
        );
    }

    #[test]
    fn a_keyword_with_a_forbidden_character_is_refused_and_changes_nothing() {
        let temp = TempDir::new().unwrap();
        let store = KeywordStore::open(temp.path().join("voice"));
        store.save(&lines(&["Caffold"])).unwrap();

        for keyword in ["<Caffold>", "a>b", "first\nsecond", "first\rsecond"] {
            let refused = store.save(&lines(&["GlueSQL", keyword])).unwrap_err();

            assert!(
                matches!(&refused, KeywordError::ForbiddenCharacter(named) if named == keyword),
                "{keyword:?}"
            );
            assert_eq!(store.keywords().unwrap(), lines(&["Caffold"]));
        }
    }

    #[test]
    fn a_keyword_longer_than_fifty_characters_is_refused() {
        let temp = TempDir::new().unwrap();
        let store = KeywordStore::open(temp.path().join("voice"));
        let fifty = "가".repeat(MAX_KEYWORD_CHARS);
        let fifty_one = "가".repeat(MAX_KEYWORD_CHARS + 1);

        store.save(std::slice::from_ref(&fifty)).unwrap();
        let refused = store.save(std::slice::from_ref(&fifty_one)).unwrap_err();

        assert!(matches!(&refused, KeywordError::TooLong(named) if *named == fifty_one));
        assert_eq!(
            refused.to_string(),
            format!("Keep each keyword to 50 characters: \"{fifty_one}\" is longer.")
        );
        assert_eq!(store.keywords().unwrap(), [fifty]);
    }

    #[test]
    fn a_list_longer_than_a_hundred_keywords_is_refused() {
        let temp = TempDir::new().unwrap();
        let store = KeywordStore::open(temp.path().join("voice"));
        let hundred = (1..=MAX_KEYWORDS)
            .map(|number| format!("term {number}"))
            .collect::<Vec<_>>();
        let mut hundred_and_one = hundred.clone();
        hundred_and_one.push("term 101".to_string());

        store.save(&hundred).unwrap();
        let refused = store.save(&hundred_and_one).unwrap_err();

        assert!(matches!(refused, KeywordError::TooMany));
        assert_eq!(refused.to_string(), "Keep the list to 100 keywords.");
        assert_eq!(store.keywords().unwrap(), hundred);

        let mut repeated = hundred.clone();
        repeated.push("term 1".to_string());
        store.save(&repeated).unwrap();
        assert_eq!(store.keywords().unwrap(), hundred);
    }

    #[test]
    fn unreadable_keywords_stay_an_error_until_they_are_saved_again() {
        let temp = TempDir::new().unwrap();
        let directory = temp.path().join("voice");
        fs::create_dir_all(&directory).unwrap();
        fs::write(directory.join("keywords.json"), "{ not json").unwrap();
        let store = KeywordStore::open(directory);

        assert!(matches!(store.keywords(), Err(KeywordError::Unreadable(_))));

        store.save(&lines(&["Caffold"])).unwrap();

        assert_eq!(store.keywords().unwrap(), lines(&["Caffold"]));
    }

    #[test]
    fn a_directory_that_is_a_file_can_be_neither_read_nor_written() {
        let temp = TempDir::new().unwrap();
        let directory = temp.path().join("voice");
        fs::write(&directory, "not a directory").unwrap();
        let store = KeywordStore::open(directory);

        assert!(matches!(store.keywords(), Err(KeywordError::Unreadable(_))));
        assert!(matches!(
            store.save(&lines(&["Caffold"])),
            Err(KeywordError::Write(_))
        ));
    }
}
