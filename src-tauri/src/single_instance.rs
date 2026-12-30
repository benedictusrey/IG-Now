//! Zero-dependency token-authenticated single-instance handoff over `127.0.0.1`.
//!
//! Stores `<port>\n<hex-token>\n` in `<app_data_dir>/instance.lock`. A second
//! launch reads the lock file, sends `<token>\t<optional-url>\n` over loopback,
//! and exits once acknowledged so IG-Now never fights over the same webview
//! profile and OS protocol launches route straight into the open window.

use std::collections::hash_map::RandomState;
use std::fs;
use std::hash::{BuildHasher, Hasher};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const LOCK_FILE_NAME: &str = "instance.lock";
/// Locked by the running instance. The system unlocks it after a crash.
const GUARD_FILE_NAME: &str = "instance.guard";
const TAKEOVER_WAIT: Duration = Duration::from_secs(3);
const ACK_LINE: &str = "OK\n";
const MAX_HANDOFF_BYTES: u64 = 4096;

pub enum AcquireOutcome {
    Primary(SingleInstance),
    HandedOff,
    Failed(String),
}

#[cfg(test)]
impl AcquireOutcome {
    fn kind_name(&self) -> &'static str {
        match self {
            Self::Primary(_) => "Primary",
            Self::HandedOff => "HandedOff",
            Self::Failed(_) => "Failed",
        }
    }
}

pub struct SingleInstance {
    lock_path: PathBuf,
    token: String,
    port: u16,
    stop: Arc<AtomicBool>,
    guard: Mutex<Option<fs::File>>,
}

/// `Ok(None)` when another instance holds the guard.
fn try_guard(lock_dir: &Path) -> std::io::Result<Option<fs::File>> {
    fs::create_dir_all(lock_dir)?;
    let file = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(lock_dir.join(GUARD_FILE_NAME))?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(fs::TryLockError::WouldBlock) => Ok(None),
        Err(fs::TryLockError::Error(error)) => Err(error),
    }
}

impl SingleInstance {
    /// Releases the lock file and stops the loopback handoff listener early.
    /// Must be called before `app.restart()` / `app.exit(0)` so a restarting
    /// child does not hand off to the exiting parent.
    pub fn release(&self) {
        if self.stop.swap(true, Ordering::SeqCst) {
            return;
        }
        // Wake the blocking accept loop so the thread exits promptly.
        let _ = TcpStream::connect_timeout(
            &SocketAddr::from(([127, 0, 0, 1], self.port)),
            Duration::from_millis(50),
        );
        // Remove the lock file only if it still belongs to this instance.
        if let Ok(raw) = fs::read_to_string(&self.lock_path) {
            if raw.lines().nth(1).map(str::trim) == Some(self.token.as_str()) {
                let _ = fs::remove_file(&self.lock_path);
            }
        }
        // Closing the file unlocks it, so a restarted app can take over.
        self.guard.lock().unwrap_or_else(|p| p.into_inner()).take();
    }
}

impl Drop for SingleInstance {
    fn drop(&mut self) {
        self.release();
    }
}

fn generate_token() -> String {
    let mut out = String::with_capacity(32);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id() as u64;
    for round in 0..2u64 {
        let state = RandomState::new();
        let mut h = state.build_hasher();
        h.write_u128(nanos);
        h.write_u64(pid);
        h.write_u64(round);
        out.push_str(&format!("{:016x}", h.finish()));
    }
    out
}

fn ct_eq(a: &str, b: &str) -> bool {
    let (ab, bb) = (a.as_bytes(), b.as_bytes());
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn try_handoff_to_existing(lock_path: &Path, incoming_url: Option<&str>) -> bool {
    let Ok(raw) = fs::read_to_string(lock_path) else {
        return false;
    };
    let mut lines = raw.lines();
    let Some(port) = lines.next().and_then(|s| s.trim().parse::<u16>().ok()) else {
        return false;
    };
    let Some(token) = lines.next().map(str::trim).filter(|t| t.len() >= 16) else {
        return false;
    };
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(300)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
    let clean_url = incoming_url
        .map(|u| u.replace(['\r', '\n', '\t'], ""))
        .unwrap_or_default();
    if writeln!(stream, "{token}\t{clean_url}").is_err() || stream.flush().is_err() {
        return false;
    }
    let mut resp = String::new();
    let mut reader = BufReader::new(stream.take(64));
    reader.read_line(&mut resp).is_ok() && resp.trim() == "OK"
}

fn write_lock_file(lock_path: &Path, port: u16, token: &str) -> Result<(), String> {
    if let Some(parent) = lock_path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = crate::downloader::unique_temp_media_path_near(lock_path, "instance", "tmp");
    let body = format!("{port}\n{token}\n");
    #[cfg(unix)]
    let write_res = {
        use std::os::unix::fs::OpenOptionsExt;
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&tmp)
            .and_then(|mut f| f.write_all(body.as_bytes()))
    };
    #[cfg(not(unix))]
    let write_res = fs::write(&tmp, body);
    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(err.to_string());
    }
    crate::downloader::replace_file_atomically(&tmp, lock_path)
}

impl SingleInstance {
    /// Tries to become the primary instance for `lock_dir`.
    /// Returns `AcquireOutcome::HandedOff` only when a live primary instance
    /// acknowledged our handoff; returns `AcquireOutcome::Failed` on local I/O
    /// errors so callers can continue startup instead of silently exiting.
    pub fn try_acquire<F>(
        lock_dir: &Path,
        incoming_url: Option<&str>,
        on_handoff: F,
    ) -> AcquireOutcome
    where
        F: Fn(Option<String>) + Send + 'static,
    {
        let lock_path = lock_dir.join(LOCK_FILE_NAME);
        if try_handoff_to_existing(&lock_path, incoming_url) {
            return AcquireOutcome::HandedOff;
        }
        // Of several launches at once, only the one holding the guard may become
        // primary. The others wait for it to be ready and hand off to it.
        let deadline = Instant::now() + TAKEOVER_WAIT;
        let guard = loop {
            match try_guard(lock_dir) {
                Ok(Some(file)) => break Some(file),
                Ok(None) => {}
                Err(error) => {
                    eprintln!("[IG-Now] Instance guard unavailable: {error}");
                    break None;
                }
            }
            if try_handoff_to_existing(&lock_path, incoming_url) {
                return AcquireOutcome::HandedOff;
            }
            if Instant::now() >= deadline {
                return AcquireOutcome::Failed("the running instance does not answer".into());
            }
            std::thread::sleep(Duration::from_millis(50));
        };
        let listener = match TcpListener::bind(("127.0.0.1", 0)) {
            Ok(l) => l,
            Err(err) => return AcquireOutcome::Failed(format!("bind failed: {err}")),
        };
        let port = match listener.local_addr() {
            Ok(addr) => addr.port(),
            Err(err) => return AcquireOutcome::Failed(format!("local_addr failed: {err}")),
        };
        let token = generate_token();
        if let Err(err) = write_lock_file(&lock_path, port, &token) {
            return AcquireOutcome::Failed(format!("lock write failed: {err}"));
        }
        let stop = Arc::new(AtomicBool::new(false));
        let stop_bg = Arc::clone(&stop);
        let expected_token = token.clone();
        let _ = std::thread::Builder::new()
            .name("ig-now-instance".into())
            .spawn(move || {
                for stream in listener.incoming().flatten() {
                    if stop_bg.load(Ordering::SeqCst) {
                        break;
                    }
                    let _ = stream.set_read_timeout(Some(Duration::from_millis(250)));
                    let _ = stream.set_write_timeout(Some(Duration::from_millis(250)));
                    let mut line = String::new();
                    let mut reader = BufReader::new(stream.take(MAX_HANDOFF_BYTES));
                    let ok = reader.read_line(&mut line).is_ok();
                    let mut inner = reader.into_inner().into_inner();
                    if ok && line.ends_with('\n') {
                        let trimmed = line.trim_end_matches(['\r', '\n']);
                        let mut parts = trimmed.splitn(2, '\t');
                        let got_token = parts.next().unwrap_or("");
                        let raw_url = parts.next().unwrap_or("").trim();
                        if ct_eq(got_token, &expected_token) {
                            let _ = inner.write_all(ACK_LINE.as_bytes());
                            let _ = inner.flush();
                            let url = if raw_url.is_empty() {
                                None
                            } else {
                                Some(raw_url.to_string())
                            };
                            on_handoff(url);
                        }
                    }
                }
            });

        AcquireOutcome::Primary(Self {
            lock_path,
            token,
            port,
            stop,
            guard: Mutex::new(guard),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[test]
    fn forwards_url_with_valid_token_and_rejects_unauthenticated_client() {
        let dir = std::env::temp_dir().join(format!(
            "ignow-single-inst-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let (tx, rx) = mpsc::channel();
        let primary = match SingleInstance::try_acquire(&dir, None, move |url| {
            let _ = tx.send(url);
        }) {
            AcquireOutcome::Primary(guard) => guard,
            other => panic!(
                "primary instance must acquire lock, got {}",
                other.kind_name()
            ),
        };

        // Unauthenticated client sending bogus token must be rejected.
        let lock_raw = fs::read_to_string(dir.join(LOCK_FILE_NAME)).unwrap();
        let port: u16 = lock_raw.lines().next().unwrap().trim().parse().unwrap();
        {
            let mut bad = TcpStream::connect(("127.0.0.1", port)).unwrap();
            let _ = writeln!(bad, "wrongtoken\thttps://www.instagram.com/reel/Bad/");
        }
        assert!(
            rx.recv_timeout(Duration::from_millis(120)).is_err(),
            "unauthenticated client must not trigger handoff"
        );

        // Secondary instance forwards valid URL to primary and returns HandedOff.
        let second = SingleInstance::try_acquire(
            &dir,
            Some("https://www.instagram.com/reel/Test1/"),
            |_| {},
        );
        assert!(
            matches!(second, AcquireOutcome::HandedOff),
            "secondary instance must hand off and return HandedOff"
        );
        let received = rx
            .recv_timeout(Duration::from_secs(2))
            .expect("primary must receive forwarded URL");
        assert_eq!(
            received.as_deref(),
            Some("https://www.instagram.com/reel/Test1/")
        );

        drop(primary);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn release_allows_immediate_reacquire_and_rejects_overlong_truncated_handoff() {
        let dir = std::env::temp_dir().join(format!(
            "ignow-single-release-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let (tx, rx) = mpsc::channel();
        let primary = match SingleInstance::try_acquire(&dir, None, move |url| {
            let _ = tx.send(url);
        }) {
            AcquireOutcome::Primary(guard) => guard,
            other => panic!("expected Primary, got {:?}", other.kind_name()),
        };

        // Truncated > MAX_HANDOFF_BYTES line without newline must NOT ack or fire callback.
        let lock_raw = fs::read_to_string(dir.join(LOCK_FILE_NAME)).unwrap();
        let mut lines = lock_raw.lines();
        let port: u16 = lines.next().unwrap().trim().parse().unwrap();
        let token = lines.next().unwrap().trim().to_string();
        {
            let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
            let _ = s.set_read_timeout(Some(Duration::from_millis(200)));
            let long_payload = format!(
                "{token}\thttps://www.instagram.com/reel/{}",
                "a".repeat(MAX_HANDOFF_BYTES as usize + 128)
            );
            let _ = s.write_all(long_payload.as_bytes());
            let _ = s.flush();
            let mut resp = String::new();
            let _ = BufReader::new(s).read_line(&mut resp);
            assert_ne!(resp.trim(), "OK", "truncated line must not be acknowledged");
        }
        assert!(
            rx.recv_timeout(Duration::from_millis(120)).is_err(),
            "truncated line must not invoke callback"
        );

        // release() must allow a restarting child process to immediately become Primary.
        primary.release();
        let next = SingleInstance::try_acquire(&dir, None, |_| {});
        assert!(
            matches!(next, AcquireOutcome::Primary(_)),
            "after release(), next process must acquire Primary instead of handing off to dying parent"
        );
        drop(next);
        drop(primary);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn simultaneous_launches_yield_one_primary() {
        for round in 0..20 {
            let dir = std::env::temp_dir().join(format!(
                "ignow-instance-race-{}-{round}",
                std::process::id()
            ));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            let barrier = Arc::new(std::sync::Barrier::new(8));
            let launches: Vec<_> = (0..8)
                .map(|_| {
                    let (dir, barrier) = (dir.clone(), barrier.clone());
                    std::thread::spawn(move || {
                        barrier.wait();
                        SingleInstance::try_acquire(&dir, None, |_| {})
                    })
                })
                .collect();
            let outcomes: Vec<_> = launches.into_iter().map(|t| t.join().unwrap()).collect();
            let kinds: Vec<_> = outcomes.iter().map(AcquireOutcome::kind_name).collect();
            assert_eq!(
                kinds.iter().filter(|kind| **kind == "Primary").count(),
                1,
                "round {round}: {kinds:?}"
            );
            assert_eq!(kinds.iter().filter(|kind| **kind == "HandedOff").count(), 7);
            drop(outcomes);
            let _ = fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn a_released_instance_lets_the_restarted_app_take_over() {
        let dir =
            std::env::temp_dir().join(format!("ignow-instance-restart-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let first = SingleInstance::try_acquire(&dir, None, |_| {});
        let AcquireOutcome::Primary(guard) = &first else {
            panic!("expected Primary");
        };
        guard.release();
        // The old process still holds its guard value while the new one starts.
        let second = SingleInstance::try_acquire(&dir, None, |_| {});
        assert_eq!(second.kind_name(), "Primary");
        drop((first, second));
        let _ = fs::remove_dir_all(&dir);
    }
}
