//! Browser registrations belong to this server, including while the task
//! database is migrating. Pending keys live only in memory.

mod audit;
mod routes;

pub(super) use routes::response_policy;

use std::{
    collections::HashMap,
    fs::{self, OpenOptions},
    io::{self, Write},
    os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
};

use axum::http::StatusCode;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use tokio::sync::{mpsc, watch};

use audit::{Audit, Event};

const DAY: i64 = 86_400;
const TOKEN_LIFETIME: i64 = 30 * DAY;
const USAGE_INTERVAL: i64 = 10 * 60;
const PAIR_LIFETIME: i64 = 300;
const ALPHABET: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

type Hash = [u8; 32];

#[derive(Clone)]
pub(super) struct BrowserAuth {
    store: Arc<Mutex<Store>>,
    cookie: String,
    registrations: mpsc::Sender<()>,
}

struct Store {
    directory: PathBuf,
    host: Hash,
    devices: Vec<Device>,
    pending: HashMap<Hash, PendingKey>,
    audit: Audit,

    attempts: u32,
    failures: u32,
    window: i64,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum Issuer {
    Host,
    Device(String),
}

impl Issuer {
    fn label(&self) -> &str {
        match self {
            Self::Host => "host",
            Self::Device(id) => id,
        }
    }
}

struct PendingKey {
    issuer: Issuer,
    expires: i64,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Device {
    id: String,
    alias: String,
    browser: String,
    #[serde(default)]
    ipad: bool,
    issuer: Issuer,
    registered_at: i64,
    issued_at: i64,
    token_hash: Hash,

    // Read the original inline value, but keep display updates out of devices.json.
    #[serde(default, skip_serializing)]
    last_used_at: i64,

    // Removing the last sender ends all viewers, independently of rotation.
    #[serde(skip, default = "connection")]
    connected: watch::Sender<()>,
}

impl Device {
    fn expires_at(&self) -> i64 {
        self.issued_at + TOKEN_LIFETIME
    }
}

#[derive(Clone)]
pub(super) struct VerifiedDevice {
    pub(super) id: String,
    connection: watch::Receiver<()>,
}

impl VerifiedDevice {
    pub(super) async fn closed(mut self) {
        let _ = self.connection.changed().await;
    }

    #[cfg(test)]
    pub(in crate::app) fn fixture() -> Self {
        let (sender, receiver) = watch::channel(());
        tokio::spawn(async move { sender.closed().await });

        Self {
            id: "TEST".into(),
            connection: receiver,
        }
    }
}

impl BrowserAuth {
    pub(super) fn open(data: &Path, port: u16) -> io::Result<(Self, mpsc::Receiver<()>)> {
        let directory = data.join("auth");
        match fs::DirBuilder::new().mode(0o700).create(&directory) {
            Ok(()) => {}
            Err(e)
                if e.kind() == io::ErrorKind::AlreadyExists
                    && directory.symlink_metadata()?.is_dir() =>
            {
                fs::set_permissions(&directory, fs::Permissions::from_mode(0o700))?;
            }
            Err(e) => return Err(e),
        }

        let mut devices: Vec<Device> = read_json(&directory.join("devices.json"))?;
        let usage: HashMap<String, i64> = read_json(&directory.join("last-used.json"))
            .unwrap_or_else(|error| {
                tracing::warn!(%error, "Could not read device usage");
                HashMap::new()
            });

        for device in &mut devices {
            let recorded = usage.get(&device.id).copied().unwrap_or_default();
            device.last_used_at = device.issued_at.max(device.last_used_at).max(recorded);
        }

        let key = secret()?;
        let mut store = Store {
            host: digest(&key),
            devices,
            pending: HashMap::new(),
            audit: Audit::open(directory.join("events"))?,
            directory,
            window: now(),
            attempts: 0,
            failures: 0,
        };
        store.expire(now())?;

        write_private(
            &store.directory.join("host.key"),
            format!("{port}\n{key}\n").as_bytes(),
        )?;

        let (registrations, receiver) = mpsc::channel(64);
        let auth = Self {
            store: Arc::new(Mutex::new(store)),
            cookie: format!("caffold-{port}"),
            registrations,
        };

        Ok((auth, receiver))
    }

    pub(super) async fn expire_sessions(&self) {
        loop {
            let wait = {
                let mut store = self.lock();
                let now = now();
                if let Err(error) = store.expire(now) {
                    tracing::error!(%error, "Could not persist expired devices");
                }

                store
                    .devices
                    .iter()
                    .map(|d| d.expires_at() - now)
                    .min()
                    .unwrap_or(TOKEN_LIFETIME)
                    .clamp(1, TOKEN_LIFETIME)
            };

            tokio::time::sleep(std::time::Duration::from_secs(wait as u64)).await;
        }
    }

    fn lock(&self) -> MutexGuard<'_, Store> {
        self.store.lock().expect("browser authentication lock")
    }

    #[cfg(test)]
    pub(in crate::app) fn test_cookie(&self) -> axum::http::HeaderValue {
        let mut store = self.lock();
        let key = store.issue(Issuer::Host, now()).unwrap();
        let token = store.redeem(&key, "Test".into(), false, now()).unwrap();

        format!("{}={token}", self.cookie).parse().unwrap()
    }
}

impl Store {
    fn issue(&mut self, issuer: Issuer, now: i64) -> io::Result<String> {
        let mut raw = code::<16>()?;
        while self.pending.contains_key(&digest(&raw)) {
            raw = code::<16>()?;
        }

        self.audit.record(now, Event::Issued(&issuer));
        self.pending.insert(
            digest(&raw),
            PendingKey {
                issuer,
                expires: now + PAIR_LIFETIME,
            },
        );

        Ok(format!(
            "{}-{}-{}-{}",
            &raw[..4],
            &raw[4..8],
            &raw[8..12],
            &raw[12..]
        ))
    }

    fn redeem(
        &mut self,
        key: &str,
        browser: String,
        ipad: bool,
        now: i64,
    ) -> Result<String, StatusCode> {
        self.expire(now).map_err(storage)?;
        self.advance_window(now);
        if self.attempts >= 30 {
            return Err(StatusCode::TOO_MANY_REQUESTS);
        }

        let Some((hash, pending)) =
            normalize(key).and_then(|h| self.pending.get(&h).map(|p| (h, p)))
        else {
            self.attempts += 1;
            self.audit.record(now, Event::PairingFailed);
            return Err(StatusCode::UNAUTHORIZED);
        };

        let mut id = code::<6>().map_err(storage)?;
        while self.devices.iter().any(|d| d.id == id) {
            id = code::<6>().map_err(storage)?;
        }
        let token = secret().map_err(storage)?;

        let mut devices = self.devices.clone();
        devices.push(Device {
            id: id.clone(),
            alias: String::new(),
            browser,
            ipad,
            issuer: pending.issuer.clone(),
            registered_at: now,
            last_used_at: now,
            issued_at: now,
            token_hash: digest(&token),
            connected: connection(),
        });

        self.save(devices).map_err(storage)?;

        let consumed = self
            .pending
            .remove(&hash)
            .expect("key redeemed under the store lock");
        self.audit
            .record(now, Event::Registered(&id, &consumed.issuer));

        Ok(token)
    }

    fn verify(&self, token: Hash, now: i64) -> Option<VerifiedDevice> {
        let device = &self.devices[self.authenticated_index(token, now)?];

        Some(VerifiedDevice {
            id: device.id.clone(),
            connection: device.connected.subscribe(),
        })
    }

    fn record_use(
        &mut self,
        token: Hash,
        browser: String,
        ipad: bool,
        now: i64,
    ) -> Result<Option<String>, StatusCode> {
        let index = self
            .authenticated_index(token, now)
            .ok_or(StatusCode::UNAUTHORIZED)?;
        let device = &mut self.devices[index];

        if now - device.issued_at < DAY {
            if now - device.last_used_at >= USAGE_INTERVAL {
                device.last_used_at = now;
                self.save_usage();
            }
            return Ok(None);
        }

        let next = secret().map_err(storage)?;
        let mut devices = self.devices.clone();
        let device = &mut devices[index];
        device.token_hash = digest(&next);
        device.issued_at = now;
        device.last_used_at = now;
        device.browser = browser;
        device.ipad = ipad;
        self.save(devices).map_err(storage)?;

        Ok(Some(next))
    }

    fn revoke(&mut self, actor: &VerifiedDevice, id: &str, now: i64) -> Result<(), StatusCode> {
        if actor.connection.has_changed().is_err() {
            return Err(StatusCode::UNAUTHORIZED);
        }

        let mut devices = self.devices.clone();
        let index = devices
            .iter()
            .position(|d| d.id == id)
            .ok_or(StatusCode::NOT_FOUND)?;
        devices.remove(index);

        self.save(devices).map_err(storage)?;

        self.pending.retain(|_, key| key.issuer.label() != id);
        self.audit.record(now, Event::Revoked(id, &actor.id));
        Ok(())
    }

    fn expire(&mut self, now: i64) -> io::Result<()> {
        self.pending.retain(|_, key| key.expires > now);
        if !self.devices.iter().any(|d| now >= d.expires_at()) {
            return Ok(());
        }

        // An expired session must stop even if the disk has become read-only.
        self.devices.retain(|device| {
            if now < device.expires_at() {
                return true;
            }

            self.audit.record(now, Event::Expired(&device.id));
            self.pending.retain(|_, k| k.issuer.label() != device.id);
            false
        });

        self.save(self.devices.clone())
    }

    fn authenticated_index(&self, token: Hash, now: i64) -> Option<usize> {
        self.devices.iter().position(|device| {
            bool::from(device.token_hash.ct_eq(&token)) && now < device.expires_at()
        })
    }

    fn failed_authentication(&mut self, now: i64) {
        self.advance_window(now);
        if self.failures < 30 {
            self.audit.record(now, Event::AuthenticationFailed);
            self.failures += 1;
        }
    }

    fn advance_window(&mut self, now: i64) {
        if now - self.window >= 60 {
            self.attempts = 0;
            self.failures = 0;
            self.window = now;
        }
    }

    fn save(&mut self, devices: Vec<Device>) -> io::Result<()> {
        write_json(&self.directory.join("devices.json"), &devices)?;

        self.devices = devices;
        Ok(())
    }

    fn save_usage(&self) {
        let usage: HashMap<_, _> = self
            .devices
            .iter()
            .map(|device| (&device.id, device.last_used_at))
            .collect();

        if let Err(error) = write_json(&self.directory.join("last-used.json"), &usage) {
            tracing::warn!(%error, "Could not save device usage");
        }
    }
}

fn connection() -> watch::Sender<()> {
    watch::channel(()).0
}

fn storage(error: io::Error) -> StatusCode {
    tracing::error!(%error, "Could not update device authentication");
    StatusCode::INTERNAL_SERVER_ERROR
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

fn read_json<T: DeserializeOwned + Default>(path: &Path) -> io::Result<T> {
    match OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
    {
        Ok(file) => Ok(serde_json::from_reader(file)?),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(T::default()),
        Err(error) => Err(error),
    }
}

fn write_json(path: &Path, value: &impl Serialize) -> io::Result<()> {
    write_private(path, &serde_json::to_vec(value)?)
}

fn write_private(path: &Path, contents: &[u8]) -> io::Result<()> {
    let mut file = tempfile::NamedTempFile::new_in(path.parent().expect("auth directory"))?;
    file.write_all(contents)?;
    file.persist(path)?;
    Ok(())
}

fn digest(value: &str) -> Hash {
    Sha256::digest(value.as_bytes()).into()
}

fn secret() -> io::Result<String> {
    Ok(URL_SAFE_NO_PAD.encode(random::<32>()?))
}

fn code<const N: usize>() -> io::Result<String> {
    Ok(random::<N>()?
        .into_iter()
        .map(|b| ALPHABET[usize::from(b & 31)] as char)
        .collect())
}

fn random<const N: usize>() -> io::Result<[u8; N]> {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).map_err(io::Error::other)?;
    Ok(bytes)
}

fn normalize(input: &str) -> Option<Hash> {
    let key = input.replace([' ', '-'], "").to_ascii_uppercase();
    (key.len() == 16 && key.bytes().all(|c| ALPHABET.contains(&c))).then(|| digest(&key))
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    use crate::{app::local_router, fs::RootedFs};
    use axum::{
        body::{Body, to_bytes},
        http::{Request, header},
    };
    use tower::ServiceExt;

    use super::*;

    #[test]
    fn restart_replaces_the_host_key_and_forgets_only_pending_keys() {
        let (dir, auth) = setup();
        let host = dir.path().join("auth/host.key");
        assert_eq!(host.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(
            host.parent()
                .unwrap()
                .metadata()
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o700
        );

        let previous = fs::read(&host).unwrap();
        let time = now();
        let key = auth.lock().issue(Issuer::Host, time).unwrap();
        let token = auth
            .lock()
            .redeem(&key, "Test".into(), false, time)
            .unwrap();
        let unused = auth.lock().issue(Issuer::Host, time).unwrap();
        drop(auth);

        let (auth, _) = BrowserAuth::open(dir.path(), 5178).unwrap();
        assert!(previous != fs::read(host).unwrap());
        assert!(auth.lock().verify(digest(&token), time).is_some());
        assert!(
            auth.lock()
                .redeem(&unused, String::new(), false, time)
                .is_err()
        );

        let history = fs::read_to_string(dir.path().join("auth/events/00000001.log")).unwrap();
        for secret in [key, unused, token] {
            assert!(!history.contains(&secret));
        }
    }

    #[test]
    fn a_corrupt_device_list_is_not_replaced_on_startup() {
        let (dir, auth) = setup();
        drop(auth);

        fs::write(dir.path().join("auth/devices.json"), b"bad data").unwrap();
        assert!(BrowserAuth::open(dir.path(), 5178).is_err());
    }

    #[test]
    fn existing_registrations_keep_their_token_and_inline_usage() {
        let (dir, auth) = setup();
        let time = now();
        let file = dir.path().join("auth/devices.json");
        let legacy = serde_json::json!([{
            "id": "CAFF22", "alias": "Desk", "browser": "Mac OS", "issuer": "host",
            "registeredAt": time - DAY, "issuedAt": time - 900, "lastUsedAt": time - 120,
            "tokenHash": digest("original")
        }]);
        write_json(&file, &legacy).unwrap();
        drop(auth);

        let (auth, _) = BrowserAuth::open(dir.path(), 5178).unwrap();
        let store = auth.lock();
        let device = &store.devices[0];
        assert_eq!(store.verify(digest("original"), time).unwrap().id, "CAFF22");
        assert_eq!(device.last_used_at, time - 120);
        assert_eq!(device.issued_at, time - 900);
        assert!(!device.ipad);
        assert_eq!(read_json::<serde_json::Value>(&file).unwrap(), legacy);
    }

    #[tokio::test]
    async fn the_expiry_loop_closes_only_connections_with_an_expired_token() {
        use futures_util::FutureExt;

        let (_dir, auth) = setup();
        let time = now();
        let expired = time - TOKEN_LIFETIME;
        let (old, active) = {
            let mut store = auth.lock();
            let key = store.issue(Issuer::Host, expired).unwrap();
            let first = store.redeem(&key, "A".into(), false, expired).unwrap();
            let old = store.verify(digest(&first), expired).unwrap();
            store.devices[0].last_used_at = time;

            let key = store.issue(Issuer::Host, time - DAY).unwrap();
            let second = store.redeem(&key, "B".into(), false, time - DAY).unwrap();
            let active = store.verify(digest(&second), time).unwrap();
            (old, active)
        };

        // Poll through the first sweep, stopping at the next deadline.
        assert!(auth.expire_sessions().now_or_never().is_none());
        assert!(old.closed().now_or_never().is_some());
        assert!(active.closed().now_or_never().is_none());
        assert_eq!(auth.lock().devices.len(), 1);
    }

    #[test]
    fn failed_attempts_stop_before_key_validation_and_reset_at_one_minute() {
        let (_dir, auth) = setup();
        let mut store = auth.lock();
        let time = store.window;
        let key = store.issue(Issuer::Host, time).unwrap();

        for i in 0..30 {
            assert_eq!(
                store
                    .redeem(&i.to_string(), String::new(), false, time)
                    .err(),
                Some(StatusCode::UNAUTHORIZED)
            );
        }

        assert_eq!(
            store.redeem(&key, String::new(), false, time + 59).err(),
            Some(StatusCode::TOO_MANY_REQUESTS)
        );
        assert!(store.redeem(&key, String::new(), false, time + 60).is_ok());
    }

    #[test]
    fn one_key_can_only_register_one_concurrent_browser() {
        const BROWSERS: usize = 8;

        let (_dir, auth) = setup();
        let key = auth.lock().issue(Issuer::Host, 10).unwrap();
        assert_eq!(key.len(), 19);

        let input = key.to_lowercase().replace('-', " ");
        let start = std::sync::Barrier::new(BROWSERS);

        std::thread::scope(|scope| {
            let mut contenders = Vec::new();
            for _ in 0..BROWSERS {
                contenders.push(scope.spawn(|| {
                    start.wait();
                    auth.lock().redeem(&input, "Chrome".into(), false, 309)
                }));
            }

            let mut registered = 0;
            for contender in contenders {
                match contender.join().unwrap() {
                    Ok(_) => registered += 1,
                    Err(status) => assert_eq!(status, StatusCode::UNAUTHORIZED),
                }
            }
            assert_eq!(registered, 1);
        });
        assert_eq!(auth.lock().devices.len(), 1);
    }

    #[test]
    fn pairing_key_expires_at_five_minutes() {
        let (_dir, auth) = setup();
        let mut store = auth.lock();
        let before = store.issue(Issuer::Host, 0).unwrap();
        let at = store.issue(Issuer::Host, 0).unwrap();
        let after = store.issue(Issuer::Host, 0).unwrap();

        assert!(store.redeem(&before, String::new(), false, 299).is_ok());
        for (key, time) in [(at, 300), (after, 301)] {
            let result = store.redeem(&key, String::new(), false, time);
            assert_eq!(result, Err(StatusCode::UNAUTHORIZED));
        }
        assert_eq!(store.devices.len(), 1);
    }

    #[test]
    fn a_failed_save_preserves_the_key_and_the_previous_device_list() {
        let (dir, auth) = setup();
        let mut store = auth.lock();
        let key = store.issue(Issuer::Host, 0).unwrap();
        let file = dir.path().join("auth/devices.json");

        fs::create_dir(&file).unwrap();
        assert!(store.redeem(&key, "Test".into(), false, 1).is_err());
        assert!(store.devices.is_empty());

        fs::remove_dir(&file).unwrap();
        let token = store.redeem(&key, "Test".into(), false, 2).unwrap();

        assert!(store.verify(digest(&token), 2).is_some());
        assert!(!fs::read_to_string(&file).unwrap().contains(&token));
        assert_eq!(file.metadata().unwrap().permissions().mode() & 0o777, 0o600);
    }

    #[test]
    fn usage_writes_only_the_display_file_at_ten_minutes_and_survives_restart() {
        use std::os::unix::fs::MetadataExt;

        let (dir, auth) = setup();
        let devices = dir.path().join("auth/devices.json");
        let usage = dir.path().join("auth/last-used.json");
        let time = now() - 1200;
        let mut store = auth.lock();
        let key = store.issue(Issuer::Host, time).unwrap();
        let token = digest(&store.redeem(&key, "Mac".into(), false, time).unwrap());
        let inode = devices.metadata().unwrap().ino();
        assert!(!fs::read_to_string(&devices).unwrap().contains("lastUsedAt"));

        store
            .record_use(token, "Safari".into(), true, time + 599)
            .unwrap();
        assert!(!usage.exists());
        assert_eq!(store.devices[0].last_used_at, time);

        store
            .record_use(token, "Safari".into(), true, time + 600)
            .unwrap();
        let stamp = usage.metadata().unwrap();
        assert_eq!(stamp.permissions().mode() & 0o777, 0o600);
        let id = store.devices[0].id.clone();
        let recorded: HashMap<String, i64> = read_json(&usage).unwrap();
        assert_eq!(recorded, HashMap::from([(id, time + 600)]));

        store
            .record_use(token, "Safari".into(), true, time + 601)
            .unwrap();
        assert_eq!(usage.metadata().unwrap().ino(), stamp.ino());
        assert_eq!(devices.metadata().unwrap().ino(), inode);
        drop(store);
        drop(auth);

        let (auth, _) = BrowserAuth::open(dir.path(), 5178).unwrap();
        let store = auth.lock();
        assert_eq!(store.devices[0].last_used_at, time + 600);
        assert_eq!(store.devices[0].browser, "Mac");
        assert!(!store.devices[0].ipad);
        assert!(store.verify(token, time + TOKEN_LIFETIME - 1).is_some());
        assert!(store.verify(token, time + TOKEN_LIFETIME).is_none());
    }

    #[test]
    fn unavailable_usage_neither_blocks_rotation_nor_extends_the_session() {
        let (dir, auth) = setup();
        let time = now() - DAY;
        let key = auth.lock().issue(Issuer::Host, time).unwrap();
        let token = digest(&auth.lock().redeem(&key, "Mac".into(), false, time).unwrap());
        let usage = dir.path().join("auth/last-used.json");
        fs::create_dir(&usage).unwrap();
        drop(auth);

        let (auth, _) = BrowserAuth::open(dir.path(), 5178).unwrap();
        let mut store = auth.lock();
        let device = store.verify(token, time).unwrap();

        let before = store.record_use(token, "Safari".into(), true, time + DAY - 1);
        assert_eq!(before, Ok(None));
        assert_eq!(store.devices[0].last_used_at, time + DAY - 1);
        assert!(!store.devices[0].ipad);

        let rotated = store.record_use(token, "Safari".into(), true, time + DAY);
        let next = digest(&rotated.unwrap().unwrap());
        assert_eq!(store.devices[0].browser, "Safari");
        assert!(store.devices[0].ipad);
        assert_eq!(store.verify(next, time + DAY).unwrap().id, device.id);
        drop(store);
        drop(auth);

        let (auth, _) = BrowserAuth::open(dir.path(), 5178).unwrap();
        let mut store = auth.lock();
        assert!(store.devices[0].ipad);
        assert_eq!(store.devices[0].last_used_at, time + DAY);

        let end = time + DAY + TOKEN_LIFETIME;
        store.devices[0].last_used_at = end;
        assert!(store.verify(next, end - 1).is_some());
        let expired = store.record_use(next, "Safari".into(), true, end);
        assert_eq!(expired, Err(StatusCode::UNAUTHORIZED));
        store.expire(end).unwrap();
        assert!(store.devices.is_empty());
    }

    #[test]
    fn only_a_successful_rotation_restarts_the_thirty_day_lifetime() {
        let (_dir, auth) = setup();
        let mut store = auth.lock();
        let key = store.issue(Issuer::Host, 0).unwrap();
        let first = store.redeem(&key, "Mac".into(), false, 0).unwrap();
        let mut token = digest(&first);

        for day in 1..=31 {
            let time = day * DAY;
            let before = store.record_use(token, "Mac".into(), false, time - 1);
            assert_eq!(before, Ok(None));
            assert_eq!(store.devices[0].issued_at, time - DAY);

            let rotated = store.record_use(token, "Mac".into(), false, time);
            token = digest(&rotated.unwrap().unwrap());
            assert_eq!(store.devices[0].issued_at, time);
        }

        let late = 31 * DAY + 29 * DAY;
        store.expire(late).unwrap();
        assert_eq!(store.devices[0].issued_at, 31 * DAY);
        let rotated = store.record_use(token, "Mac".into(), false, late);
        let next = digest(&rotated.unwrap().unwrap());
        assert!(store.verify(next, late + TOKEN_LIFETIME - 1).is_some());
        assert!(store.verify(next, late + TOKEN_LIFETIME).is_none());
    }

    #[test]
    fn rotation_preserves_connections_and_revocation_does_not_cascade() {
        use futures_util::FutureExt;

        let (_dir, auth) = setup();
        let (first, second) = {
            let mut store = auth.lock();
            let key = store.issue(Issuer::Host, 0).unwrap();
            let token = digest(&store.redeem(&key, "First".into(), false, 0).unwrap());
            let first = store.verify(token, DAY - 1).unwrap();

            assert_eq!(store.devices[0].last_used_at, 0);
            let before = store.record_use(token, "First".into(), false, DAY - 1);
            assert_eq!(before, Ok(None));

            let replacement = store.record_use(token, "First".into(), false, DAY);
            let rotated = digest(&replacement.unwrap().unwrap());
            assert!(store.record_use(token, "First".into(), false, DAY).is_err());
            assert!(store.verify(rotated, DAY).is_some());
            assert!(first.connection.has_changed().is_ok());

            let key = store.issue(Issuer::Device(first.id.clone()), DAY).unwrap();
            let second = digest(&store.redeem(&key, "Second".into(), false, DAY).unwrap());
            let actor = store.verify(second, DAY).unwrap();
            let unused = store.issue(Issuer::Device(first.id.clone()), DAY).unwrap();

            store.revoke(&actor, &first.id, DAY).unwrap();
            assert!(store.verify(rotated, DAY).is_none());
            assert!(store.redeem(&unused, String::new(), false, DAY).is_err());

            assert!(store.verify(second, DAY + TOKEN_LIFETIME - 1).is_some());
            assert!(store.verify(second, DAY + TOKEN_LIFETIME).is_none());
            (first, actor)
        };

        assert!(first.closed().now_or_never().is_some());
        assert!(second.clone().closed().now_or_never().is_none());

        auth.lock().expire(DAY + TOKEN_LIFETIME).unwrap();
        assert!(second.closed().now_or_never().is_some());
    }

    #[test]
    fn normalization_rejects_characters_outside_the_pairing_alphabet() {
        for c in ["0", "I", "1", "O", "Ａ", "\t"] {
            assert!(normalize(&format!("{}{}", "A".repeat(15), c)).is_none());
        }
    }

    #[tokio::test]
    async fn only_a_registered_navigation_receives_the_app_document() {
        let dir = tempfile::tempdir().unwrap();
        let (app, auth) = local_router(RootedFs::new(dir.path()).unwrap()).unwrap();

        for registered in [false, true] {
            let mut request = Request::get("/settings/devices");
            if registered {
                request = request.header(header::COOKIE, auth.test_cookie());
            }

            let response = app
                .clone()
                .oneshot(request.body(Body::empty()).unwrap())
                .await
                .unwrap();

            assert_eq!(response.status(), 200);
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");

            let body = to_bytes(response.into_body(), 128 * 1024).await.unwrap();
            let html = std::str::from_utf8(&body).unwrap();
            assert_eq!(html.contains("/assets/app.js"), registered);
            assert_eq!(html.contains("caffold-server-icon"), registered);
            assert_eq!(html.contains("caffold auth pair"), !registered);
        }
    }

    #[tokio::test]
    async fn preview_navigation_requires_registration_and_keeps_the_workspace_closed() {
        let dir = tempfile::tempdir().unwrap();
        let (app, auth) = local_router(RootedFs::new(dir.path()).unwrap()).unwrap();

        for registered in [false, true] {
            let mut request = Request::get("/previews/id/views/week.html?day=1");
            if registered {
                request = request.header(header::COOKIE, auth.test_cookie());
            }

            let response = app
                .clone()
                .oneshot(request.body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(response.status(), 200);
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
            if registered {
                assert_eq!(response.headers()[header::REFERRER_POLICY], "no-referrer");
            }

            let body = to_bytes(response.into_body(), 128 * 1024).await.unwrap();
            let html = std::str::from_utf8(&body).unwrap();
            assert!(!html.contains("/assets/app.js"));
            assert!(!html.contains("{{PREVIEW_COPY}}"));
            assert_eq!(html.contains("readPreviewCatalog"), registered);
            assert_eq!(html.contains("caffold auth pair"), !registered);
        }
    }

    #[tokio::test]
    async fn entry_and_health_are_public_but_the_fallback_and_assets_require_a_device() {
        let dir = tempfile::tempdir().unwrap();
        let (app, _auth) = local_router(RootedFs::new(dir.path()).unwrap()).unwrap();
        let host = fs::read_to_string(dir.path().join(".caffold-test/auth/host.key")).unwrap();

        for path in [
            "/",
            "/tasks/abc",
            "/notes",
            "/settings/devices",
            "/assets/icons/caffold.png",
            "/service-worker.js",
            "/api/health",
        ] {
            let response = app
                .clone()
                .oneshot(Request::get(path).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(response.status(), 200, "{path}");

            if path == "/api/health" {
                let body = to_bytes(response.into_body(), 4096).await.unwrap();
                let value: serde_json::Value = serde_json::from_slice(&body).unwrap();
                assert_eq!(value.as_object().unwrap().len(), 4);
                assert_eq!(value["previewAvailable"], false);
            }
        }

        for path in [
            "/api/auth/session",
            "/api/auth/devices",
            "/api/auth/events",
            "/api/server/bootstrap",
            "/api/server/settings",
            "/api/previews",
            "/api/task-store/status",
            "/api/live",
            "/api/tasks",
            "/api/codex/mcp-diagnostics",
            "/api/not-yet-registered",
            "/assets/app.js",
            "/assets/manifest.webmanifest",
            "/icons/current/icon-192.png",
        ] {
            let response = app
                .clone()
                .oneshot(
                    Request::get(path)
                        .header("x-caffold-host", host.lines().nth(1).unwrap())
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), 401, "{path}");
        }
    }

    #[tokio::test]
    async fn issuing_a_key_requires_the_browser_origin_and_request_header() {
        let dir = tempfile::tempdir().unwrap();
        let (app, auth) = local_router(RootedFs::new(dir.path()).unwrap()).unwrap();
        let cookie = auth.test_cookie();

        for (origin, csrf, want) in [
            ("http://localhost:5178", "1", 200),
            ("http://localhost:5179", "1", 403),
            ("null", "1", 403),
            ("http://localhost:5178", "", 403),
        ] {
            let response = app
                .clone()
                .oneshot(
                    Request::post("/api/auth/pairing-keys")
                        .header("host", "localhost:5178")
                        .header("origin", origin)
                        .header("x-caffold", csrf)
                        .header("cookie", &cookie)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), want);
        }
    }

    fn setup() -> (tempfile::TempDir, BrowserAuth) {
        let dir = tempfile::tempdir().unwrap();
        let (auth, _) = BrowserAuth::open(dir.path(), 5178).unwrap();
        (dir, auth)
    }
}
