//! Talking to a running runner.
//!
//! Used by this crate's own command line, and shaped so the Caffold backend can
//! reuse the same request and response types rather than re-deriving them.

use anyhow::Context as _;
use std::collections::VecDeque;
use std::path::Path;
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::net::UnixStream;
use tokio::net::unix::{OwnedReadHalf, OwnedWriteHalf};

use crate::protocol::{
    ErrorBody, Outcome, ReplyBody, Request, Response, WireResponse, carries_event,
};

pub struct Client {
    reader: Lines<BufReader<OwnedReadHalf>>,
    writer: OwnedWriteHalf,
    next_id: u64,
    /// Events that arrived while a reply was being awaited.
    held: VecDeque<String>,
}

impl Client {
    pub async fn connect(socket: &Path) -> anyhow::Result<Self> {
        let stream = UnixStream::connect(socket).await.with_context(|| {
            format!(
                "no runner at {}. Start one with `daemon start`.",
                socket.display()
            )
        })?;
        let (reader, writer) = stream.into_split();
        Ok(Self {
            reader: BufReader::new(reader).lines(),
            writer,
            next_id: 1,
            held: VecDeque::new(),
        })
    }

    /// Send one request and wait for its reply. Discard this connection if
    /// the request times out or is cancelled, as it may have been accepted.
    pub async fn request(&mut self, request: Request) -> anyhow::Result<ReplyBody> {
        tokio::time::timeout(Duration::from_secs(30), self.exchange(request))
            .await
            .context("runner request timed out, outcome unknown")?
    }

    async fn exchange(&mut self, request: Request) -> anyhow::Result<ReplyBody> {
        let id = self.next_id;
        self.next_id += 1;
        self.writer.write_all(&encode(request, id)?).await?;
        self.writer.flush().await?;
        self.await_reply(id).await
    }

    async fn await_reply(&mut self, id: u64) -> anyhow::Result<ReplyBody> {
        loop {
            let line = self
                .reader
                .next_line()
                .await?
                .context("the runner closed the connection")?;
            let trimmed = line.trim();
            // Session output belongs to whatever streams afterwards; a caller
            // waiting on a reply is not the one that can act on it, but it must
            // not be lost either.
            if carries_event(trimmed)? {
                self.held.push_back(line);
                continue;
            }
            let wire: WireResponse = serde_json::from_str(trimmed)?;
            let Response {
                id: replied,
                outcome,
            } = Response::from_wire(wire).context("runner reply has no single outcome")?;
            anyhow::ensure!(replied == id, "unexpected runner reply ID");
            return match outcome {
                Outcome::Ok(body) => Ok(body),
                Outcome::Err(error) => Err(describe(&error)),
            };
        }
    }

    /// A caller can select this against input without losing a partial line.
    pub async fn next_event(&mut self) -> anyhow::Result<String> {
        if let Some(line) = self.held.pop_front() {
            return Ok(line);
        }
        self.reader
            .next_line()
            .await?
            .context("the runner closed the connection")
    }
}

/// One request as the line the runner reads, for a caller that manages its
/// own connection.
pub fn encode(request: Request, id: u64) -> anyhow::Result<Vec<u8>> {
    let mut encoded = serde_json::to_vec(&request.into_wire(id))?;
    encoded.push(b'\n');
    Ok(encoded)
}

/// Render an error reply with its machine-readable code intact, so a script
/// reading stderr can branch on the same value a program would.
fn describe(error: &ErrorBody) -> anyhow::Error {
    let code = serde_json::to_string(&error.code).unwrap_or_default();
    anyhow::anyhow!("{}: {}", code.trim_matches('"'), error.message)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::ErrorCode;

    #[test]
    fn a_request_carries_its_identifier_beside_the_method() {
        let encoded = encode(Request::DaemonStatus, 7).expect("encode");
        let line = String::from_utf8(encoded).expect("utf-8");

        assert!(line.contains(r#""id":7"#), "{line}");
        assert!(line.contains(r#""m":"daemon_status""#), "{line}");
        assert!(line.ends_with('\n'), "requests must be newline terminated");
    }

    #[test]
    fn an_error_keeps_the_code_a_caller_can_branch_on() {
        // The message is for a person; the code is the part a script matches,
        // so it has to survive into the rendered error.
        let rendered = describe(&ErrorBody {
            code: ErrorCode::AlreadyAttached,
            message: "another client is already attached".to_string(),
        })
        .to_string();

        assert!(rendered.starts_with("already_attached:"), "{rendered}");
    }
}
