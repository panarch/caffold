//! Resolve only a command in the requested Task's own native view. The
//! browser never supplies a session ID, filesystem path, or stored-output ID.

use super::{Connection, MuseClient, Result, Watch, decode, failed};
use crate::agent::driver::CommandOutput;
use base64::{Engine, engine::general_purpose::STANDARD};
use futures_util::{Stream, stream};
use serde::Deserialize;
use serde_json::json;
use std::sync::Arc;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct OutputRef {
    id: String,
    availability: String,
    pub byte_len: u64,
}

struct OutputReader {
    connection: Arc<Connection>,
    native: String,
    item: String,
    reference: OutputRef,
    offset: u64,
}

impl MuseClient {
    pub(crate) async fn command_output(
        &self,
        task: &str,
        item: &str,
    ) -> Result<Option<CommandOutput>> {
        let binding = self.binding(task)?;
        if binding.erasing {
            return Ok(None);
        }

        let connection = self.connection().await?;
        let cached = self
            .sessions()
            .get(&binding.native_id)
            .filter(|s| s.generation == connection.generation && s.task == task)
            .and_then(|s| match &s.state {
                Watch::Live(view) => view.command_output(item),
                Watch::Opening(_) => None,
            });

        let reference = match cached {
            Some(reference) => Some(reference),
            None => {
                // Historical pages can be visible without an active subscription.
                let body = connection.read(&binding, true).await?;
                connection.history(task, &body).await?.command_output(item)
            }
        };

        Ok(reference
            .filter(|r| r.availability == "available" && !r.id.is_empty())
            .map(|reference| CommandOutput {
                byte_len: reference.byte_len,
                chunks: Box::pin(
                    OutputReader {
                        connection,
                        native: binding.native_id,
                        item: item.into(),
                        reference,
                        offset: 0,
                    }
                    .chunks(),
                ),
            }))
    }
}

impl OutputReader {
    fn chunks(self) -> impl Stream<Item = Result<Vec<u8>>> {
        stream::try_unfold(self, |mut output| async move {
            let remaining = output.reference.byte_len - output.offset;
            if remaining == 0 {
                return Ok(None);
            }

            let length = remaining.min(256 * 1024);
            let reply = output
                .connection
                .call(
                    "item/readOutput",
                    json!({
                        "sessionId": output.native, "itemId": output.item,
                        "outputRef": output.reference.id,
                        "offsetBytes": output.offset, "lengthBytes": length,
                    }),
                )
                .await?;

            let chunk: Chunk = decode(reply)?;
            let bytes = chunk.bytes(output.offset, length, remaining)?;
            output.offset += bytes.len() as u64;
            Ok(Some((bytes, output)))
        })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Chunk {
    offset_bytes: u64,
    byte_len: u64,
    eof: bool,
    encoding: String,
    content: String,
}

impl Chunk {
    fn bytes(self, offset: u64, requested: u64, remaining: u64) -> Result<Vec<u8>> {
        if self.offset_bytes != offset
            || self.byte_len == 0
            || self.byte_len > requested
            || self.eof != (self.byte_len == remaining)
        {
            return Err(failed("Invalid Muse output range."));
        }

        let bytes = match self.encoding.as_str() {
            "base64" => STANDARD
                .decode(self.content)
                .map_err(|_| failed("Invalid Muse output."))?,
            "utf8" => self.content.into_bytes(),
            _ => return Err(failed("Unknown Muse output encoding.")),
        };
        if bytes.len() as u64 != self.byte_len {
            return Err(failed("Incomplete Muse output."));
        }

        Ok(bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges_must_be_contiguous_make_progress_and_end_at_the_declared_size() {
        let chunk = Chunk {
            offset_bytes: 1,
            byte_len: 3,
            eof: true,
            encoding: "utf8".into(),
            content: "한".into(),
        };

        assert!(chunk.bytes(0, 3, 3).is_err());

        let chunk = Chunk {
            offset_bytes: 0,
            byte_len: 0,
            eof: false,
            encoding: "utf8".into(),
            content: String::new(),
        };

        assert!(chunk.bytes(0, 3, 3).is_err());

        let chunk = Chunk {
            offset_bytes: 0,
            byte_len: 3,
            eof: true,
            encoding: "utf8".into(),
            content: "한".into(),
        };

        assert!(chunk.bytes(0, 2, 3).is_err());

        let chunk = Chunk {
            offset_bytes: 0,
            byte_len: 3,
            eof: true,
            encoding: "utf8".into(),
            content: "한".into(),
        };

        assert!(chunk.bytes(0, 4, 4).is_err());
    }

    #[test]
    fn the_range_length_counts_decoded_bytes() {
        let chunk = Chunk {
            offset_bytes: 0,
            byte_len: 1,
            eof: false,
            encoding: "base64".into(),
            content: "/w==".into(),
        };

        assert_eq!(chunk.bytes(0, 1, 4).unwrap(), [255]);

        let chunk = Chunk {
            offset_bytes: 1,
            byte_len: 3,
            eof: true,
            encoding: "utf8".into(),
            content: "한".into(),
        };

        assert_eq!(chunk.bytes(1, 3, 3).unwrap(), "한".as_bytes());

        let chunk = Chunk {
            offset_bytes: 1,
            byte_len: 3,
            eof: true,
            encoding: "utf8".into(),
            content: "ab".into(),
        };

        assert!(chunk.bytes(1, 3, 3).is_err());
    }
}
